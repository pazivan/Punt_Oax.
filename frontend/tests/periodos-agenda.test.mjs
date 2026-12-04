import test from 'node:test'
import assert from 'node:assert/strict'
import { diasConAtencion, intervaloDesde, validarIntervalo, validarTramosTemporales } from '../src/utils/periodosAgenda.js'

test('preselecciona días regulares y de 24 horas sin agregar noches heredadas', () => {
  assert.deepEqual(diasConAtencion([
    { dia_semana: 1 }, { dia_semana: 1 },
    { dia_semana: 6, apertura: '22:00', cierre: '06:00', cruza_medianoche: true },
  ]), [1])
  assert.deepEqual(diasConAtencion([{ dia_semana: 2, es_24_horas: true }]), [2])
  assert.deepEqual(diasConAtencion([]), [])
})

test('propone 15 días y permite intervalos de un día, tres meses, un año y más', () => {
  assert.deepEqual(intervaloDesde('2026-12-20'), { desde: '2026-12-20', hasta: '2027-01-03' })
  assert.deepEqual(intervaloDesde('2028-02-20'), { desde: '2028-02-20', hasta: '2028-03-05' })
  assert.equal(intervaloDesde('9999-12-31').hasta, '9999-12-31')
  assert.equal(intervaloDesde('invalida'), null)
  for (const hasta of ['2026-12-01', '2027-03-01', '2027-12-01', '2028-12-01']) {
    assert.equal(validarIntervalo('2026-12-01', hasta, '2026-12-01'), null)
  }
  assert.equal(intervaloDesde('2026-12-01', 60).hasta, '2027-01-29')
})

test('rechaza fechas inexistentes, vacías, pasado y orden invertido', () => {
  for (const [desde, hasta] of [
    ['', '2026-12-01'], ['2026-02-30', '2026-12-01'], ['2026-12-01', '2027-02-29'],
    ['2026-12-01', ''], ['2026-12-02', '2026-12-01'], ['2026-11-30', '2026-12-15'],
    ['0000-01-01', '2026-12-01'], ['2026-12-01', '10000-01-01'],
  ]) assert.ok(validarIntervalo(desde, hasta, '2026-12-01'))
})

test('#147: los tramos temporales requieren horas reales, mismo día y sin solapamientos', () => {
  assert.equal(validarTramosTemporales([
    { apertura: '08:00', cierre: '10:00' }, { apertura: '18:00', cierre: '20:00' },
  ]), null)
  for (const tramos of [
    [], [{ apertura: '', cierre: '10:00' }], [{ apertura: '25:00', cierre: '26:00' }],
    [{ apertura: '22:00', cierre: '06:00' }],
    [{ apertura: '08:00', cierre: '11:00' }, { apertura: '10:00', cierre: '12:00' }],
  ]) assert.ok(validarTramosTemporales(tramos))
})
