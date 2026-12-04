import { test, expect } from './fixturesAgenda.mjs'
import { createRequire } from 'node:module'

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD desechable de agenda.')
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const { prepararResumen } = require('../../backend/tests/fixtures/resumenCitas.cjs')
const pool = new Pool()
const fixtures = new Map()
test.afterAll(() => pool.end())
test.beforeEach(async ({ page }, info) => {
  const f = await prepararResumen(pool)
  fixtures.set(info.testId, f)
  await page.addInitScript(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), {
    tipo: 'usuario', cuenta: { id: f.usuario.id_usuario, correo: f.usuario.correo,
      nombre: f.usuario.nombre, apellidos: f.usuario.apellidos, telefono: f.usuario.telefono },
    token: f.sesion.token, iniciada_en: Date.now(), politica: f.sesion.sesion_politica,
  })
})
test.afterEach(async ({ page }, info) => {
  await page.close()
  await fixtures.get(info.testId)?.limpiar()
  fixtures.delete(info.testId)
})

const requisitos = page => page.locator('.agendar-requisitos')
async function centro(page, f, c = f.centro) {
  await page.getByRole('button', { name: 'Centro o unidad de salud', exact: true }).click()
  await page.getByRole('option', { name: new RegExp(c.nombre) }).click()
}
async function datos(page, f) {
  await page.goto('/agendar-cita')
  await centro(page, f)
  await page.getByLabel('Nombre(s) *', { exact: true }).fill('  Mariana  ')
  await page.getByLabel('Apellidos *', { exact: true }).fill('  López Ruiz  ')
  await page.getByLabel('Teléfono de México (+52) *', { exact: true }).fill('9511234567')
  await expect(requisitos(page)).toHaveText('Selecciona un servicio para consultar sus requisitos.')
  await page.getByRole('button', { name: 'Elegir fecha y hora', exact: true }).click()
}
async function servicio(page, s) {
  await page.getByRole('button', { name: /Servicio solicitado en/ }).click()
  await page.getByRole('option', { name: `${s.nombre} (${s.categoria})`, exact: true }).click()
}
async function seleccionarHora(page, hora = '09:00') {
  await page.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true })
    .getByRole('radio', { name: `${hora} h`, exact: true }).click()
}
const sinDatos = 'Requisitos no registrados para este servicio; confirma con el centro.'

for (const width of [1280, 390]) {
  for (const complementario of [false, true]) {
    test(`#150: flujo completo, cambios de servicio y resumen persistido (${width}px, ${complementario ? 'complementario' : 'habitual'})`, async ({ page }, info) => {
      const f = fixtures.get(info.testId)
      await page.setViewportSize({ width, height: 900 })
      const urls = []
      page.on('request', r => urls.push(r.url()))
      await datos(page, f)
      await expect(requisitos(page)).toHaveText('Selecciona un servicio para consultar sus requisitos.')
      await expect(page.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true }).getByRole('radio')).toHaveCount(0)
      await servicio(page, f.its)
      await expect(requisitos(page)).toHaveText(f.its.requisitos)
      await servicio(page, f.ile)
      await expect(requisitos(page)).toHaveText(f.ile.requisitos)
      await servicio(page, f.sin)
      await expect(requisitos(page)).toHaveText(sinDatos)
      await servicio(page, f.its)
      await seleccionarHora(page, complementario ? '17:00' : '09:00')
      // El directorio ya estaba cargado: el resumen debe releer lo publicado.
      const direccion = 'Dirección publicada actualizada 456, Oaxaca'
      const indicaciones = 'Indicaciones ITS vigentes al revisar\nSegunda línea'
      await pool.query('UPDATE clinicas SET direccion=$1 WHERE id_clinica=$2', [direccion, f.centro.id_clinica])
      await pool.query('UPDATE clinicas_servicios SET requisitos=$1 WHERE id_clinica_servicio=$2', [indicaciones, f.its.id_clinica_servicio])
      await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
      const resumen = page.locator('.agendar-confirm-summary-stack')
      await expect(resumen).toContainText('Mariana López Ruiz')
      await expect(resumen).toContainText(f.centro.nombre)
      await expect(resumen).toContainText(f.its.nombre)
      await expect(resumen).toContainText(direccion)
      await expect(resumen).toContainText(`${complementario ? '17:00' : '09:00'} h (hora de Oaxaca)`)
      await expect(requisitos(page)).toHaveText(indicaciones)
      await expect(page.locator('.agendar-folio')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`previa-${width}-${complementario}.png`), fullPage: true })
      // Cambios posteriores se muestran desde la reserva real, no el borrador.
      const requisitosGuardados = 'Indicaciones ITS publicadas al reservar'
      await pool.query('UPDATE clinicas_servicios SET requisitos=$1 WHERE id_clinica_servicio=$2', [requisitosGuardados, f.its.id_clinica_servicio])
      await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
      const respuesta = page.waitForResponse(r => new URL(r.url()).pathname === '/api/citas' && r.request().method() === 'POST')
      await page.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
      const r = await respuesta
      expect(r.status()).toBe(201)
      const { cita } = await r.json()
      await expect(page.getByRole('heading', { name: 'Tu cita ha sido confirmada.', exact: true })).toBeVisible()
      await expect(requisitos(page)).toHaveText(cita.requisitos)
      expect(cita.requisitos).toBe(requisitosGuardados)
      expect(cita.paciente_nombre).toBe('Mariana')
      expect(cita.paciente_apellidos).toBe('López Ruiz')
      expect(cita.es_complementario).toBe(complementario)
      const esperado = complementario ? f.complementario : f.its.espacio
      expect(cita.fecha_hora_inicio).toBe(esperado.fecha_hora_inicio.toISOString())
      await expect(page.locator('.agendar-referencia')).toHaveText(cita.codigo_referencia)
      expect(cita.codigo_referencia).toMatch(/^CIT-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.screenshot({ path: info.outputPath(`exito-${width}-${complementario}.png`), fullPage: true })
      const otra = complementario ? f.its.espacio : f.complementario
      const segunda = await page.request.post('/api/citas', {
        headers: { Authorization: `Bearer ${f.sesion.token}` },
        data: { id_espacio: otra.id_espacio, nombre: 'Lucía', apellidos: 'Pérez García', telefono: '+529511234567' },
      })
      expect(segunda.status()).toBe(201)
      await page.getByRole('link', { name: 'Consultar Mis citas', exact: true }).click()
      const tarjeta = page.locator('article.citas-tarjeta').filter({ has: page.getByTitle(cita.id_cita, { exact: true }) })
      await expect(tarjeta).toContainText(cita.codigo_referencia)
      await tarjeta.getByRole('button', { name: 'Ver detalles', exact: true }).click()
      const detalle = page.getByRole('dialog')
      for (const texto of [cita.id_cita, 'Mariana López Ruiz', cita.nombre_clinica, cita.nombre_servicio,
        cita.direccion_clinica, cita.requisitos]) await expect(detalle).toContainText(texto)
      const propio = await page.request.get(`/api/citas/${cita.id_cita}`, { headers: { Authorization: `Bearer ${f.sesion.token}` } })
      expect((await propio.json()).cita).toEqual(cita)
      for (const url of urls) {
        const texto = decodeURIComponent(url)
        expect(texto).not.toContain(f.usuario.correo)
        expect(texto).not.toContain('Mariana')
        expect(texto).not.toContain('López')
        expect(texto).not.toContain('9511234567')
      }
    })
  }
}

test('#150: cambiar de clínica descarta servicio e indicaciones, incluso con una respuesta anterior tardía', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  let liberar, avisar
  const retraso = new Promise(resolve => { liberar = resolve })
  const iniciada = new Promise(resolve => { avisar = resolve })
  await page.route(`**/api/clinicas/${f.centro.id_clinica}/espacios?*`, async route => {
    const respuesta = await route.fetch()
    avisar()
    await retraso
    await route.fulfill({ response: respuesta })
  })
  await page.goto('/agendar-cita')
  await centro(page, f)
  await iniciada
  await centro(page, f, f.ajena)
  await expect(page.locator('.agendar-sidebar-center-name')).toHaveText(f.ajena.nombre)
  liberar()
  await expect(requisitos(page)).toHaveText('Selecciona un servicio para consultar sus requisitos.')
  await page.getByRole('button', { name: '2. Fecha y hora', exact: true }).click()
  await expect(page.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true }).getByRole('radio')).toHaveCount(0)
  await expect(requisitos(page)).toHaveText('Selecciona un servicio para consultar sus requisitos.')
  await servicio(page, f.its)
  await expect(requisitos(page)).toHaveText('REQUISITOS AJENOS')
  await page.getByRole('button', { name: 'Volver a tus datos', exact: true }).click()
  await centro(page, f)
  await expect(requisitos(page)).toHaveText('Selecciona un servicio para consultar sus requisitos.')
  await page.getByRole('button', { name: 'Elegir fecha y hora', exact: true }).click()
  await servicio(page, f.its)
  await expect(requisitos(page)).toHaveText(f.its.requisitos)
})

test('#150: sin requisitos se confirma sin inventarlos; texto registrado se trata como texto, no HTML', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.setViewportSize({ width: 390, height: 844 })
  const literal = '<img src=x onerror="alert(1)">\n' + 'Indicación registrada. '.repeat(65)
  await pool.query('UPDATE clinicas_servicios SET requisitos=$1 WHERE id_clinica_servicio=$2', [literal, f.its.id_clinica_servicio])
  await datos(page, f)
  await servicio(page, f.its)
  await expect(requisitos(page)).toHaveText(literal)
  await expect(requisitos(page).locator('img')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await seleccionarHora(page)
  await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita', exact: true })).toBeEnabled()
  await page.getByRole('dialog').getByRole('button', { name: 'Revisar de nuevo', exact: true }).click()
  await page.getByRole('button', { name: 'Cambiar fecha u hora', exact: true }).click()
  await servicio(page, f.sin)
  await seleccionarHora(page)
  await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
  await expect(requisitos(page)).toHaveText(sinDatos)
  await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Tu cita ha sido confirmada.', exact: true })).toBeVisible()
  await expect(requisitos(page)).toHaveText(sinDatos)
})

test('#150: una reserva rechazada no presenta éxito ni una referencia ficticia', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await datos(page, f)
  await servicio(page, f.its)
  await seleccionarHora(page)
  await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
  await pool.query('UPDATE espacios_disponibles SET habilitado=FALSE WHERE id_espacio=$1', [f.its.espacio.id_espacio])
  await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('disponible')
  await expect(page.locator('.agendar-folio')).toHaveCount(0)
  expect((await pool.query('SELECT count(*)::int n FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])).rows[0].n).toBe(0)
})

test('#150: si falla el autocompletado local la reserva guardada sigue mostrando su confirmación', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (clave, valor) {
      if (clave.startsWith('puntoax-perfil-datos:')) throw new DOMException('Sin espacio local', 'QuotaExceededError')
      return original.call(this, clave, valor)
    }
  })
  await datos(page, f)
  await servicio(page, f.its)
  await seleccionarHora(page)
  await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
  await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Tu cita ha sido confirmada.', exact: true })).toBeVisible()
  const { rows: [cita] } = await pool.query('SELECT id_cita,codigo_referencia FROM citas WHERE id_usuario=$1', [f.usuario.id_usuario])
  await expect(page.locator('.agendar-referencia')).toHaveText(cita.codigo_referencia)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
