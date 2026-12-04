import test from 'node:test'
import assert from 'node:assert/strict'
import { CLAVE_AGENDA, DURACION_BORRADOR_MS, datosBorrador, leerBorradorAgenda,
  guardarBorradorAgenda, borrarBorradorAgenda } from '../src/utils/borradorAgenda.js'

const id = '11111111-1111-4111-8111-111111111111'
const sesion = { tipo: 'usuario', cuenta: { id }, token: `e30.${btoa(JSON.stringify({ jti: id }))}.firma` }
const datos = { nombres: 'Mariana', apellidos: 'López Ruiz', telefono: '+529511234567',
  id_clinica: id, id_servicio: id, id_espacio: id, paso: 3, fecha: '2027-01-02', desde: '2027-01-01',
  correo: 'no-se-almacena@example.invalid', requisitos: 'No almacenar textos médicos' }
const almacenamiento = () => {
  const mapa = new Map()
  return { getItem: k => mapa.get(k) ?? null, setItem: (k, v) => mapa.set(k, v), removeItem: k => mapa.delete(k) }
}

test('#151: recupera los datos mínimos y caduca exactamente a los 30 minutos, sin renovación implícita', () => {
  const storage = almacenamiento()
  guardarBorradorAgenda(sesion, datos, { almacenamiento: storage, ahora: 1000 })
  assert.deepEqual(leerBorradorAgenda(sesion, storage, 1001).datos, datosBorrador(datos))
  assert.equal(Object.hasOwn(leerBorradorAgenda(sesion, storage, 1001).datos, 'correo'), false)
  guardarBorradorAgenda(sesion, { ...datos, nombres: 'Lucía' }, { almacenamiento: storage, ahora: 2000 })
  assert.equal(leerBorradorAgenda(sesion, storage, 2001).creado, 1000)
  assert.ok(leerBorradorAgenda(sesion, storage, 1000 + DURACION_BORRADOR_MS - 1))
  assert.equal(leerBorradorAgenda(sesion, storage, 1000 + DURACION_BORRADOR_MS), null)
  assert.equal(storage.getItem(CLAVE_AGENDA), null)
})

test('#151: otra cuenta, sesión, rol o ausencia de sesión elimina el borrador anterior', () => {
  const storage = almacenamiento()
  for (const otra of [null, { ...sesion, tipo: 'clinica' },
    { ...sesion, cuenta: { id: 'otra' } }, { ...sesion, token: `e30.${btoa('{"jti":"otro"}')}.firma` }]) {
    guardarBorradorAgenda(sesion, datos, { almacenamiento: storage, ahora: 1000 })
    assert.equal(leerBorradorAgenda(otra, storage, 1001), null)
    assert.equal(storage.getItem(CLAVE_AGENDA), null)
  }
})

test('#151: el recibo confirmado conserva solo la operación y elimina el borrador personal', () => {
  const storage = almacenamiento()
  guardarBorradorAgenda(sesion, datos, { tipo: 'pendiente', operacion: id, almacenamiento: storage, ahora: 1000 })
  assert.equal(leerBorradorAgenda(sesion, storage, 1001).operacion, id)
  guardarBorradorAgenda(sesion, null, { tipo: 'confirmada', operacion: id, almacenamiento: storage, ahora: 1002 })
  const registro = JSON.parse(storage.getItem(CLAVE_AGENDA))
  assert.equal(Object.hasOwn(registro, 'datos'), false)
  assert.equal(registro.operacion, id)
  assert.equal(leerBorradorAgenda(sesion, storage, 1003).datos, null)
  borrarBorradorAgenda(storage)
  assert.equal(storage.getItem(CLAVE_AGENDA), null)
})

test('#151: estado manipulado, fechas inválidas y almacenamiento denegado fallan de forma segura', () => {
  const storage = almacenamiento()
  for (const valor of ['{', 'null', JSON.stringify({ expira: 9999999999 }), 'x'.repeat(5000)]) {
    storage.setItem(CLAVE_AGENDA, valor)
    assert.equal(leerBorradorAgenda(sesion, storage, 1), null)
  }
  assert.equal(datosBorrador({ fecha: '2027-99-99' }).fecha, '')
  assert.equal(datosBorrador({ nombres: 'x'.repeat(100), id_clinica: 'ajena', paso: 99 }).paso, 1)
  const denegado = { getItem() { throw new Error('Denegado') }, setItem() { throw new Error('Denegado') }, removeItem() {} }
  assert.equal(leerBorradorAgenda(sesion, denegado), null)
  assert.throws(() => guardarBorradorAgenda(sesion, datos, { almacenamiento: denegado }), /Denegado/)
})
