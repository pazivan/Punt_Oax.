const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: esperar } = require('node:timers/promises');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.');
const pool = require('../db');
const app = require('../servidor');
const { solicitarCita } = require('../citas');
const { prepararResumen } = require('./fixtures/resumenCitas.cjs');
const { sumarDias } = require('../generadorCupos');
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
async function api(actor, ruta, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(base + ruta, { method, headers: { 'Content-Type': 'application/json',
    Authorization: `Bearer ${actor.token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
const datos = f => ({ id_espacio: f.its.espacio.id_espacio, id_operacion: randomUUID(),
  nombre: 'Persona', apellidos: 'Sintética', telefono: '+529511234567' });
async function fixture(t) {
  const f = await prepararResumen(pool); t.after(() => f.limpiar()); return f;
}
async function esperarConsulta(nombre, predicado) {
  for (let i = 0; i < 150; i++) {
    const { rows } = await pool.query('SELECT query,wait_event,pg_blocking_pids(pid) bloqueadores FROM pg_stat_activity WHERE application_name=$1', [nombre]);
    if (rows.some(predicado)) return;
    await esperar(20);
  }
  assert.fail('La consulta real no alcanzó el bloqueo esperado');
}

for (const bloqueo of ['usuario', 'servicio', 'cupo']) {
  test(`reserva: reloj fresco tras esperar el bloqueo de ${bloqueo}, sin cita, operación ni cambios de perfil`, async t => {
    const f = await fixture(t), body = datos(f);
    await pool.query("UPDATE espacios_disponibles SET es_complementario=true,fecha_hora_inicio=clock_timestamp()+interval '2 seconds' WHERE id_espacio=$1", [body.id_espacio]);
    const bloqueador = await pool.connect();
    const nombre = `auditoria-${randomUUID()}`;
    const solicitante = new Pool({ application_name: nombre, options: '-c timezone=Pacific/Auckland' });
    try {
      await bloqueador.query('BEGIN');
      await bloqueador.query({ usuario: 'SELECT id_usuario FROM usuarios WHERE id_usuario=$1 FOR UPDATE',
        servicio: 'SELECT id_clinica_servicio FROM clinicas_servicios WHERE id_clinica_servicio=$1 FOR UPDATE',
        cupo: 'SELECT id_espacio FROM espacios_disponibles WHERE id_espacio=$1 FOR UPDATE' }[bloqueo],
      [{ usuario: f.usuario.id_usuario, servicio: f.its.id_clinica_servicio, cupo: body.id_espacio }[bloqueo]]);
      const pendiente = solicitarCita(solicitante, f.usuario.id_usuario, body);
      await esperarConsulta(nombre, fila => fila.bloqueadores.length > 0);
      await bloqueador.query(`SELECT pg_sleep(GREATEST(0,extract(epoch FROM (fecha_hora_inicio-clock_timestamp())))+0.05)
        FROM espacios_disponibles WHERE id_espacio=$1`, [body.id_espacio]);
      await bloqueador.query('COMMIT');
      const r = await pendiente;
      assert.equal(r.status, 409);
      assert.match(r.body.error, /comenzó/);
      assert.equal((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n, 0);
      assert.equal((await pool.query('SELECT count(*)::int n FROM citas_operaciones_reserva WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n, 0);
      assert.equal((await pool.query('SELECT nombre FROM usuarios WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].nombre, f.usuario.nombre);
    } finally { await bloqueador.query('ROLLBACK'); bloqueador.release(); await solicitante.end(); }
  });
}

test('reserva: revalida antes de confirmar si una escritura posterior cruza el inicio', async t => {
  const f = await fixture(t), body = datos(f);
  await pool.query(`CREATE FUNCTION auditoria_demora_perfil() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.id_usuario='${f.usuario.id_usuario}' THEN PERFORM pg_sleep(1); END IF; RETURN NEW; END $$;
    CREATE TRIGGER auditoria_demora_perfil BEFORE UPDATE ON usuarios FOR EACH ROW EXECUTE FUNCTION auditoria_demora_perfil()`);
  try {
    await pool.query("UPDATE espacios_disponibles SET es_complementario=true,fecha_hora_inicio=clock_timestamp()+interval '0.5 seconds' WHERE id_espacio=$1", [body.id_espacio]);
    assert.equal((await api(f.sesion, '/api/citas', body)).status, 409);
    assert.equal((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n, 0);
    assert.equal((await pool.query('SELECT nombre FROM usuarios WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].nombre, f.usuario.nombre);
  } finally { await pool.query('DROP TRIGGER auditoria_demora_perfil ON usuarios; DROP FUNCTION auditoria_demora_perfil()'); }
});

test('reserva: igualdad/pasado se rechazan, los reintentos confirmados se recuperan incluso después del inicio', async t => {
  const f = await fixture(t), body = datos(f);
  const primera = await api(f.sesion, '/api/citas', body);
  assert.equal(primera.status, 201);
  await pool.query("UPDATE espacios_disponibles SET fecha_hora_inicio=clock_timestamp(),es_complementario=true WHERE id_espacio=$1", [body.id_espacio]);
  const respuestas = await Promise.all([api(f.sesion, '/api/citas', body), api(f.sesion, '/api/citas', body),
    api(f.sesion, '/api/citas', { ...body, id_operacion: randomUUID() })]);
  assert.deepEqual(respuestas.map(r => r.status), [200, 200, 409]);
  for (const r of respuestas.slice(0, 2)) assert.equal(r.body.cita.id_cita, primera.body.cita.id_cita);
  assert.equal((await pool.query('SELECT count(*)::int n FROM citas_operaciones_reserva WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n, 1);
  assert.equal((await api(f.sesion, '/api/citas', { ...body, id_operacion: undefined })).status, 409);
});

test('disponibilidad: todos los parámetros producen ventanas acotadas, consultables también lejos en el futuro', async t => {
  const f = await fixture(t), desde = sumarDias(f.fecha, 800);
  const ruta = `/api/clinicas/${f.centro.id_clinica}/espacios`;
  assert.equal((await api(f.sesion, `${ruta}?hasta=${sumarDias(desde, 59)}`)).status, 400);
  assert.equal((await api(f.sesion, `${ruta}?desde=${desde}&hasta=${sumarDias(desde, 60)}`)).status, 400);
  assert.equal((await api(f.sesion, `${ruta}?desde=${desde}&hasta=${sumarDias(desde, 59)}`)).status, 200);
  assert.equal((await api(f.sesion, `${ruta}?desde=${desde}`)).status, 200);
  assert.equal((await api(f.sesion, `${ruta}?desde=0000-01-01`)).status, 400);
  assert.equal((await api(f.sesion, `${ruta}?hasta=`)).status, 400);
  assert.equal((await api(f.sesion, ruta)).status, 200);
  // La fecha se interpreta en Oaxaca aunque PostgreSQL trabaje en otra zona.
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    await cliente.query("SET LOCAL TIME ZONE 'Asia/Tokyo'");
    const { listarEspaciosDisponibles } = require('../citas');
    const r = await listarEspaciosDisponibles(cliente, f.centro.id_clinica, { desde: f.fecha, hasta: f.fecha });
    assert.ok(r.body.espacios.some(e => e.id_espacio === f.its.espacio.id_espacio));
  } finally { await cliente.query('ROLLBACK'); cliente.release(); }
});

test('legado: administrar y reservar cupos existentes sin inventar horarios habituales', async t => {
  const f = await fixture(t), id = f.its.espacio.id_espacio;
  await pool.query('DELETE FROM horarios_atencion WHERE id_clinica=$1', [f.centro.id_clinica]);
  const modificar = habilitado => api(f.centro.sesion, `/api/clinicas/mi-agenda/espacios/${id}`, { habilitado }, 'PATCH');
  assert.equal((await modificar(false)).status, 200);
  assert.equal((await modificar(true)).status, 200);
  const gen = { id_clinica_servicio: f.its.id_clinica_servicio, desde: f.fecha, hasta: f.fecha,
    dias_semana: [new Date(f.fecha + 'T12:00:00Z').getUTCDay()] };
  assert.equal((await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', gen)).status, 409);
  const temporal = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar',
    { ...gen, tipo: 'complementario', tramos: [{ apertura: '18:00', cierre: '20:00' }] });
  assert.equal(temporal.status, 200);
  assert.equal(temporal.body.resumen.cupos_a_crear, 2);
  assert.equal((await api(f.sesion, '/api/citas', datos(f))).status, 201);
  assert.equal((await pool.query('SELECT count(*)::int n FROM horarios_atencion WHERE id_clinica=$1', [f.centro.id_clinica])).rows[0].n, 0);
});

test('rollback 020: rechazo conserva avisos y reconocimientos; sin avisos permite revertir y reaplicar', async t => {
  const f = await fixture(t);
  const cita = (await api(f.sesion, '/api/citas', datos(f))).body.cita;
  const db = await pool.connect();
  const dir = path.resolve(__dirname, '../../db/migrations');
  const down = await fs.readFile(path.join(dir, '020_avisos_cancelacion_cita.down.sql'), 'utf8');
  const up = await fs.readFile(path.join(dir, '020_avisos_cancelacion_cita.up.sql'), 'utf8');
  try {
    await db.query('BEGIN');
    await db.query("INSERT INTO avisos_cancelacion_cita(id_cita,visto_en) VALUES($1,clock_timestamp())", [cita.id_cita]);
    const antes = (await db.query('SELECT * FROM avisos_cancelacion_cita ORDER BY id_cita')).rows;
    assert.ok(antes.length);
    await db.query('SAVEPOINT guardia');
    await assert.rejects(db.query(down), /avisos de cancelación/);
    await db.query('ROLLBACK TO SAVEPOINT guardia');
    assert.deepEqual((await db.query('SELECT * FROM avisos_cancelacion_cita ORDER BY id_cita')).rows, antes);
    await db.query('DELETE FROM avisos_cancelacion_cita');
    await db.query(down);
    assert.equal((await db.query("SELECT to_regclass('avisos_cancelacion_cita') t")).rows[0].t, null);
    await db.query(up);
    assert.equal((await db.query('SELECT count(*)::int n FROM avisos_cancelacion_cita')).rows[0].n, 0);
  } finally { await db.query('ROLLBACK'); db.release(); }
});

test('generación: respuesta acotada para dos años, sin truncar cupos ni perder atomicidad', async t => {
  const f = await fixture(t);
  const gen = { id_clinica_servicio: f.its.id_clinica_servicio, desde: f.fecha,
    hasta: sumarDias(f.fecha, 729), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const previa = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', gen);
  assert.equal(previa.status, 200);
  assert.equal(previa.body.resumen.dias.length, 366);
  assert.ok(previa.body.resumen.dias_total > 366);
  assert.equal(previa.body.resumen.dias_truncados, true);
  const publicada = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion', { ...gen, huella: previa.body.huella });
  assert.equal(publicada.status, 201);
  assert.equal(publicada.body.cupos_creados, previa.body.resumen.cupos_a_crear);
  assert.equal((await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion', { ...gen, huella: previa.body.huella })).status, 409);
});

test('generación: el presupuesto interrumpe un lote posterior y revierte también el primero', async t => {
  const f = await fixture(t);
  const gen = { id_clinica_servicio: f.its.id_clinica_servicio, desde: f.fecha,
    hasta: sumarDias(f.fecha, 89), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const previa = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', gen);
  const antes = (await pool.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY id_espacio', [f.its.id_clinica_servicio])).rows;
  await pool.query(`CREATE FUNCTION auditoria_demora_lote() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.id_clinica_servicio='${f.its.id_clinica_servicio}' AND
      NEW.fecha_hora_inicio >= ('${sumarDias(f.fecha, 31)}'::date::timestamp AT TIME ZONE 'America/Mexico_City') THEN
      IF (SELECT count(*) FROM espacios_disponibles WHERE id_clinica_servicio=NEW.id_clinica_servicio)<2
        THEN RAISE EXCEPTION 'El primer lote no se escribió'; END IF;
      PERFORM pg_sleep(1);
    END IF; RETURN NEW; END $$;
    CREATE TRIGGER auditoria_demora_lote BEFORE INSERT ON espacios_disponibles FOR EACH ROW EXECUTE FUNCTION auditoria_demora_lote()`);
  const anterior = process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS;
  try {
    process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS = '500';
    const r = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion', { ...gen, huella: previa.body.huella });
    assert.equal(r.status, 503);
    assert.equal(r.body.codigo, 'PRESUPUESTO_AGENDA_AGOTADO');
    assert.deepEqual((await pool.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY id_espacio', [f.its.id_clinica_servicio])).rows, antes);
    assert.equal((await pool.query('SELECT count(*)::int n FROM agenda_quincenas WHERE id_clinica_servicio=$1', [f.its.id_clinica_servicio])).rows[0].n, 0);
  } finally {
    if (anterior === undefined) delete process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS; else process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS = anterior;
    await pool.query('DROP TRIGGER auditoria_demora_lote ON espacios_disponibles; DROP FUNCTION auditoria_demora_lote()');
  }
});

test('generación: limita la espera de bloqueos y libera la conexión sin publicar parcialmente', async t => {
  const f = await fixture(t);
  const gen = { id_clinica_servicio: f.its.id_clinica_servicio, desde: f.fecha,
    hasta: sumarDias(f.fecha, 89), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const bloqueador = await pool.connect();
  const anterior = process.env.PUNTOAX_AGENDA_BLOQUEO_MS;
  try {
    await bloqueador.query('BEGIN');
    await bloqueador.query('SELECT id_clinica FROM clinicas WHERE id_clinica=$1 FOR UPDATE', [f.centro.id_clinica]);
    process.env.PUNTOAX_AGENDA_BLOQUEO_MS = '100';
    const r = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', gen);
    assert.equal(r.status, 503);
    assert.equal(r.body.codigo, 'PRESUPUESTO_AGENDA_AGOTADO');
  } finally {
    if (anterior === undefined) delete process.env.PUNTOAX_AGENDA_BLOQUEO_MS; else process.env.PUNTOAX_AGENDA_BLOQUEO_MS = anterior;
    await bloqueador.query('ROLLBACK'); bloqueador.release();
  }
  assert.equal((await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', gen)).status, 200);
});

test('generación: desconectar al cliente revierte una escritura ya iniciada', async t => {
  const f = await fixture(t);
  const gen = { id_clinica_servicio: f.its.id_clinica_servicio, desde: f.fecha,
    hasta: sumarDias(f.fecha, 14), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const previa = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', gen);
  const antes = (await pool.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY id_espacio', [f.its.id_clinica_servicio])).rows;
  await pool.query(`CREATE FUNCTION auditoria_demora_desconexion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_sleep(0.5); RETURN NULL; END $$;
    CREATE TRIGGER auditoria_demora_desconexion AFTER INSERT ON espacios_disponibles FOR EACH STATEMENT EXECUTE FUNCTION auditoria_demora_desconexion()`);
  const controller = new AbortController();
  try {
    const pendiente = fetch(base + '/api/clinicas/mi-agenda/generacion', {
      method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${f.centro.sesion.token}` },
      body: JSON.stringify({ ...gen, huella: previa.body.huella }),
    }).catch(error => error);
    await esperarConsulta('', fila => fila.wait_event === 'PgSleep' && fila.query.includes('INSERT INTO espacios_disponibles'));
    controller.abort();
    assert.equal((await pendiente).name, 'AbortError');
    // Esperar la terminación real de la transacción, no una demora arbitraria.
    const observador = await pool.connect();
    try {
      await observador.query('BEGIN');
      await observador.query('SELECT id_clinica FROM clinicas WHERE id_clinica=$1 FOR UPDATE', [f.centro.id_clinica]);
      assert.deepEqual((await observador.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY id_espacio', [f.its.id_clinica_servicio])).rows, antes);
    } finally { await observador.query('ROLLBACK'); observador.release(); }
  } finally {
    controller.abort();
    await pool.query('DROP TRIGGER auditoria_demora_desconexion ON espacios_disponibles; DROP FUNCTION auditoria_demora_desconexion()');
  }
});

test('generación: el rango extremo se detiene por recursos, no por un tope de 60 días', async t => {
  const f = await fixture(t);
  const anterior = process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS;
  try {
    process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS = '100';
    const r = await api(f.centro.sesion, '/api/clinicas/mi-agenda/generacion/previsualizar', {
      id_clinica_servicio: f.its.id_clinica_servicio, desde: f.fecha, hasta: '9999-12-31', dias_semana: [0, 1, 2, 3, 4, 5, 6],
    });
    assert.equal(r.status, 503);
    assert.equal(r.body.codigo, 'PRESUPUESTO_AGENDA_AGOTADO');
    assert.equal((await pool.query('SELECT count(*)::int n FROM agenda_quincenas WHERE id_clinica_servicio=$1', [f.its.id_clinica_servicio])).rows[0].n, 0);
  } finally {
    if (anterior === undefined) delete process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS; else process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS = anterior;
  }
});
