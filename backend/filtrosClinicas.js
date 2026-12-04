const { validarMunicipioEntrada } = require("../frontend/src/utils/municipios.mjs");

const MODALIDADES_CANONICAS = new Set(["gratuita", "de_pago", "mixta"]);
const TIPOS_INSTITUCION_CANONICOS = new Set(["publica", "privada", "ong", "otra"]);
const HORARIOS_PERMITIDOS = new Set(["24-horas", "fines-semana", "lunes-viernes"]);

function construirCondicionesFiltroClinicas(query = {}) {
  const {
    nombre,
    municipio,
    municipio_clave,
    servicios,
    modalidad_atencion,
    tipo_institucion,
    horario,
  } = query;

  if (
    Array.isArray(nombre) ||
    Array.isArray(municipio) ||
    Array.isArray(municipio_clave) ||
    Array.isArray(servicios) ||
    Array.isArray(modalidad_atencion) ||
    Array.isArray(tipo_institucion) ||
    Array.isArray(horario)
  ) {
    return {
      error: "Los parámetros de filtrado deben enviarse una sola vez.",
    };
  }

  const condiciones = ["c.estado_publicacion = 'aprobada'"];
  const valores = [];

  if (typeof nombre === "string" && nombre.trim()) {
    valores.push(`%${nombre.trim()}%`);
    condiciones.push(
      `(c.nombre ILIKE $${valores.length} OR COALESCE(to_jsonb(c)->>'codigo_referencia', '') ILIKE $${valores.length} OR c.id_clinica::text ILIKE $${valores.length})`
    );
  }

  if (municipio_clave !== undefined || (typeof municipio === "string" && municipio.trim())) {
    const entrada = {
      ...(municipio_clave !== undefined ? { municipio_clave } : {}),
      ...(municipio ? { municipio } : {}),
    };
    const validado = validarMunicipioEntrada(entrada);
    if (validado.error) return { error: validado.error };
    valores.push(validado.municipio_clave);
    condiciones.push(`c.municipio_clave = $${valores.length}`);
  }

  let modalidadObjetivo = null;
  if (typeof modalidad_atencion === "string" && modalidad_atencion.trim()) {
    const modLimpia = modalidad_atencion.trim().toLowerCase();
    if (modLimpia !== "todos" && modLimpia !== "todas") {
      if (!MODALIDADES_CANONICAS.has(modLimpia)) {
        return {
          error: "El parámetro modalidad_atencion debe ser gratuita, de_pago o mixta.",
        };
      }
      modalidadObjetivo = modLimpia;
    }
  }

  if (typeof tipo_institucion === "string" && tipo_institucion.trim()) {
    const tipoLimpio = tipo_institucion.trim().toLowerCase();
    if (tipoLimpio !== "todos" && tipoLimpio !== "todas") {
      if (!TIPOS_INSTITUCION_CANONICOS.has(tipoLimpio)) {
        return {
          error: "El parámetro tipo_institucion debe ser publica, privada, ong u otra.",
        };
      }
      valores.push(tipoLimpio);
      condiciones.push(`c.tipo_institucion = $${valores.length}`);
    }
  }

  if (typeof horario === "string" && horario.trim()) {
    const horarioLimpio = horario.trim().toLowerCase();
    if (horarioLimpio !== "todos") {
      if (!HORARIOS_PERMITIDOS.has(horarioLimpio)) {
        return {
          error: "El parámetro horario debe ser 24-horas, fines-semana o lunes-viernes.",
        };
      }
      if (horarioLimpio === "24-horas") {
        condiciones.push(`
          EXISTS (
            SELECT 1 FROM horarios_atencion h
            WHERE h.id_clinica = c.id_clinica AND h.es_24_horas = TRUE
          )
        `);
      } else if (horarioLimpio === "fines-semana") {
        condiciones.push(`
          EXISTS (
            SELECT 1 FROM horarios_atencion h
            WHERE h.id_clinica = c.id_clinica AND h.dia_semana IN (0, 6)
          )
        `);
      } else {
        condiciones.push(`
          EXISTS (
            SELECT 1 FROM horarios_atencion h
            WHERE h.id_clinica = c.id_clinica AND h.dia_semana BETWEEN 1 AND 5
          )
        `);
      }
    }
  }

  let requiereAmbos = false;
  const solicitados = new Set();
  const tieneFiltroServicios = typeof servicios === "string" && servicios.trim().length > 0;

  if (tieneFiltroServicios) {
    const listaServicios = servicios
      .split(",")
      .map((servicio) => servicio.trim().toLowerCase())
      .filter(Boolean);

    if (listaServicios.length === 0) {
      return {
        error: "El parámetro servicios no contiene valores válidos.",
      };
    }

    for (const servicio of listaServicios) {
      if (servicio === "ambos") requiereAmbos = true;
      else if (servicio === "aborto" || servicio === "ile") solicitados.add("ile");
      else solicitados.add(servicio);
    }
  }

  const sqlCoincideCategoria = (idxParam) => `
    EXISTS (
      SELECT 1
      FROM unnest($${idxParam}::text[]) AS buscado
      WHERE LOWER(TRIM(COALESCE(s.categoria, ''))) = buscado
         OR LOWER(s.nombre) LIKE '%' || buscado || '%'
    )
  `;

  const agregarCondicionServicio = (categorias, modalidadRequerida = null) => {
    valores.push(categorias);
    const idxCat = valores.length;
    let clausulaModalidad = "";
    if (modalidadRequerida === "__conocida__") {
      clausulaModalidad = "AND (to_jsonb(cs)->>'modalidad_atencion') IN ('gratuita', 'de_pago', 'mixta')";
    } else if (modalidadRequerida) {
      valores.push(modalidadRequerida);
      clausulaModalidad = `AND (to_jsonb(cs)->>'modalidad_atencion') = $${valores.length}`;
    }

    condiciones.push(`
      EXISTS (
        SELECT 1
        FROM clinicas_servicios cs
        INNER JOIN servicios s
          ON s.id_servicio = cs.id_servicio
        WHERE cs.id_clinica = c.id_clinica
          AND cs.activo = TRUE
          AND s.activo = TRUE
          AND ${sqlCoincideCategoria(idxCat)}
          ${clausulaModalidad}
      )
    `);
  };

  if (tieneFiltroServicios) {
    if (requiereAmbos) {
      if (!modalidadObjetivo) {
        agregarCondicionServicio(["its"]);
        agregarCondicionServicio(["ile"]);
      } else if (modalidadObjetivo === "gratuita" || modalidadObjetivo === "de_pago") {
        agregarCondicionServicio(["its"], modalidadObjetivo);
        agregarCondicionServicio(["ile"], modalidadObjetivo);
        valores.push(["its", "ile"]);
        const idxAreas = valores.length;
        valores.push(modalidadObjetivo);
        const idxMod = valores.length;
        condiciones.push(`
          NOT EXISTS (
            SELECT 1
            FROM clinicas_servicios cs
            INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
            WHERE cs.id_clinica = c.id_clinica
              AND cs.activo = TRUE
              AND s.activo = TRUE
              AND ${sqlCoincideCategoria(idxAreas)}
              AND COALESCE(to_jsonb(cs)->>'modalidad_atencion', '') <> $${idxMod}
          )
        `);
      } else {
        agregarCondicionServicio(["its"], "__conocida__");
        agregarCondicionServicio(["ile"], "__conocida__");
        valores.push(["its", "ile"]);
        const idxAreas = valores.length;
        condiciones.push(`
          (
            EXISTS (
              SELECT 1
              FROM clinicas_servicios cs
              INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
              WHERE cs.id_clinica = c.id_clinica
                AND cs.activo = TRUE
                AND s.activo = TRUE
                AND ${sqlCoincideCategoria(idxAreas)}
                AND (to_jsonb(cs)->>'modalidad_atencion') = 'mixta'
            )
            OR (
              EXISTS (
                SELECT 1
                FROM clinicas_servicios cs
                INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
                WHERE cs.id_clinica = c.id_clinica
                  AND cs.activo = TRUE
                  AND s.activo = TRUE
                  AND ${sqlCoincideCategoria(idxAreas)}
                  AND (to_jsonb(cs)->>'modalidad_atencion') = 'gratuita'
              )
              AND EXISTS (
                SELECT 1
                FROM clinicas_servicios cs
                INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
                WHERE cs.id_clinica = c.id_clinica
                  AND cs.activo = TRUE
                  AND s.activo = TRUE
                  AND ${sqlCoincideCategoria(idxAreas)}
                  AND (to_jsonb(cs)->>'modalidad_atencion') = 'de_pago'
              )
            )
          )
        `);
      }
    } else if (solicitados.size > 0) {
      agregarCondicionServicio([...solicitados], modalidadObjetivo);
    }
  } else if (modalidadObjetivo) {
    if (modalidadObjetivo === "gratuita" || modalidadObjetivo === "de_pago") {
      valores.push(modalidadObjetivo);
      const idxMod = valores.length;
      condiciones.push(`
        EXISTS (
          SELECT 1
          FROM clinicas_servicios cs
          INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
          WHERE cs.id_clinica = c.id_clinica
            AND cs.activo = TRUE
            AND s.activo = TRUE
            AND (to_jsonb(cs)->>'modalidad_atencion') = $${idxMod}
        )
      `);
      condiciones.push(`
        NOT EXISTS (
          SELECT 1
          FROM clinicas_servicios cs
          INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
          WHERE cs.id_clinica = c.id_clinica
            AND cs.activo = TRUE
            AND s.activo = TRUE
            AND COALESCE(to_jsonb(cs)->>'modalidad_atencion', '') <> $${idxMod}
        )
      `);
    } else {
      condiciones.push(`
        (
          EXISTS (
            SELECT 1
            FROM clinicas_servicios cs
            INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
            WHERE cs.id_clinica = c.id_clinica
              AND cs.activo = TRUE
              AND s.activo = TRUE
              AND (to_jsonb(cs)->>'modalidad_atencion') = 'mixta'
          )
          OR (
            EXISTS (
              SELECT 1
              FROM clinicas_servicios cs
              INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
              WHERE cs.id_clinica = c.id_clinica
                AND cs.activo = TRUE
                AND s.activo = TRUE
                AND (to_jsonb(cs)->>'modalidad_atencion') = 'gratuita'
            )
            AND EXISTS (
              SELECT 1
              FROM clinicas_servicios cs
              INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
              WHERE cs.id_clinica = c.id_clinica
                AND cs.activo = TRUE
                AND s.activo = TRUE
                AND (to_jsonb(cs)->>'modalidad_atencion') = 'de_pago'
            )
          )
        )
      `);
    }
  }

  return { condiciones, valores };
}

module.exports = {
  construirCondicionesFiltroClinicas,
};
