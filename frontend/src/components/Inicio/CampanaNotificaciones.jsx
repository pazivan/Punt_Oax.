import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bell,
  CalendarClock,
  Clock3,
  MapPin,
  X,
} from 'lucide-react';
import { consultarCitasUsuario, consultarAvisosClinica, consultarSolicitudesAvisosAdmin } from '../../api/auth.js';
import { avisosMostrados } from '../../utils/avisosNotificaciones.js';
import useAvisosPendientes from '../../utils/useAvisosPendientes.js';
import {
  calcularTiempoRestanteCita,
  filtrarCitas,
  formatearFechaCita,
} from '../../utils/citasClinica.js';
import {
  bloquearScrollFondo,
  cerrarOtrasCapas,
  establecerCapaActiva,
  registrarCierreCapa,
} from '../../utils/uiOverlays.js';

const SIN_CITAS = [];

function detectarMovilNotif() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(max-width: 768px)').matches;
}

/**
 * CampanaNotificaciones - Módulo de notificaciones y recordatorios de citas próximas
 * en el encabezado para pacientes autenticados.
 * En móvil se presenta como panel centrado en portal para evitar recortes laterales
 * o interferencias con el encabezado y el asistente IA.
 */
export default function CampanaNotificaciones({ sesion, citasPreCargadas = null, enPostulacion = false, recargaTrigger = 0, onActualizar }) {
  const esUsuarioNormal = !sesion?.tipo || sesion?.tipo === 'usuario';
  const esClinica = sesion?.tipo === 'clinica';
  const esAdministrador = sesion?.tipo === 'administrador';
  const cuentaId = sesion?.cuenta?.id;
  const [abierto, setAbierto] = useState(false);
  const [esMovil, setEsMovil] = useState(detectarMovilNotif);
  const [citasInternas, setCitasInternas] = useState(null);
  const [solicitudesInternas, setSolicitudesInternas] = useState(null);
  const [reservasInternas, setReservasInternas] = useState(null);
  const [errorCitas, setErrorCitas] = useState(false);
  const [avisosCargados, setAvisosCargados] = useState(null);
  const [errorReconocer, setErrorReconocer] = useState(false);
  const [reintento, setReintento] = useState(0);
  const { pendientes, reconocer } = useAvisosPendientes(sesion);
  const identidad = `${sesion?.tipo}:${cuentaId}:${sesion?.token}`;
  const [cargando, setCargando] = useState(
    () => Boolean((esUsuarioNormal && !Array.isArray(citasPreCargadas)) || esClinica || esAdministrador)
  );
  const [ahora, setAhora] = useState(() => Date.now());
  const contenedorRef = useRef(null);
  const botonCampanaRef = useRef(null);
  const panelRef = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 768px)');
    const actualizar = (ev) => setEsMovil(Boolean(ev.matches));
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', actualizar);
      return () => mq.removeEventListener('change', actualizar);
    }
    mq.addListener(actualizar);
    return () => mq.removeListener(actualizar);
  }, []);

  useEffect(() => {
    const desregistrar = registrarCierreCapa('notificaciones', () => setAbierto(false));
    return () => {
      desregistrar();
      establecerCapaActiva('notificaciones', false);
    };
  }, []);

  useEffect(() => {
    establecerCapaActiva('notificaciones', abierto);
    if (abierto) cerrarOtrasCapas('notificaciones');
    if (abierto && esMovil) {
      return bloquearScrollFondo();
    }
    return undefined;
  }, [abierto, esMovil]);

  useEffect(() => {
    if (!esClinica && !esAdministrador && (!esUsuarioNormal || (!abierto && Array.isArray(citasPreCargadas)))) return undefined;
    let activo = true;
    let consultando = false;
    const actualizar = async (segundoPlano) => {
      if (!activo || consultando) return;
      consultando = true;
      try {
        let avisos;
        if (esClinica || esAdministrador) {
          const consultar = esAdministrador ? consultarSolicitudesAvisosAdmin : consultarAvisosClinica;
          const res = await consultar({ segundoPlano });
          if (!activo) return;
          if (!Array.isArray(res?.solicitudes)) throw new Error('Respuesta incompleta');
          if (esClinica && !Array.isArray(res?.reservas)) throw new Error('Respuesta incompleta');
          setSolicitudesInternas({ identidad, solicitudes: res.solicitudes });
          if (esClinica) setReservasInternas({ identidad, reservas: res.reservas });
          avisos = avisosMostrados(esAdministrador ? { solicitudesAdministracion: res.solicitudes } : { solicitudes: res.solicitudes, reservas: res.reservas });
        } else {
          const res = await consultarCitasUsuario({ forzar: abierto, segundoPlano });
          if (!activo) return;
          if (!Array.isArray(res?.citas)) throw new Error('Respuesta incompleta');
          setCitasInternas({ identidad, precarga: citasPreCargadas, citas: res.citas });
          avisos = avisosMostrados({ citas: res.citas });
          setAhora(Date.now());
        }
        setErrorCitas(false);
        if (abierto) setAvisosCargados(actual => actual?.identidad === identidad &&
          JSON.stringify(actual.avisos) === JSON.stringify(avisos) ? actual : { identidad, avisos });
      } catch {
        if (activo) setErrorCitas(true);
      } finally {
        consultando = false;
        if (activo) setCargando(false);
      }
    };
    const refrescarVisible = (evento) => {
      if (document.visibilityState === 'hidden') return;
      // Un panel que recibió la respuesta en segundo plano aún no se ha visto.
      if (evento?.type === 'visibilitychange') setAvisosCargados(null);
      actualizar(true);
    };
    actualizar(!abierto);
    // El panel abierto también debe recibir cambios; actualizar solo el contador deja datos antiguos.
    const intervalo = abierto ? setInterval(refrescarVisible, 10000) : null;
    if (abierto) {
      window.addEventListener('focus', refrescarVisible);
      window.addEventListener('online', refrescarVisible);
      document.addEventListener('visibilitychange', refrescarVisible);
    }
    return () => {
      activo = false;
      clearInterval(intervalo);
      window.removeEventListener('focus', refrescarVisible);
      window.removeEventListener('online', refrescarVisible);
      document.removeEventListener('visibilitychange', refrescarVisible);
    };
  }, [esUsuarioNormal, esClinica, esAdministrador, citasPreCargadas, abierto, cuentaId, identidad, recargaTrigger]);

  // El efecto corre después de presentar el panel cargado. No reconoce precargas,
  // páginas no recibidas ni avisos posteriores a esta respuesta.
  useEffect(() => {
    if (!abierto || cargando || errorCitas || document.visibilityState === 'hidden' || avisosCargados?.identidad !== identidad) return undefined;
    let activo = true;
    reconocer(avisosCargados.avisos)
      .then(() => { if (activo) setErrorReconocer(false); })
      .catch(() => { if (activo) setErrorReconocer(true); });
    return () => { activo = false; };
  }, [abierto, cargando, errorCitas, avisosCargados, identidad, reconocer, reintento]);

  // Actualiza el reloj cada minuto para mantener al día el cálculo de "cuánto falta"
  useEffect(() => {
    const intervalo = setInterval(() => {
      setAhora(Date.now());
    }, 60000);
    return () => clearInterval(intervalo);
  }, []);

  useEffect(() => {
    if (!abierto) return undefined;
    function manejarClickFuera(e) {
      const dentroBoton = contenedorRef.current?.contains(e.target);
      const dentroPanel = panelRef.current?.contains(e.target);
      if (!dentroBoton && !dentroPanel) {
        setAbierto(false);
      }
    }
    function manejarEscape(e) {
      if (e.key === 'Escape') {
        setAbierto(false);
        botonCampanaRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', manejarClickFuera);
    document.addEventListener('keydown', manejarEscape);
    return () => {
      document.removeEventListener('mousedown', manejarClickFuera);
      document.removeEventListener('keydown', manejarEscape);
    };
  }, [abierto]);

  const cerrarPanel = () => {
    setAbierto(false);
    botonCampanaRef.current?.focus();
  };

  const renderPanelEnCapa = (contenidoPanel) => {
    if (!abierto) return null;
    if (esMovil && typeof document !== 'undefined' && document.body) {
      return createPortal(
        <div
          className="notif-mobile-backdrop"
          role="presentation"
          onClick={cerrarPanel}
        >
          <div
            className="notif-mobile-sheet-wrap"
            onClick={(e) => e.stopPropagation()}
          >
            {contenidoPanel}
          </div>
        </div>,
        document.body
      );
    }
    return contenidoPanel;
  };

  const fuenteCitas = citasInternas && citasInternas.identidad === identidad && citasInternas.precarga === citasPreCargadas
    ? citasInternas.citas
    : (citasPreCargadas ?? SIN_CITAS);
  const citasProximas = useMemo(
    () => filtrarCitas(fuenteCitas, 'proximas', ahora),
    [fuenteCitas, ahora]
  );
  const avisosCancelacion = useMemo(() => fuenteCitas
    .filter(cita => cita.estado === 'cancelada' && cita.aviso_cancelacion_en)
    .sort((a, b) => Date.parse(b.aviso_cancelacion_en) - Date.parse(a.aviso_cancelacion_en)), [fuenteCitas]);
  const solicitudesResueltas = useMemo(
    () => solicitudesInternas?.identidad === identidad
      ? solicitudesInternas.solicitudes.filter((s) => esAdministrador ? s.estado === 'pendiente' : s.estado === 'aprobada' || s.estado === 'rechazada')
      : SIN_CITAS,
    [solicitudesInternas, identidad, esAdministrador]
  );

  if (!esUsuarioNormal && !esClinica && !esAdministrador) return null;

  if (esClinica || esAdministrador) {
    const reservas = reservasInternas?.identidad === identidad ? reservasInternas.reservas : SIN_CITAS;
    const totalResueltas = solicitudesResueltas.length + reservas.length;
    const destinoBase = esAdministrador ? '/admin?estado=pendiente' : enPostulacion ? '/mi-clinica?vista=solicitudes' : '/panel-clinica?vista=solicitudes';
    return (
      <div className="notif-wrapper" ref={contenedorRef}>
        <button
          ref={botonCampanaRef}
          type="button"
          className={`notif-bell-btn${abierto ? ' is-open' : ''}`}
          onClick={() => {
            if (!abierto) {
               onActualizar?.();
               setCargando(true);
               setErrorCitas(false);
               setAvisosCargados(null);
               setErrorReconocer(false);
            }
            setAbierto((prev) => !prev);
          }}
          aria-label={
            pendientes > 0
              ? `Notificaciones: ${pendientes} ${esAdministrador ? 'solicitud' : 'aviso'}${pendientes === 1 ? '' : esAdministrador ? 'es' : 's'} pendiente${pendientes === 1 ? '' : 's'}`
              : esAdministrador ? 'Notificaciones de solicitudes' : 'Notificaciones de la clínica'
          }
          aria-expanded={abierto}
          title={esAdministrador ? 'Solicitudes por revisar' : 'Citas y solicitudes'}
        >
          <Bell size={18} color="#001D14" />
          {pendientes > 0 && (
            <span className="notif-badge" aria-hidden="true">
              {pendientes > 9 ? '9+' : pendientes}
            </span>
          )}
        </button>

        {renderPanelEnCapa(
          <section
            ref={panelRef}
            className={`notif-dropdown${esMovil ? ' is-mobile-sheet' : ''}`}
            role="dialog"
            aria-modal={esMovil ? 'true' : undefined}
            aria-label={esAdministrador ? 'Solicitudes por revisar' : 'Notificaciones de la clínica'}
          >
            <header className="notif-dropdown-header">
              <div className="notif-dropdown-header-text">
                <span className="notif-dropdown-eyebrow">{esAdministrador ? 'SEGUIMIENTO ADMINISTRATIVO' : 'CITAS Y SOLICITUDES'}</span>
                <h3 className="notif-dropdown-title">{esAdministrador ? 'Solicitudes por revisar' : 'Notificaciones de la clínica'}</h3>
              </div>
              <button
                type="button"
                className="notif-close-btn"
                onClick={cerrarPanel}
                aria-label="Cerrar notificaciones"
              >
                <X size={16} color="#414845" />
              </button>
            </header>

            <div className="notif-dropdown-body">
              {errorReconocer && (
                <p role="alert" className="notif-empty-text">
                  No se pudo confirmar que viste estos avisos. El contador conserva el estado del servidor.{' '}
                  <button type="button" onClick={() => setReintento(n => n + 1)}>Reintentar actualización</button>
                </p>
              )}
              {cargando ? (
                <p className="notif-empty-text">Consultando tus avisos…</p>
              ) : errorCitas ? (
                <p className="notif-empty-text" role="alert">
                  No se pudieron consultar tus avisos. Se reintentará automáticamente; también puedes cerrar y volver a abrir.
                </p>
              ) : totalResueltas === 0 ? (
                <div className="notif-empty-box">
                  <CalendarClock size={24} color="#596763" aria-hidden="true" />
                  <p className="notif-empty-title">{esAdministrador ? 'Sin solicitudes pendientes' : 'Sin avisos nuevos'}</p>
                  <p className="notif-empty-text">
                    {esAdministrador ? 'Las nuevas postulaciones y solicitudes de actualización aparecerán aquí. Leer un aviso no resuelve la solicitud.' : 'Aquí aparecerán las nuevas citas agendadas y las aprobaciones o rechazos de tus solicitudes.'}
                  </p>
                </div>
              ) : (
                <>
                {reservas.length > 0 && <>
                  <h4 className="notif-empty-title notif-section-title">Citas agendadas</h4>
                  <ul className="notif-list">
                    {reservas.map(cita => <li key={cita.id_cita} className="notif-item">
                      <Link to={`/mi-clinica/citas?cita=${encodeURIComponent(cita.id_cita)}`}
                        className="notif-footer-link notif-reserva-link" onClick={() => setAbierto(false)}>
                        <div>
                          <span className="notif-countdown-pill">{cita.visto ? 'Cita agendada' : 'Nueva cita'}</span>
                          <p className="notif-date-text">{cita.nombre_servicio}</p>
                          <p className="notif-location-text">{formatearFechaCita(cita.fecha_hora_inicio)}</p>
                          <p className="notif-location-text">{cita.codigo_referencia} · Ver cita</p>
                        </div>
                        <ArrowRight size={14} aria-hidden="true" />
                      </Link>
                    </li>)}
                  </ul>
                </>}
                {esClinica && solicitudesResueltas.length > 0 && <h4 className="notif-empty-title notif-section-title">Solicitudes resueltas</h4>}
                <ul className="notif-list">
                  {solicitudesResueltas.map((sol) => (
                    <li key={sol.id_solicitud} className="notif-item">
                      <Link
                        to={esAdministrador ? `/admin/solicitudes/${encodeURIComponent(sol.id_solicitud)}` : enPostulacion ? `/mi-clinica?vista=solicitudes&solicitud=${encodeURIComponent(sol.id_solicitud)}` : `/panel-clinica?vista=solicitudes&solicitud=${encodeURIComponent(sol.id_solicitud)}`}
                        onClick={() => setAbierto(false)}
                        style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}
                      >
                        <div className="notif-item-top">
                          <span className={`notif-countdown-pill${sol.estado === 'rechazada' ? ' is-urgent' : ''}`}>
                            {esAdministrador ? (sol.visto ? 'Por revisar' : 'Nuevo aviso') : sol.estado === 'aprobada' ? 'Aprobada' : 'Rechazada'}
                          </span>
                          <span className="notif-service-tag">
                            {sol.tipo_solicitud === 'actualizacion_ubicacion'
                              ? 'Ubicación'
                              : sol.tipo_solicitud === 'actualizacion_informacion'
                                ? 'Actualización'
                                : 'Postulación'}
                          </span>
                        </div>
                        <p className="notif-date-text" style={{ marginTop: '6px' }}>
                          {esAdministrador ? sol.nombre_clinica || 'Clínica registrada' : sol.observaciones
                            ? sol.observaciones
                            : sol.estado === 'aprobada'
                              ? 'Tu solicitud fue aprobada.'
                              : 'Revisa el detalle de la solicitud.'}
                        </p>
                        <p className="notif-location-text">
                          {formatearFechaCita(esAdministrador ? sol.fecha_solicitud : sol.fecha_resolucion || sol.fecha_solicitud)}
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
                </>
              )}
            </div>

            <footer className={`notif-dropdown-footer${esClinica ? ' notif-dropdown-footer--clinica' : ''}`}>
              {esClinica && !enPostulacion && <Link to="/mi-clinica/citas" className="notif-footer-link" onClick={() => setAbierto(false)}>
                <span>Ver mis citas</span><ArrowRight size={14} aria-hidden="true" />
              </Link>}
              <Link
                to={destinoBase}
                className="notif-footer-link"
                onClick={() => setAbierto(false)}
              >
                <span>{esAdministrador ? 'Ver todas las solicitudes pendientes' : 'Ver historial en Mis solicitudes'}</span>
                <ArrowRight size={14} color="#001D14" />
              </Link>
            </footer>
          </section>
        )}
      </div>
    );
  }

  const totalAvisos = citasProximas.length + avisosCancelacion.length;

  return (
    <div className="notif-wrapper" ref={contenedorRef}>
      <button
        ref={botonCampanaRef}
        type="button"
        className={`notif-bell-btn${abierto ? ' is-open' : ''}`}
        onClick={() => {
          setAhora(Date.now());
          if (!abierto) {
             setCargando(true);
             setErrorCitas(false);
             setAvisosCargados(null);
             setErrorReconocer(false);
          }
          setAbierto((prev) => !prev);
        }}
        aria-label={
          pendientes > 0
            ? `Notificaciones de citas: ${pendientes}`
            : 'Notificaciones de citas'
        }
        aria-expanded={abierto}
        title="Avisos y recordatorios de citas"
      >
        <Bell size={18} color="#001D14" />
        {pendientes > 0 && (
          <span className="notif-badge" aria-hidden="true">
            {pendientes > 9 ? '9+' : pendientes}
          </span>
        )}
      </button>

      {renderPanelEnCapa(
        <section
          ref={panelRef}
          className={`notif-dropdown${esMovil ? ' is-mobile-sheet' : ''}`}
          role="dialog"
          aria-modal={esMovil ? 'true' : undefined}
          aria-label="Avisos y recordatorios de citas"
        >
          <header className="notif-dropdown-header">
            <div className="notif-dropdown-header-text">
              <span className="notif-dropdown-eyebrow">NOTIFICACIONES</span>
              <h3 className="notif-dropdown-title">Avisos y recordatorios de citas</h3>
            </div>
            <button
              type="button"
              className="notif-close-btn"
              onClick={cerrarPanel}
              aria-label="Cerrar notificaciones"
            >
              <X size={16} color="#414845" />
            </button>
          </header>

          <div className="notif-dropdown-body">
            {errorReconocer && (
              <p role="alert" className="notif-empty-text">
                No se pudo confirmar que viste estos avisos. El contador conserva el estado del servidor.{' '}
                <button type="button" onClick={() => setReintento(n => n + 1)}>Reintentar actualización</button>
              </p>
            )}
            {cargando ? (
              <p className="notif-empty-text">Consultando tus recordatorios…</p>
            ) : errorCitas ? (
              <p className="notif-empty-text" role="alert">No se pudieron consultar tus citas. Cierra y vuelve a abrir las notificaciones para reintentar.</p>
            ) : totalAvisos === 0 ? (
              <div className="notif-empty-box">
                <CalendarClock size={24} color="#596763" aria-hidden="true" />
                <p className="notif-empty-title">No tienes citas próximas</p>
                <p className="notif-empty-text">
                  Cuando agendes una cita, aquí verás un recordatorio con el tiempo restante.
                </p>
                <Link
                  to="/agendar-cita"
                  className="notif-cta-btn"
                  onClick={() => setAbierto(false)}
                >
                  <span>Agendar cita</span>
                  <ArrowRight size={14} color="#FFFFFF" />
                </Link>
              </div>
            ) : (
              <ul className="notif-list">
                {avisosCancelacion.map(cita => (
                  <li key={cita.id_cita} className="notif-item">
                    <span className="notif-countdown-pill is-urgent">Cancelada por la clínica</span>
                    <p className="notif-clinic-name">{cita.nombre_clinica || 'Centro de salud'}</p>
                    <p className="notif-date-text">{formatearFechaCita(cita.fecha_hora_inicio)}</p>
                    <Link to="/agendar-cita" className="notif-enlace-disponibilidad" onClick={cerrarPanel}>Consultar otra disponibilidad</Link>
                  </li>
                ))}
                {citasProximas.map((cita) => {
                  const tiempo = calcularTiempoRestanteCita(cita.fecha_hora_inicio, ahora);
                  return (
                    <li key={cita.id_cita} className="notif-item">
                      <div className="notif-item-top">
                        <span
                          className={`notif-countdown-pill${
                            tiempo.esUrgente ? ' is-urgent' : ''
                          }`}
                        >
                          <Clock3 size={12} aria-hidden="true" />
                          {tiempo.etiqueta}
                        </span>
                        <span className="notif-service-tag">
                          {cita.nombre_servicio || 'Consulta programada'}
                        </span>
                      </div>

                      <p className="notif-clinic-name">
                        {cita.nombre_clinica || 'Centro de salud'}
                      </p>

                      <p className="notif-date-text">
                        {formatearFechaCita(cita.fecha_hora_inicio)}
                      </p>

                      {cita.municipio_clinica && (
                        <p className="notif-location-text">
                          <MapPin size={12} aria-hidden="true" />
                          {cita.municipio_clinica}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <footer className="notif-dropdown-footer">
            <Link
              to="/mis-citas"
              className="notif-footer-link"
              onClick={() => setAbierto(false)}
            >
              <span>Ver todas mis citas</span>
              <ArrowRight size={14} color="#001D14" />
            </Link>
          </footer>
        </section>
      )}
    </div>
  );
}

/**
 * BannerRecordatorioCitas - Aviso destacado para mostrar en la vista de Inicio
 * la cita más cercana del usuario y cuánto tiempo falta para acudir.
 */
export function BannerRecordatorioCitas({ sesion }) {
  const [citas, setCitas] = useState([]);
  const [ahora, setAhora] = useState(() => Date.now());

  const esUsuarioNormal = sesion?.tipo === 'usuario';
  const idCuenta = sesion?.cuenta?.id;

  useEffect(() => {
    if (!esUsuarioNormal) return undefined;
    let activo = true;
    consultarCitasUsuario({ segundoPlano: true })
      .then((res) => {
        if (!activo) return;
        setCitas(Array.isArray(res?.citas) ? res.citas : []);
        setAhora(Date.now());
      })
      .catch(() => {
        if (!activo) return;
        setCitas([]);
      });
    return () => {
      activo = false;
    };
  }, [esUsuarioNormal, idCuenta]);

  const proximas = useMemo(() => filtrarCitas(citas, 'proximas', ahora), [citas, ahora]);

  if (!esUsuarioNormal || proximas.length === 0) return null;

  const siguienteCita = proximas[0];
  const tiempo = calcularTiempoRestanteCita(siguienteCita.fecha_hora_inicio, ahora);

  return (
    <section className="notif-banner" aria-label="Recordatorio de próxima cita">
      <div className="notif-banner-left">
        <div className="notif-banner-icon" aria-hidden="true">
          <Bell size={18} color="#FFFFFF" />
        </div>
        <div className="notif-banner-content">
          <div className="notif-banner-badges">
            <span className="notif-banner-eyebrow">RECORDATORIO DE CITA PRÓXIMA</span>
            <span className={`notif-countdown-pill${tiempo.esUrgente ? ' is-urgent' : ''}`}>
              <Clock3 size={12} aria-hidden="true" />
              {tiempo.etiqueta}
            </span>
          </div>
          <h2 className="notif-banner-title">
            Tienes una próxima cita
          </h2>
          <p className="notif-banner-desc">
            Programada para el <strong>{formatearFechaCita(siguienteCita.fecha_hora_inicio)}</strong>
            {proximas.length > 1
              ? ` · Tienes ${proximas.length - 1} cita${proximas.length - 1 === 1 ? '' : 's'} adicional${proximas.length - 1 === 1 ? '' : 'es'} programada${proximas.length - 1 === 1 ? '' : 's'}.`
              : '.'}
          </p>
        </div>
      </div>

      <Link to="/mis-citas" className="notif-banner-btn">
        <span>Ver mis citas</span>
        <ArrowRight size={14} color="#FFFFFF" />
      </Link>
    </section>
  );
}
