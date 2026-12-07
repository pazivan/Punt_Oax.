export const ROLES = {
  USUARIO: 'usuario',
  CLINICA: 'clinica',
  ADMINISTRADOR: 'administrador',
}

export const ESTADOS_CLINICA = {
  BORRADOR: 'borrador',
  PENDIENTE: 'pendiente',
  APROBADA: 'aprobada',
  RECHAZADA: 'rechazada',
  SUSPENDIDA: 'suspendida',
}

// /mapa ya no es público: requiere cuenta registrada y sesión válida.
export const RUTAS_PUBLICAS = [
  '/',
  '/conocenos',
  '/informacion-util',
  '/login',
  '/registro',
  '/verificar-correo',
  '/recuperar',
  '/restablecer',
]

/**
 * Determina si la clínica está aprobada usando primero el perfil verificado en el servidor.
 */
export function esClinicaAprobada(perfil, sesion) {
  if (perfil) {
    return perfil.estado_publicacion === ESTADOS_CLINICA.APROBADA
  }
  return sesion?.cuenta?.estado_publicacion === ESTADOS_CLINICA.APROBADA
}

/**
 * Determina si la cuenta autenticada puede ingresar al apartado Mi perfil / Datos de la cuenta.
 * Las clínicas en etapa de postulación (no aprobadas) tienen restringido este apartado.
 */
export function puedeAccederPerfil(perfil, sesion) {
  const rol = perfil?.rol || sesion?.tipo
  if (rol === ROLES.USUARIO) return true
  if (rol === ROLES.CLINICA) return esClinicaAprobada(perfil, sesion)
  return false
}

/**
 * Campos de la clínica que requieren validación administrativa (definidos en comparacionFicha.js)
 * y por tanto deben permanecer en modo estrictamente solo lectura dentro de Datos de la cuenta.
 */
export const CAMPOS_SOLO_LECTURA_PERFIL_CLINICA = Object.freeze([
  'correo_acceso',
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
])

/**
 * Campos/acciones de una clínica aprobada que no requieren autorización administrativa.
 */
export const CAMPOS_DIRECTOS_CLINICA = Object.freeze([
  'password',
  'horarios',
])

/**
 * Obtiene la ruta de inicio autorizada según el rol y estado de la cuenta.
 */
export function obtenerDestinoPorRol(perfil, sesion) {
  const rol = perfil?.rol || sesion?.tipo
  if (!rol) return '/login'
  if (rol === ROLES.ADMINISTRADOR) return '/admin/perfil'
  if (rol === ROLES.CLINICA) {
    return esClinicaAprobada(perfil, sesion) ? '/panel-clinica' : '/mi-clinica'
  }
  if (rol === ROLES.USUARIO) return '/inicio'
  return '/login'
}

/**
 * Valida que una ruta de retorno post-login sea interna, segura y permitida para el rol.
 */
export function obtenerDestinoPostLogin(destinoSolicitado, perfil, sesion) {
  const porDefecto = obtenerDestinoPorRol(perfil, sesion)
  if (typeof destinoSolicitado !== 'string') return porDefecto
  const limpia = destinoSolicitado.trim()
  if (!limpia.startsWith('/') || limpia.startsWith('//') || limpia.startsWith('/\\')) {
    return porDefecto
  }

  const [pathname] = limpia.split('?')
  const rol = perfil?.rol || sesion?.tipo
  if (!rol) return porDefecto

  if (pathname === '/mapa' || pathname === '/directorio' || /^\/centro\/([0-9a-f-]{36}|CLN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6})$/i.test(pathname)) {
    if (rol === ROLES.CLINICA && !esClinicaAprobada(perfil, sesion)) return porDefecto
    if (rol === ROLES.ADMINISTRADOR) return '/admin/mapa'
    return limpia
  }

  if (rol === ROLES.USUARIO) {
    if (['/inicio', '/agendar-cita', '/mis-citas', '/mi-perfil', '/informacion-util', '/conocenos'].includes(pathname)) {
      return limpia
    }
    return porDefecto
  }

  if (rol === ROLES.CLINICA) {
    const permitidas = esClinicaAprobada(perfil, sesion)
      ? ['/panel-clinica', '/mi-clinica', '/mi-clinica/citas', '/mi-clinica/agenda', '/mi-perfil', '/informacion-util', '/conocenos']
      : ['/mi-clinica', '/informacion-util', '/conocenos']
    return permitidas.includes(pathname) ? limpia : porDefecto
  }

  return porDefecto
}

export function clasificarCuentaRestablecida(sesion, rol, correo) {
  if (!sesion) return 'sin_sesion'
  const correoSesion = (sesion.cuenta?.correo || sesion.cuenta?.correo_acceso || '').trim().toLowerCase()
  const correoRestablecido = String(correo || '').trim().toLowerCase()
  return sesion.tipo === rol && correoSesion && correoSesion === correoRestablecido
    ? 'misma_cuenta'
    : 'otra_cuenta'
}

export function obtenerDestinoMapa(perfil, sesion) {
  const rol = perfil?.rol || sesion?.tipo
  if (rol === ROLES.ADMINISTRADOR) return '/admin/mapa'
  if (rol === ROLES.CLINICA && !esClinicaAprobada(perfil, sesion)) return '/mi-clinica'
  return '/mapa'
}
