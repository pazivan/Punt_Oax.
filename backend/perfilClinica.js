/**
 * Perfil / Datos de la cuenta de una clínica (Seguridad y control de edición).
 *
 * Reglas de negocio:
 * 1. Durante la etapa de postulación (cualquier estado distinto de 'aprobada':
 *    borrador, pendiente, rechazada o suspendida), la clínica NO tiene acceso
 *    al apartado de Perfil / Datos de la cuenta (403 CLINICA_EN_POSTULACION).
 * 2. Una vez aprobada, la clínica puede consultar su perfil, pero el nombre de
 *    la clínica y todos los campos sujetos a revisión administrativa (definidos
 *    en comparacionFicha.js) son estrictamente de solo lectura en este apartado.
 * 3. Cualquier intento de actualización directa sobre el perfil que incluya el
 *    nombre de la clínica u otro campo sujeto a revisión es rechazado (403),
 *    obligando a usar POST /api/clinicas/mi-ficha/solicitud-actualizacion.
 */

const { esEstadoOperativo } = require("./clinicasEstado");

const CAMPOS_REVISION_CLINICA = Object.freeze([
  "nombre",
  "tipo_institucion",
  "municipio",
  "municipio_clave",
  "localidad",
  "codigo_postal",
  "direccion",
  "latitud",
  "longitud",
  "ubicacion",
  "ubicacion_maps_url",
  "telefono",
  "correo_contacto",
  "sitio_web",
  "descripcion",
  "areas_servicio",
  "servicios",
  "enlaces_informacion",
  "documentos_ids",
]);

const CAMPOS_SISTEMA_CLINICA = Object.freeze([
  "id_clinica",
  "correo",
  "correo_acceso",
  "estado_publicacion",
  "verificacion_datos",
  "situacion_ubicacion",
]);

const SET_CAMPOS_BLOQUEADOS = new Set([
  ...CAMPOS_REVISION_CLINICA,
  ...CAMPOS_SISTEMA_CLINICA,
]);

const CAMPOS_EDITABLES_DIRECTOS = Object.freeze(["password", "horarios"]);

const respuesta = (status, body) => ({ status, body });

function respuestaPerfilBloqueadoPostulacion(estado) {
  return {
    error:
      "El apartado de Perfil / Datos de la cuenta no está disponible mientras tu clínica se encuentra en proceso de postulación o sin aprobación activa.",
    codigo: "CLINICA_EN_POSTULACION",
    estado_publicacion: estado || null,
  };
}

function detectarCamposProtegidosEnBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  return Object.keys(body).filter((campo) => SET_CAMPOS_BLOQUEADOS.has(campo));
}

async function consultarPerfilClinica(db, idClinica) {
  const { rows } = await db.query(
    `SELECT id_clinica, correo_acceso, nombre, estado_publicacion,
            tipo_institucion, municipio, municipio_clave, localidad,
            codigo_postal, direccion, ubicacion_maps_url,
            telefono, correo_contacto, sitio_web, descripcion
     FROM clinicas
     WHERE id_clinica = $1`,
    [idClinica]
  );
  const clinica = rows[0];
  if (!clinica) {
    return respuesta(404, { error: "No se encontró la cuenta de tu clínica." });
  }
  if (!esEstadoOperativo(clinica.estado_publicacion)) {
    return respuesta(403, respuestaPerfilBloqueadoPostulacion(clinica.estado_publicacion));
  }

  return respuesta(200, {
    clinica,
    campos_solo_lectura: [...CAMPOS_SISTEMA_CLINICA, ...CAMPOS_REVISION_CLINICA],
    campos_editables_directos: [...CAMPOS_EDITABLES_DIRECTOS],
  });
}

async function rechazarActualizacionDirectaPerfilClinica(db, idClinica, body) {
  const { rows } = await db.query(
    "SELECT estado_publicacion FROM clinicas WHERE id_clinica = $1",
    [idClinica]
  );
  const clinica = rows[0];
  if (!clinica) {
    return respuesta(404, { error: "No se encontró la cuenta de tu clínica." });
  }
  if (!esEstadoOperativo(clinica.estado_publicacion)) {
    return respuesta(403, respuestaPerfilBloqueadoPostulacion(clinica.estado_publicacion));
  }

  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length === 0) {
    return respuesta(400, { error: "No enviaste ningún dato válido para actualizar." });
  }

  const camposProtegidos = detectarCamposProtegidosEnBody(body);
  if (camposProtegidos.length > 0) {
    return respuesta(403, {
      codigo: "REQUIERE_REVISION",
      error:
        "El nombre de la clínica y los datos sujetos a validación administrativa son de solo lectura en el perfil. Solicita una actualización para revisión del administrador.",
      campos_bloqueados: camposProtegidos,
    });
  }

  return respuesta(403, {
    codigo: "MODIFICACION_DIRECTA_NO_PERMITIDA",
    error:
      "Los datos de la clínica no pueden modificarse directamente desde este endpoint. Usa el cambio de contraseña para tu acceso, la gestión de horarios o envía una solicitud de actualización.",
  });
}

function registrarRutasPerfilClinica(app, { pool, autenticarToken, requerirRol }) {
  const soloClinica = [autenticarToken, requerirRol(["clinica"])];

  const manejar = (etiqueta, accion) => async (req, res) => {
    try {
      const { status, body } = await accion(req);
      return res.status(status).json(body);
    } catch (error) {
      console.error(`Error al ${etiqueta}:`, error.message);
      return res.status(500).json({ error: `No se pudo ${etiqueta}.` });
    }
  };

  app.get(
    "/api/clinicas/mi-perfil",
    ...soloClinica,
    manejar("consultar el perfil de tu clínica", (req) =>
      consultarPerfilClinica(pool, req.usuario.id)
    )
  );

  app.patch(
    "/api/clinicas/mi-perfil",
    ...soloClinica,
    manejar("actualizar el perfil de tu clínica", (req) =>
      rechazarActualizacionDirectaPerfilClinica(pool, req.usuario.id, req.body)
    )
  );

  app.put(
    "/api/clinicas/mi-perfil",
    ...soloClinica,
    manejar("actualizar el perfil de tu clínica", (req) =>
      rechazarActualizacionDirectaPerfilClinica(pool, req.usuario.id, req.body)
    )
  );
}

module.exports = {
  CAMPOS_REVISION_CLINICA,
  CAMPOS_SISTEMA_CLINICA,
  CAMPOS_EDITABLES_DIRECTOS,
  respuestaPerfilBloqueadoPostulacion,
  detectarCamposProtegidosEnBody,
  consultarPerfilClinica,
  rechazarActualizacionDirectaPerfilClinica,
  registrarRutasPerfilClinica,
};
