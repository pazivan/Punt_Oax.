const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: esperar } = require('node:timers/promises');
const { consultarAsistente } = require('../asistenteIA');
const { crearResiliencia, configuracionAsistente, fallo } = require('../asistenteResiliencia');

const CENTRO = '11111111-1111-4111-8111-111111111111';
const pool = {
  async connect() {
    return {
      async query(sql) {
        await esperar(1);
        return { rows: /FROM clinicas c/.test(sql) ? [{
          id_clinica: CENTRO, nombre: 'Centro sintético carga', municipio: 'Oaxaca de Juárez',
          servicios: [{ categoria: 'ITS', nombre: 'Detección de ITS' }],
        }] : [] };
      },
      release() {},
    };
  },
};

for (const modo of ['normal', '503', 'timeout', '429']) {
  for (const usuarios of [1, 6, 10, 20]) {
    test(`carga SIMULADA: ${usuarios} usuarios, proveedor ${modo}`, async () => {
      const tiempos = [], resultados = [], eventos = [];
      let pico = 0, activasProveedor = 0;
      for (let ronda = 0; ronda < 5; ronda++) {
        const resiliencia = crearResiliencia({ config: {
          ...configuracionAsistente({}), totalMs: 1000, reservaLocalMs: 200, proveedorMs: 200,
          intentoMs: modo === 'timeout' ? 20 : 100, herramientaMs: 200,
          colaMs: 60, reintentos: 0, rpm: 10000,
        } });
        const llamarGeminiFn = async ({ contents, signal }) => {
          activasProveedor++; pico = Math.max(pico, activasProveedor);
          try {
            await esperar(modo === 'timeout' ? 500 : 10, undefined, { signal });
            if (modo === '503') throw fallo('gemini_503', 503);
            if (modo === '429') throw fallo('cuota', 429);
            return { candidates: [{ content: { parts: contents.length === 1
              ? [{ functionCall: { name: 'buscarCentros', args: { servicio: 'its' } } }]
              : [{ text: `Consulta verificada: [Ver ficha](/mapa?centro=${CENTRO})` }] } }] };
          } finally { activasProveedor--; }
        };
        await Promise.all(Array.from({ length: usuarios }, async () => {
          const inicio = performance.now();
          const r = await consultarAsistente({ pool, resiliencia, llamarGeminiFn,
            pregunta: 'Centros ITS en Oaxaca de Juárez',
            obtenerEnv: () => ({ apiKey: 'proveedor-simulado', modelo: 'gemini-3.1-flash-lite' }),
            logger: evento => eventos.push(evento) });
          tiempos.push(performance.now() - inicio); resultados.push(r);
        }));
        assert.deepEqual(resiliencia.cola.estado(), { activas: 0, en_cola: 0 });
      }
      assert.ok(resultados.every(r => r.status === 200));
      assert.ok(pico <= 3);
      assert.equal(activasProveedor, 0);
      tiempos.sort((a, b) => a - b);
      const p = n => Math.round(tiempos[Math.ceil(tiempos.length * n) - 1] * 10) / 10;
      console.log(JSON.stringify({ evento: 'carga_simulada', proveedor: modo, usuarios,
        muestras: tiempos.length, p50_ms: p(0.5), p95_ms: tiempos.length >= 20 ? p(0.95) : null,
        p99_ms: tiempos.length >= 100 ? p(0.99) : null, errores: 0,
        respaldos: resultados.filter(r => r.body.modo === 'local').length,
        llamadas_modelo: eventos.reduce((n, e) => n + e.llamadas_modelo, 0),
        concurrencia_maxima: pico, cola_max_ms: Math.max(...eventos.map(e => e.cola_ms)) }));
    });
  }
}
