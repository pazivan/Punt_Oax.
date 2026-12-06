import { useState } from 'react'
import { enviarConSesion } from '../../api/auth.js'
import './EliminarClinica.css'

export default function EliminarClinica({ idClinica, nombre, onEliminada }) {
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
      const datos = await enviarConSesion(idClinica ? `/api/admin/clinicas/${encodeURIComponent(idClinica)}` : '/api/clinicas/mi-cuenta', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      })
      onEliminada(typeof datos?.advertencia === 'string' ? datos.advertencia : '')
    } catch (fallo) { setError(fallo.message || 'No se pudo eliminar la clínica.') }
    finally { setProcesando(false) }
  }
  function cerrar() { setAbierto(false); setPassword(''); setConfirmado(false); setError('') }
  return <section className="eliminar-clinica" aria-label="Eliminar clínica">
    <h2>Eliminar clínica</h2>
    <p>La eliminación es permanente. No se puede eliminar si tiene citas o historial de citas, cupos futuros habilitados o una solicitud pendiente de revisión. Sus documentos se eliminarán; los registros históricos y de auditoría se conservan.</p>
    {!abierto ? <button type="button" className="eliminar-clinica-boton" onClick={() => setAbierto(true)}>Eliminar clínica</button> :
      <form onSubmit={eliminar}>
        <p>Vas a eliminar {nombre ? <strong>{nombre}</strong> : 'tu clínica y su cuenta de acceso'}.</p>
        <label htmlFor="eliminar-clinica-password">Tu contraseña actual</label>
        <input id="eliminar-clinica-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <label className="eliminar-clinica-confirmar"><input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} /> Entiendo que esta acción no se puede deshacer.</label>
        {error && <p role="alert" className="eliminar-clinica-error">{error}</p>}
        <div className="eliminar-clinica-acciones"><button type="submit" className="eliminar-clinica-boton" disabled={!confirmado || procesando}>{procesando ? 'Eliminando…' : 'Eliminar permanentemente'}</button><button type="button" disabled={procesando} onClick={cerrar}>Cancelar</button></div>
      </form>}
  </section>
}
