import { useRef, useState } from 'react'
import { confirmarGeneracionCupos, previsualizarCuposClinica } from '../../api/auth.js'
import { DIAS } from '../../utils/centros.js'
import { diasConAtencion } from '../../utils/periodosAgenda.js'

const fechaLegible = fecha => new Date(`${fecha}T12:00:00Z`).toLocaleDateString('es-MX', { timeZone: 'UTC' })
const MOTIVOS = {
  transcurridos: 'Ya transcurrieron', festivos: 'Festivo nacional', bloqueados: 'Día bloqueado',
  existentes: 'Cupos ya existentes', solapados: 'Se superponen con otro cupo',
}

export default function GenerarCuposPeriodo({ agenda, deshabilitado, onTrabajando, onGenerados }) {
  const diasDisponibles = diasConAtencion(agenda.horarios)
  const [servicio, setServicio] = useState(agenda.servicios[0]?.id_clinica_servicio || '')
  const [actualizadas, setActualizadas] = useState({})
  const [dias, setDias] = useState(diasDisponibles)
  const [vista, setVista] = useState(null)
  const [error, setError] = useState('')
  const [mensaje, setMensaje] = useState('')
  const [trabajando, setTrabajando] = useState(false)
  const enviando = useRef(false)
  const servicioActual = agenda.servicios.find(s => s.id_clinica_servicio === servicio)
  const quincena = actualizadas[servicio] || servicioActual?.generacion_quincenal
  const desde = quincena?.desde
  const hasta = quincena?.hasta
  const parametros = { id_clinica_servicio: servicio, desde, hasta, dias_semana: dias }
  const bloqueado = deshabilitado || trabajando
  const disponible = Boolean(quincena?.puede_generar)
  const nombreServicio = servicioActual?.nombre

  function cambiar(accion) {
    accion()
    setVista(null)
    setError('')
    setMensaje('')
  }

  async function consultar(confirmar = false) {
    if (enviando.current || bloqueado || !disponible) return
    if (!desde || !dias.length || !servicio || hasta > agenda.limite || desde < agenda.hoy) {
      setError('Selecciona un servicio, al menos un día y un periodo completo dentro de las fechas permitidas.')
      return
    }
    if (confirmar && !vista) return
    enviando.current = true
    setTrabajando(true)
    onTrabajando(true)
    setError('')
    setMensaje('')
    try {
      if (confirmar) {
        const resultado = await confirmarGeneracionCupos({ ...parametros, huella: vista.huella })
        setActualizadas(actual => ({ ...actual, [servicio]: resultado.generacion_quincenal }))
        setVista(null)
        setMensaje(resultado.mensaje)
        try { await onGenerados() }
        catch { setError('Los cupos se generaron, pero no se pudo refrescar la agenda. Recarga la página.') }
      } else {
        setVista(await previsualizarCuposClinica(parametros))
      }
    } catch (fallo) {
      setVista(null)
      if (fallo.generacion_quincenal) {
        setActualizadas(actual => ({ ...actual, [servicio]: fallo.generacion_quincenal }))
      }
      setError(fallo.message || 'No se pudo preparar la generación de cupos.')
    } finally {
      enviando.current = false
      setTrabajando(false)
      onTrabajando(false)
    }
  }

  return (
    <section className="agenda-card" aria-label="Generar cupos quincenales">
      <div className="agenda-card-titulo">
        <h2>Generar cupos quincenales</h2>
        <p>Usaremos el horario semanal que guardaste en tu ficha para una quincena de 15 días. Cada servicio tiene su propio bloqueo quincenal.</p>
      </div>
      {!diasDisponibles.length && (
        <p className="agenda-ayuda">Guarda primero un horario semanal de atención para generar cupos.</p>
      )}
      <form className="agenda-form" onSubmit={e => { e.preventDefault(); consultar() }}>
        <fieldset className="agenda-generacion-campos" disabled={bloqueado || !diasDisponibles.length}>
          <legend className="agenda-ayuda">1. Elige el servicio y los días de atención</legend>
          <div className="agenda-periodo-fila">
            <label className="agenda-campo"><span>Servicio para generar cupos</span>
              <select value={servicio} onChange={e => cambiar(() => setServicio(e.target.value))} required>
                {agenda.servicios.map(s => <option key={s.id_clinica_servicio} value={s.id_clinica_servicio}>{s.nombre}</option>)}
              </select>
            </label>
            {desde && <div className="agenda-campo">
              <span>Quincena de 15 días</span>
              <strong>{fechaLegible(desde)} al {fechaLegible(hasta)}</strong>
            </div>}
          </div>
          {quincena?.ultima_hasta && <p className="agenda-ayuda">
            Cupos publicados hasta el {fechaLegible(quincena.ultima_hasta)}.
          </p>}
          {!disponible && quincena && <div className="agenda-quincena-bloqueada" role="status">
            La siguiente quincena estará disponible el {fechaLegible(quincena.disponible_desde)}, un día antes de que empiece. No es posible publicar más periodos por adelantado.
          </div>}
          {disponible && <p className="agenda-ayuda">Las fechas se calculan automáticamente. Al confirmar, no podrás generar otra quincena de este servicio hasta el {fechaLegible(hasta)}.</p>}
          <div className="agenda-dias-oferta" role="group" aria-label="Días para ofrecer cupos">
            {[1, 2, 3, 4, 5, 6, 0].map(dia => (
              <label key={dia} className={`agenda-dia-oferta ${dias.includes(dia) ? 'is-selected' : ''}`}>
                <input type="checkbox" checked={dias.includes(dia)} disabled={!disponible || !diasDisponibles.includes(dia)}
                  onChange={e => cambiar(() => setDias(actual => e.target.checked ? [...actual, dia] : actual.filter(d => d !== dia)))} />
                {DIAS[dia]}
              </label>
            ))}
          </div>
          <p className="agenda-ayuda">Los días se refieren a la fecha de inicio de cada cupo. Se respetan las pausas, turnos nocturnos y jornadas de 24 horas. Solo se crean horas completas; no se generan citas automáticamente.</p>
          <button className="agenda-btn agenda-btn--ghost" type="submit" disabled={!disponible || !servicio || !dias.length}>
            {trabajando ? 'Procesando…' : disponible ? 'Ver vista previa' : 'Generación quincenal bloqueada'}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert" className="citas-alerta citas-alerta--error">{error}</p>}
      {mensaje && <p role="status" className="citas-alerta citas-alerta--ok">{mensaje}</p>}
      {vista && (
        <div className="agenda-vista-previa" aria-label="Vista previa de cupos">
          <h3>2. Revisa antes de publicar</h3>
          <p><strong>{vista.resumen.cupos_a_crear} cupos nuevos de una hora</strong> para {nombreServicio}, del {fechaLegible(vista.resumen.desde)} al {fechaLegible(vista.resumen.hasta)}.</p>
          {vista.resumen.dias.length > 0 && (
            <ul className="agenda-preview-dias">
              {vista.resumen.dias.map(dia => <li key={dia.fecha}>
                <strong>{fechaLegible(dia.fecha)}</strong>
                <span>{dia.cupos} cupos · inicios de {dia.primera_hora} a {dia.ultima_hora}</span>
              </li>)}
            </ul>
          )}
          {Object.entries(vista.resumen.omitidos).some(([, total]) => total > 0) && (
            <dl className="agenda-datos">
              {Object.entries(vista.resumen.omitidos).filter(([, total]) => total > 0).map(([motivo, total]) => (
                <div key={motivo}><dt>{MOTIVOS[motivo]}</dt><dd>{total} cupos omitidos</dd></div>
              ))}
            </dl>
          )}
          {!vista.resumen.cupos_a_crear && <p>No hay cupos nuevos para este periodo y selección de días.</p>}
          <p className="agenda-ayuda">Al confirmar se bloqueará toda la quincena de este servicio, aunque selecciones pocos días. Se conservan los cupos deshabilitados y las citas reservadas. Si cambian los horarios o cupos, tendrás que revisar otra vista previa.</p>
          <button type="button" className="agenda-btn agenda-btn--primario"
            disabled={bloqueado || !disponible || !vista.resumen.cupos_a_crear} onClick={() => consultar(true)}>
            Generar {vista.resumen.cupos_a_crear} cupos
          </button>
        </div>
      )}
      {!disponible && quincena && <button className="agenda-btn agenda-btn--ghost" type="button"
        disabled={bloqueado} onClick={() => onGenerados().catch(() => setError('No se pudo actualizar la disponibilidad. Recarga la página.'))}>
        Actualizar disponibilidad
      </button>}
    </section>
  )
}
