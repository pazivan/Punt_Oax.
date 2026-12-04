const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  evaluarCoherenciaUbicacion,
  validarCoherenciaUbicacionServidor,
} = require("../ubicacion");
const { calcularCambiosRevisionServidor } = require("../comparacionFicha");

test("acepta ubicación coherente completa en Oaxaca de Juárez (INEGI + SEPOMEX)", () => {
  const res = evaluarCoherenciaUbicacion({
    municipio_clave: "20067",
    municipio: "Oaxaca de Juárez",
    codigo_postal: "68000",
    direccion: "Mártires de Tacubaya 315, Centro",
    latitud: 17.0654,
    longitud: -96.7236,
  });

  assert.equal(res.coherente, true);
  assert.equal(res.bloqueante, false);
  assert.equal(res.nivel_verificacion, "completo");
  assert.deepEqual(res.errores, {});
});

test("bloquea e indica qué corregir cuando municipio es Oaxaca de Juárez y el marcador cae en Salina Cruz", () => {
  const res = evaluarCoherenciaUbicacion({
    municipio_clave: "20067",
    municipio: "Oaxaca de Juárez",
    codigo_postal: "68000",
    direccion: "Calle Independencia 100, Centro",
    latitud: 16.179733,
    longitud: -95.199299,
  });

  assert.equal(res.coherente, false);
  assert.equal(res.bloqueante, true);
  assert.equal(res.nivel_verificacion, "inconsistencia_comprobada");
  assert.equal(res.municipio_detectado_pin, "Salina Cruz");
  assert.match(res.errores.ubicacion, /Salina Cruz/);
  assert.match(res.errores.ubicacion, /Oaxaca de Juárez/);
  assert.match(res.errores.ubicacion, /Corrige el marcador en el mapa o cambia el municipio/);
});

test("bloquea código postal fuera de Oaxaca o perteneciente a otro municipio incompatible", () => {
  const fueraEstado = evaluarCoherenciaUbicacion({
    municipio_clave: "20067",
    municipio: "Oaxaca de Juárez",
    codigo_postal: "06600",
    direccion: "Av. Juárez 10",
    latitud: 17.0654,
    longitud: -96.7236,
  });
  assert.equal(fueraEstado.coherente, false);
  assert.match(fueraEstado.errores.codigo_postal, /68000–71999/);

  const otroMunicipio = evaluarCoherenciaUbicacion({
    municipio_clave: "20067",
    municipio: "Oaxaca de Juárez",
    codigo_postal: "70600",
    direccion: "Av. Juárez 10",
    latitud: 17.0654,
    longitud: -96.7236,
  });
  assert.equal(otroMunicipio.coherente, false);
  assert.equal(otroMunicipio.municipio_detectado_cp, "Salina Cruz");
  assert.match(otroMunicipio.errores.codigo_postal, /Salina Cruz/);
});

test("distingue cobertura parcial en localidad rural sin bloquear cuando cumple límites estatales", () => {
  const rural = evaluarCoherenciaUbicacion({
    municipio_clave: "20001",
    municipio: "Abejones",
    codigo_postal: "68760",
    localidad: "Abejones",
    direccion: "Domicilio conocido junto al palacio municipal",
    latitud: 17.436,
    longitud: -96.607,
  });

  assert.equal(rural.coherente, true);
  assert.equal(rural.bloqueante, false);
  assert.equal(rural.nivel_verificacion, "parcial_rural");
  assert.ok(rural.advertencia);
  assert.match(rural.explicacion, /cobertura rural/i);
});

test("en municipio rural sí bloquea si el marcador se deja en el centro urbano de Salina Cruz u Oaxaca de Juárez", () => {
  const ruralConPinUrbanoAjeno = evaluarCoherenciaUbicacion({
    municipio_clave: "20001",
    municipio: "Abejones",
    codigo_postal: "68760",
    direccion: "Domicilio conocido",
    latitud: 16.1825,
    longitud: -95.1958,
  });

  assert.equal(ruralConPinUrbanoAjeno.coherente, false);
  assert.equal(ruralConPinUrbanoAjeno.bloqueante, true);
  assert.match(ruralConPinUrbanoAjeno.errores.ubicacion, /Salina Cruz/);
});

test("validarCoherenciaUbicacionServidor contrasta distancia con PostGIS cuando está disponible", async () => {
  const mockDb = {
    async query() {
      return {
        rows: [{ nombre: "Oaxaca de Juárez", radio_km: 18, distancia_km: 42.5 }],
      };
    },
  };

  const res = await validarCoherenciaUbicacionServidor(
    {
      municipio_clave: "20067",
      municipio: "Oaxaca de Juárez",
      latitud: 17.08,
      longitud: -96.72,
    },
    mockDb
  );

  assert.equal(res.coherente, false);
  assert.match(res.errores.ubicacion, /PostGIS/);
});

test("calcularCambiosRevisionServidor rechaza solicitudes de actualización con marcador incoherente", () => {
  const fichaActual = {
    clinica: {
      nombre: "Clínica Centro",
      tipo_institucion: "publica",
      municipio: "Oaxaca de Juárez",
      municipio_clave: "20067",
      codigo_postal: "68000",
      direccion: "Calle Reforma 200, Centro",
      telefono: "+529511234567",
      correo_contacto: "contacto@clinica.mx",
      descripcion: "Atención médica",
      latitud: 17.0654,
      longitud: -96.7236,
    },
    servicios: [],
    documentos: [],
    documentos_borrador: [],
  };

  const resultado = calcularCambiosRevisionServidor(fichaActual, {
    motivo: "Actualizar pin en mapa",
    latitud: 16.179733,
    longitud: -95.199299,
  });

  assert.ok(resultado.errores.ubicacion);
  assert.match(resultado.errores.ubicacion, /Salina Cruz/);
});
