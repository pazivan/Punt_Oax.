import test from 'node:test'
import assert from 'node:assert/strict'
import { requisitosServicio, resumenCita } from '../src/utils/resumenCita.js'

test('#150: antes de seleccionar no se presenta ningún requisito implícito', () => {
  assert.equal(requisitosServicio(null), 'Selecciona un servicio para consultar sus requisitos.')
  assert.equal(requisitosServicio(undefined), requisitosServicio(null))
})

test('#150: requisitos específicos y ausencia de datos sin respaldo general', () => {
  assert.equal(requisitosServicio({ requisitos: '  Solo ITS\nSegunda indicación  ' }), 'Solo ITS\nSegunda indicación')
  assert.equal(requisitosServicio({ requisitos: 'Solo ILE' }), 'Solo ILE')
  for (const requisitos of ['', '  ', null, undefined, ['Otro servicio']]) {
    assert.equal(requisitosServicio({ requisitos }), 'Requisitos no registrados para este servicio; confirma con el centro.')
  }
})

test('#150: el resumen se construye con el contrato de la cita, no campos temporales anidados', () => {
  const cita = {
    paciente_nombre: 'Mariana', paciente_apellidos: 'López Ruiz', paciente_telefono: '+529511234567',
    paciente_correo: 'sintetico@example.invalid', nombre_clinica: 'Clínica publicada',
    direccion_clinica: 'Dirección publicada', municipio_clinica: 'Oaxaca de Juárez',
    nombre_servicio: 'Detección de ITS', requisitos: 'Requisitos ITS',
    fecha_hora_inicio: '2026-12-03T16:00:00Z',
    usuario: { nombre: 'Nombre temporal incorrecto' },
    clinica_servicio: { requisitos: 'Requisitos ajenos' },
  }
  const resumen = resumenCita(cita)
  assert.equal(resumen.nombre, 'Mariana López Ruiz')
  assert.equal(resumen.direccion, cita.direccion_clinica)
  assert.equal(resumen.clinica, cita.nombre_clinica)
  assert.equal(resumen.inicio, cita.fecha_hora_inicio)
  assert.equal(resumen.requisitos, cita.requisitos)
  assert.equal(resumen.correo, cita.paciente_correo)
  assert.equal(resumen.telefono, cita.paciente_telefono)
  assert.equal(resumenCita({}).nombre, 'Nombre no registrado')
  assert.equal(resumenCita({}).inicio, null)
})
