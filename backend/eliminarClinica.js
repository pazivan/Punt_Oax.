const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function eliminarClinica(pool, { idClinica, actor, password, verificarPassword }) {
  if (!UUID.test(idClinica || '')) return { status: 400, body: { error: 'Identificador de clínica no válido.' } };
  if (!['clinica', 'administrador'].includes(actor?.rol) || (actor.rol === 'clinica' && actor.id !== idClinica)) {
    return { status: 403, body: { error: 'No tienes permiso para eliminar esta clínica.' } };
  }
  if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 1024) {
    return { status: 400, body: { error: 'Ingresa tu contraseña actual.' } };
  }
  const tabla = actor.rol === 'clinica' ? 'clinicas' : 'administradores';
  const campo = actor.rol === 'clinica' ? 'id_clinica' : 'id_administrador';
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const auth = await client.query(`SELECT password_hash FROM ${tabla} WHERE ${campo} = $1`, [actor.id]);
    if (!auth.rows[0]?.password_hash || !await verificarPassword(password, auth.rows[0].password_hash)) {
      await client.query('ROLLBACK');
      return { status: 403, body: { codigo: 'PASSWORD_INCORRECTA', error: 'La contraseña actual no es correcta.' } };
    }
    const clinica = await client.query('SELECT id_clinica, estado_publicacion FROM clinicas WHERE id_clinica = $1 FOR UPDATE', [idClinica]);
    if (!clinica.rows[0]) { await client.query('ROLLBACK'); return { status: 404, body: { error: 'Clínica no encontrada.' } }; }
    // Estos bloqueos impiden que se añadan servicios, cupos o citas durante la comprobación.
    await client.query('SELECT id_clinica_servicio FROM clinicas_servicios WHERE id_clinica = $1 FOR UPDATE', [idClinica]);
    await client.query(`SELECT e.id_espacio FROM espacios_disponibles e JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1 FOR UPDATE OF e`, [idClinica]);
    const { rows: [vinculos] } = await client.query(`SELECT
      EXISTS (SELECT 1 FROM solicitudes_clinicas WHERE id_clinica=$1) AS solicitudes,
      EXISTS (SELECT 1 FROM clinicas_documentos WHERE id_clinica=$1) AS documentos,
      EXISTS (SELECT 1 FROM citas c JOIN espacios_disponibles e ON e.id_espacio=c.id_espacio JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1) AS citas,
      EXISTS (SELECT 1 FROM espacios_disponibles e JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1 AND e.habilitado AND e.fecha_hora_inicio >= now()) AS cupos`, [idClinica]);
    const motivos = [];
    if (clinica.rows[0].estado_publicacion !== 'borrador') motivos.push('la clínica no está en borrador');
    if (vinculos.citas) motivos.push('tiene citas o historial de citas');
    if (vinculos.cupos) motivos.push('tiene cupos futuros habilitados');
    if (vinculos.solicitudes) motivos.push('tiene solicitudes de revisión');
    if (vinculos.documentos) motivos.push('tiene documentos de revisión');
    if (motivos.length) {
      await client.query('ROLLBACK');
      return { status: 409, body: { error: `No se puede eliminar: ${motivos.join(', ')}.`, motivos } };
    }
    await client.query("DELETE FROM desafios_correo WHERE rol='clinica' AND cuenta_id=$1", [idClinica]);
    await client.query("DELETE FROM sesiones_activas WHERE rol='clinica' AND cuenta_id=$1", [idClinica]);
    await client.query('DELETE FROM clinicas WHERE id_clinica=$1', [idClinica]);
    await client.query('COMMIT');
    return { status: 200, body: { mensaje: 'La clínica se eliminó permanentemente.' } };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (['23503', '40001', '40P01'].includes(error.code)) return { status: 409, body: { error: 'No se puede eliminar la clínica porque tiene datos vinculados o cambió durante la operación. Vuelve a intentarlo o consulta a administración.' } };
    throw error;
  } finally { client.release(); }
}

function registrarEliminacionClinica(app, { pool, autenticarToken, requerirRol, verificarPassword, limiteIp }) {
  const ejecutar = async (req, res) => {
    try {
      if (!await limiteIp(req, 'verificar')) return res.status(429).json({ error: 'Demasiadas solicitudes. Inténtalo más tarde.' });
      const idClinica = req.usuario.rol === 'clinica' ? req.usuario.id : req.params.id;
      const resultado = await eliminarClinica(pool, { idClinica, actor: req.usuario, password: req.body?.password, verificarPassword });
      return res.status(resultado.status).json(resultado.body);
    } catch (error) {
      console.error('Error al eliminar clínica:', error.message);
      return res.status(500).json({ error: 'No se pudo eliminar la clínica.' });
    }
  };
  app.delete('/api/clinicas/mi-cuenta', autenticarToken, requerirRol(['clinica']), ejecutar);
  app.delete('/api/admin/clinicas/:id', autenticarToken, requerirRol(['administrador']), ejecutar);
}
module.exports = { eliminarClinica, registrarEliminacionClinica };
