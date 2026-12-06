import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { enviarConSesion } from '../../api/auth.js'
import './EliminarClinica.css'

export default function EliminarClinica({ idClinica, idUsuario, nombre, onEliminada, variante = 'cuenta', tipo = 'clinica' }) {
  const integrado = variante === 'admin'
  const esUsuario = tipo === 'usuario'
  const titulo = esUsuario ? 'Eliminar usuario' : 'Eliminar clínica'
  const condiciones = esUsuario ? 'No se puede eliminar si tiene citas activas. Sus citas finalizadas o canceladas y los datos de la cuenta se eliminarán permanentemente.' : 'No se puede eliminar si tiene citas activas, cupos habilitados en curso o futuros, o una solicitud pendiente de revisión. Las citas finalizadas o canceladas se eliminarán. Los registros administrativos de revisión y auditoría se conservan.'
  const [abierto, setAbierto] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmado, setConfirmado] = useState(false)
  const [error, setError] = useState('')
  const [procesando, setProcesando] = useState(false)
  async function eliminar(evento) {
    evento.preventDefault()
    if (procesando || !confirmado) return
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
  return <section className={`eliminar-clinica${integrado ? ' admin-panel eliminar-clinica--admin' : ''}`} aria-label={titulo}>
    {integrado ? <div className="admin-seccion-titulo"><Trash2 size={19} aria-hidden="true" /><h2>{titulo}</h2></div> : <h2>{titulo}</h2>}
    {integrado ? <p>{esUsuario ? 'Elimina permanentemente el usuario y su cuenta de acceso.' : 'Elimina permanentemente la clínica, su cuenta de acceso y sus documentos.'} Esta acción no se puede deshacer.</p> : <p>La eliminación es permanente. {condiciones} Sus documentos se eliminarán.</p>}
    {!abierto ? <button type="button" className="eliminar-clinica-boton" onClick={() => setAbierto(true)}>{titulo}</button> :
      <form onSubmit={eliminar}>
        <p>Vas a eliminar {nombre ? <strong>{nombre}</strong> : 'tu clínica y su cuenta de acceso'}.</p>
        {integrado && <p className="eliminar-clinica-condiciones">{condiciones}</p>}
        <label htmlFor="eliminar-clinica-password">{integrado ? 'Tu contraseña de administrador' : 'Tu contraseña actual'}</label>
        <input id="eliminar-clinica-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <label className="eliminar-clinica-confirmar"><input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} /> Entiendo que esta acción no se puede deshacer.</label>
        {error && <p role="alert" className="eliminar-clinica-error">{error}</p>}
        <div className="eliminar-clinica-acciones"><button type="submit" className="eliminar-clinica-boton" disabled={!confirmado || procesando}>{procesando ? 'Eliminando…' : 'Eliminar permanentemente'}</button><button type="button" disabled={procesando} onClick={cerrar}>Cancelar</button></div>
      </form>}
  </section>
}
