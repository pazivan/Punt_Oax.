const { deshabilitarCuposSinReserva, soloHorarioNocturnoSql } = require('../horarios');
const { citasFuturasDeCupos, cancelarCitasPorClinica } = require('../cancelacionesClinica');

async function revisarCuposNocturnos(pool, { aplicar = false } = {}) {
  const { rows: clinicas } = await pool.query(`SELECT DISTINCT id_clinica
    FROM horarios_atencion WHERE cruza_medianoche ORDER BY id_clinica`);
  const resumen = {
    cupos_nocturnos_futuros: 0, citas_afectadas: 0, citas_canceladas: 0, cupos_deshabilitados: 0,
    detalle: [],
  };
  for (const { id_clinica } of clinicas) {
    const db = await pool.connect();
    try {
      await db.query(aplicar ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (aplicar) {
        await db.query('SELECT id_clinica FROM clinicas WHERE id_clinica = $1 FOR UPDATE', [id_clinica]);
      }
      const { rows } = await db.query(`SELECT ed.id_espacio, ed.fecha_hora_inicio, ed.habilitado
        FROM espacios_disponibles ed JOIN clinicas_servicios cs USING (id_clinica_servicio)
        WHERE cs.id_clinica = $1 AND ed.fecha_hora_inicio > clock_timestamp()
          AND ${soloHorarioNocturnoSql('ed.fecha_hora_inicio', 'cs.id_clinica', { complementario: 'ed.es_complementario' })}
        ORDER BY ed.id_espacio ${aplicar ? 'FOR UPDATE OF ed' : ''}`, [id_clinica]);
      const cupos = rows.map(cupo => cupo.id_espacio);
      const citas = await citasFuturasDeCupos(db, id_clinica, cupos, { bloquear: aplicar });
      if (cupos.length) {
        const { rows: reservas } = await db.query(`SELECT id_espacio, id_cita
          FROM citas WHERE id_cita = ANY($1::uuid[])`, [citas]);
        const porCupo = new Map(reservas.map(cita => [cita.id_espacio, cita.id_cita]));
        resumen.detalle.push({
          id_clinica,
          cupos: rows.map(cupo => ({ ...cupo, id_cita: porCupo.get(cupo.id_espacio) || null })),
        });
      }
      if (aplicar) {
        const canceladas = await cancelarCitasPorClinica(db, id_clinica, citas);
        if (canceladas.length !== citas.length) {
          throw new Error('Una cita dejó de ser futura durante la operación. Vuelve a revisar antes de aplicar.');
        }
        resumen.citas_canceladas += canceladas.length;
        resumen.cupos_deshabilitados += await deshabilitarCuposSinReserva(db, cupos);
      }
      await db.query('COMMIT');
      resumen.cupos_nocturnos_futuros += cupos.length;
      resumen.citas_afectadas += citas.length;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }
  return resumen;
}

if (require.main === module) {
  const modo = process.argv[2];
  if (process.argv.length !== 3 || !['--preview', '--apply'].includes(modo)) {
    console.error('Uso: node scripts/deshabilitar-cupos-nocturnos.js --preview | --apply');
    process.exitCode = 1;
  } else {
    const pool = require('../db');
    revisarCuposNocturnos(pool, { aplicar: modo === '--apply' })
      .then(resumen => console.log(JSON.stringify({ modo, ...resumen }, null, 2)))
      .catch(error => {
        console.error('No se pudo completar la deshabilitación:', error.message);
        process.exitCode = 1;
      })
      .finally(() => pool.end());
  }
}

module.exports = { revisarCuposNocturnos };
