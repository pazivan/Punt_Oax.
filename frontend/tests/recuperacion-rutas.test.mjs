import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { esClinicaAprobada, obtenerDestinoPorRol, obtenerDestinoPostLogin } from '../src/utils/permisos.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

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

test('#158: encabezado y ficha en postulación no enlazan Mi perfil y App protege rutas operativas con RutaClinicaAprobada', () => {
  const encabezado = fs.readFileSync(path.resolve(__dirname, '../src/components/Clinica/EncabezadoClinica.jsx'), 'utf8')
  const bloquePostulacion = encabezado.slice(encabezado.indexOf('if (enPostulacion)'), encabezado.indexOf('// Encabezado unificado'))
  assert.equal(bloquePostulacion.includes('/mi-perfil'), false)
  assert.equal(bloquePostulacion.includes('/panel-clinica'), false)
  assert.equal(bloquePostulacion.includes('/mi-clinica/citas'), false)
  assert.equal(bloquePostulacion.includes('Mi postulación'), true)
  assert.equal(bloquePostulacion.includes('Salir'), true)

  const ficha = fs.readFileSync(path.resolve(__dirname, '../src/components/Clinica/FichaClinica.jsx'), 'utf8')
  assert.equal(ficha.includes('/mi-perfil'), false)

  const app = fs.readFileSync(path.resolve(__dirname, '../src/App.jsx'), 'utf8')
  for (const ruta of ['/panel-clinica', '/mi-clinica/citas', '/mi-clinica/agenda', '/mi-perfil']) {
    const idx = app.indexOf(`if (pathname === '${ruta}')`)
    assert.notEqual(idx, -1, ruta)
    const snippet = app.slice(idx, idx + 700)
    assert.match(snippet, /<RutaClinicaAprobada>/)
  }
})

test('#151: una ficha directa se conserva después del login autorizado sin permitir redirecciones externas', () => {
  const perfil = { rol: 'usuario' }
  const ruta = '/centro/11111111-1111-4111-8111-111111111111'
  assert.equal(obtenerDestinoPostLogin(ruta, perfil), ruta)
  assert.equal(obtenerDestinoPostLogin('/directorio', perfil), '/directorio')
  assert.equal(obtenerDestinoPostLogin('//otro.example/centro', perfil), '/inicio')
})
