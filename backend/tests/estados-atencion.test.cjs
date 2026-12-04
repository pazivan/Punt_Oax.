const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validarTransicionEstadoCita } = require('../validacionesCitas');
const { revisionValida } = require('../estadosAtencion');

const cambiar = extras => validarTransicionEstadoCita({
  rol: 'clinica', estadoActual: 'confirmada', nuevoEstado: 'completada', esFutura: false, ...extras,
});

test('#149: haber comenzado no equivale a haber concluido la hora completa', () => {
  assert.equal(cambiar({ esConcluida: false }).valida, false);
  assert.equal(cambiar({}).valida, false, 'no inferir la finalización de esFutura=false');
  assert.equal(cambiar({ esConcluida: true }).valida, true);
  assert.equal(cambiar({ nuevoEstado: 'no_asistio', esConcluida: true }).valida, true);
});

test('#149: ambas correcciones exigen confirmación y horario concluido', () => {
  for (const [estadoActual, nuevoEstado] of [['completada', 'no_asistio'], ['no_asistio', 'completada']]) {
    assert.equal(cambiar({ estadoActual, nuevoEstado, esConcluida: true }).valida, false);
    assert.equal(cambiar({ estadoActual, nuevoEstado, esConcluida: true, confirmarCorreccion: true }).valida, true);
    assert.equal(cambiar({ estadoActual, nuevoEstado, esConcluida: false, confirmarCorreccion: true }).valida, false);
  }
});

test('#149: nunca restaurar canceladas, reservas o permisos de un paciente', () => {
  for (const estadoActual of ['cancelada', 'completada', 'no_asistio']) {
    assert.equal(cambiar({ estadoActual, nuevoEstado: 'confirmada', esConcluida: true, confirmarCorreccion: true }).valida, false);
    assert.equal(cambiar({ rol: 'usuario', estadoActual, nuevoEstado: 'cancelada', esFutura: true }).valida, false);
  }
  assert.equal(cambiar({ estadoActual: 'cancelada', esConcluida: true, confirmarCorreccion: true }).valida, false);
  assert.equal(cambiar({ rol: 'usuario', esConcluida: true }).valida, false);
});

test('#149: versiones canónicas sin pérdida de precisión ni desbordamientos', () => {
  for (const valor of [0, '0', '1', '9223372036854775807']) assert.equal(revisionValida(valor), true);
  for (const valor of [null, undefined, -1, '01', '1.1', '1e3', '9223372036854775808',
    Number.MAX_SAFE_INTEGER + 1, [], ['0'], {}, true]) assert.equal(revisionValida(valor), false, String(valor));
});
