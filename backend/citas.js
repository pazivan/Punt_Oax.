/**
 * API de citas (Sprint 6 · Kelly · issue #56)
 *
 * Reglas de seguridad:
 *  - El usuario y la clínica se identifican SIEMPRE desde el JWT (req.usuario.id),
 *    nunca desde el cuerpo, la URL o la query.
 *  - Un usuario solo ve y cancela sus propias citas.
 *  - Una clínica solo cambia el estado de citas de sus propios servicios.
 *
 * Estados (tabla citas, migración 001): confirmada | cancelada | completada | no_asistio
 * Transiciones de reserva y resultados de atención:
 *  - usuario  -> cancelada                    (solo si la cita aún no empieza)
 *  - clínica  -> cancelada                    (solo si la cita aún no empieza)
 *  - clínica  -> completada | no_asistio      (solo después de terminar la hora completa)
 *  - clínica corrige completada <-> no_asistio con confirmación, versión e historial.
 */

const {
  esUuid,
  ESTADOS_VALIDOS,
  ESTADOS_PERMITIDOS_CLINICA,
  validarTransicionEstadoCita,
} = require("./validacionesCitas");
const { festivoNacional } = require("./agendaClinica");
const { cancelarCitasPorClinica } = require("./cancelacionesClinica");
const { finCitaSql, citaConcluidaSql, revisionAtencionSql, registrarAtencion } = require("./estadosAtencion");
const { esEstadoOperativo, respuestaNoAprobada, requerirClinicaAprobada } = require("./clinicasEstado");
const { validarTelefono, normalizarTelefono } = require("./validacionesRegistro");
const { fechaValida, enHorarioSql, enHorarioReservableSql } = require("./horarios");
const { errorNombre } = require("../frontend/src/utils/nombres.mjs");
const { createHash } = require("node:crypto");
const {
  esCodigoClinica,
  esCodigoCita,
  normalizarCodigoReferencia,
} = require("../frontend/src/utils/referencias.mjs");
const { versionAvisoSql } = require("./notificaciones");
const { sumarDias } = require("./generadorCupos");
const { permitido, plantillaNuevaCitaClinica } = require("./correo");

const ESTADOS = Array.from(ESTADOS_VALIDOS);
const ESTADOS_CLINICA = Array.from(ESTADOS_PERMITIDOS_CLINICA);
const MAX_DIAS_CONSULTA = 60;

const respuesta = (status, body) => ({ status, body });

// Columnas que se devuelven al usuario (mismos nombres que usa Citlalli en "Mis citas").
const COLUMNAS_CITA = `
  ci.id_cita,
  ci.codigo_referencia,
  ci.estado,
  ci.fecha_reserva,
  ac.creado_en AS aviso_cancelacion_en,
  ${versionAvisoSql('ac.creado_en')} AS aviso_cancelacion_version,
  ${versionAvisoSql('ed.fecha_hora_inicio')} AS recordatorio_version,
  ed.id_espacio,
  cs.id_clinica_servicio,
  s.id_servicio,
  s.categoria,
  ed.fecha_hora_inicio,
  ed.es_complementario,
  ${finCitaSql('ed.fecha_hora_inicio')} AS fecha_hora_fin,
  s.nombre AS nombre_servicio,
  cl.id_clinica,
  cl.codigo_referencia AS codigo_referencia_clinica,
  cl.nombre AS nombre_clinica,
  cl.municipio AS municipio_clinica,
  cl.direccion AS direccion_clinica,
  cl.telefono AS telefono_clinica,
  cl.ubicacion_maps_url AS ubicacion_maps_clinica,
  (cl.ubicacion_geo IS NOT NULL
    AND cl.situacion_ubicacion = 'fija'
    AND cl.verificacion_datos = 'verificado') AS ubicacion_confirmada_clinica,
  ST_Y(cl.ubicacion_geo::geometry) AS latitud_clinica,
  ST_X(cl.ubicacion_geo::geometry) AS longitud_clinica,
  COALESCE(ci.paciente_nombre, u.nombre) AS paciente_nombre,
  COALESCE(ci.paciente_apellidos, u.apellidos) AS paciente_apellidos,
  u.telefono AS paciente_telefono,
  u.correo AS paciente_correo,
  CASE WHEN cl.estado_publicacion = 'aprobada' AND cs.activo AND s.activo
    THEN cs.requisitos ELSE NULL END AS requisitos
`;

const JOINS_CITA = `
  FROM citas ci
  INNER JOIN espacios_disponibles ed ON ed.id_espacio = ci.id_espacio
  INNER JOIN clinicas_servicios cs ON cs.id_clinica_servicio = ed.id_clinica_servicio
  INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
  INNER JOIN clinicas cl ON cl.id_clinica = cs.id_clinica
  INNER JOIN usuarios u ON u.id_usuario = ci.id_usuario
  LEFT JOIN avisos_cancelacion_cita ac ON ac.id_cita = ci.id_cita
`;

async function obtenerCitaDeUsuario(db, idUsuario, idCita) {
  const { rows } = await db.query(
    `SELECT ${COLUMNAS_CITA} ${JOINS_CITA}
     WHERE ci.id_cita = $1 AND ci.id_usuario = $2`,
    [idCita, idUsuario]
  );
  return rows[0] || null;
}

async function obtenerCitaDeUsuarioPorReferencia(db, idUsuario, codigoReferencia) {
  const { rows } = await db.query(
    `SELECT ${COLUMNAS_CITA} ${JOINS_CITA}
     WHERE ci.codigo_referencia = $1 AND ci.id_usuario = $2`,
    [normalizarCodigoReferencia(codigoReferencia), idUsuario]
  );
  return rows[0] || null;
}

// Ejecuta el trabajo dentro de una transacción y siempre libera la conexión.
async function enTransaccion(pool, trabajo) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const resultado = await trabajo(client);
    await client.query(resultado.status < 400 ? "COMMIT" : "ROLLBACK");
    return resultado;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------------
// 1. Horarios libres de una clínica (para que el usuario elija)
// ------------------------------------------------------------------
async function listarEspaciosDisponibles(db, idClinica, { desde, hasta, servicio, incluir_estado } = {}) {
  const porUuidClinica = esUuid(idClinica);
  const porCodigoClinica = !porUuidClinica && esCodigoClinica(idClinica);
  if (!porUuidClinica && !porCodigoClinica) {
    return respuesta(400, { error: "Identificador de clínica no válido." });
  }
  if (servicio !== undefined && !esUuid(servicio)) {
    return respuesta(400, { error: "Identificador de servicio no válido." });
  }
  for (const [nombre, valor] of [["desde", desde], ["hasta", hasta]]) {
    if (valor !== undefined &&
        (!fechaValida(valor) || valor < '0001-01-01')) {
      return respuesta(400, { error: `El parámetro '${nombre}' debe tener el formato AAAA-MM-DD.` });
    }
  }
  if (desde === undefined || hasta === undefined) {
    const { rows: [reloj] } = await db.query(
      "SELECT (clock_timestamp() AT TIME ZONE 'America/Mexico_City')::date::text AS hoy");
    desde ??= reloj.hoy;
    const restantes = (Date.parse('9999-12-31') - Date.parse(desde)) / 86400000;
    hasta ??= sumarDias(desde, Math.min(29, restantes));
  }
  {
    const dias = (Date.parse(hasta) - Date.parse(desde)) / 86400000;
    if (dias < 0) return respuesta(400, { error: "'desde' no puede ser posterior a 'hasta'." });
    if (dias >= MAX_DIAS_CONSULTA) {
      return respuesta(400, { error: `Consulta como máximo ${MAX_DIAS_CONSULTA} días a la vez.` });
    }
  }

  const clinica = await db.query(
    `SELECT id_clinica, codigo_referencia, nombre, municipio, direccion FROM clinicas
     WHERE ${porUuidClinica ? "id_clinica = $1" : "codigo_referencia = $1"} AND estado_publicacion = 'aprobada'`,
    [porUuidClinica ? idClinica : normalizarCodigoReferencia(idClinica)]
  );
  if (!clinica.rows.length) return respuesta(404, { error: "Centro no encontrado." });
  const idClinicaReal = clinica.rows[0].id_clinica;

  const incluirEstado = incluir_estado === '1' || incluir_estado === 'true';

  // Fechas en hora de México; sin 'desde'/'hasta' se muestran los próximos 30 días.
  const { rows } = await db.query(
     `SELECT ed.id_espacio, ed.fecha_hora_inicio, ed.es_complementario,
              cs.id_clinica, cs.id_clinica_servicio,
             s.id_servicio, s.nombre AS nombre_servicio, s.categoria,
             cs.requisitos, cs.requiere_cita,
             (ed.fecha_hora_inicio > NOW()) AS es_futuro,
              NOT EXISTS (
                SELECT 1 FROM citas ci JOIN espacios_disponibles ocupado ON ocupado.id_espacio = ci.id_espacio
                WHERE ocupado.id_clinica_servicio = ed.id_clinica_servicio AND ci.estado <> 'cancelada'
                  AND ocupado.fecha_hora_inicio < ed.fecha_hora_inicio + INTERVAL '1 hour'
                  AND ocupado.fecha_hora_inicio + INTERVAL '1 hour' > ed.fecha_hora_inicio
             ) AS disponible,
             (ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date::text AS fecha_local
     FROM espacios_disponibles ed
     INNER JOIN clinicas_servicios cs ON cs.id_clinica_servicio = ed.id_clinica_servicio
     INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
     WHERE cs.id_clinica = $1
       AND ($2::uuid IS NULL OR s.id_servicio = $2::uuid)
        AND ed.habilitado = TRUE AND cs.activo = TRUE AND s.activo = TRUE
        AND (${enHorarioReservableSql('ed.fecha_hora_inicio', 'cs.id_clinica', { complementario: 'ed.es_complementario' })}
             OR (ed.fecha_hora_inicio <= NOW() AND ${enHorarioSql('ed.fecha_hora_inicio', 'cs.id_clinica')}))
       AND ($5::boolean OR ed.fecha_hora_inicio > NOW())
        AND ed.fecha_hora_inicio >= $3::date::timestamp AT TIME ZONE 'America/Mexico_City'
        AND ed.fecha_hora_inicio < ($4::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City'
        AND ($5::boolean OR NOT EXISTS (
           SELECT 1 FROM citas ci JOIN espacios_disponibles ocupado ON ocupado.id_espacio = ci.id_espacio
           WHERE ocupado.id_clinica_servicio = ed.id_clinica_servicio AND ci.estado <> 'cancelada'
             AND ocupado.fecha_hora_inicio < ed.fecha_hora_inicio + INTERVAL '1 hour'
             AND ocupado.fecha_hora_inicio + INTERVAL '1 hour' > ed.fecha_hora_inicio
        ))
        AND NOT EXISTS (SELECT 1 FROM clinicas_dias_bloqueados b
          WHERE b.id_clinica = cs.id_clinica
          AND b.fecha = (ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date)
     ORDER BY ed.fecha_hora_inicio, s.nombre`,
    [idClinicaReal, servicio ?? null, desde ?? null, hasta ?? null, incluirEstado]
  );
   const espacios = rows.filter((espacio) => !festivoNacional(espacio.fecha_local))
      .map(espacio => {
        const publico = { ...espacio };
        delete publico.fecha_local;
        return publico;
      });
    return respuesta(200, { clinica: clinica.rows[0], espacios });
}

// ------------------------------------------------------------------
// 2. Solicitar una cita (usuario)
// ------------------------------------------------------------------
async function solicitarCita(pool, idUsuario, cuerpo) {
  const idEspacio = cuerpo?.id_espacio;
  if (!esUuid(idEspacio)) return respuesta(400, { error: "Envía un 'id_espacio' válido." });
  const operacion = cuerpo?.id_operacion;
  if (operacion !== undefined && !esUuid(operacion))
    return respuesta(400, { error: "Identificador de operación no válido." });

  const errorTelefono = validarTelefono(cuerpo?.telefono, { requerido: true });
  if (errorTelefono) return respuesta(400, { error: errorTelefono });
  const telefonoLimpio = normalizarTelefono(cuerpo.telefono);
  const errorDatos = errorNombre(cuerpo?.nombre) || errorNombre(cuerpo?.apellidos, { apellidos: true });
  if (errorDatos) return respuesta(400, { error: errorDatos });
  const nombreLimpio = typeof cuerpo?.nombre === "string" ? cuerpo.nombre.trim() : "";
  const apellidosLimpios = typeof cuerpo?.apellidos === "string" ? cuerpo.apellidos.trim() : "";
  const huella = createHash("sha256").update(JSON.stringify([
    idEspacio.toLowerCase(), nombreLimpio, apellidosLimpios, telefonoLimpio,
  ])).digest("hex");

  try {
    return await enTransaccion(pool, async (db) => {
      // Serializar la agenda del paciente antes de comprobar cualquier espacio.
      // Dos espacios diferentes no comparten el bloqueo de ed.
      await db.query("SELECT id_usuario FROM usuarios WHERE id_usuario = $1 FOR UPDATE", [idUsuario]);
      if (operacion) {
        const { rows: [existente] } = await db.query(`SELECT id_cita, solicitud_huella
          FROM citas_operaciones_reserva WHERE id_usuario=$1 AND id_operacion=$2`, [idUsuario, operacion]);
        if (existente) {
          if (existente.solicitud_huella !== huella) return respuesta(409, {
            codigo: "OPERACION_RESERVA_INCOMPATIBLE",
            error: "Esta operación pertenece a otra solicitud. Recupera la reserva anterior antes de iniciar otra.",
          });
          const cita = await obtenerCitaDeUsuario(db, idUsuario, existente.id_cita);
          return respuesta(200, { mensaje: "Reserva recuperada.", recuperada: true, cita });
        }
      }
      await db.query(`SELECT cs.id_clinica_servicio
        FROM clinicas_servicios cs JOIN espacios_disponibles ed
          ON ed.id_clinica_servicio = cs.id_clinica_servicio
        WHERE ed.id_espacio = $1 FOR UPDATE OF cs`, [idEspacio]);
      // Bloquea el horario para que dos personas no lo reserven al mismo tiempo.
      const espacio = await db.query(
        `SELECT ed.fecha_hora_inicio, ed.id_clinica_servicio,
                (ed.habilitado AND cs.activo AND s.activo AND cl.estado_publicacion = 'aprobada') AS reservable,
                 cl.id_clinica,
                 (ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date::text AS fecha_local
         FROM espacios_disponibles ed
         INNER JOIN clinicas_servicios cs ON cs.id_clinica_servicio = ed.id_clinica_servicio
         INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
         INNER JOIN clinicas cl ON cl.id_clinica = cs.id_clinica
         WHERE ed.id_espacio = $1
         FOR UPDATE OF ed`,
        [idEspacio]
      );
      const e = espacio.rows[0];
      if (!e) return respuesta(404, { error: "El horario seleccionado no existe." });
      if (!e.reservable) return respuesta(409, { error: "Este horario ya no está disponible." });
       // Leer después de TODOS los bloqueos: incluso clock_timestamp() dentro del
       // SELECT FOR UPDATE podría haberse evaluado antes de esperar el cupo.
       const sigueFuturo = async () => {
         const { rows: [reloj] } = await db.query(
           "SELECT $1::timestamptz > clock_timestamp() AS es_futuro", [e.fecha_hora_inicio]);
         return reloj.es_futuro;
       };
       const transcurrido = () => respuesta(409, { error: "No se puede reservar un horario que ya comenzó." });
       if (!await sigueFuturo()) return transcurrido();
       const bloqueado = await db.query(`SELECT 1 FROM clinicas_dias_bloqueados
         WHERE id_clinica = $1 AND fecha = $2::date`, [e.id_clinica, e.fecha_local]);
       if (bloqueado.rows.length || festivoNacional(e.fecha_local))
         return respuesta(409, { error: "Este día no está disponible para citas." });

      const ocupado = await db.query(
        "SELECT 1 FROM citas WHERE id_espacio = $1 AND estado <> 'cancelada'",
        [idEspacio]
      );
      if (ocupado.rows.length) return respuesta(409, { error: "El horario seleccionado ya fue reservado." });
      const servicioOcupado = await db.query(`SELECT 1 FROM citas ci
        JOIN espacios_disponibles ed ON ed.id_espacio = ci.id_espacio
        WHERE ed.id_clinica_servicio = $1 AND ci.estado <> 'cancelada'
          AND ed.fecha_hora_inicio < $2::timestamptz + INTERVAL '1 hour'
          AND ed.fecha_hora_inicio + INTERVAL '1 hour' > $2::timestamptz
        LIMIT 1`, [e.id_clinica_servicio, e.fecha_hora_inicio]);
      if (servicioOcupado.rows.length) return respuesta(409, { error: "El servicio ya tiene una cita durante este intervalo." });

      const choque = await db.query(
        `SELECT 1 FROM citas ci
         INNER JOIN espacios_disponibles ed ON ed.id_espacio = ci.id_espacio
          WHERE ci.id_usuario = $1 AND ci.estado = 'confirmada'
            AND ed.fecha_hora_inicio < $2::timestamptz + INTERVAL '1 hour'
            AND ed.fecha_hora_inicio + INTERVAL '1 hour' > $2::timestamptz`,
        [idUsuario, e.fecha_hora_inicio]
      );
      if (choque.rows.length) return respuesta(409, { error: "Ya tienes otra cita que se superpone con este horario. Cada cita dura una hora." });

      // Comparar la hora completa con la misma regla de disponibilidad, una vez bloqueado el cupo.
      if (e.id_clinica) {
        const { rows: [cobertura] } = await db.query(
          `SELECT ${enHorarioReservableSql('ed.fecha_hora_inicio', '$2::uuid', { complementario: 'ed.es_complementario' })} AS valido
           FROM espacios_disponibles ed WHERE ed.id_espacio = $1`,
          [idEspacio, e.id_clinica]
        );
        if (!cobertura?.valido) {
          return respuesta(409, {
            error: "El horario seleccionado no coincide con los días y horas de atención de la clínica.",
          });
        }
      }

      if (telefonoLimpio || nombreLimpio || apellidosLimpios) {
        await db.query(
          `UPDATE usuarios
           SET telefono = COALESCE($2, telefono),
               nombre = COALESCE($3, nombre),
               apellidos = COALESCE($4, apellidos)
           WHERE id_usuario = $1`,
          [
            idUsuario,
            telefonoLimpio || null,
            nombreLimpio || null,
            apellidosLimpios || null,
          ]
        );
      }

      const creada = await db.query(
        `INSERT INTO citas (id_usuario, id_espacio, estado, paciente_nombre, paciente_apellidos)
         SELECT $1, $2, 'confirmada', nombre, apellidos FROM usuarios WHERE id_usuario=$1
         RETURNING id_cita`,
        [idUsuario, idEspacio]
      );
      const cita = await obtenerCitaDeUsuario(db, idUsuario, creada.rows[0].id_cita);
      if (operacion) await db.query(`INSERT INTO citas_operaciones_reserva
        (id_usuario,id_operacion,solicitud_huella,id_cita) VALUES($1,$2,$3,$4)`,
       [idUsuario, operacion, huella, cita.id_cita]);
      // Cualquier espera posterior (p. ej. una escritura de perfil o un trigger)
      // también debe invalidar la operación NUEVA y revertir sus efectos.
      // Los reintentos confirmados retornan arriba, antes de estas restricciones.
      if (!await sigueFuturo()) return transcurrido();
       return respuesta(201, { mensaje: "Cita agendada.", cita });
    });
  } catch (error) {
    // Índice único uq_citas_espacio_activa: otra persona ganó el horario.
    if (error.code === "23505") return respuesta(409, { error: "El horario seleccionado ya fue reservado." });
    throw error;
  }
}

async function recuperarReserva(pool, idUsuario, idOperacion) {
  if (!esUuid(idOperacion)) return respuesta(400, { error: "Identificador de operación no válido." });
  return enTransaccion(pool, async db => {
    // Esperar una confirmación que todavía esté en curso para esta cuenta.
    await db.query("SELECT id_usuario FROM usuarios WHERE id_usuario=$1 FOR UPDATE", [idUsuario]);
    const { rows: [operacion] } = await db.query(`SELECT id_cita FROM citas_operaciones_reserva
      WHERE id_usuario=$1 AND id_operacion=$2`, [idUsuario, idOperacion]);
    if (!operacion) return respuesta(404, { error: "No se encontró una reserva para esta operación." });
    return respuesta(200, { recuperada: true, cita: await obtenerCitaDeUsuario(db, idUsuario, operacion.id_cita) });
  });
}

// ------------------------------------------------------------------
// 3. Consultar citas del usuario autenticado
// ------------------------------------------------------------------
async function listarCitasUsuario(db, idUsuario, { estado } = {}) {
  if (estado !== undefined && !ESTADOS.includes(estado)) {
    return respuesta(400, { error: `Estado no válido. Usa: ${ESTADOS.join(", ")}.` });
  }
  const { rows } = await db.query(
    `SELECT ${COLUMNAS_CITA} ${JOINS_CITA}
     WHERE ci.id_usuario = $1 AND ($2::text IS NULL OR ci.estado = $2::text)
     ORDER BY ed.fecha_hora_inicio DESC, ci.fecha_reserva DESC`,
    [idUsuario, estado ?? null]
  );
  return respuesta(200, { citas: rows });
}

async function consultarCitaUsuario(db, idUsuario, idCita) {
  const porUuid = esUuid(idCita);
  const porCodigo = !porUuid && esCodigoCita(idCita);
  if (!porUuid && !porCodigo) return respuesta(400, { error: "Identificador de cita no válido." });
  const cita = porUuid
    ? await obtenerCitaDeUsuario(db, idUsuario, idCita)
    : await obtenerCitaDeUsuarioPorReferencia(db, idUsuario, idCita);
  // 404 también si la cita es de otra persona: no revelamos que existe.
  if (!cita) return respuesta(404, { error: "Cita no encontrada." });
  return respuesta(200, { cita });
}

// ------------------------------------------------------------------
// 4. Cancelar cita (usuario)
// ------------------------------------------------------------------
async function cancelarCitaUsuario(pool, idUsuario, idCita) {
  const porUuid = esUuid(idCita);
  const porCodigo = !porUuid && esCodigoCita(idCita);
  if (!porUuid && !porCodigo) return respuesta(400, { error: "Identificador de cita no válido." });
  const valorCita = porUuid ? idCita : normalizarCodigoReferencia(idCita);
  return enTransaccion(pool, async (db) => {
    const { rows } = await db.query(
      `SELECT ci.id_cita, ci.estado
       FROM citas ci
       INNER JOIN espacios_disponibles ed ON ed.id_espacio = ci.id_espacio
       WHERE ${porUuid ? "ci.id_cita = $1" : "ci.codigo_referencia = $1"} AND ci.id_usuario = $2
       FOR UPDATE OF ci`,
      [valorCita, idUsuario]
    );
    const actual = rows[0];
    if (!actual) return respuesta(404, { error: "Cita no encontrada." });
    const idCitaReal = actual.id_cita || valorCita;
    if (actual.estado === "cancelada") {
      return respuesta(200, { mensaje: "La cita ya está cancelada. Su referencia se conserva en el historial.",
        cita: await obtenerCitaDeUsuario(db, idUsuario, idCitaReal), repetida: true });
    }
    // Releer el reloj después de obtener el bloqueo, no al iniciar la transacción.
    const { rows: [reloj] } = await db.query(`SELECT ed.fecha_hora_inicio > clock_timestamp() AS es_futura
      FROM citas ci JOIN espacios_disponibles ed USING(id_espacio) WHERE ci.id_cita=$1`, [idCitaReal]);

    const validacion = validarTransicionEstadoCita({
      rol: "usuario",
      estadoActual: actual.estado,
      nuevoEstado: "cancelada",
      esFutura: reloj.es_futura,
    });
    if (!validacion.valida) {
      return respuesta(validacion.status, { error: validacion.motivo });
    }

    await db.query("UPDATE citas SET estado = 'cancelada' WHERE id_cita = $1", [idCitaReal]);
    const cita = await obtenerCitaDeUsuario(db, idUsuario, idCitaReal);
    return respuesta(200, { mensaje: "Cita cancelada. Su referencia se conserva en el historial; el horario sigue sujeto a las restricciones de disponibilidad.", cita });
  });
}

// ------------------------------------------------------------------
// 5. Actualizar estado de una cita (clínica)
// ------------------------------------------------------------------
async function actualizarEstadoCitaClinica(pool, idClinica, idCita, cuerpo) {
  const nuevoEstado = cuerpo?.estado;
  const porUuid = esUuid(idCita);
  const porCodigo = !porUuid && esCodigoCita(idCita);
  if (!porUuid && !porCodigo) return respuesta(400, { error: "Identificador de cita no válido." });
  const valorCita = porUuid ? idCita : normalizarCodigoReferencia(idCita);
  if (!ESTADOS_CLINICA.includes(nuevoEstado)) {
    return respuesta(400, { error: `Estado no válido. Usa: ${ESTADOS_CLINICA.join(", ")}.` });
  }
  return enTransaccion(pool, async (db) => {
    const { rows: clinica } = await db.query(
      "SELECT estado_publicacion FROM clinicas WHERE id_clinica = $1 FOR UPDATE",
      [idClinica]
    );
    if (!clinica[0]) return respuesta(404, { error: "No se encontró tu clínica." });
    if (!esEstadoOperativo(clinica[0].estado_publicacion)) {
      return respuesta(403, respuestaNoAprobada(clinica[0].estado_publicacion));
    }
    const { rows } = await db.query(
      `SELECT ci.id_cita, ci.estado
       FROM citas ci
       INNER JOIN espacios_disponibles ed ON ed.id_espacio = ci.id_espacio
       INNER JOIN clinicas_servicios cs ON cs.id_clinica_servicio = ed.id_clinica_servicio
       WHERE ${porUuid ? "ci.id_cita = $1" : "ci.codigo_referencia = $1"} AND cs.id_clinica = $2
       FOR UPDATE OF ci`,
      [valorCita, idClinica]
    );
    const actual = rows[0];
    if (!actual) return respuesta(404, { error: "Cita no encontrada en tu clínica." });
    const idCitaReal = actual.id_cita || valorCita;

    // Leer después de adquirir el bloqueo. NOW() conservaría el inicio de la
    // transacción y permitiría decisiones basadas en una hora anterior a la espera.
    const { rows: [reloj] } = await db.query(`SELECT ed.fecha_hora_inicio > reloj.ahora AS es_futura,
      ${citaConcluidaSql('ed.fecha_hora_inicio', 'reloj.ahora')} AS concluida
      FROM citas ci JOIN espacios_disponibles ed USING(id_espacio)
      CROSS JOIN (SELECT clock_timestamp() AS ahora) reloj WHERE ci.id_cita=$1`, [idCitaReal]);
    if (nuevoEstado !== "cancelada") {
      return registrarAtencion(db, idClinica, idCitaReal, actual, cuerpo, reloj.concluida);
    }
    const validacion = validarTransicionEstadoCita({
      rol: "clinica",
      estadoActual: actual.estado,
      nuevoEstado,
      esFutura: reloj.es_futura,
    });
    if (!validacion.valida) {
      return respuesta(validacion.status, { error: validacion.motivo });
    }

    const [cita] = await cancelarCitasPorClinica(db, idClinica, [idCitaReal]);
    return cita ? respuesta(200, { mensaje: "Estado de la cita actualizado.", cita })
      : respuesta(409, { error: "La cita ya no se puede cancelar." });
  });
}

async function consultarHistorialAtencion(pool, idClinica, idCita) {
  const porUuid = esUuid(idCita);
  const porCodigo = !porUuid && esCodigoCita(idCita);
  if (!porUuid && !porCodigo) return respuesta(400, { error: "Identificador de cita no válido." });
  const valorCita = porUuid ? idCita : normalizarCodigoReferencia(idCita);
  return enTransaccion(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [cita] } = await db.query(`SELECT ci.id_cita, ci.codigo_referencia, ci.estado, ed.fecha_hora_inicio,
      ${finCitaSql('ed.fecha_hora_inicio')} AS fecha_hora_fin,
      ${revisionAtencionSql('ci.id_cita')} AS revision_estado, clock_timestamp() AS reloj_servidor,
      cl.estado_publicacion
      FROM citas ci JOIN espacios_disponibles ed USING(id_espacio)
      JOIN clinicas_servicios cs USING(id_clinica_servicio) JOIN clinicas cl USING(id_clinica)
      WHERE ${porUuid ? "ci.id_cita=$1" : "ci.codigo_referencia=$1"} AND cl.id_clinica=$2`, [valorCita, idClinica]);
    if (!cita) return respuesta(404, { error: "Cita no encontrada en tu clínica." });
    if (!esEstadoOperativo(cita.estado_publicacion)) return respuesta(403, respuestaNoAprobada(cita.estado_publicacion));
    const idCitaReal = cita.id_cita || valorCita;
    const { rows: historial } = await db.query(`SELECT id_cambio::text AS revision_estado,
      revision_anterior::text, estado_anterior, estado_nuevo, realizado_en, cuenta_responsable
      FROM citas_historial_atencion WHERE id_cita=$1 ORDER BY id_cambio`, [idCitaReal]);
    return respuesta(200, { cita, historial });
  });
}

// ------------------------------------------------------------------
// Registro de rutas en Express
// ------------------------------------------------------------------
async function notificarNuevaCita(pool, resultado, proveedor) {
  // Solo el 201 corresponde a una reserva nueva ya confirmada en la base.
  // Recuperar una operación repetida devuelve 200 y no debe reenviar el aviso.
  if (resultado.status !== 201) return resultado;
  let enviado = false;
  try {
    if (proveedor?.listo()) {
      const { rows: [datos] } = await pool.query(
        `SELECT ci.id_cita, ci.codigo_referencia, ed.fecha_hora_inicio,
                cl.nombre, cl.correo_acceso, cl.correo_verificado_en
         FROM citas ci
         JOIN espacios_disponibles ed ON ed.id_espacio=ci.id_espacio
         JOIN clinicas_servicios cs ON cs.id_clinica_servicio=ed.id_clinica_servicio
         JOIN clinicas cl ON cl.id_clinica=cs.id_clinica
         WHERE ci.id_cita=$1 AND cl.id_clinica=$2 AND ci.estado='confirmada'`,
        [resultado.body.cita.id_cita, resultado.body.cita.id_clinica]
      );
      if (datos?.correo_verificado_en && permitido(datos.correo_acceso)) {
        await proveedor.enviar(datos.correo_acceso, plantillaNuevaCitaClinica({ cita: datos, clinica: datos }));
        enviado = true;
      }
    }
  } catch {
    // La reserva se conserva aunque falle el correo. No imprimir datos del proveedor.
  }
  resultado.body.notificacion_clinica = enviado ? 'enviada' : 'no_enviada';
  return resultado;
}

function registrarRutasCitas(app, { pool, autenticarToken, requerirRol, proveedorCorreo }) {
  const manejar = (etiqueta, accion) => async (req, res) => {
    try {
      const { status, body } = await accion(req);
      return res.status(status).json(body);
    } catch (error) {
      console.error(`Error al ${etiqueta}:`, error.message);
      return res.status(500).json({ error: `No se pudo ${etiqueta}.` });
    }
  };
  const soloUsuario = [autenticarToken, requerirRol(["usuario"])];
  const soloClinica = [autenticarToken, requerirRol(["clinica"])];

  app.get("/api/clinicas/:id/espacios", autenticarToken, requerirClinicaAprobada({ pool }),
    manejar("consultar los horarios disponibles", (req) =>
      listarEspaciosDisponibles(pool, req.params.id, {
        desde: req.query.desde,
        hasta: req.query.hasta,
        servicio: req.query.servicio,
        incluir_estado: req.query.incluir_estado,
      })));

  app.post("/api/citas", ...soloUsuario,
    manejar("registrar la cita", async (req) => {
      const resultado = await solicitarCita(pool, req.usuario.id, req.body);
      return notificarNuevaCita(pool, resultado, proveedorCorreo);
    }));

  app.get("/api/citas", ...soloUsuario,
    manejar("consultar tus citas", (req) =>
      listarCitasUsuario(pool, req.usuario.id, { estado: req.query.estado })));
  app.get("/api/citas/operaciones/:idOperacion", ...soloUsuario,
    manejar("recuperar la reserva", (req) => recuperarReserva(pool, req.usuario.id, req.params.idOperacion)));

  app.get("/api/citas/:id", ...soloUsuario,
    manejar("consultar la cita", (req) => consultarCitaUsuario(pool, req.usuario.id, req.params.id)));

  app.patch("/api/citas/:id/cancelar", ...soloUsuario,
    manejar("cancelar la cita", (req) => cancelarCitaUsuario(pool, req.usuario.id, req.params.id)));

  app.patch("/api/citas/:id/estado", ...soloClinica,
    manejar("actualizar el estado de la cita", (req) =>
      actualizarEstadoCitaClinica(pool, req.usuario.id, req.params.id, req.body)));
  app.get("/api/citas/:id/historial-atencion", ...soloClinica,
    manejar("consultar el historial de atención", (req) =>
      consultarHistorialAtencion(pool, req.usuario.id, req.params.id)));
}

module.exports = {
  registrarRutasCitas,
  listarEspaciosDisponibles,
  solicitarCita,
  recuperarReserva,
  listarCitasUsuario,
  consultarCitaUsuario,
  cancelarCitaUsuario,
  actualizarEstadoCitaClinica,
  consultarHistorialAtencion,
  ...require("./validacionesCitas"),
};
