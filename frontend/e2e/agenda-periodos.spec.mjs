import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo BD local aislada de agenda en puerto 55491.')
}
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const bcrypt = require('../../backend/node_modules/bcryptjs')
const pool = new Pool()
const api = 'http://127.0.0.1:3109'
const datos = new Map()

test.afterAll(() => pool.end())
test.beforeEach(async ({ page }, info) => {
  const correo = `agenda-browser-${randomUUID()}@example.invalid`
  const password = `AgendaSegura!${randomUUID()}`
  const hash = await bcrypt.hash(password, 4)
  const id = (await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,municipio_clave,
    correo_acceso,password_hash,correo_verificado_en) VALUES('Centro de prueba agenda','aprobada','20067',$1,$2,now())
    RETURNING id_clinica`, [correo, hash])).rows[0].id_clinica
  const idServicio = (await pool.query(`SELECT id_servicio FROM servicios WHERE categoria='ITS' LIMIT 1`)).rows[0].id_servicio
  const cs = (await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio) VALUES($1,$2)
    RETURNING id_clinica_servicio`, [id, idServicio])).rows[0].id_clinica_servicio
  await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio)
    SELECT $1,id_servicio FROM servicios WHERE categoria='ILE' LIMIT 1`, [id])
  for (const d of [1, 2, 3, 4, 5]) {
    await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
      VALUES($1,$2,'08:00','10:00')`, [id, d])
  }
  const r = await fetch(`${api}/api/auth/login-clinica`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ correo, password }),
  })
  expect(r.status).toBe(200)
  const body = await r.json()
  const sesion = { tipo: 'clinica', cuenta: body.clinica, token: body.token, iniciada_en: Date.now(), politica: body.sesion_politica }
  const agenda = await fetch(`${api}/api/clinicas/mi-agenda`, { headers: { Authorization: `Bearer ${body.token}` } })
  expect(agenda.status).toBe(200)
  const a = await agenda.json()
  const quincena = a.servicios.find(s => s.id_clinica_servicio === cs).generacion_quincenal
  datos.set(info.testId, { id, cs, desde: quincena.desde, hasta: quincena.hasta, token: body.token })
  await page.addInitScript(s => {
    localStorage.setItem('puntoax-sesion', JSON.stringify(s))
    localStorage.setItem('puntoax-sesion-compartida', '1')
  }, sesion)
})

test.afterEach(async ({ page }, info) => {
  await page.close()
  const c = datos.get(info.testId)
  if (!c) return
  await pool.query(`DELETE FROM sesiones_activas WHERE rol='clinica' AND cuenta_id=$1`, [c.id])
  await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [c.id])
  datos.delete(info.testId)
})

async function count(c) {
  return Number((await pool.query('SELECT count(*) FROM espacios_disponibles WHERE id_clinica_servicio=$1', [c.cs])).rows[0].count)
}

for (const width of [1280, 390]) {
  test(`solo quincena, preview sin escritura y bloqueo persistente (${width}px)`, async ({ page, request }, info) => {
    const c = datos.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mi-clinica/agenda')
    const seccion = page.getByRole('region', { name: 'Generar cupos quincenales', exact: true })
    await expect(page.getByRole('heading', { name: 'Publicar un cupo', exact: true })).toHaveCount(0)
    await expect(seccion.getByRole('combobox', { name: 'Periodo', exact: true })).toHaveCount(0)
    await expect(seccion.locator('input[type="date"]')).toHaveCount(0)
    await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
    for (const d of ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes']) {
      await expect(seccion.getByLabel(d, { exact: true })).toBeChecked()
    }
    await expect(seccion.getByLabel('Domingo', { exact: true })).toBeDisabled()
    for (const d of ['Martes', 'Miércoles', 'Jueves', 'Viernes']) {
      await seccion.getByLabel(d, { exact: true }).uncheck()
    }
    const preview = await request.post(`${api}/api/clinicas/mi-agenda/generacion/previsualizar`, {
      headers: { Authorization: `Bearer ${c.token}` },
      data: { id_clinica_servicio: c.cs, desde: c.desde, hasta: c.hasta, dias_semana: [1] },
    })
    expect(preview.status()).toBe(200)
    const n = (await preview.json()).resumen.cupos_a_crear
    expect(n).toBeGreaterThan(0)
    await seccion.getByRole('button', { name: 'Ver vista previa', exact: true }).click()
    await expect(seccion.getByText(`${n} cupos nuevos de una hora`, { exact: true })).toBeVisible()
    expect(await count(c)).toBe(0)
    await seccion.getByRole('button', { name: `Generar ${n} cupos`, exact: true }).click()
    await expect(seccion.getByText(`Se generaron ${n} cupos de una hora.`, { exact: true })).toBeVisible()
    expect(await count(c)).toBe(n)
    await expect(seccion.getByRole('button', { name: 'Generación quincenal bloqueada' })).toBeDisabled()
    await expect(seccion.getByText(/La siguiente quincena estará disponible/)).toBeVisible()
    // ILE sigue disponible aunque ITS haya publicado su quincena.
    await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption({ label: 'Interrupción Legal del Embarazo (ILE)' })
    await expect(seccion.getByRole('button', { name: 'Ver vista previa' })).toBeEnabled()
    await page.reload()
    await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
    await expect(seccion.getByRole('button', { name: 'Generación quincenal bloqueada' })).toBeDisabled()
    expect(await count(c)).toBe(n)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await seccion.screenshot({ path: info.outputPath(`generacion-${width}.png`) })
  })
}

test('#144: el editor conserva el turno heredado y permite guardar una jornada de 24 horas', async ({ page }, info) => {
  const c = datos.get(info.testId)
  const { rows: [noche] } = await pool.query(`INSERT INTO horarios_atencion
    (id_clinica,dia_semana,hora_apertura,hora_cierre,cruza_medianoche)
    VALUES($1,1,'22:00','06:00',true) RETURNING id_horario`, [c.id])
  await page.goto('/mi-clinica/agenda')
  const editor = page.getByRole('region', { name: 'Horario de atención', exact: true })
  const lunes = editor.locator('.ficha-day-card').filter({
    has: page.getByRole('checkbox', { name: 'Lunes', exact: true }),
  })
  await expect(lunes.getByText(/Turno nocturno registrado: 22:00–06:00/)).toBeVisible()
  await expect(editor.getByRole('checkbox', { name: /turno nocturno/i })).toHaveCount(0)
  await lunes.getByRole('checkbox', { name: '24 horas', exact: true }).check()
  await editor.getByRole('button', { name: 'Guardar horario', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Horario actualizado' })).toBeVisible()
  await page.reload()
  await expect(lunes.getByRole('checkbox', { name: '24 horas', exact: true })).toBeChecked()
  await expect(lunes.getByText(/Turno nocturno registrado/)).toBeVisible()
  const { rows } = await pool.query(`SELECT id_horario FROM horarios_atencion
    WHERE id_clinica = $1 AND cruza_medianoche`, [c.id])
  expect(rows).toEqual([noche])
})

test('#144: los filtros del mapa usan el horario de atención y no la existencia de cupos', async ({ page }, info) => {
  const c = datos.get(info.testId)
  const { rows: [noche] } = await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,municipio_clave)
    VALUES('Centro sintético de noche','aprobada','20067') RETURNING id_clinica`)
  try {
    await pool.query(`INSERT INTO horarios_atencion
      (id_clinica,dia_semana,hora_apertura,hora_cierre,es_24_horas,cruza_medianoche)
      VALUES($1,6,'00:00','00:00',true,false),($2,1,'22:00','06:00',false,true)`, [c.id, noche.id_clinica])
    const catalogo = await fetch(`${api}/api/clinicas`, { headers: { Authorization: `Bearer ${c.token}` } })
    expect(catalogo.status).toBe(200)
    const centros = await catalogo.json()
    expect(centros.find(centro => centro.id_clinica === c.id)).toMatchObject({
      modalidad_horario: '24-horas', acepta_citas: false,
    })

    await page.route('https://**/*', route => route.abort())
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/mapa')
    const lista = page.getByRole('region', { name: 'Listado de centros y mapa' }).getByRole('list')
    const jornada = lista.getByText('Centro de prueba agenda', { exact: true })
    const nocturno = lista.getByText('Centro sintético de noche', { exact: true })
    const elegir = async nombre => {
      await page.getByRole('button', { name: 'Filtrar por horario de atención' }).click()
      await page.getByRole('option', { name: nombre, exact: true }).click()
    }
    await expect(nocturno).toBeVisible()
    await elegir('Lunes a Viernes')
    await expect(jornada).toBeVisible()
    await expect(nocturno).toBeVisible()
    await elegir('Abre fines de semana (Sáb / Dom)')
    await expect(jornada).toBeVisible()
    await expect(nocturno).toHaveCount(0)
    await elegir('Abierto 24 horas')
    await expect(jornada).toBeVisible()
    await expect(nocturno).toHaveCount(0)
    await expect(page.getByText(/Los cupos para citas se consultan por separado/)).toBeVisible()
    await elegir('Cualquier horario')
    await expect(nocturno).toBeVisible()
  } finally {
    await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [noche.id_clinica])
  }
})

test('#146: confirma el número de reservas y muestra el aviso en la campana del paciente', async ({ page }, info) => {
  const c = datos.get(info.testId)
  const correo = `agenda-aviso-${randomUUID()}@example.invalid`
  const password = `AgendaSegura!${randomUUID()}`
  const hash = await bcrypt.hash(password, 4)
  const { rows: [usuario] } = await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [correo, hash])
  const paciente = await page.context().newPage()
  try {
    const fecha = new Date(Date.parse(`${c.desde}T12:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10)
    const { rows: [cupo] } = await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
      VALUES($1,($2::date+'09:00'::time) AT TIME ZONE 'America/Mexico_City') RETURNING id_espacio`, [c.cs, fecha])
    const { rows: [cita] } = await pool.query(`INSERT INTO citas(id_usuario,id_espacio)
      VALUES($1,$2) RETURNING id_cita`, [usuario.id_usuario, cupo.id_espacio])

    await page.goto('/mi-clinica/agenda')
    const seccion = page.getByRole('region', { name: 'Bloquear día', exact: true })
    await seccion.getByLabel('Fecha', { exact: true }).fill(fecha)
    const abrir = seccion.getByRole('button', { name: 'Bloquear día', exact: true })
    await abrir.click()
    const dialogo = page.getByRole('dialog', { name: `¿Bloquear el día ${fecha}?` })
    await expect(dialogo.getByText(/Citas futuras afectadas: 1\./)).toBeVisible()
    await dialogo.getByRole('button', { name: 'Volver', exact: true }).click()
    await expect(dialogo).toBeHidden()
    const { rows: [sinCancelar] } = await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [cita.id_cita])
    expect(sinCancelar.estado).toBe('confirmada')
    await abrir.click()
    await dialogo.getByRole('button', { name: 'Confirmar bloqueo', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Citas canceladas: 1.' })).toBeVisible()

    const login = await fetch(`${api}/api/auth/login-usuario`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, password }),
    })
    expect(login.status).toBe(200)
    const body = await login.json()
    await paciente.addInitScript(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), {
      tipo: 'usuario', cuenta: body.usuario, token: body.token, iniciada_en: Date.now(), politica: body.sesion_politica,
    })
    await paciente.goto('/inicio')
    await paciente.getByRole('button', { name: /^Notificaciones de citas/ }).click()
    const campana = paciente.getByRole('dialog', { name: 'Avisos y recordatorios de citas' })
    const aviso = campana.getByRole('listitem').filter({ hasText: 'Cancelada por la clínica' })
    await expect(aviso).toHaveCount(1)
    await expect(aviso).toContainText('09:00')
    await expect(aviso.getByRole('link', { name: 'Consultar otra disponibilidad' })).toHaveAttribute('href', '/agendar-cita')
  } finally {
    await paciente.close()
    await pool.query("DELETE FROM sesiones_activas WHERE rol='usuario' AND cuenta_id=$1", [usuario.id_usuario])
    await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [usuario.id_usuario])
  }
})

test('no confirma una vista previa antigua si cambia el horario guardado', async ({ page, request }, info) => {
  const c = datos.get(info.testId)
  await page.goto('/mi-clinica/agenda')
  const seccion = page.getByRole('region', { name: 'Generar cupos quincenales', exact: true })
  await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
  await seccion.getByRole('button', { name: 'Ver vista previa', exact: true }).click()
  const confirmar = seccion.getByRole('button', { name: /^Generar \d+ cupos$/ })
  await expect(confirmar).toBeVisible()
  const cambio = await request.put(`${api}/api/clinicas/mi-agenda/horarios`, {
    headers: { Authorization: `Bearer ${c.token}` },
    data: { horarios: [1, 2, 3, 4, 5].map(dia_semana => ({ dia_semana, apertura: '08:00', cierre: '09:00' })) },
  })
  expect(cambio.status()).toBe(200)
  await confirmar.click()
  await expect(seccion.getByRole('alert')).toContainText('Actualiza la vista previa')
  expect(await count(c)).toBe(0)
  await expect(confirmar).toHaveCount(0)
})

test('el botón solo se desbloquea cuando falta un día para la siguiente quincena', async ({ page }, info) => {
  const c = datos.get(info.testId)
  await pool.query(`INSERT INTO agenda_quincenas(id_clinica_servicio,hasta) VALUES($1,$2::date+1)`, [c.cs, c.desde])
  await page.goto('/mi-clinica/agenda')
  const seccion = page.getByRole('region', { name: 'Generar cupos quincenales', exact: true })
  await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
  await expect(seccion.getByRole('button', { name: 'Generación quincenal bloqueada' })).toBeDisabled()
  await pool.query('UPDATE agenda_quincenas SET hasta=$2 WHERE id_clinica_servicio=$1', [c.cs, c.desde])
  await seccion.getByRole('button', { name: 'Actualizar disponibilidad' }).click()
  await expect(seccion.getByRole('button', { name: 'Ver vista previa' })).toBeEnabled()
  await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
  const confirmar = seccion.getByRole('button', { name: /^Generar \d+ cupos$/ })
  await expect(confirmar).toBeEnabled()
  await confirmar.click()
  await expect(seccion.getByRole('button', { name: 'Generación quincenal bloqueada' })).toBeDisabled()
  expect(await count(c)).toBeGreaterThan(0)
})

test.describe('Agenda adaptable a pantallas táctiles', () => {
  test.use({ hasTouch: true })

  for (const [width, height] of [[320, 740], [360, 800], [390, 844], [430, 932], [768, 1024], [844, 390]]) {
    test(`horarios, vista previa y cupos sin recortes (${width}×${height})`, async ({ page }, info) => {
      const c = datos.get(info.testId)
      await page.setViewportSize({ width, height })
      await page.goto('/mi-clinica/agenda')
      const editor = page.getByRole('region', { name: 'Horario de atención', exact: true })
      const lunes = editor.locator('.ficha-day-card').filter({
        has: page.getByRole('checkbox', { name: 'Lunes', exact: true }),
      })
      const apertura = lunes.getByRole('group', { name: 'Hora de apertura del Lunes', exact: true })
      await expect(apertura.getByRole('spinbutton', { name: 'Horas', exact: true })).toHaveValue('08')
      await apertura.getByRole('button', { name: 'Aumentar hora', exact: true }).tap()
      await expect(apertura.getByRole('spinbutton', { name: 'Horas', exact: true })).toHaveValue('09')
      await apertura.getByRole('button', { name: 'Disminuir hora', exact: true }).tap()
      await lunes.getByRole('button', { name: '+ Agregar franja', exact: true }).tap()
      await expect(lunes.locator('.ficha-time-row')).toHaveCount(2)
      await comprobarDistribucion(page)
      await lunes.getByRole('button', { name: 'Eliminar franja del Lunes', exact: true }).last().tap()
      await lunes.getByLabel('24 horas', { exact: true }).check()
      await expect(lunes.getByText('Atención continua las 24 horas')).toBeVisible()
      await comprobarDistribucion(page)
      await lunes.getByLabel('24 horas', { exact: true }).uncheck()

      const generacion = page.getByRole('region', { name: 'Generar cupos quincenales', exact: true })
      await generacion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
      await generacion.getByRole('button', { name: 'Ver vista previa', exact: true }).tap()
      await expect(generacion.getByRole('button', { name: /^Generar \d+ cupos$/ })).toBeEnabled()
      await comprobarDistribucion(page)
      // La vista previa no debe necesitar un segundo scroll dentro de la lista en móvil.
      if (width <= 680) {
        const lista = generacion.locator('.agenda-preview-dias')
        expect(await lista.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
        const boton = generacion.getByRole('button', { name: /^Generar \d+ cupos$/ })
        expect((await boton.boundingBox()).width).toBeGreaterThan(width * 0.6)
      }
      expect(await count(c)).toBe(0)
      await page.screenshot({ path: info.outputPath(`agenda-${width}x${height}-previa.png`), fullPage: true })

      // Fixture heredada para comprobar los nombres largos, estados y acciones.
      await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
        VALUES($1,($2::date+3+'08:00'::time) AT TIME ZONE 'America/Mexico_City')`, [c.cs, c.desde])
      await page.reload()
      const cupos = page.getByRole('region', { name: 'Cupos próximos', exact: true })
      await expect(cupos.getByRole('button', { name: 'Deshabilitar', exact: true })).toBeVisible()
      await comprobarDistribucion(page)
      await cupos.getByRole('button', { name: 'Deshabilitar', exact: true }).tap()
      await expect(cupos.getByRole('button', { name: 'Habilitar', exact: true })).toBeVisible()
      await page.screenshot({ path: info.outputPath(`agenda-${width}x${height}-cupos.png`), fullPage: true })
    })
  }
})

async function comprobarDistribucion(page) {
  const fallos = await page.locator('main').evaluate(main => {
    const errores = []
    const visible = el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0
    const bordes = el => el.getBoundingClientRect()
    if (document.documentElement.scrollWidth > innerWidth) errores.push('Scroll horizontal de página')
    for (const el of main.querySelectorAll('.agenda-card, .selector-horario, .agenda-campo input, .agenda-campo select, .agenda-btn')) {
      if (!visible(el)) continue
      const rect = bordes(el)
      if (rect.left < -1 || rect.right > document.documentElement.clientWidth + 1) {
        errores.push(`Fuera de pantalla: ${el.className}`)
      }
    }
    for (const el of main.querySelectorAll('.selector-horario')) {
      if (bordes(el).right > bordes(el.parentElement).right + 1) errores.push('Selector fuera de su campo')
      for (const input of el.querySelectorAll('input')) {
        if (parseFloat(getComputedStyle(input).fontSize) < 16) errores.push('Campo de hora menor a 16 px')
      }
    }
    for (const fila of main.querySelectorAll('.ficha-time-row, .ficha-day-header')) {
      const hijos = [...fila.children].filter(visible)
      for (let i = 0; i < hijos.length; i++) for (let j = i + 1; j < hijos.length; j++) {
        const a = bordes(hijos[i]), b = bordes(hijos[j])
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) errores.push('Controles superpuestos')
      }
    }
    for (const el of main.querySelectorAll('.agenda-btn, .selector-horario-btn, .ficha-link-button, .ficha-icon-button, .agenda-dia-oferta, .ficha-time-option-check, .ficha-check-row')) {
      if (visible(el) && bordes(el).height < 44) errores.push(`Control táctil menor a 44 px: ${el.className}`)
    }
    return errores
  })
  expect(fallos).toEqual([])
}
