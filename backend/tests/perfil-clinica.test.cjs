const test = require("node:test");
const assert = require("node:assert/strict");
const {
  CAMPOS_REVISION_CLINICA,
  CAMPOS_EDITABLES_DIRECTOS,
  consultarPerfilClinica,
  rechazarActualizacionDirectaPerfilClinica,
  registrarRutasPerfilClinica,
} = require("../perfilClinica");

const autenticarToken = function autenticarToken() {};
const requerirRol = (roles) => Object.assign(function rol() {}, { roles });

function appFalsa() {
  const rutas = {};
  const agregar = (metodo) => (ruta, ...manejadores) => {
    rutas[`${metodo} ${ruta}`] = manejadores;
  };
  return {
    rutas,
    get: agregar("GET"),
    patch: agregar("PATCH"),
    put: agregar("PUT"),
  };
}

test("las rutas de perfil de clínica exigen autenticación y rol clinica", () => {
  const app = appFalsa();
  registrarRutasPerfilClinica(app, { pool: {}, autenticarToken, requerirRol });

  const esperadas = [
    "GET /api/clinicas/mi-perfil",
    "PATCH /api/clinicas/mi-perfil",
    "PUT /api/clinicas/mi-perfil",
  ];
  assert.deepEqual(Object.keys(app.rutas).sort(), esperadas.sort());

  for (const ruta of esperadas) {
    const [primero, segundo] = app.rutas[ruta];
    assert.equal(primero, autenticarToken, `${ruta} debe exigir token`);
    assert.deepEqual(segundo.roles, ["clinica"], `${ruta} debe exigir rol clinica`);
  }
});

test("clínicas en postulación o no aprobadas reciben 403 al consultar o editar perfil", async () => {
  for (const estado of ["borrador", "pendiente", "rechazada", "suspendida"]) {
    const db = {
      async query() {
        return {
          rows: [{ id_clinica: "c1", nombre: "Clínica Postulante", estado_publicacion: estado }],
        };
      },
    };

    const lectura = await consultarPerfilClinica(db, "c1");
    assert.equal(lectura.status, 403, `Lectura debe bloquearse en estado ${estado}`);
    assert.equal(lectura.body.codigo, "CLINICA_EN_POSTULACION");
    assert.equal(lectura.body.estado_publicacion, estado);

    const escritura = await rechazarActualizacionDirectaPerfilClinica(db, "c1", {
      nombre: "Intento Cambio",
    });
    assert.equal(escritura.status, 403, `Escritura debe bloquearse en estado ${estado}`);
    assert.equal(escritura.body.codigo, "CLINICA_EN_POSTULACION");
  }
});

test("clínica aprobada puede consultar su perfil y recibe lista explícita de campos de solo lectura", async () => {
  const parametrosUsados = [];
  const db = {
    async query(_sql, params) {
      parametrosUsados.push(params);
      return {
        rows: [
          {
            id_clinica: "11111111-1111-4111-8111-111111111111",
            correo_acceso: "acceso@clinica.mx",
            nombre: "Clínica Aprobada Oaxaca",
            estado_publicacion: "aprobada",
            tipo_institucion: "ong",
            municipio: "Oaxaca de Juárez",
            direccion: "Av. Independencia 100",
            telefono: "+529511234567",
          },
        ],
      };
    },
  };

  const res = await consultarPerfilClinica(db, "11111111-1111-4111-8111-111111111111");
  assert.equal(res.status, 200);
  assert.equal(res.body.clinica.nombre, "Clínica Aprobada Oaxaca");
  assert.ok(res.body.campos_solo_lectura.includes("nombre"));
  for (const campo of CAMPOS_REVISION_CLINICA) {
    assert.ok(res.body.campos_solo_lectura.includes(campo), `Falta ${campo} en solo lectura`);
  }
  assert.deepEqual(res.body.campos_editables_directos, [...CAMPOS_EDITABLES_DIRECTOS]);
  assert.deepEqual(parametrosUsados, [["11111111-1111-4111-8111-111111111111"]]);
});

test("rechaza cualquier modificación directa del nombre de la clínica o campos sujetos a revisión sin ejecutar UPDATE", async () => {
  const sqlEjecutados = [];
  const db = {
    async query(sql) {
      sqlEjecutados.push(sql);
      return { rows: [{ estado_publicacion: "aprobada" }] };
    },
  };

  for (const payload of [
    { nombre: "Nuevo Nombre Sin Revisión" },
    { telefono: "+529519998877", direccion: "Otra Calle 200" },
    { tipo_institucion: "privada", municipio: "Santa Cruz Xoxocotlán" },
    { correo_contacto: "otro@clinica.mx", sitio_web: "https://otra.mx", descripcion: "Texto" },
    { servicios: [], enlaces_informacion: [] },
    { correo_acceso: "hack@clinica.mx" },
  ]) {
    const r = await rechazarActualizacionDirectaPerfilClinica(db, "c1", payload);
    assert.equal(r.status, 403);
    assert.equal(r.body.codigo, "REQUIERE_REVISION");
    assert.ok(Array.isArray(r.body.campos_bloqueados) && r.body.campos_bloqueados.length > 0);
  }

  // Ninguna sentencia SQL debe haber hecho UPDATE sobre clinicas
  assert.equal(
    sqlEjecutados.some((s) => /\bUPDATE\b/i.test(s)),
    false,
    "Nunca debe ejecutar UPDATE directo sobre clinicas desde el perfil"
  );
});

test("un error de base de datos responde 500 sin exponer detalles internos", async () => {
  const app = appFalsa();
  const pool = {
    query: async () => {
      throw new Error('relation "clinicas" does not exist');
    },
  };
  registrarRutasPerfilClinica(app, { pool, autenticarToken, requerirRol });

  const res = {
    status(c) {
      this.codigo = c;
      return this;
    },
    json(b) {
      this.cuerpo = b;
      return this;
    },
  };
  const original = console.error;
  console.error = () => {};
  await app.rutas["GET /api/clinicas/mi-perfil"].at(-1)({ usuario: { id: "c1" } }, res);
  console.error = original;

  assert.equal(res.codigo, 500);
  assert.doesNotMatch(JSON.stringify(res.cuerpo), /relation/);
});

test("calcularCambiosRevisionServidor detecta cambio de nombre válido y rechaza valores inválidos", () => {
  const { calcularCambiosRevisionServidor } = require("../comparacionFicha");
  const fichaActual = {
    clinica: { nombre: "Clínica Original" },
    servicios: [],
    documentos: [],
    documentos_borrador: [],
  };

  const ok = calcularCambiosRevisionServidor(fichaActual, {
    motivo: "Cambio de razón social",
    nombre: "  Clínica Renombrada   Oaxaca ",
  });
  assert.deepEqual(ok.errores, {});
  assert.deepEqual(ok.cambios, [{
    campo: "nombre",
    etiqueta: "Nombre institucional",
    valor_anterior: "Clínica Original",
    valor_nuevo: "Clínica Renombrada Oaxaca",
  }]);
  assert.deepEqual(ok.datosAnteriores, { nombre: "Clínica Original" });
  assert.deepEqual(ok.datosNuevos, { nombre: "Clínica Renombrada Oaxaca" });

  const vacio = calcularCambiosRevisionServidor(fichaActual, { motivo: "Cambio", nombre: "   " });
  assert.ok(vacio.errores.nombre);

  const tipoInvalido = calcularCambiosRevisionServidor(fichaActual, { motivo: "Cambio", nombre: 123 });
  assert.equal(tipoInvalido.errores.nombre, "Debe ser texto.");
});
