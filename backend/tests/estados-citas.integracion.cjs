const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo BD desechable de agenda en 127.0.0.1:55491.');
}
const express = require('express');
const pool = require('../db');
const { crearSesionActiva, autenticarToken, requerirRol } = require('../auth');
const { registrarRutasCitas, solicitarCita } = require('../citas');
const { registrarRutasAgendaClinica } = require('../agendaClinica');
const { listarCitasClinica } = require('../citasClinica');
const { citaConcluidaSql } = require('../estadosAtencion');
let servidor, base;
const clinicas = [], usuarios = [];

before(async () => {
  // test:agenda:integration carga primero el esquema completo y sus fixtures.
  await pool.query('SELECT id_cambio FROM citas_historial_atencion LIMIT 1');
  const app = express();
  app.use(express.json());
  registrarRutasCitas(app, { pool, autenticarToken, requerirRol });
  registrarRutasAgendaClinica(app, { pool, autenticarToken, requerirRol });
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  await pool.query('DELETE FROM sesiones_activas WHERE cuenta_id=ANY($1::uuid[])', [[...clinicas, ...usuarios]]);
  await pool.query('DELETE FROM usuarios WHERE id_usuario=ANY($1::uuid[])', [usuarios]);
  await pool.query('DELETE FROM clinicas WHERE id_clinica=ANY($1::uuid[])', [clinicas]);
  await pool.end();
});

async function centro() {
  const { rows: [c] } = await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,municipio_clave,correo_verificado_en)
    VALUES('Centro sintético estados','aprobada','20067',now()) RETURNING id_clinica`);
  const id = c.id_clinica;
  clinicas.push(id);
  const { rows: [s] } = await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio)
    SELECT $1,id_servicio FROM servicios WHERE categoria='ITS' LIMIT 1 RETURNING id_clinica_servicio`, [id]);
  return { id, servicio: s.id_clinica_servicio,
    ...(await crearSesionActiva(pool, { id, rol: 'clinica', correo: `${id}@example.invalid` })) };
}
async function paciente() {
  const correo = `${randomUUID()}@example.invalid`;
  const { rows: [u] } = await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [correo, 'x'.repeat(60)]);
  usuarios.push(u.id_usuario);
  return { id: u.id_usuario, ...(await crearSesionActiva(pool, { id: u.id_usuario, correo, rol: 'usuario' })) };
}
async function cita(c, u, desplazamiento = '-2 hours', estado = 'confirmada') {
  const { rows: [ed] } = await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado)
    VALUES($1,clock_timestamp()+$2::interval,FALSE) RETURNING *`, [c.servicio, desplazamiento]);
  const { rows: [ci] } = await pool.query(`INSERT INTO citas(id_usuario,id_espacio,estado)
    VALUES($1,$2,$3) RETURNING *`, [u.id, ed.id_espacio, estado]);
  return { ...ci, espacio: ed };
}
async function api(actor, ruta, body, method = 'GET') {
  const r = await fetch(base + ruta, { method, headers: { 'Content-Type': 'application/json',
    ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
const cambiar = (actor, ci, datos) => api(actor, `/api/citas/${ci.id_cita}/estado`, datos, 'PATCH');
const historial = (actor, ci) => api(actor, `/api/citas/${ci.id_cita}/historial-atencion`);
const estado = async ci => (await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [ci.id_cita])).rows[0].estado;

for (const destino of ['completada', 'no_asistio']) {
  test(`#149: registra ${destino}, audita al responsable real y repetir no duplica`, async () => {
    const c = await centro(), u = await paciente();
    const ci = await cita(c, u);
    const datos = { estado: destino, revision_esperada: '0', cuenta_responsable: randomUUID() };
    const resultado = await cambiar(c, ci, datos);
    assert.equal(resultado.status, 200, JSON.stringify(resultado.body));
    assert.equal((await cambiar(c, ci, datos)).body.repetida, true);
    const h = await historial(c, ci);
    assert.equal(h.status, 200);
    assert.equal(h.body.historial.length, 1);
    const evento = h.body.historial[0];
    assert.equal(evento.estado_anterior, 'confirmada');
    assert.equal(evento.estado_nuevo, destino);
    assert.equal(evento.cuenta_responsable, c.id);
    assert.ok(Number.isFinite(Date.parse(evento.realizado_en)));
    assert.equal(h.body.cita.revision_estado, resultado.body.cita.revision_estado);
    const pacienteCita = await api(u, `/api/citas/${ci.id_cita}`);
    assert.equal(pacienteCita.body.cita.estado, destino);
    assert.equal(Date.parse(pacienteCita.body.cita.fecha_hora_fin) - Date.parse(pacienteCita.body.cita.fecha_hora_inicio), 3600000);
    assert.equal((await listarCitasClinica(pool, c.id))[0].estado, destino);
    const fecha = new Date(ci.espacio.fecha_hora_inicio).toLocaleDateString('sv-SE', { timeZone: 'America/Mexico_City' });
    const agenda = await api(c, `/api/clinicas/mi-agenda?desde=${fecha}&hasta=${fecha}`);
    assert.equal(agenda.body.espacios.find(e => e.id_espacio === ci.id_espacio).estado_cita, destino);
    assert.deepEqual((await pool.query('SELECT * FROM espacios_disponibles WHERE id_espacio=$1', [ci.id_espacio])).rows[0], ci.espacio);
    assert.equal((await pool.query('SELECT fecha_reserva FROM citas WHERE id_cita=$1', [ci.id_cita])).rows[0].fecha_reserva.toISOString(),
      ci.fecha_reserva.toISOString());
    assert.equal((await pool.query('SELECT count(*) FROM avisos_cancelacion_cita WHERE id_cita=$1', [ci.id_cita])).rows[0].count, '0');
    assert.equal((await solicitarCita(pool, u.id, { id_espacio: ci.id_espacio, telefono: '+529511234567' })).status, 409);
  });
}

test('#149: corrige en ambas direcciones, conserva los eventos y rechaza peticiones antiguas incluso tras un ciclo', async () => {
  const c = await centro(), u = await paciente(), ci = await cita(c, u);
  const inicial = await cambiar(c, ci, { estado: 'completada', revision_esperada: '0' });
  const primero = inicial.body.cita.revision_estado;
  const correccion = { estado: 'no_asistio', revision_esperada: primero };
  assert.equal((await cambiar(c, ci, correccion)).status, 409);
  assert.equal((await historial(c, ci)).body.historial.length, 1);
  const segundo = await cambiar(c, ci, { ...correccion, confirmar_correccion: true });
  assert.equal(segundo.status, 200);
  const inversa = { estado: 'completada', revision_esperada: segundo.body.cita.revision_estado, confirmar_correccion: true };
  assert.equal((await cambiar(c, ci, inversa)).status, 200);
  assert.equal((await cambiar(c, ci, inversa)).body.repetida, true);
  assert.equal((await cambiar(c, ci, { estado: 'completada', revision_esperada: '0' })).status, 409,
    'una petición antigua no puede aprovechar que el estado volvió a tener el mismo nombre');
  assert.equal((await cambiar(c, ci, { estado: 'no_asistio', confirmar_correccion: true })).status, 400);
  const h = await historial(c, ci);
  assert.deepEqual(h.body.historial.map(e => [e.estado_anterior, e.estado_nuevo]), [
    ['confirmada', 'completada'], ['completada', 'no_asistio'], ['no_asistio', 'completada'],
  ]);
  assert.equal(new Set(h.body.historial.map(e => e.revision_anterior)).size, 3);
});

test('#149: admite corregir clasificaciones anteriores al nuevo historial sin inventar eventos antiguos', async () => {
  const c = await centro(), u = await paciente();
  for (const [anterior, nuevo] of [['completada', 'no_asistio'], ['no_asistio', 'completada']]) {
    const ci = await cita(c, u, '-3 hours', anterior);
    const h = await historial(c, ci);
    assert.deepEqual(h.body.historial, []);
    assert.equal(h.body.cita.revision_estado, '0');
    assert.equal((await cambiar(c, ci, { estado: nuevo, revision_esperada: '0', confirmar_correccion: true })).status, 200);
    const luego = await historial(c, ci);
    assert.equal(luego.body.historial.length, 1);
    assert.equal(luego.body.historial[0].estado_anterior, anterior);
  }
});

test('#149: futuras, en curso y canceladas son inmutables para la clasificación; ni el cliente ni otros roles deciden el reloj', async () => {
  const c = await centro(), ajena = await centro(), u = await paciente();
  for (const [tiempo, actual] of [['1 day', 'confirmada'], ['-30 minutes', 'confirmada'],
    ['-30 minutes', 'completada'], ['-2 hours', 'cancelada']]) {
    const ci = await cita(c, u, tiempo, actual);
    for (const nuevo of ['completada', 'no_asistio']) {
      assert.equal((await cambiar(c, ci, { estado: nuevo, revision_esperada: '0', confirmar_correccion: true,
        esConcluida: true, ahora: '9999-12-31T00:00:00Z' })).status, 409);
    }
    assert.equal(await estado(ci), actual);
    assert.deepEqual((await historial(c, ci)).body.historial, []);
    assert.equal((await cambiar(ajena, ci, { estado: 'completada', revision_esperada: '0' })).status, 404);
    assert.equal((await cambiar(u, ci, { estado: 'completada', revision_esperada: '0' })).status, 403);
    assert.equal((await historial(u, ci)).status, 403);
    assert.equal((await historial(ajena, ci)).status, 404);
    assert.equal((await cambiar(null, ci, { estado: 'completada', revision_esperada: '0' })).status, 401);
  }
  const ci = await cita(c, u);
  await pool.query("UPDATE clinicas SET estado_publicacion='suspendida' WHERE id_clinica=$1", [c.id]);
  assert.equal((await cambiar(c, ci, { estado: 'completada', revision_esperada: '0' })).status, 403);
});

test('#149: PostgreSQL valida un microsegundo antes, el instante exacto y un microsegundo después en ambos husos', async () => {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    for (const zona of ['UTC', 'America/Mexico_City']) {
      await db.query("SELECT set_config('TimeZone',$1,true)", [zona]);
      const { rows } = await db.query(`SELECT ${citaConcluidaSql('$1::timestamptz', 'ahora')} AS concluida
        FROM (VALUES ($2::timestamptz-INTERVAL '1 microsecond'),($2::timestamptz),
          ($2::timestamptz+INTERVAL '1 microsecond')) reloj(ahora) ORDER BY ahora`,
      ['2026-12-02T23:30:00-06:00', '2026-12-03T00:30:00-06:00']);
      assert.deepEqual(rows.map(r => r.concluida), [false, true, true]);
    }
  } finally { await db.query('ROLLBACK'); db.release(); }
});

test('#149: solicitudes simultáneas incompatibles no reclasifican silenciosamente; repetir la corrección es idempotente', async () => {
  const c = await centro(), u = await paciente(), ci = await cita(c, u);
  const respuestas = await Promise.all(['completada', 'no_asistio'].map(estado =>
    cambiar(c, ci, { estado, revision_esperada: '0' })));
  assert.deepEqual(respuestas.map(r => r.status).sort(), [200, 409]);
  const h = await historial(c, ci);
  assert.equal(h.body.historial.length, 1);
  const datos = { estado: h.body.cita.estado === 'completada' ? 'no_asistio' : 'completada',
    revision_esperada: h.body.cita.revision_estado, confirmar_correccion: true };
  const repetidas = await Promise.all([cambiar(c, ci, datos), cambiar(c, ci, datos)]);
  assert.deepEqual(repetidas.map(r => r.status), [200, 200]);
  assert.equal((await historial(c, ci)).body.historial.length, 2);
});

test('#149: al esperar un bloqueo se usa el reloj actual, no el inicio de la transacción', async () => {
  const c = await centro(), u = await paciente(), ci = await cita(c, u, '-30 minutes');
  const bloqueo = await pool.connect();
  let pendiente;
  try {
    await bloqueo.query('BEGIN');
    await bloqueo.query('SELECT 1 FROM clinicas WHERE id_clinica=$1 FOR UPDATE', [c.id]);
    pendiente = cambiar(c, ci, { estado: 'completada', revision_esperada: '0' });
    let esperando = false;
    for (let intento = 0; intento < 100 && !esperando; intento++) {
      const { rows: [actividad] } = await pool.query(`SELECT EXISTS(
        SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
        AND query LIKE 'SELECT estado_publicacion FROM clinicas WHERE%') AS esperando`);
      esperando = actividad.esperando;
      if (!esperando) await pool.query('SELECT pg_sleep(0.02)');
    }
    assert.equal(esperando, true, 'la petición inició la transacción y espera el bloqueo de la clínica');
    // El fin queda posterior al inicio de esa transacción y anterior a liberar el
    // bloqueo. Así NOW() fallaría sin depender de temporizadores de JavaScript.
    await bloqueo.query(`UPDATE espacios_disponibles SET fecha_hora_inicio=clock_timestamp()-INTERVAL '1 hour'
      WHERE id_espacio=$1`, [ci.id_espacio]);
    await bloqueo.query('COMMIT');
    const resultado = await pendiente;
    assert.equal(resultado.status, 200, JSON.stringify(resultado.body));
    assert.equal((await historial(c, ci)).body.historial.length, 1);
  } finally {
    await bloqueo.query('ROLLBACK');
    bloqueo.release();
    if (pendiente) await pendiente;
  }
});

test('#149: cuerpo inválido, reservas restauradas y cancelaciones de clasificadas nunca alteran el historial', async () => {
  const c = await centro(), u = await paciente(), ci = await cita(c, u);
  for (const datos of [
    { estado: 'confirmada', revision_esperada: '0' },
    { estado: 'completada', revision_esperada: ['0'] },
    { estado: 'completada', revision_esperada: '0', confirmar_correccion: 'true' },
    { estado: 'completada', revision_esperada: '01' },
    { estado: 'completada', revision_esperada: '9223372036854775808' },
  ]) assert.equal((await cambiar(c, ci, datos)).status, 400);
  assert.equal(await estado(ci), 'confirmada');
  assert.deepEqual((await historial(c, ci)).body.historial, []);
  const registrado = await cambiar(c, ci, { estado: 'completada', revision_esperada: '0' });
  const revision = registrado.body.cita.revision_estado;
  assert.equal((await cambiar(c, ci, { estado: 'completada', revision_esperada: revision })).body.repetida, true);
  assert.equal((await cambiar(c, ci, { estado: 'cancelada', revision_esperada: revision })).status, 409);
  assert.equal((await api(u, `/api/citas/${ci.id_cita}/cancelar`, {}, 'PATCH')).status, 409);
  assert.equal(await estado(ci), 'completada');
  assert.equal((await historial(c, ci)).body.historial.length, 1);
});

test('#149: un fallo de auditoría revierte el estado y permite reintentar sin duplicar', async () => {
  const c = await centro(), u = await paciente(), ci = await cita(c, u);
  await pool.query(`CREATE FUNCTION fallo_historial_prueba() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Fallo simulado de auditoría'; END; $$;
    CREATE TRIGGER fallo_historial_prueba BEFORE INSERT ON citas_historial_atencion
    FOR EACH ROW EXECUTE FUNCTION fallo_historial_prueba()`);
  const datos = { estado: 'completada', revision_esperada: '0' };
  try {
    assert.equal((await cambiar(c, ci, datos)).status, 500);
    assert.equal(await estado(ci), 'confirmada');
    assert.equal((await historial(c, ci)).body.historial.length, 0);
  } finally {
    await pool.query('DROP TRIGGER fallo_historial_prueba ON citas_historial_atencion; DROP FUNCTION fallo_historial_prueba()');
  }
  assert.equal((await cambiar(c, ci, datos)).status, 200);
  assert.equal((await cambiar(c, ci, datos)).body.repetida, true);
  assert.equal((await historial(c, ci)).body.historial.length, 1);
});

test('#149: la migración 022 no permite descartar un historial persistido', async () => {
  const down = await fs.readFile(path.resolve(__dirname, '../../db/migrations/022_historial_atencion_citas.down.sql'), 'utf8');
  const up = await fs.readFile(path.resolve(__dirname, '../../db/migrations/022_historial_atencion_citas.up.sql'), 'utf8');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assert.rejects(db.query(down), /historial de atención contiene registros/);
    await db.query('ROLLBACK');
    await db.query('BEGIN');
    await db.query('DELETE FROM citas_historial_atencion');
    await db.query(down);
    await db.query(up);
    assert.equal((await db.query('SELECT count(*) FROM citas_historial_atencion')).rows[0].count, '0');
  } finally { await db.query('ROLLBACK'); db.release(); }
});
