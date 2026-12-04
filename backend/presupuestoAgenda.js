const { performance } = require('node:perf_hooks');

const MAX_DIAS_RESUMEN = 366;
function limite(valor, defecto, maximo) {
  const n = Number(valor);
  return Number.isInteger(n) && n >= 100 && n <= maximo ? n : defecto;
}

function crearPresupuestoAgenda(req, res) {
  // Límites de recursos, no de fechas. No permitir desactivar la protección
  // accidentalmente con 0, NaN o una configuración ilimitada.
  const duracion = limite(process.env.PUNTOAX_AGENDA_PRESUPUESTO_MS, 15000, 30000);
  const espera = limite(process.env.PUNTOAX_AGENDA_BLOQUEO_MS, 1000, 5000);
  const fin = performance.now() + duracion;
  let desconectado = false;
  const cerrar = () => { if (!res.writableFinished) desconectado = true; };
  const abortar = () => { desconectado = true; };
  res.on?.('close', cerrar);
  req.on?.('aborted', abortar);
  const comprobar = () => {
    if (desconectado || performance.now() >= fin) {
      const error = new Error(desconectado
        ? 'Se interrumpió la conexión; la generación no se publicará parcialmente.'
        : 'Se agotó el presupuesto de generación. No se publicó ningún cupo; divide el trabajo en intervalos menores.');
      error.codigo = 'PRESUPUESTO_AGENDA_AGOTADO';
      throw error;
    }
  };
  return {
    comprobar,
    async consultar(client, text, values) {
      comprobar();
      const restante = Math.max(1, Math.floor(fin - performance.now()));
      await client.query(`SELECT set_config('statement_timeout',$1,true), set_config('lock_timeout',$2,true)`,
        [`${restante}ms`, `${Math.min(espera, restante)}ms`]);
      const resultado = await client.query(text, values);
      comprobar();
      return resultado;
    },
    cerrar() {
      res.removeListener?.('close', cerrar);
      req.removeListener?.('aborted', abortar);
    },
  };
}

module.exports = { crearPresupuestoAgenda, MAX_DIAS_RESUMEN };
