import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { coincideFiltroHorario, horarioCentro, horarioTexto } from '../src/utils/centros.js'
import { folioCita } from '../src/utils/citasClinica.js'

test('el horario escrito se muestra aunque no existan franjas: caso CESSA Tlalixtac', () => {
  const horario = 'Lunes a viernes de 08:00 a 15:00 horas'
  assert.equal(horarioCentro({ horario, horarios: [] }), horario)
  assert.equal(horarioCentro({ horario_texto: horario }), horario)
  assert.equal(horarioCentro({ horario: `  ${horario}  ` }), horario)
})

test('horarios estructurados, de 24 horas y nocturnos no producen datos incompletos', () => {
  const horarios = [{ dia_semana: 1, apertura: '08:00', cierre: '15:00' }]
  assert.equal(horarioCentro({ horarios }), 'Lunes 08:00–15:00')
  assert.equal(horarioCentro({ horario: 'Horario por confirmar', horarios }), 'Lunes 08:00–15:00')
  assert.equal(horarioTexto([{ dia_semana: 0, es_24_horas: true }]), 'Domingo: 24 horas')
  assert.equal(horarioTexto([{ dia_semana: 6, hora_apertura: '20:00:00', hora_cierre: '08:00:00', cruza_medianoche: true }]),
    'Sábado 20:00–08:00 (nocturno)')
  assert.equal(horarioCentro({ horarios: [null, {}, { dia_semana: 2 }] }), 'Horario por confirmar')
  assert.equal(horarioCentro(null), 'Horario por confirmar')
})

test('mapa, tarjeta y ficha utilizan la misma fuente de horario', () => {
  for (const archivo of [
    '../src/components/FichaCentroMapa.jsx',
    '../src/components/Inicio/TarjetaClinica.jsx',
    '../src/components/Inicio/DetalleCentro.jsx',
    '../src/components/Inicio/AgendarCitaDatos.jsx',
  ]) {
    assert.match(readFileSync(new URL(archivo, import.meta.url), 'utf8'), /horarioCentro\(/, archivo)
  }
})

test('el mapa filtra por horario de atención, independientemente de los cupos', () => {
  const jornada = {
    modalidad_horario: '24-horas',
    horarios: [{ dia_semana: 1 }, { dia_semana: 6, es_24_horas: true }],
    acepta_citas: false,
  }
  const nocturno = { horarios: [{ dia_semana: 1, cruza_medianoche: true }], acepta_citas: true }
  const sinHorario = { horarios: [], modalidad_horario: null }
  const centros = [jornada, nocturno, sinHorario]
  const filtrar = tipo => centros.filter(centro => coincideFiltroHorario(centro, tipo))
  assert.deepEqual(filtrar('todos'), centros)
  assert.deepEqual(filtrar('lunes-viernes'), [jornada, nocturno])
  assert.deepEqual(filtrar('fines-semana'), [jornada])
  assert.deepEqual(filtrar('24-horas'), [jornada])
  assert.equal(coincideFiltroHorario({ horarios: [], modalidad_horario: 'lunes-viernes' }, 'lunes-viernes'), true)
})

test('el folio abreviado conserva el identificador real sin mostrarlo en el título de confirmación', () => {
  const cita = { id_cita: 'c62e1cd3-6d5e-438b-a292-d9678f2737e8' }
  assert.equal(folioCita(cita), 'C62E1CD3')
  assert.equal(cita.id_cita, 'c62e1cd3-6d5e-438b-a292-d9678f2737e8')
  const componente = readFileSync(new URL('../src/components/Citas/FolioCita.jsx', import.meta.url), 'utf8')
  assert.match(componente, /<details/)
  assert.match(componente, /Ver identificador completo/)
  assert.match(componente, /<code>\{cita.id_cita\}<\/code>/)
  const pantalla = readFileSync(new URL('../src/components/Inicio/AgendarCitaDatos.jsx', import.meta.url), 'utf8')
  assert.match(pantalla, /<FolioCita cita=\{citaRegistrada\}/)
  assert.doesNotMatch(pantalla, /Folio \$\{citaRegistrada.id_cita\}/)
})
