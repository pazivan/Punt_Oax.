import test from 'node:test'
import assert from 'node:assert/strict'
import { avisosMostrados, lotesAvisos } from '../src/utils/avisosNotificaciones.js'

test('#152: solo reconoce las fuentes cargadas que se muestran, no otras páginas o estados', () => {
  const ahora = Date.parse('2026-12-10T12:00:00Z')
  const c = { id_cita: 'cita', estado: 'confirmada', fecha_hora_inicio: '2026-12-11T12:00:00Z', recordatorio_version: 'version' }
  assert.deepEqual(avisosMostrados({ citas: [c, { ...c, id_cita: 'pasada', fecha_hora_inicio: '2026-12-09T12:00:00Z' },
    { ...c, id_cita: 'completada', estado: 'completada' }, { ...c, id_cita: 'sin-version', recordatorio_version: null }] }, ahora),
  [{ tipo: 'recordatorio', id: 'cita', version: 'version' }])
  assert.deepEqual(avisosMostrados({ citas: [{ ...c, estado: 'cancelada', aviso_cancelacion_en: 'hoy',
    aviso_cancelacion_version: 'cancelacion' }], solicitudes: [{ id_solicitud: 'sol', estado: 'rechazada',
    resolucion_version: 'resuelta' }, { id_solicitud: 'pendiente', estado: 'pendiente', resolucion_version: 'no' }] }, ahora),
  [{ tipo: 'cancelacion', id: 'cita', version: 'cancelacion' }, { tipo: 'resolucion', id: 'sol', version: 'resuelta' }])
})
test('#152: los lotes conservan todas las referencias sin superar el límite del servidor', () => {
  const avisos = Array.from({ length: 251 }, (_, id) => ({ id }))
  const lotes = lotesAvisos(avisos)
  assert.deepEqual(lotes.map(l => l.length), [100, 100, 51])
  assert.deepEqual(lotes.flat(), avisos)
  assert.deepEqual(lotesAvisos([]), [])
})
