const { createHash } = require('node:crypto');
const { crearPresupuestoAgenda, MAX_DIAS_RESUMEN } = require('./presupuestoAgenda');
const { citasFuturasDeCupos, cancelarCitasPorClinica } = require('./cancelacionesClinica');
const { gestionarCupos } = require('./cuposAgenda');
const { consultarEstadoClinica, esEstadoOperativo, respuestaNoAprobada } = require('./clinicasEstado');
const {
  fechaValida, soloHorarioNocturnoSql, validarHorarios, guardarHorarios, deshabilitarCuposLibres,
} = require('./horarios');
const {
  VENTANA_AGENDA_DIAS, sumarDias, periodoPredeterminado, lotesDeFechas,
  validarGeneracion, validarTramosComplementarios, planificarCupos,
} = require('./generadorCupos');

function festivoNacional(fecha) {
  if (!fechaValida(fecha)) return null;
  const [anio, mes, dia] = fecha.split('-').map(Number);
  const fijo = { '01-01': 'Año Nuevo', '05-01': 'Día del Trabajo', '09-16': 'Independencia', '12-25': 'Navidad' };
  const clave = fecha.slice(5);
  if (fijo[clave]) return fijo[clave];
  const lunes = (n) => 1 + ((8 - new Date(Date.UTC(anio, mes - 1, 1)).getUTCDay()) % 7) + 7 * (n - 1);
  if (mes === 2 && dia === lunes(1)) return 'Día de la Constitución';
  if (mes === 3 && dia === lunes(3)) return 'Natalicio de Benito Juárez';
  if (mes === 11 && dia === lunes(3)) return 'Revolución Mexicana';
  if (mes === 10 && dia === 1 && (anio - 2024) % 6 === 0) return 'Transmisión del Poder Ejecutivo';
  return null;
}

const responder = (res, status, body) => res.status(status).json(body);
const huellaBloqueo = (idClinica, fecha, citas) =>
  createHash('sha256').update(JSON.stringify([idClinica, fecha, citas])).digest('hex');

async function fechaBloqueable(db, fecha) {
  if (fecha < '0001-01-01') return false;
  const { rows: [rango] } = await db.query(`SELECT $1::date >= hoy AS valido
    FROM (SELECT (clock_timestamp() AT TIME ZONE 'America/Mexico_City')::date AS hoy) reloj`, [fecha]);
  return rango.valido;
}

async function cuposFuturosDelDia(db, idClinica, fecha, { bloquear = false } = {}) {
  const { rows } = await db.query(`SELECT ed.id_espacio FROM espacios_disponibles ed
    JOIN clinicas_servicios cs USING (id_clinica_servicio)
    WHERE cs.id_clinica = $1 AND ed.fecha_hora_inicio > clock_timestamp()
      AND (ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date = $2::date
    ORDER BY ed.id_espacio ${bloquear ? 'FOR UPDATE OF ed' : ''}`, [idClinica, fecha]);
  return rows.map(cupo => cupo.id_espacio);
}

function registrarRutasAgendaClinica(app, { pool, autenticarToken, requerirRol }) {
  const soloClinica = [autenticarToken, requerirRol(['clinica'])];
  const envolver = (accion) => async (req, res) => {
    try {
      const estado = await consultarEstadoClinica(pool, req.usuario.id);
      if (!estado) return responder(res, 404, { error: 'No se encontró tu clínica.' });
      if (!esEstadoOperativo(estado)) return responder(res, 403, respuestaNoAprobada(estado));
      await accion(req, res);
    }
    catch (error) {
      if (error.codigo === 'PRESUPUESTO_AGENDA_AGOTADO' || ['57014', '55P03'].includes(error.code)) {
        return responder(res, 503, { codigo: 'PRESUPUESTO_AGENDA_AGOTADO',
          error: 'Se agotó el tiempo disponible o la espera de bloqueos. No se publicó ningún cupo de esta operación; reintenta con un intervalo menor.' });
      }
      console.error('Error en agenda clínica:', error);
      responder(res, 500, { error: 'No se pudo actualizar la agenda.' });
    }
  };

  app.get('/api/clinicas/mi-agenda', ...soloClinica, envolver(async (req, res) => {
    const id = req.usuario.id;
    const { rows: [reloj] } = await pool.query(`SELECT (NOW() AT TIME ZONE 'America/Mexico_City')::date::text AS hoy`);
    const desde = req.query?.desde ?? reloj.hoy;
    const hasta = req.query?.hasta ?? (fechaValida(desde)
      ? sumarDias(desde, Math.min(VENTANA_AGENDA_DIAS - 1, (Date.parse('9999-12-31') - Date.parse(desde)) / 86400000))
      : null);
    if (!fechaValida(desde) || !fechaValida(hasta) || desde < '0001-01-01' || hasta < desde ||
        (Date.parse(hasta) - Date.parse(desde)) / 86400000 >= VENTANA_AGENDA_DIAS) {
      return responder(res, 400, { error: `Consulta fechas válidas en bloques de hasta ${VENTANA_AGENDA_DIAS} días.` });
    }
    const [servicios, espacios, bloqueados, horarios] = await Promise.all([
      pool.query(`SELECT cs.id_clinica_servicio, s.nombre, q.hasta::text AS ultima_generacion_hasta FROM clinicas_servicios cs
        JOIN servicios s ON s.id_servicio = cs.id_servicio
        LEFT JOIN agenda_quincenas q ON q.id_clinica_servicio=cs.id_clinica_servicio
        WHERE cs.id_clinica = $1 AND cs.activo AND s.activo ORDER BY s.nombre`, [id]),
      pool.query(`SELECT ed.id_espacio, ed.id_clinica_servicio, ed.fecha_hora_inicio, ed.es_complementario,
        (ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date::text AS fecha_local,
        to_char(ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City', 'HH24:MI') AS hora_local,
        ed.fecha_hora_inicio > clock_timestamp() AS es_futuro,
        ed.habilitado AS habilitado_individual, cobertura.bloqueado_dia,
        (ed.habilitado AND NOT cobertura.solo_nocturno AND NOT cobertura.bloqueado_dia) AS habilitado,
        cobertura.solo_nocturno,
        EXISTS (SELECT 1 FROM citas ci WHERE ci.id_espacio = ed.id_espacio AND ci.estado <> 'cancelada') AS ocupado,
        (SELECT ci.estado FROM citas ci WHERE ci.id_espacio=ed.id_espacio AND ci.estado <> 'cancelada' LIMIT 1) AS estado_cita,
        EXISTS (SELECT 1 FROM citas ci WHERE ci.id_espacio=ed.id_espacio AND ci.estado='cancelada') AS tiene_canceladas
        FROM espacios_disponibles ed JOIN clinicas_servicios cs ON cs.id_clinica_servicio = ed.id_clinica_servicio
        CROSS JOIN LATERAL (SELECT ${soloHorarioNocturnoSql('ed.fecha_hora_inicio', 'cs.id_clinica', { complementario: 'ed.es_complementario' })} AS solo_nocturno,
          EXISTS(SELECT 1 FROM clinicas_dias_bloqueados b WHERE b.id_clinica=cs.id_clinica
            AND b.fecha=(ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date) AS bloqueado_dia) cobertura
        WHERE cs.id_clinica = $1
          AND ed.fecha_hora_inicio >= $2::date::timestamp AT TIME ZONE 'America/Mexico_City'
          AND ed.fecha_hora_inicio < ($3::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City'
        ORDER BY ed.fecha_hora_inicio, ed.id_espacio`, [id, desde, hasta]),
      pool.query(`SELECT fecha::text, motivo FROM clinicas_dias_bloqueados WHERE id_clinica = $1
        AND fecha BETWEEN $2::date AND $3::date ORDER BY fecha`, [id, desde, hasta]),
      pool.query(`SELECT dia_semana, to_char(hora_apertura, 'HH24:MI') AS apertura,
        to_char(hora_cierre, 'HH24:MI') AS cierre, es_24_horas, cruza_medianoche
        FROM horarios_atencion
        WHERE id_clinica = $1 ORDER BY dia_semana, hora_apertura`, [id]),
    ]);
    const diasConsulta = (Date.parse(hasta) - Date.parse(desde)) / 86400000 + 1;
    const festivos = Array.from({ length: diasConsulta }, (_, i) => {
      const fecha = sumarDias(desde, i);
      return { fecha, nombre: festivoNacional(fecha) };
    }).filter((d) => d.nombre);
    responder(res, 200, { servicios: servicios.rows, espacios: espacios.rows,
      bloqueados: bloqueados.rows, horarios: horarios.rows, festivos, hoy: reloj.hoy,
      consulta: { desde, hasta }, periodo_predeterminado: periodoPredeterminado(reloj.hoy),
      ventana_dias: VENTANA_AGENDA_DIAS });
  }));

  // Ambas rutas recalculan en servidor bajo el mismo bloqueo que los cambios de agenda.
  // La vista previa no escribe; confirmar nunca reutiliza una lista enviada por el navegador.
  const generarPorPeriodo = (confirmar) => envolver(async (req, res) => {
    const presupuesto = crearPresupuestoAgenda(req, res);
    let client;
    try {
      client = await pool.connect();
      const consultar = (sql, valores) => presupuesto.consultar(client, sql, valores);
      await client.query('BEGIN');
      const { rows: clinicas } = await consultar(
        'SELECT estado_publicacion FROM clinicas WHERE id_clinica=$1 FOR UPDATE', [req.usuario.id]);
      if (clinicas[0]?.estado_publicacion !== 'aprobada') {
        return responder(res, 403, { error: 'Tu clínica debe estar aprobada para generar cupos.' });
      }
      // Leer el reloj después del bloqueo: una espera no debe permitir publicar
      // usando el día anterior ni incluir horas que transcurrieron al esperar.
      const { rows: reloj } = await consultar(
        `SELECT ahora, (ahora AT TIME ZONE 'America/Mexico_City')::date::text AS hoy
         FROM (SELECT clock_timestamp() AS ahora) reloj`);
      const error = validarGeneracion(req.body, reloj[0].hoy);
      if (error) return responder(res, 400, { error });
      if (confirmar && !/^[a-f0-9]{64}$/.test(req.body.huella || '')) {
        return responder(res, 400, { error: 'Revisa la vista previa antes de generar los cupos.' });
      }
      const parametros = {
        id_clinica_servicio: req.body.id_clinica_servicio,
        desde: req.body.desde, hasta: req.body.hasta,
        dias_semana: [...req.body.dias_semana].sort((a, b) => a - b),
        tipo: req.body.tipo || 'habitual',
        ...(req.body.tipo === 'complementario' ? { tramos: validarTramosComplementarios(req.body.tramos).tramos } : {}),
      };
      const { rows: servicios } = await consultar(`SELECT cs.id_clinica_servicio FROM clinicas_servicios cs
        JOIN servicios s ON s.id_servicio=cs.id_servicio
        WHERE cs.id_clinica=$1 AND cs.id_clinica_servicio=$2 AND cs.activo AND s.activo`,
      [req.usuario.id, parametros.id_clinica_servicio]);
      if (!servicios.length) return responder(res, 404, { error: 'Servicio no encontrado en tu clínica.' });
      const { rows: horarios } = await consultar(
        'SELECT 1 FROM horarios_atencion WHERE id_clinica=$1 AND NOT cruza_medianoche LIMIT 1', [req.usuario.id]);
      if (!horarios.length && parametros.tipo === 'habitual') {
        return responder(res, 409, { error: 'Guarda primero un horario de atención que no cruce la medianoche.' });
      }
      const resumen = {
        desde: parametros.desde, hasta: parametros.hasta, duracion_minutos: 60,
        total_candidatos: 0, cupos_a_crear: 0, dias_total: 0, dias_truncados: false,
        omitidos: { transcurridos: 0, festivos: 0, bloqueados: 0, existentes: 0, solapados: 0 }, dias: [],
      };
      const hash = createHash('sha256').update(JSON.stringify(parametros));
      // Se conserva una sola transacción: una huella desactualizada o un fallo
      // revierte TODOS los lotes. Cada consulta e inserción abarca hasta 31 días.
      let primerInicioCreado;
      for (const lote of lotesDeFechas(parametros.desde, parametros.hasta)) {
        const { rows: candidatos } = await consultar(`
          WITH franjas AS (
            SELECT dia_semana, hora_apertura, hora_cierre, es_24_horas
            FROM horarios_atencion WHERE id_clinica=$1 AND NOT cruza_medianoche AND $5::jsonb IS NULL
            UNION ALL
            SELECT dia, t.apertura::time, t.cierre::time, t.es_24_horas
            FROM unnest($4::integer[]) dia
            CROSS JOIN jsonb_to_recordset($5::jsonb) t(apertura text, cierre text, es_24_horas boolean)
          ), turnos AS (
            SELECT (dia::date + CASE WHEN h.es_24_horas THEN '00:00'::time ELSE h.hora_apertura END) AS apertura,
              (dia::date + CASE WHEN h.es_24_horas THEN '00:00'::time ELSE h.hora_cierre END
                + CASE WHEN h.es_24_horas THEN INTERVAL '1 day' ELSE INTERVAL '0 days' END) AS cierre
            FROM generate_series($2::date, $3::date, INTERVAL '1 day') dia
            JOIN franjas h ON h.dia_semana=EXTRACT(DOW FROM dia)
          ), cupos AS (
            SELECT DISTINCT hora AS local FROM turnos
            CROSS JOIN LATERAL generate_series(apertura, cierre - INTERVAL '1 hour', INTERVAL '1 hour') hora
          )
          SELECT local AT TIME ZONE 'America/Mexico_City' AS inicio,
            local::date::text AS fecha, to_char(local,'HH24:MI') AS hora,
            (local + INTERVAL '1 hour' - INTERVAL '1 microsecond')::date::text AS fecha_fin,
            EXISTS(SELECT 1 FROM clinicas_dias_bloqueados b WHERE b.id_clinica=$1
              AND b.fecha BETWEEN local::date AND (local + INTERVAL '1 hour' - INTERVAL '1 microsecond')::date) AS bloqueado
          FROM cupos WHERE local::date BETWEEN $2::date AND $3::date
            AND EXTRACT(DOW FROM local)::integer = ANY($4::integer[])
          ORDER BY inicio`, [req.usuario.id, lote.desde, lote.hasta, parametros.dias_semana,
          parametros.tramos ? JSON.stringify(parametros.tramos) : null]);
        const { rows: existentes } = await consultar(`SELECT ed.fecha_hora_inicio,
          NOT ed.habilitado AS bloqueado_individual,
          (ed.habilitado AND NOT ${soloHorarioNocturnoSql('ed.fecha_hora_inicio', 'cs.id_clinica', { complementario: 'ed.es_complementario' })}) AS habilitado,
          EXISTS(SELECT 1 FROM citas c WHERE c.id_espacio=ed.id_espacio AND c.estado <> 'cancelada') AS ocupado
          FROM espacios_disponibles ed JOIN clinicas_servicios cs USING (id_clinica_servicio)
          WHERE ed.id_clinica_servicio=$1
            AND ed.fecha_hora_inicio >= ($2::date::timestamp AT TIME ZONE 'America/Mexico_City') - INTERVAL '1 hour'
            AND ed.fecha_hora_inicio < (($3::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City') + INTERVAL '1 hour'`,
        [parametros.id_clinica_servicio, lote.desde, lote.hasta]);
        const plan = planificarCupos({ candidatos, existentes, ahora: reloj[0].ahora,
          festivo: festivoNacional, parametros });
        hash.update(plan.huella);
        resumen.total_candidatos += plan.resumen.total_candidatos;
        resumen.cupos_a_crear += plan.resumen.cupos_a_crear;
        resumen.dias_total += plan.resumen.dias.length;
        resumen.dias.push(...plan.resumen.dias.slice(0, MAX_DIAS_RESUMEN - resumen.dias.length));
        resumen.dias_truncados = resumen.dias_total > resumen.dias.length;
        for (const motivo of Object.keys(resumen.omitidos)) resumen.omitidos[motivo] += plan.resumen.omitidos[motivo];
        if (confirmar && plan.crear.length) {
          primerInicioCreado ??= plan.crear[0];
          await consultar(`INSERT INTO espacios_disponibles(id_clinica_servicio, fecha_hora_inicio, es_complementario)
            SELECT $1::uuid, inicio, $3::boolean FROM unnest($2::timestamptz[]) inicio`,
          [parametros.id_clinica_servicio, plan.crear, parametros.tipo === 'complementario']);
        }
      }
      const huella = hash.digest('hex');
      if (!confirmar) return responder(res, 200, { resumen, huella });
      if (req.body.huella !== huella) {
        return responder(res, 409, { error: 'La disponibilidad cambió. Actualiza la vista previa antes de confirmar.',
          codigo: 'PREVISUALIZACION_DESACTUALIZADA' });
      }
      if (!resumen.cupos_a_crear) {
        return responder(res, 409, { error: 'No hay cupos nuevos para publicar en este intervalo.' });
      }
      // La tabla histórica se conserva, ahora solo como referencia informativa.
      await consultar(`INSERT INTO agenda_quincenas(id_clinica_servicio,hasta) VALUES($1,$2)
        ON CONFLICT(id_clinica_servicio) DO UPDATE
        SET hasta=GREATEST(agenda_quincenas.hasta, EXCLUDED.hasta), publicada_en=NOW()`,
       [parametros.id_clinica_servicio, parametros.hasta]);
      const { rows: [vigencia] } = await consultar(
        'SELECT $1::timestamptz > clock_timestamp() AS valido', [primerInicioCreado]);
      if (!vigencia.valido) return responder(res, 409, { error: 'Un horario comenzó durante la generación. Actualiza la vista previa; no se publicaron cupos.' });
      presupuesto.comprobar();
      await client.query('COMMIT');
      return responder(res, 201, { mensaje: `Se generaron ${resumen.cupos_a_crear} cupos de una hora.`,
        cupos_creados: resumen.cupos_a_crear, resumen });
    } finally {
      presupuesto.cerrar();
      if (client) { await client.query('ROLLBACK').catch(() => {}); client.release(); }
    }
  });
  app.post('/api/clinicas/mi-agenda/generacion/previsualizar', ...soloClinica, generarPorPeriodo(false));
  app.post('/api/clinicas/mi-agenda/generacion', ...soloClinica, generarPorPeriodo(true));

  app.put('/api/clinicas/mi-agenda/horarios', ...soloClinica, envolver(async (req, res) => {
    const { horarios, error } = validarHorarios(req.body?.horarios);
    if (error) return responder(res, 400, { error });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: clinicas } = await client.query('SELECT estado_publicacion FROM clinicas WHERE id_clinica = $1 FOR UPDATE', [req.usuario.id]);
      if (!clinicas.length) return responder(res, 404, { error: 'Clínica no encontrada.' });
      if (clinicas[0].estado_publicacion !== 'aprobada') return responder(res, 409, { error: 'Estos horarios se editan desde la ficha hasta que la clínica sea aprobada.' });
      const errorGuardado = await guardarHorarios(client, req.usuario.id, horarios);
      if (errorGuardado) return responder(res, 400, { error: errorGuardado });
      const deshabilitados = await deshabilitarCuposLibres(client, req.usuario.id);
      await client.query('COMMIT');
      return responder(res, 200, { mensaje: 'Horario actualizado; las citas existentes se conservan.',
        cupos_deshabilitados: deshabilitados });
    } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  }));

  app.post('/api/clinicas/mi-agenda/espacios', ...soloClinica, envolver(async (req, res) => {
    return responder(res, 410, {
      error: 'La publicación individual fue retirada. Usa la generación por intervalo.',
      codigo: 'PUBLICACION_INDIVIDUAL_RETIRADA',
    });
  }));

  const cambiarSeleccion = (previsualizar, individual = false) => envolver(async (req, res) => {
    const datos = individual ? { ...req.body, ids_espacios: [req.params.id] } : req.body;
    const resultado = await gestionarCupos(pool, req.usuario.id, datos, { previsualizar, festivo: festivoNacional });
    return responder(res, resultado.status, resultado.body);
  });
  app.post('/api/clinicas/mi-agenda/espacios/seleccion/previsualizar', ...soloClinica, cambiarSeleccion(true));
  app.patch('/api/clinicas/mi-agenda/espacios/seleccion', ...soloClinica, cambiarSeleccion(false));
  app.patch('/api/clinicas/mi-agenda/espacios/:id', ...soloClinica, cambiarSeleccion(false, true));

  const errorRangoBloqueo = 'Elige una fecha válida a partir de hoy.';
  app.post('/api/clinicas/mi-agenda/bloqueos/previsualizar', ...soloClinica, envolver(async (req, res) => {
    const { fecha } = req.body || {};
    if (!fechaValida(fecha) || !await fechaBloqueable(pool, fecha)) {
      return responder(res, 400, { error: errorRangoBloqueo });
    }
    const id = req.usuario.id;
    const cupos = await cuposFuturosDelDia(pool, id, fecha);
    const citas = await citasFuturasDeCupos(pool, id, cupos);
    return responder(res, 200, { fecha, citas_afectadas: citas.length, huella: huellaBloqueo(id, fecha, citas) });
  }));

  app.post('/api/clinicas/mi-agenda/bloqueos', ...soloClinica, envolver(async (req, res) => {
    const { fecha, motivo, huella } = req.body || {};
    if (!fechaValida(fecha) || (motivo != null && (typeof motivo !== 'string' || motivo.length > 200)) ||
        (huella != null && (typeof huella !== 'string' || !/^[a-f0-9]{64}$/.test(huella)))) {
      return responder(res, 400, { error: 'Fecha, motivo o confirmación no válida.' });
    }
    const id = req.usuario.id;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [clinica] } = await client.query(
        'SELECT estado_publicacion FROM clinicas WHERE id_clinica = $1 FOR UPDATE', [id]);
      if (!clinica) return responder(res, 404, { error: 'No se encontró tu clínica.' });
      if (!esEstadoOperativo(clinica.estado_publicacion)) {
        return responder(res, 403, respuestaNoAprobada(clinica.estado_publicacion));
      }
      if (!await fechaBloqueable(client, fecha)) return responder(res, 400, { error: errorRangoBloqueo });
      const { rowCount: bloqueado } = await client.query(`SELECT 1 FROM clinicas_dias_bloqueados
        WHERE id_clinica = $1 AND fecha = $2`, [id, fecha]);
      if (bloqueado) return responder(res, 409, { error: 'Este día ya está bloqueado.' });

      // Bloquear los cupos antes de cancelar: una reserva concurrente usa el mismo bloqueo.
      const cupos = await cuposFuturosDelDia(client, id, fecha, { bloquear: true });
      const citas = await citasFuturasDeCupos(client, id, cupos, { bloquear: true });
      const cambioDeCitas = () => responder(res, 409, {
        codigo: 'CONFIRMACION_BLOQUEO_DESACTUALIZADA',
        error: 'Consulta las citas afectadas y vuelve a confirmar el bloqueo.',
      });
      if ((huella != null || citas.length) && huella !== huellaBloqueo(id, fecha, citas)) return cambioDeCitas();

      await client.query(`INSERT INTO clinicas_dias_bloqueados (id_clinica, fecha, motivo)
        VALUES ($1, $2::date, $3)`, [id, fecha, motivo?.trim() || null]);
      const canceladas = await cancelarCitasPorClinica(client, id, citas);
      if (canceladas.length !== citas.length) return cambioDeCitas();
      // El día bloqueado es una capa independiente: no sobrescribir bloqueos individuales.
      await client.query('COMMIT');
      return responder(res, 201, { mensaje: 'Día bloqueado.', citas_canceladas: canceladas.length });
    } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  }));

  app.delete('/api/clinicas/mi-agenda/bloqueos/:fecha', ...soloClinica, envolver(async (req, res) => {
    const { fecha } = req.params;
    if (!fechaValida(fecha)) return responder(res, 400, { error: errorRangoBloqueo });
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const { rows: [clinica] } = await db.query(
        'SELECT estado_publicacion FROM clinicas WHERE id_clinica=$1 FOR UPDATE', [req.usuario.id]);
      if (!clinica || !esEstadoOperativo(clinica.estado_publicacion)) {
        return responder(res, 403, respuestaNoAprobada(clinica?.estado_publicacion));
      }
      if (!await fechaBloqueable(db, fecha)) return responder(res, 400, { error: errorRangoBloqueo });
      await db.query('DELETE FROM clinicas_dias_bloqueados WHERE id_clinica=$1 AND fecha=$2', [req.usuario.id, fecha]);
      await db.query('COMMIT');
      return responder(res, 200, { mensaje: 'Día desbloqueado. Se conservan los horarios deshabilitados y las citas canceladas.' });
    } finally { await db.query('ROLLBACK').catch(() => {}); db.release(); }
  }));
}

module.exports = { registrarRutasAgendaClinica, festivoNacional };
