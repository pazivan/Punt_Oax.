const { test } = require('node:test');
const assert = require('node:assert/strict');
const { plantillaVerificacionAdministrador } = require('../correo');

test('el correo de administrador incluye código y enlace seguro para verificar', () => {
  const mensaje = plantillaVerificacionAdministrador('admin+prueba@correo.mx', '123456');
  assert.match(mensaje.subject, /administración/i);
  assert.match(mensaje.textContent, /Código: 123456/);
  const enlace = mensaje.textContent.match(/Verificar mi correo: (\S+)/)[1];
  const url = new URL(enlace);
  assert.equal(url.pathname, '/verificar-correo');
  assert.equal(url.searchParams.get('rol'), 'administrador');
  assert.equal(url.searchParams.get('correo'), 'admin+prueba@correo.mx');
  assert.equal(url.searchParams.has('codigo'), false);
  assert.match(mensaje.htmlContent, /Verificar mi correo<\/a>/);
  assert.match(mensaje.htmlContent, /Código: 123456/);
});
