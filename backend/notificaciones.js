const { esUuid } = require('./validacionesCitas');

// No perder microsegundos al convertir TIMESTAMPTZ a Date en el driver de pg.
const versionAvisoSql = campo =>
  `to_char(${campo} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function contarPendientes(db, id, rol) {
  if (rol === 'usuario') {
    const { rows: [fila] } = await db.query(`SELECT count(*)::int AS pendientes FROM citas ci
      JOIN espacios_disponibles ed ON ed.id_espacio=ci.id_espacio
      LEFT JOIN avisos_cancelacion_cita ac ON ac.id_cita=ci.id_cita
      WHERE ci.id_usuario=$1 AND (
        (ci.estado='confirmada' AND ed.fecha_hora_inicio >= clock_timestamp()
          AND ci.recordatorio_visto_para IS DISTINCT FROM ed.fecha_hora_inicio)
        OR (ci.estado='cancelada' AND ac.id_cita IS NOT NULL AND ac.visto_en IS NULL))`, [id]);
    return fila.pendientes;
  }
  const { rows: [fila] } = await db.query(`SELECT count(*)::int AS pendientes FROM solicitudes_clinicas
    WHERE id_clinica=$1 AND estado IN ('aprobada','rechazada')
      AND resolucion_vista_para IS DISTINCT FROM COALESCE(fecha_resolucion,fecha_solicitud)`, [id]);
  return fila.pendientes;
}

function validarAvisos(avisos, rol) {
  if (!Array.isArray(avisos) || avisos.length > 100) return 400;
  for (const aviso of avisos) {
    if (!aviso || !esUuid(aviso.id) || typeof aviso.version !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(aviso.version) ||
        !Number.isFinite(Date.parse(aviso.version))) return 400;
    if (!(rol === 'usuario' ? ['recordatorio', 'cancelacion'] : ['resolucion']).includes(aviso.tipo)) return 403;
  }
  return null;
}

async function reconocerAvisos(pool, id, rol, avisos) {
  const invalido = validarAvisos(avisos, rol);
  if (invalido) return { status: invalido, body: { error: 'Avisos no válidos para esta cuenta.' } };
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Orden estable: peticiones superpuestas no toman las filas en orden inverso.
    const unicos = [...new Map(avisos.map(a => [`${a.tipo}:${a.id}`, a])).values()]
      .sort((a, b) => `${a.tipo}:${a.id}`.localeCompare(`${b.tipo}:${b.id}`));
    for (const a of unicos) {
      if (a.tipo === 'recordatorio') {
        await db.query(`UPDATE citas ci SET recordatorio_visto_para=ed.fecha_hora_inicio
          FROM espacios_disponibles ed WHERE ci.id_espacio=ed.id_espacio AND ci.id_cita=$1
          AND ci.id_usuario=$2 AND ci.estado='confirmada' AND ed.fecha_hora_inicio >= clock_timestamp()
          AND ${versionAvisoSql('ed.fecha_hora_inicio')}=$3
          AND ci.recordatorio_visto_para IS DISTINCT FROM ed.fecha_hora_inicio`, [a.id, id, a.version]);
      } else if (a.tipo === 'cancelacion') {
        await db.query(`UPDATE avisos_cancelacion_cita ac SET visto_en=clock_timestamp()
          FROM citas ci WHERE ac.id_cita=ci.id_cita AND ci.id_cita=$1 AND ci.id_usuario=$2
          AND ci.estado='cancelada' AND ${versionAvisoSql('ac.creado_en')}=$3 AND ac.visto_en IS NULL`,
        [a.id, id, a.version]);
      } else {
        await db.query(`UPDATE solicitudes_clinicas SET resolucion_vista_para=COALESCE(fecha_resolucion,fecha_solicitud)
          WHERE id_solicitud=$1 AND id_clinica=$2 AND estado IN ('aprobada','rechazada')
          AND ${versionAvisoSql('COALESCE(fecha_resolucion,fecha_solicitud)')}=$3
          AND resolucion_vista_para IS DISTINCT FROM COALESCE(fecha_resolucion,fecha_solicitud)`,
        [a.id, id, a.version]);
      }
    }
    const pendientes = await contarPendientes(db, id, rol);
    await db.query('COMMIT');
    return { status: 200, body: { pendientes } };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

function registrarRutasNotificaciones(app, { pool, autenticarToken, requerirRol }) {
  const permisos = [autenticarToken, requerirRol(['usuario', 'clinica'])];
  const manejar = accion => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const resultado = await accion(req);
      return res.status(resultado.status).json(resultado.body);
    } catch (error) {
      console.error('Error al consultar o reconocer avisos:', error.message);
      return res.status(500).json({ error: 'No se pudo actualizar el estado de los avisos.' });
    }
  };
  app.get('/api/notificaciones/pendientes', ...permisos, manejar(async req => ({
    status: 200, body: { pendientes: await contarPendientes(pool, req.usuario.id, req.usuario.rol) },
  })));
  app.patch('/api/notificaciones/vistas', ...permisos, manejar(req =>
    reconocerAvisos(pool, req.usuario.id, req.usuario.rol, req.body?.avisos)));
}

module.exports = { versionAvisoSql, contarPendientes, validarAvisos, reconocerAvisos, registrarRutasNotificaciones };
