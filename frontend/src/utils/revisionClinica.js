import { categoriaServicio, normalizarModalidadAtencion } from './servicios.mjs'

export function construirSolicitudRevision(form, ficha, motivo) {
  const payload = { motivo }
  for (const campo of ['nombre', 'tipo_institucion', 'descripcion', 'telefono', 'correo_contacto',
    'sitio_web', 'municipio', 'localidad', 'direccion', 'codigo_postal', 'ubicacion_maps_url']) {
    payload[campo] = form[campo]?.trim() || null
  }
  if (form.municipio_clave) payload.municipio_clave = form.municipio_clave
  if (form.ubicacion?.confirmada) {
    payload.latitud = form.ubicacion.latitud
    payload.longitud = form.ubicacion.longitud
  }
  payload.areas_servicio = Object.entries(form.servicios).filter(([, s]) => s.seleccionado).map(([cat]) => cat)
  payload.servicios = Object.entries(form.servicios).filter(([, s]) => s.seleccionado).map(([categoria, s]) => ({
    categoria,
    ...(ficha.servicios.find(base => categoriaServicio(base.categoria) === categoria)?.id_servicio
      ? { id_servicio: ficha.servicios.find(base => categoriaServicio(base.categoria) === categoria).id_servicio } : {}),
    detalle_servicio: s.detalle.trim() || null,
    requisitos: s.requisitos.trim() || null,
    modalidad_atencion: normalizarModalidadAtencion(s.modalidad_atencion).valor,
    requiere_cita: s.requiere_cita,
  }))
  payload.enlaces_informacion = form.enlaces_informacion.map(e => ({ titulo: e.titulo.trim(), url: e.url.trim() }))
  if (form.documentos_ids.length || ficha.documentos?.length) payload.documentos_ids = form.documentos_ids
  return payload
}
