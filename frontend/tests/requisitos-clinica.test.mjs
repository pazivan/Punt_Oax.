import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { alternarSeleccionServicio, areasDesdeServicios } from '../src/utils/servicios.mjs'
import { compararFichaConFormulario } from '../src/utils/comparacionFicha.js'
import { construirSolicitudRevision } from '../src/utils/revisionClinica.js'
import { construirPayloadFicha, validarFormatoFicha, validarFichaCompleta, idCampoError, primerCampoConError } from '../src/utils/validacionFicha.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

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

test('#161: desmarcar y volver a marcar antes de guardar recupera en memoria detalles y requisitos; si queda desmarcado se excluye', () => {
  const form = formulario()
  form.servicios.its.detalle = 'Pruebas rápidas y consejería editada'
  form.servicios.its.requisitos = 'Presentar CURP o identificación'
  form.servicios.its.costo = '0'
  form.servicios.its.costo_texto = 'Gratuito'

  // Se desmarca ITS
  form.servicios = alternarSeleccionServicio(form.servicios, 'its')
  assert.equal(form.servicios.its.seleccionado, false)
  // Si se guardara o enviara a revisión ahora, ITS queda excluido
  assert.deepEqual(construirPayloadFicha(form).servicios.map(s => s.categoria), ['ile'])
  const solicitudConRetiro = construirSolicitudRevision(
    { ...form, enlaces_informacion: [], documentos_ids: [] },
    ficha,
    'Retirar ITS'
  )
  assert.deepEqual(solicitudConRetiro.areas_servicio, ['ile'])
  assert.deepEqual(solicitudConRetiro.servicios.map(s => s.categoria), ['ile'])

  // Se vuelve a marcar ITS antes de guardar -> recupera detalle y requisitos intactos
  form.servicios = alternarSeleccionServicio(form.servicios, 'its')
  assert.equal(form.servicios.its.seleccionado, true)
  assert.equal(form.servicios.its.detalle, 'Pruebas rápidas y consejería editada')
  assert.equal(form.servicios.its.requisitos, 'Presentar CURP o identificación')
  assert.equal(form.servicios.its.costo, '0')
  assert.equal(form.servicios.its.costo_texto, 'Gratuito')
})

test('#163: DetalleCentro retira el bloque de requisitos generales y ServicioCentro conserva requisitos por servicio', () => {
  const detalleSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/Inicio/DetalleCentro.jsx'), 'utf8')
  const detalleLegadoSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/DetalleCentro.jsx'), 'utf8')
  const servicioSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/Inicio/ServicioCentro.jsx'), 'utf8')

  assert.equal(detalleSrc.includes('Requisitos generales'), false)
  assert.equal(detalleSrc.includes('className="detalle-before-visit"'), false)
  assert.equal(detalleSrc.includes('clinica.requisitos'), false)
  assert.equal(detalleLegadoSrc.includes('etiqueta="Requisitos"'), false)
  assert.match(detalleSrc, /<ServicioCentro/)
  assert.match(servicioSrc, /servicio\.requisitos/)
})
