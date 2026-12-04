const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const rutaCentro = new RegExp(`^/centro/${uuid}$`, 'i')

export function destinoSalidaAgenda(origen, idClinica = '') {
  if (typeof origen === 'string' &&
      (['/inicio', '/mapa', '/directorio', '/mis-citas'].includes(origen) || rutaCentro.test(origen))) return origen
  if (new RegExp(`^${uuid}$`, 'i').test(idClinica)) return `/centro/${idClinica}`
  return '/inicio'
}

export function tieneDatosAgenda(datos = {}) {
  return ['nombres', 'apellidos', 'telefono', 'id_clinica', 'id_servicio', 'id_espacio', 'fecha']
    .some(clave => typeof datos[clave] === 'string' && Boolean(datos[clave].trim()))
}
