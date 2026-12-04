async function citasFuturasDeCupos(db, idClinica, idsCupos, { bloquear = false } = {}) {
  const { rows } = await db.query(`SELECT ci.id_cita
    FROM citas ci
    JOIN espacios_disponibles ed USING (id_espacio)
    JOIN clinicas_servicios cs USING (id_clinica_servicio)
    WHERE cs.id_clinica = $1 AND ed.id_espacio = ANY($2::uuid[])
      AND ci.estado = 'confirmada' AND ed.fecha_hora_inicio > clock_timestamp()
    ORDER BY ci.id_cita ${bloquear ? 'FOR UPDATE OF ci' : ''}`, [idClinica, idsCupos]);
  return rows.map(cita => cita.id_cita);
}

// Usar dentro de la transacción de la operación que originó la cancelación.
// Solo las transiciones efectivas emiten aviso; la PK protege la unicidad.
async function cancelarCitasPorClinica(db, idClinica, idsCitas) {
  if (!idsCitas.length) return [];
  const { rows } = await db.query(`WITH canceladas AS (
    UPDATE citas ci SET estado = 'cancelada'
    FROM espacios_disponibles ed JOIN clinicas_servicios cs USING (id_clinica_servicio)
    WHERE ci.id_espacio = ed.id_espacio AND cs.id_clinica = $1 AND ci.id_cita = ANY($2::uuid[])
      AND ci.estado = 'confirmada' AND ed.fecha_hora_inicio > clock_timestamp()
    RETURNING ci.id_cita, ci.estado, ci.fecha_reserva
  ), avisos AS (
    INSERT INTO avisos_cancelacion_cita (id_cita)
    SELECT id_cita FROM canceladas ON CONFLICT (id_cita) DO NOTHING
  )
  SELECT * FROM canceladas`, [idClinica, idsCitas]);
  return rows;
}

module.exports = { citasFuturasDeCupos, cancelarCitasPorClinica };
