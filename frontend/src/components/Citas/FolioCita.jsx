import ReferenciaCorta from '../ReferenciaCorta.jsx'

export default function FolioCita({ cita }) {
  const codigo = cita?.codigo_referencia || ''
  const uuid = cita?.id_cita || ''

  return (
    <div className="agendar-folio">
      <p>
        Referencia de la cita:{' '}
        <strong className="agendar-referencia">{codigo || uuid || 'Referencia no disponible'}</strong>
      </p>
      {(codigo || uuid) && (
        <div style={{ marginTop: '6px' }}>
          <ReferenciaCorta codigo={codigo || uuid} uuid={uuid} mostrarUuid={Boolean(codigo && uuid)} compacto />
        </div>
      )}
    </div>
  )
}
