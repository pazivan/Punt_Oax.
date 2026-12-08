import test from 'node:test'
import assert from 'node:assert/strict'
import { clasificarCuentaRestablecida, esClinicaAprobada, obtenerDestinoPorRol, obtenerDestinoPostLogin } from '../src/utils/permisos.js'


test('#151/#158: perfil verificado sin aprobación explícita no usa una aprobación almacenada en el navegador', () => {
  const sesion = { tipo: 'clinica', cuenta: { estado_publicacion: 'aprobada' } }
  assert.equal(esClinicaAprobada({ rol: 'clinica' }, sesion), false)
  for (const estado_publicacion of ['pendiente', 'borrador', 'rechazada', 'suspendida']) {
    const perfil = { rol: 'clinica', estado_publicacion }
    assert.equal(obtenerDestinoPorRol(perfil, sesion), '/mi-clinica')
    for (const ruta of ['/mapa', '/directorio', '/mi-perfil', '/panel-clinica', '/mi-clinica/citas', '/mi-clinica/agenda']) {
      assert.equal(obtenerDestinoPostLogin(ruta, perfil, sesion), '/mi-clinica')
    }
  }
})

test('#158: al aprobarse la clínica se habilitan su panel, agenda, citas, perfil y mapa', () => {
  const perfil = { rol: 'clinica', estado_publicacion: 'aprobada' }
  const sesion = { tipo: 'clinica', cuenta: { estado_publicacion: 'pendiente' } }
  assert.equal(esClinicaAprobada(perfil, sesion), true)
  assert.equal(obtenerDestinoPorRol(perfil, sesion), '/panel-clinica')
  for (const ruta of ['/panel-clinica', '/mi-clinica', '/mi-clinica/citas', '/mi-clinica/agenda', '/mi-perfil', '/mapa']) {
    assert.equal(obtenerDestinoPostLogin(ruta, perfil, sesion), ruta)
  }
})

test('#158: las vistas con parámetros siguen sujetas al estado vigente de la clínica', () => {
  const sesion = { tipo: 'clinica', cuenta: { estado_publicacion: 'aprobada' } }
  for (const estado_publicacion of ['borrador', 'pendiente', 'rechazada', 'suspendida']) {
    const perfil = { rol: 'clinica', estado_publicacion }
    for (const ruta of ['/panel-clinica?vista=editar', '/mi-clinica/agenda?fecha=2027-01-02', '/mi-clinica/citas?estado=confirmada', '/mi-perfil?seccion=cuenta']) {
      assert.equal(obtenerDestinoPostLogin(ruta, perfil, sesion), '/mi-clinica')
    }
  }
  const perfilAprobado = { rol: 'clinica', estado_publicacion: 'aprobada' }
  assert.equal(obtenerDestinoPostLogin('/panel-clinica?vista=solicitudes', perfilAprobado, sesion), '/panel-clinica?vista=solicitudes')
})

test('restablecer la propia cuenta abierta se distingue de restablecer otra cuenta o sin sesión', () => {
  const sesionUsuario = { tipo: 'usuario', cuenta: { correo: 'persona@correo.mx' } }
  // Misma cuenta: mismo rol y correo (sin importar mayúsculas ni espacios).
  assert.equal(clasificarCuentaRestablecida(sesionUsuario, 'usuario', ' Persona@Correo.mx '), 'misma_cuenta')
  // Otra cuenta: mismo rol pero correo distinto, o mismo correo con otro rol.
  assert.equal(clasificarCuentaRestablecida(sesionUsuario, 'usuario', 'otra@correo.mx'), 'otra_cuenta')
  assert.equal(clasificarCuentaRestablecida(sesionUsuario, 'clinica', 'persona@correo.mx'), 'otra_cuenta')
  // Clínica: el correo de acceso vive en correo_acceso.
  const sesionClinica = { tipo: 'clinica', cuenta: { correo_acceso: 'clinica@correo.mx' } }
  assert.equal(clasificarCuentaRestablecida(sesionClinica, 'clinica', 'clinica@correo.mx'), 'misma_cuenta')
  assert.equal(clasificarCuentaRestablecida(sesionClinica, 'clinica', 'otra@correo.mx'), 'otra_cuenta')
  // Sin sesión abierta.
  assert.equal(clasificarCuentaRestablecida(null, 'usuario', 'persona@correo.mx'), 'sin_sesion')
  assert.equal(clasificarCuentaRestablecida(undefined, 'usuario', 'persona@correo.mx'), 'sin_sesion')
})

test('#151: una ficha directa se conserva después del login autorizado sin permitir redirecciones externas', () => {
  const perfil = { rol: 'usuario' }
  const ruta = '/centro/11111111-1111-4111-8111-111111111111'
  assert.equal(obtenerDestinoPostLogin(ruta, perfil), ruta)
  assert.equal(obtenerDestinoPostLogin('/directorio', perfil), '/directorio')
  assert.equal(obtenerDestinoPostLogin('//otro.example/centro', perfil), '/inicio')
})
