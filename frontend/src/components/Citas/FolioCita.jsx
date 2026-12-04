// Mientras no exista el contrato de #166, la referencia persistente es el UUID.
export default function FolioCita({ cita }) {
  return (
    <div className="agendar-folio">
      <p>Referencia de la cita: <strong className="agendar-referencia">{cita?.id_cita || 'Referencia no disponible'}</strong></p>
    </div>
  )
}
