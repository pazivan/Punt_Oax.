const RUTAS_ASISTENTE = new Set([
  '/inicio',
  '/mapa',
  '/informacion-util',
  '/agendar-cita',
  '/mis-citas',
  '/mi-perfil',
])

export function debeMostrarAsistente({ pathname, sesion, perfil, verificandoPerfil, errorPerfil }) {
  return Boolean(
    sesion?.token &&
    sesion.tipo === 'usuario' &&
    perfil?.rol === 'usuario' &&
    !verificandoPerfil &&
    !errorPerfil &&
    RUTAS_ASISTENTE.has(pathname)
  )
}
