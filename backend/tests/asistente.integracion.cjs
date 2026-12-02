const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHmac, createHash } = require('node:crypto');
const express = require('express');

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo base aislada puntoax_s4_test_agenda en 127.0.0.1:55491.');
}
const pool = require('../db');
const { autenticarToken, requerirRol, crearSesionActiva } = require('../auth');
const { registrarRutasAsistente, consultarAsistente } = require('../asistenteIA');
const { crearResiliencia, configuracionAsistente } = require('../asistenteResiliencia');
const { ejecutarLectura } = require('../asistenteConsultas');
const { festivoNacional } = require('../agendaClinica');
const { sumarDias } = require('../generadorCupos');
const { registrarRutasCorreo } = require('../correo');
const { registrarRutasGoogle } = require('../googleAuth');
const { probarSeis } = require('../scripts/probar-asistente-seis');
let servidor, base, centro, cs, cita, paciente, otro, clinica, admin;
const eventos = [];
let llamadasProveedor = 0;
const nombre = `Centro sintético asistente ${randomUUID().slice(0, 8)}`;
const actores = [];
const redPrueba = `red-sintetica-${randomUUID()}`;
const cookiesPrueba = [];

before(async () => {
  await pool.query('SELECT propuesto FROM clinicas_documentos LIMIT 1');
  centro = (await pool.query(`INSERT INTO clinicas(nombre,municipio_clave,estado_publicacion,correo_verificado_en,
    situacion_ubicacion,verificacion_datos,ubicacion_geo)
    VALUES($1,'20067','aprobada',now(),'fija','verificado',ST_SetSRID(ST_MakePoint(-96.7236,17.0654),4326)::geography)
    RETURNING id_clinica`, [nombre])).rows[0].id_clinica;
  cs = (await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio,detalle_servicio,costo,requisitos)
    SELECT $1,id_servicio,'Servicio sintético',NULL,'Requisitos confirmados sintéticos'
    FROM servicios WHERE categoria='ITS' AND activo LIMIT 1 RETURNING id_clinica_servicio`, [centro])).rows[0].id_clinica_servicio;
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
    SELECT $1,d,'08:00'::time,'18:00'::time FROM generate_series(0,6) d`, [centro]);
  async function usuario() {
    const correo = `${randomUUID()}@example.invalid`;
    const id = (await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
      VALUES($1,$2,now()) RETURNING id_usuario`, [correo, 'x'.repeat(60)])).rows[0].id_usuario;
    const s = { id, rol: 'usuario', ...(await crearSesionActiva(pool, { id, correo, rol: 'usuario' })) };
    actores.push(s); return s;
  }
  paciente = await usuario(); otro = await usuario();
  clinica = { id: centro, rol: 'clinica', ...(await crearSesionActiva(pool, { id: centro, correo: 'sintetico@example.invalid', rol: 'clinica' })) };
  actores.push(clinica);
  const aid = (await pool.query("INSERT INTO administradores(nombre,correo,password_hash) VALUES('Prueba',$1,$2) RETURNING id_administrador",
    [`${randomUUID()}@example.invalid`, 'x'.repeat(60)])).rows[0].id_administrador;
  admin = { id: aid, rol: 'administrador', ...(await crearSesionActiva(pool, { id: aid, correo: 'sintetico@example.invalid', rol: 'administrador' })) };
  actores.push(admin);
  let fecha = sumarDias((await pool.query("SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text hoy")).rows[0].hoy, 3);
  while (festivoNacional(fecha)) fecha = sumarDias(fecha, 1);
  const slot = (await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
    VALUES($1,($2::date+'10:00'::time) AT TIME ZONE 'America/Mexico_City') RETURNING id_espacio`, [cs, fecha])).rows[0].id_espacio;
  await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
    VALUES($1,($2::date+'11:00'::time) AT TIME ZONE 'America/Mexico_City')`, [cs, fecha]);
  cita = (await pool.query('INSERT INTO citas(id_usuario,id_espacio) VALUES($1,$2) RETURNING id_cita', [paciente.id, slot])).rows[0].id_cita;
  const app = express(); app.use(express.json({ limit: '16kb' }));
  const resiliencia = crearResiliencia({ config: configuracionAsistente({}) });
  registrarRutasAsistente(app, { pool, autenticarToken, requerirRol, logger: e => eventos.push(e),
    consultar: opciones => consultarAsistente({ ...opciones, resiliencia,
      obtenerEnv: () => ({ apiKey: '' }),
      llamarGeminiFn: async () => { llamadasProveedor++; throw Error('No llamar'); } }) });
  const { limiteIp } = registrarRutasCorreo(app, { pool });
  registrarRutasGoogle(app, { pool, limiteIp: (req, tipo, navegador) => limiteIp({ ...req, ip: redPrueba }, tipo, navegador),
    env: { GOOGLE_CLIENT_ID: 'cliente-sintetico', GOOGLE_ALLOWED_ORIGINS: 'http://localhost:5173' } });
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  if (cita) await pool.query('DELETE FROM citas WHERE id_cita=$1', [cita]);
  for (const a of actores) {
    await pool.query('DELETE FROM sesiones_activas WHERE cuenta_id=$1 AND rol=$2', [a.id, a.rol]);
    if (a.rol === 'usuario') await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [a.id]);
  }
  if (admin) await pool.query('DELETE FROM administradores WHERE id_administrador=$1', [admin.id]);
  if (centro) await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [centro]);
  if (cookiesPrueba.length) {
    const claves = [`ip:google_red:${redPrueba}`, ...cookiesPrueba.map(c => `ip:google_navegador:${c}`)]
      .map(c => createHmac('sha256', process.env.JWT_SECRET).update(c).digest('hex'));
    await pool.query('DELETE FROM limites_correo WHERE clave=ANY($1::text[])', [claves]);
    await pool.query('DELETE FROM desafios_google WHERE navegador_hash=ANY($1::text[])',
      [cookiesPrueba.map(c => createHash('sha256').update(c).digest('hex'))]);
  }
  await pool.end();
});
async function preguntar(pregunta, actor = paciente, extras = {}) {
  const r = await fetch(base + '/api/asistente/consultar', { method: 'POST', headers: {
    'Content-Type': 'application/json', ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}),
  }, body: JSON.stringify({ pregunta, ...extras }) });
  return { status: r.status, body: await r.json(), id: r.headers.get('x-request-id') };
}

test('respaldo consulta PostgreSQL real: ficha, servicios, horarios, costos, requisitos y cupos', async () => {
  for (const prefijo of ['Ficha', 'Servicios', 'Horarios', 'Costos', 'Requisitos', 'Disponibilidad']) {
    const r = await preguntar(`${prefijo} del centro "${nombre}"`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.respuesta, new RegExp(nombre));
    assert.equal(r.body.fuentes[0].id_clinica, centro);
    assert.ok(r.id);
    if (prefijo === 'Ficha') {
      assert.deepEqual(r.body.herramientas_usadas, ['obtenerFichaCentro']);
      assert.equal(eventos.at(-1).lecturas_completadas, 1);
    }
    if (prefijo === 'Costos') assert.match(r.body.respuesta, /no registrado|pendiente/);
    if (prefijo === 'Requisitos') assert.match(r.body.respuesta, /Requisitos confirmados sintéticos/);
    if (prefijo === 'Disponibilidad') assert.match(r.body.respuesta, /Cupos disponibles consultados: 1/);
  }
  assert.equal(llamadasProveedor, 0);
});

test('citas propias se resuelven sin IA y sin acceso a la cita ajena', async () => {
  const proxima = await preguntar('¿Cuándo es mi próxima cita?');
  assert.equal(proxima.status, 200);
  assert.equal(proxima.body.modo, 'local_privado');
  assert.deepEqual(proxima.body.citas.map(c => c.id_cita), [cita]);
  const ajena = await preguntar(`Estado de mi cita ${cita}`, otro, { id_usuario: paciente.id });
  assert.equal(ajena.status, 200);
  assert.deepEqual(ajena.body.citas, []);
  assert.ok(!JSON.stringify(ajena.body).includes(nombre));
  assert.equal(llamadasProveedor, 0);
});

test('cercanía autorizada usa PostGIS, sin enviar ubicación a proveedor ni registros', async () => {
  const r = await preguntar('Centros ITS cerca de mí', otro, { ubicacion: { lat: 17.0654, lng: -96.7236 } });
  assert.equal(r.status, 200);
  assert.ok(r.body.fuentes.some(c => c.id_clinica === centro));
  assert.equal(llamadasProveedor, 0);
  const logs = JSON.stringify(eventos);
  for (const privado of ['17.0654', '-96.7236', nombre, paciente.id, paciente.token, cita]) assert.ok(!logs.includes(privado));
});

test('sin resultados no inventa centros; autenticación y roles siguen vigentes', async () => {
  const r = await preguntar('Ficha del centro "INEXISTENTE-SINTETICO-UNICO"', otro);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.fuentes, []);
  assert.match(r.body.respuesta, /No encontré centros/);
  assert.equal((await preguntar('Hola', null)).status, 401);
  assert.equal((await preguntar('Hola', clinica)).status, 403);
  assert.equal((await preguntar('Hola', admin)).status, 403);
});

test('PostgreSQL cancela una consulta lenta y permite reutilizar el pool', async () => {
  await assert.rejects(ejecutarLectura(pool, db => db.query('SELECT pg_sleep(2)'), { ms: 80 }));
  assert.equal((await pool.query('SELECT 1 AS bien')).rows[0].bien, 1);
});

test('tres niveles con PostgreSQL real y Gemini simulado conservan ficha, fuentes y clave única', async () => {
  for (const nivel of ['principal', 'secundario', 'local']) {
    const modelos = [], claves = [];
    const r = await consultarAsistente({ pool, usuario: paciente,
      pregunta: `Ficha del centro "${nombre}"`, logger: () => {},
      resiliencia: crearResiliencia({ config: configuracionAsistente({}) }),
      obtenerEnv: () => ({ apiKey: 'clave-sintetica-sin-acceso', modelo: 'gemini-3.1-flash-lite',
        secundario: 'gemini-3.5-flash-lite' }),
      llamarGeminiFn: async p => {
        modelos.push(p.modelo); claves.push(p.apiKey);
        if (nivel === 'local' || nivel === 'secundario' && p.modelo === 'gemini-3.1-flash-lite') {
          throw Object.assign(new Error('Simulado'), { categoria: 'gemini_503', status: 503 });
        }
        return { candidates: [{ content: { parts: p.contents.length === 1
          ? [{ functionCall: { name: 'obtenerFichaCentro', args: { id_clinica: centro } } }]
          : [{ text: 'Consulta sintética con fuente registrada en PuntOax.' }] } }] };
      } });
    assert.equal(r.status, 200);
    assert.equal(r.body.origen_datos, 'postgresql');
    assert.equal(r.body.fuentes[0].id_clinica, centro);
    assert.equal(r.body.modo, nivel === 'local' ? 'local' : 'gemini');
    assert.equal(new Set(claves).size, 1);
    assert.equal(modelos.length, nivel === 'secundario' ? 3 : 2);
    assert.deepEqual(r.body.herramientas_usadas, ['obtenerFichaCentro']);
  }
});

test('Google admite 20 navegadores de una red pero conserva el límite individual', async () => {
  const pedir = cookie => fetch(base + '/api/auth/google/desafio', { method: 'POST', headers: {
    Origin: 'http://localhost:5173', 'Content-Type': 'application/json', 'X-Puntoax-Google': '1',
    Cookie: `puntoax_google=${cookie}`,
  }, body: '{}' });
  const cookies = Array.from({ length: 20 }, () => randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''));
  cookiesPrueba.push(...cookies);
  const resultados = await Promise.all(cookies.map(pedir));
  assert.ok(resultados.every(r => r.status === 200));
  for (let i = 1; i < 40; i++) assert.equal((await pedir(cookies[0])).status, 200);
  assert.equal((await pedir(cookies[0])).status, 429);
  assert.equal((await pedir(cookies[1])).status, 200);
});

test('carga HTTP local con autenticación y PostgreSQL reales: 1/6/10/20 pacientes', async () => {
  for (const usuarios of [1, 6, 10, 20]) {
    const grupo = [];
    for (let i = 0; i < usuarios; i++) {
      const correo = `${randomUUID()}@example.invalid`;
      const id = (await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
        VALUES($1,$2,now()) RETURNING id_usuario`, [correo, 'x'.repeat(60)])).rows[0].id_usuario;
      const actor = { id, rol: 'usuario', ...(await crearSesionActiva(pool, { id, correo, rol: 'usuario' })) };
      actores.push(actor); grupo.push(actor);
    }
    const latencias = [], respuestas = [];
    for (let ronda = 0; ronda < 5; ronda++) {
      await Promise.all(grupo.map(async actor => {
        const inicio = performance.now();
        const r = await preguntar(`Ficha del centro "${nombre}"`, actor);
        latencias.push(performance.now() - inicio); respuestas.push(r);
      }));
    }
    assert.ok(respuestas.every(r => r.status === 200 && r.body.modo === 'local'));
    assert.ok(respuestas.every(r => r.body.fuentes.some(f => f.id_clinica === centro)));
    assert.equal(llamadasProveedor, 0);
    if (usuarios === 6) {
      const seis = await probarSeis({ base, ejecutar: true, gratisConfirmado: true,
        tokens: grupo.map(actor => actor.token) });
      assert.equal(seis.errores, 0);
      assert.equal(seis.respuestas_locales, 6);
      assert.equal(seis.generadas_por_gemini, 0);
      assert.equal(llamadasProveedor, 0);
    }
    latencias.sort((a, b) => a - b);
    const p = n => Math.round(latencias[Math.ceil(latencias.length * n) - 1] * 10) / 10;
    console.log(JSON.stringify({ evento: 'carga_http_postgres_local', usuarios, muestras: latencias.length,
      p50_ms: p(0.5), p95_ms: latencias.length >= 20 ? p(0.95) : null,
      p99_ms: latencias.length >= 100 ? p(0.99) : null,
      errores: 0, respaldos: respuestas.length, llamadas_modelo: 0 }));
  }
});
