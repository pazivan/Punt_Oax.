/**
 * Estado operativo de una clínica.
 *
 * La ficha y el perfil siguen disponibles para cualquier clínica autenticada,
 * pero las funciones de operación (citas, agenda y edición de datos publicados)
 * solo se habilitan cuando la clínica fue aprobada por administración.
 */

const ESTADOS_OPERATIVOS = ["aprobada"];

function esEstadoOperativo(estado) {
  return ESTADOS_OPERATIVOS.includes(estado);
}

async function consultarEstadoClinica(db, idClinica) {
  const { rows } = await db.query(
    "SELECT estado_publicacion FROM clinicas WHERE id_clinica = $1",
    [idClinica]
  );
  return rows[0]?.estado_publicacion || null;
}

async function clinicaOperativa(db, idClinica) {
  return esEstadoOperativo(await consultarEstadoClinica(db, idClinica));
}

function respuestaNoAprobada(estado) {
  return {
    error: "Tu clínica aún no está aprobada. Completa y envía tu postulación para habilitar esta función.",
    codigo: "CLINICA_NO_APROBADA",
    estado_publicacion: estado,
  };
}

function requerirClinicaAprobada({ pool } = {}) {
  return async (req, res, next) => {
    if (req.usuario?.rol !== "clinica") return next();
    try {
      const estado = typeof pool?.query === "function"
        ? await consultarEstadoClinica(pool, req.usuario.id)
        : req.usuario.estado_publicacion;
      if (!estado) {
        return res.status(404).json({ error: "No se encontró tu clínica." });
      }
      if (!esEstadoOperativo(estado)) {
        return res.status(403).json(respuestaNoAprobada(estado));
      }
      return next();
    } catch {
      return res.status(503).json({
        error: "No se pudo verificar el estado de tu clínica.",
        codigo: "ERROR_TEMPORAL_SERVIDOR",
      });
    }
  };
}

module.exports = {
  ESTADOS_OPERATIVOS,
  esEstadoOperativo,
  consultarEstadoClinica,
  clinicaOperativa,
  respuestaNoAprobada,
  requerirClinicaAprobada,
};
