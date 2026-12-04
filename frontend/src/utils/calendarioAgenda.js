import { fechaAgendaValida } from './periodosAgenda.js'

export function fechaMexico(valor = new Date()) {
  return new Date(valor).toLocaleDateString('sv-SE', { timeZone: 'America/Mexico_City' })
}

export function rangoMes(mes) {
  const desde = `${mes}-01`
  if (!fechaAgendaValida(desde)) return null
  const fin = new Date(`${desde}T12:00:00Z`)
  fin.setUTCMonth(fin.getUTCMonth() + 1)
  fin.setUTCDate(0)
  return { desde, hasta: fin.toISOString().slice(0, 10) }
}

export function moverMes(mes, paso) {
  const rango = rangoMes(mes)
  if (!rango) return null
  const fecha = new Date(`${rango.desde}T12:00:00Z`)
  fecha.setUTCMonth(fecha.getUTCMonth() + paso)
  const iso = fecha.toISOString().slice(0, 10)
  return fechaAgendaValida(iso) ? iso.slice(0, 7) : null
}

export function celdasMes(mes) {
  const rango = rangoMes(mes)
  if (!rango) return []
  const inicio = new Date(`${rango.desde}T12:00:00Z`)
  const huecos = (inicio.getUTCDay() + 6) % 7
  const cantidad = Number(rango.hasta.slice(-2))
  const celdas = Array.from({ length: huecos }, () => null)
  for (let i = 1; i <= cantidad; i++) celdas.push(`${mes}-${String(i).padStart(2, '0')}`)
  while (celdas.length % 7) celdas.push(null)
  return celdas
}

// El origen temporal se persiste; una franja adicional semanal sigue siendo habitual.
export function tipoFranja(cupo, horarios) {
  if (cupo.es_complementario) return 'Complementario'
  // Solo se administra disponibilidad YA existente; esto no inventa un horario
  // habitual ni autoriza generar horas nuevas sin franjas explícitas.
  if (!horarios.length) return 'Cupo legado'
  const fecha = cupo.fecha_local || fechaMexico(cupo.fecha_hora_inicio)
  const hora = cupo.hora_local || new Date(cupo.fecha_hora_inicio).toLocaleTimeString('es-MX', {
    timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', hour12: false,
  })
  const dia = new Date(`${fecha}T12:00:00Z`).getUTCDay()
  const franjas = horarios.filter(h => !h.cruza_medianoche && Number(h.dia_semana) === dia)
    .sort((a, b) => a.apertura.localeCompare(b.apertura))
  const minutos = valor => Number(valor.slice(0, 2)) * 60 + Number(valor.slice(3, 5))
  const indice = franjas.findIndex(h => h.es_24_horas ||
    (hora >= h.apertura && minutos(hora) + 60 <= minutos(h.cierre)))
  return indice < 0 ? 'Fuera de horario' : 'Habitual'
}

export function resumenDia(fecha, agenda) {
  const cupos = agenda.espacios.filter(cupo => (cupo.fecha_local || fechaMexico(cupo.fecha_hora_inicio)) === fecha)
  const festivo = agenda.festivos.find(dia => dia.fecha === fecha)?.nombre
  const bloqueado = agenda.bloqueados.some(dia => dia.fecha === fecha)
  return {
    cupos, festivo, bloqueado,
    disponibles: cupos.filter(c => c.habilitado && !c.ocupado && !festivo && !bloqueado &&
      !c.solo_nocturno && c.es_futuro !== false && tipoFranja(c, agenda.horarios) !== 'Fuera de horario').length,
    reservados: cupos.filter(c => c.ocupado && (!c.estado_cita || c.estado_cita === 'confirmada')).length,
    finalizados: cupos.filter(c => ['completada', 'no_asistio'].includes(c.estado_cita)).length,
    individuales: cupos.filter(c => c.habilitado_individual === false).length,
  }
}
