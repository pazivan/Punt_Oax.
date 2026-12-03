import test from 'node:test'
import assert from 'node:assert/strict'
import { areasDesdeServicios } from '../src/utils/servicios.mjs'
import { compararFichaConFormulario } from '../src/utils/comparacionFicha.js'
import { construirSolicitudRevision } from '../src/utils/revisionClinica.js'

const ficha = {
  clinica: { nombre: 'Centro', tipo_institucion: 'ong', descripcion: 'Descripción',
    municipio: 'Oaxaca de Juárez', municipio_clave: '20067', telefono: '+529511234567',
    correo_contacto: 'antes@example.org', sitio_web: '', localidad: '', direccion: 'Dirección',
    codigo_postal: '68000', ubicacion_maps_url: '', enlaces_informacion: [] },
  servicios: [{ categoria: 'ITS', id_servicio: '11111111-1111-4111-8111-111111111111',
    detalle_servicio: 'Pruebas\nconfirmadas', requisitos: 'Previos', modalidad_atencion: 'de_pago', requiere_cita: true }],
  horarios: [{ dia_semana: 1, apertura: '08:00', cierre: '12:00' }],
  documentos: [{ id_documento: '22222222-2222-4222-8222-222222222222', nombre_original: 'previo.pdf' }],
  documentos_borrador: [{ id_documento: '33333333-3333-4333-8333-333333333333', nombre_original: 'nuevo.pdf' }],
}
const formulario = () => ({ ...ficha.clinica, servicios: areasDesdeServicios(ficha.servicios),
  horarios: structuredClone(ficha.horarios), documentos_ids: ficha.documentos.map(d => d.id_documento) })

test('la ficha sin modificar no inventa cambios por saltos de línea ni formato', () => {
  const comparacion = compararFichaConFormulario(ficha, formulario())
  assert.equal(comparacion.hayCambiosRevision, false)
  assert.equal(comparacion.hayCambiosDirectos, false)
})
test('contacto, descripción, servicios, modalidad, requisitos, cita y fuentes siempre requieren revisión', () => {
  const form = formulario()
  form.telefono = '+529511234568'
  form.correo_contacto = 'nuevo@example.org'
  form.descripcion = 'Descripción nueva'
  form.sitio_web = 'https://example.org'
  Object.assign(form.servicios.its, { detalle: 'Nueva atención', requisitos: '', modalidad_atencion: 'mixta', requiere_cita: false })
  form.enlaces_informacion = [{ titulo: 'Fuente', url: 'https://example.org/guia' }]
  const c = compararFichaConFormulario(ficha, form)
  assert.equal(c.cambiosDirectos.length, 0)
  for (const campo of ['telefono', 'correo_contacto', 'descripcion', 'sitio_web', 'detalle_servicio_its',
    'requisitos_its', 'modalidad_atencion_its', 'requiere_cita_its', 'enlaces_informacion']) {
    assert.ok(c.cambiosRevision.some(c => c.campo === campo), campo)
  }
  const payload = construirSolicitudRevision(form, ficha, 'Motivo')
  assert.equal(payload.tipo_institucion, 'ong')
  assert.equal(payload.servicios[0].modalidad_atencion, 'mixta')
  assert.equal(payload.servicios[0].costo, undefined)
  assert.equal(payload.servicios[0].costo_texto, undefined)
  assert.equal(payload.servicios[0].requiere_cita, false)
  assert.equal(payload.servicios[0].requisitos, null)
  assert.equal(payload.horarios, undefined)
  assert.equal(payload.estado_publicacion, undefined)
})
test('los horarios siguen directos aunque se editen datos revisados al mismo tiempo', () => {
  const form = formulario()
  form.horarios[0].cierre = '14:00'
  form.servicios.its.requisitos = 'Requisitos nuevos'
  const c = compararFichaConFormulario(ficha, form)
  assert.deepEqual(c.cambiosDirectos.map(c => c.campo), ['horarios'])
  assert.deepEqual(c.cambiosRevision.map(c => c.campo), ['requisitos_its'])
})
test('reemplazar o retirar documentos se revisa y muestra los nombres, no claves privadas', () => {
  const form = formulario()
  form.documentos_ids = [ficha.documentos_borrador[0].id_documento]
  const c = compararFichaConFormulario(ficha, form)
  assert.equal(c.cambiosRevision[0].campo, 'documentos_ids')
  assert.equal(c.cambiosRevision[0].valor_anterior, 'previo.pdf')
  assert.equal(c.cambiosRevision[0].valor_nuevo, 'nuevo.pdf')
  assert.deepEqual(construirSolicitudRevision(form, ficha, 'Reemplazo').documentos_ids, form.documentos_ids)
})
