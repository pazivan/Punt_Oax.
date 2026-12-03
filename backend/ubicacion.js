/**
 * Validación compartida de coordenadas geográficas y coherencia de ubicación
 * (INEGI + SEPOMEX + PostGIS).
 *
 * PostGIS almacena el punto como GEOGRAPHY(Point, 4326): longitud primero,
 * latitud después.
 */

const {
  distanciaGeodesicaKm,
  evaluarCoherenciaUbicacion,
  puntoEnTerritorioOaxaca,
} = require("../frontend/src/utils/coherenciaUbicacion.mjs");

const LATITUD_MIN = -90;
const LATITUD_MAX = 90;
const LONGITUD_MIN = -180;
const LONGITUD_MAX = 180;

function aNumero(valor) {
  if (typeof valor === "number") return valor;
  if (typeof valor === "string" && valor.trim()) return Number(valor);
  return Number.NaN;
}

function validarCoordenadas(latitud, longitud) {
  const lat = aNumero(latitud);
  const lng = aNumero(longitud);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { error: "Indica una latitud y una longitud válidas." };
  }
  if (lat < LATITUD_MIN || lat > LATITUD_MAX) {
    return { error: "La latitud debe estar entre -90 y 90." };
  }
  if (lng < LONGITUD_MIN || lng > LONGITUD_MAX) {
    return { error: "La longitud debe estar entre -180 y 180." };
  }

  // Seis decimales equivalen a una precisión de aproximadamente 11 cm.
  return {
    latitud: Math.round(lat * 1e6) / 1e6,
    longitud: Math.round(lng * 1e6) / 1e6,
  };
}

/**
 * Ejecuta la validación determinista (INEGI + SEPOMEX + límites estatales) y,
 * cuando hay conexión PostgreSQL/PostGIS con referencia espacial cargada,
 * contrasta la distancia esferoidal exacta con ST_Distance.
 */
async function validarCoherenciaUbicacionServidor(datos = {}, db = null) {
  const base = evaluarCoherenciaUbicacion(datos);
  if (!base.coherente || !db || typeof db.query !== "function") {
    return base;
  }

  const tieneCoords =
    datos.latitud !== null && datos.latitud !== undefined && datos.latitud !== "" &&
    datos.longitud !== null && datos.longitud !== undefined && datos.longitud !== "";
  const clave = typeof datos.municipio_clave === "string" ? datos.municipio_clave.trim() : "";

  if (!tieneCoords || !/^20\d{3}$/.test(clave)) {
    return base;
  }

  try {
    const { rows } = await db.query(
      `SELECT m.nombre,
              m.radio_km::float8 AS radio_km,
              ROUND((ST_Distance(
                m.ubicacion_ref,
                ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
              ) / 1000.0)::numeric, 1)::float8 AS distancia_km
       FROM municipios m
       WHERE m.cvegeo = $3 AND m.ubicacion_ref IS NOT NULL`,
      [Number(datos.longitud), Number(datos.latitud), clave]
    );
    const fila = rows?.[0];
    if (fila && Number.isFinite(fila.distancia_km) && Number.isFinite(fila.radio_km)) {
      if (fila.distancia_km > fila.radio_km) {
        return {
          ...base,
          coherente: false,
          bloqueante: true,
          nivel_verificacion: "inconsistencia_comprobada",
          distancia_municipio_km: fila.distancia_km,
          errores: {
            ...base.errores,
            ubicacion:
              `El marcador del mapa está a ${Math.round(fila.distancia_km)} km de ${fila.nombre} según PostGIS, fuera de su límite territorial estimado. Corrige el marcador en el mapa o el municipio seleccionado.`,
          },
        };
      }
      return {
        ...base,
        distancia_municipio_km: fila.distancia_km,
      };
    }
  } catch {
    // Si la migración espacial aún no está aplicada o es un mock de prueba, se conserva el resultado determinista.
  }

  return base;
}

module.exports = {
  LATITUD_MIN,
  LATITUD_MAX,
  LONGITUD_MIN,
  LONGITUD_MAX,
  validarCoordenadas,
  distanciaGeodesicaKm,
  puntoEnTerritorioOaxaca,
  evaluarCoherenciaUbicacion,
  validarCoherenciaUbicacionServidor,
};
