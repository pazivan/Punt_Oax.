import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  User,
} from 'lucide-react';
import EncabezadoUsuario from './EncabezadoUsuario.jsx';
import PiePagina from './PiePagina.jsx';
import EncabezadoClinica from '../Clinica/EncabezadoClinica.jsx';
import EliminarClinica from '../Cuenta/EliminarClinica.jsx';
import {
  actualizarPerfilUsuario,
  consultarCitasUsuario,
  consultarMiFicha,
  consultarPerfil,
  consultarPerfilClinica,
  establecerPasswordGoogle,
  marcarPasswordEstablecidaLocal,
} from '../../api/auth.js';
import { ReautenticarGoogle } from '../Auth/GoogleAuth.jsx';
import {
  PASSWORD_REQUISITOS,
  validarPassword,
  validarTelefono,
  normalizarTelefono,
  MENSAJE_TELEFONO,
} from '../../utils/validaciones.js';
import { guardarPerfilLocal, leerPerfilLocal } from '../../utils/perfilLocal.js';
import '../../styles/Inicio.css';
import CampoTelefono from '../CampoTelefono.jsx';

import { NOMBRE_MIN, NOMBRE_MAX, NOMBRE_MIN as APELLIDOS_MIN, APELLIDOS_MAX, REGEX_NOMBRE as REGEX_SOLO_LETRAS, limpiarTextoNombre } from '../../utils/nombres.mjs';

/**
 * MiPerfil - Vista de perfil del usuario autenticado.
 * Muestra los detalles de su cuenta, resumen de citas, edición de datos personales
 * de contacto y módulo de cambio de contraseña con validaciones.
 */
export default function MiPerfil({ sesion, perfil, onSalir, onEliminarCuenta, sinEncabezado = false }) {
  const esClinica = sesion?.tipo === 'clinica' || perfil?.rol === 'clinica';
  const correoCuenta =
    sesion?.cuenta?.correo || perfil?.correo || '';
  const idCuenta =
    sesion?.cuenta?.id_clinica ||
    sesion?.cuenta?.id ||
    perfil?.id ||
    'Verificado en sesión';
  const rolCuenta =
    esClinica
      ? 'Clínica / Centro'
      : perfil?.rol === 'administrador'
        ? 'Administrador'
        : 'Paciente / Usuario';

  const datosIniciales = useMemo(() => {
    if (esClinica) {
      return {
        nombre: sesion?.cuenta?.nombre || '',
        apellidos: '',
        telefono: '',
      };
    }
    const guardados = leerPerfilLocal(idCuenta);
    return {
      nombre: guardados.nombre || sesion?.cuenta?.nombre || '',
      apellidos: guardados.apellidos || sesion?.cuenta?.apellidos || '',
      telefono: guardados.telefono || sesion?.cuenta?.telefono || '',
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idCuenta, esClinica]);

  const [nombre, setNombre] = useState(
    () => datosIniciales.nombre || sesion?.cuenta?.nombre || ''
  );
  const [apellidos, setApellidos] = useState(() => datosIniciales.apellidos || '');
  const [telefono, setTelefono] = useState(() => datosIniciales.telefono || '');
  const [mensajeDatos, setMensajeDatos] = useState('');
  const [errorDatos, setErrorDatos] = useState('');

  // Estado de cambio de contraseña
  const [passwordActual, setPasswordActual] = useState('');
  const [passwordNueva, setPasswordNueva] = useState('');
  const [passwordConfirmacion, setPasswordConfirmacion] = useState('');
  const [mostrarActual, setMostrarActual] = useState(false);
  const [mostrarNueva, setMostrarNueva] = useState(false);
  const [mostrarConfirmacion, setMostrarConfirmacion] = useState(false);
  const [guardandoPassword, setGuardandoPassword] = useState(false);
  const [mensajePassword, setMensajePassword] = useState('');
  const [errorPassword, setErrorPassword] = useState('');
  const [passwordEstablecida, setPasswordEstablecida] = useState(false);
  const [credencialesRemotas, setCredencialesRemotas] = useState(null);
  const [mostrarWidgetGoogle, setMostrarWidgetGoogle] = useState(false);
  const [reauthGoogle, setReauthGoogle] = useState(null);

  const tieneGoogleCuenta =
    credencialesRemotas?.tiene_google ??
    perfil?.tiene_google ??
    sesion?.cuenta?.tiene_google ??
    false;
  const tienePasswordCuenta =
    passwordEstablecida ||
    (credencialesRemotas?.tiene_password ??
      perfil?.tiene_password ??
      sesion?.cuenta?.tiene_password ??
      true);

  const esGoogleSinPassword =
    !esClinica &&
    (perfil?.rol === 'usuario' || sesion?.tipo === 'usuario') &&
    tieneGoogleCuenta === true &&
    tienePasswordCuenta === false;

  useEffect(() => {
    if (!reauthGoogle?.credential) return undefined;
    const temporizador = setTimeout(() => {
      setReauthGoogle(null);
      setMostrarWidgetGoogle(false);
      setErrorPassword('La verificación reciente con Google expiró por tiempo. Vuelve a confirmar tu identidad.');
    }, 270000);
    return () => clearTimeout(temporizador);
  }, [reauthGoogle]);

  // Resumen de citas del usuario (y perfil/ficha verificados si es clínica)
  const [citas, setCitas] = useState([]);
  const [fichaClinica, setFichaClinica] = useState(null);
  const [perfilClinicaDatos, setPerfilClinicaDatos] = useState(null);
  const [clinicaResuelta, setClinicaResuelta] = useState(false);
  const [restringidoPostulacion, setRestringidoPostulacion] = useState(false);
  const cargandoClinica = esClinica && !clinicaResuelta;

  useEffect(() => {
    let activo = true;
    if (esClinica) {
      Promise.all([
        consultarPerfilClinica(),
        consultarMiFicha().catch(() => null),
      ])
        .then(([perfilResp, fichaResp]) => {
          if (!activo) return;
          const estado = perfilResp?.clinica?.estado_publicacion || fichaResp?.clinica?.estado_publicacion;
          if (estado !== 'aprobada') {
            setRestringidoPostulacion(true);
            setClinicaResuelta(true);
            return;
          }
          setPerfilClinicaDatos(perfilResp?.clinica || null);
          setFichaClinica(fichaResp);
          if (perfilResp?.clinica?.nombre) {
            setNombre(perfilResp.clinica.nombre);
          } else if (fichaResp?.clinica?.nombre) {
            setNombre(fichaResp.clinica.nombre);
          }
          setClinicaResuelta(true);
        })
        .catch((err) => {
          if (!activo) return;
          if (err?.status === 403) {
            setRestringidoPostulacion(true);
          }
          setPerfilClinicaDatos(null);
          setFichaClinica(null);
          setClinicaResuelta(true);
        });
      return () => {
        activo = false;
      };
    }

    consultarPerfil({ segundoPlano: true })
      .then((datos) => {
        if (!activo || !datos?.usuarioAutenticado) return;
        setCredencialesRemotas({
          tiene_google: datos.usuarioAutenticado.tiene_google,
          tiene_password: datos.usuarioAutenticado.tiene_password,
        });
      })
      .catch(() => {});

    consultarCitasUsuario()
      .then((res) => {
        if (!activo) return;
        setCitas(Array.isArray(res?.citas) ? res.citas : []);
      })
      .catch(() => {
        if (!activo) return;
        setCitas([]);
      });
    return () => {
      activo = false;
    };
  }, [esClinica]);

  const datosClinicaAprobados = perfilClinicaDatos || fichaClinica?.clinica || null;
  const enModoPanelAprobado =
    esClinica && datosClinicaAprobados?.estado_publicacion === 'aprobada';

  const ETIQUETAS_TIPO_CLINICA = {
    publica: 'Institución pública',
    privada: 'Clínica privada',
    ong: 'Organización social (ONG)',
    otra: 'Otra institución',
  };

  const estadoSolicitudClinica = useMemo(() => {
    if (!esClinica) return '';
    const pub = datosClinicaAprobados?.estado_publicacion;
    const fichaEst = fichaClinica?.clinica?.estado_ficha;
    const postEst = fichaClinica?.postulacion?.estado;

    if (pub === 'aprobada') return 'Clínica aprobada y publicada';
    if (postEst === 'pendiente' || fichaEst === 'pendiente_revision') {
      return 'Enviada para revisión';
    }
    if (fichaEst === 'rechazada' || pub === 'rechazada') {
      return 'Requiere correcciones';
    }
    return 'Aún no registrada (en borrador)';
  }, [esClinica, datosClinicaAprobados, fichaClinica]);

  const nombreClinicaOficial =
    datosClinicaAprobados?.nombre || sesion?.cuenta?.nombre || '';

  const nombreCompletoVista = esClinica
    ? (nombreClinicaOficial || correoCuenta || 'Mi clínica')
    : ([nombre.trim(), apellidos.trim()].filter(Boolean).join(' ') ||
      sesion?.cuenta?.nombre ||
      correoCuenta ||
      'Mi perfil');

  const cumplePoliticaNueva = validarPassword(passwordNueva);
  const esDiferenteActual =
    Boolean(passwordNueva) && passwordNueva !== passwordActual;
  const coincideConfirmacion =
    Boolean(passwordNueva) && passwordNueva === passwordConfirmacion;

  async function manejarGuardarDatos(e) {
    e.preventDefault();
    if (esClinica) {
      setErrorDatos(
        'El nombre de la clínica y los datos sujetos a revisión son de solo lectura. Solicita una actualización para aprobación del administrador.'
      );
      return;
    }
    setMensajeDatos('');
    setErrorDatos('');

    const nombreLimpio = nombre.trim();
    const apellidosLimpios = apellidos.trim();
    const telefonoLimpio = normalizarTelefono(telefono);

    if (nombreLimpio) {
      if (nombreLimpio.length < NOMBRE_MIN || nombreLimpio.length > NOMBRE_MAX) {
        setErrorDatos(
          `El nombre debe tener entre ${NOMBRE_MIN} y ${NOMBRE_MAX} caracteres.`
        );
        return;
      }
      if (!REGEX_SOLO_LETRAS.test(nombreLimpio)) {
        setErrorDatos(
          'El nombre solo puede contener letras y espacios (sin números ni símbolos).'
        );
        return;
      }
    }

    if (apellidosLimpios) {
      if (
        apellidosLimpios.length < APELLIDOS_MIN ||
        apellidosLimpios.length > APELLIDOS_MAX
      ) {
        setErrorDatos(
          `Los apellidos deben tener entre ${APELLIDOS_MIN} y ${APELLIDOS_MAX} caracteres.`
        );
        return;
      }
      if (!REGEX_SOLO_LETRAS.test(apellidosLimpios)) {
        setErrorDatos(
          'Los apellidos solo pueden contener letras y espacios (sin números ni símbolos).'
        );
        return;
      }
    }

    if (!validarTelefono(telefono)) {
      setErrorDatos(MENSAJE_TELEFONO);
      return;
    }

    const esUsuario = sesion?.tipo === 'usuario';
    try {
      if (esUsuario) {
        await actualizarPerfilUsuario({
          nombre: nombreLimpio,
          apellidos: apellidosLimpios,
          telefono: telefonoLimpio,
        });
      }
      guardarPerfilLocal(idCuenta, {
        nombre: nombreLimpio,
        apellidos: apellidosLimpios,
        telefono: telefonoLimpio,
      });
      setMensajeDatos(
        esUsuario
          ? 'Tus datos de contacto se guardaron en tu cuenta y se autocompletarán al agendar una cita.'
          : 'Tus datos de contacto se guardaron en este navegador y se autocompletarán al agendar una cita.'
      );
    } catch (error) {
      setErrorDatos(error?.message || 'No se pudieron guardar los datos de contacto.');
    }
  }

  async function manejarCambioPassword(e) {
    e.preventDefault();
    setMensajePassword('');
    setErrorPassword('');

    if (!esGoogleSinPassword && !passwordActual) {
      setErrorPassword('Ingresa tu contraseña actual para continuar.');
      return;
    }

    if (!validarPassword(passwordNueva)) {
      setErrorPassword(PASSWORD_REQUISITOS);
      return;
    }

    if (!esGoogleSinPassword && passwordNueva === passwordActual) {
      setErrorPassword(
        'La nueva contraseña debe ser diferente a tu contraseña actual.'
      );
      return;
    }

    if (passwordNueva !== passwordConfirmacion) {
      setErrorPassword('La confirmación de la nueva contraseña no coincide.');
      return;
    }

    if (esGoogleSinPassword && !reauthGoogle?.credential) {
      setErrorPassword('Verifica tu identidad con Google antes de establecer tu contraseña.');
      return;
    }

    setGuardandoPassword(true);
    try {
      if (esGoogleSinPassword) {
        const datos = await establecerPasswordGoogle({
          ...reauthGoogle,
          passwordNueva,
          passwordConfirmacion,
        });
        marcarPasswordEstablecidaLocal();
        setPasswordEstablecida(true);
        setCredencialesRemotas((prev) => ({ ...(prev || {}), tiene_password: true, tiene_google: true }));
        setReauthGoogle(null);
        setMostrarWidgetGoogle(false);
        setPasswordActual('');
        setPasswordNueva('');
        setPasswordConfirmacion('');
        setMensajePassword(
          datos?.mensaje ||
            'Contraseña establecida correctamente. Ya puedes iniciar sesión con tu correo y contraseña o con Google.'
        );
        return;
      }

      const token = sesion?.token;
      const respuesta = await fetch('/api/auth/cambiar-password', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          passwordActual,
          passwordNueva,
        }),
      });

      if (respuesta.ok) {
        const datos = await respuesta.json().catch(() => null);
        setMensajePassword(datos?.mensaje || 'Tu contraseña se actualizó correctamente.');
        setPasswordActual('');
        setPasswordNueva('');
        setPasswordConfirmacion('');
      } else {
        const datosError = await respuesta.json().catch(() => null);
        setErrorPassword(
          datosError?.error ||
            'No se pudo actualizar la contraseña. Verifica tu contraseña actual.'
        );
      }
    } catch (err) {
      if (esGoogleSinPassword) {
        if (!['PASSWORD_REQUERIDO', 'PASSWORD_INVALIDO', 'PASSWORD_NO_COINCIDE'].includes(err?.codigo)) {
          setReauthGoogle(null);
          setMostrarWidgetGoogle(false);
        }
        setErrorPassword(err?.message || 'No se pudo establecer la contraseña.');
      } else {
        setErrorPassword('No se pudo conectar con el servidor. Inténtalo de nuevo.');
      }
    } finally {
      setGuardandoPassword(false);
    }
  }

  if (esClinica && (restringidoPostulacion || (perfil?.estado_publicacion && perfil.estado_publicacion !== 'aprobada'))) {
    return <Navigate to="/mi-clinica" replace />;
  }

  if (esClinica && cargandoClinica) {
    return (
      <div className="ficha-page">
        <main className="ficha-loading" role="status">
          <span className="ficha-spinner" aria-hidden="true" />
          <p>Verificando el perfil de tu clínica…</p>
        </main>
      </div>
    );
  }

  return (
    <div className="perfil-page">
      {/* Header (80px) */}
      {!sinEncabezado && (
        esClinica ? (
          <EncabezadoClinica
            sesion={sesion}
            onSalir={onSalir}
            modoPostulacion={!enModoPanelAprobado}
          />
        ) : (
          <EncabezadoUsuario
            sesion={sesion}
            onSalir={onSalir}
            seccionActiva="perfil"
            citasPreCargadas={citas}
          />
        )
      )}

      {/* Main Content */}
      <main className="perfil-main">
        <div className="perfil-container">
          <div className="detalle-back-margin">
            <div className="detalle-back-wrap">
              <Link
                to={esClinica ? (enModoPanelAprobado ? '/panel-clinica' : '/mi-clinica') : '/inicio'}
                className="detalle-back-link"
                style={{ textDecoration: 'none' }}
              >
                <span className="detalle-back-icon" aria-hidden="true">
                  <ArrowLeft size={14} color="#001D14" />
                </span>
                <span className="detalle-back-text">
                  {esClinica
                    ? enModoPanelAprobado
                      ? 'Volver al panel'
                      : 'Volver al formulario'
                    : 'Volver al inicio'}
                </span>
              </Link>
            </div>
          </div>

          <section className="perfil-header-block" aria-labelledby="perfil-main-title">
            <span className="agendar-eyebrow-text">CONFIGURACIÓN DE CUENTA</span>
            <h1 id="perfil-main-title" className="perfil-heading-title">
              Mi perfil
            </h1>
            <p className="perfil-subtitle-text">
              {esClinica
                ? 'Consulta los detalles de tu cuenta de clínica, administra tus datos de contacto y actualiza tu contraseña de acceso.'
                : 'Consulta los detalles de tu cuenta, administra tus datos de contacto para agendar citas más rápido y actualiza tu contraseña de acceso.'}
            </p>
          </section>

          <div className="perfil-layout-grid">
            {/* Columna izquierda: Resumen de la cuenta */}
            <aside className="perfil-sidebar-card" aria-label="Resumen de tu cuenta">
              <div className="perfil-avatar-hero">
                <div className="perfil-avatar-large" aria-hidden="true">
                  <User size={30} color="#FFFFFF" />
                </div>
                <div className="perfil-avatar-texts">
                  <span className="perfil-role-badge">{rolCuenta}</span>
                  <h2 className="perfil-user-name">{nombreCompletoVista}</h2>
                  <p className="perfil-user-email">{correoCuenta || 'Correo verificado'}</p>
                </div>
              </div>

              <div className="perfil-meta-list">
                <div className="perfil-meta-item">
                  <span className="perfil-meta-label">Estado de la cuenta</span>
                  <span className="perfil-meta-value is-status">
                    <ShieldCheck size={15} color="#103328" aria-hidden="true" />
                    Sesión activa y verificada
                  </span>
                </div>

                {esClinica && (
                  <>
                    <div className="perfil-meta-item">
                      <span className="perfil-meta-label">Estado de registro</span>
                      <span className="perfil-meta-value">{estadoSolicitudClinica}</span>
                    </div>

                    <div className="perfil-meta-item">
                      <span className="perfil-meta-label">Nombre</span>
                      <span className="perfil-meta-value">{nombreCompletoVista}</span>
                    </div>
                  </>
                )}

                <div className="perfil-meta-item">
                  <span className="perfil-meta-label">Correo de acceso</span>
                  <span className="perfil-meta-value">{correoCuenta || 'No disponible'}</span>
                </div>

                {!esClinica && (
                  <div className="perfil-meta-item">
                    <span className="perfil-meta-label">Identificador de usuario</span>
                    <span className="perfil-meta-value is-mono">{String(idCuenta)}</span>
                  </div>
                )}
              </div>

              <div className="perfil-privacy-box">
                <Lock size={15} color="#103328" aria-hidden="true" />
                <p>
                  {esClinica
                    ? 'Tu información de acceso es confidencial y se emplea únicamente para administrar tu centro en PuntOax.'
                    : 'Tu información personal es confidencial y se emplea únicamente para gestionar tus solicitudes de atención médica.'}
                </p>
              </div>
            </aside>

            {/* Columna derecha: Formularios de Detalles y Contraseña */}
            <div className="perfil-content-stack">
              {/* Tarjeta 1: Detalles de la cuenta */}
              <section className="perfil-card" aria-labelledby="perfil-datos-heading">
                <div className="perfil-card-header">
                  <div className="perfil-card-icon" aria-hidden="true">
                    <User size={18} color="#001D14" />
                  </div>
                  <div>
                    <h2 id="perfil-datos-heading" className="perfil-card-title">
                      {esClinica ? 'Datos de la cuenta' : 'Detalles personales y de contacto'}
                    </h2>
                    <p className="perfil-card-desc">
                      {esClinica
                        ? 'El nombre de la clínica y los datos institucionales sujetos a validación del administrador se muestran estrictamente en modo solo lectura.'
                        : 'Estos datos se rellenarán automáticamente en el Paso 1 cuando agendes una cita.'}
                    </p>
                  </div>
                </div>

                {mensajeDatos && (
                  <div className="agendar-Step-success-banner" role="status">
                    <CheckCircle2 size={18} color="#001D14" aria-hidden="true" />
                    <div className="agendar-step-success-texts">
                      <span className="agendar-step-success-meta">{mensajeDatos}</span>
                    </div>
                  </div>
                )}

                {errorDatos && (
                  <div className="agendar-error-banner" role="alert">
                    <AlertCircle size={16} color="#991B1B" aria-hidden="true" />
                    <span>{errorDatos}</span>
                  </div>
                )}

                <form className="perfil-form" onSubmit={manejarGuardarDatos} noValidate>
                  <div className="agendar-field-group">
                    <label htmlFor="perfil-correo" className="agendar-label">
                      Correo electrónico de la cuenta (vinculado a tu sesión)
                    </label>
                    <div className="perfil-input-icon-wrap">
                      <span className="perfil-input-icon" aria-hidden="true">
                        <Mail size={15} color="#596763" />
                      </span>
                      <input
                        id="perfil-correo"
                        type="email"
                        className="agendar-input perfil-input-with-icon agendar-input-readonly"
                        value={correoCuenta}
                        readOnly
                        disabled={esClinica}
                        title="El correo electrónico corresponde a tu cuenta de acceso"
                      />
                    </div>
                    <span className="agendar-field-hint">
                      {esClinica
                        ? 'Este correo corresponde a tu cuenta de acceso como clínica (solo lectura).'
                        : 'Se asigna automáticamente desde tu cuenta y no requiere volver a capturarse al agendar.'}
                    </span>
                  </div>

                  {esClinica ? (
                    <>
                      <div className="agendar-form-row">
                        <div className="agendar-field-group">
                          <label htmlFor="perfil-nombre" className="agendar-label">
                            Nombre de la clínica (solo lectura)
                          </label>
                          <input
                            id="perfil-nombre"
                            type="text"
                            className="agendar-input agendar-input-readonly"
                            value={nombreClinicaOficial}
                            readOnly
                            disabled
                            title="El nombre de la clínica requiere autorización administrativa para modificarse"
                          />
                        </div>

                        <div className="agendar-field-group">
                          <label htmlFor="perfil-tipo-institucion" className="agendar-label">
                            Tipo de institución (solo lectura)
                          </label>
                          <input
                            id="perfil-tipo-institucion"
                            type="text"
                            className="agendar-input agendar-input-readonly"
                            value={
                              ETIQUETAS_TIPO_CLINICA[datosClinicaAprobados?.tipo_institucion] ||
                              datosClinicaAprobados?.tipo_institucion ||
                              'No especificado'
                            }
                            readOnly
                            disabled
                          />
                        </div>
                      </div>

                      <div className="agendar-form-row">
                        <div className="agendar-field-group">
                          <label htmlFor="perfil-telefono-clinica" className="agendar-label">
                            Teléfono público (solo lectura)
                          </label>
                          <input
                            id="perfil-telefono-clinica"
                            type="text"
                            className="agendar-input agendar-input-readonly"
                            value={datosClinicaAprobados?.telefono || 'No registrado'}
                            readOnly
                            disabled
                          />
                        </div>

                        <div className="agendar-field-group">
                          <label htmlFor="perfil-correo-contacto" className="agendar-label">
                            Correo público de contacto (solo lectura)
                          </label>
                          <input
                            id="perfil-correo-contacto"
                            type="text"
                            className="agendar-input agendar-input-readonly"
                            value={datosClinicaAprobados?.correo_contacto || 'No registrado'}
                            readOnly
                            disabled
                          />
                        </div>
                      </div>

                      <div className="agendar-form-row">
                        <div className="agendar-field-group">
                          <label htmlFor="perfil-municipio-clinica" className="agendar-label">
                            Municipio (solo lectura)
                          </label>
                          <input
                            id="perfil-municipio-clinica"
                            type="text"
                            className="agendar-input agendar-input-readonly"
                            value={datosClinicaAprobados?.municipio || 'No registrado'}
                            readOnly
                            disabled
                          />
                        </div>

                        <div className="agendar-field-group">
                          <label htmlFor="perfil-direccion-clinica" className="agendar-label">
                            Dirección (solo lectura)
                          </label>
                          <input
                            id="perfil-direccion-clinica"
                            type="text"
                            className="agendar-input agendar-input-readonly"
                            value={datosClinicaAprobados?.direccion || 'No registrada'}
                            readOnly
                            disabled
                          />
                        </div>
                      </div>

                      <div className="perfil-privacy-box" style={{ marginTop: '4px' }}>
                        <Lock size={15} color="#103328" aria-hidden="true" />
                        <p>
                          El nombre de la clínica, tipo de institución, contacto, domicilio, ubicación, servicios, documentos y fuentes están protegidos y cualquier modificación debe enviarse mediante solicitud de actualización para autorización del administrador. Los horarios de atención y tu contraseña de acceso pueden actualizarse directamente sin revisión.
                        </p>
                      </div>

                      <div className="perfil-form-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                        <Link
                          to="/panel-clinica?vista=editar"
                          className="agendar-submit-btn"
                          style={{ textDecoration: 'none' }}
                        >
                          <span className="agendar-submit-text">Solicitar actualización de datos</span>
                          <ArrowRight size={15} color="#FFFFFF" aria-hidden="true" />
                        </Link>
                        <Link
                          to="/mi-clinica/agenda"
                          className="panel-clinica-back-shortcut"
                          style={{ textDecoration: 'none', padding: '12px 18px', borderRadius: '10px' }}
                        >
                          <span>Gestionar horarios</span>
                        </Link>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="agendar-form-row">
                        <div className="agendar-field-group">
                          <label htmlFor="perfil-nombre" className="agendar-label">
                            Nombre(s)
                          </label>
                          <input
                            id="perfil-nombre"
                            type="text"
                            className="agendar-input"
                            placeholder="Ej. Mariana"
                            maxLength={NOMBRE_MAX}
                            value={nombre}
                            onChange={(e) => {
                              setNombre(limpiarTextoNombre(e.target.value, NOMBRE_MAX));
                              if (errorDatos) setErrorDatos('');
                              if (mensajeDatos) setMensajeDatos('');
                            }}
                          />
                          <span className="agendar-field-hint">
                            Solo letras ({NOMBRE_MIN} a {NOMBRE_MAX} caracteres).
                          </span>
                        </div>

                        <div className="agendar-field-group">
                          <label htmlFor="perfil-apellidos" className="agendar-label">
                            Apellidos
                          </label>
                          <input
                            id="perfil-apellidos"
                            type="text"
                            className="agendar-input"
                            placeholder="Ej. López Ruiz"
                            maxLength={APELLIDOS_MAX}
                            value={apellidos}
                            onChange={(e) => {
                              setApellidos(limpiarTextoNombre(e.target.value, APELLIDOS_MAX));
                              if (errorDatos) setErrorDatos('');
                              if (mensajeDatos) setMensajeDatos('');
                            }}
                          />
                          <span className="agendar-field-hint">
                            Solo letras ({APELLIDOS_MIN} a {APELLIDOS_MAX} caracteres).
                          </span>
                        </div>
                      </div>

                      <div className="agendar-field-group">
                        <label htmlFor="perfil-telefono" className="agendar-label">
                          Teléfono de contacto de México (+52)
                        </label>
                        <div className="perfil-input-icon-wrap">
                          <span className="perfil-input-icon" aria-hidden="true">
                            <Phone size={15} color="#596763" />
                          </span>
                          <CampoTelefono
                            id="perfil-telefono"
                            className="agendar-input perfil-input-with-icon"
                            placeholder="9510000000"
                            value={telefono}
                            onChange={(e) => {
                              setTelefono(e.target.value);
                              if (errorDatos) setErrorDatos('');
                              if (mensajeDatos) setMensajeDatos('');
                            }}
                          />
                        </div>
                        <span className="agendar-field-hint">
                          10 dígitos nacionales; puedes incluir +52 y separadores.
                        </span>
                      </div>

                      <div className="perfil-form-actions">
                        <button type="submit" className="agendar-submit-btn">
                          <span className="agendar-submit-text">Guardar datos de perfil</span>
                        </button>
                      </div>
                    </>
                  )}
                </form>
              </section>

              {esClinica && (
                <section className="perfil-card" aria-labelledby="perfil-clinica-info-heading">
                  <div className="perfil-card-header">
                    <div className="perfil-card-icon" aria-hidden="true">
                      <Building2 size={18} color="#001D14" />
                    </div>
                    <div>
                      <h2 id="perfil-clinica-info-heading" className="perfil-card-title">
                        Información de mi clínica
                      </h2>
                      <p className="perfil-card-desc">
                        Administra los datos institucionales del establecimiento (información general, servicios, horarios y ubicación en el mapa), independientes de tu cuenta personal.
                      </p>
                    </div>
                  </div>

                  <div className="perfil-meta-list" style={{ marginBottom: '16px' }}>
                    <div className="perfil-meta-item">
                      <span className="perfil-meta-label">Establecimiento</span>
                      <span className="perfil-meta-value">
                        {fichaClinica?.clinica?.nombre || 'Por registrar'}
                      </span>
                    </div>
                    <div className="perfil-meta-item">
                      <span className="perfil-meta-label">Estado institucional</span>
                      <span className="perfil-meta-value">{estadoSolicitudClinica}</span>
                    </div>
                    {fichaClinica?.clinica?.municipio && (
                      <div className="perfil-meta-item">
                        <span className="perfil-meta-label">Municipio</span>
                        <span className="perfil-meta-value">{fichaClinica.clinica.municipio}</span>
                      </div>
                    )}
                  </div>

                  <div className="perfil-form-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                    <Link
                      to={enModoPanelAprobado ? '/panel-clinica?vista=editar' : '/mi-clinica'}
                      className="agendar-submit-btn"
                      style={{ textDecoration: 'none' }}
                    >
                      <span className="agendar-submit-text">
                        {enModoPanelAprobado
                          ? 'Información de mi clínica'
                          : 'Ir a la ficha de mi clínica'}
                      </span>
                      <ArrowRight size={15} color="#FFFFFF" aria-hidden="true" />
                    </Link>

                    {enModoPanelAprobado && (
                      <Link
                        to="/panel-clinica?vista=solicitudes"
                        className="panel-clinica-back-shortcut"
                        style={{ textDecoration: 'none', padding: '12px 18px', borderRadius: '10px' }}
                      >
                        <span>Mis solicitudes</span>
                      </Link>
                    )}
                  </div>
                </section>
              )}

              {/* Tarjeta 2: Seguridad y cambio de contraseña */}
              <section className="perfil-card" aria-labelledby="perfil-password-heading">
                <div className="perfil-card-header">
                  <div className="perfil-card-icon" aria-hidden="true">
                    <KeyRound size={18} color="#001D14" />
                  </div>
                  <div>
                    <h2 id="perfil-password-heading" className="perfil-card-title">
                      {esGoogleSinPassword ? 'Establecer contraseña' : 'Cambiar contraseña'}
                    </h2>
                    <p className="perfil-card-desc">
                      {esGoogleSinPassword
                        ? 'Tu cuenta se creó con Google. Establece una contraseña para iniciar sesión también con tu correo, conservando tus citas y datos.'
                        : 'Actualiza tu contraseña periódicamente para mantener segura tu cuenta.'}
                    </p>
                  </div>
                </div>

                {mensajePassword && (
                  <div className="agendar-Step-success-banner" role="status">
                    <CheckCircle2 size={18} color="#001D14" aria-hidden="true" />
                    <div className="agendar-step-success-texts">
                      <span className="agendar-step-success-meta">{mensajePassword}</span>
                    </div>
                  </div>
                )}

                {errorPassword && (
                  <div className="agendar-error-banner" role="alert">
                    <AlertCircle size={16} color="#991B1B" aria-hidden="true" />
                    <span>{errorPassword}</span>
                  </div>
                )}

                <form className="perfil-form" onSubmit={manejarCambioPassword} noValidate>
                  {esGoogleSinPassword ? (
                    <div className="agendar-field-group">
                      <span className="agendar-label">
                        Verificación reciente con Google <span className="agendar-required">*</span>
                      </span>
                      {reauthGoogle?.credential ? (
                        <div className="agendar-Step-success-banner" role="status">
                          <CheckCircle2 size={18} color="#001D14" aria-hidden="true" />
                          <div className="agendar-step-success-texts">
                            <span className="agendar-step-success-meta">
                              Identidad con Google verificada. Ya puedes guardar tu contraseña.
                            </span>
                          </div>
                        </div>
                      ) : mostrarWidgetGoogle ? (
                        <ReautenticarGoogle
                          correo={correoCuenta}
                          disabled={guardandoPassword}
                          onVerificado={(datosReauth) => {
                            setReauthGoogle(datosReauth);
                            setErrorPassword('');
                          }}
                          onError={(msg) => setErrorPassword(msg)}
                        />
                      ) : (
                        <div>
                          <button
                            type="button"
                            className="panel-clinica-back-shortcut"
                            disabled={guardandoPassword}
                            onClick={() => {
                              setErrorPassword('');
                              setMostrarWidgetGoogle(true);
                            }}
                          >
                            <span>Verificar identidad con Google</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="agendar-field-group">
                      <label htmlFor="perfil-pass-actual" className="agendar-label">
                        Contraseña actual <span className="agendar-required">*</span>
                      </label>
                      <div className="perfil-password-wrap">
                        <input
                          id="perfil-pass-actual"
                          type={mostrarActual ? 'text' : 'password'}
                          className="agendar-input perfil-password-input"
                          placeholder="Ingresa tu contraseña actual"
                          autoComplete="current-password"
                          value={passwordActual}
                          onChange={(e) => {
                            setPasswordActual(e.target.value);
                            if (errorPassword) setErrorPassword('');
                            if (mensajePassword) setMensajePassword('');
                          }}
                          required
                        />
                        <button
                          type="button"
                          className="perfil-password-toggle"
                          onClick={() => setMostrarActual((v) => !v)}
                          aria-label={
                            mostrarActual
                              ? 'Ocultar contraseña actual'
                              : 'Mostrar contraseña actual'
                          }
                        >
                          {mostrarActual ? (
                            <EyeOff size={16} color="#414845" />
                          ) : (
                            <Eye size={16} color="#414845" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="agendar-form-row">
                    <div className="agendar-field-group">
                      <label htmlFor="perfil-pass-nueva" className="agendar-label">
                        Nueva contraseña <span className="agendar-required">*</span>
                      </label>
                      <div className="perfil-password-wrap">
                        <input
                          id="perfil-pass-nueva"
                          type={mostrarNueva ? 'text' : 'password'}
                          className="agendar-input perfil-password-input"
                          placeholder="Mínimo 8 caracteres"
                          autoComplete="new-password"
                          value={passwordNueva}
                          onChange={(e) => {
                            setPasswordNueva(e.target.value);
                            if (errorPassword) setErrorPassword('');
                            if (mensajePassword) setMensajePassword('');
                          }}
                          required
                        />
                        <button
                          type="button"
                          className="perfil-password-toggle"
                          onClick={() => setMostrarNueva((v) => !v)}
                          aria-label={
                            mostrarNueva
                              ? 'Ocultar nueva contraseña'
                              : 'Mostrar nueva contraseña'
                          }
                        >
                          {mostrarNueva ? (
                            <EyeOff size={16} color="#414845" />
                          ) : (
                            <Eye size={16} color="#414845" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="agendar-field-group">
                      <label htmlFor="perfil-pass-confirmar" className="agendar-label">
                        Confirmar nueva contraseña <span className="agendar-required">*</span>
                      </label>
                      <div className="perfil-password-wrap">
                        <input
                          id="perfil-pass-confirmar"
                          type={mostrarConfirmacion ? 'text' : 'password'}
                          className="agendar-input perfil-password-input"
                          placeholder="Repite la nueva contraseña"
                          autoComplete="new-password"
                          value={passwordConfirmacion}
                          onChange={(e) => {
                            setPasswordConfirmacion(e.target.value);
                            if (errorPassword) setErrorPassword('');
                            if (mensajePassword) setMensajePassword('');
                          }}
                          required
                        />
                        <button
                          type="button"
                          className="perfil-password-toggle"
                          onClick={() => setMostrarConfirmacion((v) => !v)}
                          aria-label={
                            mostrarConfirmacion
                              ? 'Ocultar confirmación de contraseña'
                              : 'Mostrar confirmación de contraseña'
                          }
                        >
                          {mostrarConfirmacion ? (
                            <EyeOff size={16} color="#414845" />
                          ) : (
                            <Eye size={16} color="#414845" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  <ul className="perfil-password-rules" aria-label="Requisitos de la contraseña">
                    <li className={cumplePoliticaNueva ? 'is-valid' : ''}>
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>{PASSWORD_REQUISITOS}</span>
                    </li>
                    {!esGoogleSinPassword && (
                      <li className={esDiferenteActual ? 'is-valid' : ''}>
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>Debe ser distinta a tu contraseña actual.</span>
                      </li>
                    )}
                    <li className={coincideConfirmacion ? 'is-valid' : ''}>
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>La confirmación coincide con la nueva contraseña.</span>
                    </li>
                  </ul>

                  <div className="perfil-form-actions">
                    <button
                      type="submit"
                      className="agendar-submit-btn"
                      disabled={guardandoPassword || (esGoogleSinPassword && !reauthGoogle?.credential)}
                    >
                      <span className="agendar-submit-text">
                        {guardandoPassword
                          ? 'Guardando…'
                          : esGoogleSinPassword
                            ? 'Establecer contraseña'
                            : 'Actualizar contraseña'}
                      </span>
                    </button>
                  </div>
                </form>
              </section>
              {enModoPanelAprobado && onEliminarCuenta && (
                <EliminarClinica
                  variante="perfil"
                  nombre={datosClinicaAprobados.nombre}
                  onEliminada={onEliminarCuenta}
                />
              )}
            </div>
          </div>
        </div>
      </main>

      <PiePagina />
    </div>
  );
}
