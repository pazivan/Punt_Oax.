import { Link } from 'react-router-dom'
import { obtenerDestinoPorRol } from '../../utils/permisos.js'

export default function SesionEnVerificacion({ sesion, onCambiarCuenta }) {
  if (!sesion) return null
  const etiquetas = { usuario: 'Usuario', clinica: 'Clínica', administrador: 'Administrador' }
  return <aside className="auth-sesion-activa" aria-label="Cuenta con sesión abierta">
    <strong>Sesión abierta: {sesion.cuenta?.correo || sesion.cuenta?.correo_acceso || sesion.cuenta?.nombre}</strong>
    <span>{etiquetas[sesion.tipo] || 'Cuenta'}. Verificar un correo no cambia la cuenta con la que estás dentro.</span>
    <div className="auth-sesion-acciones">
      <Link to={obtenerDestinoPorRol(null, sesion)}>Continuar con esta cuenta</Link>
      <button type="button" onClick={() => onCambiarCuenta?.()}>Cerrar sesión e ingresar con otra cuenta</button>
    </div>
  </aside>
}
