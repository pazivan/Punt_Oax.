import { test, expect } from './fixturesAgenda.mjs'

const horario = 'Lunes a viernes de 08:00 a 15:00 horas'
const idCita = 'c62e1cd3-6d5e-438b-a292-d9678f2737e8'
const referencia = 'CIT-234567'
const centro = {
  id_clinica: '11111111-1111-4111-8111-111111111111',
  nombre: 'Centro de Salud con Servicios Ampliados Tlalixtac de Cabrera',
  municipio: 'Tlalixtac de Cabrera',
  direccion: 'Camino del Rancho No. 713, San Miguel 2.ª Sección',
  horario,
  horarios: [],
  latitud: 17.0610153,
  longitud: -96.6503594,
  ubicacion_confirmada: true,
  acepta_citas: true,
  servicios: ['Interrupción Legal del Embarazo (ILE)'],
  categorias: ['ILE'],
  servicios_detallados: [{
    id_clinica_servicio: '22222222-2222-4222-8222-222222222222',
    nombre: 'Interrupción Legal del Embarazo (ILE)',
    detalle_servicio: 'Servicio listado en el directorio de aborto seguro de la institución.',
    requisitos: 'Contactar previamente para confirmar disponibilidad.',
    modalidad_atencion: null,
  }],
}

async function preparar(page) {
  await page.addInitScript(() => {
    localStorage.setItem('puntoax-sesion', JSON.stringify({
      token: 'token-simulado-solo-en-pruebas', tipo: 'usuario', iniciada_en: Date.now(),
      cuenta: { id: 'paciente-prueba', nombre: 'Paciente', apellidos: 'Prueba', correo: 'paciente@example.com', telefono: '+529511234567' },
    }))
    localStorage.setItem('puntoax-sesion-compartida', '1')
  })
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const { pathname } = new URL(route.request().url())
    const json = (datos, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(datos) })
    if (pathname === '/api/auth/perfil') return json({ usuarioAutenticado: { id: 'paciente-prueba', rol: 'usuario' } })
    if (pathname === '/api/auth/actividad') return json({})
    if (pathname === '/api/notificaciones/pendientes') return json({ pendientes: 0 })
    if (pathname === '/api/clinicas') return json([centro])
    if (pathname.endsWith('/espacios')) {
      const fecha = new Date()
      fecha.setUTCDate(fecha.getUTCDate() + 5)
      fecha.setUTCHours(16, 0, 0, 0)
      return json({ clinica: centro, espacios: [{
        id_espacio: '33333333-3333-4333-8333-333333333333',
        id_clinica_servicio: centro.servicios_detallados[0].id_clinica_servicio,
        nombre_servicio: centro.servicios[0], categoria: 'ILE',
        fecha_hora_inicio: fecha.toISOString(), disponible: true, habilitado: true,
      }] })
    }
    if (pathname === '/api/citas') {
      return json(route.request().method() === 'POST'
        ? { mensaje: 'Cita agendada.', cita: { id_cita: idCita, codigo_referencia: referencia, estado: 'confirmada',
          nombre_clinica: centro.nombre, direccion_clinica: centro.direccion,
          nombre_servicio: centro.servicios[0], paciente_nombre: 'Paciente', paciente_apellidos: 'Prueba',
          requisitos: centro.servicios_detallados[0].requisitos } }
        : { citas: [] })
    }
    throw new Error(`Petición no prevista en la prueba: ${pathname}`)
  })
  // La prueba no depende del servicio externo de teselas.
  await page.route('https://*.tile.openstreetmap.org/**', route => route.abort())
}

for (const width of [1280, 390]) {
  test(`el marcador, tarjeta y ficha comparten horario y muestran servicios con formato (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await preparar(page)
    await page.goto('/mapa')
    await expect(page.locator('.mapa-card-schedule-text')).toHaveText(horario)
    await page.locator('.leaflet-marker-icon').first().click()
    await expect(page.locator('.puntoax-horario-resumen')).toHaveText(horario)
    await page.getByRole('button', { name: 'Ver ficha completa', exact: true }).click()
    await expect(page.locator('.detalle-data-value').filter({ hasText: horario })).toBeVisible()
    const servicio = page.locator('.detalle-servicio-card')
    await expect(servicio.getByRole('heading', { name: centro.servicios[0], exact: true })).toBeVisible()
    await expect(servicio.locator('dt')).toHaveText(['Requisitos', 'Modalidad de atención'])
    await expect(servicio.locator('dd')).toHaveText([
      centro.servicios_detallados[0].requisitos, 'No registrada; confirma con el centro.',
    ])
    await expect(servicio.locator('.detalle-servicio-descripcion')).toHaveText(centro.servicios_detallados[0].detalle_servicio)
    await expect(page.getByText('No especificados', { exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`ficha-${width}.png`), fullPage: true })
  })

  test(`la confirmación muestra la referencia CIT persistente sin sustituir el UUID interno (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await preparar(page)
    await page.goto('/agendar-cita')
    await page.getByRole('button', { name: 'Centro o unidad de salud', exact: true }).click()
    await page.getByRole('option', { name: centro.nombre, exact: true }).click()
    await page.getByRole('button', { name: 'Elegir fecha y hora', exact: true }).click()
    await page.getByRole('button', { name: /Servicio solicitado en/ }).click()
    await page.getByRole('option', { name: /Interrupción Legal/ }).click()
    await page.getByRole('radiogroup', { name: 'Horarios disponibles', exact: true }).getByRole('radio').first().click()
    await page.getByRole('button', { name: 'Revisar y confirmar', exact: true }).click()
    await page.getByRole('button', { name: 'Confirmar cita', exact: true }).click()
    const peticion = page.waitForRequest(r => new URL(r.url()).pathname === '/api/citas' && r.method() === 'POST')
    await page.getByRole('button', { name: 'Sí, confirmar cita', exact: true }).click()
    expect((await peticion).postDataJSON().id_espacio).toBe('33333333-3333-4333-8333-333333333333')
    await expect(page.locator('.agendar-referencia')).toHaveText(referencia)
    await expect(page.locator('.agendar-folio')).toContainText(idCita)
    await expect(page.locator('.agendar-form-title')).not.toContainText(idCita)
    await expect(page.locator('.agendar-referencia')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`folio-${width}.png`), fullPage: true })
  })
}
