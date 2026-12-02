const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: esperar } = require('node:timers/promises');
const { monitorEventLoopDelay } = require('node:perf_hooks');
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
      let colaPico = 0, lecturasPico = 0, colaLecturasPico = 0;
      const cpuInicio = process.cpuUsage(), inicioCaso = performance.now();
      const rssInicial = process.memoryUsage().rss;
      let rssMax = rssInicial, heapMax = process.memoryUsage().heapUsed;
      const recursos = setInterval(() => {
        const m = process.memoryUsage();
        rssMax = Math.max(rssMax, m.rss); heapMax = Math.max(heapMax, m.heapUsed);
      }, 10);
      const demora = monitorEventLoopDelay({ resolution: 10 });
      demora.enable();
      try {
        for (let ronda = 0; ronda < 20; ronda++) {
          const resiliencia = crearResiliencia({ config: {
            ...configuracionAsistente({}), totalMs: 1000, reservaLocalMs: 200, proveedorMs: 200,
            intentoMs: modo === 'timeout' ? 20 : 100, herramientaMs: 200,
            // Mantener la cola real de 1200 ms, compartida con las lecturas:
            // comprimirla a 60 ms mide saturación SQL artificial, no el despliegue.
            reintentos: 0, rpm: 10000,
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
          assert.deepEqual(resiliencia.colaLecturas.estado(), { activas: 0, en_cola: 0 });
          colaPico = Math.max(colaPico, resiliencia.cola.estadisticas().pico_cola);
          lecturasPico = Math.max(lecturasPico, resiliencia.colaLecturas.estadisticas().pico_activas);
          colaLecturasPico = Math.max(colaLecturasPico, resiliencia.colaLecturas.estadisticas().pico_cola);
        }
      } finally { clearInterval(recursos); demora.disable(); }
      assert.ok(resultados.every(r => r.status === 200), JSON.stringify(
        eventos.filter(e => e.http !== 200).map(e => ({
          http: e.http, categoria: e.categoria_error, duracion_ms: e.duracion_ms,
        }))));
      assert.ok(pico <= 3);
      assert.equal(activasProveedor, 0);
      tiempos.sort((a, b) => a - b);
      const p = n => Math.round(tiempos[Math.ceil(tiempos.length * n) - 1] * 10) / 10;
      const cpu = process.cpuUsage(cpuInicio);
      const ms = performance.now() - inicioCaso;
      const memoria = process.memoryUsage();
      rssMax = Math.max(rssMax, memoria.rss); heapMax = Math.max(heapMax, memoria.heapUsed);
      console.log(JSON.stringify({ evento: 'carga_simulada', proveedor: modo, usuarios,
        muestras: tiempos.length, p50_ms: p(0.5), p95_ms: tiempos.length >= 20 ? p(0.95) : null,
        p99_ms: tiempos.length >= 100 ? p(0.99) : null, errores: 0,
        respaldos: resultados.filter(r => r.body.modo === 'local').length,
        llamadas_modelo: eventos.reduce((n, e) => n + e.llamadas_modelo, 0),
        tasa_error: 0, porcentaje_respaldo: 100 * resultados.filter(r => r.body.modo === 'local').length / resultados.length,
        concurrencia_maxima: pico, cola_pico: colaPico, lecturas_activas_pico: lecturasPico,
        cola_lecturas_pico: colaLecturasPico, cola_max_ms: Math.max(...eventos.map(e => e.cola_ms)),
        recursos_proceso_prueba: { cpu_ms: (cpu.user + cpu.system) / 1000,
          cpu_porcentaje_un_nucleo: Math.round((cpu.user + cpu.system) / (ms * 10) * 10) / 10,
          rss_inicial_mib: rssInicial / 1048576, rss_max_muestreada_mib: rssMax / 1048576,
          heap_max_muestreado_mib: heapMax / 1048576, event_loop_max_ms: demora.max / 1e6 } }));
    });
  }
}

test('seis usuarios, límites predeterminados y latencias simuladas próximas a la observación real', async () => {
  const resiliencia = crearResiliencia({ config: configuracionAsistente({}) });
  const eventos = [], tiempos = [];
  const resultados = await Promise.all(Array.from({ length: 6 }, async () => {
    const inicio = performance.now();
    const r = await consultarAsistente({ pool, resiliencia,
      pregunta: 'Centros en Oaxaca de Juárez',
      obtenerEnv: () => ({ apiKey: 'simulado', modelo: 'gemini-3.1-flash-lite' }),
      logger: e => eventos.push(e),
      llamarGeminiFn: async ({ contents, signal }) => {
        await esperar(contents.length === 1 ? 600 : 1650, undefined, { signal });
        return { candidates: [{ content: { parts: contents.length === 1
          ? [{ functionCall: { name: 'buscarCentros', args: { municipio: 'Oaxaca de Juárez' } } }]
          : [{ text: 'Centro sintético de carga consultado.' }] } }] };
      } });
    tiempos.push(performance.now() - inicio);
    return r;
  }));
  assert.ok(resultados.every(r => r.status === 200));
  assert.equal(resultados.filter(r => r.body.modo === 'gemini').length, 3);
  assert.equal(resultados.filter(r => r.body.modo === 'local').length, 3);
  assert.deepEqual(resiliencia.cola.estado(), { activas: 0, en_cola: 0 });
  assert.deepEqual(resiliencia.colaLecturas.estado(), { activas: 0, en_cola: 0 });
  tiempos.sort((a, b) => a - b);
  console.log(JSON.stringify({ evento: 'seis_usuarios_latencia_calibrada_simulada', muestras: 6,
    p50_ms: Math.round(tiempos[2]), max_ms: Math.round(tiempos[5]), p95_ms: null, p99_ms: null,
    generadas_por_gemini: 3, respaldos_locales: 3, errores: 0,
    cola_max_ms: Math.max(...eventos.map(e => e.cola_ms)),
    concurrencia_pico: resiliencia.cola.estadisticas().pico_activas }));
});
