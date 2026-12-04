const { evaluarCoherenciaUbicacion, validarCoordenadas } = require("./ubicacion");
const { validarMunicipioEntrada } = require("../frontend/src/utils/municipios.mjs");
const { ETIQUETAS_MODALIDAD } = require("../frontend/src/utils/servicios.mjs");
const { REGLAS_CLINICA, REGLAS_SERVICIO } = require("./datosClinica");
const { validarEnlacesInformacion } = require("./enlacesInformacion");
const { esUuid } = require("./validacionesCitas");

const ETIQUETAS_TIPO = {
  publica: "Institución pública",
  privada: "Clínica privada",
  ong: "Organización social (ONG)",
  otra: "Otra institución",
};

const ETIQUETAS_AREA = {
  its: "Detección de ITS",
  ile: "Interrupción Legal del Embarazo (ILE)",
};

const TIPOS_INSTITUCION = new Set(Object.keys(ETIQUETAS_TIPO));

function normalizarTexto(valor) {
  if (typeof valor !== "string") return "";
  return valor.trim().replace(/\s+/g, " ");
}

function normalizarCoord(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = Number(valor);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Calcula y valida en el servidor los cambios reales que requieren revisión
 * administrativa comparando la ficha aprobada en BD contra lo solicitado.
 */
function calcularCambiosRevisionServidor(fichaActual, body) {
  const errores = {};
  const cambios = [];
  const datosAnteriores = {};
  const datosNuevos = {};

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { errores: { cuerpo: "Envía los datos a actualizar." }, cambios, datosAnteriores, datosNuevos };
  }

  const clinica = fichaActual.clinica || {};
  const tiene = (campo) => Object.hasOwn(body, campo);
  const registrar = (campo, etiqueta, anterior, nuevo, mostrar = v =>
    v === null || v === undefined || v === "" ? "No especificado" : typeof v === "boolean" ? (v ? "Sí" : "No") : String(v)) => {
    if (JSON.stringify(anterior) === JSON.stringify(nuevo)) return false;
    cambios.push({ campo, etiqueta, valor_anterior: mostrar(anterior), valor_nuevo: mostrar(nuevo) });
    return true;
  };
  const permitidos = new Set(["motivo", "nombre", "tipo_institucion", "municipio", "municipio_clave",
    "localidad", "codigo_postal", "direccion", "latitud", "longitud", "ubicacion_maps_url",
    "telefono", "correo_contacto", "sitio_web", "descripcion", "areas_servicio", "servicios",
    "enlaces_informacion", "documentos_ids"]);
  for (const campo of Object.keys(body)) {
    if (!permitidos.has(campo)) errores[campo] = "Este campo no forma parte de una solicitud de actualización.";
  }

  const revisarCampoTexto = (campo, etiqueta, max, validar, msgError, formateador = (v) => v || "No especificado") => {
    if (!tiene(campo)) return;
    const raw = body[campo];
    if (raw !== null && raw !== undefined && typeof raw !== "string") {
      errores[campo] = "Debe ser texto.";
      return;
    }
    const nuevo = normalizarTexto(raw || "");
    if (nuevo.includes("\0")) {
      errores[campo] = "El texto contiene caracteres no válidos."; return;
    }
    if (nuevo && nuevo.length > max) {
      errores[campo] = `No puede superar los ${max} caracteres.`;
      return;
    }
    if (nuevo && validar && !validar(nuevo)) {
      errores[campo] = msgError;
      return;
    }
    const anterior = normalizarTexto(clinica[campo] || "");
    if (anterior !== nuevo) {
      cambios.push({
        campo,
        etiqueta,
        valor_anterior: formateador(anterior),
        valor_nuevo: formateador(nuevo),
      });
      datosAnteriores[campo] = anterior || null;
      datosNuevos[campo] = nuevo || null;
    }
  };

  if (tiene("nombre")) {
    if (body.nombre !== null && body.nombre !== undefined && typeof body.nombre !== "string") {
      errores.nombre = "Debe ser texto.";
    } else {
      const nuevoNombre = normalizarTexto(body.nombre || "");
      if (!nuevoNombre) {
        errores.nombre = "El nombre institucional es obligatorio.";
      } else {
        revisarCampoTexto("nombre", "Nombre institucional", 255);
      }
    }
  }

  revisarCampoTexto(
    "tipo_institucion",
    "Tipo de institución",
    30,
    (v) => TIPOS_INSTITUCION.has(v),
    "Selecciona un tipo de institución válido.",
    (v) => ETIQUETAS_TIPO[v] || v || "No especificado"
  );
  const municipio = validarMunicipioEntrada(body);
  if (municipio.error) errores.municipio = municipio.error;
  else if (municipio.municipio) {
    body = { ...body, municipio: municipio.municipio };
    revisarCampoTexto("municipio", "Municipio", 100);
    if (municipio.municipio_clave !== clinica.municipio_clave) {
      if (!datosNuevos.municipio) {
        cambios.push({ campo: "municipio_clave", etiqueta: "Clave de municipio INEGI",
          valor_anterior: clinica.municipio_clave || "Sin clave", valor_nuevo: municipio.municipio_clave });
      }
      datosAnteriores.municipio_clave = clinica.municipio_clave || null;
      datosNuevos.municipio_clave = municipio.municipio_clave;
      datosNuevos.municipio = municipio.municipio;
    }
  }
  revisarCampoTexto("codigo_postal", "Código postal", 5, (v) => /^\d{5}$/.test(v), "El código postal debe tener 5 dígitos.");
  revisarCampoTexto("direccion", "Dirección", 500);
  revisarCampoTexto("localidad", "Localidad", 100);
  const esUrl = valor => {
    try {
      const url = new URL(valor);
      return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  };
  revisarCampoTexto("ubicacion_maps_url", "Enlace de Google Maps", 1000, esUrl,
    "El enlace debe ser una URL http:// o https:// válida, sin credenciales.");
  const etiquetasContacto = { telefono: "Teléfono público", correo_contacto: "Correo público",
    sitio_web: "Sitio web", descripcion: "Descripción de la clínica" };
  for (const [campo, regla] of Object.entries(REGLAS_CLINICA)) {
    if (!tiene(campo)) continue;
    const validado = regla(body[campo]);
    if (validado.error) { errores[campo] = validado.error; continue; }
    if (typeof validado.valor === "string" && validado.valor.includes("\0")) {
      errores[campo] = "El texto contiene caracteres no válidos."; continue;
    }
    if (campo === "sitio_web" && validado.valor && !esUrl(validado.valor)) {
      errores[campo] = "El sitio web no puede contener credenciales."; continue;
    }
    const base = regla(clinica[campo] ?? null);
    const anterior = base.error ? clinica[campo] ?? null : base.valor;
    if (registrar(campo, etiquetasContacto[campo], anterior, validado.valor)) {
      datosAnteriores[campo] = anterior;
      datosNuevos[campo] = validado.valor;
    }
  }

  let ubicacionSolicitada = null;
  if (tiene("latitud") || tiene("longitud")) {
    if (!tiene("latitud") || !tiene("longitud")) {
      errores.ubicacion = "Envía latitud y longitud juntas.";
    } else {
      const coords = validarCoordenadas(body.latitud, body.longitud);
      if (coords.error) {
        errores.ubicacion = coords.error;
      } else {
        const latBase = normalizarCoord(clinica.latitud);
        const lngBase = normalizarCoord(clinica.longitud);
        if (latBase !== coords.latitud || lngBase !== coords.longitud) {
          ubicacionSolicitada = coords;
          cambios.push({
            campo: "ubicacion",
            etiqueta: "Ubicación geográfica (coordenadas)",
            valor_anterior: latBase !== null && lngBase !== null ? `${latBase.toFixed(6)}, ${lngBase.toFixed(6)}` : "Sin ubicación previa",
            valor_nuevo: `${coords.latitud.toFixed(6)}, ${coords.longitud.toFixed(6)}`,
          });
          datosAnteriores.ubicacion = latBase !== null && lngBase !== null ? { latitud: latBase, longitud: lngBase } : null;
          datosNuevos.ubicacion = coords;
        }
      }
    }
  }

  if (tiene("areas_servicio")) {
    if (!Array.isArray(body.areas_servicio) || body.areas_servicio.length === 0 ||
        body.areas_servicio.some((c) => typeof c !== "string" || !Object.hasOwn(ETIQUETAS_AREA, c))) {
      errores.areas_servicio = "Selecciona al menos un área válida (ITS o ILE).";
    } else {
      const nuevasAreas = [...new Set(body.areas_servicio)].sort();
      const actualesAreas = [...new Set((fichaActual.servicios || []).map((s) => String(s.categoria || "").trim().toLowerCase()).filter((c) => Object.hasOwn(ETIQUETAS_AREA, c)))].sort();
      const areasAgregadas = nuevasAreas.filter((c) => !actualesAreas.includes(c));
      if (areasAgregadas.length > 0) {
        const listaServicios = Array.isArray(body.servicios) ? body.servicios : [];
        const faltaDetalle = areasAgregadas.some((cat) => {
          const item = listaServicios.find((s) => s && typeof s === "object" && s.categoria === cat);
          return !item || typeof item.detalle_servicio !== "string" || !item.detalle_servicio.trim();
        });
        if (faltaDetalle) {
          errores.servicios = "Describe el servicio del área nueva antes de solicitar su aprobación.";
        }
      }
      if (!errores.servicios && JSON.stringify(actualesAreas) !== JSON.stringify(nuevasAreas)) {
        cambios.push({
          campo: "areas_servicio",
          etiqueta: "Áreas de atención (ITS / ILE)",
          valor_anterior: actualesAreas.map((c) => ETIQUETAS_AREA[c]).join(", ") || "Sin áreas",
          valor_nuevo: nuevasAreas.map((c) => ETIQUETAS_AREA[c]).join(", "),
        });
        datosAnteriores.areas_servicio = actualesAreas;
        datosNuevos.areas_servicio = nuevasAreas;
      }
    }
  }

  if (tiene("servicios")) {
    if (!Array.isArray(body.servicios) || body.servicios.length > 2) {
      errores.servicios = "Envía los datos de ITS e ILE como una lista.";
    } else {
      const vistos = new Set();
      const anteriores = [], nuevos = [];
      const etiquetas = { detalle_servicio: "Detalle del servicio", requisitos: "Requisitos para acudir",
        modalidad_atencion: "Modalidad de atención", requiere_cita: "Requiere cita previa" };
      for (const item of body.servicios) {
        if (!item || typeof item !== "object" || Array.isArray(item) ||
            typeof item.categoria !== "string" || !Object.hasOwn(ETIQUETAS_AREA, item.categoria) || vistos.has(item.categoria)) {
          errores.servicios = "No repitas áreas y selecciona únicamente ITS o ILE."; continue;
        }
        vistos.add(item.categoria);
        const actual = (fichaActual.servicios || []).find(s =>
          String(s.categoria).toLowerCase() === item.categoria &&
          (!item.id_servicio || s.id_servicio === item.id_servicio));
        const areasSolicitadas = Array.isArray(body.areas_servicio) ? body.areas_servicio : [];
        if ((item.id_servicio && (!esUuid(item.id_servicio) || !actual)) ||
            (!actual && !areasSolicitadas.includes(item.categoria))) {
          errores.servicios = "El servicio no pertenece a tu clínica ni al área solicitada."; continue;
        }
        if (Array.isArray(body.areas_servicio) && !body.areas_servicio.includes(item.categoria)) {
          errores.servicios = "No envíes datos de un área que estás retirando."; continue;
        }
        const cambiosAnteriores = {};
        const cambiosNuevos = actual ? {} : {
          detalle_servicio: null, requisitos: null, modalidad_atencion: null, requiere_cita: true,
        };
        for (const campo of Object.keys(item)) {
          if (["categoria", "id_servicio"].includes(campo)) continue;
          const regla = REGLAS_SERVICIO[campo];
          if (!regla || !Object.hasOwn(REGLAS_SERVICIO, campo)) {
            errores.servicios = "Campo de servicio no permitido."; continue;
          }
          const validado = regla(item[campo]);
          if (validado.error || (typeof validado.valor === "string" && validado.valor.includes("\0"))) {
            errores.servicios = validado.error || "El texto contiene caracteres no válidos."; continue;
          }
          const valorBase = actual?.[campo] ?? (campo === "requiere_cita" ? true : null);
          const base = regla(valorBase);
          const anterior = base.error ? valorBase : base.valor;
          const mostrarServicio = campo === "modalidad_atencion"
            ? (v) => ETIQUETAS_MODALIDAD[v] || "No registrada"
            : undefined;
          if (registrar(`${campo}_${item.categoria}`, `${etiquetas[campo]} · ${ETIQUETAS_AREA[item.categoria]}`,
            anterior, validado.valor, mostrarServicio)) {
            cambiosAnteriores[campo] = anterior;
            cambiosNuevos[campo] = validado.valor;
          }
        }
        if (!actual && (!item.detalle_servicio || !String(item.detalle_servicio).trim())) {
          errores.servicios = "Describe el servicio del área nueva antes de solicitar su aprobación.";
        }
        if (Object.keys(cambiosNuevos).length) {
          anteriores.push({ categoria: item.categoria, id_servicio: actual?.id_servicio || null, cambios: cambiosAnteriores });
          nuevos.push({ categoria: item.categoria, id_servicio: actual?.id_servicio || null, cambios: cambiosNuevos });
        }
      }
      if (nuevos.length) {
        datosAnteriores.servicios = anteriores;
        datosNuevos.servicios = nuevos;
      }
    }
  }

  if (tiene("enlaces_informacion")) {
    const validado = validarEnlacesInformacion({ enlaces: body.enlaces_informacion });
    if (validado.error) errores.enlaces_informacion = validado.error;
    else {
      const anteriores = Array.isArray(clinica.enlaces_informacion) ? clinica.enlaces_informacion : [];
      const mostrar = lista => lista.length ? lista.map(e => `${e.titulo}: ${e.url}`).join("\n") : "Sin fuentes";
      if (registrar("enlaces_informacion", "Fuentes de información", anteriores, validado.enlaces, mostrar)) {
        datosAnteriores.enlaces_informacion = anteriores;
        datosNuevos.enlaces_informacion = validado.enlaces;
      }
    }
  }

  if (tiene("documentos_ids")) {
    const ids = body.documentos_ids;
    const disponibles = [...(fichaActual.documentos || []), ...(fichaActual.documentos_borrador || [])];
    if (!Array.isArray(ids) || !ids.length || ids.length > 5 || new Set(ids).size !== ids.length ||
        ids.some(id => !esUuid(id) || !disponibles.some(d => d.id_documento === id))) {
      errores.documentos_ids = "Selecciona entre 1 y 5 documentos propios, sin repetirlos.";
    } else {
      const anteriores = (fichaActual.documentos || []).map(d => d.id_documento).sort();
      const nuevos = [...ids].sort();
      const mostrar = lista => lista.length ? lista.map(id =>
        disponibles.find(d => d.id_documento === id)?.nombre_original || id).join("\n") : "Sin documentos";
      if (registrar("documentos_ids", "Documentos de respaldo", anteriores, nuevos, mostrar)) {
        datosAnteriores.documentos_ids = anteriores;
        datosNuevos.documentos_ids = nuevos;
      }
    }
  }

  const tocoUbicacion = ["municipio", "municipio_clave", "codigo_postal", "localidad", "direccion", "latitud", "longitud"]
    .some((campo) => tiene(campo));
  let verificacionUbicacion = null;
  if (tocoUbicacion) {
    const estadoUbicacion = {
      municipio: Object.hasOwn(datosNuevos, "municipio") ? datosNuevos.municipio : clinica.municipio,
      municipio_clave: Object.hasOwn(datosNuevos, "municipio_clave")
        ? datosNuevos.municipio_clave
        : (municipio.municipio_clave || clinica.municipio_clave),
      codigo_postal: Object.hasOwn(datosNuevos, "codigo_postal") ? datosNuevos.codigo_postal : clinica.codigo_postal,
      localidad: Object.hasOwn(datosNuevos, "localidad") ? datosNuevos.localidad : clinica.localidad,
      direccion: Object.hasOwn(datosNuevos, "direccion") ? datosNuevos.direccion : clinica.direccion,
      latitud: ubicacionSolicitada ? ubicacionSolicitada.latitud : clinica.latitud,
      longitud: ubicacionSolicitada ? ubicacionSolicitada.longitud : clinica.longitud,
    };
    verificacionUbicacion = evaluarCoherenciaUbicacion(estadoUbicacion);
    if (!verificacionUbicacion.coherente) {
      for (const [campo, mensaje] of Object.entries(verificacionUbicacion.errores)) {
        if (!errores[campo]) errores[campo] = mensaje;
      }
    }
  }

  return {
    errores,
    cambios,
    datosAnteriores,
    datosNuevos,
    ubicacionSolicitada,
    verificacionUbicacion,
  };
}

module.exports = {
  calcularCambiosRevisionServidor,
  ETIQUETAS_AREA,
};
