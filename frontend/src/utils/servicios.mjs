// El catálogo histórico usa ITS/ILE; los formularios utilizan claves minúsculas.
export function categoriaServicio(valor) {
  const categoria = typeof valor === 'string' ? valor.trim().toLowerCase() : ''
  return categoria === 'aborto' ? 'ile' : categoria
}

export function areasDesdeServicios(lista = []) {
  const areas = {
    its: { seleccionado: false, detalle: '', requisitos: '', costo: '', costo_texto: '', requiere_cita: true },
    ile: { seleccionado: false, detalle: '', requisitos: '', costo: '', costo_texto: '', requiere_cita: true },
  }
  for (const servicio of lista) {
    const categoria = categoriaServicio(servicio.categoria)
    if (Object.hasOwn(areas, categoria)) {
      areas[categoria] = {
        seleccionado: true,
        detalle: servicio.detalle_servicio || servicio.detalle || '',
        requisitos: servicio.requisitos || '',
        costo: servicio.costo == null ? '' : String(servicio.costo),
        costo_texto: servicio.costo_texto || '',
        requiere_cita: servicio.requiere_cita ?? true,
      }
    }
  }
  return areas
}

/**
 * Alterna la selección de un área de atención conservando en memoria sus datos
 * editados (detalle, requisitos, costos y cita) por si el usuario vuelve a
 * marcarla antes de guardar. Al guardar o solicitar revisión, únicamente las
 * áreas con seleccionado === true se incluyen en la carga enviada.
 */
export function alternarSeleccionServicio(serviciosActuales, categoria) {
  const actual = serviciosActuales?.[categoria] || {
    seleccionado: false,
    detalle: '',
    requisitos: '',
    costo: '',
    costo_texto: '',
    requiere_cita: true,
  }
  return {
    ...serviciosActuales,
    [categoria]: {
      ...actual,
      seleccionado: !actual.seleccionado,
    },
  }
}
