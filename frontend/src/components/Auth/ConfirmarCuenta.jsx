import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { validarPassword, PASSWORD_REQUISITOS } from '../../utils/validaciones.js'
import SesionEnVerificacion from './SesionEnVerificacion.jsx'
import CampoPassword from '../CampoPassword.jsx'
import '../../styles/Auth.css'

export default function ConfirmarCuenta({ sesion, onCambiarCuenta }) {
  const { search } = useLocation()
  const parametros = new URLSearchParams(search)
  const token = parametros.get('token') || ''
  const tipo = parametros.get('tipo')
  const [password, setPassword] = useState('')
  const [confirmacion, setConfirmacion] = useState('')
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState('')
  const valido = /^[a-f0-9]{64}$/.test(token) && ['activacion', 'correo'].includes(tipo)
  async function confirmar(evento) {
    evento.preventDefault()
    if (ocupado || !valido) return
    setOcupado(true); setError('')
    try {
      if (tipo === 'activacion' && (!validarPassword(password) || password !== confirmacion)) throw new Error(`${PASSWORD_REQUISITOS} Las contraseñas deben coincidir.`)
      const respuesta = await fetch('/api/auth/confirmar-cuenta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...(tipo === 'activacion' ? { password } : {}) }) })
      const datos = await respuesta.json()
      if (!respuesta.ok) throw new Error(datos.error || 'No se pudo confirmar la cuenta.')
      setPassword(''); setConfirmacion('')
      setMensaje(datos.mensaje)
    } catch (e) { setError(e.message || 'No se pudo conectar con el servidor.') }
    finally { setOcupado(false) }
  }
  return <main className="auth-page-wrapper auth-simple-page auth-recover-page"><div className="auth-main"><section className="auth-right-panel">
    <Link to="/" className="auth-simple-brand"><img src="/logo-puntoax.svg" alt="" className="auth-brand-logo" />PuntOax</Link>
    <h1>{tipo === 'activacion' ? 'Activa tu cuenta' : 'Confirma tu correo'}</h1>
    <SesionEnVerificacion sesion={sesion} onCambiarCuenta={onCambiarCuenta} />
    {mensaje ? <p role="status">{mensaje}</p> : !valido ? <p role="alert">El enlace no es válido. Solicita una nueva invitación a administración.</p> : <form onSubmit={confirmar}>
      <p>{tipo === 'activacion' ? 'Elige tu contraseña para verificar este correo y activar tu cuenta.' : 'Confirma el nuevo correo de tu cuenta. Se cerrarán las sesiones anteriores.'}</p>
      {error && <p role="alert" className="auth-error">{error}</p>}
      {tipo === 'activacion' && <><div className="auth-input-group"><label className="auth-label" htmlFor="activar-password">Nueva contraseña</label><CampoPassword className="auth-input" id="activar-password" etiqueta="nueva contraseña" autoComplete="new-password" required disabled={ocupado} value={password} onChange={e => setPassword(e.target.value)} /><small>{PASSWORD_REQUISITOS}</small></div><div className="auth-input-group"><label className="auth-label" htmlFor="activar-confirmacion">Confirmar contraseña</label><CampoPassword className="auth-input" id="activar-confirmacion" etiqueta="confirmación de contraseña" autoComplete="new-password" required disabled={ocupado} value={confirmacion} onChange={e => setConfirmacion(e.target.value)} /></div></>}
      <button className="auth-submit-btn" disabled={ocupado}>{ocupado ? 'Confirmando…' : tipo === 'activacion' ? 'Activar mi cuenta' : 'Confirmar nuevo correo'}</button>
    </form>}
    <p>{sesion ? <button type="button" className="auth-inline-link" onClick={() => onCambiarCuenta?.()}>Cerrar sesión e ir al acceso</button> : <Link to="/login">Volver al acceso</Link>}</p>
  </section></div></main>
}
