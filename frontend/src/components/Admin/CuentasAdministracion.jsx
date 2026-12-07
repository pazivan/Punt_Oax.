import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { consultarAdministradores, crearAdministrador, gestionarAdministrador } from '../../api/admin.js'
import CampoPassword from '../CampoPassword.jsx'
import './CuentasAdministracion.css'

const VACIO = { nombre: '', correo: '', password: '', confirmacion: '' }

export function EliminarCuentaAdmin({ cuenta, onSalir }) {
  const [abierto, setAbierto] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmado, setConfirmado] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState('')
  async function eliminar(evento) {
    evento.preventDefault()
    if (ocupado || !confirmado) return
    setOcupado(true); setError('')
    try { await gestionarAdministrador('mi-cuenta', 'eliminar', { password }); onSalir() }
    catch (fallo) { setError(fallo.message) }
    finally { setPassword(''); setOcupado(false) }
  }
  return <section className="admin-panel admin-cuentas-propia" aria-label="Eliminar mi cuenta de administración">
    <h2>Eliminar mi cuenta</h2>
    {cuenta.es_principal ? <><p>Antes de eliminar tu cuenta, transfiere la administración principal a otra cuenta activa y verificada.</p><Link className="admin-btn admin-btn--outline" to="/admin/administradores">Gestionar administradores</Link></>
      : <><p>Se eliminará permanentemente tu cuenta de administración y se cerrarán tus sesiones. Las clínicas y los usuarios permanecerán registrados.</p>
        {!abierto ? <button type="button" className="admin-btn admin-btn--peligro-claro" onClick={() => setAbierto(true)}>Eliminar mi cuenta</button>
          : <form className="admin-cuentas-confirmacion" onSubmit={eliminar}>
            <label htmlFor="admin-eliminar-propia">Tu contraseña de administrador</label>
            <CampoPassword id="admin-eliminar-propia" etiqueta="contraseña de administrador" required autoComplete="current-password" value={password} disabled={ocupado} onChange={(e) => setPassword(e.target.value)} />
            <label className="admin-cuentas-check"><input type="checkbox" checked={confirmado} disabled={ocupado} onChange={(e) => setConfirmado(e.target.checked)} />Entiendo que mi cuenta se eliminará permanentemente.</label>
            {error && <p role="alert" className="admin-cuentas-error">{error}</p>}
            <div className="admin-cuentas-acciones"><button className="admin-btn admin-btn--peligro" disabled={ocupado || !confirmado}>Eliminar mi cuenta permanentemente</button><button type="button" className="admin-btn admin-btn--outline" disabled={ocupado} onClick={() => { setAbierto(false); setPassword(''); setConfirmado(false); setError('') }}>Cancelar</button></div>
          </form>}</>}
  </section>
}

export default function CuentasAdministracion({ onSalir }) {
  const [contexto, setContexto] = useState(null)
  const [version, setVersion] = useState(0)
  const [datos, setDatos] = useState(VACIO)
  const [mensaje, setMensaje] = useState('')
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [operacion, setOperacion] = useState(null)
  const [passwordActual, setPasswordActual] = useState('')
  const [confirmado, setConfirmado] = useState(false)
  const confirmacionRef = useRef(null)
  useEffect(() => {
    if (operacion) confirmacionRef.current?.querySelector('input')?.focus()
  }, [operacion])
  useEffect(() => {
    let activo = true
    consultarAdministradores().then((respuesta) => {
      if (!activo) return
      setContexto(respuesta)
      if (respuesta.correo_inicial) setDatos((anterior) => ({ ...anterior, correo: respuesta.correo_inicial }))
    }).catch((fallo) => { if (activo) setError(fallo.message) })
    return () => { activo = false }
  }, [version])
  function actualizar(e) { setDatos((anterior) => ({ ...anterior, [e.target.name]: e.target.value })) }
  function elegir(cuenta, accion) {
    setOperacion({ cuenta, accion }); setPasswordActual(''); setConfirmado(false); setError(''); setMensaje('')
  }
  async function crear(evento) {
    evento.preventDefault()
    if (ocupado) return
    setError(''); setMensaje('')
    if (datos.password !== datos.confirmacion) { setError('Las contraseñas no coinciden.'); return }
    setOcupado(true)
    try {
      const respuesta = await crearAdministrador({ nombre: datos.nombre, correo: datos.correo, password: datos.password })
      setMensaje(`Se creó la cuenta de ${respuesta.administrador.nombre}. Debe verificar su correo con el código enviado antes de iniciar sesión.`)
      setDatos(VACIO); setVersion((n) => n + 1)
    } catch (fallo) { setError(fallo.message); setVersion((n) => n + 1) }
    finally { setOcupado(false) }
  }
  async function confirmar(evento) {
    evento.preventDefault()
    if (ocupado || !confirmado || !operacion) return
    setOcupado(true); setError(''); setMensaje('')
    try {
      const respuesta = await gestionarAdministrador(operacion.cuenta.id_administrador, operacion.accion, {
        password: passwordActual, ...(operacion.accion === 'estado' ? { activo: !operacion.cuenta.activo } : {}),
      })
      setOperacion(null); setConfirmado(false); setMensaje(respuesta.mensaje)
      if (operacion.accion === 'principal') onSalir()
      else setVersion((n) => n + 1)
    } catch (fallo) { setError(fallo.message) }
    finally { setPasswordActual(''); setOcupado(false) }
  }
  const etiqueta = operacion?.accion === 'principal' ? 'Transferir administración principal' : operacion?.accion === 'estado' ? operacion.cuenta.activo ? 'Desactivar cuenta' : 'Activar cuenta' : 'Eliminar cuenta'
  return <div className="admin-cuerpo admin-cuentas">
    {error && <div className="admin-aviso admin-aviso--error" role="alert">{error}</div>}
    {mensaje && <div className="admin-aviso admin-aviso--exito" role="status">{mensaje}</div>}
    {!contexto ? <><p role="status">Consultando permisos de administración…</p>{error && <button className="admin-btn admin-btn--outline" onClick={() => { setError(''); setVersion((n) => n + 1) }}>Reintentar</button>}</>
      : <>
        <section className="admin-panel admin-cuentas-intro"><h2>Administración del equipo</h2>
          <p>{contexto.es_principal ? 'Tú administras las cuentas del equipo. Los demás administradores mantienen las funciones de gestión de clínicas y usuarios.' : 'Solo el administrador principal puede gestionar las cuentas del equipo. Puedes consultar o eliminar tu propia cuenta desde Mi perfil.'}</p>
          {contexto.es_principal && <p><strong>{contexto.adicionales} de {contexto.limite_adicionales} cuentas adicionales</strong>. Las cuentas desactivadas y sin verificar también cuentan para este límite.</p>}
          {contexto.principal_pendiente && <p>La cuenta principal ya está creada y tiene pendiente verificar su correo. Puede solicitar otro código desde el inicio de sesión.</p>}
          {!contexto.es_principal && !contexto.correo_inicial && !contexto.principal_pendiente && <Link className="admin-btn admin-btn--outline" to="/admin/perfil">Ir a mi perfil</Link>}
          {contexto.correo_inicial && <p>Primero crea la cuenta principal con <strong>{contexto.correo_inicial}</strong>. Su titular deberá verificar ese correo antes de gestionar el equipo.</p>}
        </section>
        {contexto.puede_crear && <section className="admin-panel admin-alta"><div className="admin-panel-header"><div><h2>{contexto.correo_inicial ? 'Crear administrador principal' : 'Nuevo administrador'}</h2><p>La nueva cuenta debe verificar su correo para acceder.</p></div></div>
          <form className="admin-alta-form" onSubmit={crear}>
            <label htmlFor="admin-nombre">Nombre completo</label><input id="admin-nombre" name="nombre" value={datos.nombre} onChange={actualizar} maxLength={150} required autoComplete="name" disabled={ocupado} />
            <label htmlFor="admin-correo">Correo electrónico</label><input id="admin-correo" type="email" name="correo" value={datos.correo} onChange={actualizar} maxLength={255} required autoComplete="email" readOnly={Boolean(contexto.correo_inicial)} disabled={ocupado} />
            <label htmlFor="admin-password">Contraseña</label><CampoPassword id="admin-password" etiqueta="contraseña del nuevo administrador" name="password" value={datos.password} onChange={actualizar} minLength={8} required autoComplete="new-password" aria-describedby="admin-password-ayuda" disabled={ocupado} />
            <p id="admin-password-ayuda">Mínimo 8 caracteres, una mayúscula, un número y un símbolo; máximo 72 bytes.</p>
            <label htmlFor="admin-confirmacion">Confirmar contraseña</label><CampoPassword id="admin-confirmacion" etiqueta="confirmación de contraseña" name="confirmacion" value={datos.confirmacion} onChange={actualizar} required autoComplete="new-password" disabled={ocupado} />
            <button className="admin-btn admin-btn--primario" disabled={ocupado}>{ocupado ? 'Creando cuenta…' : contexto.correo_inicial ? 'Crear cuenta principal' : 'Crear administrador'}</button>
          </form>
        </section>}
        {contexto.es_principal && <section className="admin-panel admin-cuentas-listado" aria-label="Cuentas de administración"><h2>Cuentas del equipo</h2>
          <ul>{contexto.administradores.map((cuenta) => <li key={cuenta.id_administrador}>
            <div className="admin-cuentas-datos"><h3>{cuenta.nombre}{cuenta.id_administrador === contexto.cuenta_id ? ' (tú)' : ''}</h3><p>{cuenta.correo}</p><div className="admin-cuentas-estados"><span className="admin-estado">{cuenta.es_principal ? 'Principal' : 'Administrador'}</span><span className={`admin-estado admin-estado--${cuenta.activo ? 'aprobada' : 'rechazada'}`}>{cuenta.activo ? 'Activa' : 'Desactivada'}</span><span className={`admin-estado admin-estado--${cuenta.correo_verificado_en ? 'aprobada' : 'pendiente'}`}>{cuenta.correo_verificado_en ? 'Correo verificado' : 'Correo sin verificar'}</span></div></div>
            {!cuenta.es_principal && <div className="admin-cuentas-acciones"><button className="admin-btn admin-btn--outline" disabled={ocupado} onClick={() => elegir(cuenta, 'estado')}>{cuenta.activo ? 'Desactivar' : 'Activar'}</button><button className="admin-btn admin-btn--peligro-claro" disabled={ocupado} onClick={() => elegir(cuenta, 'eliminar')}>Eliminar</button>{cuenta.activo && cuenta.correo_verificado_en && <button className="admin-btn admin-btn--outline" disabled={ocupado} onClick={() => elegir(cuenta, 'principal')}>Hacer principal</button>}</div>}
          </li>)}</ul>
        </section>}
        {operacion && <section ref={confirmacionRef} className="admin-panel admin-cuentas-confirmar" aria-label={etiqueta}>
          <h2>{etiqueta}</h2><p>Cuenta: <strong>{operacion.cuenta.nombre}</strong> ({operacion.cuenta.correo}).</p>
          <p>{operacion.accion === 'principal' ? 'La otra cuenta tendrá el control del equipo. Tú pasarás a ser un administrador adicional. Ambas cuentas deberán iniciar sesión de nuevo.' : operacion.accion === 'eliminar' ? 'La eliminación es permanente. Sus sesiones se cerrarán. Las clínicas y los usuarios permanecerán registrados.' : operacion.cuenta.activo ? 'Se cerrarán sus sesiones y no podrá acceder hasta que vuelvas a activar su cuenta.' : 'La cuenta podrá iniciar sesión nuevamente con sus credenciales.'}</p>
          <form className="admin-cuentas-confirmacion" onSubmit={confirmar}>
            <label htmlFor="admin-password-actual">Tu contraseña de administrador principal</label><CampoPassword id="admin-password-actual" etiqueta="contraseña de administrador principal" required autoComplete="current-password" value={passwordActual} disabled={ocupado} onChange={(e) => setPasswordActual(e.target.value)} />
            <label className="admin-cuentas-check"><input type="checkbox" checked={confirmado} disabled={ocupado} onChange={(e) => setConfirmado(e.target.checked)} />Confirmo esta operación.</label>
            <div className="admin-cuentas-acciones"><button className="admin-btn admin-btn--peligro" disabled={ocupado || !confirmado}>{ocupado ? 'Procesando…' : etiqueta}</button><button className="admin-btn admin-btn--outline" type="button" disabled={ocupado} onClick={() => { setOperacion(null); setPasswordActual(''); setConfirmado(false); setError('') }}>Cancelar</button></div>
          </form>
        </section>}
      </>}
  </div>
}
