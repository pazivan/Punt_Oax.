const { fallo } = require('./asistenteResiliencia');

async function llamarGeminiREST({ apiKey, modelo, contents, systemInstruction, tools, signal, fetchImpl = fetch }) {
  let respuesta;
  try {
    respuesta = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] }, contents,
        tools: [{ functionDeclarations: tools }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 750 },
      }),
      signal,
    });
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw fallo('conexion', 502);
  }
  if (!respuesta.ok) {
    // No conservar el cuerpo de errores del proveedor (puede contener datos).
    await respuesta.body?.cancel().catch(() => {});
    const categoria = respuesta.status === 429 ? 'cuota' : respuesta.status === 503 ? 'gemini_503'
      : respuesta.status === 504 ? 'gemini_timeout' : respuesta.status >= 500 ? 'conexion' : 'configuracion_proveedor';
    const error = fallo(categoria, respuesta.status);
    const retry = respuesta.headers.get('retry-after');
    error.retryAfterMs = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || 0;
    throw error;
  }
  try { return await respuesta.json(); }
  catch {
    if (signal?.aborted) throw signal.reason;
    throw fallo('respuesta_invalida', 502);
  }
}

module.exports = { llamarGeminiREST };
