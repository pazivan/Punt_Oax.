const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: esperar } = require('node:timers/promises');
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.');
const pool = require('../db');
const app = require('../servidor');
const { crearSesionActiva } = require('../auth');
const { cancelarCitasPorClinica } = require('../cancelacionesClinica');
const { prepararNotificaciones, agregarRecordatorios, agregarResoluciones } = require('./fixtures/notificaciones.cjs');
const { contarPendientes } = require('../notificaciones');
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
async function api(sesion, ruta, datos, metodo = datos ? 'PATCH' : 'GET') {
  const r = await fetch(base + ruta, { method: metodo, headers: { 'Content-Type': 'application/json',
    ...(sesion ? { Authorization: `Bearer ${sesion.token}` } : {}) }, ...(datos ? { body: JSON.stringify(datos) } : {}) });
  return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control') };
}
const pendientes = sesion => api(sesion, '/api/notificaciones/pendientes');
const reconocer = (sesion, avisos) => api(sesion, '/api/notificaciones/vistas', { avisos });
async function referencias(f, rol = 'usuario') {
  const r = await api(rol === 'usuario' ? f.sesion : f.centro.sesion,
    rol === 'usuario' ? '/api/citas' : '/api/clinicas/mi-ficha/solicitudes');
  assert.equal(r.status, 200);
  return rol === 'usuario'
    ? r.body.citas.map(c => c.estado === 'cancelada'
      ? { tipo: 'cancelacion', id: c.id_cita, version: c.aviso_cancelacion_version }
      : { tipo: 'recordatorio', id: c.id_cita, version: c.recordatorio_version })
    : r.body.solicitudes.filter(s => s.estado !== 'pendiente')
      .map(s => ({ tipo: 'resolucion', id: s.id_solicitud, version: s.resolucion_version }));
}

test('#152: nueve avisos, consulta sin efectos, reconocimiento persistido y nueva sesión sin borrar citas', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const avisos = await referencias(f);
  assert.equal(avisos.length, 9);
  assert.equal((await pendientes(f.sesion)).body.pendientes, 9);
  const res = await reconocer(f.sesion, avisos);
  assert.equal(res.status, 200); assert.equal(res.body.pendientes, 0); assert.equal(res.cache, 'no-store');
  assert.equal((await referencias(f)).length, 9);
  const sesion = await crearSesionActiva(pool, { id: f.usuario.id_usuario, rol: 'usuario', correo: f.usuario.correo });
  assert.equal((await pendientes(sesion)).body.pendientes, 0);
  const otroCliente = new (require('pg').Pool)();
  try { assert.equal(await contarPendientes(otroCliente, f.usuario.id_usuario, 'usuario'), 0); }
  finally { await otroCliente.end(); }
});

test('#152: solo marca la página cargada; otra cuenta y versiones antiguas no alteran los avisos', async t => {
  const f = await prepararNotificaciones(pool), otra = await prepararNotificaciones(pool);
  t.after(async () => { await f.limpiar(); await otra.limpiar(); });
  const avisos = await referencias(f);
  assert.equal((await reconocer(f.sesion, avisos.slice(0, 3))).body.pendientes, 6);
  assert.equal((await reconocer(otra.sesion, avisos)).body.pendientes, 9);
  assert.equal((await pendientes(f.sesion)).body.pendientes, 6);
  assert.equal((await reconocer(f.sesion, avisos.slice(3).map(a => ({ ...a, version: '2000-01-01T00:00:00.000000Z' })))).body.pendientes, 6);
  const extranjeros = await api(f.sesion, '/api/citas');
  assert.ok(extranjeros.body.citas.every(c => !otra.avisos.some(a => a.id_cita === c.id_cita)));
});

test('#152: solicitudes repetidas y simultáneas en orden inverso son idempotentes', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const avisos = await referencias(f);
  const respuestas = await Promise.all([avisos, [...avisos].reverse(), avisos, avisos].map(a => reconocer(f.sesion, a)));
  assert.ok(respuestas.every(r => r.status === 200 && r.body.pendientes === 0));
  const antes = (await pool.query('SELECT id_cita,recordatorio_visto_para FROM citas WHERE id_usuario=$1 ORDER BY id_cita', [f.usuario.id_usuario])).rows;
  await reconocer(f.sesion, avisos);
  assert.deepEqual((await pool.query('SELECT id_cita,recordatorio_visto_para FROM citas WHERE id_usuario=$1 ORDER BY id_cita', [f.usuario.id_usuario])).rows, antes);
});

test('#152: un aviso insertado mientras otra petición espera no queda reconocido', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const avisos = await referencias(f);
  const db = await pool.connect();
  let peticion;
  try {
    await db.query('BEGIN');
    await db.query('SELECT id_cita FROM citas WHERE id_cita=ANY($1::uuid[]) FOR UPDATE', [avisos.map(a => a.id)]);
    peticion = reconocer(f.sesion, avisos);
    let bloqueada = false;
    for (let i = 0; i < 100; i++) {
      bloqueada = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'UPDATE citas ci SET recordatorio%') b`)).rows[0].b;
      if (bloqueada) break;
      await esperar(10);
    }
    assert.ok(bloqueada, 'La actualización está efectivamente en vuelo');
    await agregarRecordatorios(pool, f, 1, 50);
    await db.query('COMMIT');
    assert.equal((await peticion).body.pendientes, 1);
    assert.equal((await pendientes(f.sesion)).body.pendientes, 1);
  } finally { await db.query('ROLLBACK'); db.release(); if (peticion) await peticion; }
});

test('#152: un fallo al actualizar revierte todo el lote sin modificar el estado de la cita', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const avisos = (await referencias(f)).sort((a, b) => a.id.localeCompare(b.id));
  const ultimo = avisos.at(-1).id;
  await pool.query(`CREATE FUNCTION fallo_aviso_152() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.id_cita='${ultimo}' THEN RAISE EXCEPTION 'Fallo sintético de reconocimiento'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fallo_aviso_152 BEFORE UPDATE OF recordatorio_visto_para ON citas FOR EACH ROW EXECUTE FUNCTION fallo_aviso_152()`);
  try {
    assert.equal((await reconocer(f.sesion, avisos)).status, 500);
    assert.equal((await pendientes(f.sesion)).body.pendientes, 9);
    assert.equal((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1 AND recordatorio_visto_para IS NOT NULL', [f.usuario.id_usuario])).rows[0].n, 0);
  } finally { await pool.query('DROP TRIGGER fallo_aviso_152 ON citas; DROP FUNCTION fallo_aviso_152()'); }
  assert.equal((await reconocer(f.sesion, avisos)).body.pendientes, 0);
});

test('#152/#146: reconocer un recordatorio no reconoce una cancelación posterior ni ejecuta una acción', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const avisos = await referencias(f);
  await reconocer(f.sesion, avisos);
  const cita = f.avisos[0];
  const r = await api(f.centro.sesion, `/api/citas/${cita.id_cita}/estado`, { estado: 'cancelada' });
  assert.equal(r.status, 200);
  assert.equal((await pendientes(f.sesion)).body.pendientes, 1);
  assert.equal((await reconocer(f.sesion, avisos)).body.pendientes, 1);
  const cancelaciones = (await referencias(f)).filter(a => a.tipo === 'cancelacion');
  assert.equal(cancelaciones.length, 1);
  await reconocer(f.sesion, cancelaciones);
  assert.equal((await pendientes(f.sesion)).body.pendientes, 0);
  assert.equal((await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [cita.id_cita])).rows[0].estado, 'cancelada');
  assert.equal((await referencias(f)).length, 9);
});

test('#152/#146: los avisos generados al cancelar un conjunto de horarios conservan sus registros', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await cancelarCitasPorClinica(db, f.centro.id_clinica, f.avisos.map(a => a.id_cita));
    await db.query('COMMIT');
  } finally { db.release(); }
  const avisos = await referencias(f);
  assert.ok(avisos.every(a => a.tipo === 'cancelacion' && a.version.length === 27));
  await reconocer(f.sesion, avisos);
  assert.equal((await pendientes(f.sesion)).body.pendientes, 0);
  assert.equal((await pool.query('SELECT count(*)::int n FROM avisos_cancelacion_cita WHERE id_cita=ANY($1::uuid[]) AND visto_en IS NOT NULL', [avisos.map(a => a.id)])).rows[0].n, 9);
});

test('#152: clínicas conservan dictámenes, no cuentan pendientes y vuelven a contar nuevas resoluciones', async t => {
  const f = await prepararNotificaciones(pool, 'clinica'); t.after(() => f.limpiar());
  const avisos = await referencias(f, 'clinica');
  assert.equal((await pendientes(f.centro.sesion)).body.pendientes, 9);
  assert.equal((await reconocer(f.ajena.sesion, avisos)).body.pendientes, 0);
  assert.equal((await pendientes(f.centro.sesion)).body.pendientes, 9);
  await reconocer(f.centro.sesion, avisos.slice(0, 3));
  assert.equal((await pendientes(f.centro.sesion)).body.pendientes, 6);
  await reconocer(f.centro.sesion, avisos);
  await pool.query("INSERT INTO solicitudes_clinicas(id_clinica,estado) VALUES($1,'pendiente')", [f.centro.id_clinica]);
  assert.equal((await pendientes(f.centro.sesion)).body.pendientes, 0);
  await agregarResoluciones(pool, f, 1);
  assert.equal((await pendientes(f.centro.sesion)).body.pendientes, 1);
  assert.equal((await referencias(f, 'clinica')).length, 10);
  assert.ok((await api(f.centro.sesion, '/api/clinicas/mi-ficha/solicitudes')).body.solicitudes.every(s => s.estado !== 'vista'));
});

test('#152: autenticación, roles, tipos y lotes inválidos no reconocen avisos', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const avisos = await referencias(f);
  assert.equal((await pendientes(null)).status, 401);
  assert.equal((await reconocer(null, avisos)).status, 401);
  assert.equal((await pendientes({ token: 'token-invalido' })).status, 403);
  const { rows: [cuentaAdmin] } = await pool.query(`INSERT INTO administradores(nombre,correo,password_hash,correo_verificado_en)
    VALUES('Administrador sintético',$1,$2,now()) RETURNING id_administrador`, [`${randomUUID()}@example.invalid`, 'x'.repeat(60)]);
  const admin = await crearSesionActiva(pool, { id: cuentaAdmin.id_administrador, rol: 'administrador', correo: 'admin@example.invalid' });
  t.after(async () => {
    await pool.query('DELETE FROM sesiones_activas WHERE jti=$1', [admin.jti]);
    await pool.query('DELETE FROM administradores WHERE id_administrador=$1', [cuentaAdmin.id_administrador]);
  });
  assert.equal((await pendientes(admin)).status, 403);
  assert.equal((await reconocer(admin, avisos)).status, 403);
  assert.equal((await reconocer(f.centro.sesion, avisos)).status, 403);
  for (const lista of [null, [{ ...avisos[0], id: 'invalido' }], Array(101).fill(avisos[0])]) {
    assert.equal((await reconocer(f.sesion, lista)).status, 400);
  }
  assert.equal((await pendientes(f.sesion)).body.pendientes, 9);
});

test('#152: una versión nueva del aviso no se reconoce con la anterior, incluso con diferencia de un microsegundo', async t => {
  const f = await prepararNotificaciones(pool, 'clinica'); t.after(() => f.limpiar());
  const avisos = await referencias(f, 'clinica');
  assert.ok(avisos.every(a => a.version.length === 27));
  const anteriores = avisos.map(a => ({ ...a }));
  await pool.query(`UPDATE solicitudes_clinicas SET fecha_resolucion=fecha_resolucion+INTERVAL '1 microsecond'
    WHERE id_clinica=$1`, [f.centro.id_clinica]);
  assert.equal((await reconocer(f.centro.sesion, anteriores)).body.pendientes, 9);
  const actuales = await referencias(f, 'clinica');
  assert.notEqual(actuales[0].version, anteriores[0].version);
  const resultados = await Promise.all([actuales, [...actuales].reverse()].map(a => reconocer(f.centro.sesion, a)));
  assert.ok(resultados.every(r => r.status === 200 && r.body.pendientes === 0));
  await pool.query(`UPDATE solicitudes_clinicas SET fecha_resolucion=fecha_resolucion+INTERVAL '1 microsecond'
    WHERE id_solicitud=$1`, [actuales[0].id]);
  assert.equal((await pendientes(f.centro.sesion)).body.pendientes, 1);
  assert.equal((await reconocer(f.centro.sesion, actuales)).body.pendientes, 1);
});

test('#152: migración 025 reversible sin reconocimientos, pero protege los ya persistidos', async t => {
  const f = await prepararNotificaciones(pool); t.after(() => f.limpiar());
  const down = await fs.readFile(path.resolve(__dirname, '../../db/migrations/025_avisos_vistos.down.sql'), 'utf8');
  const up = await fs.readFile(path.resolve(__dirname, '../../db/migrations/025_avisos_vistos.up.sql'), 'utf8');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // La prueba anterior limpia sus cuentas; los fixtures de agenda también se limpian.
    await db.query(down);
    await db.query(up);
    assert.equal(await contarPendientes(db, f.usuario.id_usuario, 'usuario'), 9);
    await db.query('ROLLBACK');
    await reconocer(f.sesion, await referencias(f));
    await db.query('BEGIN');
    await assert.rejects(db.query(down), /No se puede descartar/);
  } finally { await db.query('ROLLBACK'); db.release(); }
});
