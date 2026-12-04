import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluarCoherenciaUbicacion } from '../src/utils/coherenciaUbicacion.mjs'
import { validarFormatoFicha, validarFichaCompleta } from '../src/utils/validacionFicha.js'

function formularioBase() {
  return {
    nombre: 'Clínica Comunitaria Oaxaca',
    tipo_institucion: 'publica',
    descripcion: 'Servicios de salud sexual y reproductiva.',
    telefono: '9511234567',
    correo_contacto: 'contacto@clinica.mx',
    sitio_web: '',
    municipio: 'Oaxaca de Juárez',
    municipio_clave: '20067',
    direccion: 'Calle Reforma 120, Centro',
    codigo_postal: '68000',
    ubicacion_maps_url: '',
    ubicacion: {
      latitud: 17.0654,
      longitud: -96.7236,
      confirmada: true,
    },
    servicios: {
      its: { seleccionado: true, detalle: 'Pruebas rápidas de VIH y sífilis', modalidad_atencion: 'gratuita', requisitos: '' },
      ile: { seleccionado: false, detalle: '', modalidad_atencion: '', requisitos: '' },
    },
    horarios: [
      { dia_semana: 1, apertura: '09:00', cierre: '15:00', es_24_horas: false, cruza_medianoche: false },
    ],
  }
}

test('validarFichaCompleta acepta dirección coherente en Oaxaca de Juárez', () => {
  const errores = validarFichaCompleta(formularioBase(), [{ id_documento: 'doc-1' }])
  assert.deepEqual(errores, {})
})

test('validarFormatoFicha señala ubicacion cuando municipio es Oaxaca de Juárez y marcador cae en Salina Cruz', () => {
  const form = formularioBase()
  form.ubicacion = { latitud: 16.179733, longitud: -95.199299, confirmada: true }

  const errores = validarFormatoFicha(form)
  assert.ok(errores.ubicacion)
  assert.match(errores.ubicacion, /Salina Cruz/)
  assert.match(errores.ubicacion, /Oaxaca de Juárez/)
})

test('validarFormatoFicha rechaza marcador fuera de los límites estatales de Oaxaca', () => {
  const form = formularioBase()
  form.ubicacion = { latitud: 19.4326, longitud: -99.1332, confirmada: true }

  const errores = validarFormatoFicha(form)
  assert.ok(errores.ubicacion)
  assert.match(errores.ubicacion, /fuera de los límites geoestadísticos del estado de Oaxaca/)
})

test('permite guardar y postular en localidad rural con cobertura parcial explicando el nivel de verificación', () => {
  const form = formularioBase()
  form.municipio = 'Abejones'
  form.municipio_clave = '20001'
  form.codigo_postal = '68760'
  form.direccion = 'Domicilio conocido s/n, Centro'
  form.ubicacion = { latitud: 17.436, longitud: -96.607, confirmada: true }

  const errores = validarFichaCompleta(form, [{ id_documento: 'doc-1' }])
  assert.deepEqual(errores, {})

  const evaluacion = evaluarCoherenciaUbicacion({
    municipio: form.municipio,
    municipio_clave: form.municipio_clave,
    codigo_postal: form.codigo_postal,
    direccion: form.direccion,
    latitud: form.ubicacion.latitud,
    longitud: form.ubicacion.longitud,
    ubicacion_confirmada: true,
  })
  assert.equal(evaluacion.coherente, true)
  assert.equal(evaluacion.nivel_verificacion, 'parcial_rural')
  assert.match(evaluacion.explicacion, /cobertura rural/i)
})
