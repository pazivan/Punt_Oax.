const fs = require("node:fs/promises");
const path = require("node:path");
const { finCitaSql } = require('./estadosAtencion');
const { registrarAccionAdmin } = require('./auditoriaAdmin');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function procesarArchivosPendientes(pool, prepararCarpetaDocumentos, claves = null) {
  if (claves && !claves.length) return 0;
  const { rows } = claves
    ? await pool.query('SELECT clave_almacenamiento FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento = ANY($1::uuid[]) ORDER BY creado_en, clave_almacenamiento', [claves])
    : await pool.query('SELECT clave_almacenamiento FROM clinicas_documentos_pendientes_eliminacion ORDER BY creado_en, clave_almacenamiento');
  if (!rows.length) return 0;
  if (typeof prepararCarpetaDocumentos !== 'function') return rows.length;
  let carpeta;
  try {
    carpeta = await prepararCarpetaDocumentos();
  } catch (error) {
    console.error('No se pudo preparar la carpeta privada de documentos:', error.message);
    return rows.length;
  }
  let restantes = 0;
  for (const fila of rows) {
    const clave = String(fila.clave_almacenamiento);
    try {
      await fs.unlink(path.join(carpeta, clave));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        restantes++;
        console.error(`No se pudo eliminar el archivo privado ${clave}:`, error.message);
        continue;
      }
    }
    try {
      await pool.query('DELETE FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento=$1', [clave]);
    } catch (error) {
      restantes++;
      console.error(`No se pudo retirar el registro pendiente del archivo ${clave}:`, error.message);
    }
  }
  return restantes;
}

async function procesarYContar(pool, prepararCarpetaDocumentos, claves) {
  try {
    return await procesarArchivosPendientes(pool, prepararCarpetaDocumentos, claves);
  } catch (error) {
    console.error('No se pudieron procesar los archivos pendientes de documentos:', error.message);
    return claves.length;
  }
}

function respuestaEliminada(archivosNoEliminados) {
  const cuerpo = { mensaje: 'La clínica se eliminó permanentemente.' };
  if (archivosNoEliminados) {
    cuerpo.advertencia = 'La clínica se eliminó, pero no se pudieron eliminar todos los archivos de sus documentos; consulta a administración para retirarlos.';
  }
  return { status: 200, body: cuerpo };
}

async function eliminarClinica(pool, opciones) {
  // La actividad normal del navegador puede actualizar una sesión mientras se
  // verifica la contraseña. Repetir la transacción completa usa datos actuales,
  // conserva todos los bloqueos y vuelve a comprobar contraseña y restricciones.
  for (let intento = 0; intento < 3; intento++) {
    try {
      return await intentarEliminarClinica(pool, opciones);
    } catch (error) {
      if (!['40001', '40P01'].includes(error.code)) throw error;
    }
  }
  return { status: 409, body: { codigo: 'ELIMINACION_CONCURRENTE',
    error: 'La cuenta se está actualizando en otra solicitud. No se eliminó la clínica. Vuelve a intentarlo en unos momentos.' } };
}

async function intentarEliminarClinica(pool, { idClinica, actor, password, verificarPassword, prepararCarpetaDocumentos }) {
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
  let clavesDocumentos = [];
  let commitIntentado = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const auth = await client.query(`SELECT password_hash FROM ${tabla} WHERE ${campo} = $1`, [actor.id]);
    if (!auth.rows[0]?.password_hash || !await verificarPassword(password, auth.rows[0].password_hash)) {
      await client.query('ROLLBACK');
      return { status: 403, body: { codigo: 'PASSWORD_INCORRECTA', error: 'La contraseña actual no es correcta.' } };
    }
    const clinica = await client.query('SELECT id_clinica FROM clinicas WHERE id_clinica = $1 FOR UPDATE', [idClinica]);
    if (!clinica.rows[0]) { await client.query('ROLLBACK'); return { status: 404, body: { error: 'Clínica no encontrada.' } }; }
    // Estos bloqueos impiden que se añadan servicios, cupos o citas durante la comprobación.
    await client.query('SELECT id_clinica_servicio FROM clinicas_servicios WHERE id_clinica = $1 FOR UPDATE', [idClinica]);
    await client.query(`SELECT e.id_espacio FROM espacios_disponibles e JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1 FOR UPDATE OF e`, [idClinica]);
    const { rows: [vinculos] } = await client.query(`SELECT
      EXISTS (SELECT 1 FROM solicitudes_clinicas WHERE id_clinica=$1 AND estado='pendiente') AS solicitudes_pendientes,
      EXISTS (SELECT 1 FROM citas c JOIN espacios_disponibles e ON e.id_espacio=c.id_espacio JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1 AND c.estado='confirmada') AS citas,
      EXISTS (SELECT 1 FROM espacios_disponibles e JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio
        WHERE s.id_clinica=$1 AND e.habilitado AND ${finCitaSql('e.fecha_hora_inicio')} > now()
          AND NOT EXISTS (SELECT 1 FROM clinicas_dias_bloqueados b WHERE b.id_clinica=s.id_clinica
            AND b.fecha=(e.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date)) AS cupos`, [idClinica]);
    const motivos = [];
    if (vinculos.citas) motivos.push('tiene citas activas');
    if (vinculos.cupos) motivos.push('tiene cupos futuros habilitados');
    if (vinculos.solicitudes_pendientes) motivos.push('tiene una solicitud pendiente de revisión');
    if (motivos.length) {
      await client.query('ROLLBACK');
      return { status: 409, body: { error: `No se puede eliminar: ${motivos.join(', ')}.`, motivos } };
    }
    const documentos = await client.query('SELECT clave_almacenamiento FROM clinicas_documentos WHERE id_clinica=$1 FOR UPDATE', [idClinica]);
    clavesDocumentos = documentos.rows.map((fila) => String(fila.clave_almacenamiento));
    if (clavesDocumentos.length) {
      await client.query('INSERT INTO clinicas_documentos_pendientes_eliminacion(clave_almacenamiento) SELECT unnest($1::uuid[]) ON CONFLICT (clave_almacenamiento) DO NOTHING', [clavesDocumentos]);
    }
    await client.query("DELETE FROM desafios_correo WHERE rol='clinica' AND cuenta_id=$1", [idClinica]);
    await client.query("DELETE FROM sesiones_activas WHERE rol='clinica' AND cuenta_id=$1", [idClinica]);
    await client.query("DELETE FROM enlaces_cuentas_admin WHERE rol='clinica' AND cuenta_id=$1", [idClinica]);
    await client.query(`DELETE FROM citas WHERE id_espacio IN (
      SELECT e.id_espacio FROM espacios_disponibles e JOIN clinicas_servicios s
      ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1)`, [idClinica]);
    await client.query('DELETE FROM clinicas WHERE id_clinica=$1', [idClinica]);
    if (actor.rol === 'administrador') await registrarAccionAdmin(client,actor.id,'clinica',idClinica,'eliminar');
    commitIntentado = true;
    await client.query('COMMIT');
    return respuestaEliminada(await procesarYContar(pool, prepararCarpetaDocumentos, clavesDocumentos));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (commitIntentado) {
      try {
        const { rows } = await pool.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [idClinica]);
        if (!rows.length) return respuestaEliminada(await procesarYContar(pool, prepararCarpetaDocumentos, clavesDocumentos));
      } catch (errorComprobacion) {
        console.error('No se pudo comprobar si la clínica se eliminó:', errorComprobacion.message);
      }
    }
    if (error.code === '23503') {
      console.error('Registro vinculado impide eliminar la clínica:', error.constraint);
      return { status: 409, body: { codigo: 'CLINICA_CON_DATOS_VINCULADOS',
        error: 'Un registro relacionado impide eliminar la clínica. No se realizó la eliminación; consulta a administración.' } };
    }
    throw error;
  } finally { client.release(); }
}

function registrarEliminacionClinica(app, { pool, autenticarToken, requerirRol, verificarPassword, limiteIp, prepararCarpetaDocumentos }) {
  const ejecutar = async (req, res) => {
    try {
      if (!await limiteIp(req, 'verificar')) return res.status(429).json({ error: 'Demasiadas solicitudes. Inténtalo más tarde.' });
      const idClinica = req.usuario.rol === 'clinica' ? req.usuario.id : req.params.id;
      const resultado = await eliminarClinica(pool, { idClinica, actor: req.usuario, password: req.body?.password, verificarPassword, prepararCarpetaDocumentos });
      return res.status(resultado.status).json(resultado.body);
    } catch (error) {
      console.error('Error al eliminar clínica:', error.message);
      return res.status(500).json({ error: 'No se pudo eliminar la clínica.' });
    }
  };
  procesarArchivosPendientes(pool, prepararCarpetaDocumentos)
    .then((restantes) => { if (restantes) console.error(`Quedan ${restantes} archivo(s) privado(s) de documentos pendientes de eliminación.`); })
    .catch((error) => console.error('No se pudieron procesar los archivos pendientes de documentos:', error.message));
  app.delete('/api/clinicas/mi-cuenta', autenticarToken, requerirRol(['clinica']), ejecutar);
  app.delete('/api/admin/clinicas/:id', autenticarToken, requerirRol(['administrador']), ejecutar);
}
module.exports = { eliminarClinica, procesarArchivosPendientes, registrarEliminacionClinica };
