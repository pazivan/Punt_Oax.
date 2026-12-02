const { setTimeout: esperar } = require('node:timers/promises');

const fallo = (categoria, status = 503) => Object.assign(new Error(categoria), { categoria, status });
const numero = (v, defecto, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : defecto;
};
const modeloValido = v => typeof v === 'string' && /^gemini-[a-z0-9.-]{1,80}$/.test(v);

function configuracionAsistente(env = process.env) {
  const totalMs = numero(env.ASISTENTE_TOTAL_MS, 30000, 2000, 30000);
  const reservaLocalMs = Math.min(numero(env.ASISTENTE_RESERVA_LOCAL_MS, 7000, 1000, 10000), totalMs / 2);
  return {
    totalMs, reservaLocalMs,
    proveedorMs: Math.min(numero(env.ASISTENTE_PROVEEDOR_MS, 20000, 500, 22000), totalMs - reservaLocalMs),
    intentoMs: numero(env.ASISTENTE_INTENTO_MS, 6500, 100, 10000),
    herramientaMs: numero(env.ASISTENTE_HERRAMIENTA_MS, 3500, 100, 5000),
    concurrencia: numero(env.ASISTENTE_CONCURRENCIA, 3, 1, 5),
    colaMax: numero(env.ASISTENTE_COLA_MAX, 8, 0, 20),
    colaMs: numero(env.ASISTENTE_COLA_MS, 1200, 1, 2000),
    lecturas: numero(env.ASISTENTE_LECTURAS, 4, 1, 8),
    colaLecturas: numero(env.ASISTENTE_COLA_LECTURAS, 20, 0, 40),
    maxLlamadas: numero(env.ASISTENTE_MAX_LLAMADAS, 5, 1, 6),
    reintentos: numero(env.ASISTENTE_REINTENTOS, 1, 0, 1),
    retrasoMs: numero(env.ASISTENTE_RETRASO_MS, 350, 1, 1000),
    umbralCircuito: numero(env.ASISTENTE_CIRCUITO_UMBRAL, 3, 1, 10),
    circuitoMs: numero(env.ASISTENTE_CIRCUITO_MS, 30000, 100, 120000),
    cuotaMs: numero(env.ASISTENTE_CUOTA_MS, 60000, 100, 3600000),
    rpm: numero(env.ASISTENTE_GEMINI_RPM, 8, 1, 60),
  };
}

// El plazo incluye la lectura del cuerpo HTTP y propaga la cancelación al trabajo.
async function conPlazo(trabajo, { signal, ms, categoria = 'tiempo_agotado' }) {
  const controlador = new AbortController();
  const cancelar = () => controlador.abort(signal.reason || fallo('cancelada', 499));
  if (signal?.aborted) cancelar();
  else signal?.addEventListener('abort', cancelar, { once: true });
  const timer = setTimeout(() => controlador.abort(fallo(categoria, 504)), Math.max(1, ms));
  let alAbortar;
  try {
    controlador.signal.throwIfAborted();
    const interrumpida = new Promise((_, reject) => {
      alAbortar = () => reject(controlador.signal.reason);
      controlador.signal.addEventListener('abort', alAbortar, { once: true });
    });
    return await Promise.race([Promise.resolve().then(() => trabajo(controlador.signal)), interrumpida]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancelar);
    controlador.signal.removeEventListener('abort', alAbortar);
  }
}

function crearCola({ concurrencia, colaMax, colaMs }) {
  let activas = 0;
  let picoActivas = 0, picoCola = 0;
  const cola = [];
  function permiso() {
    activas++;
    picoActivas = Math.max(picoActivas, activas);
    let liberado = false;
    return () => {
      if (liberado) return;
      liberado = true;
      activas--;
      cola.shift()?.admitir();
    };
  }
  return {
    estado: () => ({ activas, en_cola: cola.length }),
    estadisticas: () => ({ pico_activas: picoActivas, pico_cola: picoCola }),
    adquirir: async (signal) => {
      signal?.throwIfAborted();
      if (activas < concurrencia) return permiso();
      if (cola.length >= colaMax) throw fallo('cola_llena');
      return new Promise((resolve, reject) => {
        let timer;
        const retirar = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancelar);
          const i = cola.indexOf(entrada);
          if (i >= 0) cola.splice(i, 1);
        };
        const cancelar = () => { retirar(); reject(signal.reason || fallo('cancelada', 499)); };
        const entrada = { admitir: () => { retirar(); resolve(permiso()); } };
        timer = setTimeout(() => { retirar(); reject(fallo('cola_agotada')); }, colaMs);
        signal?.addEventListener('abort', cancelar, { once: true });
        cola.push(entrada);
        picoCola = Math.max(picoCola, cola.length);
      });
    },
  };
}

function crearResiliencia({ config = configuracionAsistente(), reloj = Date.now, azar = Math.random } = {}) {
  const cola = crearCola(config);
  const colaLecturas = crearCola({ concurrencia: config.lecturas, colaMax: config.colaLecturas, colaMs: config.colaMs });
  const circuitos = new Map();
  let cuotaHasta = 0;
  let ventana = 0, llamadasVentana = 0;
  function circuito(modelo) {
    if (!circuitos.has(modelo)) circuitos.set(modelo, { fallos: 0, hasta: 0, prueba: false });
    return circuitos.get(modelo);
  }
  function entrar(modelo) {
    const ahora = reloj();
    if (ahora < cuotaHasta) throw fallo('cuota_en_espera', 429);
    const c = circuito(modelo);
    if (c.hasta && (ahora < c.hasta || c.prueba)) throw fallo('circuito_abierto');
    if (c.hasta) c.prueba = true;
    return c;
  }
  function consumirLlamada(metricas) {
    if (metricas.llamadas_modelo >= config.maxLlamadas) throw fallo('presupuesto_llamadas');
    if (reloj() - ventana >= 60000) { ventana = reloj(); llamadasVentana = 0; }
    if (llamadasVentana >= config.rpm) throw fallo('limite_proveedor_local');
    llamadasVentana++;
    metricas.llamadas_modelo++;
  }
  return {
    config,
    cola,
    colaLecturas,
    estado: () => ({ ...cola.estado(), cuotaHasta,
      circuitos: Object.fromEntries([...circuitos].map(([k, v]) => [k, { ...v }])) }),
    async llamar(llamar, params, { signal, metricas, secundario = '' }) {
      let modelo = params.modelo;
      let reintento = 0;
      while (true) {
        signal.throwIfAborted();
        let c;
        try {
          c = entrar(modelo);
          consumirLlamada(metricas);
          metricas.modelo = modelo;
          // Firmas/pensamientos de un modelo no son transferibles al secundario.
          const inicioLlamada = reloj();
          let datos;
          try {
            datos = await conPlazo(s => llamar({ ...params, modelo, signal: s,
              contents: modelo === params.modelo ? params.contents : params.contents.slice(0, 1) }),
              { signal, ms: config.intentoMs, categoria: 'gemini_timeout' });
          } finally {
            metricas.gemini_ms = (metricas.gemini_ms || 0) + Math.max(0, reloj() - inicioLlamada);
          }
          const partes = datos?.candidates?.[0]?.content?.parts;
          const fin = datos?.candidates?.[0]?.finishReason;
          if (fin && fin !== 'STOP' || !Array.isArray(partes) || !partes.length ||
              !partes.every(p => p && typeof p === 'object' && !Array.isArray(p)) ||
              !partes.some(p => typeof p.text === 'string' && p.text.trim() ||
                typeof p.functionCall?.name === 'string' && p.functionCall.name.length > 0)) {
            throw fallo('respuesta_invalida', 502);
          }
          metricas.respuestas_modelo = (metricas.respuestas_modelo || 0) + 1;
          metricas.http_proveedor = 200;
          c.fallos = 0; c.hasta = 0; c.prueba = false;
          return datos;
        } catch (error) {
          if (signal.aborted) { if (c) c.prueba = false; throw signal.reason; }
          const categoria = error.categoria || (error.status === 429 ? 'cuota' :
            error.status === 503 ? 'gemini_503' : error.status === 504 ? 'gemini_timeout'
              : error.status >= 400 && error.status < 500 ? 'configuracion_proveedor' : 'conexion');
          const transitorio = ['gemini_503', 'gemini_timeout', 'conexion'].includes(categoria);
          metricas.categoria_error = categoria;
          if (error.status) metricas.http_proveedor = error.status;
          if (c) {
            c.prueba = false;
            if (transitorio || categoria === 'respuesta_invalida') {
              c.fallos++;
              if (c.fallos >= config.umbralCircuito || c.hasta) c.hasta = reloj() + config.circuitoMs;
            }
          }
          if (categoria === 'cuota') {
            cuotaHasta = Math.max(cuotaHasta,
              reloj() + Math.max(config.cuotaMs, Math.min(error.retryAfterMs || 0, 3600000)));
            throw fallo('cuota', 429); // Nunca cambiar de modelo ni reintentar para eludir cuotas.
          }
          if ((transitorio || categoria === 'circuito_abierto') && secundario && modelo !== secundario) {
            modelo = secundario;
            metricas.modelo_secundario = true;
            continue;
          }
          // Si el principal y su respaldo ya fallaron, continuar localmente:
          // no amplificar una caída general con otro intento del secundario.
          if (transitorio && !metricas.modelo_secundario && reintento < config.reintentos && !(c?.hasta)) {
            reintento++;
            metricas.reintentos++;
            await esperar(config.retrasoMs * 2 ** (reintento - 1) * (0.5 + azar()), undefined, { signal });
            continue;
          }
          throw error.categoria ? error : fallo(categoria, error.status || 502);
        }
      }
    },
  };
}

// Un limitador por cuenta evita castigar a una escuela entera. Otro por red
// mantiene un techo agregado; las claves solo viven en memoria y no se registran.
function crearLimitador({ max = 15, ventanaMs = 600000, maxEntradas = 5000, reloj = Date.now } = {}) {
  const registros = new Map();
  return clave => {
    const ahora = reloj();
    if (registros.size >= maxEntradas) {
      for (const [k, v] of registros) if (ahora - v.inicio >= ventanaMs) registros.delete(k);
    }
    const previa = registros.get(clave);
    if (previa && ahora - previa.inicio < ventanaMs) {
      if (previa.cantidad >= max) return false;
      previa.cantidad++;
      return true;
    }
    if (registros.size >= maxEntradas) return false;
    registros.set(clave, { inicio: ahora, cantidad: 1 });
    return true;
  };
}

module.exports = { fallo, modeloValido, configuracionAsistente, conPlazo, crearCola, crearResiliencia, crearLimitador };
