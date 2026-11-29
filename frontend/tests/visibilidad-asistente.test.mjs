import test from 'node:test'
import assert from 'node:assert/strict'
import { debeMostrarAsistente } from '../src/utils/visibilidadAsistente.mjs'

const sesion = { token: 'token-de-prueba', tipo: 'usuario' }
const perfil = { rol: 'usuario' }
const contexto = { pathname: '/inicio', sesion, perfil, verificandoPerfil: false, errorPerfil: '' }

test('el asistente solo se muestra en rutas de paciente con sesión verificada', () => {
  for (const pathname of ['/inicio', '/mapa', '/informacion-util', '/agendar-cita', '/mis-citas', '/mi-perfil']) {
    assert.equal(debeMostrarAsistente({ ...contexto, pathname }), true, pathname)
  }
  for (const pathname of ['/', '/conocenos', '/login', '/registro', '/recuperar', '/restablecer', '/verificar-correo']) {
    assert.equal(debeMostrarAsistente({ ...contexto, pathname }), false, pathname)
  }
})

test('el asistente no parpadea durante recarga, login tradicional o Google antes de verificar el perfil', () => {
  assert.equal(debeMostrarAsistente({ ...contexto, perfil: null, verificandoPerfil: true }), false)
  assert.equal(debeMostrarAsistente({ ...contexto, perfil: null, verificandoPerfil: false }), false)
  assert.equal(debeMostrarAsistente({ ...contexto, errorPerfil: 'Sin conexión' }), false)
  assert.equal(debeMostrarAsistente(contexto), true)
})

test('al cerrar o expirar la sesión desaparece; tampoco se muestra a clínica o administración', () => {
  assert.equal(debeMostrarAsistente({ ...contexto, sesion: null, perfil: null }), false)
  assert.equal(debeMostrarAsistente({ ...contexto, sesion: { tipo: 'usuario' } }), false)
  assert.equal(debeMostrarAsistente({ ...contexto, perfil: { rol: 'clinica' } }), false)
  assert.equal(debeMostrarAsistente({ ...contexto, sesion: { ...sesion, tipo: 'administrador' } }), false)
})
