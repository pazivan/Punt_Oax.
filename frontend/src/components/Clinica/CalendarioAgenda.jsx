import { useState } from 'react'
import { Check } from 'lucide-react'
import { celdasMes, moverMes, resumenDia, tipoFranja } from '../../utils/calendarioAgenda.js'

const fechaLegible = fecha => new Date(`${fecha}T12:00:00Z`).toLocaleDateString('es-MX', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
})

export default function CalendarioAgenda({
  agenda, mes, fecha, ocupado, consultando, onMes, onFecha, onHoy, onBloquearDia,
  onDesbloquearDia, onHorarios, onGenerar, onGenerarPeriodo, onRecargar, accionGeneracion,
}) {
  const [seleccion, setSeleccion] = useState([])
  const celdas = celdasMes(mes)
  const dias = new Map(celdas.filter(Boolean).map(dia => [dia, resumenDia(dia, agenda)]))
  const detalle = dias.get(fecha) || resumenDia(fecha, agenda)
  const seleccionados = detalle.cupos.filter(c => seleccion.includes(c.id_espacio))
  const bloqueado = ocupado || consultando
  const pasado = fecha < agenda.hoy
  const puedeAbrir = cupo => cupo.es_futuro && !cupo.ocupado && !cupo.solo_nocturno &&
    !detalle.bloqueado && !detalle.festivo && tipoFranja(cupo, agenda.horarios) !== 'Fuera de horario'
  const nombreServicio = cupo => agenda.servicios.find(s => s.id_clinica_servicio === cupo.id_clinica_servicio)?.nombre || 'Servicio'
  const estadoCupo = cupo => {
    if (cupo.ocupado) return { completada: 'Completada', no_asistio: 'No asistió' }[cupo.estado_cita] || 'Reservado'
    if (!cupo.es_futuro) return 'Transcurrido'
    if (detalle.bloqueado) return 'Jornada bloqueada'
    if (!cupo.habilitado_individual) return 'Bloqueado individualmente'
    if (detalle.festivo) return 'Día no laborable'
    if (cupo.solo_nocturno || tipoFranja(cupo, agenda.horarios) === 'Fuera de horario') return 'Fuera de horario'
    return 'Disponible'
  }

  return (
    <section className="agenda-card agenda-calendario" aria-label="Calendario de agenda">
       <div className="agenda-card-titulo">
         <h2 id="agenda-calendario-titulo" tabIndex={-1}>Tu calendario de atención</h2>
         <p>Selecciona un día para consultar sus horarios o administrar su disponibilidad.</p>
         {!agenda.horarios.length && <p>Los cupos legados conservan su disponibilidad y sus bloqueos.
           Para generar cupos habituales guarda primero un horario; para disponibilidad temporal indica sus tramos.</p>}
      </div>
      <div className="agenda-calendario-barra">
        <button type="button" className="agenda-btn agenda-btn--ghost" aria-label="Mes anterior"
          disabled={ocupado || !moverMes(mes, -1)} onClick={() => onMes(moverMes(mes, -1))}>←</button>
        <label className="agenda-campo"><span>Mes de agenda</span>
          <input type="month" value={mes} min="0001-01" max="9999-12" disabled={ocupado}
            onChange={e => onMes(e.target.value)} />
        </label>
        <button type="button" className="agenda-btn agenda-btn--ghost" aria-label="Mes siguiente"
          disabled={ocupado || !moverMes(mes, 1)} onClick={() => onMes(moverMes(mes, 1))}>→</button>
        <button type="button" className="agenda-btn agenda-btn--ghost" disabled={ocupado} onClick={onHoy}>Hoy</button>
      </div>
      <ul className="agenda-calendario-leyenda" aria-label="Leyenda de estados">
        <li><i className="agenda-punto is-disponible" />Disponible</li>
        <li><i className="agenda-punto is-reservado" />Reservado</li>
        <li><i className="agenda-punto is-bloqueado" />Bloqueado</li>
        <li><i className="agenda-punto is-vacio" />Sin generar</li>
      </ul>
      {consultando && <p role="status">Consultando el mes seleccionado…</p>}
      <table className="agenda-calendario-mes" aria-label={`Calendario ${mes}`} aria-busy={consultando}>
        <thead><tr>{['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map(dia => <th key={dia} scope="col">{dia}</th>)}</tr></thead>
        <tbody>
          {Array.from({ length: celdas.length / 7 }, (_, semana) => (
            <tr key={semana}>
              {celdas.slice(semana * 7, semana * 7 + 7).map((dia, columna) => {
                if (!dia) return <td key={`vacio-${columna}`} />
                const info = dias.get(dia)
                const cerrado = info.bloqueado || info.festivo
                const estados = cerrado ? ['Bloqueado'] : [
                  ...(info.disponibles ? ['Disponible'] : []), ...(info.reservados ? ['Reservado'] : []),
                  ...(info.individuales ? ['Bloqueado'] : []), ...(!info.cupos.length ? ['Sin generar'] : []),
                ]
                const etiqueta = `${dia}, ${fechaLegible(dia)}. ${estados.join(', ') || 'Histórico o fuera de horario'}. ${info.disponibles} disponibles, ${info.reservados} reservados`
                return (
                  <td key={dia}>
                    <button type="button" className={`agenda-calendario-dia ${dia === fecha ? 'is-elegido' : ''} ${dia < agenda.hoy ? 'is-pasado' : ''}`}
                      aria-label={etiqueta} aria-pressed={dia === fecha} aria-current={dia === agenda.hoy ? 'date' : undefined}
                      disabled={bloqueado} onClick={() => onFecha(dia)}>
                      <span>{Number(dia.slice(-2))}</span>
                      <span className="agenda-calendario-indicadores" aria-hidden="true">
                        {estados.map(estado => <i key={estado} className={`agenda-punto ${{
                          Disponible: 'is-disponible', Reservado: 'is-reservado', Bloqueado: 'is-bloqueado', 'Sin generar': 'is-vacio',
                        }[estado]}`} />)}
                      </span>
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <section className="agenda-calendario-detalle" aria-label="Detalle del día" aria-busy={consultando}>
        <div className="agenda-card-titulo">
          <h3>{fechaLegible(fecha)}</h3>
          <p>{consultando ? 'Actualizando horarios…' : `${detalle.disponibles} disponibles · ${detalle.reservados} reservados · ${detalle.finalizados} atenciones finalizadas`}</p>
          {detalle.bloqueado && <p className="agenda-aviso-bloqueo">Jornada bloqueada. Los bloqueos individuales se conservarán al desbloquearla.</p>}
          {detalle.festivo && <p className="agenda-aviso-bloqueo">{detalle.festivo}: no se ofrecen cupos.</p>}
          {pasado && <p>Consulta histórica de solo lectura.</p>}
        </div>
        <div className="agenda-calendario-acciones">
          {detalle.bloqueado ? (
            <button type="button" className="agenda-btn agenda-btn--ghost" disabled={bloqueado || pasado}
              onClick={() => onDesbloquearDia(fecha)}>Desbloquear día</button>
          ) : (
            <button type="button" className="agenda-btn agenda-btn--peligro" disabled={bloqueado || pasado}
              onClick={() => onBloquearDia(fecha)}>Bloquear día</button>
          )}
          <button type="button" className={`agenda-btn agenda-btn--${accionGeneracion === 'dia' ? 'primario' : 'ghost'}`}
            aria-pressed={accionGeneracion === 'dia'}
            disabled={bloqueado || pasado || detalle.bloqueado || Boolean(detalle.festivo)}
            onClick={() => onGenerar(fecha)}>{accionGeneracion === 'dia' && <Check size={16} aria-hidden="true" />}Generar para este día</button>
          <button type="button" className={`agenda-btn agenda-btn--${accionGeneracion === 'temporal' ? 'primario' : 'ghost'}`}
            aria-pressed={accionGeneracion === 'temporal'}
            disabled={bloqueado || pasado || detalle.bloqueado || Boolean(detalle.festivo)}
            onClick={() => onGenerar(fecha, 'complementario')}>{accionGeneracion === 'temporal' && <Check size={16} aria-hidden="true" />}Añadir disponibilidad temporal</button>
          <button type="button" className={`agenda-btn agenda-btn--${accionGeneracion === 'intervalo' ? 'primario' : 'ghost'}`}
            aria-pressed={accionGeneracion === 'intervalo'} disabled={bloqueado}
            onClick={onGenerarPeriodo}>{accionGeneracion === 'intervalo' && <Check size={16} aria-hidden="true" />}Añadir rango de 15 días</button>
          <button type="button" className="agenda-btn agenda-btn--ghost" disabled={bloqueado} onClick={onRecargar}>Actualizar calendario</button>
        </div>
        {!consultando && !detalle.cupos.length && <p className="agenda-vacio">No hay cupos generados para esta fecha.</p>}
        {!consultando && detalle.cupos.length > 0 && <>
          <div className="agenda-calendario-seleccion" role="group" aria-label="Administrar horarios seleccionados">
            <span>{seleccion.length} horarios seleccionados</span>
            <button type="button" className="agenda-btn agenda-btn--peligro" disabled={bloqueado || !seleccion.length}
              onClick={() => onHorarios(fecha, seleccion, false)}>Bloquear seleccionados</button>
            <button type="button" className="agenda-btn agenda-btn--ghost"
              disabled={bloqueado || !seleccionados.length || !seleccionados.every(puedeAbrir)}
              onClick={() => onHorarios(fecha, seleccion, true)}>Desbloquear seleccionados</button>
            <button type="button" className="agenda-btn agenda-btn--ghost" disabled={bloqueado || !seleccion.length}
              onClick={() => setSeleccion([])}>Limpiar selección</button>
          </div>
          <ul className="agenda-cupos agenda-calendario-cupos">
            {detalle.cupos.map(cupo => {
              const tipo = tipoFranja(cupo, agenda.horarios)
              const nombre = `${cupo.hora_local} · ${nombreServicio(cupo)}`
              return (
                <li key={cupo.id_espacio}>
                  <label className="agenda-calendario-cupo">
                    <input type="checkbox" checked={seleccion.includes(cupo.id_espacio)}
                      disabled={bloqueado || !cupo.es_futuro} aria-label={`Seleccionar ${nombre}`}
                      onChange={e => setSeleccion(actual => e.target.checked
                        ? [...actual, cupo.id_espacio] : actual.filter(id => id !== cupo.id_espacio))} />
                    <span><strong>{nombre}</strong>
                      <span className={`agenda-tipo-franja ${tipo === 'Complementario' ? 'is-complementario' : ''}`}>{tipo}</span>
                      {cupo.tiene_canceladas && <small>Hay citas canceladas en el historial; no se restauran.</small>}
                    </span>
                  </label>
                  <div className="agenda-cupo-acciones">
                    <span className={`agenda-estado ${cupo.ocupado ? 'is-ocupado' : estadoCupo(cupo) === 'Disponible' ? 'is-disponible' : 'is-deshabilitado'}`}>{estadoCupo(cupo)}</span>
                    {cupo.es_futuro && <button type="button" className="agenda-btn agenda-btn--ghost"
                      aria-label={`${cupo.habilitado_individual ? 'Bloquear' : 'Desbloquear'} horario ${nombre}`}
                      disabled={bloqueado || (!cupo.habilitado_individual && !puedeAbrir(cupo))}
                      onClick={() => onHorarios(fecha, [cupo.id_espacio], !cupo.habilitado_individual)}>
                      {cupo.habilitado_individual ? 'Bloquear' : 'Desbloquear'}
                    </button>}
                  </div>
                </li>
              )
            })}
          </ul>
        </>}
      </section>
    </section>
  )
}
