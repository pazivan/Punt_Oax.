import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  ROLES,
  CAMPOS_SOLO_LECTURA_PERFIL_CLINICA,
  CAMPOS_DIRECTOS_CLINICA,
  obtenerDestinoPostLogin,
  puedeAccederPerfil,
} from '../src/utils/permisos.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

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
  assert.equal(obtenerDestinoPostLogin('/mi-perfil', { rol: ROLES.ADMINISTRADOR }, sesionAdmin), '/admin')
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

test('vistas de postulación no exponen enlaces a /mi-perfil y App protege /mi-perfil con RutaClinicaAprobada', () => {
  const rutaSrc = path.resolve(__dirname, '../src')
  const fichaJsx = fs.readFileSync(path.join(rutaSrc, 'components/Clinica/FichaClinica.jsx'), 'utf8')
  const encabezadoJsx = fs.readFileSync(path.join(rutaSrc, 'components/Clinica/EncabezadoClinica.jsx'), 'utf8')
  const appJsx = fs.readFileSync(path.join(rutaSrc, 'App.jsx'), 'utf8')
  const miPerfilJsx = fs.readFileSync(path.join(rutaSrc, 'components/Inicio/MiPerfil.jsx'), 'utf8')

  // FichaClinica (flujo de postulación) no debe tener enlaces a /mi-perfil
  assert.equal(fichaJsx.includes('/mi-perfil'), false, 'FichaClinica no debe enlazar a /mi-perfil')

  // En EncabezadoClinica, el bloque de postulación (antes del return de enPostulacion) no debe enlazar a /mi-perfil
  const bloquePostulacion = encabezadoJsx.split('if (enPostulacion)')[1]?.split('// Encabezado unificado')[0] || ''
  assert.ok(bloquePostulacion.length > 0)
  assert.equal(bloquePostulacion.includes('/mi-perfil'), false, 'Encabezado en modo postulación no debe mostrar enlace a /mi-perfil')

  // App.jsx debe proteger /mi-perfil con RutaClinicaAprobada cuando es clínica
  const bloqueRutaPerfil = appJsx.split("if (pathname === '/mi-perfil')")[1]?.split("if (pathname === '/panel-clinica')")[0] || ''
  assert.ok(bloqueRutaPerfil.includes('<RutaClinicaAprobada>'), 'App.jsx debe envolver MiPerfil con RutaClinicaAprobada para clínicas')

  // MiPerfil.jsx debe renderizar Nombre de la clínica en readOnly + disabled y dirigir a solicitud de actualización
  assert.ok(miPerfilJsx.includes('Nombre de la clínica (solo lectura)'))
  assert.ok(miPerfilJsx.includes('to="/panel-clinica?vista=editar"'))
})
