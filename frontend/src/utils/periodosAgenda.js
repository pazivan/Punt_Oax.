export function diasConAtencion(horarios = []) {
  const dias = new Set();
  for (const horario of horarios) {
    if (!horario.cruza_medianoche) dias.add(Number(horario.dia_semana));
  }
  return [...dias].sort((a, b) => a - b);
}

export function fechaAgendaValida(fecha) {
  if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha) || fecha < '0001-01-01') return false
  const valor = new Date(`${fecha}T12:00:00Z`)
  return Number.isFinite(valor.getTime()) && valor.toISOString().slice(0, 10) === fecha
}

export function intervaloDesde(desde, dias = 15) {
  if (!fechaAgendaValida(desde)) return null
  const restantes = (Date.parse('9999-12-31') - Date.parse(desde)) / 86400000
  return { desde, hasta: new Date(Date.parse(`${desde}T12:00:00Z`) +
    Math.min(dias - 1, restantes) * 86400000).toISOString().slice(0, 10) }
}

export function validarIntervalo(desde, hasta, hoy) {
  if (!fechaAgendaValida(desde) || !fechaAgendaValida(hasta)) return 'Selecciona fechas válidas de inicio y fin.'
  if (desde > hasta) return 'La fecha inicial no puede ser posterior a la fecha final.'
  if (desde < hoy) return 'La fecha inicial no puede ser anterior a hoy.'
  return null
}

export function validarTramosTemporales(tramos) {
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/
  if (!tramos.length || tramos.some(t => !hora.test(t.apertura) || !hora.test(t.cierre) || t.apertura >= t.cierre)) {
    return 'Cada tramo temporal debe tener horas válidas y terminar el mismo día después de la apertura.'
  }
  const ordenados = [...tramos].sort((a, b) => a.apertura.localeCompare(b.apertura))
  if (ordenados.some((t, i) => i > 0 && t.apertura < ordenados[i - 1].cierre)) {
    return 'Los tramos temporales no deben superponerse.'
  }
  return null
}
