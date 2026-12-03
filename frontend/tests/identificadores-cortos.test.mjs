import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  esCodigoClinica,
  esCodigoSolicitud,
  esCodigoCita,
  esIdentificadorClinica,
  normalizarCodigoReferencia,
} from '../src/utils/referencias.mjs'
import { folioCita } from '../src/utils/citasClinica.js'
import { obtenerDestinoPostLogin, ROLES } from '../src/utils/permisos.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

test('#166: validadores de identificadores cortos reconocen prefijos válidos y rechazan caracteres ambiguos', () => {
  assert.equal(esCodigoClinica('cln-8h4k2m'), true)
  assert.equal(esCodigoSolicitud('SOL-3R9P7X'), true)
  assert.equal(esCodigoCita('cit-5w2n8t'), true)
  assert.equal(normalizarCodigoReferencia(' cit-5w2n8t '), 'CIT-5W2N8T')

  for (const invalido of ['CLN-000000', 'CLN-O1IL00', 'SOL-8H4K2M', 'CIT-12345', 'cualquier-cosa']) {
    assert.equal(esCodigoClinica(invalido), false, invalido)
  }
  assert.equal(esIdentificadorClinica('11111111-1111-4111-8111-111111111111'), true)
  assert.equal(esIdentificadorClinica('CLN-8H4K2M'), true)
})

test('#166: folioCita prioriza codigo_referencia y mantiene respaldo por UUID', () => {
  assert.equal(folioCita({ id_cita: 'abcd0123-1234', codigo_referencia: 'cit-5w2n8t' }), 'CIT-5W2N8T')
  assert.equal(folioCita({ id_cita: 'abcd0123-1234' }), 'ABCD0123')
})

test('#166: permisos post-login aceptan ruta /centro con codigo_referencia y bloquean clínicas no aprobadas', () => {
  assert.equal(obtenerDestinoPostLogin('/centro/CLN-8H4K2M', { rol: ROLES.USUARIO }), '/centro/CLN-8H4K2M')
  assert.equal(
    obtenerDestinoPostLogin('/centro/CLN-8H4K2M', { rol: ROLES.CLINICA, estado_publicacion: 'pendiente' }),
    '/mi-clinica'
  )
})

test('#166: FolioCita, vistas de citas, clínicas y admin muestran referencias cortas sin perder UUID', () => {
  const folioSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/Citas/FolioCita.jsx'), 'utf8')
  assert.match(folioSrc, /codigo_referencia/)
  assert.match(folioSrc, /id_cita/)
  assert.match(folioSrc, /ReferenciaCorta/)

  const citasClinicaSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/Clinica/MisCitasClinica.jsx'), 'utf8')
  assert.match(citasClinicaSrc, /cita\.codigo_referencia/)

  const adminSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/Admin/Administracion.jsx'), 'utf8')
  assert.match(adminSrc, /ReferenciaCorta/)
  assert.match(adminSrc, /codigo_referencia_clinica/)
})
