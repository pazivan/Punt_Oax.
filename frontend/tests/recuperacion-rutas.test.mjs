import test from 'node:test'
import assert from 'node:assert/strict'
import { esClinicaAprobada, obtenerDestinoPostLogin } from '../src/utils/permisos.js'

test('#151/#158: perfil verificado sin aprobación explícita no usa una aprobación almacenada en el navegador', () => {
  const sesion = { tipo: 'clinica', cuenta: { estado_publicacion: 'aprobada' } }
  assert.equal(esClinicaAprobada({ rol: 'clinica' }, sesion), false)
  for (const estado_publicacion of ['pendiente', 'borrador', 'rechazada', 'suspendida']) {
    const perfil = { rol: 'clinica', estado_publicacion }
    for (const ruta of ['/mapa', '/directorio', '/mi-perfil', '/mi-clinica/agenda']) {
      assert.equal(obtenerDestinoPostLogin(ruta, perfil, sesion), '/mi-clinica')
    }
  }
})

test('#151: una ficha directa se conserva después del login autorizado sin permitir redirecciones externas', () => {
  const perfil = { rol: 'usuario' }
  const ruta = '/centro/11111111-1111-4111-8111-111111111111'
  assert.equal(obtenerDestinoPostLogin(ruta, perfil), ruta)
  assert.equal(obtenerDestinoPostLogin('/directorio', perfil), '/directorio')
  assert.equal(obtenerDestinoPostLogin('//otro.example/centro', perfil), '/inicio')
})
