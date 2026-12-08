import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ROLES,
  CAMPOS_SOLO_LECTURA_PERFIL_CLINICA,
  CAMPOS_DIRECTOS_CLINICA,
  obtenerDestinoPostLogin,
  puedeAccederPerfil,
} from '../src/utils/permisos.js'

test('clínica en etapa de postulación tiene bloqueado el acceso a /mi-perfil y es redirigida a /mi-clinica', () => {
  for (const estado of ['borrador', 'pendiente', 'rechazada', 'suspendida']) {
    const sesionPostulante = {
      tipo: ROLES.CLINICA,
      cuenta: { id_clinica: 'c1', estado_publicacion: estado },
    }
    const perfilPostulante = {
      id: 'c1',
      rol: ROLES.CLINICA,
      estado_publicacion: estado,
    }

    assert.equal(puedeAccederPerfil(perfilPostulante, sesionPostulante), false, `Estado ${estado} no debe acceder a perfil`)
    assert.equal(
      obtenerDestinoPostLogin('/mi-perfil', perfilPostulante, sesionPostulante),
      '/mi-clinica',
      `Post-login hacia /mi-perfil en estado ${estado} debe redirigir a /mi-clinica`
    )
  }
})

test('clínica aprobada y usuarios sí pueden acceder a /mi-perfil; administrador no usa /mi-perfil', () => {
  const sesionAprobada = {
    tipo: ROLES.CLINICA,
    cuenta: { id_clinica: 'c1', estado_publicacion: 'aprobada' },
  }
  const perfilAprobada = {
    id: 'c1',
    rol: ROLES.CLINICA,
    estado_publicacion: 'aprobada',
  }

  assert.equal(puedeAccederPerfil(perfilAprobada, sesionAprobada), true)
  assert.equal(obtenerDestinoPostLogin('/mi-perfil', perfilAprobada, sesionAprobada), '/mi-perfil')

  const sesionUsuario = { tipo: ROLES.USUARIO, cuenta: { id: 'u1' } }
  assert.equal(puedeAccederPerfil({ rol: ROLES.USUARIO }, sesionUsuario), true)
  assert.equal(obtenerDestinoPostLogin('/mi-perfil', { rol: ROLES.USUARIO }, sesionUsuario), '/mi-perfil')

  const sesionAdmin = { tipo: ROLES.ADMINISTRADOR, cuenta: { id: 'a1' } }
  assert.equal(puedeAccederPerfil({ rol: ROLES.ADMINISTRADOR }, sesionAdmin), false)
  assert.equal(obtenerDestinoPostLogin('/mi-perfil', { rol: ROLES.ADMINISTRADOR }, sesionAdmin), '/admin/perfil')
})

test('campos configurados para solicitud de revisión son de solo lectura en el perfil de clínica', () => {
  const camposSujetosARevision = [
    'nombre',
    'tipo_institucion',
    'municipio',
    'municipio_clave',
    'localidad',
    'codigo_postal',
    'direccion',
    'ubicacion',
    'ubicacion_maps_url',
    'telefono',
    'correo_contacto',
    'sitio_web',
    'descripcion',
    'areas_servicio',
    'servicios',
    'enlaces_informacion',
    'documentos_ids',
  ]

  for (const campo of camposSujetosARevision) {
    assert.ok(
      CAMPOS_SOLO_LECTURA_PERFIL_CLINICA.includes(campo),
      `El campo ${campo} sujeto a revisión debe estar en CAMPOS_SOLO_LECTURA_PERFIL_CLINICA`
    )
  }

  assert.deepEqual(CAMPOS_DIRECTOS_CLINICA, ['password', 'horarios'])
})

test('compararFichaConFormulario detecta cambio de nombre como cambio sujeto a revisión y PanelClinica permite solicitarlo', async () => {
  const { compararFichaConFormulario } = await import('../src/utils/comparacionFicha.js')
  const { construirSolicitudRevision } = await import('../src/utils/revisionClinica.js')

  const ficha = {
    clinica: {
      nombre: 'Clínica Original',
      tipo_institucion: 'ong',
      municipio: 'Oaxaca de Juárez',
      municipio_clave: '20067',
      direccion: 'Av. Juárez 10',
      telefono: '+529511234567',
      correo_contacto: 'contacto@clinica.mx',
      descripcion: 'Descripción',
      latitud: 17.0654,
      longitud: -96.7236,
      enlaces_informacion: [],
    },
    servicios: [{
      id_servicio: '11111111-1111-4111-8111-111111111111',
      categoria: 'ITS',
      detalle_servicio: 'Pruebas rápidas',
      requisitos: '',
      costo: null,
      costo_texto: '',
      requiere_cita: true,
    }],
    horarios: [],
    documentos: [{ id_documento: '22222222-2222-4222-8222-222222222222', nombre_original: 'acta.pdf' }],
  }

  const form = {
    nombre: '  Clínica Renombrada   Oaxaca  ',
    tipo_institucion: 'ong',
    municipio: 'Oaxaca de Juárez',
    municipio_clave: '20067',
    localidad: '',
    codigo_postal: '',
    direccion: 'Av. Juárez 10',
    ubicacion_maps_url: '',
    telefono: '+529511234567',
    correo_contacto: 'contacto@clinica.mx',
    sitio_web: '',
    descripcion: 'Descripción',
    ubicacion: { latitud: 17.0654, longitud: -96.7236, confirmada: true },
    servicios: {
      its: { seleccionado: true, detalle: 'Pruebas rápidas', requisitos: '', costo: '', costo_texto: '', requiere_cita: true },
      ile: { seleccionado: false, detalle: '', requisitos: '', costo: '', costo_texto: '', requiere_cita: true },
    },
    enlaces_informacion: [],
    documentos_ids: ['22222222-2222-4222-8222-222222222222'],
    horarios: [],
  }

  const comparacion = compararFichaConFormulario(ficha, form)
  assert.equal(comparacion.hayCambiosDirectos, false)
  assert.equal(comparacion.hayCambiosRevision, true)
  const cambioNombre = comparacion.cambiosRevision.find((c) => c.campo === 'nombre')
  assert.deepEqual(cambioNombre, {
    campo: 'nombre',
    etiqueta: 'Nombre institucional',
    valor_anterior: 'Clínica Original',
    valor_nuevo: 'Clínica Renombrada Oaxaca',
    raw_anterior: 'Clínica Original',
    raw_nuevo: 'Clínica Renombrada Oaxaca',
  })

  const payload = construirSolicitudRevision(form, ficha, 'Actualización de razón social')
  assert.equal(payload.nombre, 'Clínica Renombrada   Oaxaca')
  assert.equal(payload.motivo, 'Actualización de razón social')
})
