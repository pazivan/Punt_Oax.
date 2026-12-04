const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo la base aislada puntoax_s4_test_agenda en 127.0.0.1:55491.');
}
const pool = require('../db');
const app = require('../servidor');
const { crearSesionActiva } = require('../auth');
const { resolverSolicitud, consultarSolicitud } = require('../adminClinicas');
let servidor, base;
const creadas = [];

before(async () => {
  // Preparar previamente esta BD con generador-cupos.integracion.cjs (esquema 018).
  await pool.query('SELECT 1 FROM agenda_quincenas LIMIT 1');
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  for (const id of creadas) {
    await pool.query("DELETE FROM sesiones_activas WHERE rol='clinica' AND cuenta_id=$1", [id]);
    await pool.query('DELETE FROM clinicas_documentos WHERE id_clinica=$1', [id]);
    await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [id]);
  }
  await pool.end();
});
async function centro() {
  const id = (await pool.query(`INSERT INTO clinicas(nombre,correo_verificado_en,municipio_clave)
    VALUES('Centro sintético requisitos',now(),'20067') RETURNING id_clinica`)).rows[0].id_clinica;
  creadas.push(id);
  const { token } = await crearSesionActiva(pool, { id, correo: `${id}@example.invalid`, rol: 'clinica' });
  return { id, token };
}
async function api(c, ruta = '/api/clinicas/mi-ficha', body, method = body ? 'PUT' : 'GET') {
  const r = await fetch(base + ruta, { method,
    headers: { 'Content-Type': 'application/json', ...(c?.token ? { Authorization: `Bearer ${c.token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json() };
}
const servicios = (its = 'Indicaciones ITS\nSegunda línea', ile = 'Indicaciones ILE') => [
  { categoria: 'its', detalle: 'Pruebas de ITS', requisitos: its, modalidad_atencion: 'gratuita' },
  { categoria: 'ile', detalle: 'Orientación ILE', requisitos: ile, modalidad_atencion: 'de_pago' },
];
const requisitos = body => Object.fromEntries(body.servicios.map(s => [s.categoria.toLowerCase(), s.requisitos]));

test('borrador crea, recarga, modifica y elimina requisitos sin cruzar servicios', async () => {
  const c = await centro();
  const guardado = await api(c, undefined, { servicios: servicios('  ITS\nLínea dos  ') });
  assert.equal(guardado.status, 200);
  assert.deepEqual(requisitos(guardado.body), { its: 'ITS\nLínea dos', ile: 'Indicaciones ILE' });
  assert.deepEqual(requisitos((await api(c)).body), requisitos(guardado.body));
  // Clientes antiguos que no envían el nuevo campo no borran los datos existentes.
  const legado = await api(c, undefined, { servicios: servicios().map(({ categoria, detalle }) => ({ categoria, detalle })) });
  assert.deepEqual(requisitos(legado.body), requisitos(guardado.body));
  const borrado = await api(c, undefined, { servicios: servicios(null, 'Nuevas indicaciones ILE') });
  assert.equal(borrado.status, 200);
  assert.deepEqual(requisitos(borrado.body), { its: null, ile: 'Nuevas indicaciones ILE' });
  const vacio = await api(c, undefined, { servicios: servicios('   ', '') });
  assert.deepEqual(requisitos(vacio.body), { its: null, ile: null });
});

test('rechaza tipos y longitudes inválidos sin escribir parte de la ficha', async () => {
  const c = await centro();
  await api(c, undefined, { servicios: servicios() });
  for (const invalido of [[], {}, 9, true, 'A'.repeat(2001)]) {
    const r = await api(c, undefined, { descripcion: 'No se debe guardar', servicios: servicios(invalido) });
    assert.equal(r.status, 400, JSON.stringify(invalido));
    assert.ok(r.body.campos.servicios);
    const recarga = await api(c);
    assert.equal(recarga.body.clinica.descripcion, null);
    assert.equal(requisitos(recarga.body).its, 'Indicaciones ITS\nSegunda línea');
  }
  assert.equal((await api(c, undefined, { servicios: servicios('A'.repeat(2000)) })).status, 200);
  assert.equal((await api(null, undefined, { servicios: servicios() })).status, 401);
});

test('la postulación conserva requisitos en el snapshot del administrador y tras aprobar', async () => {
  const c = await centro();
  const completo = await api(c, undefined, {
    nombre: 'Centro sintético requisitos', tipo_institucion: 'ong', descripcion: 'Solo pruebas locales',
    telefono: '+529511234567', correo_contacto: 'requisitos@example.invalid',
    municipio_clave: '20067', direccion: 'Domicilio sintético', latitud: 17.0654, longitud: -96.7236,
    servicios: servicios(), horarios: [{ dia_semana: 1, apertura: '08:00', cierre: '12:00' }],
  });
  assert.equal(completo.status, 200);
  await pool.query(`INSERT INTO clinicas_documentos(id_clinica,nombre_original,mime,tamano_bytes,clave_almacenamiento,sha256)
    VALUES($1,'respaldo-sintetico.pdf','application/pdf',20,$2,$3)`, [c.id, randomUUID(), '0'.repeat(64)]);
  const enviada = await api(c, '/api/clinicas/mi-ficha/postulacion', {}, 'POST');
  assert.equal(enviada.status, 201, JSON.stringify(enviada.body));
  const solicitud = await consultarSolicitud(pool, enviada.body.solicitud.id_solicitud);
  assert.deepEqual(requisitos(solicitud.body.solicitud.datos_ficha), { its: 'Indicaciones ITS\nSegunda línea', ile: 'Indicaciones ILE' });
  assert.deepEqual(solicitud.body.solicitud.datos_ficha.servicios.map(s => s.modalidad_atencion).sort(), ['de_pago', 'gratuita']);
  assert.equal((await api(c, undefined, { servicios: servicios('Cambio pendiente') })).status, 409);
  const aprobada = await resolverSolicitud(pool, enviada.body.solicitud.id_solicitud, { decision: 'aprobar' });
  assert.equal(aprobada.status, 200);
  assert.deepEqual(requisitos((await api(c)).body), { its: 'Indicaciones ITS\nSegunda línea', ile: 'Indicaciones ILE' });
});

test('clínica aprobada envía requisitos a revisión, nunca los publica por datos-publicados', async () => {
  const c = await centro();
  await api(c, undefined, { servicios: servicios() });
  await pool.query("UPDATE clinicas SET estado_publicacion='aprobada' WHERE id_clinica=$1", [c.id]);
  const ficha = (await api(c)).body;
  const its = ficha.servicios.find(s => s.categoria === 'ITS').id_servicio;
  const url = '/api/clinicas/mi-ficha/datos-publicados';
  const cambiado = await api(c, url, { servicios: [{ id_servicio: its, requisitos: 'Indicaciones nuevas' }] }, 'PATCH');
  assert.equal(cambiado.status, 409);
  assert.equal(cambiado.body.codigo, 'REQUIERE_REVISION');
  assert.deepEqual(requisitos((await api(c)).body), { its: 'Indicaciones ITS\nSegunda línea', ile: 'Indicaciones ILE' });
  const solicitud = await api(c, '/api/clinicas/mi-ficha/solicitud-actualizacion', {
    motivo: 'Actualizar requisitos confirmados', servicios: [{ categoria: 'its', id_servicio: its, requisitos: 'Indicaciones nuevas' }],
  }, 'POST');
  assert.equal(solicitud.status, 201, JSON.stringify(solicitud.body));
  assert.equal((await resolverSolicitud(pool, solicitud.body.solicitud.id_solicitud, { decision: 'aprobar' })).status, 200);
  assert.deepEqual(requisitos((await api(c)).body), { its: 'Indicaciones nuevas', ile: 'Indicaciones ILE' });
  assert.equal((await api(c, undefined, { servicios: servicios() })).status, 409);
  const rechazado = await api(c, url, { servicios: [
    { id_servicio: its, requisitos: 'No se debe guardar' }, { id_servicio: randomUUID(), requisitos: 'Ajeno' },
  ] }, 'PATCH');
  assert.equal(rechazado.status, 409);
  assert.equal(requisitos((await api(c)).body).its, 'Indicaciones nuevas');
  const borrar = await api(c, '/api/clinicas/mi-ficha/solicitud-actualizacion', {
    motivo: 'Retirar indicaciones desactualizadas', servicios: [{ categoria: 'its', id_servicio: its, requisitos: null }],
  }, 'POST');
  assert.equal(borrar.status, 201);
  assert.equal((await resolverSolicitud(pool, borrar.body.solicitud.id_solicitud, { decision: 'aprobar' })).status, 200);
  assert.deepEqual(requisitos((await api(c)).body), { its: null, ile: 'Indicaciones ILE' });
});
