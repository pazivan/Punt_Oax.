import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  bloquearDiaClinica, cambiarHorariosClinica, consultarAgendaClinica, desbloquearDiaClinica,
  guardarHorariosAgenda, previsualizarBloqueoDiaClinica, previsualizarBloqueoHorarios,
} from '../../api/auth.js'
import ModalConfirmacion from '../Inicio/ModalConfirmacion.jsx'
import EncabezadoClinica from './EncabezadoClinica.jsx'
import EditorHorarios from './EditorHorarios.jsx'
import GenerarCuposPeriodo from './GenerarCuposPeriodo.jsx'
import CalendarioAgenda from './CalendarioAgenda.jsx'
import { fechaMexico, rangoMes } from '../../utils/calendarioAgenda.js'
import '../Citas/Citas.css'
import './AgendaClinica.css'

export default function AgendaClinica({ sesion, onSalir }) {
  const [agenda, setAgenda] = useState(null)
  const [fecha, setFecha] = useState(fechaMexico)
  const [mes, setMes] = useState(() => fechaMexico().slice(0, 7))
  const [confirmacion, setConfirmacion] = useState(null)
  const [error, setError] = useState('')
  const [mensaje, setMensaje] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [horarios, setHorarios] = useState([])
  const [generarDia, setGenerarDia] = useState(null)
  const [version, setVersion] = useState(0)
  const solicitud = useRef(0)
  const operando = useRef(false)

  const cargar = useCallback(async () => {
    const numero = ++solicitud.current
    const datos = await consultarAgendaClinica(rangoMes(mes))
    if (numero !== solicitud.current) return
    setAgenda(datos)
    setHorarios(datos.horarios)
    setVersion(actual => actual + 1)
  }, [mes])
  useEffect(() => {
    const contador = solicitud
    cargar().catch(fallo => setError(fallo.message))
    return () => { contador.current++ }
  }, [cargar])
  useEffect(() => {
    const refrescar = () => { if (!operando.current) cargar().catch(() => {}) }
    window.addEventListener('focus', refrescar)
    return () => window.removeEventListener('focus', refrescar)
  }, [cargar])

  async function ejecutar(accion) {
    if (operando.current) return
    operando.current = true
    setOcupado(true)
    setError('')
    setMensaje('')
    try {
      const resultado = await accion()
      setMensaje(resultado.mensaje + (resultado.citas_canceladas != null
        ? ` Citas canceladas: ${resultado.citas_canceladas}.` : ''))
      await cargar()
    } catch (fallo) {
      setError(fallo.message || 'No se pudo actualizar la agenda. Actualiza el calendario antes de intentar nuevamente.')
    } finally {
      operando.current = false
      setOcupado(false)
    }
  }

  async function prepararBloqueo(dia, ids) {
    if (operando.current) return
    operando.current = true
    setOcupado(true)
    setError('')
    setMensaje('')
    try {
      const datos = ids
        ? await previsualizarBloqueoHorarios({ fecha: dia, ids_espacios: ids })
        : await previsualizarBloqueoDiaClinica(dia)
      setConfirmacion({ tipo: ids ? 'horarios' : 'dia', datos })
    } catch (fallo) {
      setError(fallo.message || 'No se pudieron consultar las citas afectadas.')
    } finally {
      operando.current = false
      setOcupado(false)
    }
  }

  function cambiarMes(nuevo) {
    if (!rangoMes(nuevo)) return
    setError('')
    setMes(nuevo)
    setFecha(nuevo === fechaMexico().slice(0, 7) ? fechaMexico() : `${nuevo}-01`)
  }

  const consultando = agenda?.consulta.desde !== rangoMes(mes).desde
  const modalAbierto = Boolean(confirmacion)

  return (
    <div className="citas-clinica agenda-clinica">
      <EncabezadoClinica sesion={sesion} onSalir={onSalir} modoPostulacion={false} />
      <main className="citas-contenedor citas-principal agenda-principal">
        <Link to="/mi-clinica/citas" className="agenda-volver">← Mis citas</Link>
        <header className="agenda-encabezado">
          <span className="agenda-eyebrow">CLÍNICA · DISPONIBILIDAD</span>
          <h1>Gestionar agenda</h1>
          <p>Consulta tu calendario, administra horarios y publica cupos sin modificar las citas históricas.</p>
        </header>
        {error && <p role="alert" className="citas-alerta citas-alerta--error">{error}</p>}
        {mensaje && <p role="status" className="citas-alerta citas-alerta--ok">{mensaje}</p>}
        {!agenda && !error && <p className="agenda-cargando">Cargando agenda…</p>}
        {!agenda && error && <button type="button" className="agenda-btn agenda-btn--ghost" onClick={() => cargar().catch(fallo => setError(fallo.message))}>Reintentar calendario</button>}
        {agenda && <>
          <CalendarioAgenda key={`${fecha}|${version}`} agenda={agenda} mes={mes} fecha={fecha}
            consultando={consultando} ocupado={ocupado || modalAbierto} onMes={cambiarMes} onFecha={setFecha}
            onHoy={() => { setMes(agenda.hoy.slice(0, 7)); setFecha(agenda.hoy) }}
            onBloquearDia={dia => prepararBloqueo(dia)}
            onDesbloquearDia={dia => ejecutar(() => desbloquearDiaClinica(dia))}
            onHorarios={(dia, ids, habilitado) => habilitado
              ? ejecutar(() => cambiarHorariosClinica({ fecha: dia, ids_espacios: ids, habilitado }))
              : prepararBloqueo(dia, ids)}
            onRecargar={() => cargar().catch(fallo => setError(fallo.message))}
            onGenerar={(dia, tipo = 'habitual') => {
              setGenerarDia(actual => ({ fecha: dia, tipo, revision: (actual?.revision || 0) + 1 }))
              requestAnimationFrame(() => document.getElementById('agenda-generacion')?.scrollIntoView({ behavior: 'smooth' }))
            }}
          />
          <GenerarCuposPeriodo
            key={`${agenda.hoy}|${JSON.stringify(agenda.horarios)}|${agenda.servicios.map(s => s.id_clinica_servicio).join(',')}|${generarDia?.revision || 0}`}
            periodoInicial={generarDia ? { desde: generarDia.fecha, hasta: generarDia.fecha, tipo: generarDia.tipo } : null}
            agenda={agenda} deshabilitado={ocupado || modalAbierto || consultando} onTrabajando={setOcupado} onGenerados={cargar}
          />
          <section className="agenda-card" aria-label="Horario de atención">
            <div className="agenda-card-titulo">
              <h2>Horario semanal de atención</h2>
              <p>Estas franjas forman el horario habitual. Para abrir fechas u horas excepcionales, utiliza disponibilidad complementaria temporal en el generador, sin modificar la ficha.</p>
            </div>
            <form className="agenda-form" onSubmit={evento => { evento.preventDefault(); ejecutar(() => guardarHorariosAgenda(horarios)) }}>
              <EditorHorarios horarios={horarios} onChange={setHorarios} idPrefijo="agenda" disabled={ocupado || modalAbierto || consultando} />
              <div className="agenda-acciones">
                <button type="submit" className="agenda-btn agenda-btn--primario" disabled={ocupado || modalAbierto || consultando}>Guardar horario</button>
              </div>
            </form>
          </section>
        </>}
      </main>
      {confirmacion && (
        <ModalConfirmacion abierto
          titulo={confirmacion.tipo === 'dia' ? `¿Bloquear el día ${confirmacion.datos.fecha}?` : `¿Bloquear ${confirmacion.datos.ids_espacios.length} horarios?`}
          mensaje={`Citas futuras afectadas: ${confirmacion.datos.citas_afectadas}. Si confirmas, se cancelarán y cada paciente recibirá un aviso. No se modifican otras citas ni se restauran las canceladas.`}
          textoCancelar="Volver" textoConfirmar="Confirmar bloqueo"
          onCancelar={() => setConfirmacion(null)}
          onConfirmar={() => {
            const actual = confirmacion
            setConfirmacion(null)
            ejecutar(() => actual.tipo === 'dia' ? bloquearDiaClinica(actual.datos)
              : cambiarHorariosClinica({ ...actual.datos, habilitado: false }))
          }}
        />
      )}
    </div>
  )
}
