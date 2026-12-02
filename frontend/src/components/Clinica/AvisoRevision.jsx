import { Clock3, ShieldCheck } from 'lucide-react'
import './RevisionClinica.css'

export default function AvisoRevision({ id, children, directo = false }) {
  const Icono = directo ? ShieldCheck : Clock3
  return (
    <aside
      className={`revision-aviso ${directo ? 'revision-aviso--directo' : 'revision-aviso--pendiente'}`}
      role="note"
      aria-labelledby={`${id}-titulo`}
    >
      <Icono size={20} aria-hidden="true" />
      <div>
        <strong id={`${id}-titulo`} className="revision-aviso-etiqueta">
          {directo ? 'Guardado directo · Sin revisión' : 'Requiere revisión'}
        </strong>
        <p id={id}>{children}</p>
      </div>
    </aside>
  )
}
