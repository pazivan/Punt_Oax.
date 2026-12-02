import { useRef, useState } from 'react'
import { consultarMiFicha, eliminarDocumentoClinica, subirDocumentosClinica } from '../../api/auth.js'
import AvisoRevision from './AvisoRevision.jsx'

export default function DocumentosRevision({ ficha, seleccionados, onSeleccionar, onActualizar, disabled }) {
  const [archivos, setArchivos] = useState([])
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState('')
  const entrada = useRef(null)
  const documentos = [...ficha.documentos, ...(ficha.documentos_borrador || [])]
  async function ejecutar(trabajo) {
    setOcupado(true)
    setError('')
    try { onActualizar(await trabajo()) }
    catch (err) { setError(err.message) }
    finally { setOcupado(false) }
  }
  return (
    <section className="ficha-section revision-respaldos" aria-label="Documentos para revisión">
      <h3>Documentos de respaldo</h3>
      <AvisoRevision id="documentos-revision">
        Cambiar los respaldos requiere aprobación. Cargar un archivo no lo convierte en documento vigente:
        selecciona entre 1 y 5 respaldos y envía la solicitud. Solo al aprobarse se sustituirán los anteriores.
        Todos los archivos siguen siendo privados.
      </AvisoRevision>
      <fieldset className="revision-documentos-campos" aria-describedby="documentos-revision" disabled={disabled || ocupado}>
        {documentos.map(doc => (
          <div className="revision-documento" key={doc.id_documento}>
            <label className="ficha-check-row">
              <input type="checkbox" checked={seleccionados.includes(doc.id_documento)}
                onChange={e => onSeleccionar(e.target.checked
                  ? [...seleccionados, doc.id_documento] : seleccionados.filter(id => id !== doc.id_documento))} />
              <span>{doc.nombre_original}<small>{doc.vigente ? 'Respaldo vigente' : 'Archivo propuesto, sin aprobar'}</small></span>
            </label>
            {!doc.vigente && <button type="button" className="ficha-link-button" onClick={() => ejecutar(async () => {
              await eliminarDocumentoClinica(doc.id_documento)
              return consultarMiFicha()
            })}>Retirar archivo propuesto</button>}
          </div>
        ))}
        <label className="ficha-field">Nuevos documentos privados (PDF, PNG o JPG; hasta 5 MB por archivo)
          <input ref={entrada} type="file" accept=".pdf,.png,.jpg,.jpeg" multiple
            onChange={e => setArchivos([...e.target.files])} />
        </label>
        <button type="button" className="panel-clinica-btn-secondary" disabled={!archivos.length}
          onClick={() => ejecutar(async () => {
            if (archivos.length > 5 || archivos.some(a => a.size > 5 * 1024 * 1024)) {
              throw new Error('Selecciona hasta 5 archivos de máximo 5 MB cada uno.')
            }
            const datos = await subirDocumentosClinica(archivos)
            setArchivos([])
            if (entrada.current) entrada.current.value = ''
            return datos
          })}>{ocupado ? 'Procesando…' : 'Cargar archivos para revisión'}</button>
      </fieldset>
      {seleccionados.length > 5 && <p role="alert">Selecciona como máximo 5 documentos antes de enviar la solicitud.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
