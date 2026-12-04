import { test, expect } from './fixturesAgenda.mjs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { CLAVE_AGENDA } from '../src/utils/borradorAgenda.js'
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.')
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const { prepararResumen } = require('../../backend/tests/fixtures/resumenCitas.cjs')
const pool = new Pool()
const fixtures = new Map()
const sesionUsuario = f => ({ tipo: 'usuario', cuenta: { id: f.usuario.id_usuario, correo: f.usuario.correo,
  nombre: f.usuario.nombre, apellidos: f.usuario.apellidos, telefono: f.usuario.telefono },
token: f.sesion.token, iniciada_en: Date.now(), politica: f.sesion.sesion_politica })
test.afterAll(() => pool.end())
test.beforeEach(async ({ page }, info) => {
  const f = await prepararResumen(pool)
  fixtures.set(info.testId, f)
  await page.addInitScript(s => {
    if (!localStorage.getItem('puntoax-sesion-compartida')) {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      localStorage.setItem('puntoax-sesion-compartida', '1')
    }
  }, sesionUsuario(f))
  await page.route('https://*.tile.openstreetmap.org/**', route => route.abort())
})
test.afterEach(async ({ page }, info) => {
  await page.close()
  await fixtures.get(info.testId)?.limpiar()
  fixtures.delete(info.testId)
})
const registro = page => page.evaluate(k => JSON.parse(sessionStorage.getItem(k)), CLAVE_AGENDA)
const salida = page => page.getByRole('dialog', { name: '¿Deseas salir del agendamiento?', exact: true })
const continuar = page => salida(page).getByRole('button', { name: 'Continuar agendando', exact: true }).click()
const descartar = page => salida(page).getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
async function completarPaso(page, f, paso = 3) {
  await page.getByRole('button', { name: 'Centro o unidad de salud', exact: true }).click()
  await page.getByRole('option', { name: new RegExp(f.centro.nombre) }).click()
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
  await page.getByLabel('Apellidos *', { exact: true }).fill('López Ruiz')
  await page.getByLabel('Teléfono de México (+52) *', { exact: true }).fill('9511234567')
  if (paso === 1) return
  await page.getByRole('button', { name: 'Elegir fecha y hora', exact: true }).click()
  await page.getByRole('button', { name: /Servicio solicitado en/ }).click()
  await page.getByRole('option', { name: `${f.its.nombre} (ITS)`, exact: true }).click()
  await page.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true }).getByRole('radio', { name: '09:00 h', exact: true }).click()
  if (paso === 2) return
  await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Resumen y confirmación de tu cita', exact: true })).toBeVisible()
}
async function confirmarReserva(page) {
  await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
  await page.getByRole('dialog', { name: '¿Confirmas el registro de tu cita?' }).getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
}
async function crearReserva(page, f) {
  const r = await page.request.post('/api/citas', {
    headers: { Authorization: `Bearer ${f.sesion.token}` },
    data: { id_espacio: f.its.espacio.id_espacio, id_operacion: randomUUID(),
      nombre: 'Mariana', apellidos: 'López Ruiz', telefono: '+529511234567' },
  })
  expect(r.status()).toBe(201)
  return (await r.json()).cita
}
async function abrirCancelar(page, cita) {
  const tarjeta = page.locator('article.citas-tarjeta').filter({ has: page.getByTitle(cita.id_cita, { exact: true }) })
  await tarjeta.getByRole('button', { name: 'Ver detalles', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar cita', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '¿Cancelar esta cita?' })).toContainText(cita.codigo_referencia)
}
const estadoCita = async id => (await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [id])).rows[0].estado

test('#153: formulario vacío sale directamente sin dejar un borrador', async ({ page }, info) => {
  await page.goto('/agendar-cita')
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('')
  await page.getByLabel('Apellidos *', { exact: true }).fill('')
  await page.getByLabel('Teléfono de México (+52) *', { exact: true }).fill('')
  await expect.poll(() => registro(page)).toBeNull()
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await expect(page).toHaveURL(/\/inicio$/)
  await expect(salida(page)).toHaveCount(0)
  expect(await registro(page)).toBeNull()
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [fixtures.get(info.testId).usuario.id_usuario])).rows[0].n).toBe(0)
})

for (const width of [1280, 390]) {
  for (const paso of [1, 2, 3]) {
    test(`#153: continuar conserva y salir descarta desde el paso ${paso} (${width}px)`, async ({ page }, info) => {
      const f = fixtures.get(info.testId)
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/agendar-cita')
      await completarPaso(page, f, paso)
      await expect.poll(async () => (await registro(page))?.datos.paso).toBe(paso)
      const antes = await registro(page)
      await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
      await expect(salida(page)).toContainText('Si sales, perderás los datos ingresados')
      await expect(salida(page).getByRole('button', { name: 'Continuar agendando' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(salida(page).getByRole('button', { name: 'Salir del agendamiento' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(salida(page).getByRole('button', { name: 'Continuar agendando' })).toBeFocused()
      await continuar(page)
      expect((await registro(page)).datos).toEqual(antes.datos)
      await page.reload()
      await expect.poll(async () => (await registro(page))?.datos.paso).toBe(paso)
      await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
      await page.screenshot({ path: info.outputPath(`salida-${paso}-${width}.png`) })
      await descartar(page)
      await expect(page).toHaveURL(/\/inicio$/)
      await expect(page.getByRole('button', { name: 'Salir del agendamiento', exact: true })).toHaveCount(0)
      expect(await registro(page)).toBeNull()
      await page.goBack()
      await expect(page).toHaveURL(/\/agendar-cita$/)
      await expect(page.getByLabel('Nombre(s) *', { exact: true })).not.toHaveValue('Mariana')
      await expect(page.getByRole('button', { name: 'Centro o unidad de salud', exact: true })).toContainText('Selecciona un establecimiento')
    })
  }
}

test('#153: enlaces del encabezado y Atrás no abandonan datos sin confirmar; Adelante no restaura lo descartado', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.goto('/mis-citas')
  await page.getByRole('link', { name: 'Agendar cita', exact: true }).click()
  await completarPaso(page, f, 2)
  await page.goBack()
  await expect(salida(page)).toBeVisible()
  await continuar(page)
  await expect(page).toHaveURL(/\/agendar-cita$/)
  await expect(page.getByRole('radio', { name: '09:00 h', exact: true })).toBeChecked()
  await page.getByRole('link', { name: 'Mapa de centros', exact: true }).click()
  await expect(salida(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(salida(page)).toHaveCount(0)
  await page.goBack()
  await expect(salida(page)).toBeVisible()
  await descartar(page)
  await expect(page).toHaveURL(/\/mis-citas$/)
  expect(await registro(page)).toBeNull()
  await page.goForward()
  await expect(page).toHaveURL(/\/agendar-cita$/)
  await expect(page.getByLabel('Nombre(s) *', { exact: true })).not.toHaveValue('Mariana')
  await expect(page.getByRole('button', { name: 'Centro o unidad de salud', exact: true })).toContainText('Selecciona un establecimiento')
})

test('#153: Adelante también protege datos nuevos y conserva el destino al continuar', async ({ page }, info) => {
  await page.goto('/agendar-cita')
  await page.getByRole('link', { name: 'Mis citas', exact: true }).click()
  await descartar(page)
  await expect(page.getByRole('heading', { name: 'Mis citas', exact: true })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/agendar-cita$/)
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
  await page.goForward()
  await expect(salida(page)).toBeVisible()
  await continuar(page)
  await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Mariana')
  await page.goForward()
  await expect(salida(page)).toBeVisible()
  await descartar(page)
  await expect(page).toHaveURL(/\/mis-citas$/)
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [fixtures.get(info.testId).usuario.id_usuario])).rows[0].n).toBe(0)
})

test('#153: salida explícita vuelve al origen Mis citas y lo conserva tras recargar', async ({ page }) => {
  await page.goto('/mis-citas')
  await page.getByRole('link', { name: 'Agendar cita', exact: true }).click()
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
  await page.reload()
  await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Mariana')
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await descartar(page)
  await expect(page).toHaveURL(/\/mis-citas$/)
})

test('#153: salida desde una ficha vuelve a ese centro y no cancela citas existentes', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  const cita = await crearReserva(page, f)
  await page.goto(`/centro/${f.centro.id_clinica}`)
  await page.getByRole('button', { name: 'Agendar cita', exact: true }).click()
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await descartar(page)
  await expect(page).toHaveURL(new RegExp(`/centro/${f.centro.id_clinica}$`))
  expect(await estadoCita(cita.id_cita)).toBe('confirmada')
})

test('#153: si falla el borrado no abandona el formulario ni afirma haberlo descartado', async ({ page }, info) => {
  await page.goto('/agendar-cita')
  await completarPaso(page, fixtures.get(info.testId), 1)
  await page.evaluate(clave => {
    const original = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (k) { if (k === clave) throw new Error('Fallo sintético'); return original.call(this, k) }
  }, CLAVE_AGENDA)
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await descartar(page)
  await expect(salida(page).getByRole('alert')).toContainText('No pudimos descartar')
  await expect(page).toHaveURL(/\/agendar-cita$/)
  await continuar(page)
  await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Mariana')
})

for (const width of [1280, 390]) {
test(`#153: salir con POST en vuelo conserva solo la referencia y recupera la cita sin duplicarla (${width}px)`, async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.setViewportSize({ width, height: 844 })
  await page.goto('/agendar-cita')
  await completarPaso(page, f)
  let liberar, recibida
  const espera = new Promise(resolve => { liberar = resolve })
  const captura = new Promise(resolve => { recibida = resolve })
  let solicitud, cita
  await page.route('**/api/citas', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    solicitud = route.request().postDataJSON()
    recibida()
    await espera
    const respuesta = await route.fetch()
    cita = (await respuesta.json()).cita
    await route.fulfill({ response: respuesta })
  })
  await confirmarReserva(page)
  await captura
  const anterior = await registro(page)
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await expect(salida(page)).toContainText('Salir no cancela ninguna cita')
  await descartar(page)
  await expect(page).toHaveURL(/\/inicio$/)
  const referencia = await registro(page)
  expect(referencia.tipo).toBe('recuperacion')
  expect(referencia.operacion).toBe(solicitud.id_operacion)
  expect(referencia.expira).toBe(anterior.expira)
  expect(referencia.datos).toBeUndefined()
  liberar()
  await expect.poll(() => cita?.id_cita).toBeTruthy()
  await page.unrouteAll({ behavior: 'wait' })
  expect((await registro(page)).tipo).toBe('recuperacion')
  await page.goto('/agendar-cita')
  await expect(page.locator('.agendar-referencia')).toHaveText(cita.codigo_referencia)
  expect(await estadoCita(cita.id_cita)).toBe('confirmada')
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(1)
})
}

test('#153: perder la respuesta tras COMMIT no equivale a fallar; salir no borra la operación ni cancela la cita', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.goto('/agendar-cita')
  await completarPaso(page, f)
  let cita
  await page.route('**/api/citas/operaciones/*', route => route.fulfill({ status: 503, json: { error: 'Fallo sintético de consulta' } }))
  await page.route('**/api/citas', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    const r = await route.fetch()
    cita = (await r.json()).cita
    await route.abort('failed')
  })
  await confirmarReserva(page)
  await expect(page.getByRole('heading', { name: 'Comprobando tu reserva' })).toBeVisible()
  await expect.poll(() => cita?.id_cita).toBeTruthy()
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await descartar(page)
  await expect(page).toHaveURL(/\/inicio$/)
  expect((await registro(page)).datos).toBeUndefined()
  await page.unrouteAll({ behavior: 'wait' })
  await page.goto('/agendar-cita')
  await expect(page.locator('.agendar-referencia')).toHaveText(cita.codigo_referencia)
  await page.getByRole('button', { name: 'Salir del agendamiento', exact: true }).click()
  await expect(page).toHaveURL(/\/inicio$/)
  expect(await estadoCita(cita.id_cita)).toBe('confirmada')
})

for (const width of [1280, 390]) {
  test(`#153: desistir y cancelar una cita mantiene UUID e historial (${width}px)`, async ({ page }, info) => {
    const f = fixtures.get(info.testId)
    const cita = await crearReserva(page, f)
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/mis-citas')
    await abrirCancelar(page, cita)
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Mantener cita' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Mantener cita' })).toBeFocused()
    await page.getByRole('dialog').getByRole('button', { name: 'Mantener cita' }).click()
    expect(await estadoCita(cita.id_cita)).toBe('confirmada')
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar cita', exact: true }).click()
    await page.screenshot({ path: info.outputPath(`cancelar-${width}.png`) })
    await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Cita cancelada' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Historial', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const tarjeta = page.locator('article.citas-tarjeta').filter({ has: page.getByTitle(cita.id_cita, { exact: true }) })
    await expect(tarjeta).toContainText('Cancelada')
    await tarjeta.getByRole('button', { name: 'Ver detalles', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText(cita.id_cita)
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Cancelar cita', exact: true })).toHaveCount(0)
    await page.reload()
    await page.getByRole('button', { name: 'Historial', exact: true }).click()
    await expect(page.getByTitle(cita.id_cita, { exact: true })).toBeVisible()
    expect(await estadoCita(cita.id_cita)).toBe('cancelada')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('#153: cancelar no cambia el estado antes de recibir respuesta y evita el doble envío', async ({ page }, info) => {
  const f = fixtures.get(info.testId), cita = await crearReserva(page, f)
  await page.goto('/mis-citas')
  await abrirCancelar(page, cita)
  let liberar, recibida
  const espera = new Promise(resolve => { liberar = resolve })
  const captura = new Promise(resolve => { recibida = resolve })
  let envios = 0
  await page.route(`**/api/citas/${cita.id_cita}/cancelar`, async route => {
    envios++
    recibida()
    await espera
    await route.continue()
  })
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
  await captura
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Cancelando…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '¿Cancelar esta cita?' })).toBeVisible()
  expect(await estadoCita(cita.id_cita)).toBe('confirmada')
  expect(envios).toBe(1)
  liberar()
  await expect(page.getByRole('status').filter({ hasText: 'Cita cancelada' })).toBeVisible()
  expect(await estadoCita(cita.id_cita)).toBe('cancelada')
})

test('#153: fallo de conexión al cancelar no inventa éxito; permite reintentar', async ({ page }, info) => {
  const f = fixtures.get(info.testId), cita = await crearReserva(page, f)
  await page.goto('/mis-citas')
  await abrirCancelar(page, cita)
  await page.route(`**/api/citas/${cita.id_cita}/cancelar`, route => route.abort('failed'))
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('No pudimos confirmar la cancelación')
  expect(await estadoCita(cita.id_cita)).toBe('confirmada')
  await page.unrouteAll({ behavior: 'wait' })
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Cita cancelada' })).toBeVisible()
})

test('#153: respuesta de cancelación perdida tras COMMIT se recupera por consulta sin volver a cancelar', async ({ page }, info) => {
  const f = fixtures.get(info.testId), cita = await crearReserva(page, f)
  await page.goto('/mis-citas')
  await abrirCancelar(page, cita)
  let envios = 0
  await page.route(`**/api/citas/${cita.id_cita}/cancelar`, async route => {
    envios++
    await route.fetch()
    await route.abort('failed')
  })
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Cita cancelada' })).toBeVisible()
  expect(envios).toBe(1)
  expect(await estadoCita(cita.id_cita)).toBe('cancelada')
})

test('#153: el calendario y panel de la clínica reflejan la cancelación del paciente', async ({ page, browser }, info) => {
  const f = fixtures.get(info.testId), cita = await crearReserva(page, f)
  const contexto = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' })
  const clinica = await contexto.newPage()
  try {
    await clinica.addInitScript(s => {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      localStorage.setItem('puntoax-sesion-compartida', '1')
    }, { tipo: 'clinica', cuenta: { id: f.centro.id_clinica, nombre: f.centro.nombre, estado_publicacion: 'aprobada' },
      token: f.centro.sesion.token, iniciada_en: Date.now(), politica: f.centro.sesion.sesion_politica })
    await clinica.goto('/mi-clinica/agenda')
    await clinica.getByLabel('Mes de agenda', { exact: true }).fill(f.fecha.slice(0, 7))
    await clinica.getByRole('button', { name: new RegExp(`^${f.fecha},`) }).click()
    const detalle = clinica.getByRole('region', { name: 'Detalle del día', exact: true })
    await expect(detalle.getByText('Reservado', { exact: true })).toHaveCount(1)
    await page.goto('/mis-citas')
    await abrirCancelar(page, cita)
    await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Cita cancelada' })).toBeVisible()
    await clinica.reload()
    await clinica.getByLabel('Mes de agenda', { exact: true }).fill(f.fecha.slice(0, 7))
    await clinica.getByRole('button', { name: new RegExp(`^${f.fecha},`) }).click()
    await expect(detalle.getByText('Reservado', { exact: true })).toHaveCount(0)
    await expect(detalle.getByText('Hay citas canceladas en el historial; no se restauran.', { exact: true })).toBeVisible()
    await clinica.goto('/mi-clinica/citas')
    await clinica.getByRole('button', { name: /^Todas \d+$/ }).click()
    const tarjeta = clinica.locator('article.citas-tarjeta').filter({ has: clinica.getByTitle(cita.id_cita, { exact: true }) })
    await expect(tarjeta.locator('.citas-estado')).toHaveText('Cancelada')
    await clinica.goto('/panel-clinica')
    await expect(clinica.getByText('Citas pendientes', { exact: true }).first()).toBeVisible()
  } finally { await contexto.close() }
})

test('#153: una cancelación tardía de otra sesión no muestra ni modifica reservas de la cuenta nueva', async ({ page }, info) => {
  const f = fixtures.get(info.testId), cita = await crearReserva(page, f)
  const otra = await prepararResumen(pool)
  let liberar
  try {
    await page.goto('/mis-citas')
    await abrirCancelar(page, cita)
    let recibida
    const espera = new Promise(resolve => { liberar = resolve })
    const captura = new Promise(resolve => { recibida = resolve })
    await page.route(`**/api/citas/${cita.id_cita}/cancelar`, async route => {
      const respuesta = await route.fetch()
      recibida()
      await espera
      await route.fulfill({ response: respuesta })
    })
    await page.getByRole('dialog').getByRole('button', { name: 'Sí, cancelar', exact: true }).click()
    await captura
    await page.evaluate(s => {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      window.dispatchEvent(new StorageEvent('storage', { key: 'puntoax-sesion' }))
    }, sesionUsuario(otra))
    await expect(page.getByRole('heading', { name: 'No tienes citas próximas', exact: true })).toBeVisible()
    liberar()
    await page.unrouteAll({ behavior: 'wait' })
    await expect(page.getByTitle(cita.id_cita, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: 'Cita cancelada' })).toHaveCount(0)
    expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [otra.usuario.id_usuario])).rows[0].n).toBe(0)
  } finally { liberar?.(); await otra.limpiar() }
})

test('#153: aceptar el aviso nativo de recarga conserva el borrador, no lo descarta', async ({ page }, info) => {
  await page.goto('/agendar-cita')
  await completarPaso(page, fixtures.get(info.testId), 2)
  const avisos = []
  page.on('dialog', dialogo => avisos.push(dialogo.type()))
  await page.reload()
  await expect(page.getByRole('button', { name: 'Revisar y confirmar', exact: true })).toBeVisible()
  expect(avisos).toEqual(['beforeunload'])
  expect((await registro(page)).datos.nombres).toBe('Mariana')
  await expect(page.getByRole('radio', { name: '09:00 h', exact: true })).toBeChecked()
})

test('#153: Atrás hacia otro documento usa el aviso nativo y permite quedarse sin perder datos', async ({ page }, info) => {
  await page.goto('/mis-citas')
  await page.goto('/agendar-cita')
  await completarPaso(page, fixtures.get(info.testId), 1)
  page.removeAllListeners('dialog')
  let avisos = 0
  page.on('dialog', async dialogo => {
    expect(dialogo.type()).toBe('beforeunload')
    avisos++
    await dialogo.dismiss()
  })
  // No esperar un evento load: precisamente se está rechazando la navegación.
  await page.evaluate(() => window.history.back())
  await expect.poll(() => avisos).toBe(1)
  await expect(page).toHaveURL(/\/agendar-cita$/)
  await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Mariana')
  expect(avisos).toBe(1)
  expect((await registro(page)).datos.nombres).toBe('Mariana')
})
