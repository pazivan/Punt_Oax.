export default function RequisitosServicio({ id, categoria, valor = '', onChange, error, disabled = false, pendienteAprobacion = false }) {
  const ayudaId = `${id}-ayuda`
  const errorId = `${id}-error`
  return (
    <div className={`ficha-field ficha-requisitos ${error ? 'has-error' : ''}`}>
      <label htmlFor={id}>Requisitos para acudir · {categoria.toUpperCase()} (opcional)</label>
      <textarea
        id={id}
        className={`ficha-input ficha-textarea ${error ? 'is-invalid' : ''}`}
        rows={4}
        maxLength={2000}
        value={valor}
        disabled={disabled || pendienteAprobacion}
        aria-invalid={Boolean(error)}
        aria-describedby={`${ayudaId}${error ? ` ${errorId}` : ''}`}
        onChange={evento => onChange(evento.target.value)}
      />
      <small id={ayudaId}>
        {pendienteAprobacion
          ? 'Primero solicita la aprobación de esta área de atención. Después podrás capturar sus requisitos.'
          : 'Indica únicamente los documentos, preparación previa o condiciones de atención confirmados por tu clínica para este servicio. Si aún no los has confirmado, deja el campo vacío; se mostrará como “No registrados”. Máximo 2000 caracteres.'}
      </small>
      {error && <p className="ficha-field-error" id={errorId} role="alert">{error}</p>}
    </div>
  )
}
