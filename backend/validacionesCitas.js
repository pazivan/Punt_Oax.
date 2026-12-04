/**
 * ============================================================================
 * PUNTOAX - MÓDULO DE VALIDACIONES DE HORARIOS Y PERMISOS DE CITAS (RBAC)
 * Sprint 6 · Jonathan · Issue #57
 *
 * Apoyo y coordinación:
 *  - Iván (#55): Estados, transiciones y relaciones con horarios_atencion.
 *  - Kelly (#56): Rutas y controladores de citas.
 * ============================================================================
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ESTADOS_VALIDOS = new Set(["confirmada", "cancelada", "completada", "no_asistio"]);
const ESTADOS_PERMITIDOS_CLINICA = new Set(["cancelada", "completada", "no_asistio"]);

/**
 * 1. Valida si una cadena es un UUID válido.
 */
function esUuid(valor) {
  return typeof valor === "string" && UUID_RE.test(valor);
}

/**
 * 2. Valida los permisos por rol para acciones de citas (RBAC).
 *
 * Roles permitidos:
 *  - 'usuario': Solicitar citas, consultar sus citas, consultar detalle de su cita, cancelar su cita.
 *  - 'clinica': Consultar agenda institucional, actualizar estado de citas de sus propios servicios.
 *  - 'administrador': Auditoría y gestión central.
 *
 * @param {Object} usuario - Objeto extraído del JWT ({ id, correo, rol })
 * @param {string} accion - Acción a ejecutar
 * @returns {{ permitido: boolean, motivo?: string, status?: number }}
 */
function validarPermisoRol(usuario, accion) {
  if (!usuario || !usuario.rol) {
    return {
      permitido: false,
      status: 401,
      motivo: "Acceso no autorizado: Se requiere una sesión activa con token JWT.",
    };
  }

  const { rol } = usuario;

  switch (accion) {
    case "solicitar_cita":
    case "listar_mis_citas_usuario":
    case "consultar_cita_usuario":
    case "cancelar_cita_usuario":
      if (rol !== "usuario") {
        return {
          permitido: false,
          status: 403,
          motivo: `Acceso denegado: Solo los pacientes con rol 'usuario' pueden ${accion.replace(/_/g, " ")}.`,
        };
      }
      return { permitido: true };

    case "listar_citas_clinica":
    case "actualizar_estado_clinica":
      if (rol !== "clinica") {
        return {
          permitido: false,
          status: 403,
          motivo: `Acceso denegado: Solo el personal institucional con rol 'clinica' puede gestionar la agenda de su sede.`,
        };
      }
      return { permitido: true };

    case "consultar_espacios":
      // Tanto usuarios registrados como personal clínico o administradores pueden ver espacios disponibles
      if (!["usuario", "clinica", "administrador"].includes(rol)) {
        return {
          permitido: false,
          status: 403,
          motivo: "Acceso denegado: Rol no autorizado para consultar horarios disponibles.",
        };
      }
      return { permitido: true };

    default:
      return {
        permitido: false,
        status: 403,
        motivo: "Acción no reconocida en el control de acceso de citas.",
      };
  }
}

/**
 * 3. Valida la pertenencia de una cita para evitar ataques IDOR (Insecure Direct Object Reference).
 *
 * @param {Object} params
 * @param {string} params.rol - Rol del solicitante
 * @param {string} params.idSolicitante - UUID del usuario autenticado en JWT
 * @param {Object} params.cita - Registro de la cita a verificar
 * @returns {{ permitido: boolean, status?: number, motivo?: string }}
 */
function validarPertenenciaCita({ rol, idSolicitante, cita }) {
  if (!cita) {
    return { permitido: false, status: 404, motivo: "Cita no encontrada." };
  }

  if (rol === "usuario") {
    if (cita.id_usuario !== idSolicitante) {
      // Devolver 404 para no filtrar la existencia de citas ajenas
      return { permitido: false, status: 404, motivo: "Cita no encontrada." };
    }
    return { permitido: true };
  }

  if (rol === "clinica") {
    if (cita.id_clinica !== idSolicitante) {
      return { permitido: false, status: 404, motivo: "Cita no encontrada en tu clínica." };
    }
    return { permitido: true };
  }

  return { permitido: false, status: 403, motivo: "Rol no autorizado para acceder a esta cita." };
}

/**
 * 4. Valida la disponibilidad de un horario y previene sobre-reserva / horarios ocupados.
 *
 * Reglas de negocio acordadas con Iván:
 *  - El horario debe existir y estar activo/habilitado.
 *  - La sede debe estar en estado 'aprobada'.
 *  - El horario debe ser estrictamente futuro (fecha_hora_inicio > NOW()).
 *  - El espacio no debe tener ninguna cita activa (estado <> 'cancelada').
 *  - El paciente no debe tener otra cita confirmada en la misma fecha y hora.
 *
 * @param {Object} params
 * @returns {{ valido: boolean, status?: number, error?: string }}
 */
function validarDisponibilidadHorario({
  espacioExiste,
  reservable,
  esFuturo,
  estaOcupado,
  tieneChoqueUsuario,
  dentroDeHorarioClinica = true,
}) {
  if (!espacioExiste) {
    return { valido: false, status: 404, error: "El horario seleccionado no existe." };
  }
  if (!reservable) {
    return { valido: false, status: 409, error: "Este horario ya no está disponible o el centro no está activo." };
  }
  if (!esFuturo) {
    return { valido: false, status: 409, error: "No se puede reservar un horario que ya pasó." };
  }
  if (dentroDeHorarioClinica === false) {
    return { valido: false, status: 409, error: "El horario seleccionado no coincide con los días y horas de atención de la clínica." };
  }
  if (estaOcupado) {
    return { valido: false, status: 409, error: "El horario seleccionado ya fue reservado." };
  }
  if (tieneChoqueUsuario) {
    return { valido: false, status: 409, error: "Ya tienes otra cita a esa misma hora." };
  }

  return { valido: true };
}

/**
 * 5. Valida si una fecha y hora cae dentro de las franjas de atención de la clínica.
 *
 * Las franjas de `horarios_atencion` son hora local de la clínica. La zona se
 * recibe como parámetro para no depender de la zona horaria del servidor.
 *
 * @param {Date|string} fechaHora - Fecha y hora del turno
 * @param {Array<Object>} horariosAtencion - Franjas de la clínica [{ dia_semana, hora_apertura, hora_cierre, es_24_horas, cruza_medianoche }]
 * @param {string} zonaHoraria - Zona IANA de las franjas (por defecto UTC)
 * @returns {boolean}
 */
function validarEnHorarioAtencion(fechaHora, horariosAtencion, zonaHoraria = "UTC", duracionMinutos = 0) {
  if (!Array.isArray(horariosAtencion) || horariosAtencion.length === 0) {
    // Si la clínica no tiene horarios estructurados cargados, no bloquear
    return true;
  }

  const fecha = new Date(fechaHora);
  if (Number.isNaN(fecha.getTime())) return false;

  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: zonaHoraria,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(fecha);
  const valor = (tipo) => partes.find((parte) => parte.type === tipo)?.value;
  const dias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const diaSemana = dias[valor("weekday")];
  const minutoCita = Number(valor("hour")) * 60 + Number(valor("minute"));
  if (!Number.isInteger(diaSemana) || !Number.isFinite(minutoCita)) return false;
  const minutos = (hora) => { const [h, m] = String(hora).split(":").map(Number); return h * 60 + m; };
  return horariosAtencion.some((h) => {
    const dia = Number(h.dia_semana);
    const esAnterior = dia === (diaSemana + 6) % 7;
    if (dia !== diaSemana && !(esAnterior && (h.cruza_medianoche || h.es_24_horas))) return false;
    const inicio = h.es_24_horas ? 0 : minutos(h.hora_apertura);
    const fin = h.es_24_horas ? 1440 : minutos(h.hora_cierre) + (h.cruza_medianoche ? 1440 : 0);
    const cita = minutoCita + (esAnterior ? 1440 : 0);
    return cita >= inicio && cita < fin && cita + duracionMinutos <= fin;
  });
}

/**
 * 6. Valida las transiciones de estado permitidas según rol y temporalidad de la cita.
 *
 * Reglas de transición (Acuerdo Iván #55):
 *  - Rol usuario: Solo puede cambiar a 'cancelada', y solo si es_futura = true.
 *  - Rol clinica:
 *     - 'cancelada': solo desde confirmada y si todavía no empieza.
 *     - 'completada' / 'no_asistio': solo cuando termina la hora completa.
 *     - Corrección entre clasificaciones: requiere confirmación explícita.
 *  - Nunca se sale de cancelada ni se restaura una reserva.
 *
 * @param {Object} params
 * @param {'usuario' | 'clinica'} params.rol
 * @param {string} params.estadoActual
 * @param {string} params.nuevoEstado
 * @param {boolean} params.esFutura
 * @returns {{ valida: boolean, status?: number, motivo?: string }}
 */
function validarTransicionEstadoCita({ rol, estadoActual, nuevoEstado, esFutura, esConcluida = false, confirmarCorreccion = false }) {
  if (!ESTADOS_VALIDOS.has(nuevoEstado)) {
    return {
      valida: false,
      status: 400,
      motivo: `Estado no válido. Estados admitidos: ${Array.from(ESTADOS_VALIDOS).join(", ")}.`,
    };
  }

  const textoActual = String(estadoActual).replace("_", " ");

  if (rol === "usuario") {
    if (estadoActual !== "confirmada") {
      return {
        valida: false,
        status: 409,
        motivo: `La cita ya está ${textoActual} y no se puede cancelar.`,
      };
    }
    if (nuevoEstado !== "cancelada") {
      return {
        valida: false,
        status: 403,
        motivo: "El paciente solo tiene autorización para cancelar su cita.",
      };
    }
    if (!esFutura) {
      return {
        valida: false,
        status: 409,
        motivo: "No se puede cancelar una cita que ya pasó.",
      };
    }
    return { valida: true };
  }

  if (rol === "clinica") {
    if (!ESTADOS_PERMITIDOS_CLINICA.has(nuevoEstado)) {
      return {
        valida: false,
        status: 400,
        motivo: `Estado no válido. Usa: ${Array.from(ESTADOS_PERMITIDOS_CLINICA).join(", ")}.`,
      };
    }

    if (estadoActual === "cancelada" || !ESTADOS_VALIDOS.has(estadoActual)) {
      return {
        valida: false,
        status: 409,
        motivo: `La cita ya está ${textoActual}; no se puede cambiar.`,
      };
    }

    if (nuevoEstado === "cancelada" && (estadoActual !== "confirmada" || !esFutura)) {
      return {
        valida: false,
        status: 409,
        motivo: "La cita ya pasó: márcala como completada o no asistió.",
      };
    }

    if (nuevoEstado !== "cancelada" && !esConcluida) {
      return {
        valida: false,
        status: 409,
        motivo: "Solo puedes clasificar la atención después de concluir la hora completa de la cita.",
      };
    }

    if (estadoActual !== "confirmada" && (estadoActual === nuevoEstado || !confirmarCorreccion)) {
      return { valida: false, status: 409, motivo: "Confirma la corrección de la clasificación anterior." };
    }
    return { valida: true };
  }

  return {
    valida: false,
    status: 403,
    motivo: "Rol no autorizado para modificar el estado de la cita.",
  };
}

module.exports = {
  esUuid,
  ESTADOS_VALIDOS,
  ESTADOS_PERMITIDOS_CLINICA,
  validarPermisoRol,
  validarPertenenciaCita,
  validarDisponibilidadHorario,
  validarEnHorarioAtencion,
  validarTransicionEstadoCita,
};
