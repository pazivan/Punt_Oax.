import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import './ReferenciaCorta.css'

export default function ReferenciaCorta({
  codigo,
  uuid = '',
  mostrarUuid = false,
  compacto = false,
  etiqueta = 'Copiar',
}) {
  const [copiado, setCopiado] = useState('')
  const temporizadorRef = useRef(null)

  useEffect(() => () => clearTimeout(temporizadorRef.current), [])

  const valorPrincipal = codigo || uuid
  if (!valorPrincipal) return <span>Sin referencia</span>

  async function copiarTexto(texto, tipo) {
    if (!texto) return
    try {
      await navigator.clipboard?.writeText(texto)
      setCopiado(tipo)
      clearTimeout(temporizadorRef.current)
      temporizadorRef.current = setTimeout(() => setCopiado(''), 1800)
    } catch {
      // Sin acceso al portapapeles en contextos restringidos.
    }
  }

  return (
    <span className={`ref-corta ${compacto ? 'ref-corta--compacta' : ''}`}>
      <span className="ref-corta-fila">
        <code className="ref-corta-codigo">{valorPrincipal}</code>
        <button
          type="button"
          className="ref-corta-btn"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            copiarTexto(valorPrincipal, 'codigo')
          }}
          aria-label={`Copiar referencia ${valorPrincipal}`}
          title={`Copiar ${valorPrincipal}`}
        >
          {copiado === 'codigo' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copiado === 'codigo' ? 'Copiada' : etiqueta}</span>
        </button>
      </span>
      {mostrarUuid && uuid && uuid !== valorPrincipal && (
        <span className="ref-corta-uuid-fila">
          <span className="ref-corta-uuid" title={uuid}>UUID: {uuid}</span>
          <button
            type="button"
            className="ref-corta-btn ref-corta-btn--sutil"
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              copiarTexto(uuid, 'uuid')
            }}
            aria-label={`Copiar UUID ${uuid}`}
            title="Copiar UUID completo"
          >
            {copiado === 'uuid' ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            <span>{copiado === 'uuid' ? 'Copiado' : 'UUID'}</span>
          </button>
        </span>
      )}
    </span>
  )
}
