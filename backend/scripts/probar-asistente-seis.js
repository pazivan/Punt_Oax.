const fs = require('node:fs/promises');

// Sin --ejecutar no hay peticiones. El archivo de tokens nunca se imprime.
async function probarSeis({
  base = 'http://127.0.0.1:3109', ejecutar = false, produccionAutorizada = false,
  gratisConfirmado = false, tokens = [], fetchImpl = fetch,
}) {
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || url.pathname !== '/') throw new Error('BASE_INVALIDA');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const produccion = url.origin === 'https://puntoax.online';
  if (!local && !produccion) throw new Error('DESTINO_NO_PERMITIDO');
  if (!ejecutar) return { modo: 'plan_sin_trafico', destino: url.origin, solicitudes_maximas: 6,
    pregunta: 'Centros en Oaxaca de Juárez', requiere_seis_sesiones_distintas: true,
    advertencia: 'Para producir tráfico se requiere --ejecutar, confirmación gratuita y autorización explícita para producción.' };
  if (!gratisConfirmado || produccion && !produccionAutorizada) throw new Error('FALTA_AUTORIZACION');
  if (!Array.isArray(tokens) || tokens.length !== 6 || new Set(tokens).size !== 6 ||
      tokens.some(t => typeof t !== 'string' || t.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(t))) {
    throw new Error('SE_REQUIEREN_SEIS_TOKENS_DISTINTOS');
  }
  // Solo evita medir seis tokens rotados de una misma cuenta. La firma y la
  // sesión siguen verificándose en el servidor; decodificar no autentica.
  const cuentas = tokens.map(t => {
    try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).id; }
    catch { return null; }
  });
  if (cuentas.some(id => typeof id !== 'string' || !id) || new Set(cuentas).size !== 6) {
    throw new Error('SE_REQUIEREN_SEIS_CUENTAS_DISTINTAS');
  }
  const resultados = await Promise.all(tokens.map(async token => {
    const inicio = performance.now();
    try {
      const r = await fetchImpl(url.origin + '/api/asistente/consultar', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pregunta: 'Centros en Oaxaca de Juárez' }), signal: AbortSignal.timeout(35000),
      });
      const d = await r.json().catch(() => null) || {};
      const modo = ['gemini', 'local', 'local_privado'].includes(d.modo) ? d.modo : null;
      return { http: r.status, modo,
        modelo: modo === 'gemini' && typeof d.modelo === 'string' && /^gemini-[a-z0-9.-]{1,80}$/.test(d.modelo)
          ? d.modelo : null,
        respuesta_valida: r.status === 200 && !!modo && typeof d.respuesta === 'string' && !!d.respuesta.trim(),
        fuentes: Array.isArray(d.fuentes) ? d.fuentes.length : 0, duracion_ms: Math.round(performance.now() - inicio) };
    } catch (e) {
      return { http: null, error: e.name === 'TimeoutError' ? 'timeout_cliente' : 'conexion',
        duracion_ms: Math.round(performance.now() - inicio) };
    }
  }));
  const tiempos = resultados.map(r => r.duracion_ms).sort((a, b) => a - b);
  const porModelo = {};
  for (const r of resultados) if (r.respuesta_valida && r.modelo) porModelo[r.modelo] = (porModelo[r.modelo] || 0) + 1;
  return { modo: 'seis_solicitudes_sin_reintentos', muestras: 6,
    exitosas: resultados.filter(r => r.respuesta_valida).length, respuestas_por_modelo: porModelo,
    errores: resultados.filter(r => !r.respuesta_valida).length,
    generadas_por_gemini: resultados.filter(r => r.respuesta_valida && r.modo === 'gemini').length,
    respuestas_locales: resultados.filter(r => r.respuesta_valida && r.modo === 'local').length,
    p50_ms: tiempos[2], p95_ms: null, p99_ms: null,
    nota: 'Seis muestras no permiten estimar p95/p99. Medir recursos del servidor por separado.',
    resultados };
}

async function main() {
  const args = process.argv.slice(2);
  const valor = nombre => args.find(a => a.startsWith(`--${nombre}=`))?.slice(nombre.length + 3);
  const ejecutar = args.includes('--ejecutar');
  let tokens = [];
  if (ejecutar) {
    const archivo = valor('tokens');
    if (!archivo) throw new Error('FALTA_ARCHIVO_PRIVADO_DE_TOKENS');
    const stat = await fs.stat(archivo);
    if (!stat.isFile() || stat.mode & 0o077 || stat.size > 65536) throw new Error('ARCHIVO_DEBE_SER_PRIVADO_600');
    tokens = JSON.parse(await fs.readFile(archivo, 'utf8'));
  }
  const r = await probarSeis({ base: valor('base'), ejecutar,
    produccionAutorizada: args.includes('--produccion-autorizada'),
    gratisConfirmado: args.includes('--gratis-confirmado'), tokens });
  console.log(JSON.stringify(r));
  if (r.errores) process.exitCode = 1;
}

if (require.main === module) main().catch(() => {
  console.error('Prueba no ejecutada o incompleta. Comprueba autorización, destino y archivo privado con seis tokens distintos. No compartas tokens ni claves.');
  process.exitCode = 1;
});
module.exports = { probarSeis };
