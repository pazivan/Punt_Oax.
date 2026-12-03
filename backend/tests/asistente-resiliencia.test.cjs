const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: esperar } = require('node:timers/promises');
const { consultarAsistente, registrarRutasAsistente } = require('../asistenteIA');
const { crearResiliencia, configuracionAsistente, crearCola, crearLimitador, conPlazo, fallo } = require('../asistenteResiliencia');
const { llamarGeminiREST } = require('../geminiProveedor');
const { interpretarConsulta } = require('../asistenteLocal');
const { ejecutarLectura } = require('../asistenteConsultas');
const express = require('express');
const { requerirRol } = require('../auth');

const CENTRO = '11111111-1111-4111-8111-111111111111';
const USUARIO = '22222222-2222-4222-8222-222222222222';
const configuracion = extras => ({
  ...configuracionAsistente({}), totalMs: 1000, reservaLocalMs: 200, proveedorMs: 400, intentoMs: 80,
  herramientaMs: 150, retrasoMs: 1, cuotaMs: 100, circuitoMs: 100,
  colaMs: 100, rpm: 1000, ...extras,
});
const respuestaModelo = parts => ({ candidates: [{ content: { role: 'model', parts } }] });
const funcion = (name = 'buscarCentros', args = { servicio: 'its' }) => respuestaModelo([{ functionCall: { name, args } }]);
const normal = async p => p.contents.length === 1 ? funcion() : respuestaModelo([{ text: `Centro sintético: [Ver ficha](/mapa?centro=${CENTRO})` }]);
function poolFalso() {
  const estado = { prestados: 0, consultas: 0, maxSimultaneasCliente: 0 };
  return {
    estado,
    async connect() {
      estado.prestados++;
      let activo = 0;
      return {
        async query(sql) {
          activo++; estado.consultas++;
          estado.maxSimultaneasCliente = Math.max(estado.maxSimultaneasCliente, activo);
          await esperar(1);
          activo--;
          if (/FROM clinicas c/.test(sql)) return { rows: [{
            id_clinica: CENTRO, nombre: 'Centro sintético', municipio: 'Oaxaca de Juárez', municipio_clave: '20067',
            estado_publicacion: 'aprobada', verificacion_datos: 'verificado', servicios: [{ nombre: 'Detección de ITS', categoria: 'ITS' }],
          }] };
          if (/FROM clinicas_servicios cs/.test(sql)) return { rows: [{ nombre: 'Detección de ITS', categoria: 'ITS', modalidad_atencion: null, requisitos: null, requiere_cita: true }] };
          if (/FROM horarios_atencion/.test(sql)) return { rows: [] };
          if (/FROM citas ci/.test(sql)) return { rows: [] };
          return { rows: [] };
        },
        release() { estado.prestados--; },
      };
    },
  };
}
async function consulta(extras = {}) {
  const pool = extras.pool || poolFalso();
  const resiliencia = extras.resiliencia || crearResiliencia({ config: configuracion() });
  return consultarAsistente({ pool, resiliencia, usuario: { id: USUARIO, rol: 'usuario' },
    pregunta: '¿Dónde hay centros ITS en Oaxaca de Juárez?', logger: () => {},
    obtenerEnv: () => ({ apiKey: 'clave-sintetica-no-valida', modelo: 'gemini-3.1-flash-lite' }),
    llamarGeminiFn: normal, ...extras });
}

test('Function Calling normal conserva fuentes y ejecuta solo lecturas serializadas', async () => {
  const pool = poolFalso();
  const r = await consulta({ pool });
  assert.equal(r.status, 200);
  assert.equal(r.body.modo, 'gemini');
  assert.equal(r.body.fuentes[0].id_clinica, CENTRO);
  assert.equal(r.body.asistencia_limitada, false);
  assert.equal(pool.estado.prestados, 0);
  assert.equal(pool.estado.maxSimultaneasCliente, 1);
});

for (const categoria of ['gemini_503', 'gemini_timeout', 'conexion', 'respuesta_invalida']) {
  test(`${categoria}: recuperación útil local sin devolver una caída del proveedor como caída del catálogo`, async () => {
    let llamadas = 0;
    const r = await consulta({ llamarGeminiFn: async () => { llamadas++; throw fallo(categoria, categoria === 'gemini_503' ? 503 : 502); } });
    assert.equal(r.status, 200);
    assert.equal(r.body.modo, 'local');
    assert.equal(r.body.asistencia_limitada, true);
    assert.match(r.body.respuesta, /Centro sintético/);
    assert.ok(llamadas <= 2);
  });
}

test('timeout real propaga AbortSignal al proveedor y libera permiso', async () => {
  const resiliencia = crearResiliencia({ config: configuracion({ intentoMs: 25, reintentos: 0 }) });
  let cancelada = false;
  const inicio = Date.now();
  const r = await consulta({ resiliencia, llamarGeminiFn: async ({ signal }) => {
    try { await esperar(1000, undefined, { signal }); }
    catch { cancelada = signal.aborted; throw signal.reason; }
  } });
  assert.equal(r.body.modo, 'local');
  assert.equal(cancelada, true);
  assert.ok(Date.now() - inicio < 600);
  assert.equal(resiliencia.estado().activas, 0);
});

test('429 respeta Retry-After y no reintenta ni cambia de modelo', async () => {
  let ahora = Date.now(), llamadas = 0;
  const resiliencia = crearResiliencia({ config: configuracion(), reloj: () => ahora });
  const opciones = { resiliencia,
    obtenerEnv: () => ({ apiKey: 'prueba', modelo: 'gemini-3.1-flash-lite', secundario: 'gemini-3.5-flash-lite' }),
    llamarGeminiFn: async () => { llamadas++; throw Object.assign(fallo('cuota', 429), { retryAfterMs: 500 }); } };
  assert.equal((await consulta(opciones)).body.modo, 'local');
  assert.equal((await consulta(opciones)).body.modo, 'local');
  assert.equal(llamadas, 1);
  ahora += 501;
  await consulta(opciones);
  assert.equal(llamadas, 2);
});

test('principal indisponible: secundario configurable funciona sin trasladar firmas del principal', async () => {
  const modelos = [];
  const r = await consulta({
    obtenerEnv: () => ({ apiKey: 'prueba', modelo: 'gemini-3.1-flash-lite', secundario: 'gemini-3.5-flash-lite' }),
    llamarGeminiFn: async p => {
      modelos.push(p.modelo);
      if (p.modelo === 'gemini-3.1-flash-lite') throw fallo('gemini_503');
      return normal(p);
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.modelo, 'gemini-3.5-flash-lite');
  assert.deepEqual(modelos, ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']);
});

test('ambos modelos indisponibles, o sin clave, conservan el respaldo', async () => {
  const r = await consulta({ obtenerEnv: () => ({ apiKey: 'prueba', modelo: 'gemini-3.1-flash-lite', secundario: 'gemini-3.5-flash-lite' }),
    llamarGeminiFn: async () => { throw fallo('gemini_503'); } });
  assert.equal(r.body.modo, 'local');
  assert.equal(r.status, 200);
  const sinClave = await consulta({ obtenerEnv: () => ({}) });
  assert.equal(sinClave.body.modo, 'local');
});

test('presupuesto total del proveedor cuenta todas las rondas y reserva tiempo local', async () => {
  const resiliencia = crearResiliencia({ config: configuracion({ proveedorMs: 60, intentoMs: 45 }) });
  let llamadas = 0;
  const inicio = Date.now();
  const r = await consulta({ resiliencia, llamarGeminiFn: async ({ signal }) => {
    llamadas++;
    await esperar(35, undefined, { signal });
    return funcion();
  } });
  assert.equal(r.body.modo, 'local');
  assert.ok(llamadas <= 2);
  assert.ok(Date.now() - inicio < 400);
  assert.equal(resiliencia.estado().activas, 0);
});

test('circuit breaker abre, permite una sola sonda y recupera', async () => {
  let ahora = Date.now(), intentos = 0;
  const resiliencia = crearResiliencia({ config: configuracion({ reintentos: 0, umbralCircuito: 1 }), reloj: () => ahora });
  const fn = async p => { intentos++; if (intentos === 1) throw fallo('gemini_503'); return normal(p); };
  await consulta({ resiliencia, llamarGeminiFn: fn });
  await consulta({ resiliencia, llamarGeminiFn: fn });
  assert.equal(intentos, 1);
  ahora += 101;
  const r = await consulta({ resiliencia, llamarGeminiFn: fn });
  assert.equal(r.body.modo, 'gemini');
  assert.equal(resiliencia.estado().circuitos['gemini-3.1-flash-lite'].hasta, 0);
});

test('cola acotada retira cancelaciones y vencimientos sin filtrar permisos', async () => {
  const cola = crearCola({ concurrencia: 1, colaMax: 1, colaMs: 15 });
  const liberar = await cola.adquirir();
  const control = new AbortController();
  const espera = cola.adquirir(control.signal);
  await assert.rejects(cola.adquirir(), /cola_llena/);
  control.abort(fallo('cancelada', 499));
  await assert.rejects(espera, /cancelada/);
  await assert.rejects(cola.adquirir(), /cola_agotada/);
  liberar(); liberar();
  assert.deepEqual(cola.estado(), { activas: 0, en_cola: 0 });
});

test('cancelación en vuelo no inicia un respaldo ni deja consultas activas', async () => {
  const resiliencia = crearResiliencia({ config: configuracion() });
  const control = new AbortController();
  const promise = consulta({ resiliencia, signal: control.signal, llamarGeminiFn: async ({ signal }) => {
    await esperar(1000, undefined, { signal }); return funcion();
  } });
  control.abort(fallo('cancelada', 499));
  assert.equal((await promise).status, 499);
  await esperar(1);
  assert.equal(resiliencia.estado().activas, 0);
});

test('preguntas personales/sensibles jamás se envían al proveedor, ni los logs contienen texto', async () => {
  let llamadas = 0;
  const eventos = [];
  for (const pregunta of ['Tengo VIH y me llamo Paciente Sintético', 'Mi correo es ficticio@example.invalid', '¿Cuándo es mi próxima cita?', 'Dame las citas de otra persona', 'No puedo respirar']) {
    const r = await consulta({ pregunta, logger: e => eventos.push(e),
      llamarGeminiFn: async () => { llamadas++; return funcion(); } });
    assert.equal(r.status, 200);
    assert.equal(r.body.modelo, null);
    assert.ok(!JSON.stringify(eventos).includes(pregunta));
  }
  assert.equal(llamadas, 0);
  assert.ok(!JSON.stringify(eventos).includes(USUARIO));
});

test('contrato transmitido contiene intención canónica, nunca pregunta original ni coordenadas', async () => {
  const enviados = [];
  const pregunta = '¿Dónde hay centros ITS en Oaxaca de Juárez? Por favor, gracias.';
  await consulta({ pregunta, llamarGeminiFn: async p => { enviados.push(JSON.stringify(p)); return normal(p); } });
  assert.ok(enviados.length > 0);
  assert.ok(enviados.every(p => !p.includes(pregunta)));
  assert.equal((await consulta({ pregunta: 'Centros cerca de mí', ubicacion: { lat: 17.0654, lng: -96.7236 },
    llamarGeminiFn: async () => { throw Error('No debe llamar'); } })).body.modelo, null);
});

test('consulta no interpretable pide aclaración sin inventar datos', async () => {
  let conectada = false;
  const r = await consulta({ pregunta: '¿Qué significa esto?', pool: { connect: () => { conectada = true; } } });
  assert.equal(r.status, 200);
  assert.match(r.body.respuesta, /municipio completo|nombre del centro/);
  assert.equal(conectada, false);
});

test('enlaces externos, identificadores inventados y funciones no autorizadas no producen acciones', async () => {
  const r = await consulta({ llamarGeminiFn: async p => p.contents.length === 1 ? funcion()
    : respuestaModelo([{ text: `[externo](https://ejemplo.invalid/robar) [falso](/mapa?centro=33333333-3333-4333-8333-333333333333) [válido](/mapa?centro=${CENTRO})` }]) });
  assert.ok(!r.body.respuesta.includes('https://'));
  assert.ok(!r.body.respuesta.includes('33333333'));
  assert.ok(r.body.respuesta.includes(`/mapa?centro=${CENTRO}`));
  const manipulada = await consulta({ llamarGeminiFn: async () => funcion('borrarUsuarios') });
  assert.equal(manipulada.body.modo, 'local');
});

test('transport REST clasifica errores sin copiar mensajes del proveedor', async () => {
  for (const status of [503, 429, 403, 500]) {
    await assert.rejects(llamarGeminiREST({ apiKey: 'secreto-falso', modelo: 'gemini-3.1-flash-lite', contents: [], tools: [],
      fetchImpl: async () => new Response('Datos que no deben registrarse', { status, headers: { 'Retry-After': '12' } }) }),
    e => e.status === status && !e.message.includes('Datos'));
  }
  await assert.rejects(llamarGeminiREST({ apiKey: 'prueba', modelo: 'gemini-3.1-flash-lite', contents: [], tools: [],
    fetchImpl: async () => new Response('no-json') }), /respuesta_invalida/);
});

test('limitador separa cuentas de una red y libera ventanas sin crecer indefinidamente', () => {
  let ahora = 1000;
  const limitar = crearLimitador({ max: 2, maxEntradas: 2, ventanaMs: 100, reloj: () => ahora });
  assert.equal(limitar('a'), true); assert.equal(limitar('a'), true);
  assert.equal(limitar('a'), false); assert.equal(limitar('b'), true);
  assert.equal(limitar('c'), false);
  ahora += 101;
  assert.equal(limitar('c'), true);
});

test('cancelación HTTP propaga la señal y el mismo usuario puede consultar después', async () => {
  const app = express(); app.use(express.json());
  let cancelada;
  const observada = new Promise(resolve => { cancelada = resolve; });
  let primera;
  const iniciada = new Promise(resolve => { primera = resolve; });
  let llamadas = 0;
  registrarRutasAsistente(app, { pool: null, requerirRol, logger: () => {},
    autenticarToken: (req, _res, next) => { req.usuario = { id: USUARIO, rol: 'usuario' }; next(); },
    consultar: async ({ signal }) => {
      llamadas++;
      if (llamadas > 1) return { status: 200, body: { respuesta: 'Segunda consulta' } };
      primera();
      await new Promise(resolve => signal.addEventListener('abort', () => { cancelada(); resolve(); }, { once: true }));
      return { status: 499, body: {} };
    } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/asistente/consultar`;
    const controlador = new AbortController();
    const peticion = fetch(url, { method: 'POST', signal: controlador.signal }).catch(() => {});
    await iniciada;
    controlador.abort();
    await conPlazo(() => observada, { ms: 1000 });
    await peticion;
    await esperar(5);
    const r = await fetch(url, { method: 'POST' });
    assert.equal(r.status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('intenciones deterministas distinguen citas propias, filtros y municipios desconocidos', () => {
  assert.equal(interpretarConsulta('Mis citas de mañana').herramienta, 'consultarMisCitasPorFecha');
  assert.equal(interpretarConsulta('Mis citas el 2026-02-30').tipo, 'aclarar');
  assert.equal(interpretarConsulta('Costos ITS en Oaxaca de Juárez').herramienta, 'consultarCostos');
  assert.equal(interpretarConsulta('Centros en municipio inventado').tipo, 'aclarar');
  assert.equal(interpretarConsulta('Horarios del centro "Clínica sintética"').args.nombre, 'Clínica sintética');
  assert.equal(interpretarConsulta('Centros en Oaxaca de Juárez y Salina Cruz').tipo, 'aclarar');
});

test('búsqueda por nombre no se convierte en listado de todos los centros', async () => {
  const r = await consulta({ pregunta: 'Dónde está el centro "Centro sintético"', obtenerEnv: () => ({}) });
  assert.equal(r.status, 200);
  assert.ok(r.body.herramientas_usadas.includes('obtenerFichaCentro'));
  assert.ok(!r.body.herramientas_usadas.includes('buscarCentros'));
});

test('conexión PostgreSQL tardía después de cancelar se destruye y libera el turno', async () => {
  const cola = crearCola({ concurrencia: 1, colaMax: 1, colaMs: 100 });
  let liberarConexion, destruida;
  const conectada = new Promise(resolve => { liberarConexion = resolve; });
  const pool = { connect: () => conectada };
  await assert.rejects(ejecutarLectura(pool, () => {}, { ms: 10, cola }), /consulta_timeout/);
  assert.deepEqual(cola.estado(), { activas: 1, en_cola: 0 });
  liberarConexion({ release: valor => { destruida = valor; } });
  await esperar(1);
  assert.equal(destruida, true);
  assert.deepEqual(cola.estado(), { activas: 0, en_cola: 0 });
});

test('403 del proveedor no consume reintentos de errores transitorios', async () => {
  let llamadas = 0;
  const r = await consulta({ llamarGeminiFn: async () => { llamadas++; throw Object.assign(new Error('No registrar'), { status: 403 }); } });
  assert.equal(r.status, 200);
  assert.equal(r.body.modo, 'local');
  assert.equal(llamadas, 1);
});

test('respuestas vacías, nulas o malformadas activan el respaldo sin reintentos de red', async () => {
  for (const datos of [null, {}, respuestaModelo([]), respuestaModelo([null]),
    respuestaModelo([{ functionCall: {} }])]) {
    let llamadas = 0;
    const r = await consulta({ llamarGeminiFn: async () => { llamadas++; return datos; } });
    assert.equal(r.body.modo, 'local');
    assert.equal(llamadas, 1);
  }
});

test('cancelación durante backoff detiene el reintento', async () => {
  const resiliencia = crearResiliencia({ config: configuracion({ retrasoMs: 500 }) });
  const control = new AbortController();
  let llamadas = 0, iniciada;
  const inicio = new Promise(resolve => { iniciada = resolve; });
  const promesa = consulta({ resiliencia, signal: control.signal, llamarGeminiFn: async () => {
    llamadas++; iniciada(); throw fallo('gemini_503', 503);
  } });
  await inicio;
  await esperar(5);
  control.abort(fallo('cancelada', 499));
  assert.equal((await promesa).status, 499);
  assert.equal(llamadas, 1);
  assert.equal(resiliencia.cola.estado().activas, 0);
});

test('circuito entreabierto admite una sola sonda concurrente', async () => {
  let ahora = Date.now(), liberarSonda;
  const resiliencia = crearResiliencia({ config: configuracion({ umbralCircuito: 1, reintentos: 0 }), reloj: () => ahora });
  const signal = new AbortController().signal;
  const params = { modelo: 'gemini-3.1-flash-lite', contents: [] };
  const opciones = () => ({ signal, metricas: { llamadas_modelo: 0, reintentos: 0 } });
  await assert.rejects(resiliencia.llamar(async () => { throw fallo('gemini_503'); }, params, opciones()));
  ahora += 101;
  const retenida = new Promise(resolve => { liberarSonda = resolve; });
  const sonda = resiliencia.llamar(() => retenida, params, opciones());
  await assert.rejects(resiliencia.llamar(() => { throw Error('No entrar'); }, params, opciones()), /circuito_abierto/);
  liberarSonda(respuestaModelo([{ text: 'Recuperado' }]));
  await sonda;
  assert.equal(resiliencia.estado().circuitos[params.modelo].hasta, 0);
});
