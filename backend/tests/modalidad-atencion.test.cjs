const { test } = require("node:test");
const assert = require("node:assert/strict");
const { calcularCambiosRevisionServidor } = require("../comparacionFicha");
const { consultarCostos } = require("../asistenteIA");
const { describirResultado, interpretarConsulta } = require("../asistenteLocal");
const {
  normalizarModalidadAtencion,
  resumirModalidadClinica,
} = require("../../frontend/src/utils/servicios.mjs");

test("normalizarModalidadAtencion y resumirModalidadClinica distinguen gratuita, de_pago y mixta sin afectar tipo_institucion", () => {
  assert.deepEqual(normalizarModalidadAtencion("gratuita"), { valor: "gratuita" });
  assert.deepEqual(normalizarModalidadAtencion("de_pago"), { valor: "de_pago" });
  assert.deepEqual(normalizarModalidadAtencion("mixta"), { valor: "mixta" });
  assert.deepEqual(normalizarModalidadAtencion(""), { valor: null });
  assert.ok(normalizarModalidadAtencion("500 pesos").error);

  assert.equal(resumirModalidadClinica([{ modalidad_atencion: "gratuita" }]), "gratuita");
  assert.equal(resumirModalidadClinica([{ modalidad_atencion: "de_pago" }]), "de_pago");
  assert.equal(
    resumirModalidadClinica([
      { modalidad_atencion: "gratuita" },
      { modalidad_atencion: "de_pago" },
    ]),
    "mixta"
  );
  assert.equal(resumirModalidadClinica([{ modalidad_atencion: null }]), null);
});

test("calcularCambiosRevisionServidor acepta modalidad_atencion, rechaza costo/costo_texto y mantiene tipo_institucion independiente", () => {
  const fichaBase = {
    clinica: {
      nombre: "Clínica Privada con Jornada Gratuita",
      tipo_institucion: "privada",
      municipio: "Oaxaca de Juárez",
      municipio_clave: "20067",
      direccion: "Av. Independencia 100",
      telefono: "+529511234567",
      correo_contacto: "contacto@clinica.mx",
      descripcion: "Atención integral",
    },
    servicios: [
      {
        id_servicio: "11111111-1111-4111-8111-111111111111",
        categoria: "ITS",
        detalle_servicio: "Pruebas rápidas",
        requisitos: null,
        modalidad_atencion: "de_pago",
        requiere_cita: true,
      },
    ],
    documentos: [],
    documentos_borrador: [],
  };

  // Rechaza campos retirados costo y costo_texto
  const conPrecio = calcularCambiosRevisionServidor(fichaBase, {
    motivo: "Intento con costo",
    servicios: [{ categoria: "its", costo: 250 }],
  });
  assert.ok(conPrecio.errores.servicios);

  // Acepta cambio de modalidad manteniendo privada como dato independiente
  const conModalidad = calcularCambiosRevisionServidor(fichaBase, {
    motivo: "Actualizar a modalidad mixta",
    servicios: [{ categoria: "its", modalidad_atencion: "mixta" }],
  });
  assert.deepEqual(conModalidad.errores, {});
  assert.equal(conModalidad.datosNuevos.tipo_institucion, undefined);
  assert.equal(conModalidad.datosNuevos.servicios[0].cambios.modalidad_atencion, "mixta");
  assert.equal(conModalidad.cambios[0].valor_anterior, "De pago");
  assert.equal(conModalidad.cambios[0].valor_nuevo, "Mixta");
});

test("asistente IA y respaldo local responden con modalidad de atención sin exponer precios retirados en MXN", async () => {
  assert.equal(
    interpretarConsulta("¿Qué modalidad de atención tiene ITS en Oaxaca de Juárez?").herramienta,
    "consultarCostos"
  );

  const mockPool = {
    async query(sql) {
      if (sql.includes("FROM clinicas c")) {
        return {
          rows: [
            {
              id_clinica: "11111111-1111-4111-8111-111111111111",
              nombre: "Centro Comunitario Oaxaca",
              municipio: "Oaxaca de Juárez",
              estado_publicacion: "aprobada",
              verificacion_datos: "verificado",
            },
          ],
        };
      }
      if (sql.includes("FROM clinicas_servicios cs")) {
        return {
          rows: [
            {
              id_clinica_servicio: "22222222-2222-4222-8222-222222222222",
              id_servicio: "33333333-3333-4333-8333-333333333333",
              nombre: "Detección de ITS",
              categoria: "ITS",
              detalle_servicio: "Pruebas de VIH y sífilis",
              modalidad_atencion: "mixta",
              requisitos: null,
              requiere_cita: true,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const resultado = await consultarCostos(mockPool, {
    id_clinica: "11111111-1111-4111-8111-111111111111",
  });

  assert.equal(resultado.encontrado, true);
  const item = resultado.centro.costos[0];
  assert.equal(item.modalidad_atencion, "mixta");
  assert.equal(item.etiqueta_modalidad, "Mixta");
  assert.equal(item.costo_num, undefined);
  assert.equal(item.costo_texto, undefined);

  const textoLocal = describirResultado("consultarCostos", resultado);
  assert.match(textoLocal, /Modalidad de atención: Mixta/);
  assert.doesNotMatch(textoLocal, /\$|MXN/);
});

test("#164: cercaniaPostgis, clinicasDemo, importador, asistente obtenerFichaCentro y rollback 027 conservan modalidad sin deducir gratuidad", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { CONSULTA_CENTROS_CERCANOS } = require("../cercaniaPostgis");
  const { buscarCentrosCercanos } = require("../cercania");
  const { obtenerFichaCentro } = require("../asistenteIA");
  const { describirResultado } = require("../asistenteLocal");
  const { validarFila, leerRegistros } = require("../scripts/importar-filtracion");
  const { normalizarYUnificarClinicas } = await import("../../frontend/src/data/clinicasDemo.js");

  assert.match(CONSULTA_CENTROS_CERCANOS, /modalidad_atencion/);

  const cerca = await buscarCentrosCercanos(
    {
      query: async () => ({
        rows: [{
          id_clinica: "c1",
          nombre: "Centro Cercano",
          latitud: "17.0654",
          longitud: "-96.7236",
          distancia_km: "1.25",
          ubicacion_confirmada: true,
          servicios_detallados: [
            { categoria: "ITS", nombre: "Detección de ITS", modalidad_atencion: "gratuita" },
            { categoria: "ILE", nombre: "ILE", modalidad_atencion: "de_pago" },
          ],
        }],
      }),
    },
    { lat: "17.0654", lng: "-96.7236" }
  );
  assert.equal(cerca.status, 200);
  assert.equal(cerca.body.centros[0].modalidad_atencion, "mixta");

  const normalizados = normalizarYUnificarClinicas([
    {
      id_clinica: "c1",
      nombre: "Hospital Público Sin Modalidad",
      municipio: "Oaxaca de Juárez",
      tipo_institucion: "publica",
      servicios_detallados: [{ categoria: "ITS", nombre: "Detección de ITS", modalidad_atencion: null }],
    },
    {
      id_clinica: "c2",
      nombre: "Centro con Modalidad",
      municipio: "Oaxaca de Juárez",
      tipo_institucion: "privada",
      servicios_detallados: [{ categoria: "ILE", nombre: "ILE", modalidad_atencion: "de_pago" }],
    },
  ]);
  // Nunca deducir gratuidad por ser institución pública cuando la modalidad es desconocida
  assert.equal(normalizados[0].modalidad_atencion, null);
  assert.equal(normalizados[1].modalidad_atencion, "de_pago");

  const csv = [
    "id_origen,nombre,municipio,categoria,tipo_institucion,verificacion_datos,seleccionado,costo,costo_texto",
    "hist-1,Unidad Pública Sin Costo Declarado,Oaxaca de Juárez,ITS,publica,verificado,si,,",
    "hist-2,Unidad Con Cuota,Oaxaca de Juárez,ILE,ong,verificado,si,,Cuota de recuperación",
  ].join("\n");
  const filas = leerRegistros(csv);
  assert.equal(validarFila(filas[0]).datos.modalidad_atencion, null);
  assert.equal(validarFila(filas[1]).datos.modalidad_atencion, "mixta");

  // Consistencia entre obtenerFichaCentro y respaldo local cuando modalidad es desconocida
  const fichaAsistente = await obtenerFichaCentro(
    {
      query: async (sql) => {
        if (sql.includes("FROM clinicas c")) {
          return {
            rows: [{
              id_clinica: "11111111-1111-4111-8111-111111111111",
              nombre: "Centro Sin Dato",
              municipio: "Oaxaca de Juárez",
              tipo_institucion: "publica",
              estado_publicacion: "aprobada",
              verificacion_datos: "verificado",
            }],
          };
        }
        if (sql.includes("FROM clinicas_servicios cs")) {
          return { rows: [{ nombre: "Detección de ITS", categoria: "ITS", modalidad_atencion: null, requiere_cita: true }] };
        }
        return { rows: [] };
      },
    },
    { id_clinica: "11111111-1111-4111-8111-111111111111" }
  );
  assert.equal(fichaAsistente.centro.servicios[0].es_gratuito, null);
  assert.equal(fichaAsistente.centro.servicios[0].modalidad_atencion, null);
  assert.match(describirResultado("obtenerFichaCentro", fichaAsistente), /no implica gratuidad/);

  const down027 = fs.readFileSync(path.resolve(__dirname, "../../db/migrations/027_modalidad_atencion.down.sql"), "utf8");
  assert.match(down027, /UPDATE clinicas_servicios/i);
  assert.match(down027, /DROP COLUMN IF EXISTS modalidad_atencion/i);
});
