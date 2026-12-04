const { DURACION_CITA_MINUTOS } = require('./horarios');
const { validarTransicionEstadoCita } = require('./validacionesCitas');

// Expresiones SQL internas, nunca identificadores proporcionados por el cliente.
const finCitaSql = inicio => `((${inicio}) + INTERVAL '${DURACION_CITA_MINUTOS} minutes')`;
const citaConcluidaSql = (inicio, ahora = 'clock_timestamp()') => `(${finCitaSql(inicio)} <= (${ahora}))`;
const revisionAtencionSql = idCita =>
  `(COALESCE((SELECT MAX(ha.id_cambio) FROM citas_historial_atencion ha WHERE ha.id_cita = ${idCita}), 0)::text)`;
const respuesta = (status, body) => ({ status, body });

function revisionValida(revision) {
  if (!['number', 'string'].includes(typeof revision)) return false;
  if (typeof revision === 'number' && !Number.isSafeInteger(revision)) return false;
  const texto = String(revision);
  return /^(0|[1-9]\d{0,18})$/.test(texto) && BigInt(texto) <= 9223372036854775807n;
}

// El controlador ya bloqueó la clínica y la cita y leyó el reloj después de esperar.
async function registrarAtencion(db, idClinica, idCita, actual, cuerpo, concluida) {
  if (actual.estado === 'cancelada') return respuesta(409, { error: 'La cita ya está cancelada; no se puede cambiar.' });
  if (!concluida) return respuesta(409, { error: 'Espera a que concluya la hora completa de atención de la cita.' });
  if (!revisionValida(cuerpo.revision_esperada) ||
      (cuerpo.confirmar_correccion !== undefined && typeof cuerpo.confirmar_correccion !== 'boolean')) {
    return respuesta(400, { error: 'Actualiza los detalles de la cita antes de registrar la atención.' });
  }
  const { rows: [registro] } = await db.query(
    `SELECT ${revisionAtencionSql('$1::uuid')} AS revision_estado`, [idCita]);
  const revision = registro.revision_estado;
  const esperada = String(cuerpo.revision_esperada);
  if (revision !== esperada) {
    const { rows: [anterior] } = await db.query(`SELECT id_cambio::text AS revision_estado
      FROM citas_historial_atencion WHERE id_cita=$1 AND revision_anterior=$2::bigint
        AND estado_nuevo=$3 AND cuenta_responsable=$4`,
    [idCita, esperada, cuerpo.estado, idClinica]);
    if (anterior?.revision_estado === revision && actual.estado === cuerpo.estado) {
      return respuesta(200, { mensaje: 'La atención ya se había registrado.', repetida: true,
        cita: { id_cita: idCita, estado: actual.estado, revision_estado: revision } });
    }
    return respuesta(409, { codigo: 'ESTADO_CITA_DESACTUALIZADO',
      error: 'Otra solicitud modificó esta cita. Actualiza los detalles antes de confirmar nuevamente.' });
  }
  if (actual.estado === cuerpo.estado) {
    return respuesta(200, { mensaje: 'La cita ya tiene esa clasificación.', repetida: true,
      cita: { id_cita: idCita, estado: actual.estado, revision_estado: revision } });
  }
  const validacion = validarTransicionEstadoCita({
    rol: 'clinica', estadoActual: actual.estado, nuevoEstado: cuerpo.estado,
    esConcluida: concluida, confirmarCorreccion: cuerpo.confirmar_correccion === true,
  });
  if (!validacion.valida) return respuesta(validacion.status, { error: validacion.motivo });
  const { rows: [cita] } = await db.query(`WITH cambio AS (
    UPDATE citas SET estado=$1 WHERE id_cita=$2 AND estado=$3
    RETURNING id_cita, estado, fecha_reserva
  ), historial AS (
    INSERT INTO citas_historial_atencion
      (id_cita, revision_anterior, estado_anterior, estado_nuevo, cuenta_responsable)
    SELECT id_cita, $5::bigint, $3, $1, $4::uuid FROM cambio
    RETURNING id_cambio::text AS revision_estado, realizado_en
  ) SELECT cambio.*, historial.revision_estado, historial.realizado_en FROM cambio CROSS JOIN historial`,
  [cuerpo.estado, idCita, actual.estado, idClinica, esperada]);
  if (!cita) return respuesta(409, { error: 'La clasificación cambió. Actualiza los detalles de la cita.' });
  return respuesta(200, { mensaje: actual.estado === 'confirmada'
    ? 'Atención registrada.' : 'Clasificación corregida. El historial anterior se conserva.', cita });
}

module.exports = { finCitaSql, citaConcluidaSql, revisionAtencionSql, revisionValida, registrarAtencion };
