import { test } from 'node:test'
import assert from 'node:assert/strict'
import { obtenerDestinoPorRol, obtenerDestinoPostLogin } from '../src/utils/permisos.js'

test('el administrador inicia en su perfil y conserva acceso al panel', () => {
  const sesion = { tipo: 'administrador', cuenta: { id: 'admin-1' } }
  assert.equal(obtenerDestinoPorRol({ rol: 'administrador', id: 'admin-1' }, sesion), '/admin/perfil')
  assert.equal(obtenerDestinoPostLogin('/admin/clinicas', { rol: 'administrador' }, sesion), '/admin/clinicas')
  assert.equal(obtenerDestinoPorRol({ rol: 'administrador', id: 'admin-2' }, { tipo: 'administrador', cuenta: { id: 'admin-2' } }), '/admin/perfil')
})
