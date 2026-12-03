const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  validarGeneracion, validarTramosComplementarios, planificarCupos, sumarDias, periodoPredeterminado, lotesDeFechas,
} = require('../generadorCupos');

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

test('valida fechas reales, orden, pasado y selección de días sin limitar la duración', () => {
  assert.equal(validarGeneracion(parametros, '2026-12-01'), null);
  for (const cambio of [
    { desde: '2026-11-30' }, { hasta: '2026-11-30' }, { hasta: '2027-02-29' },
    { desde: '2026-02-30' }, { desde: null }, { hasta: '0000-01-01' },
    { hasta: '10000-01-01' }, { dias_semana: [] },
    { dias_semana: [1, 1] }, { dias_semana: [7] }, { dias_semana: ['1'] },
    { id_clinica_servicio: 'invalido' },
  ]) assert.ok(validarGeneracion({ ...parametros, ...cambio }, '2026-12-01'), JSON.stringify(cambio));
  for (const hasta of ['2026-12-01', '2026-12-14', '2027-03-01', '2027-12-01', '2028-02-29', '9999-12-31']) {
    assert.equal(validarGeneracion({ ...parametros, hasta }, '2026-12-01'), null);
  }
  assert.equal(sumarDias('2026-12-31', 1), '2027-01-01');
});

test('propone los próximos 15 días desde hoy', () => {
  assert.deepEqual(periodoPredeterminado('2026-12-01'), { desde: '2026-12-01', hasta: '2026-12-15' });
  assert.deepEqual(periodoPredeterminado('9999-12-30'), { desde: '9999-12-30', hasta: '9999-12-31' });
});

test('el intervalo predeterminado cruza meses, años y febrero bisiesto', () => {
  assert.equal(periodoPredeterminado('2026-12-29').hasta, '2027-01-12');
  assert.equal(periodoPredeterminado('2027-02-20').hasta, '2027-03-06');
  assert.equal(periodoPredeterminado('2028-02-20').hasta, '2028-03-05');
});

test('divide un año y un día en lotes acotados, sin huecos ni repeticiones', () => {
  for (const hasta of ['2026-12-01', '2027-03-01', '2027-12-01']) {
    const lotes = [...lotesDeFechas('2026-12-01', hasta)];
    assert.equal(lotes[0].desde, '2026-12-01');
    assert.equal(lotes.at(-1).hasta, hasta);
    for (let i = 0; i < lotes.length; i++) {
      assert.ok((Date.parse(lotes[i].hasta) - Date.parse(lotes[i].desde)) / 86400000 < 31);
      if (i) assert.equal(lotes[i].desde, sumarDias(lotes[i - 1].hasta, 1));
    }
  }
  assert.deepEqual([...lotesDeFechas('9999-12-31', '9999-12-31')], [{ desde: '9999-12-31', hasta: '9999-12-31' }]);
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

test('#147: valida y normaliza tramos temporales sin admitir noches ni superposiciones', () => {
  const datos = { ...parametros, tipo: 'complementario', tramos: [
    { apertura: '18:00', cierre: '20:00' }, { apertura: '09:30', cierre: '12:30' },
  ] };
  assert.equal(validarGeneracion(datos, '2026-12-01'), null);
  assert.deepEqual(validarTramosComplementarios(datos.tramos).tramos, [
    { apertura: '09:30', cierre: '12:30', es_24_horas: false },
    { apertura: '18:00', cierre: '20:00', es_24_horas: false },
  ]);
  for (const tramos of [
    [], null, [{ apertura: '22:00', cierre: '06:00', cruza_medianoche: true }],
    [{ apertura: '22:00', cierre: '06:00' }], [{ apertura: '24:00', cierre: '25:00' }],
    [{ apertura: '09:00', cierre: '12:00' }, { apertura: '11:00', cierre: '14:00' }],
  ]) assert.ok(validarGeneracion({ ...datos, tramos }, '2026-12-01'));
  assert.ok(validarGeneracion({ ...datos, tipo: 'otro' }, '2026-12-01'));
  assert.ok(validarGeneracion({ ...datos, tipo: 'habitual' }, '2026-12-01'));
});

test('#147/#148: mover media hora un tramo no elude un bloqueo individual existente', () => {
  const resultado = plan([slot('08:30'), slot('09:30')], [
    { fecha_hora_inicio: slot('08:00').inicio, habilitado: false, ocupado: false, bloqueado_individual: true },
  ]);
  assert.deepEqual(resultado.crear, [new Date(slot('09:30').inicio).toISOString()]);
  assert.equal(resultado.resumen.omitidos.solapados, 1);
});
