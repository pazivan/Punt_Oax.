// Comprobación manual, fuera de las suites. Nunca muestra la clave ni preguntas.
const path = require('node:path');
const dotenv = require('dotenv');
dotenv.config({ quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

const documentadosGratuitos = new Set([
  'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash',
]);

async function main() {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    console.log(JSON.stringify({ operacion: 'verificacion_modelos', estado: 'bloqueada', motivo: 'clave_local_no_configurada' }));
    process.exitCode = 1;
    return;
  }
  const solicitada = process.argv.find(a => a.startsWith('--probar='))?.slice('--probar='.length);
  if (solicitada && (!documentadosGratuitos.has(solicitada) || !process.argv.includes('--gratis-confirmado'))) {
    throw new Error('Antes de generar, confirma en AI Studio que el proyecto sigue en Free Tier y usa --gratis-confirmado con un modelo gratuito documentado.');
  }
  const modelos = [];
  let token = '';
  do {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
    url.searchParams.set('pageSize', '1000');
    if (token) url.searchParams.set('pageToken', token);
    const r = await fetch(url, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) {
      console.log(JSON.stringify({ operacion: 'models.list', http: r.status }));
      process.exitCode = 1; return;
    }
    const datos = await r.json();
    modelos.push(...(datos.models || []));
    token = datos.nextPageToken || '';
  } while (token && modelos.length < 3000);
  const disponibles = modelos.filter(m => m.supportedGenerationMethods?.includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
  console.log(JSON.stringify({ operacion: 'models.list', fecha: new Date().toISOString(), modelos_generateContent: disponibles,
    advertencia: 'Listar no prueba cuota gratuita, Function Calling ni disponibilidad de generación.' }));
  if (!solicitada) return;
  if (!disponibles.includes(solicitada)) throw new Error('El modelo solicitado no figura para esta clave; no se ejecutó generación.');
  const inicio = Date.now();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${solicitada}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'Prueba sintética de disponibilidad. Llama comprobar con valor 1.' }] }],
      tools: [{ functionDeclarations: [{ name: 'comprobar', description: 'Prueba sintética sin datos de personas.',
        parameters: { type: 'OBJECT', properties: { valor: { type: 'INTEGER' } }, required: ['valor'] } }] }],
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['comprobar'] } },
      generationConfig: { maxOutputTokens: 128 },
    }),
    signal: AbortSignal.timeout(12000),
  });
  const datos = r.ok ? await r.json() : null;
  const llamada = datos?.candidates?.[0]?.content?.parts?.find(p => p.functionCall)?.functionCall;
  const funcionVerificada = llamada?.name === 'comprobar' && llamada.args?.valor === 1;
  console.log(JSON.stringify({ operacion: 'prueba_function_calling', fecha: new Date().toISOString(),
    modelo: solicitada, http: r.status, duracion_ms: Date.now() - inicio,
    function_calling_verificado: funcionVerificada, datos: 'sinteticos', reintentos: 0 }));
  if (!funcionVerificada) process.exitCode = 1;
}

main().catch(error => {
  // No imprimir errores de fetch: algunas implementaciones adjuntan cabeceras.
  console.log(JSON.stringify({ operacion: 'verificacion_modelos', estado: 'no_completada',
    motivo: error.name === 'TimeoutError' ? 'timeout' : 'verificar_configuracion_y_acceso' }));
  process.exitCode = 1;
});
