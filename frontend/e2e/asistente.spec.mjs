import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo base aislada de agenda en 127.0.0.1:55491.')
}
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const bcrypt = require('../../backend/node_modules/bcryptjs')
const pool = new Pool()
const cuentas = new Map()
const api = 'http://127.0.0.1:3109'
test.beforeEach(async ({ page }, info) => {
  const correo = `asistente-${randomUUID()}@example.invalid`
  const password = `Sintetica!${randomUUID()}`
  const hash = await bcrypt.hash(password, 4)
  const uid = (await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [correo, hash])).rows[0].id_usuario
  cuentas.set(info.testId, { uid })
  const nombre = `Centro asistente ${randomUUID().slice(0, 8)}`
  const cid = (await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,municipio_clave,verificacion_datos,
    situacion_ubicacion,ubicacion_geo) VALUES($1,'aprobada','20067','verificado','fija',
    ST_SetSRID(ST_MakePoint(-96.7236,17.0654),4326)::geography) RETURNING id_clinica`, [nombre])).rows[0].id_clinica
  cuentas.set(info.testId, { uid, cid, nombre })
  await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio,detalle_servicio)
    SELECT $1,id_servicio,'Servicio sintético' FROM servicios WHERE categoria='ITS' AND activo LIMIT 1`, [cid])
  const r = await fetch(`${api}/api/auth/login-usuario`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ correo, password }) })
  expect(r.status).toBe(200)
  const b = await r.json()
  await page.addInitScript(s => {
    localStorage.setItem('puntoax-sesion', JSON.stringify(s))
    localStorage.setItem('puntoax-sesion-compartida', '1')
  }, { tipo: 'usuario', cuenta: b.usuario, token: b.token, iniciada_en: Date.now(), politica: b.sesion_politica })
})
test.afterEach(async ({ page }, info) => {
  await page.close()
  const c = cuentas.get(info.testId)
  if (!c) return
  await pool.query("DELETE FROM sesiones_activas WHERE cuenta_id=$1 AND rol='usuario'", [c.uid])
  await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [c.uid])
  if (c.cid) await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [c.cid])
  cuentas.delete(info.testId)
})
test.afterAll(() => pool.end())
async function abrir(page) {
  await page.goto('/inicio', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Abrir asistente virtual de PuntOax' }).click()
}
async function enviar(page, pregunta) {
  await page.getByRole('textbox', { name: 'Escribe tu pregunta para el asistente' }).fill(pregunta)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()
}

for (const width of [1280, 390]) {
  test(`respaldo real del catálogo y enlaces de ficha (${width}px)`, async ({ page }, info) => {
    const c = cuentas.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await abrir(page)
    await enviar(page, `Ficha del centro "${c.nombre}"`)
    const nota = page.getByRole('note', { name: '', exact: true }).filter({ hasText: 'Asistencia limitada' })
    await expect(nota).toBeVisible()
    const burbuja = page.locator('.puntoax-asistente-burbuja.es-ia').last()
    await expect(burbuja).toContainText(c.nombre)
    await expect(burbuja).toContainText('Requisitos: No registrados')
    await expect(page.getByRole('button', { name: 'Enviar', exact: true })).toBeDisabled()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(`asistente-local-${width}.png`) })
    await burbuja.getByRole('link', { name: 'Ver ficha', exact: true }).first().click()
    await expect(page.getByRole('heading', { name: c.nombre, exact: true, level: 1 })).toBeVisible()
  })
}

test('citas personales muestran consulta local sin proveedor', async ({ page }) => {
  await abrir(page)
  await enviar(page, '¿Cuándo es mi próxima cita?')
  await expect(page.getByText('Consulta local · No enviada a la IA externa', { exact: true })).toBeVisible()
  await expect(page.locator('.puntoax-asistente-burbuja.es-ia').last()).toContainText('No tienes ninguna cita próxima confirmada')
})

test('cerrar cancela la petición y no inserta respuestas antiguas al reabrir', async ({ page }) => {
  let soltar, iniciada
  const retenida = new Promise(resolve => { soltar = resolve })
  const inicio = new Promise(resolve => { iniciada = resolve })
  let peticiones = 0
  await page.route('**/api/asistente/consultar', async route => {
    peticiones++
    if (peticiones === 1) {
      iniciada()
      await retenida
      await route.fulfill({ json: { respuesta: 'Respuesta antigua que no debe mostrarse' } }).catch(() => {})
    } else {
      await route.fulfill({ json: { respuesta: 'Respuesta vigente', fuentes: [], modo: 'local', asistencia_limitada: true } })
    }
  })
  await abrir(page)
  await enviar(page, 'Centros ITS')
  await inicio
  await page.getByRole('button', { name: 'Cerrar asistente', exact: true }).click()
  await page.getByRole('button', { name: 'Abrir asistente virtual de PuntOax' }).click()
  await enviar(page, 'Centros ILE')
  await expect(page.getByText('Respuesta vigente', { exact: true })).toBeVisible()
  soltar()
  await expect(page.getByText('Respuesta antigua que no debe mostrarse', { exact: true })).toHaveCount(0)
  expect(peticiones).toBe(2)
})

test('cancelar conserva abierto el panel, libera el formulario y descarta una respuesta tardía', async ({ page }) => {
  let soltar
  const retenida = new Promise(resolve => { soltar = resolve })
  let peticiones = 0
  await page.route('**/api/asistente/consultar', async route => {
    peticiones++
    if (peticiones === 1) {
      await retenida
      await route.fulfill({ json: { respuesta: 'Respuesta cancelada tardía' } }).catch(() => {})
    } else {
      await route.fulfill({ json: { respuesta: 'Consulta nueva correcta', modo: 'local', asistencia_limitada: true } })
    }
  })
  await abrir(page)
  await enviar(page, 'Centros en Oaxaca de Juárez')
  await expect(page.getByRole('status')).toContainText('Consultando catálogo')
  await page.getByRole('button', { name: 'Cancelar consulta', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByText('Consulta cancelada. Puedes hacer otra pregunta.', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Escribe tu pregunta para el asistente' })).toBeFocused()
  await enviar(page, 'Centros en Salina Cruz')
  await expect(page.getByText('Consulta nueva correcta', { exact: true })).toBeVisible()
  soltar()
  await expect(page.getByText('Respuesta cancelada tardía', { exact: true })).toHaveCount(0)
  expect(peticiones).toBe(2)
})
