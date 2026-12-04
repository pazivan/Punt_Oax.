import { test, expect } from './fixturesAgenda.mjs'
import { createRequire } from 'node:module'
import { CLAVE_AGENDA, DURACION_BORRADOR_MS } from '../src/utils/borradorAgenda.js'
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
async function datos(page, f) {
  await page.goto('/agendar-cita')
  await page.getByRole('button', { name: 'Centro o unidad de salud', exact: true }).click()
  await page.getByRole('option', { name: new RegExp(f.centro.nombre) }).click()
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
  await page.getByLabel('Apellidos *', { exact: true }).fill('López Ruiz')
  await page.getByLabel('Teléfono de México (+52) *', { exact: true }).fill('9511234567')
}
async function elegir(page, f) {
  await page.getByRole('button', { name: 'Elegir fecha y hora', exact: true }).click()
  await page.getByRole('button', { name: /Servicio solicitado en/ }).click()
  await page.getByRole('option', { name: `${f.its.nombre} (ITS)`, exact: true }).click()
  await page.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true })
    .getByRole('radio', { name: '09:00 h', exact: true }).click()
}
async function revisar(page) {
  await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Resumen y confirmación de tu cita', exact: true })).toBeVisible()
}
async function confirmar(page) {
  await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
}
const registro = page => page.evaluate(clave => JSON.parse(sessionStorage.getItem(clave)), CLAVE_AGENDA)

test('#151: renovar actividad con el selector abierto conserva formulario y catálogo', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  let liberar
  const pausa = new Promise(resolve => { liberar = resolve })
  let consultas = 0
  await page.route('**/api/clinicas', route => { consultas++; return route.continue() })
  await page.route('**/api/auth/actividad', async route => {
    const respuesta = await route.fetch()
    await pausa
    await route.fulfill({ response: respuesta })
  })
  try {
    await page.goto('/agendar-cita')
    const selector = page.getByRole('button', { name: 'Centro o unidad de salud', exact: true })
    await expect(selector).toBeVisible()
    const nodo = await selector.elementHandle()
    const iniciales = consultas
    const actividad = page.waitForRequest('**/api/auth/actividad')
    await selector.click()
    await actividad
    const opcion = page.getByRole('option', { name: new RegExp(f.centro.nombre) })
    await expect(opcion).toBeVisible()
    const respuesta = page.waitForResponse('**/api/auth/actividad')
    liberar()
    expect((await respuesta).status()).toBe(200)
    // Esperar el render tras recibir el JSON, sin usar retardos de red arbitrarios.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(opcion).toBeVisible()
    expect(await nodo.evaluate(el => el.isConnected)).toBe(true)
    expect(consultas).toBe(iniciales)
    await opcion.click()
    await expect(selector).toContainText(f.centro.nombre)
    await page.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
    await expect.poll(async () => (await registro(page))?.datos?.nombres).toBe('Mariana')
    expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(0)
  } finally { liberar() }
})

test('#151: catálogo tardío de otra cuenta no desmonta el nuevo formulario', async ({ page }) => {
  const otra = await prepararResumen(pool)
  let liberar, avisar
  const pausa = new Promise(resolve => { liberar = resolve })
  const iniciada = new Promise(resolve => { avisar = resolve })
  let primera = true
  await page.route('**/api/clinicas', async route => {
    if (!primera) return route.continue()
    primera = false
    const respuesta = await route.fetch()
    avisar()
    await pausa
    await route.fulfill({ response: respuesta })
  })
  try {
    await page.goto('/agendar-cita')
    await iniciada
    await page.evaluate(s => {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      window.dispatchEvent(new StorageEvent('storage', { key: 'puntoax-sesion' }))
    }, sesionUsuario(otra))
    const nombre = page.getByLabel('Nombre(s) *', { exact: true })
    await expect(nombre).toHaveValue('Nombre previo')
    await nombre.fill('Lucía')
    const nodo = await nombre.elementHandle()
    liberar()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(nombre).toHaveValue('Lucía')
    expect(await nodo.evaluate(el => el.isConnected)).toBe(true)
    await expect.poll(async () => (await registro(page))?.datos?.nombres).toBe('Lucía')
  } finally { liberar(); await otra.limpiar() }
})

test('#158: revocar aprobación durante la carga cancela el catálogo anterior', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.goto('/inicio')
  await page.evaluate(s => {
    localStorage.setItem('puntoax-sesion', JSON.stringify(s))
    window.dispatchEvent(new StorageEvent('storage', { key: 'puntoax-sesion' }))
  }, { tipo: 'clinica', cuenta: { id: f.centro.id_clinica, estado_publicacion: 'aprobada' },
    token: f.centro.sesion.token, iniciada_en: Date.now(), politica: f.centro.sesion.sesion_politica })
  let liberar, avisar
  const pausa = new Promise(resolve => { liberar = resolve })
  const iniciada = new Promise(resolve => { avisar = resolve })
  await page.route('**/api/clinicas', async route => {
    const respuesta = await route.fetch()
    avisar()
    await pausa
    await route.fulfill({ response: respuesta })
  })
  try {
    await page.goto('/mapa')
    await iniciada
    await pool.query("UPDATE clinicas SET estado_publicacion='pendiente' WHERE id_clinica=$1", [f.centro.id_clinica])
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(page).toHaveURL(/\/mi-clinica$/)
    liberar()
    await expect(page.locator('.mapa-card')).toHaveCount(0)
    expect((await page.request.get('/api/clinicas', {
      headers: { Authorization: `Bearer ${f.centro.sesion.token}` },
    })).status()).toBe(403)
  } finally { liberar() }
})

for (const width of [1280, 390]) {
  test(`#151: recarga los tres pasos, revalida requisitos y recupera el éxito real (${width}px)`, async ({ page }, info) => {
    const f = fixtures.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await datos(page, f)
    await expect.poll(async () => (await registro(page))?.datos?.nombres).toBe('Mariana')
    await page.reload()
    await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Mariana')
    await expect(page.getByRole('button', { name: 'Centro o unidad de salud', exact: true })).toContainText(f.centro.nombre)
    await elegir(page, f)
    await page.reload()
    await expect(page.getByRole('button', { name: /Servicio solicitado en/ })).toContainText(f.its.nombre)
    await expect(page.getByRole('radio', { name: '09:00 h', exact: true })).toHaveAttribute('aria-checked', 'true')
    await revisar(page)
    await pool.query("UPDATE clinicas_servicios SET requisitos='Indicaciones publicadas tras recarga' WHERE id_clinica_servicio=$1", [f.its.id_clinica_servicio])
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Resumen y confirmación de tu cita', exact: true })).toBeVisible()
    await expect(page.locator('.agendar-confirm-summary-stack')).toContainText('Mariana López Ruiz')
    await expect(page.locator('.agendar-requisitos')).toHaveText('Indicaciones publicadas tras recarga')
    const respuesta = page.waitForResponse(r => new URL(r.url()).pathname === '/api/citas' && r.request().method() === 'POST')
    await confirmar(page)
    const r = await respuesta
    const solicitud = r.request().postDataJSON()
    const { cita } = await r.json()
    expect(r.status()).toBe(201)
    await expect(page.locator('.agendar-referencia')).toHaveText(cita.codigo_referencia)
    expect(cita.codigo_referencia).toMatch(/^CIT-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/)
    const recibo = await registro(page)
    expect(recibo.tipo).toBe('confirmada')
    expect(recibo.datos).toBeUndefined()
    expect(recibo.operacion).toBe(solicitud.id_operacion)
    await page.reload()
    await expect(page.locator('.agendar-referencia')).toHaveText(cita.codigo_referencia)
    const repetida = await page.request.post('/api/citas', { headers: { Authorization: `Bearer ${f.sesion.token}` }, data: solicitud })
    expect(repetida.status()).toBe(200)
    const recuperada = (await repetida.json()).cita
    expect(recuperada.id_cita).toBe(cita.id_cita)
    expect(recuperada.codigo_referencia).toBe(cita.codigo_referencia)
    await page.getByRole('link', { name: 'Consultar Mis citas', exact: true }).click()
    await page.locator('article.citas-tarjeta').filter({ has: page.getByTitle(cita.id_cita, { exact: true }) })
      .getByRole('button', { name: 'Ver detalles', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('Mariana López Ruiz')
    await expect(page.getByRole('dialog')).toContainText(cita.id_cita)
    expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(`recuperada-${width}.png`), fullPage: true })
  })

  test(`#151: ficha desde mapa, URL directa, recarga, Atrás y Adelante (${width}px)`, async ({ page }, info) => {
    const f = fixtures.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mapa')
    await page.getByRole('searchbox').first().fill(f.centro.nombre)
    await page.locator('.mapa-card').filter({ hasText: f.centro.nombre }).getByRole('button', { name: /Ver detalles/ }).click()
    await expect(page).toHaveURL(new RegExp(`/centro/${f.centro.id_clinica}$`))
    await page.reload()
    await expect(page.getByRole('heading', { name: f.centro.nombre, exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Volver al mapa', exact: true }).click()
    await expect(page).toHaveURL(/\/mapa$/)
    await page.goBack()
    await expect(page.getByRole('heading', { name: f.centro.nombre, exact: true })).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(/\/mapa$/)
    await page.goto(`/centro/${f.centro.id_clinica}`)
    await expect(page.getByRole('heading', { name: f.centro.nombre, exact: true })).toBeVisible()
    await page.goto(`/centro/${f.centro.codigo_referencia}`)
    await expect(page.getByRole('heading', { name: f.centro.nombre, exact: true })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/centro/${f.centro.codigo_referencia}$`))
    await page.getByRole('button', { name: 'Agendar cita', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/agendar-cita\\?centro=${f.centro.id_clinica}$`))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Centro o unidad de salud', exact: true })).toContainText(f.centro.nombre)
    await page.goto('/directorio')
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Encuentra un centro de atención.', exact: true })).toBeVisible()
  })
}

for (const cambio of ['ocupado', 'bloqueado', 'servicio retirado', 'clínica suspendida', 'fecha pasada']) {
  test(`#151: recupera datos válidos y rechaza el cupo ${cambio}`, async ({ page }, info) => {
    const f = fixtures.get(info.testId)
    await datos(page, f); await elegir(page, f); await revisar(page)
    if (cambio === 'ocupado') {
      const otro = await prepararResumen(pool)
      try {
        const r = await page.request.post('/api/citas', { headers: { Authorization: `Bearer ${otro.sesion.token}` },
          data: { id_espacio: f.its.espacio.id_espacio, nombre: 'Lucía', apellidos: 'Pérez García', telefono: '+529511234567' } })
        expect(r.status()).toBe(201)
        await page.reload()
        await expect(page.getByText(/El horario guardado ya no está disponible/)).toBeVisible()
      } finally { await otro.limpiar() }
    } else {
      if (cambio === 'bloqueado') await pool.query('UPDATE espacios_disponibles SET habilitado=FALSE WHERE id_espacio=$1', [f.its.espacio.id_espacio])
      if (cambio === 'servicio retirado') await pool.query('UPDATE clinicas_servicios SET activo=FALSE WHERE id_clinica_servicio=$1', [f.its.id_clinica_servicio])
      if (cambio === 'clínica suspendida') await pool.query("UPDATE clinicas SET estado_publicacion='suspendida' WHERE id_clinica=$1", [f.centro.id_clinica])
      if (cambio === 'fecha pasada') await pool.query("UPDATE espacios_disponibles SET fecha_hora_inicio=now()-INTERVAL '1 day' WHERE id_espacio=$1", [f.its.espacio.id_espacio])
      await page.reload()
      await expect(page.getByText(cambio === 'clínica suspendida' ? /La clínica del borrador ya no está disponible/ : /El horario guardado ya no está disponible/)).toBeVisible()
    }
    await expect(page.getByRole('button', { name: 'Confirmar cita', exact: true })).toHaveCount(0)
    if (cambio !== 'clínica suspendida') await page.getByRole('button', { name: 'Volver a tus datos', exact: true }).click()
    await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Mariana')
  })
}

test('#151: pérdida de respuesta tras COMMIT, recarga y reintento recuperan el mismo UUID', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await datos(page, f); await elegir(page, f); await revisar(page)
  let citaGuardada, solicitud
  await page.route('**/api/citas', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    solicitud = route.request().postDataJSON()
    const respuesta = await route.fetch()
    expect(respuesta.status()).toBe(201)
    citaGuardada = (await respuesta.json()).cita
    await route.abort('connectionfailed')
  })
  await page.route('**/api/citas/operaciones/*', route => route.abort('connectionfailed'))
  await confirmar(page)
  await expect(page.getByRole('region', { name: 'Recuperación de reserva' })).toBeVisible()
  await expect.poll(() => Boolean(citaGuardada)).toBe(true)
  expect((await registro(page)).tipo).toBe('pendiente')
  await page.unroute('**/api/citas/operaciones/*')
  await page.unroute('**/api/citas')
  await page.reload()
  await expect(page.locator('.agendar-referencia')).toHaveText(citaGuardada.codigo_referencia)
  const repetidas = await Promise.all([1, 2, 3].map(() => page.request.post('/api/citas', {
    headers: { Authorization: `Bearer ${f.sesion.token}` }, data: solicitud,
  })))
  for (const r of repetidas) {
    expect(r.status()).toBe(200)
    expect((await r.json()).cita.id_cita).toBe(citaGuardada.id_cita)
  }
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(1)
})

test('#151: caducidad, cambio de sesión/cuenta y cierre de sesión eliminan el borrador', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await datos(page, f)
  await expect.poll(async () => (await registro(page))?.datos?.nombres).toBe('Mariana')
  await page.evaluate(({ clave, ttl }) => {
    const datos = JSON.parse(sessionStorage.getItem(clave))
    datos.creado = Date.now() - ttl - 1000; datos.expira = Date.now() - 1000
    sessionStorage.setItem(clave, JSON.stringify(datos))
  }, { clave: CLAVE_AGENDA, ttl: DURACION_BORRADOR_MS })
  await page.reload()
  await expect(page.getByLabel('Nombre(s) *', { exact: true })).not.toHaveValue('Mariana')
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
  const otro = await prepararResumen(pool)
  try {
    await page.evaluate(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), sesionUsuario(otro))
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Nombre previo')
    await page.reload()
    await expect(page.getByLabel('Nombre(s) *', { exact: true })).toHaveValue('Nombre previo')
    await expect(page.getByRole('button', { name: 'Centro o unidad de salud', exact: true })).toContainText('Selecciona un establecimiento')
    await page.getByRole('button', { name: 'Salir', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Sí, salir', exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
    expect(await registro(page)).toBeNull()
  } finally { await otro.limpiar() }
})

test('#151: verificación lenta o temporalmente fallida no redirige una ficha válida', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  let liberar
  const pausa = new Promise(resolve => { liberar = resolve })
  await page.route('**/api/auth/perfil', async route => { await pausa; await route.continue() })
  await page.goto(`/centro/${f.centro.id_clinica}`)
  await expect(page.getByText('Verificando tu sesión…', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/centro/${f.centro.id_clinica}$`))
  liberar()
  await expect(page.getByRole('heading', { name: f.centro.nombre, exact: true })).toBeVisible()
  await page.unroute('**/api/auth/perfil')
  await page.route('**/api/auth/perfil', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Fallo temporal sintético"}' }))
  await page.reload()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/centro/${f.centro.id_clinica}$`))
  await page.unroute('**/api/auth/perfil')
  await page.getByRole('button', { name: 'Reintentar', exact: true }).click()
  await expect(page.getByRole('heading', { name: f.centro.nombre, exact: true })).toBeVisible()
})

test('#151/#158: URL directa respeta sesión, rol y aprobación comprobada, no el estado local', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  const contexto = await page.context().browser().newContext({ baseURL: 'http://127.0.0.1:5179' })
  const visitante = await contexto.newPage()
  try {
    await visitante.goto(`/centro/${f.centro.id_clinica}`)
    await expect(visitante).toHaveURL(/\/login$/)
    await visitante.goto('/agendar-cita')
    await expect(visitante).toHaveURL(/\/login$/)
  } finally { await contexto.close() }
  await page.goto('/admin/citas')
  await expect(page).toHaveURL(/\/inicio$/)
  await pool.query("UPDATE clinicas SET estado_publicacion='pendiente' WHERE id_clinica=$1", [f.centro.id_clinica])
  await page.evaluate(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), {
    tipo: 'clinica', cuenta: { id: f.centro.id_clinica, estado_publicacion: 'aprobada' },
    token: f.centro.sesion.token, iniciada_en: Date.now(), politica: f.centro.sesion.sesion_politica,
  })
  for (const ruta of ['/mi-perfil', '/mi-clinica/agenda', '/mi-clinica/citas', '/mapa']) {
    await page.goto(ruta)
    await expect(page).toHaveURL(/\/mi-clinica$/)
  }
})

test('#151: sin almacenamiento temporal no se envía una operación que no se podría recuperar', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.addInitScript(claveAgenda => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (clave, valor) {
      if (clave === claveAgenda) throw new DOMException('Denegado', 'QuotaExceededError')
      return original.call(this, clave, valor)
    }
  }, CLAVE_AGENDA)
  await datos(page, f); await elegir(page, f); await revisar(page); await confirmar(page)
  await expect(page.getByRole('alert').filter({ hasText: 'No pudimos guardar la operación' })).toBeVisible()
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(0)
})

test('#151: fallo al guardar el recibo no conserva el borrador personal ni oculta la reserva real', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.addInitScript(claveAgenda => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (clave, valor) {
      if (clave === claveAgenda && JSON.parse(valor).tipo === 'confirmada')
        throw new DOMException('Denegado', 'QuotaExceededError')
      return original.call(this, clave, valor)
    }
  }, CLAVE_AGENDA)
  await datos(page, f); await elegir(page, f); await revisar(page); await confirmar(page)
  await expect(page.locator('.agendar-referencia')).toBeVisible()
  expect(await registro(page)).toBeNull()
  await expect(page.getByText(/No pudimos conservar el recibo temporal/)).toBeVisible()
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(1)
})

test('#151: Agendar otra cita inicia una operación legítima nueva, no reutiliza el recibo anterior', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await datos(page, f); await elegir(page, f); await revisar(page); await confirmar(page)
  await expect(page.locator('.agendar-referencia')).toBeVisible()
  const primera = await registro(page)
  await page.getByRole('button', { name: 'Agendar otra cita', exact: true }).click()
  await page.getByRole('button', { name: 'Elegir fecha y hora', exact: true }).click()
  await page.getByRole('button', { name: /Servicio solicitado en/ }).click()
  await page.getByRole('option', { name: `${f.its.nombre} (ITS)`, exact: true }).click()
  await page.getByRole('radio', { name: '17:00 h', exact: true }).click()
  await revisar(page); await confirmar(page)
  await expect(page.locator('.agendar-referencia')).toBeVisible()
  expect((await registro(page)).operacion).not.toBe(primera.operacion)
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(2)
})

test('#151/#149: recuperar una reserva cancelada conserva su UUID y no la presenta como confirmada', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await datos(page, f); await elegir(page, f); await revisar(page); await confirmar(page)
  await expect(page.locator('.agendar-referencia')).toBeVisible()
  const id = await page.locator('.agendar-referencia').textContent()
  const cancelada = await page.request.patch(`/api/citas/${id}/cancelar`, { headers: { Authorization: `Bearer ${f.sesion.token}` } })
  expect(cancelada.status()).toBe(200)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Recuperamos tu cita registrada.', exact: true })).toBeVisible()
  await expect(page.locator('.agendar-referencia')).toHaveText(id)
  await expect(page.locator('.agendar-confirmed-banner')).toContainText('Cancelada')
  await expect(page.getByRole('heading', { name: 'Tu cita ha sido confirmada.', exact: true })).toHaveCount(0)
})
