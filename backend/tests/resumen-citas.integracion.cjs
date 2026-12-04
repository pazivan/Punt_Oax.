const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD local desechable de agenda.');
const pool = require('../db');
const app = require('../servidor');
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
async function api(sesion, ruta, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(base + ruta, { method, headers: { 'Content-Type': 'application/json',
    ...(sesion ? { Authorization: `Bearer ${sesion.token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
const reservar = (f, espacio) => api(f.sesion, '/api/citas', {
  id_espacio: espacio.id_espacio, nombre: 'Mariana', apellidos: 'López Ruiz', telefono: '+529511234567',
  nombre_clinica: 'No confiar en el cliente', requisitos: 'REQUISITOS AJENOS',
});
const espacios = f => api(f.sesion, `/api/clinicas/${f.centro.id_clinica}/espacios?desde=${f.fecha}&hasta=${f.fecha}&incluir_estado=1`);

test('#150: disponibilidad publica clínica y requisitos por relación exacta sin mezclar servicios o centros', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const r = await espacios(f);
  assert.equal(r.status, 200);
  assert.equal(r.body.clinica.id_clinica, f.centro.id_clinica);
  assert.equal(r.body.clinica.direccion, f.centro.direccion);
  for (const s of [f.its, f.ile, f.sin]) {
    const e = r.body.espacios.find(e => e.id_espacio === s.espacio.id_espacio);
    assert.equal(e.requisitos, s.requisitos);
    assert.equal(e.id_clinica, f.centro.id_clinica);
    assert.equal(e.id_clinica_servicio, s.id_clinica_servicio);
  }
  assert.equal(JSON.stringify(r.body).includes('REQUISITOS AJENOS'), false);
  assert.equal(JSON.stringify(r.body).includes(f.usuario.correo), false);
});

for (const tipo of ['its', 'sin', 'complementario']) {
  test(`#150: reserva ${tipo}, devuelve datos persistidos y coincide exactamente con Mis citas`, async t => {
    const f = await prepararResumen(pool); t.after(() => f.limpiar());
    const espacio = tipo === 'complementario' ? f.complementario : f[tipo].espacio;
    const r = await reservar(f, espacio);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cita = r.body.cita;
    assert.match(cita.id_cita, /^[0-9a-f-]{36}$/);
    assert.equal(cita.paciente_nombre, 'Mariana');
    assert.equal(cita.paciente_apellidos, 'López Ruiz');
    assert.equal(cita.paciente_correo, f.usuario.correo);
    assert.equal(cita.nombre_clinica, f.centro.nombre);
    assert.equal(cita.direccion_clinica, f.centro.direccion);
    assert.equal(cita.fecha_hora_inicio, espacio.fecha_hora_inicio.toISOString());
    assert.equal(cita.id_espacio, espacio.id_espacio);
    assert.equal(cita.es_complementario, tipo === 'complementario');
    assert.equal(cita.requisitos, tipo === 'sin' ? null : f.its.requisitos);
    assert.deepEqual((await api(f.sesion, `/api/citas/${cita.id_cita}`)).body.cita, cita);
    assert.deepEqual((await api(f.sesion, '/api/citas')).body.citas, [cita]);
    assert.equal((await api(f.ajena.sesion, `/api/citas/${cita.id_cita}`)).status, 403);
    assert.equal((await api(null, `/api/citas/${cita.id_cita}`)).status, 401);
    assert.equal((await reservar(f, espacio)).status, 409);
    const perfil = (await pool.query('SELECT nombre,apellidos FROM usuarios WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0];
    assert.deepEqual(perfil, { nombre: cita.paciente_nombre, apellidos: cita.paciente_apellidos });
  });
}

test('#150: propuestas pendientes no aparecen; las indicaciones publicadas nuevas sí se releen', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const pendiente = await api(f.centro.sesion, '/api/clinicas/mi-ficha/solicitud-actualizacion', {
    motivo: 'Prueba de requisitos pendientes', servicios: [{ categoria: 'its', id_servicio: f.its.id_servicio, requisitos: 'NO PUBLICADO' }],
  });
  assert.equal(pendiente.status, 201, JSON.stringify(pendiente.body));
  assert.equal(JSON.stringify((await espacios(f)).body).includes('NO PUBLICADO'), false);
  const r = await reservar(f, f.its.espacio);
  assert.equal(r.status, 201);
  assert.equal(r.body.cita.requisitos, f.its.requisitos);
  await pool.query('UPDATE clinicas_servicios SET requisitos=$1 WHERE id_clinica_servicio=$2',
    ['Indicaciones publicadas actualizadas', f.its.id_clinica_servicio]);
  const actual = await api(f.sesion, `/api/citas/${r.body.cita.id_cita}`);
  assert.equal(actual.body.cita.requisitos, 'Indicaciones publicadas actualizadas');
});

test('#150: servicio retirado o clínica suspendida no publican requisitos ni permiten nuevas reservas', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const r = await reservar(f, f.its.espacio);
  await pool.query('UPDATE clinicas_servicios SET activo=FALSE WHERE id_clinica_servicio=$1', [f.its.id_clinica_servicio]);
  assert.equal((await espacios(f)).body.espacios.some(e => e.id_clinica_servicio === f.its.id_clinica_servicio), false);
  assert.equal((await api(f.sesion, `/api/citas/${r.body.cita.id_cita}`)).body.cita.requisitos, null);
  assert.equal((await reservar(f, f.complementario)).status, 409);
  await pool.query("UPDATE clinicas SET estado_publicacion='suspendida' WHERE id_clinica=$1", [f.centro.id_clinica]);
  assert.equal((await espacios(f)).status, 404);
  assert.equal((await reservar(f, f.sin.espacio)).status, 409);
});

test('#150: una segunda reserva o una edición de perfil no cambia a la persona de la primera cita', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const primera = await reservar(f, f.its.espacio);
  assert.equal(primera.status, 201);
  const segunda = await api(f.sesion, '/api/citas', { id_espacio: f.complementario.id_espacio,
    nombre: 'Lucía', apellidos: 'Pérez García', telefono: '+529511234567' });
  assert.equal(segunda.status, 201);
  assert.equal(segunda.body.cita.paciente_nombre, 'Lucía');
  const primeraActual = (await api(f.sesion, `/api/citas/${primera.body.cita.id_cita}`)).body.cita;
  assert.equal(primeraActual.paciente_nombre, 'Mariana');
  assert.equal(primeraActual.paciente_apellidos, 'López Ruiz');
  const listaClinica = await api(f.centro.sesion, '/api/clinicas/mi-citas');
  assert.equal(listaClinica.body.citas.find(c => c.id_cita === primeraActual.id_cita).paciente_nombre, 'Mariana');
  await pool.query("UPDATE usuarios SET nombre='Perfil editado' WHERE id_usuario=$1", [f.usuario.id_usuario]);
  assert.equal((await api(f.sesion, `/api/citas/${primeraActual.id_cita}`)).body.cita.paciente_nombre, 'Mariana');
});

test('#150: citas legadas siguen consultables sin inventar un nombre histórico y 023 protege los nombres registrados', async t => {
  const f = await prepararResumen(pool); t.after(() => f.limpiar());
  const { rows: [legada] } = await pool.query('INSERT INTO citas(id_usuario,id_espacio) VALUES($1,$2) RETURNING *',
    [f.usuario.id_usuario, f.sin.espacio.id_espacio]);
  assert.equal(legada.paciente_nombre, null);
  assert.equal((await api(f.sesion, `/api/citas/${legada.id_cita}`)).body.cita.paciente_nombre, 'Nombre previo');
  const r = await reservar(f, f.complementario);
  assert.equal(r.status, 201);
  const down = await fs.readFile(path.resolve(__dirname, '../../db/migrations/023_persona_atendida_cita.down.sql'), 'utf8');
  const up = await fs.readFile(path.resolve(__dirname, '../../db/migrations/023_persona_atendida_cita.up.sql'), 'utf8');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await assert.rejects(db.query(down), /nombres conservados/);
    await db.query('ROLLBACK');
    await db.query('BEGIN');
    await db.query('UPDATE citas SET paciente_nombre=NULL,paciente_apellidos=NULL');
    await db.query(down);
    await db.query(up);
    assert.equal((await db.query('SELECT paciente_nombre FROM citas WHERE id_cita=$1', [legada.id_cita])).rows[0].paciente_nombre, null);
  } finally { await db.query('ROLLBACK'); db.release(); }
});
