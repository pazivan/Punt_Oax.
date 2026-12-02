import { ClipboardList, Coins, Stethoscope } from 'lucide-react'

export default function ServicioCentro({ servicio }) {
  const costoTexto = typeof servicio.costo_texto === 'string' ? servicio.costo_texto.trim() : ''
  const costo = servicio.costo
  const tieneCosto = costo != null && String(costo).trim() !== '' && Number.isFinite(Number(costo))
  const etiquetaCosto = costoTexto || (tieneCosto
    ? Number(costo) === 0 ? 'Gratuito' : `${Number(costo).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })} MXN`
    : 'No registrado; confirma con el centro.')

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
          <dt><Coins size={16} aria-hidden="true" />Costo</dt>
          <dd>{etiquetaCosto}</dd>
        </div>
      </dl>
    </article>
  )
}
