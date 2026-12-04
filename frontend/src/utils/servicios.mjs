// El catálogo histórico usa ITS/ILE; los formularios utilizan claves minúsculas.
export const MODALIDADES_ATENCION = [
  { valor: 'gratuita', etiqueta: 'Gratuita' },
  { valor: 'de_pago', etiqueta: 'De pago' },
  { valor: 'mixta', etiqueta: 'Mixta' },
]

export const ETIQUETAS_MODALIDAD = {
  gratuita: 'Gratuita',
  de_pago: 'De pago',
  mixta: 'Mixta',
}

export const ETIQUETAS_TIPO_INSTITUCION = {
  publica: 'Institución pública',
  privada: 'Clínica privada',
  ong: 'Organización social (ONG)',
  otra: 'Otra institución',
}

export function normalizarModalidadAtencion(valor) {
  if (valor === null || valor === undefined || valor === '') return { valor: null }
  if (typeof valor !== 'string') {
    return { error: 'Selecciona una modalidad de atención válida (gratuita, de pago o mixta).' }
  }
  const limpio = valor.trim().toLowerCase()
  if (!limpio) return { valor: null }
  const equivalente = limpio === 'pago' || limpio === 'de pago' ? 'de_pago' : limpio
  if (!Object.hasOwn(ETIQUETAS_MODALIDAD, equivalente)) {
    return { error: 'Selecciona una modalidad de atención válida (gratuita, de pago o mixta).' }
  }
  return { valor: equivalente }
}

export function etiquetaModalidadAtencion(valor, textoVacio = 'No registrada; confirma con el centro.') {
  const { valor: norm } = normalizarModalidadAtencion(valor)
  return norm ? ETIQUETAS_MODALIDAD[norm] : textoVacio
}

export function resumirModalidadClinica(servicios = []) {
  if (!Array.isArray(servicios)) return null
  const modalidades = new Set()
  for (const srv of servicios) {
    const { valor } = normalizarModalidadAtencion(srv?.modalidad_atencion)
    if (valor) modalidades.add(valor)
  }
  if (modalidades.size === 0) return null
  if (modalidades.has('mixta') || (modalidades.has('gratuita') && modalidades.has('de_pago'))) {
    return 'mixta'
  }
  return modalidades.has('gratuita') ? 'gratuita' : 'de_pago'
}

export function categoriaServicio(valor) {
  const categoria = typeof valor === 'string' ? valor.trim().toLowerCase() : ''
  return categoria === 'aborto' ? 'ile' : categoria
}

export function areasDesdeServicios(lista = []) {
  const areas = {
    its: { seleccionado: false, detalle: '', requisitos: '', modalidad_atencion: '', requiere_cita: true },
    ile: { seleccionado: false, detalle: '', requisitos: '', modalidad_atencion: '', requiere_cita: true },
  }
  for (const servicio of lista) {
    const categoria = categoriaServicio(servicio.categoria)
    if (Object.hasOwn(areas, categoria)) {
      const { valor: modalidad } = normalizarModalidadAtencion(servicio.modalidad_atencion)
      areas[categoria] = {
        seleccionado: true,
        detalle: servicio.detalle_servicio || servicio.detalle || '',
        requisitos: servicio.requisitos || '',
        modalidad_atencion: modalidad || '',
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
    modalidad_atencion: '',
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
