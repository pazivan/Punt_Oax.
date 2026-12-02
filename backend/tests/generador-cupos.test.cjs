const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validarGeneracion, planificarCupos, sumarDias, estadoQuincenal } = require('../generadorCupos');

const parametros = {
  id_clinica_servicio: '11111111-1111-4111-8111-111111111111',
  desde: '2026-12-01', hasta: '2026-12-15', dias_semana: [1, 2, 3, 4, 5],
};
const slot = (hora, fecha = '2026-12-02') => ({
  inicio: `${fecha}T${hora}:00-06:00`, fecha, hora, fecha_fin: fecha, bloqueado: false,
});
const plan = (candidatos, existentes = [], extras = {}) => planificarCupos({
  candidatos, existentes, ahora: '2026-12-01T12:00:00-06:00',
  festivo: () => false, parametros, ...extras,
});

test('valida fechas reales, quincenas exactas de 15 días y selección de días', () => {
  assert.equal(validarGeneracion(parametros, '2026-12-01'), null);
  for (const cambio of [
    { desde: '2026-11-30' }, { hasta: '2027-02-01' }, { hasta: '2027-01-02' },
    { desde: '2026-02-30' }, { hasta: '2026-12-01' }, { hasta: '2026-12-14' },
    { hasta: '2026-12-16' }, { dias_semana: [] },
    { dias_semana: [1, 1] }, { dias_semana: [7] }, { dias_semana: ['1'] },
    { id_clinica_servicio: 'invalido' },
  ]) assert.ok(validarGeneracion({ ...parametros, ...cambio }, '2026-12-01'), JSON.stringify(cambio));
  assert.equal(sumarDias('2026-12-31', 1), '2027-01-01');
});

test('primera quincena desde hoy, bloqueo hasta la víspera y sin encadenar bloques', () => {
  assert.deepEqual(estadoQuincenal('2026-12-01'), {
    desde: '2026-12-01', hasta: '2026-12-15', ultima_hasta: null,
    disponible_desde: '2026-12-01', puede_generar: true,
  });
  assert.equal(estadoQuincenal('2026-12-14', '2026-12-15').puede_generar, false);
  assert.deepEqual(estadoQuincenal('2026-12-15', '2026-12-15'), {
    desde: '2026-12-16', hasta: '2026-12-30', ultima_hasta: '2026-12-15',
    disponible_desde: '2026-12-15', puede_generar: true,
  });
  assert.equal(estadoQuincenal('2026-12-15', '2026-12-30').puede_generar, false);
  assert.equal(estadoQuincenal('2026-12-16', '2026-12-15').desde, '2026-12-16');
  assert.equal(estadoQuincenal('2027-01-04', '2026-12-15').desde, '2027-01-04');
});

test('las quincenas cruzan meses, años y febrero bisiesto con 15 días reales', () => {
  assert.equal(estadoQuincenal('2026-12-29').hasta, '2027-01-12');
  assert.equal(estadoQuincenal('2027-02-20').hasta, '2027-03-06');
  assert.equal(estadoQuincenal('2028-02-20').hasta, '2028-03-05');
});

test('la vista previa cuenta cupos y nunca altera los registros recibidos', () => {
  const candidatos = [slot('08:00'), slot('09:00'), slot('10:00')];
  const original = structuredClone(candidatos);
  const p = plan(candidatos);
  assert.equal(p.crear.length, 3);
  assert.equal(p.resumen.dias[0].primera_hora, '08:00');
  assert.equal(p.resumen.dias[0].ultima_hora, '10:00');
  assert.equal(p.resumen.dias[0].cupos, 3);
  assert.deepEqual(candidatos, original);
  assert.equal(p.huella, plan(candidatos).huella);
  assert.notEqual(p.huella, plan(candidatos, [{ fecha_hora_inicio: candidatos[0].inicio, habilitado: true }]).huella);
});

test('no duplica ni reactiva deshabilitados; respeta reservas y solapamientos', () => {
  const candidatos = ['08:00', '09:00', '10:00', '11:00', '12:00'].map(h => slot(h));
  const existentes = [
    { fecha_hora_inicio: slot('08:00').inicio, habilitado: false, ocupado: false },
    { fecha_hora_inicio: slot('09:00').inicio, habilitado: false, ocupado: true },
    { fecha_hora_inicio: slot('10:30').inicio, habilitado: true, ocupado: false },
  ];
  const p = plan(candidatos, existentes);
  assert.deepEqual(p.crear, ['2026-12-02T18:00:00.000Z']);
  assert.equal(p.resumen.omitidos.existentes, 2);
  assert.equal(p.resumen.omitidos.solapados, 2);
});

test('omite pasado, festivo y bloqueo, también si la hora cruza al siguiente día', () => {
  const candidatos = [
    slot('08:00', '2026-11-30'),
    { ...slot('10:00'), bloqueado: true },
    { ...slot('23:30'), fecha_fin: '2026-12-03' },
    slot('12:00'),
  ];
  const p = plan(candidatos, [], { festivo: fecha => fecha === '2026-12-03' });
  assert.equal(p.crear.length, 1);
  assert.equal(p.resumen.omitidos.transcurridos, 1);
  assert.equal(p.resumen.omitidos.bloqueados, 1);
  assert.equal(p.resumen.omitidos.festivos, 1);
});

test('no crea dos candidatos solapados aunque los horarios heredados se superpongan', () => {
  const p = plan([slot('08:00'), slot('08:00'), slot('08:30'), slot('09:00')]);
  assert.equal(p.crear.length, 2);
  assert.equal(p.resumen.total_candidatos, 3);
  assert.equal(p.resumen.omitidos.solapados, 1);
});
