const { createHash } = require('node:crypto');
const { esUuid } = require('./validacionesCitas');
const { fechaValida, enHorarioReservableSql, soloHorarioNocturnoSql } = require('./horarios');
const { esEstadoOperativo, respuestaNoAprobada } = require('./clinicasEstado');
const { citasFuturasDeCupos, cancelarCitasPorClinica } = require('./cancelacionesClinica');

const respuesta = (status, body) => ({ status, body });

// La confirmación queda ligada a la selección y al conjunto exacto de reservas.
function huellaSeleccion(idClinica, fecha, ids, citas) {
  return createHash('sha256').update(JSON.stringify([idClinica, fecha, [...ids].sort(), citas])).digest('hex');
}

async function gestionarCupos(pool, idClinica, datos, { previsualizar = false, festivo } = {}) {
  const { ids_espacios: ids, fecha, habilitado, huella } = datos || {};
  if (!Array.isArray(ids) || !ids.length || !ids.every(esUuid) || new Set(ids).size !== ids.length ||
      (fecha !== undefined && (!fechaValida(fecha) || fecha < '0001-01-01')) ||
      (!previsualizar && typeof habilitado !== 'boolean') ||
      (huella != null && (typeof huella !== 'string' || !/^[a-f0-9]{64}$/.test(huella)))) {
    return respuesta(400, { error: 'Selecciona horarios válidos de una misma jornada, sin repetirlos.' });
  }
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const { rows: [clinica] } = await db.query(
      'SELECT estado_publicacion FROM clinicas WHERE id_clinica=$1 FOR UPDATE', [idClinica]);
    if (!clinica) return respuesta(404, { error: 'Clínica no encontrada.' });
    if (!esEstadoOperativo(clinica.estado_publicacion)) return respuesta(403, respuestaNoAprobada(clinica.estado_publicacion));
    const { rows: cupos } = await db.query(`SELECT ed.id_espacio, ed.id_clinica_servicio, ed.fecha_hora_inicio,
      (ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date::text AS fecha,
      ed.fecha_hora_inicio > clock_timestamp() AS futuro
      FROM espacios_disponibles ed JOIN clinicas_servicios cs USING(id_clinica_servicio)
      WHERE cs.id_clinica=$1 AND ed.id_espacio=ANY($2::uuid[])
      ORDER BY ed.id_espacio FOR UPDATE OF ed`, [idClinica, ids]);
    if (cupos.length !== ids.length) return respuesta(404, { error: 'No se encontraron todos los horarios en tu clínica.' });
    const jornada = fecha ?? cupos[0].fecha;
    if (cupos.some(cupo => cupo.fecha !== jornada || !cupo.futuro)) {
      return respuesta(409, { error: 'Solo puedes modificar horarios futuros de una misma jornada.' });
    }
    const citas = await citasFuturasDeCupos(db, idClinica, ids, { bloquear: !previsualizar });
    if (previsualizar) {
      return respuesta(200, { fecha: jornada, ids_espacios: [...ids].sort(),
        citas_afectadas: citas.length, huella: huellaSeleccion(idClinica, jornada, ids, citas) });
    }
    if (habilitado) {
      if (festivo(jornada)) return respuesta(409, { error: 'No se pueden ofrecer cupos en un día no laborable.' });
      const { rowCount: bloqueado } = await db.query(`SELECT 1 FROM clinicas_dias_bloqueados
        WHERE id_clinica=$1 AND fecha=$2`, [idClinica, jornada]);
      if (bloqueado) return respuesta(409, { error: 'Desbloquea primero la jornada completa.' });
      const { rows: invalidos } = await db.query(`SELECT ed.id_espacio FROM espacios_disponibles ed
        WHERE ed.id_espacio=ANY($1::uuid[]) AND (
          NOT ${enHorarioReservableSql('ed.fecha_hora_inicio', '$2::uuid', { complementario: 'ed.es_complementario' })}
          OR EXISTS(SELECT 1 FROM citas ci WHERE ci.id_espacio=ed.id_espacio AND ci.estado <> 'cancelada')
          OR EXISTS(SELECT 1 FROM espacios_disponibles otro
            WHERE otro.id_clinica_servicio=ed.id_clinica_servicio AND otro.id_espacio<>ed.id_espacio
              AND ((otro.habilitado AND NOT ${soloHorarioNocturnoSql('otro.fecha_hora_inicio', '$2::uuid', { complementario: 'otro.es_complementario' })})
                OR otro.id_espacio=ANY($1::uuid[])
                OR EXISTS(SELECT 1 FROM citas ci WHERE ci.id_espacio=otro.id_espacio AND ci.estado <> 'cancelada'))
              AND otro.fecha_hora_inicio < ed.fecha_hora_inicio + INTERVAL '1 hour'
              AND otro.fecha_hora_inicio + INTERVAL '1 hour' > ed.fecha_hora_inicio)
        )`, [ids, idClinica]);
      if (invalidos.length) return respuesta(409, { error: 'La selección incluye horarios reservados, fuera del horario permitido o superpuestos.' });
    } else if ((huella != null || citas.length) && huella !== huellaSeleccion(idClinica, jornada, ids, citas)) {
      return respuesta(409, { codigo: 'CONFIRMACION_BLOQUEO_DESACTUALIZADA',
        error: 'Consulta las citas afectadas y vuelve a confirmar el bloqueo de horarios.' });
    }
    const canceladas = habilitado ? [] : await cancelarCitasPorClinica(db, idClinica, citas);
    if (canceladas.length !== (habilitado ? 0 : citas.length)) {
      return respuesta(409, { error: 'Una cita dejó de ser futura. Vuelve a consultar los horarios.' });
    }
    const { rowCount } = await db.query(`UPDATE espacios_disponibles SET habilitado=$2
      WHERE id_espacio=ANY($1::uuid[]) AND fecha_hora_inicio > clock_timestamp()`, [ids, habilitado]);
    if (rowCount !== ids.length) return respuesta(409, { error: 'Un horario ya comenzó. Actualiza la agenda.' });
    await db.query('COMMIT');
    return respuesta(200, { mensaje: habilitado ? 'Horarios desbloqueados.' : 'Horarios bloqueados.',
      cupos_actualizados: rowCount, citas_canceladas: canceladas.length });
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    db.release();
  }
}

module.exports = { gestionarCupos };
