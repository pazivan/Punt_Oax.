const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.');
const pool = require('../db');
const app = require('../servidor');
const { prepararResumen } = require('./fixtures/resumenCitas.cjs');
const { crearSesionActiva } = require('../auth');
let servidor, base;
before(async () => {
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  await pool.end();
});
async function api(sesion, ruta, datos, metodo = datos ? 'POST' : 'GET') {
  const r = await fetch(base + ruta, { method: metodo, headers: { 'Content-Type': 'application/json',
    ...(sesion ? { Authorization: `Bearer ${sesion.token}` } : {}) }, ...(datos ? { body: JSON.stringify(datos) } : {}) });
  return { status: r.status, body: await r.json() };
}
const cancelar = (f, id) => api(f.sesion, `/api/citas/${id}/cancelar`, null, 'PATCH');
const datosReserva = f => ({ id_espacio: f.its.espacio.id_espacio, nombre: 'Mariana', apellidos: 'López Ruiz',
  telefono: '+529511234567', id_operacion: randomUUID() });
async function reservar(f) {
  const datos = datosReserva(f);
  const r = await api(f.sesion, '/api/citas', datos);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { datos, cita: r.body.cita };
}
const disponibilidad = f => api(f.sesion, `/api/clinicas/${f.centro.id_clinica}/espacios?desde=${f.fecha}&hasta=${f.fecha}`);

test('#153: cancelar conserva UUID y operación; libera el cupo y se refleja en la agenda y panel clínicos', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { cita, datos } = await reservar(f);
  const r = await cancelar(f, cita.id_cita);
  assert.equal(r.status, 200); assert.equal(r.body.cita.id_cita, cita.id_cita); assert.equal(r.body.cita.estado, 'cancelada');
  assert.equal((await api(f.sesion, `/api/citas/operaciones/${datos.id_operacion}`)).body.cita.estado, 'cancelada');
  assert.equal((await api(f.sesion, '/api/citas', datos)).body.cita.id_cita, cita.id_cita);
  const espacio = (await disponibilidad(f)).body.espacios.find(e => e.id_espacio === cita.id_espacio);
  assert.equal(espacio.disponible, true);
  const agenda = await api(f.centro.sesion, `/api/clinicas/mi-agenda?desde=${f.fecha}&hasta=${f.fecha}`);
  const cupo = agenda.body.espacios.find(e => e.id_espacio === cita.id_espacio);
  assert.equal(cupo.ocupado, false); assert.equal(cupo.tiene_canceladas, true);
  const lista = await api(f.centro.sesion, '/api/clinicas/mi-citas');
  assert.equal(lista.status, 200);
  assert.equal(lista.body.citas.find(c => c.id_cita === cita.id_cita).estado, 'cancelada');
  const nuevo = await api(f.sesion, '/api/citas', { ...datos, id_operacion: randomUUID() });
  assert.equal(nuevo.status, 201); assert.notEqual(nuevo.body.cita.id_cita, cita.id_cita);
  assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'cancelada');
});

test('#153: cancelaciones repetidas y simultáneas son idempotentes, sin avisos clínicos ni cambios en el historial de atención', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { cita } = await reservar(f);
  const respuestas = await Promise.all(Array.from({ length: 5 }, () => cancelar(f, cita.id_cita)));
  assert.ok(respuestas.every(r => r.status === 200 && r.body.cita.estado === 'cancelada'));
  assert.equal(respuestas.filter(r => r.body.repetida).length, 4);
  const antes = (await pool.query('SELECT xmin::text AS revision FROM citas WHERE id_cita=$1', [cita.id_cita])).rows[0].revision;
  await cancelar(f, cita.id_cita);
  assert.equal((await pool.query('SELECT xmin::text AS revision FROM citas WHERE id_cita=$1', [cita.id_cita])).rows[0].revision, antes);
  assert.equal((await pool.query('SELECT count(*)::int n FROM avisos_cancelacion_cita WHERE id_cita=$1', [cita.id_cita])).rows[0].n, 0);
  assert.equal((await api(f.centro.sesion, `/api/citas/${cita.id_cita}/historial-atencion`)).body.historial.length, 0);
});

test('#153: solo el paciente titular cancela; otros pacientes, clínicas, administradores y visitantes no pueden', async t => {
  const f = await prepararResumen(pool), otra = await prepararResumen(pool);
  t.after(async () => { await f.limpiar(); await otra.limpiar(); });
  const { cita } = await reservar(f);
  assert.equal((await cancelar(otra, cita.id_cita)).status, 404);
  assert.equal((await api(f.centro.sesion, `/api/citas/${cita.id_cita}/cancelar`, null, 'PATCH')).status, 403);
  assert.equal((await api(null, `/api/citas/${cita.id_cita}/cancelar`, null, 'PATCH')).status, 401);
  assert.equal((await cancelar(f, 'invalido')).status, 400);
  const { rows: [admin] } = await pool.query(`INSERT INTO administradores(nombre,correo,password_hash,correo_verificado_en)
    VALUES('Admin sintético',$1,$2,now()) RETURNING id_administrador`, [`${randomUUID()}@example.invalid`, 'x'.repeat(60)]);
  const sesion = await crearSesionActiva(pool, { rol: 'administrador', id: admin.id_administrador, correo: 'admin@example.invalid' });
  try {
    assert.equal((await api(sesion, `/api/citas/${cita.id_cita}/cancelar`, null, 'PATCH')).status, 403);
  } finally {
    await pool.query('DELETE FROM sesiones_activas WHERE jti=$1', [sesion.jti]);
    await pool.query('DELETE FROM administradores WHERE id_administrador=$1', [admin.id_administrador]);
  }
  assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'confirmada');
});

test('#153: citas iniciadas, pasadas y clasificadas no se cancelan', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { cita } = await reservar(f);
  await pool.query("UPDATE espacios_disponibles SET fecha_hora_inicio=clock_timestamp()-INTERVAL '10 minutes' WHERE id_espacio=$1", [cita.id_espacio]);
  assert.equal((await cancelar(f, cita.id_cita)).status, 409);
  await pool.query("UPDATE espacios_disponibles SET fecha_hora_inicio=clock_timestamp()-INTERVAL '2 days' WHERE id_espacio=$1", [cita.id_espacio]);
  assert.equal((await cancelar(f, cita.id_cita)).status, 409);
  for (const estado of ['completada', 'no_asistio']) {
    await pool.query('UPDATE citas SET estado=$1 WHERE id_cita=$2', [estado, cita.id_cita]);
    assert.equal((await cancelar(f, cita.id_cita)).status, 409);
    assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, estado);
  }
});

for (const restriccion of ['individual', 'dia', 'horario', 'publicacion']) {
  test(`#153: cancelar nunca levanta una restricción ${restriccion}`, async t => {
    const f = await prepararResumen(pool); t.after(() => f.limpiar());
    const { cita, datos } = await reservar(f);
    if (restriccion === 'individual') await pool.query('UPDATE espacios_disponibles SET habilitado=false WHERE id_espacio=$1', [cita.id_espacio]);
    if (restriccion === 'dia') await pool.query('INSERT INTO clinicas_dias_bloqueados(id_clinica,fecha) VALUES($1,$2)', [f.centro.id_clinica, f.fecha]);
    if (restriccion === 'horario') await pool.query("UPDATE horarios_atencion SET hora_apertura='10:00' WHERE id_clinica=$1", [f.centro.id_clinica]);
    if (restriccion === 'publicacion') await pool.query("UPDATE clinicas SET estado_publicacion='suspendida' WHERE id_clinica=$1", [f.centro.id_clinica]);
    assert.equal((await cancelar(f, cita.id_cita)).status, 200);
    const r = await disponibilidad(f);
    assert.ok(r.status === 404 || !r.body.espacios.some(e => e.id_espacio === cita.id_espacio && e.disponible));
    assert.equal((await api(f.sesion, '/api/citas', { ...datos, id_operacion: randomUUID() })).status, 409);
    assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'cancelada');
  });
}

test('#153: después de esperar un bloqueo se usa el reloj actual, no el inicio de la transacción', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { cita } = await reservar(f);
  const db = await pool.connect();
  let pendiente;
  try {
    await db.query('BEGIN');
    const { rows: [{ pid }] } = await db.query('SELECT pg_backend_pid() pid');
    await db.query('SELECT id_cita FROM citas WHERE id_cita=$1 FOR UPDATE', [cita.id_cita]);
    pendiente = cancelar(f, cita.id_cita);
    let bloqueada = false;
    for (let i = 0; i < 100; i++) {
      bloqueada = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND $1=ANY(pg_blocking_pids(pid))) b`, [pid])).rows[0].b;
      if (bloqueada) break;
      await pool.query('SELECT pg_sleep(0.01)');
    }
    assert.ok(bloqueada);
    await db.query("UPDATE espacios_disponibles SET fecha_hora_inicio=clock_timestamp()-INTERVAL '1 microsecond' WHERE id_espacio=$1", [cita.id_espacio]);
    await db.query('COMMIT');
    assert.equal((await pendiente).status, 409);
    assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'confirmada');
  } finally { await db.query('ROLLBACK'); db.release(); if (pendiente) await pendiente; }
});

test('#153: un fallo al guardar revierte la cancelación y permite reintentar', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { cita } = await reservar(f);
  await pool.query(`CREATE FUNCTION fallo_cancelacion_153() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.id_cita='${cita.id_cita}' THEN RAISE EXCEPTION 'Fallo sintético de cancelación'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fallo_cancelacion_153 BEFORE UPDATE OF estado ON citas FOR EACH ROW EXECUTE FUNCTION fallo_cancelacion_153()`);
  try {
    assert.equal((await cancelar(f, cita.id_cita)).status, 500);
    assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'confirmada');
    assert.ok(!(await disponibilidad(f)).body.espacios.some(e => e.id_espacio === cita.id_espacio && e.disponible));
  } finally { await pool.query('DROP TRIGGER fallo_cancelacion_153 ON citas; DROP FUNCTION fallo_cancelacion_153()'); }
  assert.equal((await cancelar(f, cita.id_cita)).status, 200);
});

test('#153/#146: cancelación simultánea de paciente y clínica converge sin restaurar ni duplicar la reserva', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { cita } = await reservar(f);
  const [paciente, clinica] = await Promise.all([cancelar(f, cita.id_cita),
    api(f.centro.sesion, `/api/citas/${cita.id_cita}/estado`, { estado: 'cancelada' }, 'PATCH')]);
  assert.equal(paciente.status, 200);
  assert.ok([200, 409].includes(clinica.status));
  assert.equal((await cancelar(f, cita.id_cita)).status, 200);
  assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'cancelada');
  assert.ok((await pool.query('SELECT count(*)::int n FROM avisos_cancelacion_cita WHERE id_cita=$1', [cita.id_cita])).rows[0].n <= 1);
});

test('#153: dos pacientes compitiendo por el cupo liberado generan una sola reserva activa', async t => {
  const f = await prepararResumen(pool), otra = await prepararResumen(pool);
  t.after(async () => { await f.limpiar(); await otra.limpiar(); });
  const { cita } = await reservar(f);
  await cancelar(f, cita.id_cita);
  const resultados = await Promise.all([f, otra].map(p => api(p.sesion, '/api/citas', datosReserva(f))));
  assert.deepEqual(resultados.map(r => r.status).sort(), [201, 409]);
  assert.equal((await pool.query("SELECT count(*)::int n FROM citas WHERE id_espacio=$1 AND estado <> 'cancelada'", [cita.id_espacio])).rows[0].n, 1);
  assert.equal((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita.estado, 'cancelada');
});
