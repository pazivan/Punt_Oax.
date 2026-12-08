const { permitido, plantillaCancelacionPaciente } = require('./correo');

async function procesarCorreosCancelacion(pool, proveedor, { limite = 10 } = {}) {
  if (!proveedor?.listo()) return { enviadas: 0, omitidas: 0, pendientes: 0 };
  const resultado = { enviadas: 0, omitidas: 0, pendientes: 0 };
  for (let i = 0; i < limite; i++) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      // El aviso se crea con la cancelación en la misma transacción. Otro worker
      // no puede enviar este aviso mientras conservamos su bloqueo.
      const { rows: [aviso] } = await db.query(`SELECT a.id_cita FROM avisos_cancelacion_cita a
        WHERE a.correo_estado='pendiente' AND a.correo_proximo_intento <= clock_timestamp()
        ORDER BY a.correo_proximo_intento, a.creado_en, a.id_cita
        LIMIT 1 FOR UPDATE OF a SKIP LOCKED`);
      if (!aviso) { await db.query('COMMIT'); break; }
      const { rows: [cita] } = await db.query(`SELECT ci.id_cita, ci.codigo_referencia, ci.estado,
        ed.fecha_hora_inicio, cl.nombre AS nombre_clinica,
        u.correo, u.correo_verificado_en, u.activo
        FROM citas ci JOIN espacios_disponibles ed USING(id_espacio)
        JOIN clinicas_servicios cs USING(id_clinica_servicio) JOIN clinicas cl USING(id_clinica)
        JOIN usuarios u USING(id_usuario) WHERE ci.id_cita=$1`, [aviso.id_cita]);
      if (!cita || cita.estado !== 'cancelada' || !cita.activo || !cita.correo_verificado_en || !permitido(cita.correo)) {
        await db.query("UPDATE avisos_cancelacion_cita SET correo_estado='omitida' WHERE id_cita=$1", [aviso.id_cita]);
        resultado.omitidas++;
      } else {
        let enviada = false;
        try {
          await proveedor.enviar(cita.correo, plantillaCancelacionPaciente(cita));
          enviada = true;
        } catch { /* El proveedor puede recuperarse; el aviso sigue guardado. */ }
        if (enviada) {
          await db.query(`UPDATE avisos_cancelacion_cita SET correo_estado='enviada',
            correo_intentos=correo_intentos+1, correo_enviado_en=clock_timestamp() WHERE id_cita=$1`, [aviso.id_cita]);
          resultado.enviadas++;
        } else {
          // Conservar el aviso y reintentar, sin registrar direcciones ni respuestas del proveedor.
          await db.query(`UPDATE avisos_cancelacion_cita SET correo_intentos=correo_intentos+1,
            correo_proximo_intento=clock_timestamp() + LEAST(3600,30*power(2,LEAST(correo_intentos,7))) * interval '1 second'
            WHERE id_cita=$1`, [aviso.id_cita]);
          resultado.pendientes++;
        }
      }
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { db.release(); }
  }
  return resultado;
}

function iniciarCorreosCancelacion(pool, proveedor) {
  let ocupado = false;
  let detenido = false;
  const procesar = async () => {
    if (ocupado || detenido) return;
    ocupado = true;
    try { await procesarCorreosCancelacion(pool, proveedor); }
    catch (error) { console.error('No se pudo procesar el correo de cancelación:', error.code || error.name); }
    finally { ocupado = false; }
  };
  const intervalo = setInterval(procesar, 15000);
  intervalo.unref?.();
  procesar();
  return () => { detenido = true; clearInterval(intervalo); };
}
module.exports = { procesarCorreosCancelacion, iniciarCorreosCancelacion };
