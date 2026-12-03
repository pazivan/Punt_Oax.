const DURACION_CITA_MINUTOS = 60;
const ZONA_HORARIA = "America/Mexico_City";
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

function validarHorarios(valor) {
  if (!Array.isArray(valor)) return { error: "Los horarios deben enviarse como una lista." };
  const horarios = [];
  for (const item of valor) {
    if (!Number.isInteger(item?.dia_semana) || item.dia_semana < 0 || item.dia_semana > 6) {
      return { error: "Cada horario debe indicar un día válido de la semana." };
    }
    const es24 = Boolean(item.es_24_horas);
    const cruza = Boolean(item.cruza_medianoche);
    const apertura = es24 ? "00:00" : item.apertura;
    const cierre = es24 ? "00:00" : item.cierre;
    if (typeof apertura !== "string" || typeof cierre !== "string" || !HORA.test(apertura) || !HORA.test(cierre)) {
      return { error: "Cada horario debe usar horas válidas en formato HH:MM." };
    }
    if (cruza && (es24 || apertura <= cierre)) {
      return { error: "No se pueden crear ni modificar turnos nocturnos." };
    }
    if (!es24 && !cruza && apertura >= cierre) {
      return { error: "La hora de apertura debe ser anterior a la de cierre." };
    }
    horarios.push({ dia_semana: item.dia_semana, apertura, cierre, es_24_horas: es24, cruza_medianoche: cruza });
  }

  const editables = horarios.filter(h => !h.cruza_medianoche)
    .sort((a, b) => a.dia_semana - b.dia_semana || a.apertura.localeCompare(b.apertura));
  if (editables.length > 14) return { error: "No se admiten más de 14 franjas horarias." };
  for (let i = 1; i < editables.length; i += 1) {
    const anterior = editables[i - 1];
    const actual = editables[i];
    if (anterior.dia_semana !== actual.dia_semana) continue;
    if (anterior.es_24_horas || actual.es_24_horas) {
      return { error: "Un día con horario de 24 horas no admite franjas adicionales." };
    }
    if (actual.apertura < anterior.cierre) {
      return { error: "Las franjas de un mismo día no deben solaparse." };
    }
  }
  return { horarios };
}

// El llamador ya tiene bloqueada la clínica. Un cliente puede reenviar una
// franja heredada sin cambios, pero nunca se inserta, reemplaza o borra aquí.
async function guardarHorarios(db, idClinica, horarios) {
  const nocturnos = horarios.filter(h => h.cruza_medianoche);
  if (nocturnos.length) {
    const { rows } = await db.query(`SELECT dia_semana,
      to_char(hora_apertura, 'HH24:MI') AS apertura, to_char(hora_cierre, 'HH24:MI') AS cierre
      FROM horarios_atencion WHERE id_clinica = $1 AND cruza_medianoche`, [idClinica]);
    const clave = h => `${h.dia_semana}/${h.apertura}/${h.cierre}`;
    const existentes = new Set(rows.map(clave));
    if (!nocturnos.every(h => existentes.delete(clave(h)))) {
      return "No se pueden crear ni modificar turnos nocturnos.";
    }
  }
  await db.query("DELETE FROM horarios_atencion WHERE id_clinica = $1 AND NOT cruza_medianoche", [idClinica]);
  for (const horario of horarios.filter(h => !h.cruza_medianoche)) {
    await db.query(`INSERT INTO horarios_atencion (id_clinica, dia_semana, hora_apertura, hora_cierre, es_24_horas)
      VALUES ($1, $2, $3, $4, $5)`,
    [idClinica, horario.dia_semana, horario.apertura, horario.cierre, horario.es_24_horas]);
  }
  return null;
}

function fechaValida(fecha) {
  if (typeof fecha !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const valor = new Date(`${fecha}T12:00:00Z`);
  return Number.isFinite(valor.getTime()) && valor.toISOString().slice(0, 10) === fecha;
}

// Las expresiones son identificadores SQL internos, nunca entrada del cliente.
// Se considera también el día anterior: 02:00 pertenece al turno 22:00–06:00
// iniciado el día previo, no al nocturno que aún no comienza ese mismo día.
function enHorarioSql(inicio, clinica, { nocturno } = {}) {
  const filtro = nocturno === undefined ? "" : `AND h.cruza_medianoche = ${nocturno ? "TRUE" : "FALSE"}`;
  return `EXISTS (
    SELECT 1 FROM horarios_atencion h
    CROSS JOIN LATERAL (
      SELECT date_trunc('day', (${inicio}) AT TIME ZONE '${ZONA_HORARIA}')
             + paso * INTERVAL '1 day' AS dia
      FROM generate_series(-1, 0) AS paso
    ) base
    WHERE h.id_clinica = ${clinica}
      ${filtro}
      AND h.dia_semana = EXTRACT(DOW FROM base.dia)
      AND (${inicio}) >= (base.dia::date + CASE WHEN h.es_24_horas THEN '00:00'::time ELSE h.hora_apertura END) AT TIME ZONE '${ZONA_HORARIA}'
      AND (${inicio}) + INTERVAL '${DURACION_CITA_MINUTOS} minutes' <=
        (base.dia::date + CASE WHEN h.es_24_horas THEN '00:00'::time ELSE h.hora_cierre END +
          CASE WHEN h.es_24_horas OR h.cruza_medianoche
            THEN INTERVAL '1 day' ELSE INTERVAL '0 days' END)
        AT TIME ZONE '${ZONA_HORARIA}'
  )`;
}

function soloHorarioNocturnoSql(inicio, clinica, { complementario = 'FALSE' } = {}) {
  return `(NOT (${complementario}) AND ${enHorarioSql(inicio, clinica, { nocturno: true })}
    AND NOT ${enHorarioSql(inicio, clinica, { nocturno: false })})`;
}

function enHorarioReservableSql(inicio, clinica, { complementario = 'FALSE' } = {}) {
  return `((${complementario}) OR NOT EXISTS (SELECT 1 FROM horarios_atencion ha WHERE ha.id_clinica = ${clinica})
    OR ${enHorarioSql(inicio, clinica, { nocturno: false })})`;
}

async function deshabilitarCuposLibres(db, idClinica) {
  // La reserva también bloquea el cupo. Comprobar las citas después de obtener
  // esos bloqueos para ver cualquier reserva que se haya confirmado al esperar.
  const { rows: candidatos } = await db.query(`SELECT ed.id_espacio
    FROM espacios_disponibles ed JOIN clinicas_servicios cs USING (id_clinica_servicio)
    WHERE cs.id_clinica = $1 AND ed.habilitado AND NOT ed.es_complementario AND ed.fecha_hora_inicio > NOW()
      AND NOT ${enHorarioSql("ed.fecha_hora_inicio", "cs.id_clinica", { nocturno: false })}
    ORDER BY ed.id_espacio FOR UPDATE OF ed`, [idClinica]);
  return deshabilitarCuposSinReserva(db, candidatos.map(cupo => cupo.id_espacio));
}

// Los cupos ya están bloqueados por la transacción que los seleccionó.
async function deshabilitarCuposSinReserva(db, idsCupos) {
  if (!idsCupos.length) return 0;
  const { rowCount } = await db.query(`UPDATE espacios_disponibles ed SET habilitado = FALSE
    WHERE ed.id_espacio = ANY($1::uuid[]) AND ed.habilitado AND ed.fecha_hora_inicio > clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM citas ci WHERE ci.id_espacio = ed.id_espacio AND ci.estado <> 'cancelada')`,
  [idsCupos]);
  return rowCount;
}

module.exports = {
  DURACION_CITA_MINUTOS, ZONA_HORARIA, fechaValida, validarHorarios, guardarHorarios,
  enHorarioSql, enHorarioReservableSql, soloHorarioNocturnoSql, deshabilitarCuposLibres,
  deshabilitarCuposSinReserva,
};
