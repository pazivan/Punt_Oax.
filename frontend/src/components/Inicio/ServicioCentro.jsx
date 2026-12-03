import { ClipboardList, ShieldCheck, Stethoscope } from 'lucide-react'
import { etiquetaModalidadAtencion } from '../../utils/servicios.mjs'

export default function ServicioCentro({ servicio }) {
  const etiquetaModalidad = etiquetaModalidadAtencion(
    servicio.modalidad_atencion,
    'No registrada; confirma con el centro.'
  )

  return (
    <article className="detalle-servicio-card">
      <header className="detalle-servicio-header">
        <span className="detalle-servicio-icono"><Stethoscope size={20} aria-hidden="true" /></span>
        <h3>{servicio.nombre}</h3>
      </header>
      <p className="detalle-servicio-descripcion">
        {servicio.detalle_servicio?.trim() || 'Descripción específica no registrada.'}
      </p>
      <dl className="detalle-servicio-datos">
        <div>
          <dt><ClipboardList size={16} aria-hidden="true" />Requisitos</dt>
          <dd style={{ whiteSpace: 'pre-line' }}>{servicio.requisitos?.trim() || 'No registrados; confirma con el centro.'}</dd>
        </div>
        <div>
          <dt><ShieldCheck size={16} aria-hidden="true" />Modalidad de atención</dt>
          <dd>{etiquetaModalidad}</dd>
        </div>
      </dl>
    </article>
  )
}
