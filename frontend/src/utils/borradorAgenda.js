import { destinoSalidaAgenda } from './salidaAgenda.js'

export const CLAVE_AGENDA = 'puntoax-agenda-temporal-v1'
export const DURACION_BORRADOR_MS = 30 * 60 * 1000
const uuid = valor => typeof valor === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(valor)
const fecha = valor => typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor) &&
  Number.isFinite(Date.parse(`${valor}T12:00:00Z`)) &&
  new Date(`${valor}T12:00:00Z`).toISOString().slice(0, 10) === valor

function identidad(sesion) {
  if (sesion?.tipo !== 'usuario' || !sesion?.cuenta?.id || !sesion?.token) return null
  let idSesion
  try { idSesion = JSON.parse(atob(sesion.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).jti } catch { /* tokens de clientes antiguos */ }
  idSesion ||= sesion.iniciada_en
  return idSesion ? `${sesion.cuenta.id}:${idSesion}` : null
}

export function datosBorrador(datos = {}) {
  const texto = (clave, max) => typeof datos[clave] === 'string' && datos[clave].length <= max ? datos[clave] : ''
  const id = clave => uuid(datos[clave]) ? datos[clave] : ''
  return {
    nombres: texto('nombres', 60), apellidos: texto('apellidos', 80), telefono: texto('telefono', 25),
    id_clinica: id('id_clinica'), id_servicio: id('id_servicio'), id_espacio: id('id_espacio'),
    fecha: fecha(datos.fecha) ? datos.fecha : '',
    desde: fecha(datos.desde) ? datos.desde : '',
    origen: destinoSalidaAgenda(datos.origen, datos.id_clinica),
    paso: [1, 2, 3].includes(datos.paso) ? datos.paso : 1,
  }
}

// Reutilizable para salida voluntaria (#153), cierre de sesión y nueva reserva.
export function borrarBorradorAgenda(almacenamiento, { conservarOperacion = false } = {}) {
  try {
    const storage = almacenamiento || globalThis.sessionStorage
    if (conservarOperacion) {
      const registro = JSON.parse(storage.getItem(CLAVE_AGENDA) || 'null')
      if (registro && ['pendiente', 'recuperacion'].includes(registro.tipo) && uuid(registro.operacion)) {
        // Sustitución atómica: si setItem falla, la referencia anterior no se pierde.
        const { identidad, creado, expira, operacion } = registro
        storage.setItem(CLAVE_AGENDA, JSON.stringify({ identidad, creado, expira, operacion, tipo: 'recuperacion' }))
        return true
      }
    }
    storage.removeItem(CLAVE_AGENDA)
    return true
  } catch { return false }
}

export function leerBorradorAgenda(sesion, almacenamiento, ahora = Date.now()) {
  try {
    const valor = (almacenamiento || globalThis.sessionStorage).getItem(CLAVE_AGENDA)
    if (!valor) return null
    if (valor.length > 4096) throw new Error('Formato inválido')
    const registro = JSON.parse(valor)
    if (!identidad(sesion) || registro.identidad !== identidad(sesion) ||
        !Number.isFinite(registro.creado) || !Number.isFinite(registro.expira) ||
        registro.creado > ahora || registro.expira <= ahora ||
        registro.expira - registro.creado > DURACION_BORRADOR_MS ||
        !['borrador', 'pendiente', 'confirmada', 'recuperacion'].includes(registro.tipo) ||
        (registro.tipo !== 'borrador' && !uuid(registro.operacion))) throw new Error('Borrador no vigente')
    return { ...registro, datos: ['confirmada', 'recuperacion'].includes(registro.tipo) ? null : datosBorrador(registro.datos) }
  } catch {
    borrarBorradorAgenda(almacenamiento)
    return null
  }
}

export function guardarBorradorAgenda(sesion, datos, {
  tipo = 'borrador', operacion, almacenamiento, ahora = Date.now(),
} = {}) {
  const cuenta = identidad(sesion)
  if (!cuenta) throw new Error('No se pudo identificar la sesión del borrador.')
  const anterior = leerBorradorAgenda(sesion, almacenamiento, ahora)
  const creado = tipo === 'borrador' && anterior?.tipo === 'borrador' ? anterior.creado : ahora
  const registro = { identidad: cuenta, tipo, creado, expira: creado + DURACION_BORRADOR_MS,
    ...(tipo === 'borrador' ? {} : { operacion }),
    ...(tipo === 'confirmada' ? {} : { datos: datosBorrador(datos) }) }
  if (tipo !== 'borrador' && !uuid(operacion)) throw new Error('Operación no válida.')
  ;(almacenamiento || globalThis.sessionStorage).setItem(CLAVE_AGENDA, JSON.stringify(registro))
  return registro
}
