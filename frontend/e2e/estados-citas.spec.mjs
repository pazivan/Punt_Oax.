import { test, expect } from './fixturesAgenda.mjs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') throw new Error('Solo BD local desechable de agenda.')
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const bcrypt = require('../../backend/node_modules/bcryptjs')
const pool = new Pool()
const api = 'http://127.0.0.1:3109'
const fixtures = new Map()

test.afterAll(() => pool.end())
test.beforeEach(async ({ page }, info) => {
  const correoClinica = `estado-clinica-${randomUUID()}@example.invalid`
  const correoUsuario = `estado-usuario-${randomUUID()}@example.invalid`
  const password = `Segura!${randomUUID()}`
  const hash = await bcrypt.hash(password, 4)
  const { rows: [c] } = await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,municipio_clave,
    correo_acceso,password_hash,correo_verificado_en) VALUES('Centro sintético atención','aprobada','20067',$1,$2,now())
    RETURNING id_clinica`, [correoClinica, hash])
  const { rows: [s] } = await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio)
    SELECT $1,id_servicio FROM servicios WHERE categoria='ITS' LIMIT 1 RETURNING id_clinica_servicio`, [c.id_clinica])
  const { rows: [u] } = await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en,nombre,apellidos,telefono)
    VALUES($1,$2,now(),'Mariana','López Ruiz','+529511234567') RETURNING id_usuario`, [correoUsuario, hash])
  const citas = {}
  for (const [nombre, desplazamiento, estado] of [
    ['primera', '-2 hours', 'confirmada'], ['segunda', '-4 hours', 'confirmada'],
    ['enCurso', '-30 minutes', 'confirmada'], ['futura', '1 day', 'confirmada'], ['cancelada', '-3 hours', 'cancelada'],
  ]) {
    const { rows: [ed] } = await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado)
      VALUES($1,clock_timestamp()+$2::interval,FALSE) RETURNING *`, [s.id_clinica_servicio, desplazamiento])
    const { rows: [ci] } = await pool.query(`INSERT INTO citas(id_usuario,id_espacio,estado)
      VALUES($1,$2,$3) RETURNING id_cita`, [u.id_usuario, ed.id_espacio, estado])
    citas[nombre] = { ...ci, espacio: ed }
  }
  async function login(tipo, correo) {
    const r = await fetch(`${api}/api/auth/login-${tipo}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, password }),
    })
    expect(r.status).toBe(200)
    const datos = await r.json()
    return { tipo, cuenta: datos.clinica || datos.usuario, token: datos.token,
      iniciada_en: Date.now(), politica: datos.sesion_politica }
  }
  const sesion = await login('clinica', correoClinica)
  await page.addInitScript(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), sesion)
  const contextoPaciente = await page.context().browser().newContext({ baseURL: 'http://127.0.0.1:5179' })
  const paciente = await contextoPaciente.newPage()
  await paciente.addInitScript(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), await login('usuario', correoUsuario))
  fixtures.set(info.testId, { id: c.id_clinica, usuario: u.id_usuario, citas, sesion, contextoPaciente, paciente })
})
test.afterEach(async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.close()
  if (!f) return
  await f.contextoPaciente.close()
  await pool.query('DELETE FROM sesiones_activas WHERE cuenta_id=ANY($1::uuid[])', [[f.id, f.usuario]])
  await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [f.usuario])
  await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [f.id])
  fixtures.delete(info.testId)
})

const tarjeta = (page, ci) => page.locator('article.citas-tarjeta').filter({ has: page.getByTitle(ci.id_cita, { exact: true }) })
async function abrir(page, ci) {
  await tarjeta(page, ci).getByRole('button', { name: 'Ver detalles' }).click()
  const dialogo = page.getByRole('dialog', { name: 'Mariana López Ruiz', exact: true })
  await expect(dialogo.getByRole('button', { name: 'Actualizar detalles', exact: true })).toBeEnabled()
  return dialogo
}

for (const width of [1280, 390]) {
  test(`#149: clasificación, correcciones confirmadas, historial y coherencia del paciente y calendario (${width}px)`, async ({ page }, info) => {
    test.setTimeout(60000)
    const f = fixtures.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await f.paciente.setViewportSize({ width, height: 900 })
    await f.paciente.goto('/mis-citas')
    await f.paciente.getByRole('button', { name: 'Todas', exact: true }).click()
    await expect(tarjeta(f.paciente, f.citas.primera).locator('.citas-estado')).toHaveText('Confirmada')
    await page.goto('/mi-clinica/citas')
    await page.getByRole('button', { name: /^Todas \d+$/ }).click()
    let detalle = await abrir(page, f.citas.primera)
    await detalle.getByRole('button', { name: 'Marcar completada', exact: true }).click()
    await expect(detalle).toBeHidden()
    await expect(tarjeta(page, f.citas.primera).locator('.citas-estado')).toHaveText('Completada')
    detalle = await abrir(page, f.citas.primera)
    await detalle.getByRole('button', { name: 'Corregir a No asistió', exact: true }).click()
    const confirmacion = detalle.getByRole('alertdialog', { name: 'Confirmar corrección de atención' })
    await expect(confirmacion).toContainText('Cambiar de Completada a No asistió')
    await confirmacion.getByRole('button', { name: 'Conservar clasificación', exact: true }).click()
    expect((await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [f.citas.primera.id_cita])).rows[0].estado).toBe('completada')
    expect((await pool.query('SELECT count(*)::int n FROM citas_historial_atencion WHERE id_cita=$1',
      [f.citas.primera.id_cita])).rows[0].n).toBe(1)
    await detalle.getByRole('button', { name: 'Corregir a No asistió', exact: true }).click()
    await confirmacion.getByRole('button', { name: 'Sí, corregir clasificación', exact: true }).click()
    await expect(detalle).toBeHidden()
    await expect(tarjeta(page, f.citas.primera).locator('.citas-estado')).toHaveText('No asistió')
    detalle = await abrir(page, f.citas.primera)
    await detalle.getByRole('button', { name: 'Corregir a Completada', exact: true }).click()
    await confirmacion.getByRole('button', { name: 'Sí, corregir clasificación', exact: true }).click()
    await expect(detalle).toBeHidden()
    detalle = await abrir(page, f.citas.primera)
    const h = detalle.getByRole('region', { name: 'Historial de atención' })
    await expect(h.getByRole('listitem')).toHaveCount(3)
    await expect(h).toContainText(`Cuenta responsable: ${f.id}`)
    expect(await detalle.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath(`atencion-${width}.png`), fullPage: true })
    await detalle.getByRole('button', { name: 'Cerrar', exact: true }).click()
    detalle = await abrir(page, f.citas.segunda)
    await detalle.getByRole('button', { name: 'Registrar no asistió', exact: true }).click()
    await expect(detalle).toBeHidden()
    await f.paciente.getByRole('button', { name: 'Actualizar', exact: true }).click()
    await expect(tarjeta(f.paciente, f.citas.primera).locator('.citas-estado')).toHaveText('Completada')
    await expect(tarjeta(f.paciente, f.citas.segunda).locator('.citas-estado')).toHaveText('No asistió')
    await page.goto('/mi-clinica/agenda')
    const fecha = new Date(f.citas.primera.espacio.fecha_hora_inicio).toLocaleDateString('sv-SE', { timeZone: 'America/Mexico_City' })
    await page.getByLabel('Mes de agenda', { exact: true }).fill(fecha.slice(0, 7))
    const dia = page.getByRole('button', { name: new RegExp(`^${fecha},`) })
    await expect(dia).toBeEnabled()
    await dia.click()
    await expect(page.getByRole('region', { name: 'Detalle del día', exact: true }).getByText('Completada', { exact: true })).toBeVisible()
    expect((await pool.query('SELECT * FROM espacios_disponibles WHERE id_espacio=$1',
      [f.citas.primera.espacio.id_espacio])).rows[0]).toEqual(f.citas.primera.espacio)
  })
}

test('#149: la interfaz no ofrece clasificar futuras, en curso o canceladas', async ({ page }, info) => {
  const f = fixtures.get(info.testId)
  await page.goto('/mi-clinica/citas')
  await page.getByRole('button', { name: /^Todas \d+$/ }).click()
  for (const nombre of ['futura', 'enCurso', 'cancelada']) {
    const detalle = await abrir(page, f.citas[nombre])
    await expect(detalle.getByRole('button', { name: 'Marcar completada', exact: true })).toHaveCount(0)
    await expect(detalle.getByRole('button', { name: 'Registrar no asistió', exact: true })).toHaveCount(0)
    await expect(detalle.getByRole('button', { name: /^Corregir a/ })).toHaveCount(0)
    if (nombre === 'enCurso') await expect(detalle).toContainText('La cita está en curso')
    await detalle.getByRole('button', { name: 'Cerrar', exact: true }).click()
  }
})

test('#149: una clasificación concurrente exige actualizar detalles y una nueva confirmación', async ({ page, request }, info) => {
  const f = fixtures.get(info.testId)
  await page.goto('/mi-clinica/citas')
  await page.getByRole('button', { name: /^Todas \d+$/ }).click()
  const detalle = await abrir(page, f.citas.primera)
  const externo = await request.patch(`${api}/api/citas/${f.citas.primera.id_cita}/estado`, {
    headers: { Authorization: `Bearer ${f.sesion.token}` }, data: { estado: 'completada', revision_esperada: '0' },
  })
  expect(externo.status()).toBe(200)
  await detalle.getByRole('button', { name: 'Registrar no asistió', exact: true }).click()
  await expect(detalle.getByRole('alert')).toContainText('Otra solicitud modificó')
  await detalle.getByRole('button', { name: 'Actualizar detalles', exact: true }).click()
  await expect(detalle.getByRole('button', { name: 'Corregir a No asistió', exact: true })).toBeEnabled()
  await detalle.getByRole('button', { name: 'Corregir a No asistió', exact: true }).click()
  await detalle.getByRole('alertdialog').getByRole('button', { name: 'Sí, corregir clasificación' }).click()
  await expect(detalle).toBeHidden()
  expect((await pool.query('SELECT count(*)::int n FROM citas_historial_atencion WHERE id_cita=$1',
    [f.citas.primera.id_cita])).rows[0].n).toBe(2)
})
