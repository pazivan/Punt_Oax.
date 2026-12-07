import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Ban,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Lock,
  MapPin,
  ShieldCheck,
  User,
} from 'lucide-react';
import ModalConfirmacion from './ModalConfirmacion.jsx';
import EncabezadoUsuario from './EncabezadoUsuario.jsx';
import PiePagina from './PiePagina.jsx';
import FiltroDesplegable from './FiltroDesplegable.jsx';
import { normalizarYUnificarClinicas } from '../../data/clinicasDemo.js';
import { consultarEspaciosClinica, solicitarCita, recuperarReserva, leerSesion } from '../../api/auth.js';
import { validarEmail, validarTelefono, normalizarTelefono, MENSAJE_TELEFONO } from '../../utils/validaciones.js';
import CampoTelefono from '../CampoTelefono.jsx';
import { leerBorradorAgenda, guardarBorradorAgenda, borrarBorradorAgenda } from '../../utils/borradorAgenda.js';
import { horarioCentro } from '../../utils/centros.js';
import { intervaloDesde, validarIntervalo } from '../../utils/periodosAgenda.js';
import FolioCita from '../Citas/FolioCita.jsx';
import { requisitosServicio, resumenCita } from '../../utils/resumenCita.js';
import { ETIQUETAS_ESTADO } from '../../utils/citasClinica.js';
import { destinoSalidaAgenda, tieneDatosAgenda } from '../../utils/salidaAgenda.js';
import { establecerCapaActiva } from '../../utils/uiOverlays.js';
import '../../styles/Inicio.css';

import { NOMBRE_MIN, NOMBRE_MAX, NOMBRE_MIN as APELLIDOS_MIN, APELLIDOS_MAX, REGEX_NOMBRE as REGEX_SOLO_LETRAS, limpiarTextoNombre } from '../../utils/nombres.mjs';

function formatearHorarioDeCentro(clinica) {
  return horarioCentro(clinica);
}

const ZONA_HORARIA = 'America/Mexico_City';
const SIN_ESPACIOS = [];
const ERROR_REFRESCO = 'No pudimos actualizar los horarios. Conservamos tus datos; volveremos a intentarlo al recuperar la conexión.';
const DIAS_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

// Fecha local de México en formato AAAA-MM-DD, sin depender de la zona del navegador.
function isoFechaLocal(fechaHora) {
  return new Date(fechaHora).toLocaleDateString('sv-SE', { timeZone: ZONA_HORARIA });
}

function isoHoyLocal() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: ZONA_HORARIA });
}

function esFechaHoraFutura(fechaHora) {
  const tiempo = new Date(fechaHora).getTime();
  return Number.isFinite(tiempo) && tiempo > Date.now();
}

function describirFecha(isoFecha) {
  const [anio, mes, dia] = isoFecha.split('-').map(Number);
  // Mediodía UTC evita que el huso horario mueva el día al formatear.
  const fecha = new Date(Date.UTC(anio, mes - 1, dia, 12));
  const diaSemanaNumero = fecha.getUTCDay();
  const diaNombre = DIAS_SEMANA[diaSemanaNumero];
  return {
    isoFecha,
    diaSemanaNumero,
    diaNombre,
    etiquetaCorta: `${diaNombre} ${dia} de ${MESES[mes - 1]}`,
    etiquetaCompleta: `${diaNombre} ${dia} de ${MESES[mes - 1]} de ${anio}`,
  };
}

function etiquetaHora(fechaHora) {
  return new Date(fechaHora).toLocaleTimeString('es-MX', {
    timeZone: ZONA_HORARIA, hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/**
 * AgendarCitaDatos - Flujo completo de 3 pasos para agendar cita en PuntOax:
 * - Permite elegir el centro ahí mismo (o conserva el centro preseleccionado si vienes desde "Ver detalles" en el mapa).
 * - Paso 1: Tus datos (`usuarios`: nombre, apellidos, telefono, correo) + Selección de Unidad de Salud (`clinicas`).
 * - Paso 2: Fecha y hora reales desde `GET /api/clinicas/:id/espacios` (`clinicas_servicios`, `horarios_atencion` y `espacios_disponibles`).
 * - Paso 3: Confirmación con `POST /api/citas` (tabla `citas`). La cita solo se muestra confirmada si el servidor la guardó.
 */
export default function AgendarCitaDatos({
  clinica = null,
  idClinicaInicial = '',
  origenNavegacion = '',
  clinicas = [],
  cargandoClinicas = false,
  errorClinicas = '',
  onReintentarClinicas = null,
  sesion,
  onSalir,
  onVolverAlCentro,
  onCitaConfirmada,
  sinEncabezado = false,
}) {
  const correoSesion = sesion?.cuenta?.correo || '';
  const [guardadoInicial] = useState(() => {
    const registro = leerBorradorAgenda(sesion);
    if (registro?.tipo === 'borrador' && idClinicaInicial && registro.datos.id_clinica !== idClinicaInicial)
      return { ...registro, datos: { ...registro.datos, id_clinica: idClinicaInicial,
        id_servicio: '', id_espacio: '', fecha: '', paso: 1 } };
    return registro;
  });
  const inicial = guardadoInicial?.datos;
  const navigate = useNavigate();
  const [destinoSalida] = useState(() => destinoSalidaAgenda(inicial?.origen || origenNavegacion, idClinicaInicial));
  const salidaAceptada = useRef(false);
  const [mostrarSalida, setMostrarSalida] = useState(false);
  const [errorSalida, setErrorSalida] = useState('');
  const restaurandoBorrador = useRef(guardadoInicial?.tipo === 'borrador');
  const nombreSesion = inicial?.nombres ?? sesion?.cuenta?.nombre ?? '';
  const apellidosSesion = inicial?.apellidos ?? sesion?.cuenta?.apellidos ?? '';
  const telefonoSesion = inicial?.telefono ?? sesion?.cuenta?.telefono ?? '';

  // Catálogo de centros habilitados para agendar citas (no se preselecciona ninguno al entrar directo).
  const catalogoCentros = useMemo(() => {
    const origen = Array.isArray(clinicas) ? clinicas.filter((c) => c.acepta_citas !== false) : [];
    const unificadas = normalizarYUnificarClinicas(origen);
    if (
      clinica &&
      clinica.acepta_citas !== false &&
      !unificadas.some((c) => c.id_clinica === clinica.id_clinica)
    ) {
      return [clinica, ...unificadas];
    }
    return unificadas;
  }, [clinicas, clinica]);

  const [idClinicaElegida, setIdClinicaElegida] = useState(
    () => inicial?.id_clinica || idClinicaInicial || clinica?.id_clinica || ''
  );
  const [consulta, setConsulta] = useState(null);

  const clinicaActiva = useMemo(
    () =>
      idClinicaElegida
        ? catalogoCentros.find((c) => c.id_clinica === idClinicaElegida) ||
          (clinica?.id_clinica === idClinicaElegida ? clinica : null)
          || (consulta?.id_clinica === idClinicaElegida ? consulta.clinica : null)
        : null,
    [catalogoCentros, idClinicaElegida, clinica, consulta]
  );

  // Estado de navegación entre los 3 pasos (1: Datos, 2: Fecha y hora, 3: Confirmación)
  const [pasoActual, setPasoActual] = useState(() => Math.min(inicial?.paso || 1, 2));

  // Datos del Paso 1 (tabla `usuarios`)
  const [nombres, setNombres] = useState(() => limpiarTextoNombre(nombreSesion, NOMBRE_MAX));
  const [apellidos, setApellidos] = useState(() =>
    limpiarTextoNombre(apellidosSesion, APELLIDOS_MAX)
  );
  const [telefono, setTelefono] = useState(() => telefonoSesion);
  const [correoContacto, setCorreoContacto] = useState(correoSesion);
  const correoFinal = correoSesion || correoContacto;

  // Espacios reales de la sede (`espacios_disponibles` -> `clinicas_servicios` -> `servicios`).
  const [cargandoEspacios, setCargandoEspacios] = useState(true);
  // Sin centro seleccionado no hay consulta en curso que esperar.
  const esperandoEspacios = Boolean(idClinicaElegida) && cargandoEspacios;
  const [errorEspacios, setErrorEspacios] = useState('');
  const [recargaEspacios, setRecargaEspacios] = useState(0);
  const [consultaDesde, setConsultaDesde] = useState(() => inicial?.desde && inicial.desde >= isoHoyLocal() ? inicial.desde : isoHoyLocal());
  const espaciosDisponibles = consulta?.id_clinica === idClinicaElegida && consulta?.desde === consultaDesde
    ? consulta.espacios : SIN_ESPACIOS;
  const secuenciaConsulta = useRef(0);
  const seleccionActual = useRef(null);


  // Catálogo de servicios de la clínica activa (`clinicas_servicios` + `servicios`).
  // Solo se ofrecen servicios que tengan al menos un espacio reservable.
  const serviciosClinica = useMemo(() => {
    const porServicio = new Map();
    for (const espacio of espaciosDisponibles) {
      if (porServicio.has(espacio.id_clinica_servicio)) continue;
      porServicio.set(espacio.id_clinica_servicio, {
        id_clinica_servicio: espacio.id_clinica_servicio,
        id_clinica: idClinicaElegida,
        id_servicio: espacio.id_servicio,
        nombre: espacio.nombre_servicio,
        categoria: espacio.categoria || '',
        requisitos: espacio.requisitos || null,
        requiere_cita: true,
        activo: true,
      });
    }
    return [...porServicio.values()];
  }, [espaciosDisponibles, idClinicaElegida]);

  // Datos del Paso 2 (`clinicas_servicios` y `espacios_disponibles`)
  const [idClinicaServicioSeleccionado, setIdClinicaServicioSeleccionado] = useState(inicial?.id_servicio || '');
  const [fechaSeleccionadaIso, setFechaSeleccionadaIso] = useState(inicial?.fecha || '');
  const [idEspacioSeleccionado, setIdEspacioSeleccionado] = useState(inicial?.id_espacio || '');
  const seleccionarEspacio = (nuevoIdEspacio) => {
    seleccionActual.current = { ...seleccionActual.current, idEspacio: nuevoIdEspacio };
    setIdEspacioSeleccionado(nuevoIdEspacio);
  };

  const servicioSeleccionadoObj =
    serviciosClinica.find((s) => s.id_clinica_servicio === idClinicaServicioSeleccionado) ||
    null;

  const fechasDisponibles = useMemo(() => {
    if (!servicioSeleccionadoObj) return [];
    const hoyIso = isoHoyLocal();
    const fechas = new Set();
    for (const espacio of espaciosDisponibles) {
      const esFuturo = espacio.es_futuro !== false && esFechaHoraFutura(espacio.fecha_hora_inicio);
      const fechaIso = isoFechaLocal(espacio.fecha_hora_inicio);
      if (fechaIso < hoyIso) continue;
      if (fechaIso > hoyIso && !esFuturo) continue;
      if (
        servicioSeleccionadoObj &&
        espacio.id_clinica_servicio !== servicioSeleccionadoObj.id_clinica_servicio
      ) {
        continue;
      }
      fechas.add(fechaIso);
    }
    return [...fechas].sort().map(describirFecha);
  }, [espaciosDisponibles, servicioSeleccionadoObj]);

  const fechaSeleccionadaObj =
    fechasDisponibles.find((f) => f.isoFecha === fechaSeleccionadaIso) ||
    fechasDisponibles[0] ||
    null;

  const espaciosDelDia = useMemo(() => {
    if (!servicioSeleccionadoObj || !fechaSeleccionadaObj) return [];
    return espaciosDisponibles
      .filter(
        (espacio) =>
          espacio.id_clinica_servicio === servicioSeleccionadoObj.id_clinica_servicio &&
          isoFechaLocal(espacio.fecha_hora_inicio) === fechaSeleccionadaObj.isoFecha
      )
      .sort((a, b) => new Date(a.fecha_hora_inicio) - new Date(b.fecha_hora_inicio))
      .map((espacio) => {
        const esPasado = espacio.es_futuro === false || !esFechaHoraFutura(espacio.fecha_hora_inicio);
        const estaOcupado = !esPasado && (espacio.disponible === false || espacio.habilitado === false);
        return {
          id_espacio: espacio.id_espacio,
          id_clinica_servicio: espacio.id_clinica_servicio,
          etiqueta: `${etiquetaHora(espacio.fecha_hora_inicio)} h`,
          fecha_hora_inicio: espacio.fecha_hora_inicio,
          esPasado,
          estaOcupado,
          habilitado: !esPasado && !estaOcupado,
        };
      });
  }, [espaciosDisponibles, servicioSeleccionadoObj, fechaSeleccionadaObj]);

  // Datos del Paso 3 (`citas` + Modal de confirmación)
  const [mostrarModalConfirmarCita, setMostrarModalConfirmarCita] = useState(false);
  const [enviandoCita, setEnviandoCita] = useState(false);
  const enviandoCitaRef = useRef(false);
  const [citaRegistrada, setCitaRegistrada] = useState(null);
  const [errorSolicitudCita, setErrorSolicitudCita] = useState('');
  const [errorFormulario, setErrorFormulario] = useState('');
  const [operacion, setOperacion] = useState(guardadoInicial?.operacion || '');
  const [datosOperacion, setDatosOperacion] = useState(guardadoInicial?.tipo === 'pendiente' ? inicial : null);
  const [recuperando, setRecuperando] = useState(Boolean(guardadoInicial?.operacion));
  const [errorOperacion, setErrorOperacion] = useState('');
  const [reintentoOperacion, setReintentoOperacion] = useState(0);
  const [avisoBorrador, setAvisoBorrador] = useState('');
  const [errorPersistencia, setErrorPersistencia] = useState('');
  const [avisoDisponibilidad, setAvisoDisponibilidad] = useState('');
  useEffect(() => {
    seleccionActual.current = { idEspacio: idEspacioSeleccionado, idServicio: idClinicaServicioSeleccionado,
      paso: pasoActual, enviando: enviandoCita, operacion, registrada: Boolean(citaRegistrada) };
  }, [idEspacioSeleccionado, idClinicaServicioSeleccionado, pasoActual, enviandoCita, operacion, citaRegistrada]);

  const revisarSeleccion = useCallback((respuesta) => {
    const seleccion = seleccionActual.current;
    if (enviandoCitaRef.current || !seleccion?.idEspacio || seleccion.enviando || seleccion.operacion || seleccion.registrada) return;
    const espacio = respuesta.espacios?.find(e => e.id_espacio === seleccion.idEspacio &&
      e.id_clinica_servicio === seleccion.idServicio);
    if (espacio && espacio.disponible !== false && espacio.habilitado !== false &&
        espacio.es_futuro !== false && esFechaHoraFutura(espacio.fecha_hora_inicio)) return;
    seleccionarEspacio('');
    if (seleccion.paso === 3) setPasoActual(2);
    setMostrarModalConfirmarCita(false);
    setAvisoDisponibilidad('El horario que elegiste ya no está disponible o fue bloqueado. Elige otro; conservamos tus datos, el servicio y la fecha.');
  }, []);

  useEffect(() => {
    const idClinica = idClinicaElegida;
    if (!idClinica) return undefined;

    let vigente = true;
    const controlador = new AbortController();
    const secuencia = ++secuenciaConsulta.current;
    consultarEspaciosClinica(idClinica, { ...intervaloDesde(consultaDesde, 60), incluirEstado: true, signal: controlador.signal })
      .then((respuesta) => {
        if (!vigente || secuencia !== secuenciaConsulta.current) return;
        setConsulta({ ...respuesta, id_clinica: idClinica, desde: consultaDesde,
          espacios: Array.isArray(respuesta.espacios) ? respuesta.espacios : [] });
        setErrorEspacios('');
        if (restaurandoBorrador.current) {
          restaurandoBorrador.current = false;
          const seleccionado = respuesta.espacios?.find(e => e.id_espacio === inicial?.id_espacio &&
            e.id_clinica_servicio === inicial?.id_servicio);
          const valido = seleccionado && seleccionado.disponible !== false && seleccionado.habilitado !== false &&
            seleccionado.es_futuro !== false && esFechaHoraFutura(seleccionado.fecha_hora_inicio) &&
            isoFechaLocal(seleccionado.fecha_hora_inicio) === inicial?.fecha;
          if (inicial?.paso === 3 && valido) setPasoActual(3);
          else if (inicial?.id_espacio && !valido) {
            seleccionarEspacio('');
            setPasoActual(2);
            setAvisoBorrador('El horario guardado ya no está disponible o fue bloqueado. Elige otro; conservamos tus datos válidos.');
          } else setAvisoBorrador('Recuperamos tu borrador. Revisa los datos y los requisitos vigentes antes de continuar.');
          if (!respuesta.espacios?.some(e => e.id_clinica_servicio === inicial?.id_servicio))
            setIdClinicaServicioSeleccionado('');
        } else revisarSeleccion(respuesta);
      })
      .catch((error) => {
        if (!vigente || secuencia !== secuenciaConsulta.current) return;
        setConsulta(null);
        setErrorEspacios(error.message || 'No se pudieron consultar los horarios disponibles.');
        if (restaurandoBorrador.current && [400, 404].includes(error.status)) {
          restaurandoBorrador.current = false;
          setIdClinicaElegida('');
          setIdClinicaServicioSeleccionado('');
          seleccionarEspacio('');
          setPasoActual(1);
          setAvisoBorrador('La clínica del borrador ya no está disponible. Conservamos tus datos para elegir otra.');
        }
      })
      .finally(() => {
        if (vigente && secuencia === secuenciaConsulta.current) setCargandoEspacios(false);
      });

    return () => { vigente = false; controlador.abort(); };
  }, [idClinicaElegida, recargaEspacios, consultaDesde, inicial, revisarSeleccion]);

  const consultaVigente = consulta?.id_clinica === idClinicaElegida && consulta?.desde === consultaDesde;
  useEffect(() => {
    if (!idClinicaElegida || !consultaVigente || cargandoEspacios || citaRegistrada || operacion || enviandoCita) return undefined;
    let activo = true;
    let consultando = false;
    let controlador;
    const actualizar = async () => {
      if (!activo || consultando || document.visibilityState === 'hidden') return;
      const seleccion = seleccionActual.current;
      if (seleccion?.enviando || seleccion?.operacion || seleccion?.registrada) return;
      consultando = true;
      controlador = new AbortController();
      const secuencia = ++secuenciaConsulta.current;
      try {
        const respuesta = await consultarEspaciosClinica(idClinicaElegida, {
          ...intervaloDesde(consultaDesde, 60), incluirEstado: true, segundoPlano: true, signal: controlador.signal,
        });
        if (!activo || secuencia !== secuenciaConsulta.current) return;
        if (!Array.isArray(respuesta.espacios)) throw new Error('Respuesta incompleta');
        setConsulta({ ...respuesta, id_clinica: idClinicaElegida, desde: consultaDesde });
        setAvisoDisponibilidad(anterior => anterior === ERROR_REFRESCO ? '' : anterior);
        revisarSeleccion(respuesta);
      } catch (error) {
        if (!activo || error.name === 'AbortError' || secuencia !== secuenciaConsulta.current) return;
        if ([403, 404].includes(error.status)) {
          revisarSeleccion({ espacios: [] });
          setConsulta(null);
          setErrorEspacios('La clínica ya no tiene disponibilidad publicada. Puedes volver y elegir otra sin perder tus datos.');
        } else setAvisoDisponibilidad(ERROR_REFRESCO);
      } finally { consultando = false; }
    };
    const intervalo = setInterval(actualizar, 10000);
    window.addEventListener('focus', actualizar);
    window.addEventListener('online', actualizar);
    window.addEventListener('pageshow', actualizar);
    document.addEventListener('visibilitychange', actualizar);
    return () => {
      activo = false;
      controlador?.abort();
      clearInterval(intervalo);
      window.removeEventListener('focus', actualizar);
      window.removeEventListener('online', actualizar);
      window.removeEventListener('pageshow', actualizar);
      document.removeEventListener('visibilitychange', actualizar);
    };
  }, [idClinicaElegida, consultaDesde, consultaVigente, cargandoEspacios, citaRegistrada, operacion, enviandoCita, revisarSeleccion]);

  const requiereConfirmacionSalida = !citaRegistrada && (Boolean(operacion) || tieneDatosAgenda({
    nombres, apellidos, telefono, id_clinica: idClinicaElegida,
    id_servicio: idClinicaServicioSeleccionado, id_espacio: idEspacioSeleccionado, fecha: fechaSeleccionadaIso,
  }));
  const bloqueo = useBlocker(({ currentLocation, nextLocation }) =>
    !salidaAceptada.current && leerSesion()?.token === sesion?.token && requiereConfirmacionSalida &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  const salidaBloqueada = mostrarSalida || bloqueo.state === 'blocked';
  useEffect(() => {
    establecerCapaActiva('salida-agenda', salidaBloqueada);
    return () => establecerCapaActiva('salida-agenda', false);
  }, [salidaBloqueada]);
  useEffect(() => {
    if (!requiereConfirmacionSalida) return undefined;
    // Fuera del router (recarga, cerrar pestaña o salir a otro documento) solo
    // el navegador puede confirmar la salida. No borrar aquí: también es recarga.
    const advertir = evento => {
      if (salidaAceptada.current || leerSesion()?.token !== sesion?.token) return;
      evento.preventDefault();
      evento.returnValue = '';
    };
    window.addEventListener('beforeunload', advertir);
    return () => window.removeEventListener('beforeunload', advertir);
  }, [requiereConfirmacionSalida, sesion?.token]);

  function continuarAgendando() {
    setMostrarSalida(false);
    setErrorSalida('');
    if (bloqueo.state === 'blocked') bloqueo.reset();
  }

  function confirmarSalida() {
    // Eliminar el borrador no equivale a cancelar una reserva.
    if (!borrarBorradorAgenda(undefined, { conservarOperacion: Boolean(operacion && !citaRegistrada) })) {
      setErrorSalida('No pudimos descartar el borrador de forma segura. Intenta de nuevo antes de salir.');
      return;
    }
    salidaAceptada.current = true;
    // Limpiar también el estado en memoria antes de navegar: Atrás inmediato o
    // una página conservada por el navegador no deben revivir datos descartados.
    restaurandoBorrador.current = false;
    secuenciaConsulta.current++;
    setNombres(limpiarTextoNombre(sesion?.cuenta?.nombre || '', NOMBRE_MAX));
    setApellidos(limpiarTextoNombre(sesion?.cuenta?.apellidos || '', APELLIDOS_MAX));
    setTelefono(sesion?.cuenta?.telefono || '');
    setIdClinicaElegida('');
    setIdClinicaServicioSeleccionado('');
    setFechaSeleccionadaIso('');
    seleccionarEspacio('');
    setConsulta(null);
    setDatosOperacion(null);
    if (!operacion || citaRegistrada) {
      setOperacion('');
      setCitaRegistrada(null);
    }
    setPasoActual(1);
    setMostrarSalida(false);
    if (bloqueo.state === 'blocked') bloqueo.proceed();
    else navigate(destinoSalida);
  }

  function solicitarSalida() {
    if (requiereConfirmacionSalida) setMostrarSalida(true);
    else confirmarSalida();
  }

  useEffect(() => {
    const alVolver = () => {
      if (window.location.pathname === '/agendar-cita' && salidaAceptada.current) {
        salidaAceptada.current = false;
      }
    };
    window.addEventListener('pageshow', alVolver);
    window.addEventListener('popstate', alVolver);
    return () => {
      window.removeEventListener('pageshow', alVolver);
      window.removeEventListener('popstate', alVolver);
    };
  }, []);

  const dialogoSalida = (
    <ModalConfirmacion
      abierto={salidaBloqueada}
      titulo="¿Deseas salir del agendamiento?"
      mensaje={<>
        {operacion && !citaRegistrada
          ? 'El resultado de tu reserva aún debe comprobarse. Al salir quitaremos los datos del formulario, pero conservaremos la referencia de operación para recuperar la cita si se registró. Salir no cancela ninguna cita.'
          : 'Si sales, perderás los datos ingresados y tendrás que iniciar nuevamente el proceso.'}
        {errorSalida && <span role="alert">{errorSalida}</span>}
      </>}
      textoCancelar="Continuar agendando"
      textoConfirmar="Salir del agendamiento"
      onCancelar={continuarAgendando}
      onConfirmar={confirmarSalida}
    />
  );

  useEffect(() => {
    if (!operacion || citaRegistrada || enviandoCita) return undefined;
    let vigente = true;
    recuperarReserva(operacion).then(respuesta => {
      if (!vigente || salidaAceptada.current || leerSesion()?.token !== sesion?.token) return;
      setCitaRegistrada(respuesta.cita);
      setPasoActual(3);
      try { guardarBorradorAgenda(sesion, null, { tipo: 'confirmada', operacion }); }
      catch {
        borrarBorradorAgenda();
        setAvisoBorrador('Tu cita está guardada. No pudimos conservar el recibo temporal: guarda su referencia o consúltala en Mis citas.');
      }
      setErrorOperacion('');
    }).catch(error => {
      if (vigente) setErrorOperacion(error.status === 404
        ? datosOperacion
          ? 'No encontramos una reserva confirmada para esta operación. Puedes reintentar la misma solicitud.'
          : 'Aún no encontramos una reserva para esta referencia. Conservamos la operación: vuelve a comprobar su resultado o consulta Mis citas. No se enviará otra reserva automáticamente.'
        : 'No pudimos comprobar la reserva. Revisa tu conexión y vuelve a consultar o reintenta la misma solicitud.');
    }).finally(() => { if (vigente) setRecuperando(false); });
    return () => { vigente = false; };
  }, [operacion, citaRegistrada, enviandoCita, reintentoOperacion, sesion, datosOperacion]);

  useEffect(() => {
    if (salidaAceptada.current || (restaurandoBorrador.current && idClinicaElegida) || operacion || citaRegistrada) return undefined;
    let vigente = true;
    queueMicrotask(() => {
      if (!vigente || salidaAceptada.current || leerSesion()?.token !== sesion?.token) return;
      try {
        if (!tieneDatosAgenda({ nombres, apellidos, telefono, id_clinica: idClinicaElegida,
          id_servicio: idClinicaServicioSeleccionado, id_espacio: idEspacioSeleccionado, fecha: fechaSeleccionadaIso })) {
          borrarBorradorAgenda();
          setErrorPersistencia('');
          return;
        }
        guardarBorradorAgenda(sesion, { nombres, apellidos, telefono, id_clinica: idClinicaElegida,
          id_servicio: idClinicaServicioSeleccionado, id_espacio: idEspacioSeleccionado,
          fecha: fechaSeleccionadaIso, desde: consultaDesde, paso: pasoActual, origen: destinoSalida });
        setErrorPersistencia('');
      } catch {
        setErrorPersistencia('No se puede guardar el borrador temporal. Habilita el almacenamiento de esta pestaña antes de confirmar.');
      }
    });
    return () => { vigente = false; };
  }, [nombres, apellidos, telefono, idClinicaElegida, idClinicaServicioSeleccionado,
    idEspacioSeleccionado, fechaSeleccionadaIso, consultaDesde, pasoActual, sesion, operacion, citaRegistrada, destinoSalida]);

  const centroPublicado = consulta?.id_clinica === idClinicaElegida ? consulta.clinica : null;
  const nombreCentro = citaRegistrada?.nombre_clinica || centroPublicado?.nombre || clinicaActiva?.nombre || 'Selecciona un establecimiento';
  const municipioCentro = citaRegistrada?.municipio_clinica || centroPublicado?.municipio || 'Municipio no registrado';

  const espacioSeleccionadoObj =
    espaciosDelDia.find((e) => e.id_espacio === idEspacioSeleccionado && e.habilitado) ||
    null;

  const centroResumen = clinicaActiva?.nombre
    ? `${clinicaActiva.nombre.replace(/^Punto Fijo de Detección\s*[–-]\s*/i, '')} - ${municipioCentro}`
    : 'Sin establecimiento seleccionado';

  const requisitoResumen = requisitosServicio(servicioSeleccionadoObj);
  const horarioResumen = formatearHorarioDeCentro(clinicaActiva);
  const resumen = resumenCita(citaRegistrada || {
    paciente_nombre: nombres.trim(), paciente_apellidos: apellidos.trim(),
    paciente_correo: correoFinal.trim(), paciente_telefono: telefono.trim(),
    nombre_clinica: centroPublicado?.nombre, municipio_clinica: centroPublicado?.municipio,
    direccion_clinica: centroPublicado?.direccion, nombre_servicio: servicioSeleccionadoObj?.nombre,
    requisitos: servicioSeleccionadoObj?.requisitos, fecha_hora_inicio: espacioSeleccionadoObj?.fecha_hora_inicio,
  });

  const manejarCambioClinica = (nuevoIdClinica) => {
    if (nuevoIdClinica === idClinicaElegida) return;
    secuenciaConsulta.current++;
    setAvisoDisponibilidad('');
    setIdClinicaElegida(nuevoIdClinica);
    setErrorSolicitudCita('');
    setErrorFormulario('');
    setCitaRegistrada(null);
    setConsulta(null);
    setIdClinicaServicioSeleccionado('');
    setFechaSeleccionadaIso('');
    seleccionarEspacio('');
    setCargandoEspacios(true);
    setErrorEspacios('');
  };

  // Paso 1 -> Paso 2
  const manejarAvanzarPaso2 = (e) => {
    e.preventDefault();
    setErrorFormulario('');
    setErrorSolicitudCita('');

    const nombreLimpio = nombres.trim();
    const apellidosLimpio = apellidos.trim();
    const correoLimpio = correoFinal.trim();

    if (!nombreLimpio || !apellidosLimpio) {
      setErrorFormulario('Por favor, ingresa tu(s) nombre(s) y apellidos para continuar.');
      return;
    }

    if (
      nombreLimpio.length < NOMBRE_MIN ||
      nombreLimpio.length > NOMBRE_MAX ||
      !REGEX_SOLO_LETRAS.test(nombreLimpio)
    ) {
      setErrorFormulario(
        `El nombre debe tener entre ${NOMBRE_MIN} y ${NOMBRE_MAX} caracteres y contener únicamente letras.`
      );
      return;
    }

    if (
      apellidosLimpio.length < APELLIDOS_MIN ||
      apellidosLimpio.length > APELLIDOS_MAX ||
      !REGEX_SOLO_LETRAS.test(apellidosLimpio)
    ) {
      setErrorFormulario(
        `Los apellidos deben tener entre ${APELLIDOS_MIN} y ${APELLIDOS_MAX} caracteres y contener únicamente letras.`
      );
      return;
    }

    if (!validarEmail(correoLimpio)) {
      setErrorFormulario('Por favor, ingresa un correo electrónico de contacto válido.');
      return;
    }

    if (!validarTelefono(telefono, { requerido: true })) {
      setErrorFormulario(MENSAJE_TELEFONO);
      return;
    }

    if (!clinicaActiva) {
      setErrorFormulario('Selecciona un centro de salud disponible para continuar.');
      return;
    }

    setPasoActual(2);
  };

  // Paso 2 -> Paso 3
  const manejarAvanzarPaso3 = async (e) => {
    e?.preventDefault();
    setErrorFormulario('');
    setErrorSolicitudCita('');

    if (!espacioSeleccionadoObj || !espacioSeleccionadoObj.habilitado) {
      setErrorFormulario('Por favor, selecciona un horario disponible para tu cita.');
      return;
    }

    if (!esFechaHoraFutura(espacioSeleccionadoObj.fecha_hora_inicio)) {
      setErrorFormulario(
        'No puedes seleccionar una fecha u hora que ya pasó. Por favor elige un horario futuro.'
      );
      return;
    }

    // Releer la información publicada al preparar el resumen, no reutilizar el
    // directorio que pudo cargarse antes de cambiar datos o autorizar una ficha.
    setCargandoEspacios(true);
    const secuencia = ++secuenciaConsulta.current;
    try {
      const respuesta = await consultarEspaciosClinica(idClinicaElegida, {
        ...intervaloDesde(consultaDesde, 60), incluirEstado: true,
      });
      if (secuencia !== secuenciaConsulta.current) return;
      if (seleccionActual.current?.idEspacio !== idEspacioSeleccionado) return;
      const espacio = respuesta.espacios?.find(item => item.id_espacio === idEspacioSeleccionado &&
        item.id_clinica_servicio === idClinicaServicioSeleccionado);
      setConsulta({ ...respuesta, id_clinica: idClinicaElegida, desde: consultaDesde });
      if (!espacio || espacio.disponible === false || espacio.habilitado === false ||
          espacio.es_futuro === false || !esFechaHoraFutura(espacio.fecha_hora_inicio)) {
        seleccionarEspacio('');
        setErrorFormulario('El horario ya no está disponible. Revisa el servicio, la fecha y la hora.');
        return;
      }
      setPasoActual(3);
    } catch {
      if (secuencia === secuenciaConsulta.current)
        setErrorFormulario('No se pudo actualizar el resumen de la cita. Intenta de nuevo antes de confirmar.');
    } finally {
      if (secuencia === secuenciaConsulta.current) setCargandoEspacios(false);
    }
  };

  // Confirmar cita: el registro solo existe si `POST /api/citas` responde correctamente.
  const confirmarRegistroCita = async () => {
    if (enviandoCitaRef.current) return;
    setErrorSolicitudCita('');
    setErrorFormulario('');

    if (
      !clinicaActiva ||
      !fechaSeleccionadaObj ||
      !espacioSeleccionadoObj ||
      !nombres.trim() ||
      !apellidos.trim() ||
      !validarEmail(correoFinal) ||
      !validarTelefono(telefono, { requerido: true })
    ) {
      setMostrarModalConfirmarCita(false);
      setErrorSolicitudCita(
        'Hubo un problema al procesar tu cita: verifica que hayas seleccionado clínica, fecha, horario disponible y tus datos de contacto.'
      );
      return;
    }

    setMostrarModalConfirmarCita(false);
    const idOperacion = crypto.randomUUID();
    const datos = { nombres, apellidos, telefono, id_clinica: idClinicaElegida,
      id_servicio: idClinicaServicioSeleccionado, id_espacio: espacioSeleccionadoObj.id_espacio,
      fecha: fechaSeleccionadaObj.isoFecha, desde: consultaDesde, paso: 3, origen: destinoSalida };
    try {
      guardarBorradorAgenda(sesion, datos, { tipo: 'pendiente', operacion: idOperacion });
    } catch {
      setErrorSolicitudCita('No pudimos guardar la operación de recuperación. No se envió la reserva; habilita el almacenamiento temporal e intenta de nuevo.');
      return;
    }
    setOperacion(idOperacion);
    setDatosOperacion(datos);
    await enviarOperacion(datos, idOperacion);
  };

  async function enviarOperacion(datos, idOperacion) {
    if (enviandoCitaRef.current) return;
    if (leerSesion()?.token !== sesion?.token) return;
    try { guardarBorradorAgenda(sesion, datos, { tipo: 'pendiente', operacion: idOperacion }); }
    catch {
      setErrorOperacion('No se envió la solicitud: no pudimos conservar su clave temporal. Puedes consultar la reserva existente.');
      return;
    }
    enviandoCitaRef.current = true;
    setEnviandoCita(true);
    setErrorOperacion('');
    try {
      // Siempre repetir los datos congelados con la misma clave, aunque el
      // servidor ya hubiera guardado la cita antes de perderse su respuesta.
      const respuesta = await solicitarCita(datos.id_espacio, {
        id_operacion: idOperacion, telefono: normalizarTelefono(datos.telefono),
        nombre: datos.nombres.trim(), apellidos: datos.apellidos.trim(),
      });
      if (salidaAceptada.current || leerSesion()?.token !== sesion?.token) return;
      try {
        guardarBorradorAgenda(sesion, null, { tipo: 'confirmada', operacion: idOperacion });
      } catch {
        borrarBorradorAgenda();
        setAvisoBorrador('Tu cita está guardada. No pudimos conservar el recibo temporal: guarda su referencia o consúltala en Mis citas.');
      }
      setCitaRegistrada(respuesta.cita);
      setPasoActual(3);
      onCitaConfirmada?.(respuesta.cita);
    } catch (error) {
      if (salidaAceptada.current || leerSesion()?.token !== sesion?.token) return;
      if (error.status >= 400 && error.status < 500 && error.codigo !== 'OPERACION_RESERVA_INCOMPATIBLE') {
        borrarBorradorAgenda();
        setOperacion('');
        setDatosOperacion(null);
        seleccionarEspacio('');
        setPasoActual(2);
        setCargandoEspacios(true);
        setRecargaEspacios(valor => valor + 1);
        setErrorFormulario(`${error.message} Revisa el servicio y selecciona un horario disponible.`);
      } else {
        setErrorOperacion('No pudimos confirmar la respuesta del servidor. Reintenta esta misma operación para recuperar su resultado sin duplicarla.');
      }
    } finally {
      enviandoCitaRef.current = false;
      setEnviandoCita(false);
      setRecuperando(true);
    }
  }

  // Títulos superiores dinámicos según el paso activo
  const tituloPrincipal =
    pasoActual === 1
      ? 'Primero, tus datos.'
      : pasoActual === 2
        ? 'Elige fecha y horario.'
         : citaRegistrada
           ? citaRegistrada.estado === 'confirmada' ? 'Tu cita ha sido confirmada.' : 'Recuperamos tu cita registrada.'
          : 'Revisa y confirma tu cita.';

  const subtituloPrincipal =
    pasoActual === 1
      ? 'Completa la información para continuar con tu solicitud.'
      : pasoActual === 2
        ? 'Selecciona el servicio requerido y uno de los espacios habilitados en la unidad de salud.'
        : citaRegistrada
          ? 'Guarda los datos de tu reservación y presenta tus requisitos al acudir al centro.'
           : 'Verifica el resumen de tu cita antes de confirmar tu reservación.';

  if (operacion && !citaRegistrada) return (
    <div className="agendar-page">
      {!sinEncabezado && <EncabezadoUsuario sesion={sesion} onSalir={onSalir} seccionActiva="agendar" />}
      <main className="agendar-main"><section className="agendar-form-card" aria-label="Recuperación de reserva">
        <h1>Comprobando tu reserva</h1>
        <p>Referencia de operación (no es el identificador de una cita): <code>{operacion}</code></p>
        {(recuperando || enviandoCita) && <p role="status">Consultando el resultado de la misma operación…</p>}
        {errorOperacion && <p role="alert">{errorOperacion}</p>}
        <button type="button" className="agendar-submit-btn" disabled={recuperando || enviandoCita}
          onClick={() => { setRecuperando(true); setReintentoOperacion(n => n + 1); }}>
          Comprobar reserva existente
        </button>
        {datosOperacion && <button type="button" className="agendar-submit-btn" disabled={recuperando || enviandoCita}
          onClick={() => enviarOperacion(datosOperacion, operacion)}>Reintentar la misma reserva</button>}
        <Link to="/mis-citas" className="agendar-back-link">Consultar Mis citas</Link>
        <button type="button" className="agendar-back-link" style={{ minHeight: 44 }} onClick={solicitarSalida}>Salir del agendamiento</button>
      </section></main>
      {dialogoSalida}
    </div>
  );

  return (
    <div className="agendar-page">
      {/* Header (80px) con "Agendar cita" seleccionado */}
      {!sinEncabezado && <EncabezadoUsuario sesion={sesion} onSalir={onSalir} seccionActiva="agendar" />}

      {/* Main (padding-top: 80px) */}
      <main className="agendar-main">
        <div className="agendar-background">
          <div className="agendar-container">
            {/* Top Titles (width: 1232px, height: 108px, gap: 4px) */}
            <section className="agendar-top-titles" aria-labelledby="agendar-main-heading">
              <div className="agendar-eyebrow-wrap">
                <span className="agendar-eyebrow-text">AGENDAR CITA</span>
              </div>
              <div className="agendar-heading-wrap">
                <h1 id="agendar-main-heading" className="agendar-heading-title">
                  {tituloPrincipal}
                </h1>
              </div>
              <div className="agendar-subtitle-wrap">
                <p className="agendar-subtitle-text">{subtituloPrincipal}</p>
              </div>
              <button type="button" className="agendar-back-link" style={{ minHeight: 44 }} onClick={solicitarSalida}>Salir del agendamiento</button>
            </section>

            {/* Main Layout Container (1232px x 701px) */}
            <div className="agendar-layout-grid">
              {/* Left Sidebar Progress / Summary (394.67px x 425px, #001D14) */}
              <aside className="agendar-sidebar" aria-label="Progreso de solicitud de cita">
                <div className="agendar-sidebar-top">
                  {/* Encabezado de la sede en sidebar */}
                  <div className="agendar-sidebar-header">
                    <span className="agendar-sidebar-eyebrow">SOLICITUD DE CITA</span>
                    <h2 className="agendar-sidebar-center-name">{nombreCentro}</h2>
                    <span className="agendar-sidebar-municipio">{municipioCentro}</span>
                  </div>

                  {/* Navegación de pasos (3 pasos) */}
                  <nav className="agendar-steps-nav" aria-label="Pasos para agendar cita">
                    <button
                      type="button"
                      onClick={() => !citaRegistrada && setPasoActual(1)}
                      disabled={Boolean(citaRegistrada) || enviandoCita || esperandoEspacios}
                      className={`agendar-step-item agendar-step-btn ${pasoActual === 1 ? 'is-active' : pasoActual > 1 ? 'is-completed' : ''
                        }`}
                      aria-current={pasoActual === 1 ? 'step' : undefined}
                    >
                      <span className="agendar-step-icon" aria-hidden="true">
                        {pasoActual > 1 ? (
                          <Check size={15} color="#AACFBF" />
                        ) : (
                          <User size={15} color={pasoActual === 1 ? '#FFFFFF' : '#AACFBF'} />
                        )}
                      </span>
                      <span className="agendar-step-text">1. Tus datos</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!citaRegistrada && nombres.trim() && apellidos.trim()) {
                          setPasoActual(2);
                        }
                      }}
                      disabled={Boolean(citaRegistrada) || enviandoCita || esperandoEspacios || !nombres.trim() || !apellidos.trim()}
                      className={`agendar-step-item agendar-step-btn ${pasoActual === 2 ? 'is-active' : pasoActual > 2 ? 'is-completed' : ''
                        }`}
                      aria-current={pasoActual === 2 ? 'step' : undefined}
                    >
                      <span className="agendar-step-icon" aria-hidden="true">
                        {pasoActual > 2 ? (
                          <Check size={15} color="#AACFBF" />
                        ) : (
                          <Calendar size={16} color={pasoActual === 2 ? '#FFFFFF' : '#AACFBF'} />
                        )}
                      </span>
                      <span className="agendar-step-text">2. Fecha y hora</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (
                          !citaRegistrada &&
                          nombres.trim() &&
                          apellidos.trim() &&
                          espacioSeleccionadoObj
                        ) {
                          manejarAvanzarPaso3();
                        }
                      }}
                      disabled={
                        Boolean(citaRegistrada) ||
                        enviandoCita || esperandoEspacios ||
                        !nombres.trim() ||
                        !apellidos.trim() ||
                        !espacioSeleccionadoObj
                      }
                      className={`agendar-step-item agendar-step-btn ${pasoActual === 3 ? 'is-active' : ''
                        }`}
                      aria-current={pasoActual === 3 ? 'step' : undefined}
                    >
                      <span className="agendar-step-icon" aria-hidden="true">
                        <CheckCircle2
                          size={17}
                          color={pasoActual === 3 ? '#FFFFFF' : '#AACFBF'}
                        />
                      </span>
                      <span className="agendar-step-text">3. Confirmación</span>
                    </button>
                  </nav>
                </div>

                {/* Nota inferior de confidencialidad */}
                <div className="agendar-sidebar-footer-margin">
                  <div className="agendar-sidebar-footer-border">
                    <div className="agendar-sidebar-footer-row">
                      <span className="agendar-sidebar-lock-icon" aria-hidden="true">
                        <Lock size={13} color="#AACFBF" />
                      </span>
                      <span className="agendar-sidebar-footer-text">
                        Tus datos son confidenciales y seguros.
                      </span>
                    </div>
                  </div>
                </div>

                {/* Círculo decorativo inferior derecho */}
                <div className="agendar-sidebar-decor-circle" aria-hidden="true" />
              </aside>

              {/* Right Content Area / Form (813.33px x 697.67px, #FFFFFF) */}
              <section className="agendar-form-card" aria-labelledby="agendar-form-heading">
                {avisoBorrador && <p role="status">{avisoBorrador}</p>}
                {avisoDisponibilidad && <p role="status">{avisoDisponibilidad}</p>}
                {errorPersistencia && <p role="alert">{errorPersistencia}</p>}
                {errorFormulario && (
                  <div className="auth-error-alert" role="alert" style={{ width: '100%' }}>
                    {errorFormulario}
                  </div>
                )}

                {/* =========================================================
                    PASO 1 DE 3: TUS DATOS + SELECCIÓN DE CENTRO (`usuarios` y `clinicas`)
                   ========================================================= */}
                {pasoActual === 1 && (
                  <>
                    <div className="agendar-form-header">
                      <span className="agendar-form-step-label">PASO 1 DE 3</span>
                      <h2 id="agendar-form-heading" className="agendar-form-title">
                        Datos para tu cita
                      </h2>
                      <p className="agendar-form-subtitle">
                        Usaremos esta información para identificar tu solicitud.
                      </p>
                    </div>

                    <form className="agendar-form" onSubmit={manejarAvanzarPaso2} noValidate>
                      {/* Selector de Centro de Salud (`clinicas`) */}
                      <div className="agendar-step2-section">
                        <label htmlFor="agendar-centro-select" className="agendar-label">
                          Centro o unidad de salud *
                        </label>
                        {cargandoClinicas ? (
                          <div className="agendar-skeleton-box" aria-label="Cargando establecimientos disponibles" role="status" />
                        ) : errorClinicas ? (
                          <div className="auth-error-alert" role="alert">
                            {errorClinicas}{' '}
                            {typeof onReintentarClinicas === 'function' && (
                              <button type="button" className="agendar-back-link" onClick={onReintentarClinicas}>
                                Reintentar
                              </button>
                            )}
                          </div>
                        ) : (
                          <FiltroDesplegable
                            value={idClinicaElegida}
                            onChange={manejarCambioClinica}
                            ariaLabel="Centro o unidad de salud"
                            placeholder="Selecciona un establecimiento"
                            searchable
                            searchPlaceholder="Buscar por clínica o municipio…"
                            emptyMessage="No hay establecimientos habilitados que coincidan."
                            options={catalogoCentros.map((sede) => {
                              const municipio = (sede.municipio || 'Oaxaca').trim();
                              const nombre = (sede.nombre || '').trim();
                              const yaIncluyeMunicipio = municipio && nombre.toLocaleLowerCase('es').includes(municipio.toLocaleLowerCase('es'));
                              return {
                                value: sede.id_clinica,
                                label: yaIncluyeMunicipio ? nombre : `${nombre} — ${municipio}`,
                              };
                            })}
                          />
                        )}
                      </div>

                      <p className="agendar-aviso-disponibilidad" role="note">Aquí aparecen clínicas aprobadas con al menos un cupo futuro disponible. Después podrás elegir entre sus servicios y fechas con disponibilidad. Si no encuentras una clínica, consulta su ficha en el mapa: tener un horario registrado no significa que haya publicado cupos.</p>

                      {/* Fila 1: Nombre(s) * y Apellidos * */}
                      <div className="agendar-form-row">
                        <div className="agendar-field-group">
                          <label htmlFor="agendar-nombres" className="agendar-label">
                            Nombre(s) *
                          </label>
                          <input
                            id="agendar-nombres"
                            type="text"
                            required
                            minLength={NOMBRE_MIN}
                            maxLength={NOMBRE_MAX}
                            value={nombres}
                            onChange={(e) =>
                              setNombres(limpiarTextoNombre(e.target.value, NOMBRE_MAX))
                            }
                            placeholder="Mariana"
                            className="agendar-input"
                          />
                        </div>

                        <div className="agendar-field-group">
                          <label htmlFor="agendar-apellidos" className="agendar-label">
                            Apellidos *
                          </label>
                          <input
                            id="agendar-apellidos"
                            type="text"
                            required
                            minLength={APELLIDOS_MIN}
                            maxLength={APELLIDOS_MAX}
                            value={apellidos}
                            onChange={(e) =>
                              setApellidos(limpiarTextoNombre(e.target.value, APELLIDOS_MAX))
                            }
                            placeholder="López Ruiz"
                            className="agendar-input"
                          />
                        </div>
                      </div>

                      {/* Fila 2: Teléfono y Correo de contacto */}
                      <div className="agendar-form-row">
                        <div className="agendar-field-group">
                          <label htmlFor="agendar-telefono" className="agendar-label">
                            Teléfono de México (+52) *
                          </label>
                          <CampoTelefono
                            id="agendar-telefono"
                            type="tel"
                            inputMode="tel"
                            required
                            maxLength={20}
                            value={telefono}
                            onChange={(e) => setTelefono(e.target.value)}
                            placeholder="951 000 0000"
                            aria-describedby="agendar-telefono-ayuda"
                            className="agendar-input"
                          />
                          <small id="agendar-telefono-ayuda" style={{ color: '#414845', fontSize: '12px' }}>
                            10 dígitos nacionales; puedes pegar el número con +52.
                          </small>
                        </div>

                        <div className="agendar-field-group">
                          <label htmlFor="agendar-correo" className="agendar-label">
                            Correo de contacto *
                          </label>
                          <input
                            id="agendar-correo"
                            type="email"
                            required
                            maxLength={255}
                            value={correoFinal}
                            readOnly={Boolean(correoSesion)}
                            onChange={(e) => setCorreoContacto(e.target.value)}
                            placeholder="mariana@correo.ejemplo"
                            className="agendar-input"
                          />
                        </div>
                      </div>

                      {/* Privacy Notice Box */}
                      <div className="agendar-privacy-box">
                        <span className="agendar-privacy-icon" aria-hidden="true">
                          <ShieldCheck size={17} color="#596763" />
                        </span>
                        <span className="agendar-privacy-text">
                          El centro seleccionado y la administración autorizada pueden consultar los datos necesarios para gestionar tu cita.
                        </span>
                      </div>

                      {/* Summary Cards Grid */}
                      <div className="agendar-summary-grid">
                        {/* Tarjeta 1: Tu visita */}
                        <div className="agendar-summary-card">
                          <span className="agendar-summary-title">Tu visita</span>
                          <span className="agendar-summary-strong">
                            Centro: {centroResumen}
                          </span>
                          <span className="agendar-summary-regular">
                            Servicio y horario: Se eligen en el Paso 2
                          </span>
                        </div>

                        {/* Tarjeta 2: Antes de acudir */}
                        <div className="agendar-summary-card">
                          <span className="agendar-summary-title">Antes de acudir</span>
                          <span className="agendar-summary-regular agendar-requisitos">{requisitoResumen}</span>
                          <span className="agendar-summary-strong">
                            Horario: {horarioResumen}
                          </span>
                        </div>
                      </div>

                      {/* Actions Footer */}
                      <div className="agendar-actions-margin">
                        <div className="agendar-actions-footer">
                          {typeof onVolverAlCentro === 'function' ? (
                            <button
                              type="button"
                              onClick={() => onVolverAlCentro(idClinicaElegida)}
                              className="agendar-back-link"
                            >
                              <ArrowLeft size={13} color="#414845" aria-hidden="true" />
                              <span>Volver al centro</span>
                            </button>
                          ) : (
                            <Link to="/mapa" className="agendar-back-link">
                              <ArrowLeft size={13} color="#414845" aria-hidden="true" />
                              <span>Volver al centro</span>
                            </Link>
                          )}

                          <button
                            type="submit"
                            className="agendar-submit-btn"
                            disabled={!clinicaActiva || cargandoClinicas}
                          >
                            <span className="agendar-submit-btn-text">Elegir fecha y hora</span>
                            <ArrowRight size={13} color="#FFFFFF" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </form>
                  </>
                )}

                {/* =========================================================
                    PASO 2 DE 3: FECHA Y HORA (`clinicas_servicios`, `horarios_atencion`, `espacios_disponibles`)
                   ========================================================= */}
                {pasoActual === 2 && (
                  <>
                    <div className="agendar-form-header">
                      <span className="agendar-form-step-label">PASO 2 DE 3</span>
                      <h2 id="agendar-form-heading" className="agendar-form-title">
                        Selecciona servicio, fecha y horario
                      </h2>
                      <p className="agendar-form-subtitle">
                        Elige el servicio médico requerido y el espacio disponible para tu atención.
                      </p>
                    </div>

                    <form className="agendar-form agendar-form--consulta-disponibilidad" noValidate onSubmit={evento => {
                      evento.preventDefault();
                      const desde = new FormData(evento.currentTarget).get('desde');
                      const fallo = validarIntervalo(desde, desde, isoHoyLocal());
                      if (fallo) { setErrorFormulario(fallo); return; }
                      setErrorFormulario('');
                      setErrorSolicitudCita('');
                      if (desde !== consultaDesde) {
                        setFechaSeleccionadaIso('');
                        seleccionarEspacio('');
                      }
                      setConsulta(null);
                      setCargandoEspacios(true);
                      setConsultaDesde(desde);
                      setRecargaEspacios(valor => valor + 1);
                    }}>
                      <div className="agendar-field-group">
                        <label htmlFor="agendar-consulta-desde" className="agendar-label">Consultar disponibilidad desde</label>
                        <input key={consultaDesde} id="agendar-consulta-desde" name="desde" type="date"
                          className="agendar-input" min={isoHoyLocal()} max="9999-12-31"
                          defaultValue={consultaDesde} required disabled={esperandoEspacios} />
                        <p className="agendar-form-subtitle">
                          Mostrando del {consultaDesde} al {intervaloDesde(consultaDesde, 60).hasta}. Puedes consultar fechas posteriores. Los horarios se actualizan automáticamente cada 10 segundos.
                        </p>
                      </div>
                      <button type="submit" className="agendar-submit-btn" disabled={esperandoEspacios}>
                        <span className="agendar-submit-btn-text">Consultar disponibilidad</span>
                      </button>
                    </form>
                    <form className="agendar-form" onSubmit={manejarAvanzarPaso3} noValidate>
                      {esperandoEspacios && (
                        <div className="agendar-loading-skeletons" role="status" aria-label="Consultando servicios, fechas y horarios disponibles">
                          <div className="agendar-skeleton-box" />
                          <div className="agendar-skeleton-row">
                            <div className="agendar-skeleton-chip" />
                            <div className="agendar-skeleton-chip" />
                            <div className="agendar-skeleton-chip" />
                          </div>
                          <div className="agendar-skeleton-row">
                            <div className="agendar-skeleton-slot" />
                            <div className="agendar-skeleton-slot" />
                            <div className="agendar-skeleton-slot" />
                            <div className="agendar-skeleton-slot" />
                          </div>
                        </div>
                      )}
                      {errorEspacios && (
                        <div className="auth-error-alert" role="alert">
                          {errorEspacios}{' '}
                          <button
                            type="button"
                            className="agendar-back-link"
                            onClick={() => {
                              setCargandoEspacios(true);
                              setErrorEspacios('');
                              setRecargaEspacios((valor) => valor + 1);
                            }}
                          >
                            Reintentar
                          </button>
                        </div>
                      )}
                      {!esperandoEspacios && !errorEspacios && serviciosClinica.length === 0 && (
                        <p className="agendar-form-subtitle" role="status">
                          Este centro no tiene horarios disponibles en este intervalo. Consulta otra fecha o elige otro centro.
                        </p>
                      )}
                      {/* 1. Servicio requerido (`clinicas_servicios` -> `id_clinica_servicio`) */}
                      {!esperandoEspacios && (
                      <div className="agendar-step2-section">
                        <span className="agendar-label">
                          Servicio solicitado en {nombreCentro} *
                        </span>
                        <FiltroDesplegable
                          value={servicioSeleccionadoObj?.id_clinica_servicio || ''}
                          onChange={(valor) => {
                            setIdClinicaServicioSeleccionado(valor);
                            setFechaSeleccionadaIso('');
                            seleccionarEspacio('');
                          }}
                          ariaLabel={`Servicio solicitado en ${nombreCentro}`}
                          placeholder="Selecciona un servicio"
                          disabled={esperandoEspacios || Boolean(errorEspacios) || serviciosClinica.length === 0}
                          options={serviciosClinica.map((srv) => ({
                            value: srv.id_clinica_servicio,
                            label: `${srv.nombre} (${srv.categoria})`,
                          }))}
                        />
                      </div>
                      )}

                      {/* 2. Selección de día (`horarios_atencion` / `fecha_hora_inicio`) */}
                      <div className="agendar-step2-section">
                        <span className="agendar-label">Fecha disponible *</span>
                        <div className="agendar-dates-grid" role="radiogroup" aria-label="Fechas disponibles">
                          {fechasDisponibles.map((f) => {
                            const activa = f.isoFecha === fechaSeleccionadaObj?.isoFecha;
                            return (
                              <button
                                key={f.isoFecha}
                                type="button"
                                role="radio"
                                aria-checked={activa}
                                onClick={() => {
                                  setFechaSeleccionadaIso(f.isoFecha);
                                  seleccionarEspacio('');
                                }}
                                className={`agendar-date-chip ${activa ? 'is-selected' : ''}`}
                              >
                                <span className="agendar-date-day">{f.diaNombre}</span>
                                <span className="agendar-date-num">{f.etiquetaCorta.replace(`${f.diaNombre} `, '')}</span>
                              </button>
                            );
                          })}
                        </div>
                        {!esperandoEspacios && !errorEspacios && serviciosClinica.length > 0 && fechasDisponibles.length === 0 && (
                          <p className="agendar-form-subtitle" role="status">
                            No hay fechas disponibles para este servicio en los próximos días.
                          </p>
                        )}
                      </div>

                      {/* 3. Selección de hora (`espacios_disponibles`: id_espacio, fecha_hora_inicio, habilitado) */}
                      <div className="agendar-step2-section">
                        <div className="agendar-slots-header">
                          <span className="agendar-label">
                            Horarios disponibles ({horarioResumen}) *
                          </span>
                        </div>
                        <div className="agendar-slots-grid" role="radiogroup" aria-label="Horarios disponibles">
                          {espaciosDelDia.map((esp) => {
                            const seleccionado = esp.id_espacio === espacioSeleccionadoObj?.id_espacio;
                            return (
                              <button
                                key={esp.id_espacio}
                                type="button"
                                role="radio"
                                aria-checked={seleccionado}
                                disabled={!esp.habilitado}
                                onClick={() => {
                                  seleccionarEspacio(esp.id_espacio); setAvisoDisponibilidad('');
                                  setFechaSeleccionadaIso(fechaSeleccionadaObj.isoFecha);
                                }}
                                className={`agendar-slot-btn ${seleccionado ? 'is-selected' : ''} ${esp.esPasado ? 'is-elapsed' : !esp.habilitado ? 'is-disabled' : ''}`}
                              >
                                {esp.esPasado ? (
                                  <Ban size={13} color="#7C8581" aria-hidden="true" />
                                ) : esp.estaOcupado ? (
                                  <Lock size={13} color="#9AA39F" aria-hidden="true" />
                                ) : (
                                  <Clock
                                    size={13}
                                    color={seleccionado ? '#FFFFFF' : '#001D14'}
                                    aria-hidden="true"
                                  />
                                )}
                                <span>{esp.etiqueta}</span>
                                {esp.esPasado ? (
                                  <span className="agendar-slot-status">Horario transcurrido</span>
                                ) : esp.estaOcupado ? (
                                  <span className="agendar-slot-status">Ocupado</span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                        {!esperandoEspacios && !errorEspacios && espaciosDelDia.length === 0 && (
                          <p className="agendar-form-subtitle" role="status">
                            No hay horarios disponibles para la fecha seleccionada. Elige otra fecha o servicio.
                          </p>
                        )}
                      </div>

                      {/* Resumen de selección de espacio */}
                      <div className="agendar-summary-grid">
                        <div className="agendar-summary-card">
                          <span className="agendar-summary-title">Espacio seleccionado</span>
                          <span className="agendar-summary-strong">
                            Fecha: {fechaSeleccionadaObj?.etiquetaCompleta}
                          </span>
                          <span className="agendar-summary-strong">
                            Hora de inicio: {espacioSeleccionadoObj?.etiqueta || 'Por seleccionar'}
                          </span>
                        </div>

                        <div className="agendar-summary-card">
                          <span className="agendar-summary-title">Antes de acudir</span>
                          <span className="agendar-summary-regular agendar-requisitos">{requisitoResumen}</span>
                          <span className="agendar-summary-strong">
                            Modalidad: Requiere cita previa
                          </span>
                        </div>
                      </div>

                      {/* Actions Footer */}
                      <div className="agendar-actions-margin">
                        <div className="agendar-actions-footer">
                          <button
                            type="button"
                            onClick={() => setPasoActual(1)}
                            className="agendar-back-link"
                            disabled={esperandoEspacios}
                          >
                            <ArrowLeft size={13} color="#414845" aria-hidden="true" />
                            <span>Volver a tus datos</span>
                          </button>

                          <button type="submit" className="agendar-submit-btn" disabled={esperandoEspacios || !espacioSeleccionadoObj}>
                            <span className="agendar-submit-btn-text">
                              Revisar y confirmar
                            </span>
                            <ArrowRight size={13} color="#FFFFFF" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </form>
                  </>
                )}

                {/* =========================================================
                    PASO 3 DE 3: CONFIRMACIÓN Y RESUMEN DE LA CITA (Tabla `citas`)
                   ========================================================= */}
                {pasoActual === 3 && (
                  <>
                    <div className="agendar-form-header">
                      <span className="agendar-form-step-label">PASO 3 DE 3</span>
                      <h2 id="agendar-form-heading" className="agendar-form-title">
                        {citaRegistrada
                          ? citaRegistrada.estado === 'confirmada' ? '¡Tu cita se pidió correctamente!' : 'Detalle de la reserva recuperada'
                          : 'Resumen y confirmación de tu cita'}
                      </h2>
                      <p className="agendar-form-subtitle">
                        {citaRegistrada
                          ? 'Tu solicitud quedó registrada exitosamente. Presenta este resumen al acudir a la unidad.'
                          : 'Revisa cuidadosamente los datos de tu cita antes de confirmar tu reservación.'}
                      </p>
                    </div>

                    {/* Estado de éxito: La cita se pidió */}
                    {citaRegistrada && (
                      <div className="agendar-confirmed-banner" role="status">
                        <CheckCircle2 size={20} color="#001D14" aria-hidden="true" />
                        <div>
                          <strong>
                            {citaRegistrada.estado === 'confirmada' ? '¡La cita se pidió correctamente!' : 'Reserva recuperada. Revisa su estado actual.'}
                          </strong>
                          <p style={{ margin: '2px 0 0', fontSize: '13px', color: '#414845' }}>
                            Estado:{' '}
                            <strong>{ETIQUETAS_ESTADO[citaRegistrada.estado] || citaRegistrada.estado}</strong>
                          </p>
                          <FolioCita cita={citaRegistrada} />
                        </div>
                      </div>
                    )}

                    {/* Estado de guardado: esperando la respuesta del servidor */}
                    {enviandoCita && !citaRegistrada && (
                      <div className="agendar-confirmed-banner" role="status">
                        <Loader2 size={20} color="#001D14" className="agendar-spin" aria-hidden="true" />
                        <div>
                          <strong>Agendando tu cita…</strong>
                          <p style={{ margin: '2px 0 0', fontSize: '13px', color: '#414845' }}>
                            Estamos reservando el horario en el servidor. No cierres esta página.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Estado de error: Hubo un problema al pedir la cita */}
                    {errorSolicitudCita && !citaRegistrada && (
                      <div className="agendar-problem-banner" role="alert">
                        <div className="agendar-problem-top">
                          <AlertCircle size={20} color="#991B1B" aria-hidden="true" />
                          <div>
                            <strong className="agendar-problem-title">
                              Hubo un problema al pedir tu cita
                            </strong>
                            <p className="agendar-problem-message">{errorSolicitudCita}</p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Tarjetas de resumen completo basadas en el esquema de Base de Datos */}
                    <div className="agendar-confirm-summary-stack">
                      {/* 1. Datos de la persona (`usuarios`) */}
                      <div className="agendar-confirm-block">
                        <div className="agendar-confirm-block-header">
                          <User size={15} color="#001D14" aria-hidden="true" />
                          <h3 className="agendar-confirm-block-title">
                            1. Persona que recibirá la atención
                          </h3>
                        </div>
                        <div className="agendar-confirm-grid-2">
                          <div>
                            <span className="agendar-confirm-label">Nombre completo</span>
                            <p className="agendar-confirm-value">
                              {resumen.nombre}
                            </p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Correo electrónico</span>
                            <p className="agendar-confirm-value">{resumen.correo}</p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Teléfono de contacto</span>
                            <p className="agendar-confirm-value">
                              {resumen.telefono}
                            </p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Estado de solicitud</span>
                            <p className="agendar-confirm-value">
                              {citaRegistrada
                                ? ETIQUETAS_ESTADO[citaRegistrada.estado] || citaRegistrada.estado
                                : errorSolicitudCita
                                  ? 'No se pudo enviar (revisar problema)'
                                  : 'Pendiente de confirmación'}
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* 2. Datos de la unidad y servicio (`clinicas` + `clinicas_servicios` + `servicios`) */}
                      <div className="agendar-confirm-block">
                        <div className="agendar-confirm-block-header">
                          <Building2 size={15} color="#001D14" aria-hidden="true" />
                          <h3 className="agendar-confirm-block-title">
                            2. Unidad de salud y servicio
                          </h3>
                        </div>
                        <div className="agendar-confirm-grid-2">
                          <div>
                            <span className="agendar-confirm-label">Unidad de Salud</span>
                            <p className="agendar-confirm-value">{resumen.clinica}</p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Servicio solicitado</span>
                            <p className="agendar-confirm-value">
                              {resumen.servicio}
                            </p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Municipio</span>
                            <p className="agendar-confirm-value">{resumen.municipio}</p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Dirección</span>
                            <p className="agendar-confirm-value">{resumen.direccion}</p>
                          </div>
                        </div>
                      </div>

                      {/* 3. Fecha, hora y requisitos (`espacios_disponibles` + `citas`) */}
                      <div className="agendar-confirm-block">
                        <div className="agendar-confirm-block-header">
                          <Calendar size={15} color="#001D14" aria-hidden="true" />
                          <h3 className="agendar-confirm-block-title">
                            3. Fecha, horario y requisitos
                          </h3>
                        </div>
                        <div className="agendar-confirm-grid-2">
                          <div>
                            <span className="agendar-confirm-label">Fecha programada</span>
                            <p className="agendar-confirm-value">
                              {resumen.inicio ? describirFecha(isoFechaLocal(resumen.inicio)).etiquetaCompleta : 'Por seleccionar'}
                            </p>
                          </div>
                          <div>
                            <span className="agendar-confirm-label">Hora de inicio</span>
                            <p className="agendar-confirm-value">
                              {resumen.inicio ? `${etiquetaHora(resumen.inicio)} h (hora de Oaxaca)` : 'Por seleccionar'}
                            </p>
                          </div>
                          <div style={{ gridColumn: '1 / -1' }}>
                            <span className="agendar-confirm-label">
                              Requisitos para acudir a la cita
                            </span>
                            <p className="agendar-confirm-value agendar-requisitos">{resumen.requisitos}</p>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Actions Footer del Paso 3 */}
                    <div className="agendar-actions-margin">
                      <div className="agendar-actions-footer">
                        {!citaRegistrada ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setPasoActual(2)}
                              className="agendar-back-link"
                              disabled={enviandoCita}
                            >
                              <ArrowLeft size={13} color="#414845" aria-hidden="true" />
                              <span>{errorSolicitudCita ? 'Elegir otro horario' : 'Cambiar fecha u hora'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setMostrarModalConfirmarCita(true)}
                              className="agendar-submit-btn"
                              disabled={enviandoCita || !espacioSeleccionadoObj}
                            >
                              <span className="agendar-submit-btn-text">
                                {enviandoCita ? 'Agendando tu cita…' : 'Confirmar cita'}
                              </span>
                              {enviandoCita
                                ? <Loader2 size={14} color="#FFFFFF" className="agendar-spin" aria-hidden="true" />
                                : <Check size={14} color="#FFFFFF" aria-hidden="true" />}
                            </button>
                          </>
                        ) : (
                          <>
                            <Link to="/mis-citas" className="agendar-back-link">Consultar Mis citas</Link>
                            <button
                              type="button"
                              onClick={() => {
                                borrarBorradorAgenda();
                                setOperacion('');
                                setDatosOperacion(null);
                                setCitaRegistrada(null);
                                setIdClinicaServicioSeleccionado('');
                                setFechaSeleccionadaIso('');
                                seleccionarEspacio('');
                                setConsulta(null);
                                setErrorSolicitudCita('');
                                setPasoActual(1);
                                setCargandoEspacios(true);
                                setRecargaEspacios((valor) => valor + 1);
                              }}
                              className="agendar-back-link"
                            >
                              <FileText size={13} color="#414845" aria-hidden="true" />
                              <span>Agendar otra cita</span>
                            </button>

                            {typeof onVolverAlCentro === 'function' ? (
                              <button
                                type="button"
                                onClick={() => onVolverAlCentro('')}
                                className="agendar-submit-btn"
                              >
                                <MapPin size={14} color="#FFFFFF" aria-hidden="true" />
                                <span className="agendar-submit-btn-text">
                                  Volver al mapa
                                </span>
                              </button>
                            ) : (
                              <Link
                                to="/mapa"
                                className="agendar-submit-btn"
                                style={{ textDecoration: 'none' }}
                              >
                                <MapPin size={14} color="#FFFFFF" aria-hidden="true" />
                                <span className="agendar-submit-btn-text">
                                  Volver al mapa
                                </span>
                              </Link>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </section>
            </div>
          </div>
        </div>
      </main>

      {/* Modal reutilizable de confirmación para registrar la cita */}
      {dialogoSalida}
      <ModalConfirmacion
        abierto={mostrarModalConfirmarCita}
        titulo="¿Confirmas el registro de tu cita?"
        mensaje={`Se reservará tu espacio para "${resumen.servicio}" en ${resumen.clinica} el día ${fechaSeleccionadaObj?.etiquetaCompleta} a las ${espacioSeleccionadoObj?.etiqueta} a nombre de ${resumen.nombre}. Dirección: ${resumen.direccion}. Requisitos: ${resumen.requisitos}`}
        textoCancelar="Revisar de nuevo"
        textoConfirmar="Sí, confirmar cita"
        onCancelar={() => setMostrarModalConfirmarCita(false)}
        onConfirmar={confirmarRegistroCita}
      />

      <PiePagina />
    </div>
  );
}
