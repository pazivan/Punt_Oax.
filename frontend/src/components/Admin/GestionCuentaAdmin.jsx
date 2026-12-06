import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Mail, User, CheckCircle2 } from 'lucide-react'
import CampoTelefono from '../CampoTelefono.jsx'
import { actualizarUsuarioAdmin, crearUsuarioAdmin, consultarEdicionAdmin, cambiarCorreoAdmin, reenviarInvitacionAdmin } from '../../api/admin.js'
import './GestionCuentaAdmin.css'

export function FormularioUsuarioAdmin({ idUsuario }) {
  const navigate = useNavigate()
  const [datos, setDatos] = useState({ nombre: '', apellidos: '', telefono: '', correo: '' })
  const [revision, setRevision] = useState(null)
  const [cargando, setCargando] = useState(Boolean(idUsuario))
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  useEffect(() => {
    if (!idUsuario) return
    let activo = true
    consultarEdicionAdmin('usuario', idUsuario).then(respuesta => {
      if (!activo) return
      const u = respuesta.usuario
      setDatos({ nombre: u.nombre || '', apellidos: u.apellidos || '', telefono: u.telefono || '', correo: u.correo || '' })
      setRevision(respuesta.revision)
    }).catch(e => { if (activo) setError(e.message) }).finally(() => { if (activo) setCargando(false) })
    return () => { activo = false }
  }, [idUsuario])
  async function guardar(evento) {
    evento.preventDefault()
    if (ocupado || cargando) return
    setOcupado(true); setError('')
    try {
      const contacto = { nombre: datos.nombre, apellidos: datos.apellidos, telefono: datos.telefono }
      const respuesta = idUsuario
        ? await actualizarUsuarioAdmin(idUsuario, { ...contacto, revision })
        : await crearUsuarioAdmin(datos)
      navigate(`/admin/usuarios/${idUsuario || respuesta.id}`, { replace: true, state: { aviso: respuesta.mensaje } })
    } catch (e) { setError(e.message) }
    finally { setOcupado(false) }
  }
  if (cargando) return <div className="admin-cuerpo" role="status">Consultando los datos del usuario…</div>
  return <div className="admin-cuerpo"><form onSubmit={guardar} className="admin-panel admin-detalle-bloque admin-formulario-cuenta">
    <div className="admin-seccion-titulo"><User size={19} /><h2>{idUsuario ? 'Datos del usuario' : 'Nuevo usuario'}</h2></div>
    {!idUsuario && <p className="admin-formulario-ayuda">La persona recibirá un enlace para verificar su correo y elegir su contraseña. La invitación vence en 48 horas.</p>}
    {error && <p className="admin-formulario-error" role="alert">{error}</p>}
    <fieldset disabled={ocupado || (Boolean(idUsuario) && revision === null)}>
      <div className="ficha-grid">
        <label className="ficha-field"><span>Nombre</span><input autoComplete="given-name" maxLength={60} value={datos.nombre} onChange={e => setDatos({ ...datos, nombre: e.target.value })} /></label>
        <label className="ficha-field"><span>Apellidos</span><input autoComplete="family-name" maxLength={80} value={datos.apellidos} onChange={e => setDatos({ ...datos, apellidos: e.target.value })} /></label>
        <label className="ficha-field"><span>Teléfono</span><CampoTelefono value={datos.telefono} onChange={e => setDatos({ ...datos, telefono: e.target.value })} /></label>
        <label className="ficha-field"><span>Correo electrónico</span><input type="email" autoComplete="email" required maxLength={255} disabled={Boolean(idUsuario)} value={datos.correo} onChange={e => setDatos({ ...datos, correo: e.target.value })} />{idUsuario && <small>Para cambiarlo, usa «Correo de acceso» en la ficha. Se verificará la nueva dirección.</small>}</label>
      </div>
      <div className="admin-formulario-acciones"><button type="submit" className="admin-btn admin-btn--primario">{ocupado ? 'Guardando…' : idUsuario ? 'Guardar cambios' : 'Crear y enviar invitación'}</button><button type="button" className="admin-btn admin-btn--outline" onClick={() => navigate(idUsuario ? `/admin/usuarios/${idUsuario}` : '/admin/usuarios')}>Cancelar</button></div>
    </fieldset>
  </form></div>
}

export function AccesoCuentaAdmin({ tipo, id, correo, verificado }) {
  const [abierto, setAbierto] = useState(false)
  const [nuevoCorreo, setNuevoCorreo] = useState('')
  const [password, setPassword] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState('')
  const [error, setError] = useState('')
  async function ejecutar(evento) {
    evento.preventDefault()
    if (ocupado) return
    setOcupado(true); setError(''); setMensaje('')
    try {
      let respuesta
      if (!abierto && !verificado) respuesta = await reenviarInvitacionAdmin(tipo, id)
      else {
        const edicion = await consultarEdicionAdmin(tipo, id)
        const actual = tipo === 'clinica' ? edicion.clinica.correo_acceso : edicion.usuario.correo
        if (actual !== correo) throw new Error('El correo de la cuenta cambió. Actualiza su ficha antes de continuar.')
        respuesta = await cambiarCorreoAdmin(tipo, id, { correo: nuevoCorreo, password_actual: password, revision: edicion.revision })
      }
      setMensaje(respuesta.mensaje); setAbierto(false); setPassword(''); setNuevoCorreo('')
    } catch (e) { setError(e.message) }
    finally { setOcupado(false) }
  }
  return <section className="admin-panel admin-dictamen admin-acceso-cuenta">
    <div className="admin-seccion-titulo"><Mail size={19} /><h2>Correo de acceso</h2></div>
    <p className="admin-correo-actual">{correo || 'Sin cuenta responsable'}</p>
    <p className="admin-dictamen-ayuda">{verificado ? 'El correo actual se mantiene hasta verificar el nuevo. Al confirmarlo se cerrarán las sesiones de esta cuenta. Si usaba Google, deberá vincularlo nuevamente.' : 'El responsable debe activar su cuenta y establecer su contraseña mediante la invitación.'}</p>
    {mensaje && <p className="admin-formulario-exito" role="status"><CheckCircle2 size={16} />{mensaje}</p>}
    {error && <p className="admin-formulario-error" role="alert">{error}</p>}
    {!abierto ? <div className="admin-acceso-acciones">{!verificado && <form onSubmit={ejecutar}><button type="submit" className="admin-btn admin-btn--outline" disabled={ocupado || !correo}>{ocupado ? 'Enviando…' : 'Enviar invitación'}</button></form>}
      <button type="button" disabled={ocupado || !correo} className="admin-btn admin-btn--outline" onClick={() => { setAbierto(true); setError(''); setMensaje('') }}>{verificado ? 'Cambiar correo' : 'Corregir correo'}</button></div>
        : <form onSubmit={ejecutar} className="admin-formulario-cuenta">
          <fieldset disabled={ocupado}>
            <label>Nuevo correo<input type="email" autoComplete="off" required maxLength={255} value={nuevoCorreo} onChange={e => setNuevoCorreo(e.target.value)} /></label>
            <label>Tu contraseña de administrador<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
            <div className="admin-formulario-acciones"><button type="submit" className="admin-btn admin-btn--primario">{ocupado ? 'Enviando…' : 'Enviar confirmación'}</button><button type="button" className="admin-btn admin-btn--outline" onClick={() => { setAbierto(false); setPassword(''); setNuevoCorreo(''); setError('') }}>Cancelar</button></div>
          </fieldset>
        </form>}
  </section>
}
