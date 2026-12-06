const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  consultarClinica,
  consultarSolicitud,
  listarClinicas,
  listarSolicitudes,
} = require("../adminClinicas");
const {
  listarCitasAdmin,
  consultarCalendarioAdmin,
} = require("../adminSupervision");
const {
  listarEspaciosDisponibles,
  consultarCitaUsuario,
  cancelarCitaUsuario,
  actualizarEstadoCitaClinica,
} = require("../citas");

test("#166: migración 028 crea codigo_referencia único, backfill, default y reversión limpia sin tocar UUIDs", () => {
  const migDir = path.resolve(__dirname, "../../db/migrations");
  const up = fs.readFileSync(path.join(migDir, "028_identificadores_cortos.up.sql"), "utf8");
  const down = fs.readFileSync(path.join(migDir, "028_identificadores_cortos.down.sql"), "utf8");

  assert.match(up, /generar_codigo_referencia/);
  for (const tabla of ["clinicas", "solicitudes_clinicas", "citas"]) {
    assert.match(up, new RegExp(`ALTER TABLE ${tabla}\\s+ADD COLUMN IF NOT EXISTS codigo_referencia`, "i"));
    assert.match(up, new RegExp(`UPDATE ${tabla}`, "i"));
    assert.match(up, new RegExp(`CREATE UNIQUE INDEX IF NOT EXISTS uq_${tabla}_codigo_referencia`, "i"));
    assert.match(down, new RegExp(`ALTER TABLE ${tabla} DROP COLUMN IF EXISTS codigo_referencia`, "i"));
  }
  assert.doesNotMatch(down, /DROP COLUMN IF EXISTS id_clinica/i);
  assert.doesNotMatch(down, /DROP COLUMN IF EXISTS id_cita/i);
  assert.doesNotMatch(down, /DROP COLUMN IF EXISTS id_solicitud/i);
});

test("#166: admin busca y consulta por UUID completo o codigo_referencia (CLN- / SOL- / CIT-)", async () => {
  const consultas = [];
  const db = {
    async query(sql, params = []) {
      consultas.push({ sql, params });
      if (/FROM clinicas c\s+WHERE c\.codigo_referencia = \$1/.test(sql)) {
        return { rows: [{ id_clinica: "11111111-1111-4111-8111-111111111111", codigo_referencia: "CLN-8H4K2M", nombre: "Centro Norte" }] };
      }
      if (/FROM solicitudes_clinicas sc\s+(?:INNER|LEFT) JOIN clinicas c/.test(sql) && /WHERE sc\.codigo_referencia = \$1/.test(sql)) {
        return { rows: [{ id_solicitud: "22222222-2222-4222-8222-222222222222", codigo_referencia: "SOL-3R9P7X", id_clinica: "11111111-1111-4111-8111-111111111111", codigo_referencia_clinica: "CLN-8H4K2M", datos_ficha: {} }] };
      }
      if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) {
        return { rows: [{ total: 0, aprobadas: 0, suspendidas: 0, pendientes: 0, borrador: 0, rechazadas: 0, programadas: 0, completadas: 0, canceladas: 0 }] };
      }
      if (/FROM clinicas\s+WHERE estado_publicacion IN/.test(sql)) {
        return { rows: [{ id_clinica: "11111111-1111-4111-8111-111111111111", codigo_referencia: "CLN-8H4K2M", nombre: "Centro", estado_publicacion: "aprobada" }] };
      }
      return { rows: [] };
    },
  };

  const resClinica = await consultarClinica(db, "cln-8h4k2m");
  assert.equal(resClinica.status, 200);
  assert.equal(resClinica.body.clinica.codigo_referencia, "CLN-8H4K2M");

  const resSolicitud = await consultarSolicitud(db, "sol-3r9p7x");
  assert.equal(resSolicitud.status, 200);
  assert.equal(resSolicitud.body.solicitud.codigo_referencia, "SOL-3R9P7X");

  await listarClinicas(db, { q: "CLN-8H4K2M" });
  assert.ok(consultas.some((c) => /c\.codigo_referencia/.test(c.sql) && c.params.includes("%CLN-8H4K2M%")));

  await listarSolicitudes(db, { q: "SOL-3R9P7X", page: 1, limit: 10 });
  assert.ok(consultas.some((c) => /sc\.codigo_referencia/.test(c.sql) && c.params.includes("%SOL-3R9P7X%")));

  await listarCitasAdmin(db, { id_clinica: "cln-8h4k2m", q: "CIT-5W2N8T" });
  assert.ok(consultas.some((c) => /cl\.codigo_referencia = \$1/.test(c.sql) && c.params.includes("CLN-8H4K2M")));
  assert.ok(consultas.some((c) => /ci\.codigo_referencia/.test(c.sql) && c.params.includes("%CIT-5W2N8T%")));

  const cal = await consultarCalendarioAdmin(db, { id_clinica: "cln-8h4k2m" });
  assert.equal(cal.status, 200);
  assert.equal(cal.body.clinica.codigo_referencia, "CLN-8H4K2M");

  assert.equal((await consultarClinica(db, "NO-VALIDO")).status, 400);
  assert.equal((await consultarSolicitud(db, "CIT-5W2N8T")).status, 400);
});

test("#166: espacios, citas de paciente y citas de clínica aceptan codigo_referencia respetando propiedad y rol", async () => {
  const consultas = [];
  const client = {
    async query(sql, params = []) {
      consultas.push({ sql, params });
      if (/FROM clinicas\s+WHERE codigo_referencia = \$1/.test(sql)) {
        return { rows: [{ id_clinica: "11111111-1111-4111-8111-111111111111", codigo_referencia: "CLN-8H4K2M", nombre: "Centro" }] };
      }
      if (/WHERE ci\.codigo_referencia = \$1 AND ci\.id_usuario = \$2/.test(sql)) {
        if (params[1] !== "user-1") return { rows: [] };
        return { rows: [{ id_cita: "99999999-9999-4999-8999-999999999999", codigo_referencia: "CIT-5W2N8T", estado: "cancelada" }] };
      }
      if (/SELECT estado_publicacion FROM clinicas/.test(sql)) {
        return { rows: [{ estado_publicacion: "aprobada" }] };
      }
      if (/WHERE ci\.codigo_referencia = \$1 AND cs\.id_clinica = \$2/.test(sql)) {
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const db = { query: client.query, connect: async () => client };

  const esp = await listarEspaciosDisponibles(db, "cln-8h4k2m", { desde: "2026-12-01", hasta: "2026-12-05" });
  assert.equal(esp.status, 200);
  assert.equal(esp.body.clinica.codigo_referencia, "CLN-8H4K2M");

  const propia = await consultarCitaUsuario(db, "user-1", "cit-5w2n8t");
  assert.equal(propia.status, 200);
  assert.equal(propia.body.cita.codigo_referencia, "CIT-5W2N8T");

  const ajena = await consultarCitaUsuario(db, "otro-usuario", "cit-5w2n8t");
  assert.equal(ajena.status, 404);

  const cancelarAjena = await cancelarCitaUsuario(db, "otro-usuario", "cit-5w2n8t");
  assert.equal(cancelarAjena.status, 404);

  const clinicaAjena = await actualizarEstadoCitaClinica(db, "otra-clinica", "cit-5w2n8t", { estado: "cancelada" });
  assert.equal(clinicaAjena.status, 404);
});
