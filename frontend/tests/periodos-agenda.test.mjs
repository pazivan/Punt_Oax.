import test from 'node:test'
import assert from 'node:assert/strict'
import { diasConAtencion } from '../src/utils/periodosAgenda.js'

test('preselecciona días regulares y de 24 horas sin agregar noches heredadas', () => {
  assert.deepEqual(diasConAtencion([
    { dia_semana: 1 }, { dia_semana: 1 },
    { dia_semana: 6, apertura: '22:00', cierre: '06:00', cruza_medianoche: true },
  ]), [1])
  assert.deepEqual(diasConAtencion([{ dia_semana: 2, es_24_horas: true }]), [2])
  assert.deepEqual(diasConAtencion([]), [])
})
