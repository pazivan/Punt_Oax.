const { esUuid } = require('./validacionesCitas');

// No perder microsegundos al convertir TIMESTAMPTZ a Date en el driver de pg.
const versionAvisoSql = campo =>
  `to_char(${campo} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function contarPendientes(db, id, rol) {
  if (rol === 'administrador') {
    const { rows: [fila] } = await db.query(`SELECT count(*)::int AS pendientes
      FROM solicitudes_clinicas sc JOIN clinicas c ON c.id_clinica=sc.id_clinica
      WHERE sc.estado='pendiente' AND NOT EXISTS (
        SELECT 1 FROM avisos_administracion_vistos v WHERE v.administrador_id=$1
          AND v.id_solicitud=sc.id_solicitud AND v.visto_para=sc.fecha_solicitud)`, [id]);
    return fila.pendientes;
  }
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
  const { rows: [fila] } = await db.query(`SELECT (
    (SELECT count(*) FROM solicitudes_clinicas WHERE id_clinica=$1 AND estado IN ('aprobada','rechazada')
      AND resolucion_vista_para IS DISTINCT FROM COALESCE(fecha_resolucion,fecha_solicitud))
    + (SELECT count(*) FROM citas ci JOIN espacios_disponibles ed ON ed.id_espacio=ci.id_espacio
      JOIN clinicas_servicios cs ON cs.id_clinica_servicio=ed.id_clinica_servicio
      WHERE cs.id_clinica=$1 AND ci.estado='confirmada' AND ed.fecha_hora_inicio >= clock_timestamp()
        AND ci.reserva_clinica_vista_para IS DISTINCT FROM ci.fecha_reserva)
    )::int AS pendientes`, [id]);
  return fila.pendientes;
}

function validarAvisos(avisos, rol) {
  if (!Array.isArray(avisos) || avisos.length > 100) return 400;
  for (const aviso of avisos) {
    if (!aviso || !esUuid(aviso.id) || typeof aviso.version !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(aviso.version) ||
        !Number.isFinite(Date.parse(aviso.version))) return 400;
    if (!({ usuario: ['recordatorio', 'cancelacion'], clinica: ['resolucion', 'reserva'], administrador: ['solicitud'] }[rol] || []).includes(aviso.tipo)) return 403;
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
      if (a.tipo === 'solicitud') {
        await db.query(`INSERT INTO avisos_administracion_vistos(administrador_id,id_solicitud,visto_para)
          SELECT $2,sc.id_solicitud,sc.fecha_solicitud FROM solicitudes_clinicas sc
          JOIN clinicas c ON c.id_clinica=sc.id_clinica
          WHERE sc.id_solicitud=$1 AND sc.estado='pendiente' AND ${versionAvisoSql('sc.fecha_solicitud')}=$3
          ON CONFLICT(administrador_id,id_solicitud) DO UPDATE SET visto_para=EXCLUDED.visto_para`,
        [a.id, id, a.version]);
      } else if (a.tipo === 'recordatorio') {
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
      } else if (a.tipo === 'reserva') {
        await db.query(`UPDATE citas ci SET reserva_clinica_vista_para=ci.fecha_reserva
          FROM espacios_disponibles ed JOIN clinicas_servicios cs ON cs.id_clinica_servicio=ed.id_clinica_servicio
          WHERE ci.id_espacio=ed.id_espacio AND ci.id_cita=$1 AND cs.id_clinica=$2
          AND ci.estado='confirmada' AND ed.fecha_hora_inicio >= clock_timestamp()
          AND ${versionAvisoSql('ci.fecha_reserva')}=$3
          AND ci.reserva_clinica_vista_para IS DISTINCT FROM ci.fecha_reserva`, [a.id, id, a.version]);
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
  const permisos = [autenticarToken, requerirRol(['usuario', 'clinica', 'administrador'])];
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
  app.get('/api/notificaciones/solicitudes', autenticarToken, requerirRol(['administrador']), manejar(async req => {
    const { rows } = await pool.query(`SELECT sc.id_solicitud,sc.codigo_referencia,sc.estado,
      COALESCE(sc.datos_ficha->>'tipo_solicitud',sc.tipo_solicitud,'postulacion') AS tipo_solicitud,
      sc.fecha_solicitud,c.nombre AS nombre_clinica,
      ${versionAvisoSql('sc.fecha_solicitud')} AS aviso_version,
      (v.visto_para IS NOT DISTINCT FROM sc.fecha_solicitud) AS visto
      FROM solicitudes_clinicas sc JOIN clinicas c ON c.id_clinica=sc.id_clinica
      LEFT JOIN avisos_administracion_vistos v ON v.id_solicitud=sc.id_solicitud AND v.administrador_id=$1
      WHERE sc.estado='pendiente'
      ORDER BY (v.visto_para IS NOT DISTINCT FROM sc.fecha_solicitud),sc.fecha_solicitud DESC,sc.id_solicitud DESC
      LIMIT 30`, [req.usuario.id]);
    return { status: 200, body: { solicitudes: rows } };
  }));
  app.get('/api/notificaciones/pendientes', ...permisos, manejar(async req => ({
    status: 200, body: { pendientes: await contarPendientes(pool, req.usuario.id, req.usuario.rol) },
  })));
  app.get('/api/notificaciones/clinica', autenticarToken, requerirRol(['clinica']), manejar(async req => {
    const id = req.usuario.id;
    const [{ rows: solicitudes }, { rows: reservas }] = await Promise.all([
      pool.query(`SELECT id_solicitud,codigo_referencia,estado,tipo_solicitud,fecha_solicitud,fecha_resolucion,observaciones,
        ${versionAvisoSql('COALESCE(fecha_resolucion,fecha_solicitud)')} AS resolucion_version
        FROM solicitudes_clinicas WHERE id_clinica=$1 AND estado IN ('aprobada','rechazada')
        ORDER BY (resolucion_vista_para IS NOT DISTINCT FROM COALESCE(fecha_resolucion,fecha_solicitud)),
          COALESCE(fecha_resolucion,fecha_solicitud) DESC,id_solicitud DESC LIMIT 30`, [id]),
      pool.query(`SELECT ci.id_cita,ci.codigo_referencia,ci.fecha_reserva,ed.fecha_hora_inicio,s.nombre AS nombre_servicio,
        ${versionAvisoSql('ci.fecha_reserva')} AS reserva_version,
        (ci.reserva_clinica_vista_para IS NOT DISTINCT FROM ci.fecha_reserva) AS visto
        FROM citas ci JOIN espacios_disponibles ed ON ed.id_espacio=ci.id_espacio
        JOIN clinicas_servicios cs ON cs.id_clinica_servicio=ed.id_clinica_servicio
        JOIN servicios s ON s.id_servicio=cs.id_servicio
        WHERE cs.id_clinica=$1 AND ci.estado='confirmada' AND ed.fecha_hora_inicio >= clock_timestamp()
        ORDER BY (ci.reserva_clinica_vista_para IS NOT DISTINCT FROM ci.fecha_reserva),ci.fecha_reserva DESC,ci.id_cita DESC
        LIMIT 30`, [id]),
    ]);
    return { status: 200, body: { solicitudes, reservas } };
  }));
  app.patch('/api/notificaciones/vistas', ...permisos, manejar(req =>
    reconocerAvisos(pool, req.usuario.id, req.usuario.rol, req.body?.avisos)));
}

module.exports = { versionAvisoSql, contarPendientes, validarAvisos, reconocerAvisos, registrarRutasNotificaciones };
