const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { requerirClinicaAprobada } = require("../clinicasEstado");
const { registrarRutasCercania } = require("../cercania");
const { registrarRutasCitas } = require("../citas");

function simularMiddleware(mw, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(body) {
        resolve({ next: false, status: this.statusCode, body });
      },
    };
    mw(req, res, () => resolve({ next: true }));
  });
}

test("#158: requerirClinicaAprobada permite pasar a usuario y administrador sin consultar estado de clínica", async () => {
  let consultado = false;
  const mw = requerirClinicaAprobada({
    pool: {
      query: async () => {
        consultado = true;
        return { rows: [] };
      },
    },
  });

  for (const rol of ["usuario", "administrador"]) {
    const res = await simularMiddleware(mw, { usuario: { id: "u1", rol } });
    assert.equal(res.next, true);
  }
  assert.equal(consultado, false);
});

test("#158: requerirClinicaAprobada bloquea estados no aprobados y habilita clínica aprobada", async () => {
  for (const estado of ["borrador", "pendiente", "rechazada", "suspendida"]) {
    const mw = requerirClinicaAprobada({
      pool: { query: async () => ({ rows: [{ estado_publicacion: estado }] }) },
    });
    const res = await simularMiddleware(mw, { usuario: { id: "c1", rol: "clinica" } });
    assert.equal(res.next, false);
    assert.equal(res.status, 403);
    assert.equal(res.body.codigo, "CLINICA_NO_APROBADA");
    assert.equal(res.body.estado_publicacion, estado);
  }

  const mwInexistente = requerirClinicaAprobada({
    pool: { query: async () => ({ rows: [] }) },
  });
  const resInexistente = await simularMiddleware(mwInexistente, { usuario: { id: "c1", rol: "clinica" } });
  assert.equal(resInexistente.next, false);
  assert.equal(resInexistente.status, 404);

  const mwAprobada = requerirClinicaAprobada({
    pool: { query: async () => ({ rows: [{ estado_publicacion: "aprobada" }] }) },
  });
  const resAprobada = await simularMiddleware(mwAprobada, { usuario: { id: "c1", rol: "clinica" } });
  assert.equal(resAprobada.next, true);
});

test("#158: endpoints de catálogo, espacios, cercanía y cambio de contraseña exigen clínica aprobada", async () => {
  const autenticarToken = function autenticarToken() {};
  const requerirRol = () => function rol() {};
  const rutasCercania = {};
  registrarRutasCercania(
    { get: (ruta, ...handlers) => { rutasCercania[ruta] = handlers; } },
    { pool: { query: async () => ({ rows: [{ estado_publicacion: "pendiente" }] }) }, autenticarToken }
  );
  assert.equal(rutasCercania["/api/clinicas/cercanas"][0], autenticarToken);
  const resCercania = await simularMiddleware(rutasCercania["/api/clinicas/cercanas"][1], {
    usuario: { id: "c1", rol: "clinica" },
  });
  assert.equal(resCercania.status, 403);
  assert.equal(resCercania.body.codigo, "CLINICA_NO_APROBADA");

  const rutasCitas = {};
  registrarRutasCitas(
    {
      get: (r, ...h) => { rutasCitas[`GET ${r}`] = h; },
      post: (r, ...h) => { rutasCitas[`POST ${r}`] = h; },
      patch: (r, ...h) => { rutasCitas[`PATCH ${r}`] = h; },
    },
    { pool: { query: async () => ({ rows: [{ estado_publicacion: "borrador" }] }) }, autenticarToken, requerirRol }
  );
  const resEspacios = await simularMiddleware(rutasCitas["GET /api/clinicas/:id/espacios"][1], {
    usuario: { id: "c1", rol: "clinica" },
  });
  assert.equal(resEspacios.status, 403);
  assert.equal(resEspacios.body.codigo, "CLINICA_NO_APROBADA");

  const servidorSrc = fs.readFileSync(path.resolve(__dirname, "../servidor.js"), "utf8");
  assert.match(servidorSrc, /app\.get\("\/api\/clinicas",\s*autenticarToken,\s*requerirClinicaAprobada\(/);
  assert.match(servidorSrc, /app\.get\("\/api\/clinicas\/:id",\s*autenticarToken,\s*requerirClinicaAprobada\(/);
  assert.match(servidorSrc, /app\.patch\("\/api\/auth\/cambiar-password",\s*autenticarToken,\s*requerirClinicaAprobada\(/);
});
