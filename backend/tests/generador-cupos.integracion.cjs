const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo se permite la base local aislada de agenda en 127.0.0.1:55491.');
}
const express = require('express');
const pool = require('../db');
const { autenticarToken, requerirRol, crearSesionActiva } = require('../auth');
const { registrarRutasAgendaClinica, festivoNacional } = require('../agendaClinica');
const { listarEspaciosDisponibles, solicitarCita, consultarCitaUsuario, registrarRutasCitas } = require('../citas');
const { revisarCuposNocturnos } = require('../scripts/deshabilitar-cupos-nocturnos');
const { sumarDias } = require('../generadorCupos');
let servidor, base, hoy;
const dia = fecha => new Date(`${fecha}T12:00:00Z`).getUTCDay();

before(async () => {
  const dir = path.resolve(__dirname, '../../db/migrations');
  // 017 es una corrección de datos de 31 centros reales, ajena a este esquema de prueba.
  for (const archivo of (await fs.readdir(dir)).filter(f =>
    f.endsWith('.up.sql') && !['002', '017'].includes(f.slice(0, 3)) && Number(f.slice(0, 3)) <= 25).sort()) {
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
  registrarRutasCitas(app, { pool, autenticarToken, requerirRol });
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}`;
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
async function solicitud(c, ruta, body, method = 'POST') {
  const r = await fetch(base + ruta, { method, headers: { 'Content-Type': 'application/json',
    ...(c?.token ? { Authorization: `Bearer ${c.token}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
const api = (actor, ruta, body, method) => solicitud(actor, `/api/clinicas/mi-agenda${ruta}`, body, method);

async function paciente() {
  const correo = `${randomUUID()}@example.invalid`;
  const { rows: [{ id_usuario: id }] } = await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [correo, 'x'.repeat(60)]);
  const { token } = await crearSesionActiva(pool, { id, correo, rol: 'usuario' });
  return { id, token };
}

async function citaConfirmada(usuario, idEspacio) {
  const { rows: [cita] } = await pool.query(`INSERT INTO citas(id_usuario,id_espacio)
    VALUES($1,$2) RETURNING id_cita`, [usuario.id, idEspacio]);
  return cita.id_cita;
}

async function leerCita(usuario, id) {
  const { status, body } = await solicitud(usuario, `/api/citas/${id}`, undefined, 'GET');
  assert.equal(status, 200);
  return body.cita;
}

async function totalAvisos(ids) {
  const { rows: [resultado] } = await pool.query(`SELECT count(*)::int AS total
    FROM avisos_cancelacion_cita WHERE id_cita = ANY($1::uuid[])`, [ids]);
  return resultado.total;
}
const parametros = c => ({
  id_clinica_servicio: c.servicios[0], desde: hoy, hasta: sumarDias(hoy, 14), dias_semana: [dia(c.fecha)],
});
const fechasDeAtencion = c => Array.from({ length: 15 }, (_, i) => sumarDias(hoy, i))
  .filter(fecha => dia(fecha) === dia(c.fecha) && !festivoNacional(fecha));
const conteo = async c => Number((await pool.query(`SELECT count(*) FROM espacios_disponibles e
  JOIN clinicas_servicios cs USING(id_clinica_servicio) WHERE cs.id_clinica=$1`, [c.id])).rows[0].count);
async function espacio(c, hora, habilitado = true, fecha = c.fecha) {
  return (await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado)
    VALUES($1,($2::date+$3::time) AT TIME ZONE 'America/Mexico_City',$4) RETURNING id_espacio`,
  [c.servicios[0], fecha, hora, habilitado])).rows[0].id_espacio;
}

test('#146: la migración 020 se revierte y vuelve a crear en PostgreSQL', async () => {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(await fs.readFile(path.resolve(__dirname, '../../db/migrations/020_avisos_cancelacion_cita.down.sql'), 'utf8'));
    assert.equal((await db.query("SELECT to_regclass('avisos_cancelacion_cita') AS tabla")).rows[0].tabla, null);
    await db.query(await fs.readFile(path.resolve(__dirname, '../../db/migrations/020_avisos_cancelacion_cita.up.sql'), 'utf8'));
    assert.deepEqual((await db.query('SELECT id_cita, creado_en FROM avisos_cancelacion_cita')).rows, []);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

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
  assert.equal(repetida.status, 200);
  assert.equal(repetida.body.resumen.cupos_a_crear, 0);
  assert.equal(repetida.body.resumen.omitidos.existentes, total);
  const recargada = await api(c, '', undefined, 'GET');
  assert.deepEqual(recargada.body.periodo_predeterminado, { desde: hoy, hasta: sumarDias(hoy, 14) });
  assert.equal(recargada.body.servicios.find(s =>
    s.id_clinica_servicio === c.servicios[0]).ultima_generacion_hasta, body.hasta);
  // Otra sesión puede ampliar el periodo sin tener que esperar la víspera.
  const { token } = await crearSesionActiva(pool, { id: c.id, correo: `${c.id}@example.invalid`, rol: 'clinica' });
  const cadena = { ...body, desde: sumarDias(body.hasta, 1), hasta: sumarDias(body.hasta, 15) };
  assert.equal((await api({ token }, '/generacion/previsualizar', cadena)).status, 200);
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
    { desde: sumarDias(hoy, -1) }, { hasta: sumarDias(hoy, -1) },
    { desde: '2027-02-30' }, { hasta: '2027-02-29' }, { desde: null },
    { hasta: '0000-01-01' }, { hasta: '10000-01-01' }, { hasta: [] }]) {
    assert.equal((await api(c, '/generacion/previsualizar', { ...parametros(c), ...parche })).status, 400);
  }
  const adelantada = { ...parametros(c), desde: sumarDias(hoy, 1), hasta: sumarDias(hoy, 15) };
  assert.equal((await api(c, '/generacion/previsualizar', adelantada)).status, 200);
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
  const body = { ...parametros(c), hasta: sumarDias(hoy, 364) };
  const p = await api(c, '/generacion/previsualizar', body);
  await espacio(c, '08:00');
  assert.equal((await api(c, '/generacion', { ...body, huella: p.body.huella })).body.codigo, 'PREVISUALIZACION_DESACTUALIZADA');
  const actualizado = await api(c, '/generacion/previsualizar', body);
  const respuestas = await Promise.all([1, 2].map(() => api(c, '/generacion', { ...body, huella: actualizado.body.huella })));
  assert.deepEqual(respuestas.map(r => r.status).sort(), [201, 409]);
  assert.equal(await conteo(c), actualizado.body.resumen.cupos_a_crear + 1);
  assert.equal((await pool.query(`SELECT count(*) = count(DISTINCT fecha_hora_inicio) AS unicos
    FROM espacios_disponibles WHERE id_clinica_servicio=$1`, [c.servicios[0]])).rows[0].unicos, true);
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
  assert.equal(agenda.body.consulta.hasta, sumarDias(hoy, 59));
  assert.equal(agenda.body.espacios.length, p.body.resumen.cupos_a_crear);
  const paciente = await listarEspaciosDisponibles(pool, c.id, { desde: hoy, hasta: sumarDias(hoy, 59) });
  assert.equal(paciente.status, 200);
  assert.equal(paciente.body.espacios.length, p.body.resumen.cupos_a_crear);
});

test('#145: un solo día respeta días independientes y franjas habituales adicionales', async () => {
  const c = await centro({ sinHorarios: true });
  const horarios = [1, 3, 5].flatMap(dia_semana => [
    { dia_semana, apertura: '08:30', cierre: '10:30' },
    { dia_semana, apertura: '14:00', cierre: '16:00' },
  ]);
  assert.equal((await api(c, '/horarios', { horarios }, 'PUT')).status, 200);
  let fecha = c.fecha;
  while (![1, 3, 5].includes(dia(fecha)) || festivoNacional(fecha)) fecha = sumarDias(fecha, 1);
  const body = { ...parametros(c), desde: fecha, hasta: fecha, dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const previa = await api(c, '/generacion/previsualizar', body);
  assert.equal(previa.body.resumen.cupos_a_crear, 4);
  assert.equal(await conteo(c), 0);
  assert.equal((await api(c, '/generacion', { ...body, huella: previa.body.huella })).status, 201);
  const { rows } = await pool.query(`SELECT to_char(fecha_hora_inicio AT TIME ZONE 'America/Mexico_City',
    'YYYY-MM-DD HH24:MI') AS hora FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY hora`, [c.servicios[0]]);
  assert.deepEqual(rows.map(r => r.hora), ['08:30', '09:30', '14:00', '15:00'].map(h => `${fecha} ${h}`));
  const mes = { ...body, hasta: sumarDias(fecha, 30) };
  const extendida = await api(c, '/generacion/previsualizar', mes);
  assert.ok(extendida.body.resumen.dias.every(d => [1, 3, 5].includes(dia(d.fecha))));
  assert.equal(extendida.body.resumen.omitidos.existentes, 4);
  assert.equal((await api(c, '/generacion', { ...mes, huella: extendida.body.huella })).status, 201);
});

for (const dias of [90, 365]) {
  test(`#145: genera ${dias} días por lotes, cuenta todos los festivos y permite repetir`, async () => {
    const c = await centro({ todos: true, cierre: '10:00' });
    if (dias === 365) {
      assert.equal((await api(c, '/horarios', { horarios: [0, 1, 2, 3, 4, 5, 6].map(dia_semana =>
        ({ dia_semana, es_24_horas: true })) }, 'PUT')).status, 200);
    }
    const horas = dias === 365 ? 24 : 2;
    const body = { ...parametros(c), desde: c.fecha, hasta: sumarDias(c.fecha, dias - 1),
      dias_semana: [0, 1, 2, 3, 4, 5, 6] };
    const fechas = Array.from({ length: dias }, (_, i) => sumarDias(c.fecha, i));
    const previa = await api(c, '/generacion/previsualizar', body);
    assert.equal(previa.status, 200);
    assert.equal(previa.body.resumen.total_candidatos, dias * horas);
    const esperado = fechas.filter(f => !festivoNacional(f)).length * horas;
    assert.equal(previa.body.resumen.cupos_a_crear, esperado);
    assert.equal(previa.body.resumen.omitidos.festivos, dias * horas - esperado);
    assert.equal(await conteo(c), 0, 'la vista previa no publica ningún lote');
    const confirmada = await api(c, '/generacion', { ...body, huella: previa.body.huella });
    assert.equal(confirmada.status, 201, JSON.stringify(confirmada.body));
    assert.equal(confirmada.body.cupos_creados, esperado);
    assert.deepEqual(confirmada.body.resumen, previa.body.resumen);
    assert.equal(await conteo(c), esperado);
    const repetida = await api(c, '/generacion/previsualizar', body);
    assert.equal(repetida.status, 200);
    assert.equal(repetida.body.resumen.cupos_a_crear, 0);
    assert.equal(repetida.body.resumen.omitidos.existentes, esperado);
    assert.equal((await api(c, '/generacion', { ...body, huella: repetida.body.huella })).status, 409);
    assert.equal(await conteo(c), esperado);
    const fechasGuardadas = await pool.query(`SELECT DISTINCT
      (fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date::text AS fecha
      FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY fecha`, [c.servicios[0]]);
    assert.deepEqual(fechasGuardadas.rows.map(r => r.fecha), fechas.filter(f => !festivoNacional(f)));
  });
}

test('#145/#146: ampliar conserva reservas y deshabilitados, y permite bloquear y reservar después de 60 días', async () => {
  const c = await centro({ todos: true });
  const usuario = await paciente();
  const reservado = await espacio(c, '09:00');
  const cita = await citaConfirmada(usuario, reservado);
  const deshabilitado = await espacio(c, '10:00', false);
  const inicial = { ...parametros(c), desde: c.fecha, hasta: sumarDias(c.fecha, 14), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const previa = await api(c, '/generacion/previsualizar', inicial);
  assert.equal((await api(c, '/generacion', { ...inicial, huella: previa.body.huella })).status, 201);
  const anteriores = (await pool.query(`SELECT * FROM espacios_disponibles
    WHERE id_clinica_servicio=$1 ORDER BY id_espacio`, [c.servicios[0]])).rows;
  const citaAnterior = await leerCita(usuario, cita);
  let lejana = sumarDias(c.fecha, 75);
  while (festivoNacional(lejana) || festivoNacional(sumarDias(lejana, 1))) lejana = sumarDias(lejana, 1);
  assert.equal((await api(c, '/bloqueos', { fecha: lejana })).status, 201);
  const ampliacion = { ...inicial, hasta: sumarDias(c.fecha, 100) };
  const ampliar = await api(c, '/generacion/previsualizar', ampliacion);
  assert.equal(ampliar.body.resumen.omitidos.bloqueados, 5);
  assert.equal((await api(c, '/generacion', { ...ampliacion, huella: ampliar.body.huella })).status, 201);
  assert.deepEqual((await pool.query(`SELECT * FROM espacios_disponibles
    WHERE id_espacio=ANY($1::uuid[]) ORDER BY id_espacio`, [anteriores.map(e => e.id_espacio)])).rows, anteriores);
  assert.deepEqual(await leerCita(usuario, cita), citaAnterior);
  assert.equal(await totalAvisos([cita]), 0);
  assert.equal((await pool.query('SELECT habilitado FROM espacios_disponibles WHERE id_espacio=$1',
    [deshabilitado])).rows[0].habilitado, false);
  const agenda = await api(c, `?desde=${lejana}`, undefined, 'GET');
  assert.equal(agenda.status, 200);
  assert.ok(agenda.body.bloqueados.some(b => b.fecha === lejana));
  assert.ok(agenda.body.espacios.every(e => e.id_espacio !== reservado));
  const ajena = await api(await centro(), `?desde=${lejana}`, undefined, 'GET');
  assert.deepEqual(ajena.body.espacios, []);
  for (const consulta of [`?desde=${lejana}&hasta=${c.fecha}`, '?desde=2027-02-30',
    `?desde=${hoy}&hasta=${sumarDias(hoy, 60)}`]) {
    assert.equal((await api(c, consulta, undefined, 'GET')).status, 400);
  }
  const disponibles = await solicitud(usuario, `/api/clinicas/${c.id}/espacios?desde=${lejana}&hasta=${sumarDias(lejana, 1)}`,
    undefined, 'GET');
  assert.equal(disponibles.status, 200);
  assert.equal(disponibles.body.espacios.length, 5, 'solo aparecen los del día siguiente al bloqueo');
  const cupo = disponibles.body.espacios[0];
  assert.equal((await solicitud(usuario, '/api/citas', { id_espacio: cupo.id_espacio, telefono: '+529511234567' })).status, 201);
  const resto = await listarEspaciosDisponibles(pool, c.id, { desde: lejana, hasta: sumarDias(lejana, 1) });
  assert.equal(resto.body.espacios.length, 4);
});

test('#145: un cambio en el último lote o un fallo de inserción revierte todos los lotes', async () => {
  const c = await centro({ todos: true, cierre: '09:00' });
  const body = { ...parametros(c), desde: c.fecha, hasta: sumarDias(c.fecha, 89), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const previa = await api(c, '/generacion/previsualizar', body);
  let ultima = body.hasta;
  while (festivoNacional(ultima)) ultima = sumarDias(ultima, -1);
  await espacio(c, '08:00', true, ultima);
  const caducada = await api(c, '/generacion', { ...body, huella: previa.body.huella });
  assert.equal(caducada.body.codigo, 'PREVISUALIZACION_DESACTUALIZADA');
  assert.equal(await conteo(c), 1, 'se revierten las inserciones de los primeros lotes');
  const actual = await api(c, '/generacion/previsualizar', body);
  await pool.query(`CREATE FUNCTION fallo_lote_prueba() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF (NEW.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date > '${sumarDias(c.fecha, 31)}'::date
      THEN RAISE EXCEPTION 'Fallo simulado de lote'; END IF; RETURN NEW; END; $$;
    CREATE TRIGGER fallo_lote_prueba BEFORE INSERT ON espacios_disponibles
    FOR EACH ROW EXECUTE FUNCTION fallo_lote_prueba()`);
  try {
    assert.equal((await api(c, '/generacion', { ...body, huella: actual.body.huella })).status, 500);
    assert.equal(await conteo(c), 1);
    assert.equal((await pool.query('SELECT count(*) FROM agenda_quincenas WHERE id_clinica_servicio=$1',
      [c.servicios[0]])).rows[0].count, '0');
  } finally {
    await pool.query('DROP TRIGGER fallo_lote_prueba ON espacios_disponibles; DROP FUNCTION fallo_lote_prueba()');
  }
  assert.equal((await api(c, '/generacion', { ...body, huella: actual.body.huella })).status, 201);
  assert.equal(await conteo(c), previa.body.resumen.cupos_a_crear);
});

test('no publica noches heredadas y respeta pausas y bloqueos de los días seleccionados', async () => {
  const c = await centro({ apertura: '22:30', cierre: '02:30', nocturno: true });
  const siguiente = sumarDias(c.fecha, 1);
  const body = { ...parametros(c), dias_semana: [dia(c.fecha), dia(siguiente)] };
  assert.equal((await api(c, '/generacion/previsualizar', body)).status, 409);
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
    VALUES($1,$2,'08:00','10:00'),($1,$2,'11:00','13:00')`, [c.id, dia(siguiente)]);
  const p = await api(c, '/generacion/previsualizar', body);
  assert.equal(p.status, 200);
  assert.equal(p.body.resumen.dias.some(d => d.fecha === c.fecha), false);
  assert.deepEqual(p.body.resumen.dias.find(d => d.fecha === siguiente), {
    fecha: siguiente, cupos: 4, primera_hora: '08:00', ultima_hora: '12:00',
  });
  await pool.query(`INSERT INTO clinicas_dias_bloqueados(id_clinica,fecha) VALUES($1,$2)`, [c.id, siguiente]);
  const bloqueada = await api(c, '/generacion/previsualizar', body);
  assert.equal(bloqueada.body.resumen.cupos_a_crear, p.body.resumen.cupos_a_crear - 4);
  assert.equal(bloqueada.body.resumen.omitidos.bloqueados, 4);
  assert.equal((await api(c, '/generacion', { ...body, huella: bloqueada.body.huella })).status, 201);
  const { rows } = await pool.query(`SELECT DISTINCT to_char(fecha_hora_inicio AT TIME ZONE 'America/Mexico_City', 'HH24:MI') AS hora
    FROM espacios_disponibles WHERE id_clinica_servicio = $1 ORDER BY hora`, [c.servicios[0]]);
  assert.deepEqual(rows.map(r => r.hora), ['08:00', '09:00', '11:00', '12:00']);
});

test('#144: agenda rechaza nuevos nocturnos y conserva la franja heredada al editar otros horarios', async () => {
  const c = await centro({ apertura: '22:00', cierre: '06:00', nocturno: true });
  const noche = { dia_semana: dia(c.fecha), apertura: '22:00', cierre: '06:00', cruza_medianoche: true };
  const otroDia = { ...noche, dia_semana: (noche.dia_semana + 1) % 7 };
  assert.equal((await api(c, '/horarios', { horarios: [noche, otroDia] }, 'PUT')).status, 400);
  assert.equal((await api(c, '/horarios', { horarios: [{ ...noche, cierre: '05:00' }] }, 'PUT')).status, 400);
  const jornada = { dia_semana: noche.dia_semana, es_24_horas: true };
  assert.equal((await api(c, '/horarios', { horarios: [noche, jornada] }, 'PUT')).status, 200);
  assert.equal((await api(c, '/horarios', { horarios: [jornada] }, 'PUT')).status, 200);
  const agenda = await api(c, '', undefined, 'GET');
  assert.deepEqual(agenda.body.horarios, [
    { ...jornada, apertura: '00:00', cierre: '00:00', cruza_medianoche: false },
    { ...noche, es_24_horas: false },
  ]);
});

test('#144/#146: saneamiento nocturno avisa una vez y conserva cupos con cobertura alternativa', async () => {
  const c = await centro({ apertura: '22:30', cierre: '06:00', nocturno: true });
  const siguiente = sumarDias(c.fecha, 1);
  const confirmado = await espacio(c, '23:30');
  const libre = await espacio(c, '05:00', true, siguiente);
  const parcial = await espacio(c, '02:30', true, siguiente);
  const cubierto = await espacio(c, '01:30', true, siguiente);
  const pasado = await espacio(c, '23:30', true, sumarDias(c.fecha, -7));
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
    VALUES($1,$2,'01:30','03:00')`, [c.id, dia(siguiente)]);
  const usuario = await paciente();
  const cita = await citaConfirmada(usuario, confirmado);

  const jornada = await centro({ apertura: '22:30', cierre: '06:00', nocturno: true });
  const fecha24 = sumarDias(jornada.fecha, 1);
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre,es_24_horas)
    VALUES($1,$2,'00:00','00:00',true)`, [jornada.id, dia(fecha24)]);
  const cubierto24 = await espacio(jornada, '02:30', true, fecha24);
  const cita24 = await citaConfirmada(await paciente(), cubierto24);

  const reservar = id => solicitarCita(pool, usuario.id, { id_espacio: id, telefono: '+529511234567' });
  assert.equal((await reservar(libre)).status, 409, 'protege incluso antes de ejecutar la operación');
  const lista = await listarEspaciosDisponibles(pool, c.id, { incluir_estado: '1' });
  assert.deepEqual(lista.body.espacios.map(e => e.id_espacio), [cubierto]);
  assert.deepEqual((await listarEspaciosDisponibles(pool, jornada.id, { incluir_estado: '1' })).body.espacios.map(e => e.id_espacio), [cubierto24]);
  const verCupo = async id => (await pool.query('SELECT habilitado FROM espacios_disponibles WHERE id_espacio=$1', [id])).rows[0].habilitado;
  const previa = await revisarCuposNocturnos(pool);
  assert.equal(previa.citas_afectadas, 1);
  const detalle = previa.detalle.find(clinica => clinica.id_clinica === c.id);
  assert.deepEqual(detalle.cupos.map(cupo => cupo.id_espacio).sort(), [confirmado, libre, parcial].sort());
  assert.deepEqual(detalle.cupos.filter(cupo => cupo.id_cita).map(cupo => cupo.id_cita), [cita]);
  assert.ok(detalle.cupos.every(cupo => cupo.fecha_hora_inicio instanceof Date && cupo.habilitado));
  const script = path.resolve(__dirname, '../scripts/deshabilitar-cupos-nocturnos.js');
  const ejecutar = args => spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, DOTENV_CONFIG_QUIET: 'true' }, encoding: 'utf8', timeout: 10000,
  });
  for (const args of [[], ['--aply'], ['--preview', 'extra']]) {
    assert.equal(ejecutar(args).status, 1, 'sin un modo explícito válido no debe operar');
  }
  const previewCli = ejecutar(['--preview']);
  assert.equal(previewCli.status, 0, previewCli.stderr);
  const salida = JSON.parse(previewCli.stdout.slice(previewCli.stdout.indexOf('{')));
  assert.equal(salida.modo, '--preview');
  assert.equal(salida.citas_afectadas, 1);
  assert.equal(salida.citas_canceladas, 0);
  assert.equal(salida.cupos_deshabilitados, 0);
  assert.ok(salida.detalle.some(clinica => clinica.cupos.some(cupo => cupo.id_cita === cita)));
  assert.equal(await totalAvisos([cita, cita24]), 0);
  assert.equal((await leerCita(usuario, cita)).estado, 'confirmada');
  assert.equal(await verCupo(libre), true);
  const aplicado = await revisarCuposNocturnos(pool, { aplicar: true });
  assert.equal(aplicado.citas_canceladas, 1);
  assert.equal(aplicado.cupos_deshabilitados, 3);
  const repetido = await revisarCuposNocturnos(pool, { aplicar: true });
  assert.equal(repetido.citas_canceladas, 0);
  assert.equal(repetido.cupos_deshabilitados, 0);
  for (const id of [libre, parcial, confirmado]) {
    assert.equal(await verCupo(id), false);
    assert.equal((await api(c, `/espacios/${id}`, { habilitado: true }, 'PATCH')).status, 409);
  }
  for (const id of [cubierto, cubierto24, pasado]) assert.equal(await verCupo(id), true);
  assert.equal((await reservar(cubierto)).status, 201);
  const conservada = await consultarCitaUsuario(pool, usuario.id, cita);
  assert.equal(conservada.body.cita.estado, 'cancelada');
  assert.ok(conservada.body.cita.aviso_cancelacion_en);
  assert.equal(conservada.body.cita.id_espacio, confirmado);
  assert.equal(await totalAvisos([cita]), 1);
  assert.equal(await totalAvisos([cita24]), 0);
  assert.equal((await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [cita24])).rows[0].estado, 'confirmada');
  const vista = await api(c, '', undefined, 'GET');
  const reservado = vista.body.espacios.find(e => e.id_espacio === confirmado);
  assert.equal(reservado.solo_nocturno, true);
  assert.equal(reservado.ocupado, false);
});

test('#146: cancelación individual notifica solo al titular y no se duplica al repetir', async () => {
  const c = await centro();
  const usuario = await paciente();
  const otro = await paciente();
  const futuro = await citaConfirmada(usuario, await espacio(c, '09:00'));
  const pasado = await citaConfirmada(usuario, await espacio(c, '09:00', true, sumarDias(hoy, -1)));
  const ruta = id => `/api/citas/${id}/estado`;
  const cambio = { estado: 'cancelada' };
  assert.equal((await solicitud(otro, ruta(futuro), cambio, 'PATCH')).status, 403);
  assert.equal((await solicitud(await centro(), ruta(futuro), cambio, 'PATCH')).status, 404);
  assert.equal((await solicitud(c, ruta(pasado), cambio, 'PATCH')).status, 409);
  assert.equal((await solicitud(c, ruta(futuro), cambio, 'PATCH')).status, 200);
  assert.equal((await solicitud(c, ruta(futuro), cambio, 'PATCH')).status, 409);
  assert.equal(await totalAvisos([futuro, pasado]), 1);
  const lista = await solicitud(usuario, '/api/citas', undefined, 'GET');
  const aviso = lista.body.citas.find(cita => cita.aviso_cancelacion_en);
  assert.equal(aviso.id_cita, futuro);
  assert.equal(aviso.estado, 'cancelada');
  assert.equal(aviso.fecha_hora_inicio, new Date(`${c.fecha}T09:00:00-06:00`).toISOString());
  assert.equal((await leerCita(usuario, pasado)).estado, 'confirmada');
  assert.deepEqual((await solicitud(otro, '/api/citas', undefined, 'GET')).body.citas, []);
  assert.equal((await solicitud(otro, `/api/citas/${futuro}`, undefined, 'GET')).status, 404);
});

test('#146: bloquear el día exige confirmar el conjunto exacto de reservas', async () => {
  const c = await centro();
  const primero = await paciente();
  const segundo = await paciente();
  const tercero = await paciente();
  const cupo = await espacio(c, '08:00');
  const inicial = await citaConfirmada(primero, cupo);
  const estable = await citaConfirmada(segundo, await espacio(c, '09:00'));
  const otraFecha = await citaConfirmada(segundo, await espacio(c, '09:00', true, sumarDias(c.fecha, 1)));
  const datos = { fecha: c.fecha };

  assert.equal((await api(c, '/bloqueos', datos)).status, 409);
  const previa = await api(c, '/bloqueos/previsualizar', datos);
  assert.equal(previa.body.citas_afectadas, 2);
  assert.equal((await solicitud(primero, `/api/citas/${inicial}/cancelar`, undefined, 'PATCH')).status, 200);
  const sustituta = await citaConfirmada(tercero, cupo);
  const caducado = await api(c, '/bloqueos', { ...datos, huella: previa.body.huella });
  assert.equal(caducado.status, 409);
  assert.equal(caducado.body.codigo, 'CONFIRMACION_BLOQUEO_DESACTUALIZADA');
  assert.equal(await totalAvisos([inicial, estable, sustituta]), 0);

  const vigente = await api(c, '/bloqueos/previsualizar', datos);
  assert.equal(vigente.body.citas_afectadas, 2);
  assert.notEqual(vigente.body.huella, previa.body.huella);
  const confirmacion = { ...datos, huella: vigente.body.huella };
  const bloqueado = await api(c, '/bloqueos', confirmacion);
  assert.equal(bloqueado.status, 201);
  assert.equal(bloqueado.body.citas_canceladas, 2);
  assert.equal((await api(c, '/bloqueos', confirmacion)).status, 409);
  assert.equal(await totalAvisos([inicial, estable, sustituta, otraFecha]), 2);
  assert.ok((await leerCita(segundo, estable)).aviso_cancelacion_en);
  assert.ok((await leerCita(tercero, sustituta)).aviso_cancelacion_en);
  assert.equal((await leerCita(primero, inicial)).aviso_cancelacion_en, null);
  assert.equal((await leerCita(segundo, otraFecha)).estado, 'confirmada');
  assert.equal((await pool.query('SELECT habilitado FROM espacios_disponibles WHERE id_espacio=$1', [cupo])).rows[0].habilitado, true,
    '#148: la capa de día bloqueado no sobrescribe el estado individual');
  assert.deepEqual((await listarEspaciosDisponibles(pool, c.id, { desde: c.fecha, hasta: c.fecha })).body.espacios, []);
});

test('#146: un fallo al guardar un aviso revierte las cancelaciones y el bloqueo', async () => {
  const c = await centro();
  const usuario = await paciente();
  const a = await citaConfirmada(usuario, await espacio(c, '08:00'));
  const b = await citaConfirmada(usuario, await espacio(c, '09:00'));
  const datos = { fecha: c.fecha };
  const previa = await api(c, '/bloqueos/previsualizar', datos);
  const confirmacion = { ...datos, huella: previa.body.huella };
  await pool.query(`CREATE FUNCTION fallo_aviso_prueba() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Fallo simulado de aviso'; END; $$;
    CREATE TRIGGER fallo_aviso_prueba BEFORE INSERT ON avisos_cancelacion_cita
    FOR EACH ROW EXECUTE FUNCTION fallo_aviso_prueba()`);
  try {
    assert.equal((await solicitud(c, `/api/citas/${a}/estado`, { estado: 'cancelada' }, 'PATCH')).status, 500);
    assert.equal((await api(c, '/bloqueos', confirmacion)).status, 500);
    assert.equal((await leerCita(usuario, a)).estado, 'confirmada');
    assert.equal((await leerCita(usuario, b)).estado, 'confirmada');
    assert.equal(await totalAvisos([a, b]), 0);
    const agenda = await api(c, '', undefined, 'GET');
    assert.ok(agenda.body.espacios.every(cupo => cupo.habilitado));
    assert.equal(agenda.body.bloqueados.length, 0);
  } finally {
    await pool.query(`DROP TRIGGER fallo_aviso_prueba ON avisos_cancelacion_cita;
      DROP FUNCTION fallo_aviso_prueba()`);
  }
  assert.equal((await api(c, '/bloqueos', confirmacion)).status, 201);
  assert.equal(await totalAvisos([a, b]), 2);
});

test('#148: consulta únicamente el periodo solicitado y conserva la historia de solo lectura', async () => {
  const c = await centro();
  const usuario = await paciente();
  const pasado = await espacio(c, '09:00', true, sumarDias(hoy, -1));
  const cita = await citaConfirmada(usuario, pasado);
  const futuro = await espacio(c, '09:00');
  const lejana = await espacio(c, '09:00', true, sumarDias(hoy, 120));
  const intervalo = `?desde=${sumarDias(hoy, -2)}&hasta=${c.fecha}`;
  const agenda = await api(c, intervalo, undefined, 'GET');
  assert.equal(agenda.status, 200);
  assert.deepEqual(agenda.body.espacios.map(e => e.id_espacio), [pasado, futuro]);
  assert.equal(agenda.body.espacios[0].es_futuro, false);
  assert.equal(agenda.body.espacios[0].estado_cita, 'confirmada');
  assert.equal(agenda.body.espacios.some(e => e.id_espacio === lejana), false);
  assert.equal((await api(c, `/espacios/${pasado}`, { habilitado: false }, 'PATCH')).status, 409);
  assert.equal((await api(c, `/bloqueos/${sumarDias(hoy, -1)}`, undefined, 'DELETE')).status, 400);
  assert.equal((await leerCita(usuario, cita)).estado, 'confirmada');
  assert.equal(await totalAvisos([cita]), 0);
});

test('#147/#148: agrega fechas excepcionales sin cambiar horarios, reservas, bloqueos ni cupos previos', async () => {
  const c = await centro();
  const usuario = await paciente();
  const habitual = parametros(c);
  const previa = await api(c, '/generacion/previsualizar', habitual);
  assert.equal((await api(c, '/generacion', { ...habitual, huella: previa.body.huella })).status, 201);
  const horarioAntes = (await pool.query('SELECT * FROM horarios_atencion WHERE id_clinica=$1 ORDER BY id_horario', [c.id])).rows;
  const antiguos = (await pool.query('SELECT * FROM espacios_disponibles WHERE id_clinica_servicio=$1 ORDER BY id_espacio',
    [c.servicios[0]])).rows;
  const reservado = antiguos.find(e => new Date(e.fecha_hora_inicio).toISOString().startsWith(c.fecha));
  const cita = await citaConfirmada(usuario, reservado.id_espacio);
  let excepcional = sumarDias(c.fecha, 1);
  while (festivoNacional(excepcional) || dia(excepcional) === dia(c.fecha)) excepcional = sumarDias(excepcional, 1);
  const bloqueada = sumarDias(excepcional, 7);
  assert.equal((await api(c, '/bloqueos', { fecha: bloqueada })).status, 201);
  const temporal = { ...habitual, desde: excepcional, hasta: sumarDias(excepcional, 14),
    dias_semana: [dia(excepcional)], tipo: 'complementario',
    tramos: [{ apertura: '09:00', cierre: '12:00' }, { apertura: '18:00', cierre: '20:00' }] };
  const plan = await api(c, '/generacion/previsualizar', temporal);
  assert.equal(plan.status, 200);
  assert.equal(plan.body.resumen.omitidos.bloqueados, 5);
  assert.equal(await conteo(c), antiguos.length);
  const resultados = await Promise.all([1, 2].map(() => api(c, '/generacion', { ...temporal, huella: plan.body.huella })));
  assert.deepEqual(resultados.map(r => r.status).sort(), [201, 409]);
  assert.deepEqual((await pool.query('SELECT * FROM horarios_atencion WHERE id_clinica=$1 ORDER BY id_horario',
    [c.id])).rows, horarioAntes);
  assert.deepEqual((await pool.query('SELECT * FROM espacios_disponibles WHERE id_espacio=ANY($1::uuid[]) ORDER BY id_espacio',
    [antiguos.map(e => e.id_espacio)])).rows, antiguos);
  assert.equal((await leerCita(usuario, cita)).estado, 'confirmada');
  const agenda = await api(c, `?desde=${excepcional}&hasta=${excepcional}`, undefined, 'GET');
  assert.equal(agenda.body.espacios.length, 5);
  assert.ok(agenda.body.espacios.every(e => e.es_complementario && e.habilitado));
  const disponibles = await listarEspaciosDisponibles(pool, c.id, { desde: excepcional, hasta: excepcional });
  assert.equal(disponibles.body.espacios.length, 5);
  const repetir = await api(c, '/generacion/previsualizar', temporal);
  assert.equal(repetir.body.resumen.cupos_a_crear, 0);
  const seleccion = { fecha: excepcional, ids_espacios: [disponibles.body.espacios[0].id_espacio], habilitado: false };
  assert.equal((await api(c, '/espacios/seleccion', seleccion, 'PATCH')).status, 200);
  assert.equal((await api(c, '/generacion/previsualizar', temporal)).body.resumen.cupos_a_crear, 0,
    'repetir no reactiva el cupo bloqueado');
  assert.equal((await api(c, '/espacios/seleccion', { ...seleccion, habilitado: true }, 'PATCH')).status, 200);
  assert.equal((await api(c, '/horarios', { horarios: [{ dia_semana: dia(c.fecha), apertura: '08:00', cierre: '09:00' }] },
    'PUT')).status, 200);
  assert.equal((await listarEspaciosDisponibles(pool, c.id, { desde: excepcional, hasta: excepcional })).body.espacios.length, 5,
    'el horario habitual no revoca autorizaciones temporales');
  const reserva = await solicitarCita(pool, usuario.id, {
    id_espacio: disponibles.body.espacios[1].id_espacio, telefono: '+529511234567',
  });
  assert.equal(reserva.status, 201);
  assert.equal((await api(await centro(), '/generacion/previsualizar', temporal)).status, 404);
  const ajena = await api(await centro(), `?desde=${excepcional}&hasta=${excepcional}`, undefined, 'GET');
  assert.deepEqual(ajena.body.espacios, []);
});

test('#147: rechaza tramos nocturnos y fechas inválidas sin escribir; permite una fecha sin horario habitual', async () => {
  const c = await centro({ sinHorarios: true });
  const datos = { ...parametros(c), desde: c.fecha, hasta: c.fecha, tipo: 'complementario',
    tramos: [{ apertura: '09:00', cierre: '12:00' }] };
  for (const cambio of [
    { tramos: [] }, { tramos: [{ apertura: '22:00', cierre: '06:00', cruza_medianoche: true }] },
    { tramos: [{ apertura: '12:00', cierre: '09:00' }] }, { desde: sumarDias(hoy, -1) },
  ]) assert.equal((await api(c, '/generacion/previsualizar', { ...datos, ...cambio })).status, 400);
  assert.equal(await conteo(c), 0);
  const previa = await api(c, '/generacion/previsualizar', datos);
  assert.equal(previa.body.resumen.cupos_a_crear, 3);
  assert.equal((await api(c, '/generacion', { ...datos, huella: previa.body.huella })).status, 201);
  const cerrado = await centro({ sinHorarios: true });
  await espacio(cerrado, '09:00', false);
  const desplazada = await api(cerrado, '/generacion/previsualizar', {
    ...datos, id_clinica_servicio: cerrado.servicios[0], desde: cerrado.fecha, hasta: cerrado.fecha,
    dias_semana: [dia(cerrado.fecha)], tramos: [{ apertura: '09:30', cierre: '10:30' }],
  });
  assert.equal(desplazada.body.resumen.cupos_a_crear, 0);
  assert.equal(desplazada.body.resumen.omitidos.solapados, 1);
});

test('#147: migración 021 reversible y protege citas futuras al intentar retirar autorizaciones', async () => {
  const c = await centro();
  const usuario = await paciente();
  const id = await espacio(c, '09:00');
  await pool.query('UPDATE espacios_disponibles SET es_complementario=TRUE WHERE id_espacio=$1', [id]);
  await citaConfirmada(usuario, id);
  const db = await pool.connect();
  const down = await fs.readFile(path.resolve(__dirname, '../../db/migrations/021_cupos_complementarios.down.sql'), 'utf8');
  try {
    await db.query('BEGIN');
    await assert.rejects(db.query(down), /Hay citas futuras en cupos complementarios/);
    await db.query('ROLLBACK');
    await db.query('BEGIN');
    await db.query("UPDATE citas SET estado='cancelada' WHERE id_espacio IN (SELECT id_espacio FROM espacios_disponibles WHERE es_complementario)");
    await db.query(down);
    await db.query(await fs.readFile(path.resolve(__dirname, '../../db/migrations/021_cupos_complementarios.up.sql'), 'utf8'));
    assert.equal((await db.query('SELECT es_complementario,habilitado FROM espacios_disponibles WHERE id_espacio=$1',
      [id])).rows[0].habilitado, false);
  } finally { await db.query('ROLLBACK'); db.release(); }
});

test('#148/#146: desbloquear el día conserva bloqueos individuales y no restaura citas', async () => {
  const c = await centro();
  const usuario = await paciente();
  const reservado = await espacio(c, '09:00');
  const cita = await citaConfirmada(usuario, reservado);
  const individual = await espacio(c, '11:00', false);
  const libre = await espacio(c, '12:00');
  const previa = await api(c, '/bloqueos/previsualizar', { fecha: c.fecha });
  assert.equal(previa.body.citas_afectadas, 1);
  assert.equal((await api(c, '/bloqueos', previa.body)).status, 201);
  const bloqueada = await api(c, `?desde=${c.fecha}&hasta=${c.fecha}`, undefined, 'GET');
  assert.ok(bloqueada.body.espacios.every(e => e.bloqueado_dia && !e.habilitado));
  assert.equal(bloqueada.body.espacios.find(e => e.id_espacio === individual).habilitado_individual, false);
  assert.equal((await api(c, `/espacios/${individual}`, { habilitado: true }, 'PATCH')).status, 409);
  assert.deepEqual((await listarEspaciosDisponibles(pool, c.id, { desde: c.fecha, hasta: c.fecha })).body.espacios, []);
  const ajena = await centro();
  await api(ajena, `/bloqueos/${c.fecha}`, undefined, 'DELETE');
  assert.equal((await api(c, `?desde=${c.fecha}&hasta=${c.fecha}`, undefined, 'GET')).body.bloqueados.length, 1);
  const respuestas = await Promise.all([1, 2].map(() => api(c, `/bloqueos/${c.fecha}`, undefined, 'DELETE')));
  assert.ok(respuestas.every(r => r.status === 200), 'desbloquear es idempotente');
  const disponibles = await listarEspaciosDisponibles(pool, c.id, { desde: c.fecha, hasta: c.fecha });
  assert.deepEqual(disponibles.body.espacios.map(e => e.id_espacio), [reservado, libre]);
  assert.equal((await leerCita(usuario, cita)).estado, 'cancelada');
  assert.equal(await totalAvisos([cita]), 1);
  assert.equal((await pool.query('SELECT habilitado FROM espacios_disponibles WHERE id_espacio=$1',
    [individual])).rows[0].habilitado, false);
});

test('#148: bloquear 09:00, 11:00 y 13:00 cancela solo su selección y notifica una vez', async () => {
  const c = await centro({ cierre: '16:00' });
  const usuario = await paciente();
  const ids = await Promise.all(['09:00', '11:00', '13:00'].map(hora => espacio(c, hora)));
  const citas = await Promise.all([ids[0], ids[2]].map(id => citaConfirmada(usuario, id)));
  const intacto = await espacio(c, '10:00');
  const otroDia = await espacio(c, '09:00', true, sumarDias(c.fecha, 1));
  const datos = { fecha: c.fecha, ids_espacios: ids };
  const ruta = '/espacios/seleccion';
  assert.equal((await api(null, `${ruta}/previsualizar`, datos)).status, 401);
  assert.equal((await api(usuario, `${ruta}/previsualizar`, datos)).status, 403);
  assert.equal((await api(await centro(), `${ruta}/previsualizar`, datos)).status, 404);
  assert.equal((await api(c, `${ruta}/previsualizar`, { ...datos, ids_espacios: [ids[0], ids[0]] })).status, 400);
  assert.equal((await api(c, `${ruta}/previsualizar`, { ...datos, ids_espacios: [ids[0], otroDia] })).status, 409);
  const previa = await api(c, `${ruta}/previsualizar`, datos);
  assert.equal(previa.body.citas_afectadas, 2);
  assert.equal(await totalAvisos(citas), 0);
  assert.equal((await api(c, ruta, { ...datos, habilitado: false }, 'PATCH')).status, 409);
  const confirmacion = { ...previa.body, habilitado: false };
  assert.equal((await api(c, ruta, { ...confirmacion, ids_espacios: [ids[0], ids[2], intacto] }, 'PATCH')).status, 409);
  assert.equal((await api(c, ruta, confirmacion, 'PATCH')).body.citas_canceladas, 2);
  assert.equal((await api(c, ruta, confirmacion, 'PATCH')).status, 409);
  assert.equal(await totalAvisos(citas), 2);
  const lista = await listarEspaciosDisponibles(pool, c.id, { desde: c.fecha, hasta: c.fecha });
  assert.deepEqual(lista.body.espacios.map(e => e.id_espacio), [intacto]);
  for (const id of citas) assert.equal((await leerCita(usuario, id)).estado, 'cancelada');
  const canceladas = await solicitud(usuario, '/api/citas', undefined, 'GET');
  assert.equal(canceladas.body.citas.filter(cita => cita.aviso_cancelacion_en).length, 2);
  const abiertas = await api(c, ruta, { ...datos, habilitado: true }, 'PATCH');
  assert.equal(abiertas.status, 200);
  assert.equal(await totalAvisos(citas), 2);
  for (const id of citas) assert.equal((await leerCita(usuario, id)).estado, 'cancelada');
  assert.equal((await listarEspaciosDisponibles(pool, c.id, { desde: c.fecha, hasta: c.fecha })).body.espacios.length, 4);
});

test('#148: confirmaciones simultáneas y nuevas reservas revalidan el conjunto exacto', async () => {
  const c = await centro();
  const usuario = await paciente();
  const cupo = await espacio(c, '09:00');
  const datos = { fecha: c.fecha, ids_espacios: [cupo] };
  const previa = await api(c, '/espacios/seleccion/previsualizar', datos);
  const cita = await citaConfirmada(usuario, cupo);
  assert.equal((await api(c, '/espacios/seleccion', { ...previa.body, habilitado: false }, 'PATCH')).status, 409);
  assert.equal(await totalAvisos([cita]), 0);
  const vigente = await api(c, '/espacios/seleccion/previsualizar', datos);
  const simultaneas = await Promise.all([1, 2].map(() => api(c, '/espacios/seleccion',
    { ...vigente.body, habilitado: false }, 'PATCH')));
  assert.deepEqual(simultaneas.map(r => r.status).sort(), [200, 409]);
  assert.equal(await totalAvisos([cita]), 1);
  const libre = await espacio(c, '10:00');
  const antes = await api(c, '/espacios/seleccion/previsualizar', { ...datos, ids_espacios: [libre] });
  const carrera = await Promise.all([
    api(c, '/espacios/seleccion', { ...antes.body, habilitado: false }, 'PATCH'),
    solicitarCita(pool, usuario.id, { id_espacio: libre, telefono: '+529511234567' }),
  ]);
  assert.ok((carrera[0].status === 200 && carrera[1].status === 409) ||
    (carrera[0].status === 409 && carrera[1].status === 201), 'solo una operación gana la carrera');
  const vista = await api(c, `?desde=${c.fecha}&hasta=${c.fecha}`, undefined, 'GET');
  const resultado = vista.body.espacios.find(e => e.id_espacio === libre);
  assert.ok(resultado.ocupado ? resultado.habilitado_individual : !resultado.habilitado_individual);
});

test('#148: fallo al insertar aviso revierte todos los horarios seleccionados', async () => {
  const c = await centro();
  const usuario = await paciente();
  const ids = await Promise.all(['09:00', '11:00'].map(hora => espacio(c, hora)));
  const citas = await Promise.all(ids.map(id => citaConfirmada(usuario, id)));
  const previa = await api(c, '/espacios/seleccion/previsualizar', { fecha: c.fecha, ids_espacios: ids });
  await pool.query(`CREATE FUNCTION fallo_seleccion_prueba() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Fallo simulado de selección'; END; $$;
    CREATE TRIGGER fallo_seleccion_prueba BEFORE INSERT ON avisos_cancelacion_cita
    FOR EACH ROW EXECUTE FUNCTION fallo_seleccion_prueba()`);
  try {
    assert.equal((await api(c, '/espacios/seleccion', { ...previa.body, habilitado: false }, 'PATCH')).status, 500);
    assert.equal(await totalAvisos(citas), 0);
    for (const id of citas) assert.equal((await leerCita(usuario, id)).estado, 'confirmada');
    assert.ok((await pool.query('SELECT habilitado FROM espacios_disponibles WHERE id_espacio=ANY($1::uuid[])',
      [ids])).rows.every(e => e.habilitado));
  } finally {
    await pool.query('DROP TRIGGER fallo_seleccion_prueba ON avisos_cancelacion_cita; DROP FUNCTION fallo_seleccion_prueba()');
  }
  assert.equal((await api(c, '/espacios/seleccion', { ...previa.body, habilitado: false }, 'PATCH')).status, 200);
  assert.equal(await totalAvisos(citas), 2);
});

test('#148/#144: no reabre nocturnos, festivos o selecciones solapadas', async () => {
  const c = await centro({ apertura: '22:00', cierre: '06:00', nocturno: true });
  const noche = await espacio(c, '23:00', false);
  assert.equal((await api(c, '/espacios/seleccion', {
    fecha: c.fecha, ids_espacios: [noche], habilitado: true,
  }, 'PATCH')).status, 409);
  const siguiente = sumarDias(c.fecha, 1);
  const temporal = { ...parametros(c), desde: siguiente, hasta: siguiente,
    dias_semana: [dia(siguiente)], tipo: 'complementario', tramos: [{ apertura: '01:00', cierre: '03:00' }] };
  const previa = await api(c, '/generacion/previsualizar', temporal);
  assert.equal((await api(c, '/generacion', { ...temporal, huella: previa.body.huella })).status, 201);
  const agenda = await api(c, `?desde=${siguiente}&hasta=${siguiente}`, undefined, 'GET');
  const excepcional = agenda.body.espacios.find(e => e.hora_local === '02:00');
  assert.equal(excepcional.es_complementario, true);
  assert.equal(excepcional.solo_nocturno, false, 'una autorización temporal explícita es cobertura alternativa');
  const fantasma = await espacio(c, '02:30', true, siguiente);
  try {
    assert.equal((await api(c, `/espacios/${excepcional.id_espacio}`, { habilitado: false }, 'PATCH')).status, 200);
    assert.equal((await api(c, `/espacios/${excepcional.id_espacio}`, { habilitado: true }, 'PATCH')).status, 200);
    const revision = await revisarCuposNocturnos(pool);
    assert.ok(!revision.detalle.flatMap(d => d.cupos).some(cupo => cupo.id_espacio === excepcional.id_espacio));
  } finally {
    await pool.query('UPDATE espacios_disponibles SET habilitado=FALSE WHERE id_espacio=$1', [fantasma]);
  }
  const normal = await centro();
  const a = await espacio(normal, '09:00', false);
  const b = await espacio(normal, '09:30', false);
  assert.equal((await api(normal, '/espacios/seleccion', {
    fecha: normal.fecha, ids_espacios: [a, b], habilitado: true,
  }, 'PATCH')).status, 409);
  const simultaneas = await Promise.all([a, b].map(id => api(normal, `/espacios/${id}`, { habilitado: true }, 'PATCH')));
  assert.deepEqual(simultaneas.map(r => r.status).sort(), [200, 409]);
  const festivo = `${Number(hoy.slice(0, 4)) + 1}-12-25`;
  const f = await espacio(normal, '09:00', false, festivo);
  assert.equal((await api(normal, `/espacios/${f}`, { habilitado: true }, 'PATCH')).status, 409);
});

test('#144/#146: un fallo de aviso en el saneamiento conserva citas y cupos de la clínica', async () => {
  const c = await centro({ apertura: '22:00', cierre: '06:00', nocturno: true });
  const usuario = await paciente();
  const libre = await espacio(c, '22:00');
  const reservado = await espacio(c, '23:00');
  const cita = await citaConfirmada(usuario, reservado);
  await pool.query(`CREATE FUNCTION fallo_saneamiento_prueba() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Fallo simulado en saneamiento'; END; $$;
    CREATE TRIGGER fallo_saneamiento_prueba BEFORE INSERT ON avisos_cancelacion_cita
    FOR EACH ROW EXECUTE FUNCTION fallo_saneamiento_prueba()`);
  try {
    await assert.rejects(revisarCuposNocturnos(pool, { aplicar: true }), /Fallo simulado en saneamiento/);
    assert.equal((await leerCita(usuario, cita)).estado, 'confirmada');
    assert.equal(await totalAvisos([cita]), 0);
    assert.ok((await pool.query(`SELECT habilitado FROM espacios_disponibles
      WHERE id_espacio = ANY($1::uuid[])`, [[libre, reservado]])).rows.every(cupo => cupo.habilitado));
  } finally {
    await pool.query(`DROP TRIGGER fallo_saneamiento_prueba ON avisos_cancelacion_cita;
      DROP FUNCTION fallo_saneamiento_prueba()`);
  }
  const aplicado = await revisarCuposNocturnos(pool, { aplicar: true });
  assert.equal(aplicado.citas_canceladas, 1);
  assert.equal(aplicado.cupos_deshabilitados, 2);
  assert.equal(await totalAvisos([cita]), 1);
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
  assert.equal((await api(c, '/generacion', { ...parametros(c), huella: p.body.huella })).status, 201);
});

test('#145: periodos previos no bloquean ampliaciones ni completar intervalos anteriores', async () => {
  const c = await centro({ todos: true, cierre: '09:00' });
  await pool.query('INSERT INTO agenda_quincenas(id_clinica_servicio,hasta) VALUES($1,$2)',
    [c.servicios[0], sumarDias(hoy, 120)]);
  const body = { ...parametros(c), desde: sumarDias(hoy, 1), hasta: sumarDias(hoy, 15), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const p = await api(c, '/generacion/previsualizar', body);
  assert.equal(p.status, 200);
  assert.equal((await api(c, '/generacion', { ...body, huella: p.body.huella })).status, 201);
  const cadena = { ...body, desde: sumarDias(hoy, 16), hasta: sumarDias(hoy, 30) };
  const siguiente = await api(c, '/generacion/previsualizar', cadena);
  assert.equal(siguiente.status, 200);
  assert.equal((await api(c, '/generacion', { ...cadena, huella: siguiente.body.huella })).status, 201);
  assert.equal((await pool.query('SELECT hasta::text FROM agenda_quincenas WHERE id_clinica_servicio=$1',
    [c.servicios[0]])).rows[0].hasta, sumarDias(hoy, 120), 'el registro informativo no retrocede');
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
