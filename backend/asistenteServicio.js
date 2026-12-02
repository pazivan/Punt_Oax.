const { randomUUID } = require('node:crypto');
const herramientas = require('./asistenteIA');
const { interpretarConsulta, respuestaOrientacion, describirResultado } = require('./asistenteLocal');
const { llamarGeminiREST } = require('./geminiProveedor');
const { ejecutarLectura } = require('./asistenteConsultas');
const { conPlazo, crearResiliencia, crearLimitador, modeloValido, fallo } = require('./asistenteResiliencia');

const resilienciaCompartida = crearResiliencia();
const entorno = () => ({
  apiKey: process.env.GEMINI_API_KEY || '',
  modelo: process.env.GEMINI_MODEL || herramientas.MODELO_POR_DEFECTO,
  secundario: process.env.GEMINI_FALLBACK_VERIFICADO === '1'
    ? process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite' : '',
});
const registrarEvento = evento => console.info(JSON.stringify(evento));
const respuesta = (status, body) => ({ status, body });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const declaracionesPublicas = herramientas.DECLARACIONES_FUNCIONES
  .filter(d => !herramientas.HERRAMIENTAS_CITAS_PACIENTE.has(d.name) && d.name !== 'buscarCentrosCercanos');

function validarArgumentos(nombre, args) {
  const declaracion = herramientas.DECLARACIONES_FUNCIONES.find(d => d.name === nombre);
  if (!declaracion || !args || typeof args !== 'object' || Array.isArray(args)) throw fallo('argumentos_invalidos', 502);
  const propiedades = declaracion.parameters.properties;
  for (const [clave, valor] of Object.entries(args)) {
    if (valor === undefined) continue;
    const regla = Object.hasOwn(propiedades, clave) ? propiedades[clave] : null;
    if (!regla || regla.type === 'STRING' && (typeof valor !== 'string' || valor.length > 150 || valor.includes('\0')) ||
        ['NUMBER', 'INTEGER'].includes(regla.type) && (typeof valor !== 'number' || !Number.isFinite(valor)) ||
        regla.type === 'INTEGER' && !Number.isInteger(valor) || regla.enum && !regla.enum.includes(valor)) {
      throw fallo('argumentos_invalidos', 502);
    }
  }
}

async function consultarAsistente({
  pool, pregunta, ubicacion = null, usuario = null, signal,
  obtenerEnv = entorno, llamarGeminiFn = llamarGeminiREST,
  resiliencia = resilienciaCompartida, logger = registrarEvento,
  solicitudId = randomUUID(),
}) {
  const inicio = Date.now();
  const metricas = { solicitud_id: solicitudId, llamadas_modelo: 0, reintentos: 0, modelo: null,
    proveedor: 'local', respaldo_local: false, categoria_error: null, cola_ms: 0,
    lecturas_completadas: 0, consulta_ms: 0, gemini_ms: 0, respuestas_modelo: 0,
    consultas_concurrentes: resiliencia.cola.estado().activas };
  let salida;
  try {
    if (typeof pregunta !== 'string' || !pregunta.trim()) return salida = respuesta(400, { error: 'Escribe una pregunta para el asistente.' });
    if (pregunta.trim().length > herramientas.MAX_PREGUNTA || pregunta.includes('\0')) {
      return salida = respuesta(400, { error: `La pregunta debe ser texto válido de hasta ${herramientas.MAX_PREGUNTA} caracteres.` });
    }
    let ubicacionValidada = null;
    if (ubicacion !== null) {
      if (!ubicacion || typeof ubicacion !== 'object' || Array.isArray(ubicacion)) {
        return salida = respuesta(400, { error: 'La ubicación proporcionada no es válida.' });
      }
      const validada = herramientas.validarParametrosCercania(ubicacion);
      if (validada.campos) return salida = respuesta(400, { error: 'La ubicación proporcionada no es válida.', campos: validada.campos });
      ubicacionValidada = validada.valores;
    }
    salida = await conPlazo(async totalSignal => {
      const vence = Date.now() + resiliencia.config.totalMs;
      const plan = interpretarConsulta(pregunta.trim());
      const mapaFuentes = new Map(), cache = new Map(), usadas = [];
      const { config } = resiliencia;
      const ejecutar = async (nombre, args = {}, senal = totalSignal) => {
        validarArgumentos(nombre, args);
        const clave = herramientas.claveCacheHerramienta(nombre, args);
        if (cache.has(clave)) return cache.get(clave);
        if (usadas.length >= 12) throw fallo('limite_herramientas');
        usadas.push(nombre);
        const inicioLectura = Date.now();
        let dato;
        try {
          dato = await ejecutarLectura(pool, db => {
            if (herramientas.HERRAMIENTAS_CITAS_PACIENTE.has(nombre)) {
              if (usuario?.rol !== 'usuario' || !UUID.test(usuario.id || '')) throw fallo('requiere_login', 401);
              return herramientas[nombre](db, usuario.id, args);
            }
            if (nombre === 'buscarCentrosCercanos') return herramientas.buscarCentrosCercanosAsistente(db, args, ubicacionValidada);
            return herramientas[nombre](db, args);
          }, { signal: senal, ms: config.herramientaMs, cola: resiliencia.colaLecturas });
          metricas.lecturas_completadas++;
        } finally {
          metricas.consulta_ms += Date.now() - inicioLectura;
        }
        cache.set(clave, dato);
        herramientas.registrarFuentesDesdeResultado(mapaFuentes, dato);
        return dato;
      };
      const completar = (texto, modo, limitada = false, extra = {}) => respuesta(200, {
        respuesta: herramientas.sanitizarEnlacesRespuesta(texto, new Set(mapaFuentes.keys())),
        fuentes: [...mapaFuentes.values()].slice(0, 5), citas: [], herramientas_usadas: usadas,
        modo, asistencia_limitada: limitada, modelo: modo === 'gemini' ? metricas.modelo : null, ...extra,
        origen_datos: metricas.lecturas_completadas ? 'postgresql' : 'orientacion_local',
      });
      if (plan.tipo === 'personal') {
        if (usuario?.rol !== 'usuario' || !UUID.test(usuario.id || '')) {
          return respuesta(401, { error: 'Inicia sesión como paciente para consultar tus citas.', codigo: 'SESION_REQUERIDA' });
        }
        const datos = await ejecutar(plan.herramienta, plan.args);
        if (datos.error) throw fallo('consulta_no_disponible');
        return completar(herramientas.construirRespuestaCitasDirecta(plan.herramienta, datos).respuesta,
          'local_privado', false, { citas: datos.citas.slice(0, 5) });
      }
      if (plan.tipo !== 'publica') {
        return completar(respuestaOrientacion(plan), plan.tipo === 'privada' ? 'local_privado' : 'local',
          plan.tipo === 'aclarar');
      }
      // Resolver nombres en BD antes de hablar con el proveedor. Nunca se envía
      // el texto original: únicamente intención, municipio oficial, servicio e ID público.
      if (plan.args.nombre || plan.args.id_clinica) {
        const ficha = await ejecutar('obtenerFichaCentro', {
          ...(plan.args.nombre ? { nombre: plan.args.nombre } : { id_clinica: plan.args.id_clinica }),
        });
        if (!ficha.encontrado) return completar(describirResultado('obtenerFichaCentro', ficha), 'local', true);
        delete plan.args.nombre;
        plan.args.id_clinica = ficha.centro.id_clinica;
        // La ficha completa recién leída también responde a su ID canónico.
        cache.set(herramientas.claveCacheHerramienta('obtenerFichaCentro',
          { id_clinica: ficha.centro.id_clinica }), ficha);
        if (plan.herramienta === 'buscarCentros') plan.herramienta = 'obtenerFichaCentro';
      }
      const local = async motivo => {
        const limitada = motivo !== 'consulta_geografica_local';
        metricas.respaldo_local = limitada;
        metricas.motivo_local = motivo;
        if (limitada) metricas.categoria_error ||= motivo;
        const nombre = plan.herramienta;
        if (['consultarHorarios', 'consultarDisponibilidad', 'obtenerFichaCentro'].includes(nombre) &&
            !plan.args.id_clinica) {
          if (!plan.args.municipio && !plan.args.servicio) return completar(respuestaOrientacion({ tipo: 'aclarar' }), 'local', true);
          const encontrados = await ejecutar('buscarCentros', {
            ...(plan.args.municipio ? { municipio: plan.args.municipio } : {}),
            ...(plan.args.servicio ? { servicio: plan.args.servicio } : {}), limite: 3,
          });
          if (!encontrados.total) return completar(describirResultado('buscarCentros', encontrados), 'local', true);
          if (encontrados.centros.length > 1) {
            return completar(`${describirResultado('buscarCentros', encontrados)}\n\nHay varios centros. Indica cuál deseas consultar escribiendo su nombre completo entre comillas.`, 'local', true);
          }
          const datos = await ejecutar(nombre, { id_clinica: encontrados.centros[0].id_clinica });
          return completar(describirResultado(nombre, datos), 'local', true);
        }
        const args = { ...plan.args };
        // Filtrar las claves del plan al contrato de la herramienta seleccionada.
        const propiedades = herramientas.DECLARACIONES_FUNCIONES.find(d => d.name === nombre).parameters.properties;
        for (const clave of Object.keys(args)) if (!Object.hasOwn(propiedades, clave)) delete args[clave];
        const datos = await ejecutar(nombre, args);
        return completar(describirResultado(nombre, datos), 'local', limitada);
      };
      if (plan.herramienta === 'buscarCentrosCercanos') return local('consulta_geografica_local');
      const env = obtenerEnv();
      if (!env.apiKey?.trim()) return local('proveedor_no_configurado');
      if (!modeloValido(env.modelo)) return local('modelo_no_valido');
      const secundario = modeloValido(env.secundario) && env.secundario !== env.modelo ? env.secundario : '';
      let liberar;
      try {
        const disponible = Math.min(config.proveedorMs, vence - Date.now() - config.reservaLocalMs);
        if (disponible <= 0) return await local('reserva_local');
        return await conPlazo(async proveedorSignal => {
          const espera = Date.now();
          try { liberar = await resiliencia.cola.adquirir(proveedorSignal); }
          finally { metricas.cola_ms = Date.now() - espera; }
          metricas.consultas_concurrentes = resiliencia.cola.estado().activas;
          const inicial = { role: 'user', parts: [{ text: `Consulta pública de PuntOax. Ejecuta la herramienta indicada y responde solo con información del catálogo: ${JSON.stringify(plan)}` }] };
          let contents = [inicial], modelo = env.modelo;
          for (let paso = 0; paso <= 4; paso++) {
            const datos = await resiliencia.llamar(llamarGeminiFn, {
              apiKey: env.apiKey.trim(), modelo, contents,
              systemInstruction: herramientas.INSTRUCCION_SISTEMA, tools: declaracionesPublicas,
            }, { signal: proveedorSignal, metricas, secundario });
            metricas.proveedor = 'gemini';
            if (modelo !== metricas.modelo) contents = [inicial];
            modelo = metricas.modelo;
            const partes = datos.candidates[0].content.parts;
            const llamadas = partes.filter(p => p.functionCall);
            if (!llamadas.length) {
              const texto = partes.filter(p => typeof p.text === 'string').map(p => p.text).join('\n').trim();
              if (!texto || texto.length > 12000) throw fallo('respuesta_invalida', 502);
              if (!mapaFuentes.size) throw fallo('respuesta_sin_fuentes', 502);
              return completar(texto, 'gemini');
            }
            if (paso === 4 || llamadas.length > 4) throw fallo('limite_herramientas');
            contents.push({ role: 'model', parts: partes }); // Conservar firmas de pensamiento del mismo modelo.
            const resultados = [];
            for (const llamada of llamadas) {
              const { name, args = {} } = llamada.functionCall;
              if (!declaracionesPublicas.some(d => d.name === name)) throw fallo('herramienta_no_autorizada');
              const resultado = await ejecutar(name, args, proveedorSignal);
              resultados.push({ functionResponse: { name, response: resultado } });
            }
            contents.push({ role: 'user', parts: resultados });
          }
          throw fallo('limite_herramientas');
        }, { signal: totalSignal, ms: disponible, categoria: 'presupuesto_proveedor' });
      } catch (error) {
        liberar?.();
        liberar = null;
        totalSignal.throwIfAborted();
        metricas.categoria_error = error.categoria || 'proveedor_no_disponible';
        return await local(metricas.categoria_error);
      } finally {
        liberar?.();
      }
    }, { signal, ms: resiliencia.config.totalMs, categoria: 'presupuesto_total' });
    return salida;
  } catch (error) {
    const cancelada = signal?.aborted;
    metricas.categoria_error = cancelada ? 'cancelada' : error.categoria || 'consulta_no_disponible';
    return salida = respuesta(cancelada ? 499 : 503, {
      error: 'No se pudo consultar la información en este momento. Puedes continuar desde el mapa o Mis citas.',
      codigo: cancelada ? 'CONSULTA_CANCELADA' : 'CONSULTA_NO_DISPONIBLE',
    });
  } finally {
    try {
      logger({ evento: 'asistente_consulta', fecha: new Date().toISOString(), ...metricas,
        modo_respuesta: salida?.body.modo || 'error',
        generada_por_gemini: salida?.body.modo === 'gemini',
        proveedor: salida?.body.modo === 'gemini' ? 'gemini' : 'local',
        proveedor_intentado: metricas.llamadas_modelo ? 'gemini' : null,
        http: salida?.status || 500, duracion_ms: Date.now() - inicio });
    } catch { /* La observabilidad no debe impedir responder. */ }
  }
}

function registrarRutasAsistente(app, {
  pool, autenticarToken, requerirRol, consultar = consultarAsistente, logger = registrarEvento,
}) {
  const porCuenta = crearLimitador();
  const porRed = crearLimitador({ max: 300 });
  const activas = new Set();
  app.post('/api/asistente/consultar', autenticarToken, requerirRol(['usuario']), async (req, res) => {
    const id = randomUUID(), cuenta = req.usuario.id;
    res.set({ 'Cache-Control': 'no-store', 'X-Request-ID': id });
    if (!porCuenta(cuenta) || !porRed(req.ip) || activas.has(cuenta)) {
      res.set('Retry-After', '60');
      logger({ evento: 'asistente_consulta', fecha: new Date().toISOString(), solicitud_id: id,
        http: 429, categoria_error: 'limite_abuso', proveedor: 'local', respaldo_local: false,
        modo_respuesta: 'error', generada_por_gemini: false, proveedor_intentado: null });
      return res.status(429).json({ error: 'Demasiadas consultas. Espera un momento antes de intentar de nuevo.', codigo: 'ASISTENTE_LIMITE' });
    }
    activas.add(cuenta);
    const controlador = new AbortController();
    const cancelar = () => { if (!res.writableEnded) controlador.abort(fallo('cancelada', 499)); };
    req.on('aborted', cancelar);
    res.on('close', cancelar);
    try {
      const resultado = await consultar({ pool, pregunta: req.body?.pregunta,
        ubicacion: req.body?.ubicacion ?? null, usuario: req.usuario, signal: controlador.signal,
        solicitudId: id, logger });
      if (!controlador.signal.aborted && !res.destroyed) res.status(resultado.status).json(resultado.body);
    } catch {
      if (!res.destroyed) res.status(503).json({ error: 'No se pudo consultar la información en este momento.' });
    } finally {
      activas.delete(cuenta);
      req.off('aborted', cancelar);
      res.off('close', cancelar);
    }
  });
}

module.exports = { consultarAsistente, registrarRutasAsistente, validarArgumentos };
