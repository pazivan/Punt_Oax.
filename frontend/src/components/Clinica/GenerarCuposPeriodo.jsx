import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { confirmarGeneracionCupos, previsualizarCuposClinica } from '../../api/auth.js'
import { DIAS } from '../../utils/centros.js'
import { diasConAtencion, intervaloDesde, validarIntervalo, validarTramosTemporales } from '../../utils/periodosAgenda.js'

const fechaLegible = fecha => new Date(`${fecha}T12:00:00Z`).toLocaleDateString('es-MX', { timeZone: 'UTC' })
const MOTIVOS = {
  transcurridos: 'Ya transcurrieron', festivos: 'Festivo nacional', bloqueados: 'Día bloqueado',
  existentes: 'Cupos ya existentes', solapados: 'Se superponen con otro cupo',
}

export default function GenerarCuposPeriodo({ agenda, periodoInicial, deshabilitado, onTrabajando, onGenerados, onCerrar }) {
  const diasDisponibles = diasConAtencion(agenda.horarios)
  const porDia = periodoInicial?.modo === 'dia'
  const diaSeleccionado = porDia ? new Date(`${periodoInicial.desde}T12:00:00Z`).getUTCDay() : null
  const titulo = porDia ? 'Generar cupos para este día' : 'Generar cupos por intervalo'
  const [servicio, setServicio] = useState(agenda.servicios[0]?.id_clinica_servicio || '')
  const [tipo, setTipo] = useState(periodoInicial?.tipo || 'habitual')
  const [tramos, setTramos] = useState([{ apertura: '09:00', cierre: '13:00' }])
  const [desde, setDesde] = useState((periodoInicial || agenda.periodo_predeterminado).desde)
  const [hasta, setHasta] = useState((periodoInicial || agenda.periodo_predeterminado).hasta)
  const [dias, setDias] = useState(porDia ? [diaSeleccionado] : periodoInicial?.tipo === 'complementario' ? [0, 1, 2, 3, 4, 5, 6] : diasDisponibles)
  const [vista, setVista] = useState(null)
  const [error, setError] = useState('')
  const [mensaje, setMensaje] = useState('')
  const [trabajando, setTrabajando] = useState(false)
  const [pagina, setPagina] = useState(0)
  const enviando = useRef(false)
  const servicioActual = agenda.servicios.find(s => s.id_clinica_servicio === servicio)
  const parametros = { id_clinica_servicio: servicio, desde, hasta, dias_semana: dias, tipo,
    ...(tipo === 'complementario' ? { tramos } : {}) }
  const bloqueado = deshabilitado || trabajando
  const nombreServicio = servicioActual?.nombre

  function cambiar(accion) {
    accion()
    setVista(null)
    setPagina(0)
    setError('')
    setMensaje('')
  }

  async function consultar(confirmar = false) {
    if (enviando.current || bloqueado) return
    const errorFechas = validarIntervalo(desde, hasta, agenda.hoy)
    if (errorFechas || !dias.length || !servicio) {
      setError(errorFechas || 'Selecciona un servicio y al menos un día de atención.')
      return
    }
    if (tipo === 'complementario') {
      const fallo = validarTramosTemporales(tramos)
      if (fallo) { setError(fallo); return }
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
        setVista(null)
        setMensaje(resultado.mensaje)
        try { await onGenerados() }
        catch { setError('Los cupos se generaron, pero no se pudo refrescar la agenda. Recarga la página.') }
      } else {
        setVista(await previsualizarCuposClinica(parametros))
        setPagina(0)
      }
    } catch (fallo) {
      setVista(null)
      setError(fallo.message || 'No se pudo preparar la generación de cupos.')
    } finally {
      enviando.current = false
      setTrabajando(false)
      onTrabajando(false)
    }
  }

  return (
    <section id="agenda-generacion" className="agenda-card" aria-label={titulo}>
      <div className="agenda-generacion-encabezado">
        <div className="agenda-card-titulo">
          <h2 tabIndex={-1}>{titulo}</h2>
          <p>{porDia
            ? 'Se generarán cupos únicamente para la fecha seleccionada. Para elegir otro día, selecciónalo en el calendario.'
            : 'El intervalo inicial comprende los próximos 15 días de calendario. Solo se publican cupos en los días y horarios de atención elegidos dentro de ese periodo.'}</p>
        </div>
        <button type="button" className="agenda-btn agenda-btn--ghost" disabled={bloqueado} onClick={onCerrar}>Cerrar generador</button>
      </div>
      {tipo === 'habitual' && (!diasDisponibles.length || (porDia && !diasDisponibles.includes(diaSeleccionado))) && (
        <p className="agenda-ayuda">No hay horario habitual para esta selección. Puedes elegir disponibilidad complementaria temporal o <Link to="/panel-clinica?vista=editar">editar el horario habitual de tu clínica</Link>.</p>
      )}
      <form className="agenda-form" noValidate onSubmit={e => { e.preventDefault(); consultar() }}>
        <fieldset className="agenda-generacion-campos" disabled={bloqueado}>
          <legend className="agenda-ayuda">{porDia ? '1. Elige el servicio y la disponibilidad para este día' : '1. Elige el servicio, las fechas y los días de atención'}</legend>
          <div className="agenda-periodo-fila">
            <label className="agenda-campo"><span>Servicio para generar cupos</span>
              <select value={servicio} onChange={e => cambiar(() => setServicio(e.target.value))} required>
                {agenda.servicios.map(s => <option key={s.id_clinica_servicio} value={s.id_clinica_servicio}>{s.nombre}</option>)}
              </select>
            </label>
            <label className="agenda-campo"><span>Tipo de disponibilidad</span>
              <select value={tipo} onChange={e => cambiar(() => {
                setTipo(e.target.value)
                if (!porDia) setDias(e.target.value === 'complementario' ? [0, 1, 2, 3, 4, 5, 6] : diasDisponibles)
              })}>
                <option value="habitual">Horario habitual</option>
                <option value="complementario">Complementaria temporal</option>
              </select>
            </label>
          </div>
          {tipo === 'complementario' && <>
            <p className="agenda-ayuda">Estos horarios se autorizan únicamente para las fechas elegidas. No cambian el horario habitual ni la ficha de la clínica.</p>
            {tramos.map((tramo, indice) => (
              <div key={indice} className="agenda-periodo-fila">
                <label className="agenda-campo"><span>Apertura temporal {indice + 1}</span>
                  <input type="time" value={tramo.apertura} required onChange={e => cambiar(() =>
                    setTramos(actual => actual.map((t, i) => i === indice ? { ...t, apertura: e.target.value } : t)))} />
                </label>
                <label className="agenda-campo"><span>Cierre temporal {indice + 1}</span>
                  <input type="time" value={tramo.cierre} required onChange={e => cambiar(() =>
                    setTramos(actual => actual.map((t, i) => i === indice ? { ...t, cierre: e.target.value } : t)))} />
                </label>
                {tramos.length > 1 && <button type="button" className="agenda-btn agenda-btn--ghost"
                  onClick={() => cambiar(() => setTramos(actual => actual.filter((_, i) => i !== indice)))}>
                  Quitar tramo temporal {indice + 1}
                </button>}
              </div>
            ))}
            <button type="button" className="agenda-btn agenda-btn--ghost" disabled={tramos.length >= 14}
              onClick={() => cambiar(() => setTramos(actual => [...actual, { apertura: '18:00', cierre: '20:00' }]))}>
              Agregar tramo temporal
            </button>
          </>}
          {porDia ? <label className="agenda-campo"><span>Fecha de generación</span>
            <input type="date" value={desde} readOnly />
          </label> : <>
          <div className="agenda-periodo-fila">
            <label className="agenda-campo"><span>Fecha inicial</span>
              <input type="date" value={desde} min={agenda.hoy} max="9999-12-31" required
                onChange={e => cambiar(() => setDesde(e.target.value))} />
            </label>
            <label className="agenda-campo"><span>Fecha final</span>
              <input type="date" value={hasta} min={desde || agenda.hoy} max="9999-12-31" required
                onChange={e => cambiar(() => setHasta(e.target.value))} />
            </label>
          </div>
          <button className="agenda-btn agenda-btn--ghost" type="button" onClick={() => cambiar(() => {
            const intervalo = intervaloDesde(agenda.hoy)
            setDesde(intervalo.desde)
            setHasta(intervalo.hasta)
          })}>Usar próximos 15 días</button>
          </>}
          {servicioActual?.ultima_generacion_hasta && <p className="agenda-ayuda">
            Último intervalo publicado hasta el {fechaLegible(servicioActual.ultima_generacion_hasta)}. Puedes ampliarlo o completar otros días sin duplicar cupos.
          </p>}
          {!porDia && <div className="agenda-dias-oferta" role="group" aria-label="Días para ofrecer cupos">
            {[1, 2, 3, 4, 5, 6, 0].map(dia => (
              <label key={dia} className={`agenda-dia-oferta ${dias.includes(dia) ? 'is-selected' : ''}`}>
                <input type="checkbox" checked={dias.includes(dia)} disabled={tipo === 'habitual' && !diasDisponibles.includes(dia)}
                  onChange={e => cambiar(() => setDias(actual => e.target.checked ? [...actual, dia] : actual.filter(d => d !== dia)))} />
                {DIAS[dia]}
              </label>
            ))}
          </div>}
          <p className="agenda-ayuda">Se generan cupos de una hora sin alterar reservas ni bloqueos. Los turnos nocturnos registrados no generan cupos nuevos y los tramos temporales no pueden cruzar la medianoche.</p>
          <button className="agenda-btn agenda-btn--ghost" type="submit" disabled={!servicio || !dias.length}>
            {trabajando ? 'Procesando…' : 'Ver cupos a generar'}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert" className="citas-alerta citas-alerta--error">{error}</p>}
      {mensaje && <p role="status" className="citas-alerta citas-alerta--ok">{mensaje}</p>}
      {vista && (
        <div className="agenda-vista-previa" aria-label="Vista previa de cupos">
          <h3>2. Revisa antes de publicar</h3>
          <p><strong>{vista.resumen.cupos_a_crear} cupos nuevos de una hora</strong> para {nombreServicio}, {porDia ? `el ${fechaLegible(vista.resumen.desde)}` : `del ${fechaLegible(vista.resumen.desde)} al ${fechaLegible(vista.resumen.hasta)}`}. Disponibilidad {tipo === 'complementario' ? 'complementaria temporal' : 'habitual'}.</p>
          {vista.resumen.dias.length > 0 && (
            <ul className="agenda-preview-dias">
              {vista.resumen.dias.slice(pagina * 15, (pagina + 1) * 15).map(dia => <li key={dia.fecha}>
                <strong>{fechaLegible(dia.fecha)}</strong>
                <span>{dia.cupos} cupos · inicios de {dia.primera_hora} a {dia.ultima_hora}</span>
              </li>)}
            </ul>
          )}
          {vista.resumen.dias_truncados && (
            <p role="status">El total incluye las {vista.resumen.dias_total} jornadas.
              Se muestran las primeras {vista.resumen.dias.length}; después de publicar puedes consultar todas en el calendario.</p>
          )}
          {vista.resumen.dias.length > 15 && (
            <nav className="agenda-acciones" aria-label="Días de la vista previa">
              <button type="button" className="agenda-btn agenda-btn--ghost" disabled={pagina === 0}
                onClick={() => setPagina(pagina - 1)}>Días anteriores</button>
              <span>Página {pagina + 1} de {Math.ceil(vista.resumen.dias.length / 15)}</span>
              <button type="button" className="agenda-btn agenda-btn--ghost"
                disabled={(pagina + 1) * 15 >= vista.resumen.dias.length}
                onClick={() => setPagina(pagina + 1)}>Días siguientes</button>
            </nav>
          )}
          {Object.entries(vista.resumen.omitidos).some(([, total]) => total > 0) && (
            <dl className="agenda-datos">
              {Object.entries(vista.resumen.omitidos).filter(([, total]) => total > 0).map(([motivo, total]) => (
                <div key={motivo}><dt>{MOTIVOS[motivo]}</dt><dd>{total} cupos omitidos</dd></div>
              ))}
            </dl>
          )}
          {!vista.resumen.cupos_a_crear && <p>No hay cupos nuevos para este periodo y selección de días.</p>}
          <p className="agenda-ayuda">Los intervalos extensos se procesan por lotes. Solo se añaden cupos nuevos: se conservan los deshabilitados y las citas reservadas. Si cambia la disponibilidad, tendrás que revisar otra vista previa.</p>
          <button type="button" className="agenda-btn agenda-btn--primario"
            disabled={bloqueado || !vista.resumen.cupos_a_crear} onClick={() => consultar(true)}>
            Generar {vista.resumen.cupos_a_crear} cupos
          </button>
        </div>
      )}
    </section>
  )
}
