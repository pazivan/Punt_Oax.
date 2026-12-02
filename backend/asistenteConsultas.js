const { conPlazo, fallo } = require('./asistenteResiliencia');

// Cada herramienta usa una transacción corta de solo lectura. La cola interna
// también serializa Promise.all heredados sobre el mismo cliente de PostgreSQL.
async function ejecutarLectura(pool, trabajo, { signal, ms = 3500, cola } = {}) {
  return conPlazo(async senal => {
    const liberarTurno = cola ? await cola.adquirir(senal) : () => {};
    let client, liberado = false;
    const liberar = destruir => {
      if (client && !liberado) { liberado = true; client.release(destruir); }
    };
    // Una adquisición del pool ya iniciada no es abortable por pg. Conservar
    // el turno hasta que termine (connectionTimeoutMillis en db.js) evita
    // acumular adquisiciones ocultas tras cancelaciones rápidas del navegador.
    const cancelar = () => liberar(true);
    senal.addEventListener('abort', cancelar, { once: true });
    try {
      senal.throwIfAborted();
      client = await pool.connect();
      if (senal.aborted) { liberar(true); throw senal.reason; }
      await client.query('BEGIN READ ONLY');
      await client.query("SELECT set_config('statement_timeout',$1,true), set_config('lock_timeout',$2,true)",
        [String(Math.min(ms, 1200)), String(Math.min(ms, 500))]);
      let cola = Promise.resolve();
      const db = {
        query(sql, valores) {
          const resultado = cola.then(() => {
            senal.throwIfAborted();
            if (liberado) throw fallo('consulta_cerrada');
            return client.query(sql, valores);
          });
          cola = resultado.catch(() => {});
          return resultado;
        },
      };
      const resultado = await trabajo(db);
      await cola;
      senal.throwIfAborted();
      await client.query('COMMIT');
      return resultado;
    } catch (error) {
      liberar(true);
      throw error;
    } finally {
      senal.removeEventListener('abort', cancelar);
      liberar(false);
      liberarTurno();
    }
  }, { signal, ms, categoria: 'consulta_timeout' });
}

module.exports = { ejecutarLectura };
