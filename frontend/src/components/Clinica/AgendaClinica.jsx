import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  bloquearDiaClinica, cambiarCupoClinica, consultarAgendaClinica, guardarHorariosAgenda, previsualizarBloqueoDiaClinica,
} from '../../api/auth.js'
import ModalConfirmacion from '../Inicio/ModalConfirmacion.jsx'
import EncabezadoClinica from './EncabezadoClinica.jsx'
import EditorHorarios from './EditorHorarios.jsx'
import GenerarCuposPeriodo from './GenerarCuposPeriodo.jsx'
import '../Citas/Citas.css'
import './AgendaClinica.css'

const fechaMexico = (valor) => {
  const partes = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(valor))
  const campo = (tipo) => partes.find((parte) => parte.type === tipo).value
  return `${campo('year')}-${campo('month')}-${campo('day')}`
}
const horaMexico = (valor) => new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(valor))

export default function AgendaClinica({ sesion, onSalir }) {
  const [agenda, setAgenda] = useState(null)
  const [dia, setDia] = useState('')
  const [bloqueoPorConfirmar, setBloqueoPorConfirmar] = useState(null)
  const [error, setError] = useState('')
  const [mensaje, setMensaje] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [horarios, setHorarios] = useState([])

  const cargar = useCallback(async () => {
    const datos = await consultarAgendaClinica()
    setAgenda(datos)
    setHorarios(datos.horarios)
  }, [])
  useEffect(() => {
    consultarAgendaClinica().then((datos) => {
      setAgenda(datos)
      setHorarios(datos.horarios)
    }).catch((fallo) => setError(fallo.message))
  }, [])
  useEffect(() => {
    const refrescar = () => cargar().catch(() => {})
    window.addEventListener('focus', refrescar)
    return () => window.removeEventListener('focus', refrescar)
  }, [cargar])

  async function ejecutar(accion) {
    setOcupado(true)
    setError('')
    setMensaje('')
    try {
      const resultado = await accion()
      await cargar()
      setMensaje(resultado.mensaje + (resultado.citas_canceladas != null
        ? ` Citas canceladas: ${resultado.citas_canceladas}.` : ''))
    } catch (fallo) { setError(fallo.message || 'No se pudo actualizar la agenda.') }
    finally { setOcupado(false) }
  }

  async function prepararBloqueo(evento) {
    evento.preventDefault()
    setOcupado(true)
    setError('')
    setMensaje('')
    try {
      setBloqueoPorConfirmar(await previsualizarBloqueoDiaClinica(dia))
    } catch (fallo) {
      setError(fallo.message || 'No se pudieron consultar las citas afectadas.')
    } finally {
      setOcupado(false)
    }
  }

  const limite = agenda?.limite

  return (
    <div className="citas-clinica agenda-clinica">
      <EncabezadoClinica sesion={sesion} onSalir={onSalir} modoPostulacion={false} />
      <main className="citas-contenedor citas-principal agenda-principal">
        <Link to="/mi-clinica/citas" className="agenda-volver">← Mis citas</Link>
        <header className="agenda-encabezado">
          <span className="agenda-eyebrow">CLÍNICA · DISPONIBILIDAD</span>
          <h1>Gestionar agenda</h1>
          <p>Publica cupos de una hora en quincenas de 15 días usando el horario registrado de tu centro. La siguiente quincena se habilita un día antes de que empiece.</p>
        </header>
        {error && <p role="alert" className="citas-alerta citas-alerta--error">{error}</p>}
        {mensaje && <p role="status" className="citas-alerta citas-alerta--ok">{mensaje}</p>}
        {!agenda && !error && <p className="agenda-cargando">Cargando agenda…</p>}
        {agenda && <>
          <section className="agenda-card" aria-label="Horario de atención">
            <div className="agenda-card-titulo">
              <h2>Horario semanal de atención</h2>
              <p>Al cambiarlo, las citas confirmadas se conservan. Los cupos libres que queden fuera del nuevo horario se deshabilitan.</p>
            </div>
            <form className="agenda-form" onSubmit={(evento) => { evento.preventDefault(); ejecutar(() => guardarHorariosAgenda(horarios)) }}>
              <EditorHorarios
                horarios={horarios}
                onChange={setHorarios}
                idPrefijo="agenda"
                disabled={ocupado}
              />
              <div className="agenda-acciones">
                <button type="submit" className="agenda-btn agenda-btn--primario" disabled={ocupado}>Guardar horario</button>
              </div>
            </form>
          </section>

          <GenerarCuposPeriodo
            key={`${agenda.hoy}|${JSON.stringify(agenda.horarios)}|${agenda.servicios.map(s => s.id_clinica_servicio).join(',')}`}
            agenda={agenda} deshabilitado={ocupado} onTrabajando={setOcupado} onGenerados={cargar}
          />

          <section className="agenda-card" aria-label="Bloquear día">
            <div className="agenda-card-titulo">
              <h2>Bloquear un día</h2>
              <p>Al bloquearlo se cancelarán automáticamente las citas futuras de ese día. Las citas canceladas permanecerán en el historial del paciente y de la clínica.</p>
            </div>
            <form className="agenda-form" onSubmit={prepararBloqueo}>
              <div className="agenda-fila agenda-fila--bloqueo">
                <label className="agenda-campo">
                  <span>Fecha</span>
                  <input type="date" value={dia} min={agenda.hoy} max={limite} onChange={(evento) => setDia(evento.target.value)} disabled={ocupado} required />
                </label>
                <button type="submit" className="agenda-btn agenda-btn--peligro" disabled={ocupado}>Bloquear día</button>
              </div>
            </form>
            <dl className="agenda-datos">
              <div>
                <dt>Festivos nacionales</dt>
                <dd>{agenda.festivos.length ? agenda.festivos.map((item) => `${item.fecha} (${item.nombre})`).join(', ') : 'Ninguno en los próximos 60 días.'}</dd>
              </div>
              <div>
                <dt>Días bloqueados</dt>
                <dd>{agenda.bloqueados.length ? agenda.bloqueados.map((item) => item.fecha).join(', ') : 'Ninguno por ahora.'}</dd>
              </div>
            </dl>
          </section>

          <section className="agenda-card" aria-label="Cupos próximos">
            <div className="agenda-card-titulo">
              <h2>Cupos próximos</h2>
              <p>Horarios publicados para los próximos 60 días.</p>
            </div>
            {agenda.espacios.length === 0 ? (
              <p className="agenda-vacio">No hay cupos publicados.</p>
            ) : (
              <ul className="agenda-cupos">
                {agenda.espacios.map((item) => (
                  <li key={item.id_espacio}>
                    <div className="agenda-cupo-info">
                      <strong>{agenda.servicios.find((s) => s.id_clinica_servicio === item.id_clinica_servicio)?.nombre || 'Servicio'}</strong>
                      <span>{fechaMexico(item.fecha_hora_inicio)} · {horaMexico(item.fecha_hora_inicio)} h</span>
                    </div>
                    <div className="agenda-cupo-acciones">
                      <span className={`agenda-estado ${item.ocupado ? 'is-ocupado' : item.habilitado ? 'is-disponible' : 'is-deshabilitado'}`}>
                        {item.ocupado ? 'Reservado' : item.habilitado ? 'Disponible' : 'Deshabilitado'}
                      </span>
                      {item.solo_nocturno && <small>Solo cubierto por un turno nocturno</small>}
                      {!item.ocupado && !item.solo_nocturno && (
                        <button type="button" className="agenda-btn agenda-btn--ghost" disabled={ocupado} onClick={() => ejecutar(() => cambiarCupoClinica(item.id_espacio, !item.habilitado))}>
                          {item.habilitado ? 'Deshabilitar' : 'Habilitar'}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>}
      </main>
      {bloqueoPorConfirmar && (
        <ModalConfirmacion
          abierto
          titulo={`¿Bloquear el día ${bloqueoPorConfirmar.fecha}?`}
          mensaje={`Citas futuras afectadas: ${bloqueoPorConfirmar.citas_afectadas}. Si confirmas, se cancelarán y cada paciente recibirá un aviso.`}
          textoCancelar="Volver"
          textoConfirmar="Confirmar bloqueo"
          onCancelar={() => setBloqueoPorConfirmar(null)}
          onConfirmar={() => {
            setBloqueoPorConfirmar(null)
            ejecutar(() => bloquearDiaClinica(bloqueoPorConfirmar))
          }}
        />
      )}
    </div>
  )
}
