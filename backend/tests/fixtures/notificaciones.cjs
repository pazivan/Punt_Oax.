const { prepararResumen } = require('./resumenCitas.cjs');

async function agregarRecordatorios(pool, f, cantidad = 9, desde = 20) {
  const { rows } = await pool.query(`WITH cupos AS (
    INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
    SELECT $1, ($2::date+(n+$4)::int+'09:00'::time) AT TIME ZONE 'America/Mexico_City'
    FROM generate_series(1,$3::int) n RETURNING id_espacio
  ) INSERT INTO citas(id_usuario,id_espacio)
    SELECT $5,id_espacio FROM cupos RETURNING id_cita,id_espacio`,
  [f.its.id_clinica_servicio, f.fecha, cantidad, desde, f.usuario.id_usuario]);
  return rows;
}

async function agregarResoluciones(pool, f, cantidad = 9) {
  const { rows } = await pool.query(`INSERT INTO solicitudes_clinicas(id_clinica,estado,tipo_solicitud,
    fecha_resolucion,observaciones) SELECT $1,CASE WHEN n%2=0 THEN 'rechazada' ELSE 'aprobada' END,
    'actualizacion_informacion', clock_timestamp(), 'Dictamen sintético '||n
    FROM generate_series(1,$2::int) n RETURNING *`, [f.centro.id_clinica, cantidad]);
  return rows;
}

async function prepararNotificaciones(pool, rol = 'usuario') {
  const f = await prepararResumen(pool);
  if (rol === 'usuario') f.avisos = await agregarRecordatorios(pool, f);
  else f.avisos = await agregarResoluciones(pool, f);
  return f;
}

module.exports = { prepararNotificaciones, agregarRecordatorios, agregarResoluciones };
