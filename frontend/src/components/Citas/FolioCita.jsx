import { folioCita } from '../../utils/citasClinica.js'

// El folio abreviado es solo una referencia visual, nunca sustituye al UUID.
export default function FolioCita({ cita }) {
  return (
    <div className="agendar-folio">
      <p>Folio abreviado: <strong>{folioCita(cita)}</strong></p>
      {cita?.id_cita && (
        <details className="agendar-folio-completo">
          <summary>Ver identificador completo</summary>
          <code>{cita.id_cita}</code>
        </details>
      )}
    </div>
  )
}
