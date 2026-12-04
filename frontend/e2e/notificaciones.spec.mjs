import { test, expect } from './fixturesAgenda.mjs'
import { createRequire } from 'node:module'
if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.')
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const bcrypt = require('../../backend/node_modules/bcryptjs')
const { prepararNotificaciones, agregarRecordatorios, agregarResoluciones } = require('../../backend/tests/fixtures/notificaciones.cjs')
const pool = new Pool()
const fixtures = new Map()
const sesionLocal = (f, rol = 'usuario', login) => ({
  tipo: rol,
  cuenta: rol === 'usuario'
    ? { id: f.usuario.id_usuario, correo: f.usuario.correo, nombre: 'Paciente sintético' }
    : { id: f.centro.id_clinica, nombre: f.centro.nombre, estado_publicacion: 'aprobada' },
  token: (login || (rol === 'usuario' ? f.sesion : f.centro.sesion)).token,
  iniciada_en: Date.now(), politica: (login || (rol === 'usuario' ? f.sesion : f.centro.sesion)).sesion_politica,
})
const campana = page => page.locator('.notif-bell-btn')
const panel = page => page.locator('.notif-dropdown')
const badge = page => page.locator('.notif-badge')
const enfocar = page => page.evaluate(() => window.dispatchEvent(new Event('focus')))
async function abrir(page) {
  await campana(page).click()
  await expect(panel(page).locator('.notif-list')).toBeVisible()
}
async function cerrar(page) {
  await panel(page).getByRole('button', { name: 'Cerrar notificaciones', exact: true }).click()
}
async function iniciar(page, f, rol = 'usuario') {
  await page.addInitScript(s => {
    if (!localStorage.getItem('puntoax-sesion-compartida')) {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      localStorage.setItem('puntoax-sesion-compartida', '1')
    }
  }, sesionLocal(f, rol))
  await page.goto(rol === 'usuario' ? '/mis-citas' : '/panel-clinica')
  await expect(badge(page)).toHaveText('9')
}
test.afterAll(() => pool.end())
test.afterEach(async ({ page }, info) => {
  await page.close()
  await fixtures.get(info.testId)?.limpiar()
  fixtures.delete(info.testId)
})
async function preparar(info, rol = 'usuario') {
  const f = await prepararNotificaciones(pool, rol)
  fixtures.set(info.testId, f)
  return f
}

for (const rol of ['usuario', 'clinica']) {
  for (const width of [1280, 390]) {
    test(`#152: nueve avisos, abrir, conservar contenido, reabrir y recargar (${rol}, ${width}px)`, async ({ page }, info) => {
      const f = await preparar(info, rol)
      await page.setViewportSize({ width, height: 844 })
      await iniciar(page, f, rol)
      const cargada = page.waitForResponse(r => r.url().endsWith('/api/notificaciones/vistas') && r.status() === 200)
      await abrir(page)
      await cargada
      await expect(badge(page)).toHaveCount(0)
      await expect(panel(page).getByRole('listitem')).toHaveCount(9)
      const textos = await panel(page).getByRole('listitem').allTextContents()
      const caja = await panel(page).boundingBox()
      expect(caja.x).toBeGreaterThanOrEqual(0)
      expect(caja.x + caja.width).toBeLessThanOrEqual(width + 1)
      await page.screenshot({ path: info.outputPath(`campana-${rol}-${width}.png`) })
      await cerrar(page)
      await abrir(page)
      await expect(badge(page)).toHaveCount(0)
      expect(await panel(page).getByRole('listitem').allTextContents()).toEqual(textos)
      await page.reload()
      await expect(campana(page)).toBeVisible()
      await abrir(page)
      await expect(badge(page)).toHaveCount(0)
      await expect(panel(page).getByRole('listitem')).toHaveCount(9)
      await cerrar(page)
      if (rol === 'usuario') await agregarRecordatorios(pool, f, 1, 50)
      else await agregarResoluciones(pool, f, 1)
      await enfocar(page)
      await expect(badge(page)).toHaveText('1')
      await abrir(page)
      await expect(badge(page)).toHaveCount(0)
      await expect(panel(page).getByRole('listitem')).toHaveCount(10)
      const enlace = panel(page).getByRole('link', {
        name: rol === 'usuario' ? 'Ver todas mis citas' : 'Ver historial en Mis solicitudes',
      })
      await enlace.click()
      await expect(page).toHaveURL(rol === 'usuario' ? /\/mis-citas$/ : /\/panel-clinica\?vista=solicitudes$/)
    })
  }

  test(`#152: una página parcial no reconoce las otras seis notificaciones (${rol})`, async ({ page }, info) => {
    const f = await preparar(info, rol)
    await iniciar(page, f, rol)
    const ruta = rol === 'usuario' ? '**/api/citas' : '**/api/clinicas/mi-ficha/solicitudes'
    await page.route(ruta, async route => {
      const response = await route.fetch()
      const body = await response.json()
      const clave = rol === 'usuario' ? 'citas' : 'solicitudes'
      body[clave] = body[clave].slice(0, 3)
      await route.fulfill({ response, json: body })
    })
    await abrir(page)
    await expect(panel(page).getByRole('listitem')).toHaveCount(3)
    await expect(badge(page)).toHaveText('6')
    await cerrar(page)
    await page.unrouteAll({ behavior: 'wait' })
    await abrir(page)
    await expect(panel(page).getByRole('listitem')).toHaveCount(9)
    await expect(badge(page)).toHaveCount(0)
  })

  test(`#152: carga fallida conserva nueve pendientes sin enviar reconocimientos (${rol})`, async ({ page }, info) => {
    const f = await preparar(info, rol)
    await iniciar(page, f, rol)
    const ruta = rol === 'usuario' ? '**/api/citas' : '**/api/clinicas/mi-ficha/solicitudes'
    const escrituras = []
    page.on('request', r => { if (r.url().endsWith('/api/notificaciones/vistas')) escrituras.push(r) })
    await page.route(ruta, route => route.abort('failed'))
    await campana(page).click()
    await expect(panel(page).getByRole('alert')).toContainText('No se pudieron consultar')
    await expect(badge(page)).toHaveText('9')
    expect(escrituras).toHaveLength(0)
    await cerrar(page)
    await page.unrouteAll({ behavior: 'wait' })
    await abrir(page)
    await expect(badge(page)).toHaveCount(0)
  })

  test(`#152: actualización fallida mantiene contenido y contador, y permite reintentar (${rol})`, async ({ page }, info) => {
    const f = await preparar(info, rol)
    await iniciar(page, f, rol)
    await page.route('**/api/notificaciones/vistas', route => route.fulfill({
      status: 503, json: { error: 'Fallo sintético de actualización' },
    }))
    await abrir(page)
    await expect(panel(page).getByRole('alert')).toContainText('No se pudo confirmar')
    await expect(panel(page).getByRole('listitem')).toHaveCount(9)
    await expect(badge(page)).toHaveText('9')
    await page.unrouteAll({ behavior: 'wait' })
    await panel(page).getByRole('button', { name: 'Reintentar actualización' }).click()
    await expect(badge(page)).toHaveCount(0)
    await expect(panel(page).getByRole('listitem')).toHaveCount(9)
  })
}

test('#152: aviso nuevo durante el reconocimiento queda pendiente y no se añade al lote mostrado', async ({ page }, info) => {
  const f = await preparar(info)
  await iniciar(page, f)
  let liberar, recibido
  const espera = new Promise(resolve => { liberar = resolve })
  const captura = new Promise(resolve => { recibido = resolve })
  let lote
  await page.route('**/api/notificaciones/vistas', async route => {
    lote = route.request().postDataJSON().avisos
    recibido()
    await espera
    await route.continue()
  })
  await abrir(page)
  await captura
  const [nueva] = await agregarRecordatorios(pool, f, 1, 50)
  expect(lote).toHaveLength(9)
  expect(lote.some(a => a.id === nueva.id_cita)).toBe(false)
  liberar()
  await expect(badge(page)).toHaveText('1')
  await expect(panel(page).getByRole('listitem')).toHaveCount(9)
  await cerrar(page)
  await page.unrouteAll({ behavior: 'wait' })
  await abrir(page)
  await expect(panel(page).getByRole('listitem')).toHaveCount(10)
  await expect(badge(page)).toHaveCount(0)
})

test('#152: dos pestañas sincronizan el contador y los reconocimientos simultáneos', async ({ page, context }, info) => {
  const f = await preparar(info)
  await iniciar(page, f)
  const otra = await context.newPage()
  try {
    await otra.goto('/mis-citas')
    await expect(badge(otra)).toHaveText('9')
    await abrir(page)
    await expect(badge(page)).toHaveCount(0)
    // BroadcastChannel actualiza una pestaña sin recarga ni interacción con su panel.
    await expect(badge(otra)).toHaveCount(0)
    await agregarRecordatorios(pool, f, 1, 50)
    await Promise.all([enfocar(page), enfocar(otra)])
    await expect(badge(otra)).toHaveText('1')
    await cerrar(page)
    await Promise.all([abrir(page), abrir(otra)])
    await expect(badge(page)).toHaveCount(0)
    await expect(badge(otra)).toHaveCount(0)
    await expect(panel(otra).getByRole('listitem')).toHaveCount(10)
  } finally { await otra.close() }
})

test('#152: cierre y nuevo inicio de sesión conservan el reconocimiento en el servidor', async ({ page }, info) => {
  const f = await preparar(info)
  const password = 'PasswordSintetico152!'
  await pool.query('UPDATE usuarios SET password_hash=$1 WHERE id_usuario=$2', [await bcrypt.hash(password, 4), f.usuario.id_usuario])
  await iniciar(page, f)
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
  await cerrar(page)
  await page.getByRole('button', { name: 'Salir', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, salir', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  const login = await page.request.post('/api/auth/login-usuario', { data: { correo: f.usuario.correo, password } })
  expect(login.status()).toBe(200)
  const nueva = sesionLocal(f, 'usuario', await login.json())
  await page.evaluate(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), nueva)
  await page.goto('/mis-citas')
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
  await expect(panel(page).getByRole('listitem')).toHaveCount(9)
})

test('#152/#146: cancelación posterior tiene contador propio y conserva su enlace de disponibilidad', async ({ page }, info) => {
  const f = await preparar(info)
  await iniciar(page, f)
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
  await cerrar(page)
  const cita = f.avisos[0]
  const cancelada = await page.request.patch(`/api/citas/${cita.id_cita}/estado`, {
    headers: { Authorization: `Bearer ${f.centro.sesion.token}` }, data: { estado: 'cancelada' },
  })
  expect(cancelada.status()).toBe(200)
  await enfocar(page)
  await expect(badge(page)).toHaveText('1')
  await abrir(page)
  const aviso = panel(page).getByRole('listitem').filter({ hasText: 'Cancelada por la clínica' })
  await expect(aviso).toHaveCount(1)
  await expect(badge(page)).toHaveCount(0)
  await aviso.getByRole('link', { name: 'Consultar otra disponibilidad' }).click()
  await expect(page).toHaveURL(/\/agendar-cita$/)
  expect((await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [cita.id_cita])).rows[0].estado).toBe('cancelada')
})

test('#152: una consulta del contador antigua no restaura nueve después del reconocimiento', async ({ page }, info) => {
  const f = await preparar(info)
  await iniciar(page, f)
  let liberar, recibido
  const espera = new Promise(resolve => { liberar = resolve })
  const captura = new Promise(resolve => { recibido = resolve })
  await page.route('**/api/notificaciones/pendientes', async route => {
    const response = await route.fetch()
    recibido()
    await espera
    await route.fulfill({ response })
  })
  await enfocar(page)
  await captura
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
  liberar()
  await page.unrouteAll({ behavior: 'wait' })
  await expect(badge(page)).toHaveCount(0)
})

test('#152: las señales periódicas detectan nuevas notificaciones sin recargar la página', async ({ page }, info) => {
  const f = await preparar(info)
  await page.clock.install()
  await iniciar(page, f)
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
  await cerrar(page)
  await agregarRecordatorios(pool, f, 1, 50)
  await page.clock.runFor(30001)
  await expect(badge(page)).toHaveText('1')
})

test('#152: perder la conexión al reconocer no oculta los avisos ni rebaja el contador', async ({ page }, info) => {
  const f = await preparar(info)
  await iniciar(page, f)
  await page.route('**/api/notificaciones/vistas', route => route.abort('failed'))
  await abrir(page)
  await expect(panel(page).getByRole('alert')).toContainText('No se pudo confirmar')
  await expect(badge(page)).toHaveText('9')
  await expect(panel(page).getByRole('listitem')).toHaveCount(9)
  await cerrar(page)
  await page.unrouteAll({ behavior: 'wait' })
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
})

test('#152: un cambio de cuenta descarta una respuesta antigua del contador', async ({ page }, info) => {
  const f = await preparar(info)
  const otra = await prepararNotificaciones(pool)
  try {
    await iniciar(page, f)
    await abrir(page)
    await expect(badge(page)).toHaveCount(0)
    await cerrar(page)
    let liberar, recibido
    const espera = new Promise(resolve => { liberar = resolve })
    const captura = new Promise(resolve => { recibido = resolve })
    await page.route('**/api/notificaciones/pendientes', async route => {
      if (route.request().headers().authorization !== `Bearer ${f.sesion.token}`) {
        await route.continue()
        return
      }
      const response = await route.fetch()
      recibido()
      await espera
      await route.fulfill({ response })
    })
    await enfocar(page)
    await captura
    await page.evaluate(s => {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      window.dispatchEvent(new StorageEvent('storage', { key: 'puntoax-sesion' }))
    }, sesionLocal(otra))
    await expect(badge(page)).toHaveText('9')
    liberar()
    await page.unrouteAll({ behavior: 'wait' })
    await expect(badge(page)).toHaveText('9')
    await abrir(page)
    await expect(badge(page)).toHaveCount(0)
    expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1 AND recordatorio_visto_para IS NOT NULL',
      [otra.usuario.id_usuario])).rows[0].n).toBe(9)
  } finally { await otra.limpiar() }
})

test('#152: el enlace individual de una resolución mantiene su destino y no altera el dictamen', async ({ page }, info) => {
  const f = await preparar(info, 'clinica')
  await iniciar(page, f, 'clinica')
  await abrir(page)
  await expect(badge(page)).toHaveCount(0)
  const enlace = panel(page).getByRole('listitem').first().getByRole('link')
  const destino = await enlace.getAttribute('href')
  expect(destino).toMatch(/^\/panel-clinica\?vista=solicitudes&solicitud=/)
  await enlace.click()
  await expect(page).toHaveURL(new RegExp(`${destino.replace('?', '\\?')}$`))
  expect((await pool.query(`SELECT count(*)::int n FROM solicitudes_clinicas
    WHERE id_clinica=$1 AND estado IN ('aprobada','rechazada')`, [f.centro.id_clinica])).rows[0].n).toBe(9)
})
