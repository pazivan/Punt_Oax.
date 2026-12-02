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
