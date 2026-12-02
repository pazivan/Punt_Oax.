import test from 'node:test'
import assert from 'node:assert/strict'
import { areasDesdeServicios } from '../src/utils/servicios.mjs'
import { compararFichaConFormulario } from '../src/utils/comparacionFicha.js'
import { construirPayloadFicha, validarFormatoFicha, validarFichaCompleta, idCampoError, primerCampoConError } from '../src/utils/validacionFicha.js'

const ficha = {
  clinica: {},
  servicios: [
    { categoria: 'ITS', detalle_servicio: 'Detección', requisitos: 'Indicaciones ITS\nConfirmadas por el centro.' },
    { categoria: 'ILE', detalle_servicio: 'Orientación', requisitos: 'Indicaciones ILE' },
  ],
  horarios: [],
}
const formulario = () => ({
  ...Object.fromEntries(['nombre', 'municipio', 'descripcion', 'telefono', 'correo_contacto',
    'sitio_web', 'direccion', 'codigo_postal', 'ubicacion_maps_url'].map(campo => [campo, ''])),
  servicios: areasDesdeServicios(ficha.servicios), horarios: [],
})

test('recarga y serialización conservan requisitos independientes de ITS e ILE', () => {
  const form = formulario()
  assert.equal(form.servicios.its.requisitos, ficha.servicios[0].requisitos)
  assert.equal(form.servicios.ile.requisitos, ficha.servicios[1].requisitos)
  const copia = JSON.parse(JSON.stringify(construirPayloadFicha(form)))
  assert.equal(copia.servicios[0].requisitos, ficha.servicios[0].requisitos)
  assert.equal(copia.servicios[1].requisitos, ficha.servicios[1].requisitos)
  assert.equal(areasDesdeServicios([{ categoria: 'ITS' }]).its.requisitos, '')
})

test('editar o borrar requisitos habilita revisión, nunca el guardado directo', () => {
  const form = formulario()
  assert.equal(compararFichaConFormulario(ficha, form).hayCambiosDirectos, false)
  form.servicios.its.requisitos = 'Nuevas indicaciones\nSegunda línea'
  let cambios = compararFichaConFormulario(ficha, form)
  assert.deepEqual(cambios.cambiosRevision.map(c => c.campo), ['requisitos_its'])
  assert.equal(cambios.hayCambiosDirectos, false)
  form.servicios.its.requisitos = ''
  cambios = compararFichaConFormulario(ficha, form)
  assert.equal(cambios.cambiosRevision[0].raw_nuevo, '')
  assert.equal(construirPayloadFicha(form).servicios[0].requisitos, null)
  assert.equal(construirPayloadFicha(form).servicios[1].requisitos, 'Indicaciones ILE')
})

test('son opcionales, admiten hasta 2000 caracteres y no se envían para áreas desmarcadas', () => {
  const form = formulario()
  form.servicios.its.requisitos = ''
  assert.equal(validarFichaCompleta(form).requisitos_its, undefined)
  form.servicios.its.requisitos = 'A'.repeat(2000)
  assert.equal(validarFormatoFicha(form).requisitos_its, undefined)
  form.servicios.its.requisitos += 'A'
  const errores = validarFormatoFicha(form)
  assert.ok(errores.requisitos_its)
  assert.equal(primerCampoConError(errores), 'requisitos_its')
  assert.equal(idCampoError('requisitos_its'), 'ficha-requisitos-its')
  form.servicios.its.seleccionado = false
  assert.equal(validarFormatoFicha(form).requisitos_its, undefined)
  assert.equal(construirPayloadFicha(form).servicios.length, 1)
  assert.equal(construirPayloadFicha(form).servicios[0].categoria, 'ile')
})
