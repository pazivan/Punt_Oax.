import test from 'node:test'
import assert from 'node:assert/strict'
import { destinoSalidaAgenda, tieneDatosAgenda } from '../src/utils/salidaAgenda.js'
import { CLAVE_AGENDA, DURACION_BORRADOR_MS, guardarBorradorAgenda, leerBorradorAgenda, borrarBorradorAgenda } from '../src/utils/borradorAgenda.js'

const id = '11111111-1111-4111-8111-111111111111'
const sesion = { tipo: 'usuario', cuenta: { id }, token: `e30.${btoa(JSON.stringify({ jti: id }))}.firma` }
const storage = () => {
  const mapa = new Map()
  return { getItem: k => mapa.get(k) ?? null, setItem: (k, v) => mapa.set(k, v), removeItem: k => mapa.delete(k) }
}
test('#153: identifica datos relevantes sin contar valores técnicos ni espacios vacíos', () => {
  assert.equal(tieneDatosAgenda(), false)
  assert.equal(tieneDatosAgenda({ nombres: ' ', paso: 1, desde: '2027-01-01', origen: '/mapa' }), false)
  for (const campo of ['nombres', 'apellidos', 'telefono', 'id_clinica', 'id_servicio', 'id_espacio', 'fecha']) {
    assert.equal(tieneDatosAgenda({ [campo]: 'dato' }), true)
  }
})
test('#153: el destino solo acepta pantallas pertinentes sin parámetros personales o enlaces externos', () => {
  for (const ruta of ['/inicio', '/mapa', '/directorio', '/mis-citas', `/centro/${id}`]) {
    assert.equal(destinoSalidaAgenda(ruta), ruta)
  }
  for (const ruta of ['https://example.invalid', '//example.invalid', '/admin', '/agendar-cita', '/mapa?nombre=Persona', null]) {
    assert.equal(destinoSalidaAgenda(ruta), '/inicio')
    assert.equal(destinoSalidaAgenda(ruta, id), `/centro/${id}`)
  }
})
test('#153: descartar un borrador elimina los datos y no reaparece en lecturas posteriores', () => {
  const s = storage()
  guardarBorradorAgenda(sesion, { nombres: 'Mariana', paso: 3, origen: '/mis-citas' }, { almacenamiento: s })
  assert.equal(leerBorradorAgenda(sesion, s).datos.origen, '/mis-citas')
  assert.equal(borrarBorradorAgenda(s), true)
  assert.equal(leerBorradorAgenda(sesion, s), null)
  assert.equal(s.getItem(CLAVE_AGENDA), null)
})
test('#153: salir de una operación desconocida elimina datos personales, no su referencia ni su vencimiento', () => {
  const s = storage()
  const previo = guardarBorradorAgenda(sesion, { nombres: 'Mariana', telefono: '9511234567' },
    { tipo: 'pendiente', operacion: id, almacenamiento: s, ahora: 1000 })
  assert.equal(borrarBorradorAgenda(s, { conservarOperacion: true }), true)
  const raw = JSON.parse(s.getItem(CLAVE_AGENDA))
  assert.deepEqual(raw, { identidad: previo.identidad, creado: 1000, expira: 1000 + DURACION_BORRADOR_MS,
    operacion: id, tipo: 'recuperacion' })
  assert.equal(leerBorradorAgenda(sesion, s, 1001).datos, null)
  assert.equal(leerBorradorAgenda(sesion, s, raw.expira), null)
})
test('#153: las referencias sin datos mantienen el aislamiento por cuenta y sesión', () => {
  for (const otra of [{ ...sesion, cuenta: { id: 'otra' } }, { ...sesion, token: `e30.${btoa('{"jti":"otro"}')}.firma` }]) {
    const s = storage()
    guardarBorradorAgenda(sesion, {}, { tipo: 'pendiente', operacion: id, almacenamiento: s })
    borrarBorradorAgenda(s, { conservarOperacion: true })
    assert.equal(leerBorradorAgenda(otra, s), null)
    assert.equal(s.getItem(CLAVE_AGENDA), null)
  }
})
test('#153: si falla el descarte o la sustitución atómica, informa el fallo y no destruye la referencia anterior', () => {
  const s = storage()
  guardarBorradorAgenda(sesion, { nombres: 'Mariana' }, { tipo: 'pendiente', operacion: id, almacenamiento: s })
  const antes = s.getItem(CLAVE_AGENDA)
  s.setItem = () => { throw new Error('Denegado') }
  s.removeItem = () => { throw new Error('Denegado') }
  assert.equal(borrarBorradorAgenda(s, { conservarOperacion: true }), false)
  assert.equal(s.getItem(CLAVE_AGENDA), antes)
  assert.equal(borrarBorradorAgenda(s), false)
})
