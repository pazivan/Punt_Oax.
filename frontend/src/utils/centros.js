// Funciones compartidas de la vista mapa/listado y la ficha.
import { normalizarMunicipio } from './municipios.mjs'
import {
  categoriaServicio,
  normalizarModalidadAtencion,
  resumirModalidadClinica,
} from './servicios.mjs'
export const OAXACA = [17.0654, -96.7236]

export function coordenadas(centro) {
  const lat = Number(centro?.latitud)
  const lng = Number(centro?.longitud)
  return centro?.latitud != null && centro?.longitud != null &&
    Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? [lat, lng] : null
}

// Solo se dibuja un marcador cuando la API confirma la ubicación fija y verificada.
export function ubicacionConfirmada(centro) {
  return centro?.ubicacion_confirmada === true && coordenadas(centro) !== null
}

export function textoPendiente(valor, texto = 'Por confirmar con el centro') {
  return typeof valor === 'string' && valor.trim() ? valor.trim() : texto
}

export function direccionCompleta(centro) {
  return [centro?.direccion, centro?.localidad, centro?.municipio,
    centro?.codigo_postal ? `C.P. ${centro.codigo_postal}` : null]
    .filter(Boolean).join(', ')
}

export function enlaceComoLlegar(centro) {
  const ubicacion = coordenadas(centro)
  const destino = ubicacion ? ubicacion.join(',') : (centro?.direccion ? direccionCompleta(centro) : '')
  return destino ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destino)}` : null
}

export const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
export function horarioTexto(horarios) {
  if (!Array.isArray(horarios) || horarios.length === 0) return 'Horario por confirmar'
  const franjas = horarios.flatMap(h => {
    if (!h || h.dia_semana == null || h.dia_semana === '') return []
    const dia = DIAS[Number(h.dia_semana)]
    if (!dia) return []
    if (h.es_24_horas) return [`${dia}: 24 horas`]
    const apertura = h.apertura ?? h.hora_apertura
    const cierre = h.cierre ?? h.hora_cierre
    const esHora = valor => typeof valor === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(valor)
    if (!esHora(apertura) || !esHora(cierre)) return []
    return [`${dia} ${apertura.slice(0, 5)}–${cierre.slice(0, 5)}${h.cruza_medianoche ? ' (nocturno)' : ''}`]
  })
  return franjas.join(' · ') || 'Horario por confirmar'
}

// El catálogo y la ficha pueden aportar texto, franjas o ambos.
// No confundir la ausencia de franjas estructuradas con la ausencia de horario.
export function horarioCentro(centro) {
  for (const valor of [centro?.horario, centro?.horario_texto]) {
    const texto = typeof valor === 'string' ? valor.trim() : ''
    if (texto && !/^(horario (por confirmar|no registrado)|sin horarios|no (especificado|registrado|disponible)|por confirmar)[.;]?$/i.test(texto)) {
      return texto
    }
  }
  return horarioTexto(centro?.horarios)
}

export function coincideFiltroHorario(centro, filtro) {
  if (filtro === 'todos') return true
  const franjas = centro.horarios
  if (!Array.isArray(franjas) || !franjas.length) return centro.modalidad_horario === filtro
  if (filtro === '24-horas') return franjas.some(h => h.es_24_horas === true)
  return franjas.some(({ dia_semana }) => {
    if (dia_semana == null || dia_semana === '') return false
    const dia = Number(dia_semana)
    return filtro === 'fines-semana' ? dia === 0 || dia === 6
      : filtro === 'lunes-viernes' && dia >= 1 && dia <= 5
  })
}

export function filtrarCentros(centros, { busqueda = '', municipio = '', servicio = '' } = {}) {
  const q = busqueda.trim().toLocaleLowerCase('es')
  return centros.filter(centro => {
    const servicioNombres = Array.isArray(centro.servicios) ? centro.servicios : []
    const coincideTexto = !q || [centro.nombre, centro.municipio, centro.localidad,
      centro.direccion, ...servicioNombres].some(texto => String(texto || '').toLocaleLowerCase('es').includes(q))
    return coincideTexto && (!municipio || centro.municipio === municipio) &&
      (!servicio || servicioNombres.includes(servicio))
  })
}

/**
 * Normaliza un nombre de municipio para agrupar variantes con distinta capitalización o tildes
 * (por ejemplo, "Oaxaca de Juárez" y "Oaxaca de juarez") sin alterar los datos originales.
 */
export function claveMunicipioNormalizada(municipio) {
  return normalizarMunicipio(municipio)
}

/**
 * Clasifica el tipo de servicio real registrado de un centro para los marcadores del mapa:
 * 'its' | 'ile' | 'ambos'. No inventa servicios no presentes.
 */
export function clasificarServicioCentro(centro) {
  const categorias = Array.isArray(centro?.categorias) ? centro.categorias : []
  const servicios = Array.isArray(centro?.servicios) ? centro.servicios : []
  const textoServicios = typeof centro?.servicios_texto === 'string' ? centro.servicios_texto : ''

  const tieneAmbosExplicitos = categorias.some((cat) => String(cat).toLowerCase() === 'ambos')
  const tieneIts =
    categorias.some((cat) => String(cat).toLowerCase() === 'its') ||
    servicios.some((srv) => /\b(its|vih|s[ií]filis|vhc|vph|clamidia|gonorrea)\b/i.test(String(srv))) ||
    /\b(its|vih|s[ií]filis|vhc|vph)\b/i.test(textoServicios)
  const tieneIle =
    categorias.some((cat) => ['aborto', 'ile'].includes(String(cat).toLowerCase())) ||
    servicios.some((srv) => /\b(ile|aborto|ameu)\b|interrupci[oó]n/i.test(String(srv))) ||
    /\b(ile|aborto|ameu)\b|interrupci[oó]n/i.test(textoServicios)

  if (tieneAmbosExplicitos || (tieneIts && tieneIle)) return 'ambos'
  if (tieneIle) return 'ile'
  return 'its'
}

function esServicioDeArea(servicio, area) {
  const cat = categoriaServicio(servicio?.categoria)
  if (cat === area) return true
  if (cat) return false
  const nombre = String(servicio?.nombre || '')
  if (area === 'its') {
    return /\b(its|vih|s[ií]filis|vhc|vph|clamidia|gonorrea)\b/i.test(nombre)
  }
  if (area === 'ile') {
    return /\b(ile|aborto|ameu)\b|interrupci[oó]n/i.test(nombre)
  }
  return false
}

export function coincideFiltroServicio(centro, filtroServicio = 'todos') {
  if (!filtroServicio || filtroServicio === 'todos') return true
  const categorias = Array.isArray(centro?.categorias) ? centro.categorias : []
  const servicios = Array.isArray(centro?.servicios) ? centro.servicios : []
  const detallados = Array.isArray(centro?.servicios_detallados) ? centro.servicios_detallados : []

  const tieneIts =
    categorias.some((cat) => String(cat).toLowerCase() === 'its') ||
    servicios.some((srv) => String(srv).toLowerCase().includes('its')) ||
    detallados.some((srv) => srv?.activo !== false && esServicioDeArea(srv, 'its'))
  const tieneIle =
    categorias.some((cat) => ['aborto', 'ile'].includes(String(cat).toLowerCase())) ||
    servicios.some((srv) => /ile|interrupci[oó]n|aborto/i.test(String(srv))) ||
    detallados.some((srv) => srv?.activo !== false && esServicioDeArea(srv, 'ile'))

  const filtroNorm = String(filtroServicio).trim().toLowerCase()
  if (filtroNorm === 'ambos') {
    return categorias.some((cat) => String(cat).toLowerCase() === 'ambos') || (tieneIts && tieneIle)
  }
  if (filtroNorm === 'its') return tieneIts
  if (filtroNorm === 'aborto' || filtroNorm === 'ile') return tieneIle

  return (
    categorias.some((cat) => String(cat).toLowerCase() === filtroNorm) ||
    servicios.some((srv) => String(srv).toLowerCase().includes(filtroNorm))
  )
}

export function coincideFiltroTipoInstitucion(centro, filtroTipo = 'todos') {
  if (!filtroTipo || filtroTipo === 'todos') return true
  const tipoCentro = typeof centro?.tipo_institucion === 'string'
    ? centro.tipo_institucion.trim().toLowerCase()
    : ''
  return Boolean(tipoCentro) && tipoCentro === String(filtroTipo).trim().toLowerCase()
}

/**
 * Filtra por modalidad canónica ('gratuita', 'de_pago', 'mixta') sin mezclar ITS con ILE
 * y sin deducir gratuidad cuando la modalidad es desconocida o desde tipo_institucion.
 */
export function coincideFiltroModalidad(centro, filtroModalidad = 'todos', filtroServicio = 'todos') {
  if (!filtroModalidad || filtroModalidad === 'todos' || filtroModalidad === 'todas') return true
  const { valor: objetivo } = normalizarModalidadAtencion(filtroModalidad)
  if (!objetivo) return false

  const detallados = Array.isArray(centro?.servicios_detallados)
    ? centro.servicios_detallados.filter((s) => s && s.activo !== false)
    : []
  const filtroNorm = String(filtroServicio || 'todos').trim().toLowerCase()

  if (filtroNorm === 'its' || filtroNorm === 'aborto' || filtroNorm === 'ile') {
    const area = filtroNorm === 'its' ? 'its' : 'ile'
    if (detallados.length > 0) {
      const delArea = detallados.filter((s) => esServicioDeArea(s, area))
      return delArea.some((s) => normalizarModalidadAtencion(s.modalidad_atencion).valor === objetivo)
    }
    if (clasificarServicioCentro(centro) !== area) return false
    return normalizarModalidadAtencion(centro?.modalidad_atencion).valor === objetivo
  }

  if (filtroNorm === 'ambos') {
    if (detallados.length === 0) return false
    const modsIts = detallados
      .filter((s) => esServicioDeArea(s, 'its'))
      .map((s) => normalizarModalidadAtencion(s.modalidad_atencion).valor)
      .filter(Boolean)
    const modsIle = detallados
      .filter((s) => esServicioDeArea(s, 'ile'))
      .map((s) => normalizarModalidadAtencion(s.modalidad_atencion).valor)
      .filter(Boolean)
    if (modsIts.length === 0 || modsIle.length === 0) return false
    if (objetivo === 'gratuita' || objetivo === 'de_pago') {
      return modsIts.includes(objetivo) && modsIle.includes(objetivo) &&
        !modsIts.some((m) => m !== objetivo) && !modsIle.some((m) => m !== objetivo)
    }
    const combinadas = new Set([...modsIts, ...modsIle])
    return combinadas.has('mixta') || (combinadas.has('gratuita') && combinadas.has('de_pago'))
  }

  // filtroServicio === 'todos'
  if (detallados.length > 0) {
    const modalidades = detallados.map((s) => normalizarModalidadAtencion(s.modalidad_atencion).valor)
    const conocidas = modalidades.filter(Boolean)
    if (conocidas.length === 0) return false
    if (objetivo === 'mixta') {
      return resumirModalidadClinica(detallados) === 'mixta'
    }
    // Para 'gratuita' o 'de_pago' sin filtro de servicio específico, exigir que todos los
    // servicios activos tengan esa modalidad confirmada para no atribuirla por error a otro servicio.
    return modalidades.every((m) => m === objetivo)
  }

  return normalizarModalidadAtencion(centro?.modalidad_atencion).valor === objetivo
}

export function modalidadVisibleCentro(centro, filtroServicio = 'todos') {
  const detallados = Array.isArray(centro?.servicios_detallados)
    ? centro.servicios_detallados.filter((s) => s && s.activo !== false)
    : []
  const filtroNorm = String(filtroServicio || 'todos').trim().toLowerCase()

  if ((filtroNorm === 'its' || filtroNorm === 'aborto' || filtroNorm === 'ile') && detallados.length > 0) {
    const area = filtroNorm === 'its' ? 'its' : 'ile'
    return resumirModalidadClinica(detallados.filter((s) => esServicioDeArea(s, area)))
  }

  if (detallados.length > 0) {
    const resumen = resumirModalidadClinica(detallados)
    if (resumen === 'mixta') return 'mixta'
    // Si algún servicio activo tiene modalidad desconocida, no presentar toda la sede como gratuita/de_pago.
    const hayDesconocida = detallados.some((s) => !normalizarModalidadAtencion(s.modalidad_atencion).valor)
    return hayDesconocida ? null : resumen
  }

  return normalizarModalidadAtencion(centro?.modalidad_atencion).valor
}
