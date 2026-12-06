const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { registrarRutasAdminClinicas, resolverSolicitud, cambiarVisibilidad, listarSolicitudes } = require("../adminClinicas");
const { eliminarClinica, registrarEliminacionClinica } = require("../eliminarClinica");

const autenticarToken = function autenticarToken() {};
const requerirRol = (roles) => Object.assign(function rol() {}, { roles });

function appFalsa() {
  const rutas = {};
  const agregar = (metodo) => (ruta, ...manejadores) => { rutas[`${metodo} ${ruta}`] = manejadores; };
  return { rutas, get: agregar("GET"), post: agregar("POST"), patch: agregar("PATCH"), delete: agregar("DELETE") };
}

test("todas las rutas de revisión exigen sesión y rol administrador", () => {
  const app = appFalsa();
  registrarRutasAdminClinicas(app, { pool: {}, autenticarToken, requerirRol, prepararCarpetaDocumentos: async () => "/tmp" });
  const esperadas = [
    "GET /api/admin/solicitudes",
    "GET /api/admin/solicitudes/:id",
    "GET /api/admin/clinicas",
    "GET /api/admin/clinicas/:id",
    "PATCH /api/admin/solicitudes/:id",
    "PATCH /api/admin/clinicas/:id/visibilidad",
    "GET /api/admin/documentos/:id",
  ];
  assert.deepEqual(Object.keys(app.rutas).sort(), esperadas.sort());
  for (const ruta of esperadas) {
    const [primero, segundo] = app.rutas[ruta];
    assert.equal(primero, autenticarToken, `${ruta} debe pedir token`);
    assert.deepEqual(segundo.roles, ["administrador"], `${ruta} debe pedir rol administrador`);
  }
});

test("validaciones sin tocar la base de datos", async () => {
  const pool = { connect: async () => { throw new Error("no debería conectarse"); }, query: async () => { throw new Error("no debería consultar"); } };
  const id = "33333333-3333-4333-8333-333333333333";
  assert.equal((await resolverSolicitud(pool, "x", { decision: "aprobar" })).status, 400);
  assert.equal((await resolverSolicitud(pool, id, { decision: "borrar" })).status, 400);
  assert.equal((await resolverSolicitud(pool, id, { decision: "rechazar" })).status, 400);
  assert.equal((await resolverSolicitud(pool, id, { decision: "rechazar", observaciones: "x".repeat(1001) })).status, 400);
  assert.equal((await cambiarVisibilidad(pool, id, { accion: "borrar" })).status, 400);
  assert.equal((await listarSolicitudes(pool, { estado: "otra" })).status, 400);
});

test("un error de base de datos responde 500 sin mostrar detalles internos", async () => {
  const app = appFalsa();
  const pool = { query: async () => { throw new Error('relation "solicitudes_clinicas" does not exist'); } };
  registrarRutasAdminClinicas(app, { pool, autenticarToken, requerirRol, prepararCarpetaDocumentos: async () => "/tmp" });
  const res = { status(c) { this.codigo = c; return this; }, json(b) { this.cuerpo = b; return this; } };
  const original = console.error; console.error = () => {};
  await app.rutas["GET /api/admin/solicitudes"].at(-1)({ query: {} }, res);
  console.error = original;
  assert.equal(res.codigo, 500);
  assert.doesNotMatch(JSON.stringify(res.cuerpo), /relation/);
});

test("resolverSolicitud aprueba y rechaza solicitudes pendientes usando consultas compatibles con PostgreSQL", async () => {
  for (const decision of ["aprobar", "rechazar"]) {
    const consultas = [];
    const client = {
      async query(sql, params = []) {
        consultas.push({ sql, params });
        if (/FOR UPDATE OF sc/.test(sql)) {
          return {
            rows: [{
              estado: "pendiente",
              id_clinica: "44444444-4444-4444-8444-444444444444",
              datos_ficha: { clinica: { nombre: "Salud digna para todos" } },
              tipo_solicitud: "postulacion",
              estado_clinica: "pendiente",
            }],
          };
        }
        if (/UPDATE solicitudes_clinicas/.test(sql)) {
          return {
            rows: [{
              id_solicitud: "33333333-3333-4333-8333-333333333333",
              estado: decision === "aprobar" ? "aprobada" : "rechazada",
              fecha_solicitud: new Date(),
              fecha_resolucion: new Date(),
              observaciones: params[1],
            }],
          };
        }
        if (/UPDATE clinicas/.test(sql)) {
          assert.match(sql, /\$1::text/, "debe tipar explícitamente $1::text para evitar error 42P08 en PostgreSQL");
          return {
            rows: [{
              id_clinica: "44444444-4444-4444-8444-444444444444",
              nombre: "Salud digna para todos",
              estado_publicacion: decision === "aprobar" ? "aprobada" : "rechazada",
            }],
          };
        }
        return { rows: [] };
      },
      release() {},
    };
    const pool = { connect: async () => client };
    const cuerpo = decision === "aprobar"
      ? { decision }
      : { decision, observaciones: "Falta corregir la dirección registrada." };
    const res = await resolverSolicitud(pool, "33333333-3333-4333-8333-333333333333", cuerpo);
    assert.equal(res.status, 200);
    assert.equal(res.body.solicitud.estado, decision === "aprobar" ? "aprobada" : "rechazada");
    assert.equal(res.body.clinica.estado_publicacion, decision === "aprobar" ? "aprobada" : "rechazada");
  }
});

test("errores conocidos de PostgreSQL devuelven explicaciones útiles sin exponer SQL", async () => {
  const app = appFalsa();
  let codigoError = "23505";
  const pool = {
    connect: async () => {
      const err = new Error("duplicate key value violates unique constraint");
      err.code = codigoError;
      throw err;
    },
  };
  registrarRutasAdminClinicas(app, { pool, autenticarToken, requerirRol, prepararCarpetaDocumentos: async () => "/tmp" });
  const manejador = app.rutas["PATCH /api/admin/solicitudes/:id"].at(-1);
  const res = { status(c) { this.codigo = c; return this; }, json(b) { this.cuerpo = b; return this; } };
  const original = console.error; console.error = () => {};
  await manejador({ params: { id: "33333333-3333-4333-8333-333333333333" }, body: { decision: "aprobar" } }, res);
  assert.equal(res.codigo, 409);
  assert.equal(res.cuerpo.codigo, "CONFLICTO_REGISTRO");

  codigoError = "XX000";
  await manejador({ params: { id: "33333333-3333-4333-8333-333333333333" }, body: { decision: "aprobar" } }, res);
  console.error = original;
  assert.equal(res.codigo, 500);
  assert.equal(res.cuerpo.codigo, "ERROR_INTERNO");
  assert.match(res.cuerpo.error, /error interno del servidor/i);
});

test("resolverSolicitud publica clinicas.nombre al aprobar actualizacion_informacion y lo conserva al rechazar", async () => {
  const idSolicitud = "33333333-3333-4333-8333-333333333333";
  const idClinica = "44444444-4444-4444-8444-444444444444";

  for (const decision of ["aprobar", "rechazar"]) {
    const consultas = [];
    const client = {
      async query(sql, params = []) {
        consultas.push({ sql, params });
        if (/FOR UPDATE OF sc/.test(sql)) {
          return {
            rows: [{
              estado: "pendiente",
              id_clinica: idClinica,
              tipo_solicitud: "actualizacion_informacion",
              estado_clinica: "aprobada",
              datos_ficha: {
                tipo_solicitud: "actualizacion_informacion",
                clinica: { nombre: "Clínica Original" },
                campos_modificados: [{
                  campo: "nombre",
                  etiqueta: "Nombre institucional",
                  valor_anterior: "Clínica Original",
                  valor_nuevo: "Clínica Renombrada Oaxaca",
                }],
                datos_anteriores: { nombre: "Clínica Original" },
                datos_nuevos: { nombre: "  Clínica Renombrada Oaxaca  " },
              },
            }],
          };
        }
        if (/UPDATE solicitudes_clinicas/.test(sql)) {
          return {
            rows: [{
              id_solicitud: idSolicitud,
              estado: decision === "aprobar" ? "aprobada" : "rechazada",
              fecha_solicitud: new Date(),
              fecha_resolucion: new Date(),
              observaciones: params[1],
            }],
          };
        }
        if (/UPDATE clinicas/.test(sql)) {
          assert.equal(decision, "aprobar", "Solo debe actualizar clinicas al aprobar");
          assert.match(sql, /\bnombre\s*=\s*\$1\b/);
          assert.equal(params[0], "Clínica Renombrada Oaxaca");
          assert.equal(params[1], idClinica);
          return {
            rows: [{
              id_clinica: idClinica,
              nombre: params[0],
              estado_publicacion: "aprobada",
            }],
          };
        }
        if (/FROM clinicas/.test(sql)) {
          return {
            rows: [{
              id_clinica: idClinica,
              nombre: "Clínica Original",
              estado_publicacion: "aprobada",
            }],
          };
        }
        return { rows: [] };
      },
      release() {},
    };

    const res = await resolverSolicitud(
      { connect: async () => client },
      idSolicitud,
      decision === "aprobar"
        ? { decision }
        : { decision, observaciones: "El nombre solicitado no coincide con el acta." }
    );
    assert.equal(res.status, 200);
    if (decision === "aprobar") {
      assert.equal(res.body.clinica.nombre, "Clínica Renombrada Oaxaca");
      assert.ok(consultas.some((c) => /UPDATE clinicas/.test(c.sql)));
    } else {
      assert.equal(res.body.clinica.nombre, "Clínica Original");
      assert.equal(consultas.some((c) => /UPDATE clinicas/.test(c.sql)), false);
    }
  }
});

test("resolverSolicitud rechaza snapshot con nombre vacio antes de actualizar clinicas", async () => {
  const consultas = [];
  const client = {
    async query(sql) {
      consultas.push(sql);
      if (/FOR UPDATE OF sc/.test(sql)) {
        return {
          rows: [{
            estado: "pendiente",
            id_clinica: "44444444-4444-4444-8444-444444444444",
            tipo_solicitud: "actualizacion_informacion",
            estado_clinica: "aprobada",
            datos_ficha: {
              tipo_solicitud: "actualizacion_informacion",
              datos_nuevos: { nombre: "   " },
            },
          }],
        };
      }
      return { rows: [] };
    },
    release() {},
  };

  const res = await resolverSolicitud(
    { connect: async () => client },
    "33333333-3333-4333-8333-333333333333",
    { decision: "aprobar" }
  );
  assert.equal(res.status, 400);
  assert.equal(consultas.some((sql) => /UPDATE clinicas/.test(sql)), false);
});

test("#161: resolverSolicitud usa desactivación lógica limpiando textos obsoletos y conserva servicios activos y rechazo", async () => {
  const sqlEjecutados = [];
  const client = {
    async query(sql, params = []) {
      sqlEjecutados.push({ sql, params });
      if (/FOR UPDATE OF sc/.test(sql)) {
        return {
          rows: [{
            estado: "pendiente",
            id_clinica: "44444444-4444-4444-8444-444444444444",
            tipo_solicitud: "actualizacion_informacion",
            estado_clinica: "aprobada",
            datos_ficha: {
              tipo_solicitud: "actualizacion_informacion",
              datos_nuevos: {
                areas_servicio: ["its"],
              },
            },
          }],
        };
      }
      if (/UPDATE solicitudes_clinicas/.test(sql)) {
        return { rows: [{ id_solicitud: "33333333-3333-4333-8333-333333333333", estado: params[0] }] };
      }
      if (/UPDATE clinicas\s+SET/.test(sql)) {
        return { rows: [{ id_clinica: "44444444-4444-4444-8444-444444444444", nombre: "Centro", estado_publicacion: "aprobada" }] };
      }
      if (/SELECT id_servicio, nombre FROM servicios/.test(sql)) {
        return { rows: [{ id_servicio: "11111111-1111-4111-8111-111111111111", nombre: "Detección de ITS" }] };
      }
      if (/SELECT id_clinica, nombre, estado_publicacion\s+FROM clinicas/.test(sql)) {
        return { rows: [{ id_clinica: "44444444-4444-4444-8444-444444444444", nombre: "Centro", estado_publicacion: "aprobada" }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const pool = { connect: async () => client };

  const aprobada = await resolverSolicitud(pool, "33333333-3333-4333-8333-333333333333", { decision: "aprobar" });
  assert.equal(aprobada.status, 200);
  assert.equal(sqlEjecutados.some((q) => /DELETE FROM (clinicas_servicios|citas|espacios_disponibles)/i.test(q.sql)), false);

  const upsertActivo = sqlEjecutados.find((q) => /INSERT INTO clinicas_servicios/.test(q.sql));
  assert.ok(upsertActivo);
  assert.match(upsertActivo.sql, /CASE WHEN clinicas_servicios\.activo THEN clinicas_servicios\.requisitos ELSE NULL END/);

  const desactivarRetirado = sqlEjecutados.find((q) => /SET activo = FALSE/i.test(q.sql));
  assert.ok(desactivarRetirado);
  assert.match(desactivarRetirado.sql, /detalle_servicio = NULL/);
  assert.match(desactivarRetirado.sql, /requisitos = NULL/);
  assert.match(desactivarRetirado.sql, /modalidad_atencion = NULL/);

  sqlEjecutados.length = 0;
  const rechazada = await resolverSolicitud(pool, "33333333-3333-4333-8333-333333333333", {
    decision: "rechazar",
    observaciones: "Adjunta respaldo vigente para retirar el servicio.",
  });
  assert.equal(rechazada.status, 200);
  assert.equal(sqlEjecutados.some((q) => /clinicas_servicios/.test(q.sql)), false);
  assert.equal(sqlEjecutados.some((q) => /UPDATE clinicas/.test(q.sql)), false);
});

test("eliminarClinica responde 200 acotado cuando el ACK de COMMIT se pierde pero la clínica ya no existe", async (t) => {
  const carpeta = await fs.mkdtemp(path.join(os.tmpdir(), "puntoax-commit-ack-"));
  t.after(async () => { await fs.rm(carpeta, { recursive: true, force: true }); });
  const idClinica = randomUUID();
  const clave = randomUUID();
  await fs.writeFile(path.join(carpeta, clave), "sintetico");
  let pendienteRetirado = false;
  const client = {
    async query(sql) {
      if (sql === "COMMIT") throw new Error("ACK de COMMIT perdido");
      if (/password_hash FROM clinicas/.test(sql)) return { rows: [{ password_hash: "x".repeat(60) }] };
      if (/SELECT id_clinica FROM clinicas.*FOR UPDATE/.test(sql)) return { rows: [{ id_clinica: idClinica }] };
      if (/solicitudes_pendientes/.test(sql)) return { rows: [{ solicitudes_pendientes: false, citas: false, cupos: false }] };
      if (/FROM clinicas_documentos WHERE/.test(sql)) return { rows: [{ clave_almacenamiento: clave }] };
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    connect: async () => client,
    async query(sql) {
      if (/FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento = ANY/.test(sql)) {
        return { rows: [{ clave_almacenamiento: clave }] };
      }
      if (/DELETE FROM clinicas_documentos_pendientes_eliminacion/.test(sql)) {
        pendienteRetirado = true;
        return { rows: [] };
      }
      if (/SELECT 1 FROM clinicas/.test(sql)) return { rows: [] };
      return { rows: [] };
    },
  };
  const res = await eliminarClinica(pool, {
    idClinica,
    actor: { rol: "clinica", id: idClinica },
    password: "secreta-sintetica",
    verificarPassword: async () => true,
    prepararCarpetaDocumentos: async () => carpeta,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.advertencia, undefined);
  assert.match(res.body.mensaje, /eliminó permanentemente/);
  assert.equal(pendienteRetirado, true);
  await assert.rejects(fs.stat(path.join(carpeta, clave)), { code: "ENOENT" });
});

test("eliminarClinica no responde éxito cuando el COMMIT se pierde y la clínica aún existe", async (t) => {
  const carpeta = await fs.mkdtemp(path.join(os.tmpdir(), "puntoax-commit-fallo-"));
  t.after(async () => { await fs.rm(carpeta, { recursive: true, force: true }); });
  const idClinica = randomUUID();
  const clave = randomUUID();
  await fs.writeFile(path.join(carpeta, clave), "sintetico");
  let pendienteRetirado = false;
  const client = {
    async query(sql) {
      if (sql === "COMMIT") throw new Error("ACK de COMMIT perdido");
      if (/password_hash FROM clinicas/.test(sql)) return { rows: [{ password_hash: "x".repeat(60) }] };
      if (/SELECT id_clinica FROM clinicas.*FOR UPDATE/.test(sql)) return { rows: [{ id_clinica: idClinica }] };
      if (/solicitudes_pendientes/.test(sql)) return { rows: [{ solicitudes_pendientes: false, citas: false, cupos: false }] };
      if (/FROM clinicas_documentos WHERE/.test(sql)) return { rows: [{ clave_almacenamiento: clave }] };
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    connect: async () => client,
    async query(sql) {
      if (/FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento = ANY/.test(sql)) {
        return { rows: [{ clave_almacenamiento: clave }] };
      }
      if (/DELETE FROM clinicas_documentos_pendientes_eliminacion/.test(sql)) {
        pendienteRetirado = true;
        return { rows: [] };
      }
      if (/SELECT 1 FROM clinicas/.test(sql)) return { rows: [{ uno: 1 }] };
      return { rows: [] };
    },
  };
  await assert.rejects(eliminarClinica(pool, {
    idClinica,
    actor: { rol: "clinica", id: idClinica },
    password: "secreta-sintetica",
    verificarPassword: async () => true,
    prepararCarpetaDocumentos: async () => carpeta,
  }), /ACK de COMMIT perdido/);
  assert.equal(pendienteRetirado, false, 'sin clínica eliminada no se retiran los archivos como éxito');
  assert.ok((await fs.stat(path.join(carpeta, clave))).size > 0);
});

test("eliminar clínica: rutas registradas exigen sesión y el rol de cada actor", async () => {
  const app = appFalsa();
  registrarEliminacionClinica(app, {
    pool: { query: async () => ({ rows: [] }) },
    autenticarToken,
    requerirRol,
    verificarPassword: async () => true,
    limiteIp: async () => true,
    prepararCarpetaDocumentos: async () => "/tmp",
  });
  const esperadas = [
    ["DELETE /api/clinicas/mi-cuenta", ["clinica"]],
    ["DELETE /api/admin/clinicas/:id", ["administrador"]],
  ];
  assert.deepEqual(Object.keys(app.rutas).sort(), esperadas.map(([ruta]) => ruta).sort());
  for (const [ruta, roles] of esperadas) {
    const [primero, segundo] = app.rutas[ruta];
    assert.equal(primero, autenticarToken, `${ruta} debe pedir token`);
    assert.deepEqual(segundo.roles, roles, `${ruta} debe pedir rol ${roles.join(", ")}`);
  }
});
