const { createHash } = require('node:crypto');
const { esUuid } = require('./validacionesCitas');
const { fechaValida } = require('./horarios');

const VENTANA_AGENDA_DIAS = 60;
const MAX_DIAS_GENERACION = 15;
const HORA_MS = 60 * 60 * 1000;

function sumarDias(fecha, dias) {
  return new Date(Date.parse(`${fecha}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
}

function estadoQuincenal(hoy, ultimaHasta = null) {
  const siguiente = ultimaHasta ? sumarDias(ultimaHasta, 1) : hoy;
  const desde = siguiente > hoy ? siguiente : hoy;
  return {
    desde, hasta: sumarDias(desde, MAX_DIAS_GENERACION - 1),
    ultima_hasta: ultimaHasta,
    disponible_desde: ultimaHasta || hoy,
    puede_generar: !ultimaHasta || hoy >= ultimaHasta,
  };
}

function validarGeneracion(datos, hoy) {
  const { id_clinica_servicio, desde, hasta, dias_semana } = datos || {};
  if (!esUuid(id_clinica_servicio) || !fechaValida(desde) || !fechaValida(hasta)) {
    return 'Selecciona un servicio y un periodo con fechas válidas.';
  }
  if (desde > hasta || desde < hoy || hasta > sumarDias(hoy, VENTANA_AGENDA_DIAS - 1)) {
    return `El periodo debe estar dentro de los próximos ${VENTANA_AGENDA_DIAS} días.`;
  }
  if (hasta !== sumarDias(desde, MAX_DIAS_GENERACION - 1)) {
    return `Solo se pueden generar quincenas de ${MAX_DIAS_GENERACION} días consecutivos.`;
  }
  if (!Array.isArray(dias_semana) || !dias_semana.length || dias_semana.length > 7 ||
      dias_semana.some(d => !Number.isInteger(d) || d < 0 || d > 6) ||
      new Set(dias_semana).size !== dias_semana.length) {
    return 'Selecciona al menos un día de la semana, sin repetir días.';
  }
  return null;
}

function planificarCupos({ candidatos, existentes, ahora, festivo, parametros }) {
  const omitidos = { transcurridos: 0, festivos: 0, bloqueados: 0, existentes: 0, solapados: 0 };
  const crear = [];
  const porFecha = new Map();
  const slots = [...candidatos].sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
  const mismos = new Set(existentes.map(e => new Date(e.fecha_hora_inicio).getTime()));
  const ocupados = existentes.filter(e => e.habilitado || e.ocupado)
    .map(e => new Date(e.fecha_hora_inicio).getTime());
  const vistos = new Set();
  for (const slot of slots) {
    const inicio = new Date(slot.inicio).getTime();
    if (vistos.has(inicio)) continue;
    vistos.add(inicio);
    let motivo = null;
    if (inicio <= new Date(ahora).getTime()) motivo = 'transcurridos';
    else if (slot.bloqueado) motivo = 'bloqueados';
    else if (festivo(slot.fecha) || festivo(slot.fecha_fin)) motivo = 'festivos';
    else if (mismos.has(inicio)) motivo = 'existentes';
    else if (ocupados.some(otro => otro < inicio + HORA_MS && otro + HORA_MS > inicio)) motivo = 'solapados';
    if (motivo) {
      omitidos[motivo]++;
      continue;
    }
    crear.push(new Date(inicio).toISOString());
    ocupados.push(inicio);
    const dia = porFecha.get(slot.fecha) || { fecha: slot.fecha, cupos: 0, primera_hora: slot.hora, ultima_hora: slot.hora };
    dia.cupos++;
    dia.ultima_hora = slot.hora;
    porFecha.set(slot.fecha, dia);
  }
  const resumen = {
    desde: parametros.desde, hasta: parametros.hasta,
    duracion_minutos: 60, total_candidatos: vistos.size,
    cupos_a_crear: crear.length, omitidos, dias: [...porFecha.values()],
  };
  const huella = createHash('sha256')
    .update(JSON.stringify({ parametros, crear, resumen }))
    .digest('hex');
  return { resumen, huella, crear };
}

module.exports = { VENTANA_AGENDA_DIAS, MAX_DIAS_GENERACION, sumarDias, estadoQuincenal, validarGeneracion, planificarCupos };
