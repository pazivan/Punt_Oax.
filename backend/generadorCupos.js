const { createHash } = require('node:crypto');
const { esUuid } = require('./validacionesCitas');
const { fechaValida, validarHorarios } = require('./horarios');

const VENTANA_AGENDA_DIAS = 60;
const DIAS_PREDETERMINADOS = 15;
const DIAS_POR_LOTE = 31;
const HORA_MS = 60 * 60 * 1000;

function sumarDias(fecha, dias) {
  return new Date(Date.parse(`${fecha}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
}

function periodoPredeterminado(hoy) {
  const restante = (Date.parse('9999-12-31') - Date.parse(hoy)) / 86400000;
  return { desde: hoy, hasta: sumarDias(hoy, Math.min(DIAS_PREDETERMINADOS - 1, restante)) };
}

function* lotesDeFechas(desde, hasta) {
  let inicio = desde;
  while (inicio <= hasta) {
    const restantes = (Date.parse(hasta) - Date.parse(inicio)) / 86400000;
    const fin = sumarDias(inicio, Math.min(DIAS_POR_LOTE - 1, restantes));
    yield { desde: inicio, hasta: fin };
    if (fin === hasta) break;
    inicio = sumarDias(fin, 1);
  }
}

function validarGeneracion(datos, hoy) {
  const { id_clinica_servicio, desde, hasta, dias_semana } = datos || {};
  if (!esUuid(id_clinica_servicio) || !fechaValida(desde) || !fechaValida(hasta) ||
      desde < '0001-01-01' || hasta < '0001-01-01') {
    return 'Selecciona un servicio y un periodo con fechas válidas.';
  }
  if (desde > hasta) return 'La fecha inicial no puede ser posterior a la fecha final.';
  if (desde < hoy) return 'La fecha inicial no puede ser anterior a hoy.';
  if (datos.tipo !== undefined && !['habitual', 'complementario'].includes(datos.tipo)) return 'Tipo de generación no válido.';
  if (datos.tipo === 'complementario') {
    const { error } = validarTramosComplementarios(datos.tramos);
    if (error) return error;
  } else if (datos.tramos !== undefined) return 'Los tramos temporales requieren generación complementaria.';
  if (!Array.isArray(dias_semana) || !dias_semana.length || dias_semana.length > 7 ||
      dias_semana.some(d => !Number.isInteger(d) || d < 0 || d > 6) ||
      new Set(dias_semana).size !== dias_semana.length) {
    return 'Selecciona al menos un día de la semana, sin repetir días.';
  }
  return null;
}

function validarTramosComplementarios(tramos) {
  if (!Array.isArray(tramos) || !tramos.length || tramos.some(t => !t || t.cruza_medianoche)) {
    return { error: 'Indica al menos un tramo temporal que no cruce la medianoche.' };
  }
  const resultado = validarHorarios(tramos.map(t => ({ ...t, dia_semana: 0 })));
  if (resultado.error) return resultado;
  return { tramos: resultado.horarios.map(({ apertura, cierre, es_24_horas }) =>
    ({ apertura, cierre, es_24_horas })).sort((a, b) => a.apertura.localeCompare(b.apertura)) };
}

function planificarCupos({ candidatos, existentes, ahora, festivo, parametros }) {
  const omitidos = { transcurridos: 0, festivos: 0, bloqueados: 0, existentes: 0, solapados: 0 };
  const crear = [];
  const porFecha = new Map();
  const slots = [...candidatos].sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
  const mismos = new Set(existentes.map(e => new Date(e.fecha_hora_inicio).getTime()));
  const ocupados = existentes.filter(e => e.habilitado || e.ocupado || e.bloqueado_individual)
    .map(e => new Date(e.fecha_hora_inicio).getTime()).sort((a, b) => a - b);
  let indiceOcupado = 0;
  let ultimoCreado = -Infinity;
  const vistos = new Set();
  for (const slot of slots) {
    const inicio = new Date(slot.inicio).getTime();
    if (vistos.has(inicio)) continue;
    vistos.add(inicio);
    while (indiceOcupado < ocupados.length && ocupados[indiceOcupado] + HORA_MS <= inicio) indiceOcupado++;
    let motivo = null;
    if (inicio <= new Date(ahora).getTime()) motivo = 'transcurridos';
    else if (slot.bloqueado) motivo = 'bloqueados';
    else if (festivo(slot.fecha) || festivo(slot.fecha_fin)) motivo = 'festivos';
    else if (mismos.has(inicio)) motivo = 'existentes';
    else if (ultimoCreado + HORA_MS > inicio || ocupados[indiceOcupado] < inicio + HORA_MS) motivo = 'solapados';
    if (motivo) {
      omitidos[motivo]++;
      continue;
    }
    crear.push(new Date(inicio).toISOString());
    ultimoCreado = inicio;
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

module.exports = {
  VENTANA_AGENDA_DIAS, DIAS_PREDETERMINADOS, sumarDias, periodoPredeterminado,
  lotesDeFechas, validarGeneracion, validarTramosComplementarios, planificarCupos,
};
