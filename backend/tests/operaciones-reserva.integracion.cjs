const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.');
const pool = require('../db');
const app = require('../servidor');
const { solicitarCita } = require('../citas');
const { prepararResumen } = require('./fixtures/resumenCitas.cjs');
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
const cuerpo = f => ({ id_espacio: f.its.espacio.id_espacio, id_operacion: randomUUID(),
  nombre: 'Mariana', apellidos: 'López Ruiz', telefono: '+529511234567' });
const recuperar = (f, id) => api(f.sesion, `/api/citas/operaciones/${id}`);

test('#151: POST simultáneos y reintentos persistidos devuelven la misma cita y una sola operación', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const datos = cuerpo(f);
  const respuestas = await Promise.all(Array.from({ length: 4 }, () => api(f.sesion, '/api/citas', datos)));
  assert.deepEqual(respuestas.map(r => r.status).sort(), [200, 200, 200, 201]);
  const id = respuestas[0].body.cita.id_cita;
  assert.ok(respuestas.every(r => r.body.cita.id_cita === id));
  assert.deepEqual((await recuperar(f, datos.id_operacion)).body.cita, respuestas[0].body.cita);
  const otroCliente = new (require('pg').Pool)();
  try {
    const repetida = await solicitarCita(otroCliente, f.usuario.id_usuario, datos);
    assert.equal(repetida.status, 200);
    assert.equal(repetida.body.cita.id_cita, id);
  } finally { await otroCliente.end(); }
  assert.equal((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n, 1);
  const { rows: [registro] } = await pool.query('SELECT * FROM citas_operaciones_reserva WHERE id_usuario=$1', [f.usuario.id_usuario]);
  assert.equal(registro.id_cita, id);
  assert.equal(Object.hasOwn(registro, 'nombre'), false);
  assert.equal(registro.solicitud_huella.length, 64);
});

test('#151: no reutiliza la clave con otro horario o datos y no cambia el perfil de una operación anterior', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const datos = cuerpo(f);
  assert.equal((await api(f.sesion, '/api/citas', datos)).status, 201);
  await pool.query("UPDATE usuarios SET nombre='Nombre actualizado' WHERE id_usuario=$1", [f.usuario.id_usuario]);
  assert.equal((await api(f.sesion, '/api/citas', datos)).status, 200);
  for (const cambios of [{ nombre: 'Lucía' }, { id_espacio: f.complementario.id_espacio }, { telefono: '+529511234568' }]) {
    const r = await api(f.sesion, '/api/citas', { ...datos, ...cambios });
    assert.equal(r.status, 409);
    assert.equal(r.body.codigo, 'OPERACION_RESERVA_INCOMPATIBLE');
    assert.equal(JSON.stringify(r.body).includes('Lucía'), false);
  }
  assert.equal((await pool.query('SELECT nombre FROM usuarios WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].nombre, 'Nombre actualizado');
});

test('#151: recuperar citas canceladas o de clínica suspendida no restaura cupos; una operación nueva es independiente', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const datos = cuerpo(f);
  const r = await api(f.sesion, '/api/citas', datos);
  const id = r.body.cita.id_cita;
  assert.equal((await api(f.sesion, `/api/citas/${id}/cancelar`, {}, 'PATCH')).status, 200);
  const vieja = await api(f.sesion, '/api/citas', datos);
  assert.equal(vieja.body.cita.id_cita, id);
  assert.equal(vieja.body.cita.estado, 'cancelada');
  const nueva = await api(f.sesion, '/api/citas', { ...datos, id_operacion: randomUUID() });
  assert.equal(nueva.status, 201);
  assert.notEqual(nueva.body.cita.id_cita, id);
  await pool.query("UPDATE clinicas SET estado_publicacion='suspendida' WHERE id_clinica=$1", [f.centro.id_clinica]);
  assert.equal((await recuperar(f, datos.id_operacion)).body.cita.id_cita, id);
  assert.equal((await api(f.sesion, '/api/citas', datos)).body.cita.estado, 'cancelada');
});

test('#151: otro paciente, roles ajenos, visitantes e identificadores inválidos no recuperan la reserva', async t => {
  const f = await prepararResumen(pool), otro = await prepararResumen(pool);
  t.after(() => f.limpiar()); t.after(() => otro.limpiar());
  const datos = cuerpo(f);
  assert.equal((await api(f.sesion, '/api/citas', datos)).status, 201);
  assert.equal((await recuperar(otro, datos.id_operacion)).status, 404);
  assert.equal((await api(f.centro.sesion, `/api/citas/operaciones/${datos.id_operacion}`)).status, 403);
  assert.equal((await api(null, `/api/citas/operaciones/${datos.id_operacion}`)).status, 401);
  assert.equal((await recuperar(f, 'invalido')).status, 400);
  assert.equal((await api(f.sesion, '/api/citas', { ...datos, id_operacion: 'invalido' })).status, 400);
  assert.equal((await recuperar(f, randomUUID())).status, 404);
});

test('#151: fallo al persistir la operación revierte cita y perfil; el reintento conserva la garantía', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const datos = cuerpo(f);
  await pool.query(`CREATE FUNCTION fallo_operacion_prueba() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Fallo sintético de operación'; END; $$;
    CREATE TRIGGER fallo_operacion_prueba BEFORE INSERT ON citas_operaciones_reserva
    FOR EACH ROW EXECUTE FUNCTION fallo_operacion_prueba()`);
  try {
    assert.equal((await api(f.sesion, '/api/citas', datos)).status, 500);
    assert.equal((await recuperar(f, datos.id_operacion)).status, 404);
    assert.equal((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n, 0);
    assert.equal((await pool.query('SELECT nombre FROM usuarios WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].nombre, f.usuario.nombre);
  } finally {
    await pool.query('DROP TRIGGER fallo_operacion_prueba ON citas_operaciones_reserva; DROP FUNCTION fallo_operacion_prueba()');
  }
  assert.equal((await api(f.sesion, '/api/citas', datos)).status, 201);
  assert.equal((await api(f.sesion, '/api/citas', datos)).status, 200);
});

test('#151: migración 024 reversible sin operaciones, pero no descarta garantías ya confirmadas', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  assert.equal((await api(f.sesion, '/api/citas', cuerpo(f))).status, 201);
  const down = await fs.readFile(path.resolve(__dirname, '../../db/migrations/024_operaciones_reserva.down.sql'), 'utf8');
  const up = await fs.readFile(path.resolve(__dirname, '../../db/migrations/024_operaciones_reserva.up.sql'), 'utf8');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assert.rejects(db.query(down), /operaciones de reserva confirmadas/);
    await db.query('ROLLBACK');
    await db.query('BEGIN');
    await db.query('DELETE FROM citas_operaciones_reserva');
    await db.query(down);
    await db.query(up);
    assert.equal((await db.query('SELECT count(*)::int n FROM citas_operaciones_reserva')).rows[0].n, 0);
  } finally { await db.query('ROLLBACK'); db.release(); }
});
