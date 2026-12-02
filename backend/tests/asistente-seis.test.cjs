const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: esperar } = require('node:timers/promises');
const { probarSeis } = require('../scripts/probar-asistente-seis');

const tokens = Array.from({ length: 6 }, (_, i) =>
  `cabecera.${Buffer.from(JSON.stringify({ id: `cuenta-sintetica-${i}` })).toString('base64url')}.firma`);
test('prueba de seis: por defecto no envía tráfico ni consume cuota', async () => {
  let llamadas = 0;
  const r = await probarSeis({ base: 'https://puntoax.online', fetchImpl: () => { llamadas++; } });
  assert.equal(r.modo, 'plan_sin_trafico');
  assert.equal(llamadas, 0);
});
test('prueba de seis: exige autorización y seis sesiones distintas antes de enviar', async () => {
  let llamadas = 0;
  const fetchImpl = () => { llamadas++; };
  await assert.rejects(probarSeis({ base: 'https://puntoax.online', ejecutar: true, tokens, fetchImpl }), /AUTORIZACION/);
  await assert.rejects(probarSeis({ base: 'https://puntoax.online', ejecutar: true,
    gratisConfirmado: true, tokens, fetchImpl }), /AUTORIZACION/);
  await assert.rejects(probarSeis({ base: 'https://puntoax.online', ejecutar: true,
    produccionAutorizada: true, tokens, fetchImpl }), /AUTORIZACION/);
  await assert.rejects(probarSeis({ base: 'https://otro.invalid', ejecutar: true, tokens, fetchImpl }), /DESTINO/);
  await assert.rejects(probarSeis({ ejecutar: true, gratisConfirmado: true, tokens: Array(6).fill(tokens[0]), fetchImpl }), /TOKENS/);
  await assert.rejects(probarSeis({ ejecutar: true, gratisConfirmado: true,
    tokens: tokens.map((_, i) => `cabecera.${tokens[0].split('.')[1]}.firma${i}`), fetchImpl }), /CUENTAS/);
  assert.equal(llamadas, 0);
});
test('prueba de seis: concurrencia máxima seis, sin reintentar 429 ni registrar credenciales', async () => {
  let llamadas = 0, activas = 0, pico = 0;
  const r = await probarSeis({ ejecutar: true, gratisConfirmado: true, tokens, fetchImpl: async (_url, options) => {
    const numero = ++llamadas;
    activas++; pico = Math.max(pico, activas);
    assert.equal(JSON.parse(options.body).pregunta, 'Centros en Oaxaca de Juárez');
    await esperar(5); activas--;
    return new Response(JSON.stringify({ respuesta: 'Orientación sintética', modo: 'local', fuentes: [] }), { status: numero === 6 ? 429 : 200 });
  } });
  assert.equal(llamadas, 6);
  assert.equal(pico, 6);
  assert.equal(activas, 0);
  assert.equal(r.errores, 1);
  assert.equal(r.respuestas_locales, 5);
  assert.ok(tokens.every(t => !JSON.stringify(r).includes(t)));
  assert.equal(r.p99_ms, null);
});

test('prueba de seis: HTTP 200 vacío no se confunde con asistencia ni generación exitosa', async () => {
  const r = await probarSeis({ ejecutar: true, gratisConfirmado: true, tokens,
    fetchImpl: async () => new Response('{}') });
  assert.equal(r.errores, 6);
  assert.equal(r.generadas_por_gemini, 0);
  assert.equal(r.respuestas_locales, 0);
});

test('prueba de seis: informa modelo utilizado, éxitos y respaldo sin exponer sesiones', async () => {
  let i = 0;
  const r = await probarSeis({ ejecutar: true, gratisConfirmado: true, tokens, fetchImpl: async () => {
    const n = i++;
    return new Response(JSON.stringify({ respuesta: 'Respuesta sintética', modo: n === 5 ? 'local' : 'gemini',
      modelo: n === 5 ? null : n < 3 ? 'gemini-3.1-flash-lite' : 'gemini-3.5-flash-lite' }));
  } });
  assert.equal(r.exitosas, 6);
  assert.equal(r.respuestas_locales, 1);
  assert.equal(r.respuestas_por_modelo['gemini-3.1-flash-lite'], 3);
  assert.equal(r.respuestas_por_modelo['gemini-3.5-flash-lite'], 2);
  assert.ok(tokens.every(t => !JSON.stringify(r).includes(t)));
});
