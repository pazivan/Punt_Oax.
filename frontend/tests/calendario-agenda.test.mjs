import test from 'node:test'
import assert from 'node:assert/strict'
import { celdasMes, fechaMexico, moverMes, rangoMes, resumenDia, tipoFranja } from '../src/utils/calendarioAgenda.js'

test('meses y años, bisiesto, límites del calendario y distribución semanal', () => {
  assert.equal(moverMes('2026-12', 1), '2027-01')
  assert.equal(moverMes('2027-01', -1), '2026-12')
  assert.equal(moverMes('0001-01', -1), null)
  assert.equal(moverMes('9999-12', 1), null)
  assert.deepEqual(rangoMes('2028-02'), { desde: '2028-02-01', hasta: '2028-02-29' })
  assert.equal(rangoMes('2027-02').hasta, '2027-02-28')
  assert.equal(rangoMes('2026-13'), null)
  assert.equal(rangoMes(''), null)
  assert.equal(celdasMes('2026-12').filter(Boolean).length, 31)
  assert.equal(celdasMes('2026-12')[1], '2026-12-01')
  assert.equal(celdasMes('2028-02').length % 7, 0)
  assert.equal(fechaMexico('2027-01-01T02:00:00Z'), '2026-12-31')
})

const horarios = [
  { dia_semana: 1, apertura: '08:00', cierre: '13:00' },
  { dia_semana: 1, apertura: '18:00', cierre: '20:00' },
  { dia_semana: 2, apertura: '00:00', cierre: '00:00', es_24_horas: true },
  { dia_semana: 1, apertura: '22:00', cierre: '06:00', cruza_medianoche: true },
]
const cupo = (hora, extras = {}) => ({
  fecha_local: '2026-12-07', hora_local: hora, es_futuro: true, habilitado: true,
  habilitado_individual: true, ocupado: false, ...extras,
})

test('distingue habitual, complementario, 24 horas y nocturnos no reservables', () => {
  assert.equal(tipoFranja(cupo('09:00'), horarios), 'Habitual')
  assert.equal(tipoFranja(cupo('18:00'), horarios), 'Habitual', 'las franjas semanales adicionales no son temporales')
  assert.equal(tipoFranja(cupo('15:00', { es_complementario: true }), horarios), 'Complementario')
  assert.equal(tipoFranja(cupo('12:30'), horarios), 'Fuera de horario', 'el cupo completo debe caber en la franja')
  assert.equal(tipoFranja(cupo('23:00'), horarios), 'Fuera de horario')
  assert.equal(tipoFranja(cupo('23:00', { fecha_local: '2026-12-08' }), horarios), 'Habitual')
})

test('resume estados mixtos sin confundir bloqueos individuales, jornadas y citas', () => {
  const agenda = { horarios, festivos: [], bloqueados: [], espacios: [
    cupo('08:00'), cupo('09:00', { ocupado: true }),
    cupo('10:00', { habilitado: false, habilitado_individual: false }),
    cupo('11:00', { es_futuro: false }), cupo('18:00'),
    cupo('23:00', { solo_nocturno: true }),
  ] }
  const resumen = resumenDia('2026-12-07', agenda)
  assert.equal(resumen.disponibles, 2)
  assert.equal(resumen.reservados, 1)
  assert.equal(resumen.individuales, 1)
  assert.equal(resumenDia('2026-12-08', agenda).cupos.length, 0)
  assert.equal(resumenDia('2026-12-07', { ...agenda, bloqueados: [{ fecha: '2026-12-07' }] }).disponibles, 0)
  assert.equal(resumenDia('2026-12-07', { ...agenda, festivos: [{ fecha: '2026-12-07', nombre: 'Festivo' }] }).disponibles, 0)
})

test('cupos legados sin franjas conservan disponibilidad sin inventar horario ni eludir bloqueos', () => {
  const agenda = { horarios: [], festivos: [], bloqueados: [], espacios: [
    cupo('09:00'), cupo('10:00', { habilitado: false, habilitado_individual: false }),
    cupo('11:00', { ocupado: true }), cupo('12:00', { es_futuro: false }),
  ] }
  assert.equal(tipoFranja(agenda.espacios[0], []), 'Cupo legado')
  assert.equal(resumenDia('2026-12-07', agenda).disponibles, 1)
  assert.equal(resumenDia('2026-12-07', { ...agenda, bloqueados: [{ fecha: '2026-12-07' }] }).disponibles, 0)
  assert.equal(resumenDia('2026-12-07', { ...agenda, festivos: [{ fecha: '2026-12-07', nombre: 'Festivo' }] }).disponibles, 0)
  assert.equal(tipoFranja(cupo('23:00'), [{ dia_semana: 1, apertura: '22:00', cierre: '06:00', cruza_medianoche: true }]), 'Fuera de horario')
  assert.deepEqual(agenda.horarios, [])
})
