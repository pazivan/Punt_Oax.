import test from 'node:test'
import assert from 'node:assert/strict'
import { guardarSesion, leerSesion, cerrarSesion, solicitarCita, consultarPerfil } from '../src/api/auth.js'
import { guardarBorradorAgenda, CLAVE_AGENDA } from '../src/utils/borradorAgenda.js'

const almacenamiento = () => {
  const mapa = new Map()
  return { getItem: k => mapa.get(k) ?? null, setItem: (k, v) => mapa.set(k, v), removeItem: k => mapa.delete(k) }
}
const iniciar = () => {
  globalThis.localStorage = almacenamiento()
  globalThis.sessionStorage = almacenamiento()
  return guardarSesion({ token: 'token-sintetico', usuario: { id: 'cuenta-sintetica' } }, 'usuario')
}
const json = datos => new Response(JSON.stringify(datos), { status: 200, headers: { 'Content-Type': 'application/json' } })

test('#151: el transporte envía la clave persistida junto con la solicitud de reserva', async t => {
  iniciar()
  const anterior = globalThis.fetch
  t.after(() => { globalThis.fetch = anterior })
  const id = '11111111-1111-4111-8111-111111111111'
  let enviado
  globalThis.fetch = async (ruta, opciones) => {
    assert.equal(ruta, '/api/citas')
    enviado = JSON.parse(opciones.body)
    return json({ cita: { id_cita: id } })
  }
  const respuesta = await solicitarCita(id, { id_operacion: id, nombre: 'Mariana', apellidos: 'López Ruiz', telefono: '+529511234567' })
  assert.equal(enviado.id_operacion, id)
  assert.equal(enviado.id_espacio, id)
  assert.equal(respuesta.cita.id_cita, id)
})

test('#151: una respuesta tardía de otra sesión no actualiza la política ni expone sus datos a la cuenta nueva', async t => {
  iniciar()
  const anterior = globalThis.fetch
  t.after(() => { globalThis.fetch = anterior })
  let resolver
  globalThis.fetch = () => new Promise(resolve => { resolver = resolve })
  const pendiente = consultarPerfil()
  guardarSesion({ token: 'token-nuevo', usuario: { id: 'otra-cuenta' }, sesion_politica: { marca: 'nueva' } }, 'usuario')
  resolver(json({ usuarioAutenticado: { id: 'cuenta-anterior' }, sesion_politica: { marca: 'anterior' } }))
  await assert.rejects(pendiente, error => error.codigo === 'SESION_CAMBIADA')
  assert.equal(leerSesion().token, 'token-nuevo')
  assert.equal(leerSesion().politica.marca, 'nueva')
})

test('#151: cerrar sesión elimina el almacenamiento temporal, no las reservas del servidor', () => {
  const sesion = iniciar()
  guardarBorradorAgenda(sesion, { nombres: 'Mariana', paso: 1 })
  assert.ok(sessionStorage.getItem(CLAVE_AGENDA))
  cerrarSesion()
  assert.equal(sessionStorage.getItem(CLAVE_AGENDA), null)
})
