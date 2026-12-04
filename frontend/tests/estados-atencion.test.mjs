import test from 'node:test'
import assert from 'node:assert/strict'
import { accionesAtencion, finDeCita } from '../src/utils/citasClinica.js'
import { resumenDia } from '../src/utils/calendarioAgenda.js'

const cita = { estado: 'confirmada', fecha_hora_inicio: '2026-12-02T23:30:00-06:00' }
const fin = Date.parse('2026-12-03T00:30:00-06:00')

test('#149: finalización exacta al cruzar medianoche en Oaxaca, independiente del huso del navegador', () => {
  assert.equal(finDeCita(cita), fin)
  assert.equal(accionesAtencion(cita, fin - 1).clasificar, false)
  assert.equal(accionesAtencion(cita, fin).clasificar, true)
  assert.equal(accionesAtencion(cita, fin + 1).clasificar, true)
  assert.equal(accionesAtencion({ ...cita, fecha_hora_inicio: '2026-12-03T05:30:00Z' }, fin).clasificar, true)
  assert.equal(accionesAtencion(cita, Date.parse(cita.fecha_hora_inicio)).cancelar, false)
})

test('#149: muestra solo la corrección opuesta y nunca acciones sobre canceladas', () => {
  assert.equal(accionesAtencion({ ...cita, estado: 'completada' }, fin).corregirA, 'no_asistio')
  assert.equal(accionesAtencion({ ...cita, estado: 'no_asistio' }, fin).corregirA, 'completada')
  assert.equal(accionesAtencion({ ...cita, estado: 'no_asistio' }, fin - 1).corregirA, null)
  assert.deepEqual(accionesAtencion({ ...cita, estado: 'cancelada' }, fin), { cancelar: false, clasificar: false, corregirA: null })
})

test('#149: fechas inválidas no habilitan la clasificación', () => {
  assert.equal(accionesAtencion({ ...cita, fecha_hora_inicio: null }).clasificar, false)
  assert.equal(accionesAtencion({ ...cita, fecha_hora_fin: 'invalida' }, fin).clasificar, false)
})

test('#149: el calendario no cuenta como reservadas las atenciones ya clasificadas', () => {
  const agenda = { horarios: [], festivos: [], bloqueados: [], espacios: [
    { fecha_local: '2026-12-02', ocupado: true, estado_cita: 'completada' },
    { fecha_local: '2026-12-02', ocupado: true, estado_cita: 'no_asistio' },
    { fecha_local: '2026-12-02', ocupado: true, estado_cita: 'confirmada' },
  ] }
  assert.equal(resumenDia('2026-12-02', agenda).reservados, 1)
  assert.equal(resumenDia('2026-12-02', agenda).finalizados, 2)
})
