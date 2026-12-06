import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo la base aislada de agenda en 127.0.0.1:55491.')
}
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const bcrypt = require('../../backend/node_modules/bcryptjs')
const pool = new Pool()
const api = 'http://127.0.0.1:3109'
const cuentas = new Map()
let administrador
const campo = (page, categoria) => page.getByRole('textbox', { name: `Requisitos para acudir · ${categoria} (opcional)`, exact: true })

test.beforeAll(async () => {
  const correo = `revision-admin-${randomUUID()}@example.invalid`
  const password = `Revision!9${randomUUID()}`
  const hash = await bcrypt.hash(password, 4)
  const id = (await pool.query(`INSERT INTO administradores(nombre,correo,password_hash,correo_verificado_en)
    VALUES('Admin revisión navegador',$1,$2,now()) RETURNING id_administrador`, [correo, hash])).rows[0].id_administrador
  const r = await fetch(`${api}/api/auth/login-admin`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, password }),
  })
  expect(r.status).toBe(200)
  const b = await r.json()
  administrador = { id, token: b.token, tipo: 'administrador', cuenta: b.admin,
    iniciada_en: Date.now(), politica: b.sesion_politica }
})

test.beforeEach(async ({ page }, info) => {
  const correo = `requisitos-${randomUUID()}@example.invalid`
  const password = `Requisitos!9${randomUUID()}`
  const nombre = `Centro requisitos ${randomUUID().slice(0, 8)}`
  const estado = info.title.startsWith('postulación') ? 'borrador' : 'aprobada'
  const hash = await bcrypt.hash(password, 4)
  const id = (await pool.query(`INSERT INTO clinicas(nombre,correo_acceso,password_hash,
    correo_verificado_en,estado_publicacion,municipio_clave,telefono,correo_contacto,descripcion,direccion,ubicacion_geo)
    VALUES($1,$2,$3,now(),$4,'20067','+529511234567',$2,'Centro sintético sin atención real.',
    'Domicilio sintético',ST_SetSRID(ST_MakePoint(-96.7236,17.0654),4326)::geography) RETURNING id_clinica`,
  [nombre, correo, hash, estado])).rows[0].id_clinica
  cuentas.set(info.testId, { id, nombre })
  for (const categoria of ['ITS', 'ILE']) {
    await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio,detalle_servicio,requisitos,modalidad_atencion)
      SELECT $1,id_servicio,$2,$3,'de_pago' FROM servicios WHERE categoria=$4 AND activo LIMIT 1`,
    [id, `Atención ${categoria}`, estado === 'aprobada' ? `Requisitos ${categoria} previos` : null, categoria])
  }
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
    VALUES($1,1,'08:00','12:00')`, [id])
  const r = await fetch(`${api}/api/auth/login-clinica`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, password }),
  })
  expect(r.status).toBe(200)
  const b = await r.json()
  cuentas.set(info.testId, { ...cuentas.get(info.testId), token: b.token })
  await page.addInitScript(s => {
    localStorage.setItem('puntoax-sesion', JSON.stringify(s))
    localStorage.setItem('puntoax-sesion-compartida', '1')
  }, { tipo: 'clinica', cuenta: b.clinica, token: b.token, iniciada_en: Date.now(), politica: b.sesion_politica })
})
test.afterEach(async ({ page }, info) => {
  await page.close()
  const c = cuentas.get(info.testId)
  if (!c) return
  await pool.query("DELETE FROM sesiones_activas WHERE rol='clinica' AND cuenta_id=$1", [c.id])
  await pool.query('DELETE FROM clinicas_documentos WHERE id_clinica=$1', [c.id])
  await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [c.id])
  cuentas.delete(info.testId)
})
test.afterAll(async () => {
  if (administrador) {
    await pool.query("DELETE FROM sesiones_activas WHERE rol='administrador' AND cuenta_id=$1", [administrador.id])
    await pool.query('DELETE FROM administradores WHERE id_administrador=$1', [administrador.id])
  }
  await pool.end()
})

for (const width of [1280, 390]) {
  test(`postulación: captura y recarga requisitos de cada servicio (${width}px)`, async ({ page }, info) => {
    const c = cuentas.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mi-clinica', { waitUntil: 'domcontentloaded' })
    await expect(campo(page, 'ITS')).toHaveValue('')
    await campo(page, 'ITS').fill('Indicaciones confirmadas ITS.\nSegunda línea del centro.')
    await campo(page, 'ILE').fill('Indicaciones confirmadas ILE.')
    await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click()
    await expect(page.getByText('Borrador guardado correctamente. Puedes cerrar sesión y continuar después.', { exact: true })).toBeVisible()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(campo(page, 'ITS')).toHaveValue('Indicaciones confirmadas ITS.\nSegunda línea del centro.')
    await expect(campo(page, 'ILE')).toHaveValue('Indicaciones confirmadas ILE.')
    await expect(campo(page, 'ITS')).toHaveAttribute('maxlength', '2000')
    const datos = (await pool.query(`SELECT s.categoria,cs.requisitos FROM clinicas_servicios cs
      JOIN servicios s USING(id_servicio) WHERE cs.id_clinica=$1 ORDER BY s.categoria`, [c.id])).rows
    expect(datos.map(s => s.requisitos)).toEqual(['Indicaciones confirmadas ILE.', 'Indicaciones confirmadas ITS.\nSegunda línea del centro.'])
    await comprobarCamposMoviles(page, width)
    await page.locator('#ficha-servicios').scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`postulacion-${width}.png`) })
  })

  test(`aprobada: modificar y borrar requisitos solo después de revisión (${width}px)`, async ({ page, request }, info) => {
    const c = cuentas.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mi-clinica?vista=editar', { waitUntil: 'domcontentloaded' })
    await expect(campo(page, 'ITS')).toHaveValue('Requisitos ITS previos')
    await expect(campo(page, 'ILE')).toHaveValue('Requisitos ILE previos')
    const guardar = page.getByRole('button', { name: 'Guardar horarios', exact: true })
    await expect(guardar).toBeDisabled()
    await campo(page, 'ITS').fill('Indicaciones actualizadas ITS.\nConfirmar con el centro.')
    await expect(guardar).toBeDisabled()
    const id = await enviarRevision(page)
    await expect(campo(page, 'ITS')).toBeDisabled()
    expect((await requisitosGuardados(c.id)).ITS).toBe('Requisitos ITS previos')
    const res = await request.patch(`${api}/api/admin/solicitudes/${id}`, {
      headers: { Authorization: `Bearer ${administrador.token}` }, data: { decision: 'aprobar' },
    })
    expect(res.status()).toBe(200)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(campo(page, 'ITS')).toHaveValue('Indicaciones actualizadas ITS.\nConfirmar con el centro.')
    await expect(campo(page, 'ILE')).toHaveValue('Requisitos ILE previos')
    await comprobarCamposMoviles(page, width)
    await campo(page, 'ITS').scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`editar-${width}.png`) })
    await campo(page, 'ITS').fill('')
    const borrar = await enviarRevision(page)
    expect((await requisitosGuardados(c.id)).ITS).toBe('Indicaciones actualizadas ITS.\nConfirmar con el centro.')
    expect((await request.patch(`${api}/api/admin/solicitudes/${borrar}`, {
      headers: { Authorization: `Bearer ${administrador.token}` }, data: { decision: 'aprobar' },
    })).status()).toBe(200)
    const fila = (await pool.query(`SELECT cs.requisitos FROM clinicas_servicios cs JOIN servicios s USING(id_servicio)
      WHERE cs.id_clinica=$1 AND s.categoria='ITS'`, [c.id])).rows[0]
    expect(fila.requisitos).toBeNull()
    await page.goto(`/mapa?centro=${c.id}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: c.nombre, exact: true, level: 1 })).toBeVisible()
    const its = page.locator('.detalle-servicio-card').filter({ has: page.getByRole('heading', { name: 'Detección de ITS', exact: true }) })
    const ile = page.locator('.detalle-servicio-card').filter({ has: page.getByRole('heading', { name: 'Interrupción Legal del Embarazo (ILE)', exact: true }) })
    await expect(its).toContainText('No registrados; confirma con el centro.')
    await expect(ile).toContainText('Requisitos ILE previos')
  })
}

for (const width of [1280, 390, 320]) {
  test(`aprobada: leyendas distinguen revisión y guardado directo (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mi-clinica?vista=editar', { waitUntil: 'domcontentloaded' })
    const datos = page.getByRole('group', { name: 'Datos de la clínica que requieren revisión', exact: true })
    const servicios = page.getByRole('group', { name: 'Servicios específicos del centro', exact: true })
    const ubicacion = page.getByRole('group', { name: 'Ubicación geográfica del centro', exact: true })
    const fuentes = page.getByRole('region', { name: 'Fuentes de información', exact: true })
    const documentos = page.getByRole('region', { name: 'Documentos para revisión', exact: true })
    for (const bloque of [datos, servicios, ubicacion, fuentes, documentos]) {
      await expect(bloque.getByRole('note', { name: 'Requiere revisión', exact: true })).toBeVisible()
    }
    await expect(datos).toContainText('requieren aprobación si los modificas')
    await expect(servicios).toContainText('modalidad de atención')
    await expect(servicios.getByRole('combobox', { name: 'Modalidad de atención · ITS', exact: true })).toHaveValue('de_pago')
    await expect(ubicacion).toContainText('no publica el cambio')
    await expect(fuentes).toContainText('no se publicarán de inmediato')
    await expect(documentos).toContainText('Todos los archivos siguen siendo privados')
    await expect(page.getByRole('note', { name: 'Guardado directo · Sin revisión', exact: true })).toContainText('Los horarios no necesitan aprobación administrativa')
    await expect(page.getByText(/Los campos indicados como opcionales siguen siendo opcionales/)).toBeVisible()
    await expect(campo(page, 'ITS')).not.toHaveAttribute('required')
    await expect(page.getByRole('button', { name: 'Guardar horarios', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Solicitar actualización', exact: true })).toBeDisabled()
    await comprobarCamposMoviles(page, width)
    for (const nota of await page.getByRole('note').all()) {
      const caja = await nota.boundingBox()
      expect(caja.x).toBeGreaterThanOrEqual(0)
      expect(caja.x + caja.width).toBeLessThanOrEqual(width)
    }
    await datos.screenshot({ path: info.outputPath(`leyenda-datos-${width}.png`) })
    await servicios.screenshot({ path: info.outputPath(`leyenda-servicios-${width}.png`) })
  })
}

test('aprobada: los requisitos del área nueva se envían junto con su alta', async ({ page, request }, info) => {
  const c = cuentas.get(info.testId)
  await pool.query(`UPDATE clinicas_servicios cs SET activo=false FROM servicios s
    WHERE cs.id_servicio=s.id_servicio AND cs.id_clinica=$1 AND s.categoria='ILE'`, [c.id])
  await page.goto('/mi-clinica?vista=editar', { waitUntil: 'domcontentloaded' })
  await page.getByRole('checkbox', { name: /Interrupción Legal del Embarazo/ }).check()
  await expect(campo(page, 'ILE')).toBeEnabled()
  await expect(campo(page, 'ITS')).toBeEnabled()
  await page.locator('#ficha-detalle-ile').fill('Atención nueva revisada')
  await page.getByRole('combobox', { name: 'Modalidad de atención · ILE', exact: true }).selectOption('gratuita')
  await campo(page, 'ILE').fill('Indicaciones del área nueva')
  const id = await enviarRevision(page)
  const res = await request.patch(`${api}/api/admin/solicitudes/${id}`, {
    headers: { Authorization: `Bearer ${administrador.token}` }, data: { decision: 'aprobar' },
  })
  expect(res.status()).toBe(200)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(campo(page, 'ILE')).toHaveValue('Indicaciones del área nueva')
})

test('aprobada: rechazo conserva los datos y permite horarios durante la revisión', async ({ page, browser }, info) => {
  const c = cuentas.get(info.testId)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/mi-clinica?vista=editar', { waitUntil: 'domcontentloaded' })
  await campo(page, 'ITS').fill('Cambio sin acreditar')
  const id = await enviarRevision(page)
  await expect(campo(page, 'ITS')).toBeDisabled()
  await page.getByRole('checkbox', { name: 'Martes', exact: true }).check()
  const guardar = page.getByRole('button', { name: 'Guardar horarios', exact: true })
  await expect(guardar).toBeEnabled()
  await guardar.click()
  await expect(page.getByText('Horarios actualizados. Los demás datos solo se publican tras revisión.', { exact: true })).toBeVisible()
  expect((await requisitosGuardados(c.id)).ITS).toBe('Requisitos ITS previos')
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179', viewport: { width: 390, height: 844 } })
  try {
    await context.addInitScript(s => {
      localStorage.setItem('puntoax-sesion', JSON.stringify(s))
      localStorage.setItem('puntoax-sesion-compartida', '1')
    }, administrador)
    const revision = await context.newPage()
    await revision.goto(`/admin/solicitudes/${id}`, { waitUntil: 'domcontentloaded' })
    await expect(revision.getByRole('region', { name: 'Resumen de solicitud de actualización' })).toContainText('Cambio sin acreditar')
    await revision.getByRole('button', { name: 'Rechazar solicitud', exact: true }).click()
    const dialogo = revision.getByRole('dialog')
    await dialogo.getByLabel('Motivo del rechazo administrativo (obligatorio)').fill('Confirma las indicaciones con documentación vigente.')
    const resolucion = revision.waitForResponse(r => r.url().endsWith(`/api/admin/solicitudes/${id}`) && r.request().method() === 'PATCH')
    await dialogo.getByRole('button', { name: 'Sí, rechazar', exact: true }).click()
    expect((await resolucion).status()).toBe(200)
  } finally { await context.close() }
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(campo(page, 'ITS')).toBeEnabled()
  await expect(campo(page, 'ITS')).toHaveValue('Requisitos ITS previos')
  await expect(page.getByRole('checkbox', { name: 'Martes', exact: true })).toBeChecked()
  await campo(page, 'ITS').fill('Corrección verificada')
  await enviarRevision(page)
})

for (const width of [1280, 390]) {
  test(`aprobada: revisión de contacto, modalidad, fuentes y documentos con dictamen real (${width}px)`, async ({ page, browser }, info) => {
    const c = cuentas.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mi-clinica?vista=editar', { waitUntil: 'domcontentloaded' })
    await page.getByLabel('Correo electrónico de contacto', { exact: true }).fill('nuevo-contacto@example.invalid')
    await page.getByRole('combobox', { name: 'Modalidad de atención · ITS', exact: true }).selectOption('gratuita')
    await page.getByRole('checkbox', { name: 'Requiere cita previa · ITS', exact: true }).uncheck()
    await page.getByRole('button', { name: 'Añadir fuente de información' }).click()
    await page.getByLabel('Título de la fuente 1').fill('Fuente revisada')
    await page.getByRole('textbox', { name: 'Enlace', exact: true }).fill('https://example.org/guia')
    await page.getByLabel(/Nuevos documentos privados/).setInputFiles({
      name: 'respaldo-revision.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nRespaldo sintético\n%%EOF\n'),
    })
    await page.getByRole('button', { name: 'Cargar archivos para revisión', exact: true }).click()
    await page.getByRole('checkbox', { name: /respaldo-revision.pdf/ }).check()
    await comprobarCamposMoviles(page, width)
    const id = await enviarRevision(page)
    const antes = (await pool.query('SELECT correo_contacto,enlaces_informacion FROM clinicas WHERE id_clinica=$1', [c.id])).rows[0]
    expect(antes.correo_contacto).not.toBe('nuevo-contacto@example.invalid')
    expect(antes.enlaces_informacion).toEqual([])
    expect((await pool.query('SELECT vigente FROM clinicas_documentos WHERE id_clinica=$1', [c.id])).rows[0].vigente).toBe(false)
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179', viewport: { width, height: 900 } })
    try {
      await context.addInitScript(s => {
        localStorage.setItem('puntoax-sesion', JSON.stringify(s))
        localStorage.setItem('puntoax-sesion-compartida', '1')
      }, administrador)
      const revision = await context.newPage()
      await revision.goto(`/admin/solicitudes/${id}`, { waitUntil: 'domcontentloaded' })
      await expect(revision.getByRole('heading', { name: 'Revisar actualización de clínica', exact: true })).toBeVisible()
      await expect(revision.getByText('Correo público', { exact: true })).toBeVisible()
      await expect(revision.getByText('Documentos de respaldo', { exact: true }).first()).toBeVisible()
      expect(await revision.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await revision.screenshot({ path: info.outputPath(`revision-admin-${width}.png`), fullPage: true })
      await revision.getByRole('button', { name: 'Aprobar actualización', exact: true }).click()
      const dialogo = revision.getByRole('dialog')
      await expect(dialogo).toBeVisible()
      const resolucion = revision.waitForResponse(r => r.url().endsWith(`/api/admin/solicitudes/${id}`) && r.request().method() === 'PATCH')
      await dialogo.getByRole('button', { name: 'Sí, aprobar', exact: true }).click()
      expect((await resolucion).status()).toBe(200)
    } finally { await context.close() }
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByLabel('Correo electrónico de contacto', { exact: true })).toHaveValue('nuevo-contacto@example.invalid')
    await expect(page.getByRole('combobox', { name: 'Modalidad de atención · ITS', exact: true })).toHaveValue('gratuita')
    await expect(page.getByRole('checkbox', { name: 'Requiere cita previa · ITS', exact: true })).not.toBeChecked()
    await expect(page.getByLabel('Título de la fuente 1')).toHaveValue('Fuente revisada')
    expect((await pool.query('SELECT vigente FROM clinicas_documentos WHERE id_clinica=$1', [c.id])).rows[0].vigente).toBe(true)
  })
}

async function requisitosGuardados(id) {
  return Object.fromEntries((await pool.query(`SELECT s.categoria,cs.requisitos FROM clinicas_servicios cs
    JOIN servicios s USING(id_servicio) WHERE cs.id_clinica=$1`, [id])).rows.map(s => [s.categoria, s.requisitos]))
}
async function enviarRevision(page) {
  await page.getByRole('button', { name: 'Solicitar actualización', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Solicitar actualización de información', exact: true })
  await expect(modal).toBeVisible()
  await modal.getByLabel('Motivo de la solicitud').fill('Cambio verificado para prueba local')
  const enviada = page.waitForResponse(r => r.url().endsWith('/solicitud-actualizacion') && r.request().method() === 'POST')
  await modal.getByRole('button', { name: 'Enviar solicitud', exact: true }).click()
  const r = await enviada
  const body = await r.json()
  expect(r.status(), JSON.stringify(body)).toBe(201)
  await expect(modal).toBeHidden()
  return body.solicitud.id_solicitud
}

async function comprobarCamposMoviles(page, width) {
  for (const categoria of ['ITS', 'ILE']) {
    const input = campo(page, categoria)
    const resultado = await input.evaluate(el => {
      const r = el.getBoundingClientRect()
      return { fuente: parseFloat(getComputedStyle(el).fontSize), izquierda: r.left, derecha: r.right, ventana: innerWidth }
    })
    expect(resultado.izquierda).toBeGreaterThanOrEqual(0)
    expect(resultado.derecha).toBeLessThanOrEqual(resultado.ventana)
    if (width <= 720) expect(resultado.fuente).toBeGreaterThanOrEqual(16)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}
