export function requisitosServicio(servicio) {
  if (!servicio) return 'Selecciona un servicio para consultar sus requisitos.'
  return typeof servicio.requisitos === 'string' && servicio.requisitos.trim()
    ? servicio.requisitos.trim()
    : 'Requisitos no registrados para este servicio; confirma con el centro.'
}

// En éxito y Mis citas se consume exclusivamente la cita devuelta por el servidor.
export function resumenCita(cita) {
  return {
    nombre: [cita?.paciente_nombre, cita?.paciente_apellidos].filter(Boolean).join(' ').trim() || 'Nombre no registrado',
    correo: cita?.paciente_correo || 'No registrado',
    telefono: cita?.paciente_telefono || 'No registrado',
    clinica: cita?.nombre_clinica || 'Clínica no registrada',
    municipio: cita?.municipio_clinica || 'Municipio no registrado',
    direccion: cita?.direccion_clinica || 'Dirección no registrada; confirma con el centro.',
    servicio: cita?.nombre_servicio || 'Servicio no registrado',
    requisitos: requisitosServicio(cita),
    inicio: cita?.fecha_hora_inicio || null,
  }
}
