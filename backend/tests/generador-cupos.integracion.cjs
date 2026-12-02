const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo se permite la base local aislada de agenda en 127.0.0.1:55491.');
}
const express = require('express');
const pool = require('../db');
const { autenticarToken, requerirRol, crearSesionActiva } = require('../auth');
const { registrarRutasAgendaClinica, festivoNacional } = require('../agendaClinica');
const { listarEspaciosDisponibles } = require('../citas');
const { sumarDias } = require('../generadorCupos');
let servidor, base, hoy;
const dia = fecha => new Date(`${fecha}T12:00:00Z`).getUTCDay();

before(async () => {
  const dir = path.resolve(__dirname, '../../db/migrations');
  // 017 es una corrección de datos de 31 centros reales, ajena a este esquema de prueba.
  for (const archivo of (await fs.readdir(dir)).filter(f =>
    f.endsWith('.up.sql') && !['002', '017'].includes(f.slice(0, 3)) && Number(f.slice(0, 3)) <= 19).sort()) {
    const version = archivo.slice(0, 3);
    if (version !== '001') {
      const aplicada = await pool.query('SELECT 1 FROM schema_migrations WHERE version=$1', [version]);
      if (aplicada.rows.length) continue;
    }
    await pool.query(await fs.readFile(path.join(dir, archivo), 'utf8'));
    await pool.query(`INSERT INTO schema_migrations(version,nombre) VALUES($1,$2) ON CONFLICT DO NOTHING`, [version, archivo]);
  }
  hoy = (await pool.query(`SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text AS fecha`)).rows[0].fecha;
  const app = express();
  app.use(express.json());
  registrarRutasAgendaClinica(app, { pool, autenticarToken, requerirRol });
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}/api/clinicas/mi-agenda`;
});
after(async () => {
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  await pool.end();
});

async function centro({ apertura = '08:00', cierre = '13:00', todos = false, sinHorarios = false, nocturno = false } = {}) {
  const id = (await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,correo_verificado_en,municipio_clave)
    VALUES('Centro sintético agenda','aprobada',now(),'20067') RETURNING id_clinica`)).rows[0].id_clinica;
  const servicios = [];
  for (const categoria of ['ITS', 'ILE']) {
    const s = (await pool.query(`SELECT id_servicio FROM servicios WHERE categoria=$1 LIMIT 1`, [categoria])).rows[0].id_servicio;
    servicios.push((await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio)
      VALUES($1,$2) RETURNING id_clinica_servicio`, [id, s])).rows[0].id_clinica_servicio);
  }
  let fecha = sumarDias(hoy, 3);
  while (festivoNacional(fecha) || festivoNacional(sumarDias(fecha, 1))) fecha = sumarDias(fecha, 1);
  if (!sinHorarios) {
    for (const d of todos ? [0, 1, 2, 3, 4, 5, 6] : [dia(fecha)]) {
      await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre,cruza_medianoche)
        VALUES($1,$2,$3,$4,$5)`, [id, d, apertura, cierre, nocturno]);
    }
  }
  const { token } = await crearSesionActiva(pool, { id, correo: `${id}@example.invalid`, rol: 'clinica' });
  return { id, servicios, token, fecha };
}
async function api(c, ruta, body, method = 'POST') {
  const r = await fetch(base + ruta, { method, headers: { 'Content-Type': 'application/json',
    ...(c?.token ? { Authorization: `Bearer ${c.token}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
const parametros = c => ({
  id_clinica_servicio: c.servicios[0], desde: hoy, hasta: sumarDias(hoy, 14), dias_semana: [dia(c.fecha)],
});
const fechasDeAtencion = c => Array.from({ length: 15 }, (_, i) => sumarDias(hoy, i))
  .filter(fecha => dia(fecha) === dia(c.fecha) && !festivoNacional(fecha));
const conteo = async c => Number((await pool.query(`SELECT count(*) FROM espacios_disponibles e
  JOIN clinicas_servicios cs USING(id_clinica_servicio) WHERE cs.id_clinica=$1`, [c.id])).rows[0].count);
async function espacio(c, hora, habilitado = true) {
  return (await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado)
    VALUES($1,($2::date+$3::time) AT TIME ZONE 'America/Mexico_City',$4) RETURNING id_espacio`,
  [c.servicios[0], c.fecha, hora, habilitado])).rows[0].id_espacio;
}

test('preview no escribe; confirmar crea horas completas y una repetición no duplica', async () => {
  const c = await centro({ apertura: '08:30', cierre: '12:45' });
  const body = parametros(c);
  const preview = await api(c, '/generacion/previsualizar', body);
  assert.equal(preview.status, 200);
  const total = fechasDeAtencion(c).length * 4;
  assert.equal(preview.body.resumen.cupos_a_crear, total);
  assert.equal(preview.body.resumen.dias[0].primera_hora, '08:30');
  assert.equal(preview.body.resumen.dias[0].ultima_hora, '11:30');
  assert.equal(await conteo(c), 0);
  const confirmar = { ...body, huella: preview.body.huella };
  assert.equal((await api(c, '/generacion', confirmar)).status, 201);
  assert.equal(await conteo(c), total);
  assert.equal((await api(c, '/generacion', confirmar)).status, 409);
  assert.equal(await conteo(c), total);
  const repetida = await api(c, '/generacion/previsualizar', body);
  assert.equal(repetida.status, 409);
  assert.equal(repetida.body.codigo, 'QUINCENA_BLOQUEADA');
  const recargada = await api(c, '', undefined, 'GET');
  const estado = recargada.body.servicios.find(s => s.id_clinica_servicio === c.servicios[0]).generacion_quincenal;
  assert.equal(estado.puede_generar, false);
  assert.equal(estado.disponible_desde, body.hasta);
  assert.equal(estado.desde, sumarDias(body.hasta, 1));
  // Ni cambiando fechas o días, ni desde otra sesión del mismo centro.
  const { token } = await crearSesionActiva(pool, { id: c.id, correo: `${c.id}@example.invalid`, rol: 'clinica' });
  const cadena = { ...body, desde: estado.desde, hasta: estado.hasta, dias_semana: [1] };
  assert.equal((await api({ token }, '/generacion/previsualizar', cadena)).body.codigo, 'QUINCENA_BLOQUEADA');
  assert.equal((await api(c, '/generacion', { ...cadena, huella: preview.body.huella })).body.codigo, 'QUINCENA_BLOQUEADA');
  assert.equal(await conteo(c), total);
});

test('roles, aprobación, propiedad del servicio y validación de fechas', async () => {
  const c = await centro();
  assert.equal((await api(null, '/generacion/previsualizar', parametros(c))).status, 401);
  const id = (await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [`${randomUUID()}@example.invalid`, 'x'.repeat(60)])).rows[0].id_usuario;
  const usuario = await crearSesionActiva(pool, { id, correo: `${id}@example.invalid`, rol: 'usuario' });
  assert.equal((await api(usuario, '/generacion/previsualizar', parametros(c))).status, 403);
  const ajena = await centro();
  assert.equal((await api(ajena, '/generacion/previsualizar', parametros(c))).status, 404);
  assert.equal((await api(c, '/generacion', parametros(c))).status, 400);
  for (const parche of [{ dias_semana: [] }, { dias_semana: [1, 1] },
    { desde: sumarDias(hoy, -1) }, { hasta: sumarDias(hoy, 60) },
    { hasta: hoy }, { hasta: sumarDias(hoy, 6) }, { hasta: sumarDias(hoy, 30) }]) {
    assert.equal((await api(c, '/generacion/previsualizar', { ...parametros(c), ...parche })).status, 400);
  }
  const adelantada = { ...parametros(c), desde: sumarDias(hoy, 1), hasta: sumarDias(hoy, 15) };
  assert.equal((await api(c, '/generacion/previsualizar', adelantada)).body.codigo, 'PERIODO_QUINCENAL_DESACTUALIZADO');
  assert.equal((await api(c, '/espacios', { id_clinica_servicio: c.servicios[0], fecha: c.fecha, hora: '08:00' })).status, 410);
  await pool.query(`UPDATE clinicas SET estado_publicacion='pendiente' WHERE id_clinica=$1`, [c.id]);
  assert.equal((await api(c, '/generacion/previsualizar', parametros(c))).status, 403);
  assert.equal(await conteo(c), 0);
});

test('reservas, espacios deshabilitados y otros servicios se conservan intactos', async () => {
  const c = await centro();
  await espacio(c, '08:00', false);
  const reservado = await espacio(c, '09:00');
  await espacio(c, '10:30');
  const paciente = (await pool.query(`INSERT INTO usuarios(correo,password_hash)
    VALUES($1,$2) RETURNING id_usuario`, [`${randomUUID()}@example.invalid`, 'x'.repeat(60)])).rows[0].id_usuario;
  const cita = (await pool.query(`INSERT INTO citas(id_usuario,id_espacio) VALUES($1,$2) RETURNING id_cita`, [paciente, reservado])).rows[0].id_cita;
  const p = await api(c, '/generacion/previsualizar', parametros(c));
  const total = fechasDeAtencion(c).length * 5 - 4;
  assert.equal(p.body.resumen.cupos_a_crear, total);
  assert.equal(p.body.resumen.omitidos.existentes, 2);
  assert.equal(p.body.resumen.omitidos.solapados, 2);
  assert.equal((await api(c, '/generacion', { ...parametros(c), huella: p.body.huella })).status, 201);
  assert.equal((await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [cita])).rows[0].estado, 'confirmada');
  assert.equal((await pool.query(`SELECT habilitado FROM espacios_disponibles WHERE id_clinica_servicio=$1
    AND (fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::time='08:00'`, [c.servicios[0]])).rows[0].habilitado, false);
  const otroServicio = await api(c, '/generacion/previsualizar', { ...parametros(c), id_clinica_servicio: c.servicios[1] });
  assert.equal(otroServicio.status, 200);
  assert.equal(otroServicio.body.resumen.cupos_a_crear, fechasDeAtencion(c).length * 5);
  assert.equal((await api(c, '/generacion', { ...parametros(c), id_clinica_servicio: c.servicios[1], huella: otroServicio.body.huella })).status, 201);
});

test('recalcula si otro operador publica después de la vista previa; carreras sin duplicados', async () => {
  const c = await centro();
  const body = parametros(c);
  const p = await api(c, '/generacion/previsualizar', body);
  await espacio(c, '08:00');
  assert.equal((await api(c, '/generacion', { ...body, huella: p.body.huella })).body.codigo, 'PREVISUALIZACION_DESACTUALIZADA');
  const actualizado = await api(c, '/generacion/previsualizar', body);
  const respuestas = await Promise.all([1, 2].map(() => api(c, '/generacion', { ...body, huella: actualizado.body.huella })));
  assert.deepEqual(respuestas.map(r => r.status).sort(), [201, 409]);
  assert.equal(await conteo(c), fechasDeAtencion(c).length * 5);
  assert.equal((await pool.query('SELECT count(*) FROM agenda_quincenas WHERE id_clinica_servicio=$1', [c.servicios[0]])).rows[0].count, '1');
});

test('agenda y consulta del paciente muestran todos los cupos de la quincena', async () => {
  const c = await centro({ todos: true, cierre: '09:00' });
  const body = { ...parametros(c), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const p = await api(c, '/generacion/previsualizar', body);
  assert.equal(p.status, 200);
  assert.equal(p.body.resumen.total_candidatos, 15);
  assert.equal(p.body.resumen.cupos_a_crear + p.body.resumen.omitidos.festivos + p.body.resumen.omitidos.transcurridos, 15);
  assert.equal((await api(c, '/generacion', { ...body, huella: p.body.huella })).status, 201);
  const agenda = await api(c, '', undefined, 'GET');
  assert.equal(agenda.body.ventana_dias, 60);
  assert.equal(agenda.body.limite, sumarDias(hoy, 59));
  assert.equal(agenda.body.espacios.length, p.body.resumen.cupos_a_crear);
  const paciente = await listarEspaciosDisponibles(pool, c.id, { desde: hoy, hasta: sumarDias(hoy, 59) });
  assert.equal(paciente.status, 200);
  assert.equal(paciente.body.espacios.length, p.body.resumen.cupos_a_crear);
});

test('pausas, turnos nocturnos y bloqueos al cruzar medianoche', async () => {
  const c = await centro({ apertura: '22:30', cierre: '02:30', nocturno: true });
  const siguiente = sumarDias(c.fecha, 1);
  const body = { ...parametros(c), dias_semana: [dia(c.fecha), dia(siguiente)] };
  const p = await api(c, '/generacion/previsualizar', body);
  assert.equal(p.body.resumen.dias.find(d => d.fecha === c.fecha).cupos, 2);
  assert.equal(p.body.resumen.dias.find(d => d.fecha === siguiente).cupos, 2);
  await pool.query(`INSERT INTO clinicas_dias_bloqueados(id_clinica,fecha) VALUES($1,$2)`, [c.id, siguiente]);
  const bloqueada = await api(c, '/generacion/previsualizar', body);
  assert.equal(bloqueada.body.resumen.cupos_a_crear, p.body.resumen.cupos_a_crear - 3);
  assert.equal(bloqueada.body.resumen.omitidos.bloqueados, 3);
  const madrugada = await api(c, '/generacion/previsualizar', {
    ...body, dias_semana: [dia(siguiente)],
  });
  assert.equal(madrugada.body.resumen.omitidos.bloqueados, 2);
  const otro = await centro({ cierre: '10:00' });
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
    VALUES($1,$2,'11:00','13:00')`, [otro.id, dia(otro.fecha)]);
  const pausas = await api(otro, '/generacion/previsualizar', parametros(otro));
  assert.equal(pausas.body.resumen.cupos_a_crear, fechasDeAtencion(otro).length * 4);
});

test('sin horario no genera, los festivos y los días no seleccionados se respetan', async () => {
  const c = await centro({ sinHorarios: true });
  assert.equal((await api(c, '/generacion/previsualizar', parametros(c))).status, 409);
  const todos = await centro({ todos: true, cierre: '09:00' });
  const p = await api(todos, '/generacion/previsualizar', { ...parametros(todos), dias_semana: [0, 1, 2, 3, 4, 5, 6] });
  const festivos = Array.from({ length: 15 }, (_, i) => sumarDias(hoy, i))
    .filter(fecha => festivoNacional(fecha) && (fecha !== hoy || new Date(`${fecha}T08:00:00-06:00`) > new Date()));
  assert.equal(p.body.resumen.omitidos.festivos, festivos.length);
  const sinDia = await api(todos, '/generacion/previsualizar', { ...parametros(todos), dias_semana: [1] });
  assert.ok(sinDia.body.resumen.dias.every(d => dia(d.fecha) === 1));
  const sinAtencion = await centro();
  const vacia = { ...parametros(sinAtencion), dias_semana: [(dia(sinAtencion.fecha) + 1) % 7] };
  const sinCupos = await api(sinAtencion, '/generacion/previsualizar', vacia);
  assert.equal(sinCupos.body.resumen.cupos_a_crear, 0);
  assert.equal((await api(sinAtencion, '/generacion', { ...vacia, huella: sinCupos.body.huella })).status, 409);
  assert.equal((await pool.query('SELECT count(*) FROM agenda_quincenas WHERE id_clinica_servicio=$1', [sinAtencion.servicios[0]])).rows[0].count, '0');
});

test('la atención de 24 horas genera de 00:00 a 23:00 sin salir del día seleccionado', async () => {
  const c = await centro({ sinHorarios: true });
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre,es_24_horas)
    VALUES($1,$2,'00:00','00:00',true)`, [c.id, dia(c.fecha)]);
  const p = await api(c, '/generacion/previsualizar', parametros(c));
  assert.equal(p.status, 200);
  assert.equal(p.body.resumen.cupos_a_crear, fechasDeAtencion(c).length * 24);
  assert.equal(p.body.resumen.dias[0].primera_hora, '00:00');
  assert.equal(p.body.resumen.dias[0].ultima_hora, '23:00');
});

test('se habilita exactamente la víspera; publicar la siguiente vuelve a bloquear', async () => {
  const c = await centro({ todos: true, cierre: '09:00' });
  // La última fecha publicada es mañana: hoy todavía faltan dos días.
  await pool.query('INSERT INTO agenda_quincenas(id_clinica_servicio,hasta) VALUES($1,$2)',
    [c.servicios[0], sumarDias(hoy, 1)]);
  const anticipada = { ...parametros(c), desde: sumarDias(hoy, 2), hasta: sumarDias(hoy, 16) };
  assert.equal((await api(c, '/generacion/previsualizar', anticipada)).body.codigo, 'QUINCENA_BLOQUEADA');
  // Al terminar hoy, mañana empieza la siguiente quincena.
  await pool.query('UPDATE agenda_quincenas SET hasta=$2 WHERE id_clinica_servicio=$1', [c.servicios[0], hoy]);
  const body = { ...parametros(c), desde: sumarDias(hoy, 1), hasta: sumarDias(hoy, 15), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const p = await api(c, '/generacion/previsualizar', body);
  assert.equal(p.status, 200);
  assert.equal((await api(c, '/generacion', { ...body, huella: p.body.huella })).status, 201);
  const cadena = { ...body, desde: sumarDias(hoy, 16), hasta: sumarDias(hoy, 30) };
  assert.equal((await api(c, '/generacion/previsualizar', cadena)).body.codigo, 'QUINCENA_BLOQUEADA');
  // Deshabilitar cupos, cambiar horarios o bloquear días no reinicia el permiso.
  await pool.query('UPDATE espacios_disponibles SET habilitado=false WHERE id_clinica_servicio=$1', [c.servicios[0]]);
  assert.equal((await api(c, '/horarios', { horarios: [{ dia_semana: 1, apertura: '10:00', cierre: '12:00' }] }, 'PUT')).status, 200);
  assert.equal((await api(c, '/bloqueos', { fecha: sumarDias(hoy, 2) })).status, 201);
  assert.equal((await api(c, '/generacion/previsualizar', cadena)).body.codigo, 'QUINCENA_BLOQUEADA');
  assert.equal((await api(c, '/espacios', { id_clinica_servicio: c.servicios[0], fecha: sumarDias(hoy, 20), hora: '10:00' })).status, 410);
});

test('si la clínica regresa tarde, la quincena arranca hoy sin publicar fechas pasadas', async () => {
  const c = await centro();
  await pool.query('INSERT INTO agenda_quincenas(id_clinica_servicio,hasta) VALUES($1,$2)',
    [c.servicios[0], sumarDias(hoy, -20)]);
  assert.equal((await api(c, '/generacion/previsualizar', parametros(c))).status, 200);
});

test('la migración toma los cupos heredados como referencia sin cambiar cupos ni reservas', async () => {
  const c = await centro();
  await espacio(c, '08:00', false);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const antes = await client.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1', [c.servicios[0]]);
    const sql = await fs.readFile(path.resolve(__dirname, '../../db/migrations/018_agenda_quincenal.up.sql'), 'utf8');
    await client.query(sql);
    const control = await client.query('SELECT hasta::text FROM agenda_quincenas WHERE id_clinica_servicio=$1', [c.servicios[0]]);
    assert.equal(control.rows[0].hasta, c.fecha);
    const despues = await client.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1', [c.servicios[0]]);
    assert.deepEqual(despues.rows, antes.rows);
    await client.query(sql);
    assert.equal((await client.query('SELECT count(*) FROM agenda_quincenas WHERE id_clinica_servicio=$1', [c.servicios[0]])).rows[0].count, '1');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
