const test = require("node:test");
const assert = require("node:assert/strict");
const { registrarRutasDatosClinica, consultarDatosPublicados, actualizarDatosPublicados, validarCambios } = require("../datosClinica");
const { calcularCambiosRevisionServidor } = require("../comparacionFicha");

const autenticarToken = function autenticarToken() {};
const requerirRol = (roles) => Object.assign(function rol() {}, { roles });

function appFalsa() {
  const rutas = {};
  const agregar = (metodo) => (ruta, ...manejadores) => { rutas[`${metodo} ${ruta}`] = manejadores; };
  return { rutas, get: agregar("GET"), post: agregar("POST"), patch: agregar("PATCH") };
}

test("las rutas exigen sesión y rol clínica", () => {
  const app = appFalsa();
  registrarRutasDatosClinica(app, { pool: {}, autenticarToken, requerirRol });
  const esperadas = ["GET /api/clinicas/mi-ficha/datos-publicados", "PATCH /api/clinicas/mi-ficha/datos-publicados"];
  assert.deepEqual(Object.keys(app.rutas).sort(), esperadas.sort());
  for (const ruta of esperadas) {
    const [primero, segundo] = app.rutas[ruta];
    assert.equal(primero, autenticarToken);
    assert.deepEqual(segundo.roles, ["clinica"]);
  }
});

test("solo se aceptan los campos permitidos", () => {
  const { errores } = validarCambios({ nombre: "x", estado_publicacion: "aprobada", telefono: "951 000 0000" });
  assert.ok(errores.nombre);
  assert.ok(errores.estado_publicacion);
  assert.ok(!errores.telefono);
  assert.ok(validarCambios({}).errores.cuerpo);
  assert.ok(validarCambios({ servicios: [{ id_servicio: "abc" }] }).errores["servicios[0]"]);
});

test("actualizarDatosPublicados bloquea cambio directo de nombre sin tocar la base", async () => {
  const pool = { connect: async () => { throw new Error("no debería conectarse"); } };
  const r = await actualizarDatosPublicados(pool, "id-del-token", { nombre: "Nuevo Nombre Directo" });
  assert.equal(r.status, 400);
  assert.match(r.body.campos.nombre, /revisión del administrador/i);
});

test("la clínica sale del token y no se toca la base si los datos son inválidos", async () => {
  const pool = { connect: async () => { throw new Error("no debería conectarse"); } };
  const r = await actualizarDatosPublicados(pool, "id-del-token", { correo_contacto: "malo" });
  assert.equal(r.status, 400);
  assert.ok(r.body.campos.correo_contacto);
});

test("un error de base de datos responde 500 sin mostrar detalles internos", async () => {
  const app = appFalsa();
  const pool = { query: async () => { throw new Error('relation "clinicas" does not exist'); } };
  registrarRutasDatosClinica(app, { pool, autenticarToken, requerirRol });
  const res = { status(c) { this.codigo = c; return this; }, json(b) { this.cuerpo = b; return this; } };
  const original = console.error; console.error = () => {};
  await app.rutas["GET /api/clinicas/mi-ficha/datos-publicados"].at(-1)({ usuario: { id: "c" } }, res);
  console.error = original;
  assert.equal(res.codigo, 500);
  assert.doesNotMatch(JSON.stringify(res.cuerpo), /relation/);
});

test("#161: datos publicados filtran servicios activos y comparacionFicha excluye retirados y exige detalle al activar área", async () => {
  const consultas = [];
  const db = {
    async query(sql, params) {
      consultas.push({ sql, params });
      if (/FROM clinicas WHERE id_clinica = \$1/.test(sql)) {
        return { rows: [{ id_clinica: "c1", nombre: "Centro", estado_publicacion: "aprobada" }] };
      }
      return {
        rows: [{
          id_clinica_servicio: "cs-1",
          id_servicio: "s-1",
          nombre: "Detección de ITS",
          categoria: "ITS",
          detalle_servicio: "Pruebas",
          modalidad_atencion: "gratuita",
          requisitos: "CURP",
          requiere_cita: true,
        }],
      };
    },
  };
  const r = await consultarDatosPublicados(db, "c1");
  assert.equal(r.status, 200);
  assert.match(consultas[1].sql, /cs\.activo = TRUE AND s\.activo = TRUE/);
  assert.equal(r.body.servicios[0].id_clinica_servicio, "cs-1");
  assert.equal(r.body.servicios[0].modalidad_atencion, "gratuita");

  const fichaBase = {
    clinica: { nombre: "Centro", tipo_institucion: "publica" },
    servicios: [
      { id_servicio: "11111111-1111-4111-8111-111111111111", categoria: "ITS", detalle_servicio: "Pruebas ITS", requisitos: "Req ITS" },
      { id_servicio: "22222222-2222-4222-8222-222222222222", categoria: "ILE", detalle_servicio: "Atención ILE", requisitos: "Req ILE" },
    ],
  };

  // No permite enviar datos activos de un servicio que se está retirando
  const envioRetirado = calcularCambiosRevisionServidor(fichaBase, {
    areas_servicio: ["its"],
    servicios: [{ categoria: "ile", id_servicio: "22222222-2222-4222-8222-222222222222", requisitos: "No permitido" }],
  });
  assert.ok(envioRetirado.errores.servicios);

  // Al retirar ILE sin tocar ITS, conserva ITS intacto y solo registra cambio en areas_servicio
  const retiroLimpio = calcularCambiosRevisionServidor(fichaBase, {
    areas_servicio: ["its"],
    servicios: [{ categoria: "its", id_servicio: "11111111-1111-4111-8111-111111111111", detalle_servicio: "Pruebas ITS", requisitos: "Req ITS" }],
  });
  assert.deepEqual(retiroLimpio.errores, {});
  assert.deepEqual(retiroLimpio.datosNuevos.areas_servicio, ["its"]);
  assert.equal(retiroLimpio.datosNuevos.servicios, undefined);

  // Al reactivar/agregar un área inactiva, exige enviar detalle_servicio no vacío
  const sinDetalleNueva = calcularCambiosRevisionServidor(
    { clinica: fichaBase.clinica, servicios: [fichaBase.servicios[0]] },
    { areas_servicio: ["its", "ile"] }
  );
  assert.ok(sinDetalleNueva.errores.servicios);
});
