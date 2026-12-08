import { useState } from 'react'
import { Trash2, XCircle } from 'lucide-react'
import { enviarConSesion } from '../../api/auth.js'
import CampoPassword from '../CampoPassword.jsx'
import './EliminarClinica.css'

export default function EliminarClinica({ idClinica, idUsuario, nombre, onEliminada, variante = 'cuenta', tipo = 'clinica', deshabilitado = false }) {
  const integrado = variante === 'admin'
  const esRegistro = variante === 'registro'
  const esPerfil = variante === 'perfil'
  const esUsuario = tipo === 'usuario'
  const titulo = esRegistro ? 'Cancelar registro de clínica' : esUsuario ? 'Eliminar usuario' : 'Eliminar clínica'
  const condiciones = esUsuario ? 'No se puede eliminar si tiene citas activas. Sus citas finalizadas o canceladas y los datos de la cuenta se eliminarán permanentemente.' : 'No se puede eliminar si tiene citas activas, cupos habilitados en curso o futuros, o una solicitud pendiente de revisión. Las citas finalizadas o canceladas se eliminarán. Los registros administrativos de revisión y auditoría se conservan.'
  const [abierto, setAbierto] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmado, setConfirmado] = useState(false)
  const [error, setError] = useState('')
  const [procesando, setProcesando] = useState(false)
  async function eliminar(evento) {
    evento.preventDefault()
    if (procesando || deshabilitado || !confirmado) return
    setProcesando(true); setError('')
    try {
      const ruta = esUsuario ? `/api/admin/usuarios/${encodeURIComponent(idUsuario)}` : idClinica ? `/api/admin/clinicas/${encodeURIComponent(idClinica)}` : '/api/clinicas/mi-cuenta'
      const datos = await enviarConSesion(ruta, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      })
      onEliminada(typeof datos?.advertencia === 'string' ? datos.advertencia : '')
    } catch (fallo) { setError(fallo.message || 'No se pudo eliminar la cuenta.') }
    finally { setProcesando(false) }
  }
  function cerrar() { setAbierto(false); setPassword(''); setConfirmado(false); setError('') }
  return <section className={`eliminar-clinica${integrado ? ' admin-panel eliminar-clinica--admin' : esRegistro ? ' eliminar-clinica--registro' : esPerfil ? ' perfil-card eliminar-clinica--perfil' : ''}`} aria-label={titulo}>
    {integrado ? <div className="admin-seccion-titulo"><Trash2 size={19} aria-hidden="true" /><h2>{titulo}</h2></div> : esRegistro ? <div className="eliminar-clinica-registro-titulo"><XCircle size={20} aria-hidden="true" /><h2>{titulo}</h2></div> : esPerfil ? <div className="perfil-card-header"><div className="perfil-card-icon eliminar-clinica-perfil-icon" aria-hidden="true"><Trash2 size={18} /></div><div><h2 className="perfil-card-title">{titulo}</h2><p className="perfil-card-desc">Elimina permanentemente tu clínica, su cuenta de acceso y sus documentos. Esta acción no se puede deshacer.</p></div></div> : <h2>{titulo}</h2>}
    {esPerfil ? <p className="eliminar-clinica-condiciones">{condiciones}</p> : esRegistro ? <p>¿Querías registrarte como usuario? Puedes cancelar este registro antes de enviar la postulación. Se eliminarán permanentemente tu cuenta de clínica, el borrador y sus documentos. Después podrás crear una cuenta de usuario con el mismo correo.</p> : integrado ? <p>{esUsuario ? 'Elimina permanentemente el usuario y su cuenta de acceso.' : 'Elimina permanentemente la clínica, su cuenta de acceso y sus documentos.'} Esta acción no se puede deshacer.</p> : <p>La eliminación es permanente. {condiciones} Sus documentos se eliminarán.</p>}
    {!abierto ? <button type="button" className="eliminar-clinica-boton" disabled={deshabilitado} onClick={() => setAbierto(true)}>{titulo}</button> :
      <form onSubmit={eliminar}>
        <p>{esRegistro ? 'Vas a cancelar el registro y eliminar ' : 'Vas a eliminar '}{nombre ? <strong>{nombre}</strong> : 'tu clínica y su cuenta de acceso'}.</p>
        {integrado && <p className="eliminar-clinica-condiciones">{condiciones}</p>}
        <label htmlFor="eliminar-clinica-password">{integrado ? 'Tu contraseña de administrador' : esPerfil ? 'Contraseña actual de tu cuenta de clínica' : 'Tu contraseña actual'}</label>
        <CampoPassword id="eliminar-clinica-password" etiqueta="contraseña actual" autoComplete="current-password" required disabled={procesando || deshabilitado} value={password} onChange={(e) => setPassword(e.target.value)} />
        <label className="eliminar-clinica-confirmar"><input type="checkbox" disabled={procesando || deshabilitado} checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} /> Entiendo que esta acción no se puede deshacer.</label>
        {error && <p role="alert" className="eliminar-clinica-error">{error}</p>}
        <div className="eliminar-clinica-acciones"><button type="submit" className="eliminar-clinica-boton" disabled={!confirmado || procesando || deshabilitado}>{procesando ? 'Eliminando…' : esRegistro ? 'Sí, cancelar y eliminar cuenta' : 'Eliminar permanentemente'}</button><button type="button" disabled={procesando} onClick={cerrar}>{esRegistro ? 'Seguir con el registro' : 'Cancelar'}</button></div>
      </form>}
  </section>
}
