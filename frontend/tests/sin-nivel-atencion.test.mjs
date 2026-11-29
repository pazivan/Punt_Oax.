import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizarYUnificarClinicas } from '../src/data/clinicasDemo.js'

test('el catálogo no conserva el antiguo criterio de nivel de atención', () => {
  const [centro] = normalizarYUnificarClinicas([
    { nombre: 'Centro de prueba', municipio: 'Oaxaca de Juárez', nivel_atencion: 'Primer Nivel' },
  ])
  assert.equal(Object.hasOwn(centro, 'nivel_atencion'), false)
})

test('el mapa y las fichas no ofrecen filtros ni etiquetas de nivel de atención', () => {
  for (const archivo of [
    '../src/components/Inicio/MapaCentros.jsx',
    '../src/components/Inicio/TarjetaClinica.jsx',
    '../src/components/Inicio/DetalleCentro.jsx',
  ]) {
    const contenido = readFileSync(new URL(archivo, import.meta.url), 'utf8')
    assert.doesNotMatch(contenido, /nivel_atencion|filtroNivel|nivel de atención/i, archivo)
  }
})
