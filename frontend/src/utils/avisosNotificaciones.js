import { filtrarCitas } from './citasClinica.js'

// Solo referencias de los registros realmente cargados y renderizados en el panel.
export function avisosMostrados({ citas = [], solicitudes = [], solicitudesAdministracion = [], reservas = [] }, ahora = Date.now()) {
  return [
    ...reservas.map(c => ({ tipo: 'reserva', id: c.id_cita, version: c.reserva_version })),
    ...citas.filter(c => c.estado === 'cancelada' && c.aviso_cancelacion_en)
      .map(c => ({ tipo: 'cancelacion', id: c.id_cita, version: c.aviso_cancelacion_version })),
    ...filtrarCitas(citas, 'proximas', ahora)
      .map(c => ({ tipo: 'recordatorio', id: c.id_cita, version: c.recordatorio_version })),
    ...solicitudesAdministracion.filter(s => s.estado === 'pendiente')
      .map(s => ({ tipo: 'solicitud', id: s.id_solicitud, version: s.aviso_version })),
    ...solicitudes.filter(s => ['aprobada', 'rechazada'].includes(s.estado))
      .map(s => ({ tipo: 'resolucion', id: s.id_solicitud, version: s.resolucion_version })),
  ].filter(a => a.id && a.version)
}

export function lotesAvisos(avisos) {
  const lotes = []
  for (let i = 0; i < avisos.length; i += 100) lotes.push(avisos.slice(i, i + 100))
  return lotes
}
