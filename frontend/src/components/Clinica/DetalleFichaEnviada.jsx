import { Building2, FileText, LockKeyhole, MapPin } from 'lucide-react'
import { ETIQUETAS_TIPO_INSTITUCION, etiquetaModalidadAtencion } from '../../utils/servicios.mjs'

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const texto = valor => valor || 'No registrado'

export default function DetalleFichaEnviada({ ficha }) {
  if (!ficha?.clinica) return <p className="ficha-enviada-nota">Esta solicitud antigua no incluye una copia de la ficha enviada.</p>
  const { clinica, servicios = [], horarios = [], documentos = [] } = ficha
  return <section className="ficha-enviada" aria-label="Ficha enviada de solo lectura">
    <div className="ficha-enviada-aviso"><LockKeyhole size={17} aria-hidden="true" /><p>Copia de la información enviada. Las correcciones posteriores no modifican esta solicitud.</p></div>
    <div className="ficha-enviada-bloque">
      <h3><Building2 size={18} aria-hidden="true" />Información de la clínica</h3>
      <dl className="ficha-enviada-datos">
        <div><dt>Nombre</dt><dd>{texto(clinica.nombre)}</dd></div>
        <div><dt>Tipo de institución</dt><dd>{ETIQUETAS_TIPO_INSTITUCION[clinica.tipo_institucion] || texto(clinica.tipo_institucion)}</dd></div>
        <div><dt>Teléfono</dt><dd>{texto(clinica.telefono)}</dd></div>
        <div><dt>Correo de contacto</dt><dd>{texto(clinica.correo_contacto)}</dd></div>
        <div><dt>Sitio web</dt><dd>{texto(clinica.sitio_web)}</dd></div>
        <div className="ficha-enviada-ancho"><dt>Descripción</dt><dd>{texto(clinica.descripcion)}</dd></div>
      </dl>
    </div>
    <div className="ficha-enviada-bloque">
      <h3><MapPin size={18} aria-hidden="true" />Ubicación</h3>
      <dl className="ficha-enviada-datos">
        <div><dt>Municipio</dt><dd>{texto(clinica.municipio)}</dd></div>
        <div><dt>Código postal</dt><dd>{texto(clinica.codigo_postal)}</dd></div>
        <div className="ficha-enviada-ancho"><dt>Dirección</dt><dd>{texto(clinica.direccion)}</dd></div>
        <div><dt>Latitud</dt><dd>{clinica.latitud ?? 'No registrada'}</dd></div>
        <div><dt>Longitud</dt><dd>{clinica.longitud ?? 'No registrada'}</dd></div>
      </dl>
    </div>
    <div className="ficha-enviada-bloque"><h3>Servicios y horarios</h3>
      {servicios.map((servicio, i) => <div key={servicio.id_clinica_servicio || i} className="ficha-enviada-servicio"><strong>{servicio.nombre || (servicio.categoria?.toLowerCase() === 'its' ? 'Detección de ITS' : 'Interrupción Legal del Embarazo (ILE)')}</strong><p>{texto(servicio.detalle_servicio || servicio.detalle)}</p><p>{etiquetaModalidadAtencion(servicio.modalidad_atencion)} · {servicio.requiere_cita === false ? 'Sin cita previa' : 'Con cita previa'}</p>{servicio.requisitos && <p>Requisitos: {servicio.requisitos}</p>}</div>)}
      <ul>{horarios.map((horario, i) => <li key={i}>{DIAS[horario.dia_semana] || 'Día'}: {horario.es_24_horas ? '24 horas' : `${horario.apertura} a ${horario.cierre}${horario.cruza_medianoche ? ' (día siguiente)' : ''}`}</li>)}</ul>
    </div>
    <div className="ficha-enviada-bloque"><h3><FileText size={18} aria-hidden="true" />Documentos adjuntos</h3><ul>{documentos.map((documento, i) => <li key={documento.id_documento || i}>{documento.nombre_original}</li>)}</ul><p className="ficha-enviada-nota">Los documentos son privados. Esta lista muestra los archivos adjuntados al enviar la solicitud.</p></div>
  </section>
}
