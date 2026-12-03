const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validarAvisos, reconocerAvisos } = require('../notificaciones');
const id = '11111111-1111-4111-8111-111111111111';
const aviso = { id, tipo: 'recordatorio', version: '2026-12-10T15:00:00.123456Z' };

test('#152: valida límites, referencias y versiones sin aceptar órdenes globales', () => {
  for (const lista of [undefined, null, {}, [null], [{ ...aviso, id: 'ajeno' }],
    [{ ...aviso, version: 'ayer' }], [{ ...aviso, version: null }], Array(101).fill(aviso)]) {
    assert.equal(validarAvisos(lista, 'usuario'), 400);
  }
  assert.equal(validarAvisos([], 'usuario'), null);
  assert.equal(validarAvisos(Array(100).fill(aviso), 'usuario'), null);
});
test('#152: cada rol solo reconoce los tipos que puede consultar', async () => {
  const pool = { connect: () => { throw new Error('No debe acceder a la BD'); } };
  assert.equal(validarAvisos([{ ...aviso, tipo: 'resolucion' }], 'usuario'), 403);
  assert.equal(validarAvisos([aviso], 'clinica'), 403);
  assert.equal((await reconocerAvisos(pool, id, 'clinica', [aviso])).status, 403);
});
