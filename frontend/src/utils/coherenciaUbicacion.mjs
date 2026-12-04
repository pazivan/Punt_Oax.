import referencia from '../data/referencia-geografica-oaxaca.json' with { type: 'json' }
import { normalizarMunicipio, resolverMunicipio } from './municipios.mjs'

const RADIO_TIERRA_KM = 6371
const NOMBRES_COLONIA_COMUNES = new Set([
  'centro',
  'juarez',
  'benito juarez',
  'hidalgo',
  'miguel hidalgo',
  'morelos',
  'guadalupe',
  'reforma',
  'la reforma',
  'independencia',
  'progreso',
  'libertad',
  'la soledad',
  'union',
  'la union',
  'zaragoza',
])

function aRadianes(grados) {
  return (grados * Math.PI) / 180
}

export function distanciaGeodesicaKm(lat1, lng1, lat2, lng2) {
  const dLat = aRadianes(lat2 - lat1)
  const dLng = aRadianes(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aRadianes(lat1)) * Math.cos(aRadianes(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * RADIO_TIERRA_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}

function distanciaPuntoSegmentoKm(lat, lng, [lngA, latA], [lngB, latB]) {
  const cosLat = Math.cos(aRadianes(lat))
  const px = lng * cosLat
  const py = lat
  const ax = lngA * cosLat
  const ay = latA
  const bx = lngB * cosLat
  const by = latB
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  const proyLat = ay + t * dy
  const proyLng = cosLat === 0 ? lngA : (ax + t * dx) / cosLat
  return distanciaGeodesicaKm(lat, lng, proyLat, proyLng)
}

export function puntoEnTerritorioOaxaca(latitud, longitud) {
  const { bbox, poligono_aproximado: poly } = referencia.estado
  if (
    latitud < bbox.lat_min ||
    latitud > bbox.lat_max ||
    longitud < bbox.lng_min ||
    longitud > bbox.lng_max
  ) {
    return false
  }

  let dentro = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    const intersecta =
      yi > latitud !== yj > latitud &&
      longitud < ((xj - xi) * (latitud - yi)) / (yj - yi + Number.EPSILON) + xi
    if (intersecta) dentro = !dentro
  }
  if (dentro) return true

  // Margen fronterizo y costero de 8 km sobre el polígono simplificado INEGI.
  for (let i = 0; i < poly.length - 1; i += 1) {
    if (distanciaPuntoSegmentoKm(latitud, longitud, poly[i], poly[i + 1]) <= 8) {
      return true
    }
  }
  return false
}

function cpEnRangos(cpNum, rangos = []) {
  return rangos.some(([min, max]) => cpNum >= min && cpNum <= max)
}

function detectarMunicipioExclusivoPorCp(cpNum, excluirClave = null) {
  for (const [cvegeo, info] of Object.entries(referencia.municipios)) {
    if (cvegeo === excluirClave) continue
    if (cpEnRangos(cpNum, info.cp_exclusivos)) {
      return { cvegeo, ...info }
    }
  }
  return null
}

function detectarMunicipioPorCp(cpNum, excluirClave = null) {
  const exclusivo = detectarMunicipioExclusivoPorCp(cpNum, excluirClave)
  if (exclusivo) return exclusivo
  for (const [cvegeo, info] of Object.entries(referencia.municipios)) {
    if (cvegeo === excluirClave) continue
    if (cpEnRangos(cpNum, info.cp_rangos)) {
      return { cvegeo, ...info }
    }
  }
  return null
}

function detectarMunicipioPorCoordenadas(lat, lng, excluirClave = null) {
  let mejor = null
  let menorDistancia = Infinity
  for (const [cvegeo, info] of Object.entries(referencia.municipios)) {
    if (cvegeo === excluirClave) continue
    const dist = distanciaGeodesicaKm(lat, lng, info.lat, info.lng)
    if (dist <= info.radio_km && dist < menorDistancia) {
      mejor = { cvegeo, ...info, distancia_km: dist }
      menorDistancia = dist
    }
  }
  return mejor
}

function detectarNucleoUrbanoAjeno(lat, lng, excluirClave = null) {
  let mejor = null
  let menorDistancia = Infinity
  for (const [cvegeo, info] of Object.entries(referencia.municipios)) {
    if (cvegeo === excluirClave || !info.radio_nucleo_km) continue
    const dist = distanciaGeodesicaKm(lat, lng, info.lat, info.lng)
    if (dist <= info.radio_nucleo_km && dist < menorDistancia) {
      mejor = { cvegeo, ...info, distancia_km: dist }
      menorDistancia = dist
    }
  }
  return mejor
}

/**
 * Cruza catálogo oficial INEGI de 570 municipios, rangos SEPOMEX de Oaxaca y geometría
 * de coordenadas para distinguir inconsistencias comprobadas (bloqueantes) de
 * cobertura parcial en localidades rurales (no bloqueante, con explicación explícita).
 */
export function evaluarCoherenciaUbicacion({
  municipio = '',
  municipio_clave = '',
  codigo_postal = '',
  localidad = '',
  direccion = '',
  latitud = null,
  longitud = null,
  ubicacion_confirmada = undefined,
} = {}) {
  const errores = {}
  const cpTexto = typeof codigo_postal === 'string' ? codigo_postal.trim() : ''
  const localidadTexto = typeof localidad === 'string' ? localidad.trim() : ''
  const direccionTexto = typeof direccion === 'string' ? direccion.trim() : ''
  const claveTexto = typeof municipio_clave === 'string' ? municipio_clave.trim() : ''
  const munTexto = typeof municipio === 'string' ? municipio.trim() : ''

  const munOficial = (claveTexto || munTexto)
    ? resolverMunicipio(claveTexto || munTexto)
    : null

  if ((claveTexto || munTexto) && !munOficial) {
    errores.municipio = 'Selecciona un municipio oficial del catálogo de Oaxaca.'
  }

  const munRef = munOficial ? referencia.municipios[munOficial.cvegeo] || null : null
  let municipioDetectadoCp = null
  let municipioDetectadoPin = null
  let distanciaMunicipioKm = null

  // 1. Validación SEPOMEX de código postal (estatal y municipal)
  if (cpTexto) {
    if (!/^\d{5}$/.test(cpTexto)) {
      errores.codigo_postal = 'El código postal debe tener 5 dígitos.'
    } else {
      const cpNum = Number(cpTexto)
      const { cp_min: cpMin, cp_max: cpMax } = referencia.estado
      if (cpNum < cpMin || cpNum > cpMax) {
        errores.codigo_postal =
          `El código postal ${cpTexto} no pertenece al estado de Oaxaca (rango SEPOMEX ${cpMin}–${cpMax}). Corrige el código postal.`
      } else if (munOficial) {
        if (munRef) {
          if (!cpEnRangos(cpNum, munRef.cp_rangos)) {
            const otroCp = detectarMunicipioPorCp(cpNum, munOficial.cvegeo)
            municipioDetectadoCp = otroCp?.nombre || null
            errores.codigo_postal = otroCp
              ? `El código postal ${cpTexto} corresponde a ${otroCp.nombre}, no a ${munOficial.nombre}. Corrige el código postal o el municipio seleccionado.`
              : `El código postal ${cpTexto} no coincide con los rangos SEPOMEX registrados para ${munOficial.nombre}. Verifica y corrige el código postal o el municipio.`
          }
        } else {
          const exclusivoAjeno = detectarMunicipioExclusivoPorCp(cpNum, munOficial.cvegeo)
          if (exclusivoAjeno) {
            municipioDetectadoCp = exclusivoAjeno.nombre
            errores.codigo_postal =
              `El código postal ${cpTexto} pertenece a la zona urbana de ${exclusivoAjeno.nombre}, no a ${munOficial.nombre}. Corrige el código postal o el municipio seleccionado.`
          }
        }
      }
    }
  }

  // 2. Validación de localidad frente a municipios distantes inequívocos
  if (localidadTexto && munOficial) {
    const locNorm = normalizarMunicipio(localidadTexto)
    if (locNorm && !NOMBRES_COLONIA_COMUNES.has(locNorm)) {
      for (const [cvegeo, info] of Object.entries(referencia.municipios)) {
        if (cvegeo === munOficial.cvegeo) continue
        if (normalizarMunicipio(info.nombre) === locNorm) {
          const distEntreMun = munRef
            ? distanciaGeodesicaKm(munRef.lat, munRef.lng, info.lat, info.lng)
            : 100
          if (distEntreMun > 45) {
            errores.localidad =
              `La localidad "${localidadTexto}" corresponde al municipio de ${info.nombre}, no a ${munOficial.nombre}. Corrige la localidad o el municipio.`
          }
          break
        }
      }
    }
  }

  // 3. Validación mínima de dirección cuando se envía con solo símbolos/abreviación vacía
  if (direccionTexto && direccionTexto.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜ]/g, '').length < 3) {
    errores.direccion = 'Ingresa una dirección o referencia descriptiva de al menos 3 caracteres alfanuméricos.'
  }

  // 4. Validación espacial del marcador contra límites INEGI de Oaxaca y municipio
  const tieneCoordenadas =
    ubicacion_confirmada === undefined
      ? latitud !== null && latitud !== undefined && latitud !== '' &&
        longitud !== null && longitud !== undefined && longitud !== ''
      : Boolean(ubicacion_confirmada) &&
        latitud !== null && latitud !== undefined &&
        longitud !== null && longitud !== undefined

  if (tieneCoordenadas) {
    const lat = Number(latitud)
    const lng = Number(longitud)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      errores.ubicacion = 'Indica una latitud y una longitud válidas en el mapa.'
    } else if (!puntoEnTerritorioOaxaca(lat, lng)) {
      errores.ubicacion =
        'El marcador del mapa cae fuera de los límites geoestadísticos del estado de Oaxaca. Corrige la ubicación en el mapa.'
    } else if (munOficial) {
      if (munRef) {
        const distKm = Math.round(distanciaGeodesicaKm(lat, lng, munRef.lat, munRef.lng) * 10) / 10
        distanciaMunicipioKm = distKm
        if (distKm > munRef.radio_km) {
          const otroPin = detectarMunicipioPorCoordenadas(lat, lng, munOficial.cvegeo)
          municipioDetectadoPin = otroPin?.nombre || null
          errores.ubicacion = otroPin
            ? `El marcador del mapa cae en ${otroPin.nombre} (a ${Math.round(distKm)} km de ${munOficial.nombre}). Corrige el marcador en el mapa o cambia el municipio seleccionado.`
            : `El marcador del mapa está a ${Math.round(distKm)} km de ${munOficial.nombre}, fuera de su límite territorial estimado. Corrige el marcador en el mapa o el municipio seleccionado.`
        }
      } else {
        const nucleoAjeno = detectarNucleoUrbanoAjeno(lat, lng, munOficial.cvegeo)
        if (nucleoAjeno) {
          municipioDetectadoPin = nucleoAjeno.nombre
          errores.ubicacion =
            `El marcador del mapa se ubica en la zona urbana de ${nucleoAjeno.nombre}, lo cual no coincide con el municipio ${munOficial.nombre}. Mueve el marcador a la localidad correcta o cambia el municipio seleccionado.`
        }
      }
    }
  }

  const coherente = Object.keys(errores).length === 0
  if (!coherente) {
    return {
      coherente: false,
      bloqueante: true,
      nivel_verificacion: 'inconsistencia_comprobada',
      explicacion:
        'Se detectó una inconsistencia geográfica comprobada entre los datos de dirección y el marcador del mapa. Revisa el campo señalado.',
      errores,
      advertencia: null,
      municipio_detectado_pin: municipioDetectadoPin,
      municipio_detectado_cp: municipioDetectadoCp,
      distancia_municipio_km: distanciaMunicipioKm,
    }
  }

  if (!munOficial || !tieneCoordenadas) {
    return {
      coherente: true,
      bloqueante: false,
      nivel_verificacion: 'parcial_sin_pin',
      explicacion: munOficial
        ? `Se validó el municipio oficial (${munOficial.nombre})${cpTexto ? ` y el C.P. ${cpTexto}` : ''}. Confirma el marcador en el mapa para completar la verificación espacial.`
        : 'Selecciona un municipio oficial y confirma el marcador en el mapa para verificar la coherencia geográfica.',
      errores: {},
      advertencia: null,
      municipio_detectado_pin: null,
      municipio_detectado_cp: null,
      distancia_municipio_km: null,
    }
  }

  if (!munRef) {
    const advertencia =
      `Verificación parcial por cobertura rural: se comprobó que ${munOficial.nombre} pertenece al catálogo oficial INEGI` +
      `${cpTexto ? `, que el C.P. ${cpTexto} está dentro del rango SEPOMEX de Oaxaca` : ''}` +
      ' y que el marcador se ubica dentro de los límites estatales de Oaxaca, sin contradecir cabeceras urbanas distantes. No se cuenta con delimitación fina de colonia o agencia para este municipio.'
    return {
      coherente: true,
      bloqueante: false,
      nivel_verificacion: 'parcial_rural',
      explicacion: advertencia,
      errores: {},
      advertencia,
      municipio_detectado_pin: null,
      municipio_detectado_cp: null,
      distancia_municipio_km: null,
    }
  }

  return {
    coherente: true,
    bloqueante: false,
    nivel_verificacion: 'completo',
    explicacion:
      `Verificación geográfica completa: municipio oficial (${munOficial.nombre})` +
      `${cpTexto ? `, C.P. ${cpTexto} (SEPOMEX)` : ''}` +
      ' y marcador en el mapa coinciden dentro del área municipal (INEGI / PostGIS).',
    errores: {},
    advertencia: null,
    municipio_detectado_pin: null,
    municipio_detectado_cp: null,
    distancia_municipio_km: distanciaMunicipioKm,
  }
}

export { referencia as referenciaGeograficaOaxaca }
