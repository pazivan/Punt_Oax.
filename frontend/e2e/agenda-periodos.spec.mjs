import { test, expect } from './fixturesAgenda.mjs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo BD local aislada de agenda en puerto 55491.')
}
const require = createRequire(import.meta.url)
const { Pool } = require('../../backend/node_modules/pg')
const bcrypt = require('../../backend/node_modules/bcryptjs')
const { sumarDias } = require('../../backend/generadorCupos')
const { festivoNacional } = require('../../backend/agendaClinica')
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
  datos.set(info.testId, { id, cs, ...a.periodo_predeterminado, token: body.token })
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

async function elegirDia(page, fecha) {
  const calendario = page.getByRole('region', { name: 'Calendario de agenda', exact: true })
  await calendario.getByLabel('Mes de agenda', { exact: true }).fill(fecha.slice(0, 7))
  const boton = calendario.getByRole('button', { name: new RegExp(`^${fecha},`) })
  await expect(boton).toBeEnabled()
  await boton.click()
  return calendario.getByRole('region', { name: 'Detalle del día', exact: true })
}

async function pacienteDePrueba(page) {
  const correo = `calendario-${randomUUID()}@example.invalid`
  const password = `AgendaSegura!${randomUUID()}`
  const hash = await bcrypt.hash(password, 4)
  const { rows: [usuario] } = await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [correo, hash])
  const login = await fetch(`${api}/api/auth/login-usuario`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, password }),
  })
  expect(login.status).toBe(200)
  const body = await login.json()
  const contexto = await page.context().browser().newContext({ baseURL: 'http://127.0.0.1:5179', viewport: page.viewportSize() })
  const paciente = await contexto.newPage()
  await paciente.addInitScript(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), {
    tipo: 'usuario', cuenta: body.usuario, token: body.token, iniciada_en: Date.now(), politica: body.sesion_politica,
  })
  return {
    id: usuario.id_usuario, token: body.token, page: paciente,
    async cerrar() {
      await contexto.close()
      await pool.query("DELETE FROM sesiones_activas WHERE rol='usuario' AND cuenta_id=$1", [usuario.id_usuario])
      await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [usuario.id_usuario])
    },
  }
}

for (const width of [1280, 390]) {
  test(`auditoría: cupos legados coinciden entre calendario y paciente (${width}px)`, async ({ page }, info) => {
    const c = datos.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    let fecha = sumarDias(c.desde, 3)
    while (festivoNacional(fecha)) fecha = sumarDias(fecha, 1)
    await pool.query('DELETE FROM horarios_atencion WHERE id_clinica=$1', [c.id])
    const id = (await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
      VALUES($1,($2::date+'09:00'::time) AT TIME ZONE 'America/Mexico_City') RETURNING id_espacio`, [c.cs, fecha])).rows[0].id_espacio
    await page.goto('/mi-clinica/agenda')
    let detalle = await elegirDia(page, fecha)
    await expect(detalle).toContainText('1 disponibles')
    await expect(detalle.getByText('Cupo legado', { exact: true })).toBeVisible()
    await detalle.getByRole('button', { name: /^Bloquear horario 09:00/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar bloqueo', exact: true }).click()
    await expect(detalle).toContainText('0 disponibles')
    await detalle.getByRole('button', { name: /^Desbloquear horario 09:00/ }).click()
    await expect(detalle).toContainText('1 disponibles')
    const paciente = await pacienteDePrueba(page)
    try {
      const r = await fetch(`${api}/api/clinicas/${c.id}/espacios?desde=${fecha}&hasta=${fecha}`, {
        headers: { Authorization: `Bearer ${paciente.token}` },
      })
      expect(r.status).toBe(200)
      expect((await r.json()).espacios.map(e => e.id_espacio)).toContain(id)
      await page.reload()
      detalle = await elegirDia(page, fecha)
      await expect(detalle).toContainText('1 disponibles')
      expect((await pool.query('SELECT count(*)::int n FROM horarios_atencion WHERE id_clinica=$1', [c.id])).rows[0].n).toBe(0)
    } finally { await paciente.cerrar() }
  })
}

test('#148: navega meses y años, vuelve a hoy y genera desde una fecha sin cupos', async ({ page }, info) => {
  const c = datos.get(info.testId)
  const consultas = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/clinicas/mi-agenda') consultas.push(url.searchParams)
  })
  await page.goto('/mi-clinica/agenda')
  const calendario = page.getByRole('region', { name: 'Calendario de agenda', exact: true })
  await expect(calendario.getByLabel('Mes de agenda')).toHaveValue(c.desde.slice(0, 7))
  const anio = Number(c.desde.slice(0, 4)) + 1
  await calendario.getByLabel('Mes de agenda').fill(`${anio}-12`)
  await expect(calendario.getByRole('table', { name: `Calendario ${anio}-12`, exact: true })).toHaveAttribute('aria-busy', 'false')
  await calendario.getByRole('button', { name: 'Mes siguiente', exact: true }).click()
  await expect(calendario.getByLabel('Mes de agenda')).toHaveValue(`${anio + 1}-01`)
  await calendario.getByRole('button', { name: 'Mes anterior', exact: true }).click()
  await expect(calendario.getByLabel('Mes de agenda')).toHaveValue(`${anio}-12`)
  const fecha = `${anio}-12-03`
  const detalle = await elegirDia(page, fecha)
  await expect(detalle.getByText('No hay cupos generados para esta fecha.')).toBeVisible()
  await detalle.getByRole('button', { name: 'Generar para este día', exact: true }).click()
  const generacion = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
  await expect(generacion.getByLabel('Fecha inicial')).toHaveValue(fecha)
  await expect(generacion.getByLabel('Fecha final')).toHaveValue(fecha)
  await calendario.getByRole('button', { name: 'Hoy', exact: true }).click()
  await expect(calendario.getByRole('button', { name: new RegExp(`^${c.desde},`) })).toHaveAttribute('aria-pressed', 'true')
  expect(consultas.length).toBeGreaterThan(2)
  for (const query of consultas) {
    const desde = query.get('desde')
    const hasta = query.get('hasta')
    expect(desde.endsWith('-01')).toBe(true)
    expect((Date.parse(hasta) - Date.parse(desde)) / 86400000).toBeLessThan(31)
  }
})

test('#147/#148: publica disponibilidad temporal desde el calendario sin cambiar el horario habitual', async ({ page, request }, info) => {
  test.setTimeout(60000)
  const c = datos.get(info.testId)
  await page.setViewportSize({ width: 390, height: 844 })
  let fecha = sumarDias(c.desde, 3)
  while (new Date(`${fecha}T12:00:00Z`).getUTCDay() !== 6 || festivoNacional(fecha)) fecha = sumarDias(fecha, 1)
  const horariosAntes = (await pool.query('SELECT * FROM horarios_atencion WHERE id_clinica=$1 ORDER BY id_horario', [c.id])).rows
  await page.goto('/mi-clinica/agenda')
  const detalle = await elegirDia(page, fecha)
  await detalle.getByRole('button', { name: 'Añadir disponibilidad temporal', exact: true }).click()
  const form = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
  await expect(form.getByLabel('Tipo de disponibilidad')).toHaveValue('complementario')
  await form.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
  await expect(form.getByLabel('Fecha inicial')).toHaveValue(fecha)
  await expect(form.getByLabel('Fecha final')).toHaveValue(fecha)
  await form.getByLabel('Apertura temporal 1').fill('18:00')
  await form.getByLabel('Cierre temporal 1').fill('16:00')
  await form.getByRole('button', { name: 'Ver vista previa', exact: true }).click()
  await expect(form.getByRole('alert')).toContainText('terminar el mismo día')
  await form.getByLabel('Cierre temporal 1').fill('20:00')
  await form.getByRole('button', { name: 'Ver vista previa', exact: true }).click()
  await expect(form.getByText('2 cupos nuevos de una hora', { exact: true })).toBeVisible()
  await comprobarDistribucion(page)
  await form.getByRole('button', { name: 'Generar 2 cupos', exact: true }).click()
  await expect(form.getByRole('status')).toContainText('Se generaron 2 cupos')
  await expect(detalle.getByText('Complementario', { exact: true })).toHaveCount(2)
  expect((await pool.query('SELECT * FROM horarios_atencion WHERE id_clinica=$1 ORDER BY id_horario', [c.id])).rows).toEqual(horariosAntes)
  await form.getByRole('button', { name: 'Ver vista previa', exact: true }).click()
  await expect(form.getByRole('button', { name: 'Generar 0 cupos', exact: true })).toBeDisabled()
  const paciente = await pacienteDePrueba(page)
  try {
    const lista = await request.get(`${api}/api/clinicas/${c.id}/espacios?desde=${fecha}&hasta=${fecha}`, {
      headers: { Authorization: `Bearer ${paciente.token}` },
    })
    expect(lista.status()).toBe(200)
    const libres = (await lista.json()).espacios
    expect(libres).toHaveLength(2)
    const reserva = await request.post(`${api}/api/citas`, {
      headers: { Authorization: `Bearer ${paciente.token}` },
      data: { id_espacio: libres[0].id_espacio, telefono: '+529511234567', nombre: 'Mariana', apellidos: 'López Ruiz' },
    })
    expect(reserva.status()).toBe(201)
    await detalle.getByRole('button', { name: 'Actualizar calendario', exact: true }).click()
    await expect(detalle.getByText('Reservado', { exact: true })).toHaveCount(1)
  } finally { await paciente.cerrar() }
})

for (const width of [1280, 390]) {
  test(`#148: selección múltiple, avisos y desbloqueo que conserva bloqueos individuales (${width}px)`, async ({ page, request }, info) => {
    test.setTimeout(60000)
    const c = datos.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    let fecha = sumarDias(c.desde, 3)
    while ([0, 6].includes(new Date(`${fecha}T12:00:00Z`).getUTCDay()) || festivoNacional(fecha)) fecha = sumarDias(fecha, 1)
    await pool.query("UPDATE horarios_atencion SET hora_cierre='16:00' WHERE id_clinica=$1", [c.id])
    await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
      VALUES($1,$2,'18:00','20:00')`, [c.id, new Date(`${fecha}T12:00:00Z`).getUTCDay()])
    const paciente = await pacienteDePrueba(page)
    try {
      const ids = {}
      for (const hora of ['09:00', '10:00', '11:00', '12:00', '13:00', '18:00']) {
        const { rows: [cupo] } = await pool.query(`INSERT INTO espacios_disponibles
          (id_clinica_servicio,fecha_hora_inicio,habilitado,es_complementario)
          VALUES($1,($2::date+$3::time) AT TIME ZONE 'America/Mexico_City',$4,$5) RETURNING id_espacio`,
        [c.cs, fecha, hora, hora !== '12:00', hora === '18:00'])
        ids[hora] = cupo.id_espacio
      }
      for (const hora of ['09:00', '13:00']) {
        await pool.query('INSERT INTO citas(id_usuario,id_espacio) VALUES($1,$2)', [paciente.id, ids[hora]])
      }
      await page.goto('/mi-clinica/agenda')
      const detalle = await elegirDia(page, fecha)
      await expect(detalle.getByText('Complementario', { exact: true })).toBeVisible()
      await expect(detalle.getByText('Reservado', { exact: true })).toHaveCount(2)
      await expect(detalle.getByText('Bloqueado individualmente', { exact: true })).toHaveCount(1)
      await expect(page.getByRole('list', { name: 'Leyenda de estados' })).toBeVisible()
      for (const hora of ['09:00', '11:00', '13:00']) {
        await detalle.getByRole('checkbox', { name: new RegExp(`^Seleccionar ${hora} ·`) }).check()
      }
      await detalle.getByRole('button', { name: 'Bloquear seleccionados', exact: true }).click()
      let dialogo = page.getByRole('dialog', { name: '¿Bloquear 3 horarios?', exact: true })
      await expect(dialogo).toContainText('Citas futuras afectadas: 2.')
      await dialogo.getByRole('button', { name: 'Volver', exact: true }).click()
      expect((await pool.query(`SELECT count(*)::int n FROM citas WHERE id_usuario=$1 AND estado='confirmada'`,
        [paciente.id])).rows[0].n).toBe(2)
      await detalle.getByRole('button', { name: 'Bloquear seleccionados', exact: true }).click()
      dialogo = page.getByRole('dialog', { name: '¿Bloquear 3 horarios?', exact: true })
      await dialogo.getByRole('button', { name: 'Confirmar bloqueo', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Citas canceladas: 2.' })).toBeVisible()
      await expect(detalle.getByText('Bloqueado individualmente', { exact: true })).toHaveCount(4)
      const leerDisponibles = async () => {
        const r = await request.get(`${api}/api/clinicas/${c.id}/espacios?desde=${fecha}&hasta=${fecha}`, {
          headers: { Authorization: `Bearer ${paciente.token}` },
        })
        expect(r.status()).toBe(200)
        return (await r.json()).espacios.map(e => e.id_espacio)
      }
      expect(await leerDisponibles()).toEqual([ids['10:00'], ids['18:00']])
      await detalle.getByRole('button', { name: 'Bloquear día', exact: true }).click()
      dialogo = page.getByRole('dialog', { name: `¿Bloquear el día ${fecha}?`, exact: true })
      await expect(dialogo).toContainText('Citas futuras afectadas: 0.')
      await dialogo.getByRole('button', { name: 'Confirmar bloqueo', exact: true }).click()
      await expect(detalle.getByRole('button', { name: 'Desbloquear día', exact: true })).toBeVisible()
      expect(await leerDisponibles()).toEqual([])
      await detalle.getByRole('button', { name: 'Desbloquear día', exact: true }).click()
      await expect(detalle.getByRole('button', { name: 'Bloquear día', exact: true })).toBeVisible()
      expect(await leerDisponibles()).toEqual([ids['10:00'], ids['18:00']])
      await detalle.getByRole('button', { name: /^Desbloquear horario 11:00 ·/ }).click()
      await expect(detalle.getByRole('button', { name: /^Bloquear horario 11:00 ·/ })).toBeVisible()
      expect(await leerDisponibles()).toEqual([ids['10:00'], ids['11:00'], ids['18:00']])
      expect((await pool.query(`SELECT count(*)::int n FROM avisos_cancelacion_cita ac
        JOIN citas ci USING(id_cita) WHERE ci.id_usuario=$1`, [paciente.id])).rows[0].n).toBe(2)
      await paciente.page.goto('/inicio')
      await paciente.page.getByRole('button', { name: /^Notificaciones de citas/ }).click()
      await expect(paciente.page.getByRole('listitem').filter({ hasText: 'Cancelada por la clínica' })).toHaveCount(2)
      await comprobarDistribucion(page)
      await page.screenshot({ path: info.outputPath(`calendario-${width}.png`), fullPage: true })
    } finally {
      await paciente.cerrar()
    }
  })
}

for (const width of [1280, 390]) {
  test(`#145: próximos 15 días, vista previa sin escritura y repetición sin duplicados (${width}px)`, async ({ page, request }, info) => {
    const c = datos.get(info.testId)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/mi-clinica/agenda')
    const seccion = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
    await expect(page.getByRole('heading', { name: 'Publicar un cupo', exact: true })).toHaveCount(0)
    await expect(seccion.getByRole('combobox', { name: 'Periodo', exact: true })).toHaveCount(0)
    await expect(seccion.getByLabel('Fecha inicial', { exact: true })).toHaveValue(c.desde)
    await expect(seccion.getByLabel('Fecha final', { exact: true })).toHaveValue(c.hasta)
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
    await expect(seccion.getByRole('button', { name: 'Ver vista previa' })).toBeEnabled()
    // ILE sigue disponible aunque ITS haya publicado su quincena.
    await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption({ label: 'Interrupción Legal del Embarazo (ILE)' })
    await expect(seccion.getByRole('button', { name: 'Ver vista previa' })).toBeEnabled()
    await page.reload()
    await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
    for (const d of ['Martes', 'Miércoles', 'Jueves', 'Viernes']) {
      await seccion.getByLabel(d, { exact: true }).uncheck()
    }
    await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
    await expect(seccion.getByText('No hay cupos nuevos para este periodo y selección de días.')).toBeVisible()
    await expect(seccion.getByRole('button', { name: 'Generar 0 cupos', exact: true })).toBeDisabled()
    expect(await count(c)).toBe(n)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await seccion.screenshot({ path: info.outputPath(`generacion-${width}.png`) })
  })
}

for (const dias of [1, 90, 365]) {
  test(`#145: publica un intervalo de ${dias} días y consulta sus cupos posteriores`, async ({ page }, info) => {
    const c = datos.get(info.testId)
    await page.setViewportSize({ width: dias === 90 ? 390 : 1280, height: 900 })
    let desde = sumarDias(c.desde, 3)
    while ([0, 6].includes(new Date(`${desde}T12:00:00Z`).getUTCDay()) || festivoNacional(desde)) desde = sumarDias(desde, 1)
    const hasta = sumarDias(desde, dias - 1)
    await page.goto('/mi-clinica/agenda')
    const seccion = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
    await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
    await seccion.getByLabel('Fecha inicial', { exact: true }).fill(desde)
    await seccion.getByLabel('Fecha final', { exact: true }).fill(hasta)
    await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
    const confirmar = seccion.getByRole('button', { name: /^Generar \d+ cupos$/ })
    await expect(confirmar).toBeEnabled()
    const total = Number((await confirmar.innerText()).match(/\d+/)[0])
    expect(total).toBeGreaterThan(0)
    if (dias === 1) expect(total).toBe(2)
    expect(await count(c)).toBe(0)
    if (dias > 15) {
      const navegacion = seccion.getByRole('navigation', { name: 'Días de la vista previa' })
      await navegacion.getByRole('button', { name: 'Días siguientes' }).click()
      await expect(navegacion).toContainText('Página 2')
      await expect(seccion.locator('.agenda-preview-dias li')).toHaveCount(15)
    }
    await comprobarDistribucion(page)
    await confirmar.click()
    await expect(seccion.getByRole('status')).toContainText(`Se generaron ${total} cupos`)
    expect(await count(c)).toBe(total)
    await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
    await expect(seccion.getByRole('button', { name: 'Generar 0 cupos', exact: true })).toBeDisabled()
    expect(await count(c)).toBe(total)
    if (dias !== 365) return

    const { rows: [lejano] } = await pool.query(`SELECT id_espacio,
      (fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date::text AS fecha
      FROM espacios_disponibles WHERE id_clinica_servicio=$1
        AND fecha_hora_inicio >= ($2::date+100)::timestamp AT TIME ZONE 'America/Mexico_City'
      ORDER BY fecha_hora_inicio LIMIT 1`, [c.cs, c.desde])
    const cupos = await elegirDia(page, lejano.fecha)
    await expect(cupos.getByRole('checkbox', { name: /^Seleccionar 08:00 ·/ })).toBeVisible()

    const correo = `intervalo-${randomUUID()}@example.invalid`
    const password = `AgendaSegura!${randomUUID()}`
    const hash = await bcrypt.hash(password, 4)
    const { rows: [usuario] } = await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
      VALUES($1,$2,now()) RETURNING id_usuario`, [correo, hash])
    const contextoPaciente = await page.context().browser().newContext({ baseURL: 'http://127.0.0.1:5179' })
    const paciente = await contextoPaciente.newPage()
    try {
      const login = await fetch(`${api}/api/auth/login-usuario`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, password }),
      })
      expect(login.status).toBe(200)
      const body = await login.json()
      await paciente.addInitScript(s => localStorage.setItem('puntoax-sesion', JSON.stringify(s)), {
        tipo: 'usuario', cuenta: body.usuario, token: body.token, iniciada_en: Date.now(), politica: body.sesion_politica,
      })
      await paciente.setViewportSize({ width: 390, height: 844 })
      await paciente.goto('/agendar-cita')
      await paciente.getByRole('button', { name: 'Centro o unidad de salud', exact: true }).click()
      await paciente.getByRole('option', { name: /Centro de prueba agenda/ }).click()
      await paciente.getByLabel('Nombre(s) *', { exact: true }).fill('Mariana')
      await paciente.getByLabel('Apellidos *', { exact: true }).fill('López Ruiz')
      await paciente.getByLabel('Teléfono de México (+52) *', { exact: true }).fill('9511234567')
      await paciente.getByRole('button', { name: 'Elegir fecha y hora' }).click()
      await paciente.getByLabel('Consultar disponibilidad desde', { exact: true }).fill(lejano.fecha)
      await paciente.getByRole('button', { name: 'Consultar disponibilidad', exact: true }).click()
      await paciente.getByRole('button', { name: /Servicio solicitado en/ }).click()
      await paciente.getByRole('option').filter({ hasText: 'ITS' }).click()
      const fechas = paciente.getByRole('radiogroup', { name: 'Fechas disponibles', exact: true })
      await expect(fechas.getByRole('radio').first()).toBeVisible()
      expect(await paciente.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await fechas.getByRole('radio').first().click()
      await paciente.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true })
        .getByRole('radio', { name: '08:00 h', exact: true }).click()
      await paciente.getByRole('button', { name: 'Revisar y confirmar' }).click()
      await paciente.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
      await paciente.getByRole('dialog').getByRole('button', { name: 'Sí, confirmar cita' }).click()
      await expect(paciente.getByRole('heading', { name: 'Tu cita ha sido confirmada.' })).toBeVisible()
      const { rows: citas } = await pool.query(`SELECT estado FROM citas WHERE id_usuario=$1 AND id_espacio=$2`,
        [usuario.id_usuario, lejano.id_espacio])
      expect(citas).toEqual([{ estado: 'confirmada' }])
    } finally {
      await contextoPaciente.close()
      await pool.query("DELETE FROM sesiones_activas WHERE rol='usuario' AND cuenta_id=$1", [usuario.id_usuario])
      await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [usuario.id_usuario])
    }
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
  const contextoPaciente = await page.context().browser().newContext({ baseURL: 'http://127.0.0.1:5179' })
  const paciente = await contextoPaciente.newPage()
  try {
    const fecha = new Date(Date.parse(`${c.desde}T12:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10)
    const { rows: [cupo] } = await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
      VALUES($1,($2::date+'09:00'::time) AT TIME ZONE 'America/Mexico_City') RETURNING id_espacio`, [c.cs, fecha])
    const { rows: [cita] } = await pool.query(`INSERT INTO citas(id_usuario,id_espacio)
      VALUES($1,$2) RETURNING id_cita`, [usuario.id_usuario, cupo.id_espacio])

    await page.goto('/mi-clinica/agenda')
    const seccion = await elegirDia(page, fecha)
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
    await expect(paciente.locator('.notif-badge')).toHaveCount(0)
    expect((await pool.query('SELECT visto_en FROM avisos_cancelacion_cita WHERE id_cita=$1', [cita.id_cita])).rows[0].visto_en).not.toBeNull()
  } finally {
    await contextoPaciente.close()
    await pool.query("DELETE FROM sesiones_activas WHERE rol='usuario' AND cuenta_id=$1", [usuario.id_usuario])
    await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [usuario.id_usuario])
  }
})

test('no confirma una vista previa antigua si cambia el horario guardado', async ({ page, request }, info) => {
  const c = datos.get(info.testId)
  await page.goto('/mi-clinica/agenda')
  const seccion = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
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

test('#145: valida fechas e invalida la vista previa al cambiar fechas o días; permite ampliar', async ({ page }, info) => {
  const c = datos.get(info.testId)
  await pool.query(`INSERT INTO agenda_quincenas(id_clinica_servicio,hasta) VALUES($1,$2::date+1)`, [c.cs, c.desde])
  await page.goto('/mi-clinica/agenda')
  const seccion = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
  await seccion.getByRole('combobox', { name: 'Servicio para generar cupos' }).selectOption(c.cs)
  await expect(seccion.getByRole('button', { name: 'Ver vista previa' })).toBeEnabled()
  await seccion.getByLabel('Fecha final', { exact: true }).fill(sumarDias(c.desde, -1))
  await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
  await expect(seccion.getByRole('alert')).toContainText('posterior a la fecha final')
  await seccion.getByLabel('Fecha inicial', { exact: true }).fill('')
  await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
  await expect(seccion.getByRole('alert')).toContainText('fechas válidas')
  await seccion.getByRole('button', { name: 'Usar próximos 15 días' }).click()
  await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
  const confirmar = seccion.getByRole('button', { name: /^Generar \d+ cupos$/ })
  await expect(confirmar).toBeEnabled()
  await seccion.getByLabel('Fecha final', { exact: true }).fill(sumarDias(c.desde, 89))
  await expect(confirmar).toHaveCount(0)
  await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
  await expect(confirmar).toBeEnabled()
  await seccion.getByLabel('Lunes', { exact: true }).uncheck()
  await expect(confirmar).toHaveCount(0)
  await seccion.getByRole('button', { name: 'Ver vista previa' }).click()
  await confirmar.click()
  await expect(seccion.getByRole('button', { name: 'Ver vista previa' })).toBeEnabled()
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

      const generacion = page.getByRole('region', { name: 'Generar cupos por intervalo', exact: true })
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
      const cupos = await elegirDia(page, sumarDias(c.desde, 3))
      await expect(cupos.getByRole('button', { name: /^Bloquear horario/ })).toBeVisible()
      await comprobarDistribucion(page)
      await cupos.getByRole('button', { name: /^Bloquear horario/ }).tap()
      await page.getByRole('dialog').getByRole('button', { name: 'Confirmar bloqueo', exact: true }).tap()
      await expect(cupos.getByRole('button', { name: /^Desbloquear horario/ })).toBeVisible()
      await page.screenshot({ path: info.outputPath(`agenda-${width}x${height}-cupos.png`), fullPage: true })
    })
  }
})

async function comprobarDistribucion(page) {
  await expect(page.getByRole('region', { name: 'Calendario de agenda', exact: true })).toBeVisible()
  const fallos = await page.locator('main').evaluate(main => {
    const errores = []
    const tactil = matchMedia('(max-width: 820px), (hover: none) and (pointer: coarse)').matches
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
        if (tactil && parseFloat(getComputedStyle(input).fontSize) < 16) errores.push('Campo de hora menor a 16 px')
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
      if (tactil && visible(el) && bordes(el).height < 44) errores.push(`Control táctil menor a 44 px: ${el.className}`)
    }
    return errores
  })
  expect(fallos).toEqual([])
}
