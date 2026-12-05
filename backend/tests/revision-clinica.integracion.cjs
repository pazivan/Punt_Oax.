const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

if (process.env.PUNTOAX_TEST_DB !== '1' || process.env.PGDATABASE !== 'puntoax_s4_test_agenda' ||
    process.env.PGHOST !== '127.0.0.1' || process.env.PGPORT !== '55491') {
  throw new Error('Solo BD aislada puntoax_s4_test_agenda en 127.0.0.1:55491.');
}
const pool = require('../db');
const app = require('../servidor');
const { crearSesionActiva } = require('../auth');
const { festivoNacional } = require('../agendaClinica');
const { sumarDias } = require('../generadorCupos');
let servidor, base, admin, carpeta;
const clinicas = [], pacientes = [];
const raiz = '/api/clinicas/mi-ficha';
const documento = Buffer.from('%PDF-1.4\nRespaldo sintetico de prueba\n%%EOF\n');

before(async () => {
  await pool.query('SELECT propuesto FROM clinicas_documentos LIMIT 1');
  carpeta = await fs.mkdtemp(path.join(os.tmpdir(), 'puntoax-revision-privada-'));
  await fs.chmod(carpeta, 0o700);
  process.env.DOCUMENTS_PRIVATE_DIR = carpeta;
  const id = (await pool.query(`INSERT INTO administradores(nombre,correo,password_hash,correo_verificado_en)
    VALUES('Admin sintético',$1,$2,now()) RETURNING id_administrador`, [`${randomUUID()}@example.invalid`, 'x'.repeat(60)])).rows[0].id_administrador;
  admin = { id, ...(await crearSesionActiva(pool, { id, correo: `${id}@example.invalid`, rol: 'administrador' })) };
  servidor = app.listen(0, '127.0.0.1');
  await new Promise(resolve => servidor.once('listening', resolve));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(async () => {
  if (servidor) await new Promise(resolve => servidor.close(resolve));
  for (const id of clinicas) {
    await pool.query(`DELETE FROM citas WHERE id_espacio IN (SELECT ed.id_espacio FROM espacios_disponibles ed
      JOIN clinicas_servicios cs USING(id_clinica_servicio) WHERE cs.id_clinica=$1)`, [id]);
    await pool.query('DELETE FROM clinicas_documentos WHERE id_clinica=$1', [id]);
    await pool.query("DELETE FROM sesiones_activas WHERE cuenta_id=$1 AND rol='clinica'", [id]);
    await pool.query('DELETE FROM clinicas WHERE id_clinica=$1', [id]);
  }
  for (const id of pacientes) await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [id]);
  if (admin) {
    await pool.query("DELETE FROM sesiones_activas WHERE cuenta_id=$1 AND rol='administrador'", [admin.id]);
    await pool.query('DELETE FROM administradores WHERE id_administrador=$1', [admin.id]);
  }
  if (carpeta) {
    for (const archivo of await fs.readdir(carpeta)) await fs.unlink(path.join(carpeta, archivo));
    await fs.rmdir(carpeta);
  }
  await pool.end();
});

async function api(c, ruta, body, method = body === undefined ? 'GET' : 'POST') {
  const multipart = body instanceof FormData;
  const r = await fetch(base + ruta, { method, headers: {
    ...(c?.token ? { Authorization: `Bearer ${c.token}` } : {}),
    ...(multipart ? {} : { 'Content-Type': 'application/json' }),
  }, ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}
async function centro() {
  const id = (await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,correo_verificado_en,
    tipo_institucion,descripcion,telefono,correo_contacto,sitio_web,municipio_clave,direccion,codigo_postal,ubicacion_geo)
    VALUES('Centro sintético revisión','aprobada',now(),'ong','Descripción aprobada','+529511234567',
    'anterior@example.invalid','https://example.org','20067','Dirección aprobada','68000',
    ST_SetSRID(ST_MakePoint(-96.7236,17.0654),4326)::geography) RETURNING id_clinica`)).rows[0].id_clinica;
  clinicas.push(id);
  await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio,detalle_servicio,requisitos,modalidad_atencion)
    SELECT $1,id_servicio,'Detalle aprobado','Requisitos aprobados','de_pago'
    FROM servicios WHERE nombre IN ('Detección de ITS','Interrupción Legal del Embarazo (ILE)') AND activo`, [id]);
  await pool.query(`INSERT INTO horarios_atencion(id_clinica,dia_semana,hora_apertura,hora_cierre)
    SELECT $1,d,'08:00'::time,'12:00'::time FROM generate_series(0,6) d`, [id]);
  return { id, ...(await crearSesionActiva(pool, { id, correo: `${id}@example.invalid`, rol: 'clinica' })) };
}
const ficha = async c => (await api(c, raiz)).body;
const solicitar = (c, cambios) => api(c, `${raiz}/solicitud-actualizacion`, { motivo: 'Actualización sintética verificada', ...cambios });
const resolver = (id, decision = 'aprobar') => api(admin, `/api/admin/solicitudes/${id}`,
  { decision, ...(decision === 'rechazar' ? { observaciones: 'No se acredita el cambio solicitado.' } : {}) }, 'PATCH');
const its = f => f.servicios.find(s => s.categoria === 'ITS');

test('cada propiedad sensible se conserva pendiente y se aplica solo al aprobar', async () => {
  const casos = [
    ['nombre', { nombre: 'Nombre revisado' }, f => f.clinica.nombre === 'Nombre revisado'],
    ['tipo_institucion', { tipo_institucion: 'privada' }, f => f.clinica.tipo_institucion === 'privada'],
    ['telefono', { telefono: '+529511234568' }, f => f.clinica.telefono === '+529511234568'],
    ['correo_contacto', { correo_contacto: 'nuevo@example.invalid' }, f => f.clinica.correo_contacto === 'nuevo@example.invalid'],
    ['sitio_web', { sitio_web: 'https://nuevo.example.org' }, f => f.clinica.sitio_web === 'https://nuevo.example.org'],
    ['descripcion', { descripcion: 'Descripción\nrevisada' }, f => f.clinica.descripcion === 'Descripción\nrevisada'],
    ['localidad', { localidad: 'Localidad revisada' }, f => f.clinica.localidad === 'Localidad revisada'],
    ['direccion', { direccion: 'Nueva dirección' }, f => f.clinica.direccion === 'Nueva dirección'],
    ['codigo_postal', { codigo_postal: '68001' }, f => f.clinica.codigo_postal === '68001'],
    ['municipio', { municipio_clave: '20068', latitud: 16.7915, longitud: -96.6745, codigo_postal: '71510' },
      f => f.clinica.municipio_clave === '20068' && f.clinica.codigo_postal === '71510' && f.clinica.latitud === 16.7915],
    ['ubicacion', { latitud: 17.07, longitud: -96.72 }, f => f.clinica.latitud === 17.07],
    ['ubicacion_maps_url', { ubicacion_maps_url: 'https://maps.google.com/?q=17.07,-96.72' }, f => f.clinica.ubicacion_maps_url?.includes('17.07')],
    ['detalle_servicio', { servicios: [{ categoria: 'its', detalle_servicio: 'Detalle revisado' }] }, f => its(f).detalle_servicio === 'Detalle revisado'],
    ['requisitos', { servicios: [{ categoria: 'its', requisitos: 'Requisitos\nrevisados' }] }, f => its(f).requisitos === 'Requisitos\nrevisados'],
    ['modalidad_atencion', { servicios: [{ categoria: 'its', modalidad_atencion: 'gratuita' }] }, f => its(f).modalidad_atencion === 'gratuita'],
    ['requiere_cita', { servicios: [{ categoria: 'its', requiere_cita: false }] }, f => its(f).requiere_cita === false],
    ['enlaces_informacion', { enlaces_informacion: [{ titulo: 'Fuente revisada', url: 'https://example.org/guia' }] },
      f => f.clinica.enlaces_informacion?.[0]?.titulo === 'Fuente revisada'],
  ];
  for (const [campo, cambios, aplicado] of casos) {
    const c = await centro();
    const anterior = await ficha(c);
    const r = await solicitar(c, cambios);
    assert.equal(r.status, 201, `${campo}: ${JSON.stringify(r.body)}`);
    const pendiente = await ficha(c);
    assert.deepEqual(pendiente.clinica, { ...anterior.clinica, estado_ficha: 'pendiente_revision' }, campo);
    assert.deepEqual(pendiente.servicios, anterior.servicios, campo);
    assert.equal((await api(c, `/api/clinicas/${c.id}`)).status, 200, 'sigue en el directorio');
    assert.equal((await resolver(r.body.solicitud.id_solicitud)).status, 200, campo);
    const aprobada = await ficha(c);
    assert.ok(aplicado(aprobada), campo);
    assert.equal(aprobada.clinica.estado_publicacion, 'aprobada');
    assert.equal(aprobada.servicios.find(s => s.categoria === 'ILE').requisitos, 'Requisitos aprobados');
  }
});

test('rechazar conserva toda la publicación y permite corregir y volver a solicitar', async () => {
  const c = await centro(), anterior = await ficha(c);
  const r = await solicitar(c, { telefono: '+529511234568',
    servicios: [{ categoria: 'its', requisitos: null, modalidad_atencion: 'gratuita' }] });
  assert.equal(r.status, 201);
  assert.equal((await resolver(r.body.solicitud.id_solicitud, 'rechazar')).status, 200);
  const actual = await ficha(c);
  assert.deepEqual(actual.clinica, anterior.clinica);
  assert.deepEqual(actual.servicios, anterior.servicios);
  assert.equal((await solicitar(c, { servicios: [{ categoria: 'its', requisitos: null }] })).status, 201);
});

test('vaciar campos opcionales se revisa y el snapshot no cambia al resolver', async () => {
  const c = await centro(), anterior = await ficha(c);
  const r = await solicitar(c, { correo_contacto: null, sitio_web: '', descripcion: '',
    servicios: [{ categoria: 'its', requisitos: '', modalidad_atencion: null }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.solicitud.id_solicitud;
  const leerSnapshot = async () => (await pool.query('SELECT datos_ficha FROM solicitudes_clinicas WHERE id_solicitud=$1', [id])).rows[0].datos_ficha;
  const snapshot = await leerSnapshot();
  assert.equal(snapshot.datos_anteriores.correo_contacto, anterior.clinica.correo_contacto);
  assert.deepEqual((await ficha(c)).servicios, anterior.servicios);
  assert.equal((await resolver(id)).status, 200);
  const actual = await ficha(c);
  for (const campo of ['correo_contacto', 'sitio_web', 'descripcion']) assert.equal(actual.clinica[campo], null);
  for (const campo of ['requisitos', 'modalidad_atencion']) assert.equal(its(actual)[campo], null);
  assert.equal(its(actual).detalle_servicio, its(anterior).detalle_servicio);
  assert.equal(actual.clinica.telefono, anterior.clinica.telefono);
  assert.deepEqual(await leerSnapshot(), snapshot);
});

test('las rutas antiguas, otros roles y solicitudes manipuladas no publican datos', async () => {
  const c = await centro(), f = await ficha(c), sid = its(f).id_servicio;
  for (const cambios of [{ telefono: '+529511234568' }, { correo_contacto: 'nuevo@example.invalid' },
    { descripcion: 'Sin revisión' }, { sitio_web: 'https://example.org/nuevo' },
    ...['detalle_servicio', 'requisitos'].map(k => ({ servicios: [{ id_servicio: sid, [k]: 'Nuevo' }] })),
    { servicios: [{ id_servicio: sid, modalidad_atencion: 'gratuita' }] }, { servicios: [{ id_servicio: sid, requiere_cita: false }] }]) {
    const r = await api(c, `${raiz}/datos-publicados`, cambios, 'PATCH');
    assert.equal(r.status, 409);
    assert.equal(r.body.codigo, 'REQUIERE_REVISION');
  }
  assert.equal((await api(c, raiz, { descripcion: 'Sin revisión' }, 'PUT')).status, 409);
  assert.equal((await api(c, `${raiz}/enlaces`, { enlaces: [] }, 'PUT')).status, 409);
  for (const cambios of [{ estado_publicacion: 'aprobada' }, { servicios: [{ categoria: 'its', id_servicio: randomUUID(), requisitos: 'Ajeno' }] },
    { servicios: [{ categoria: 'its', modalidad_atencion: 'invalida' }] }, { servicios: [{ categoria: 'its', costo: 100 }] }, { servicios: [{ categoria: 'its', requiere_cita: 'sí' }] },
    { servicios: [{ categoria: 'its', requisitos: 'A'.repeat(2001) }] },
    { documentos_ids: [randomUUID()] }, { enlaces_informacion: [{ titulo: 'X', url: 'javascript:alert(1)' }] },
    { nombre: '\0' }, { motivo: 'Motivo\0inválido', descripcion: 'X' },
    { areas_servicio: [{ toString: null }] }, { servicios: [{ categoria: { toString: null }, requisitos: 'X' }] },
    { areas_servicio: {}, servicios: [{ categoria: 'ile', requisitos: 'X' }] }]) {
    assert.equal((await solicitar(c, cambios)).status, 400, JSON.stringify(cambios));
  }
  assert.equal((await solicitar(c, { descripcion: f.clinica.descripcion })).status, 400, 'sin cambios');
  assert.equal((await solicitar(null, { descripcion: 'X' })).status, 401);
  assert.equal((await api(c, '/api/admin/solicitudes')).status, 403);
  assert.deepEqual((await ficha(c)).servicios, f.servicios);
});

test('solicitudes y resoluciones concurrentes solo se aplican una vez', async () => {
  const c = await centro();
  const respuestas = await Promise.all([1, 2].map(n => solicitar(c, { descripcion: `Revisión ${n}` })));
  assert.deepEqual(respuestas.map(r => r.status).sort(), [201, 409]);
  const id = respuestas.find(r => r.status === 201).body.solicitud.id_solicitud;
  const resoluciones = await Promise.all([resolver(id), resolver(id)]);
  assert.deepEqual(resoluciones.map(r => r.status).sort(), [200, 409]);
});

test('aprobar una solicitud no vuelve a publicar una clínica suspendida', async () => {
  const c = await centro();
  const r = await solicitar(c, { descripcion: 'Descripción verificada' });
  await pool.query("UPDATE clinicas SET estado_publicacion='suspendida' WHERE id_clinica=$1", [c.id]);
  assert.equal((await resolver(r.body.solicitud.id_solicitud)).status, 200);
  const f = await ficha(c);
  assert.equal(f.clinica.estado_publicacion, 'suspendida');
  assert.equal(f.clinica.descripcion, 'Descripción verificada');
});

test('los respaldos nuevos son propuestas privadas; solo el dictamen cambia los vigentes', async () => {
  const c = await centro();
  const clave = randomUUID();
  await fs.writeFile(path.join(carpeta, clave), documento, { mode: 0o600 });
  const viejo = (await pool.query(`INSERT INTO clinicas_documentos
    (id_clinica,clave_almacenamiento,nombre_original,mime,tamano_bytes,sha256)
    VALUES($1,$2,'anterior.pdf','application/pdf',$3,$4) RETURNING id_documento`,
  [c.id, clave, documento.length, createHash('sha256').update(documento).digest('hex')])).rows[0].id_documento;
  const form = new FormData();
  form.append('documentos', new Blob([documento], { type: 'application/pdf' }), 'nuevo.pdf');
  const subida = await api(c, `${raiz}/documentos`, form);
  assert.equal(subida.status, 201, JSON.stringify(subida.body));
  assert.equal(subida.body.documentos[0].id_documento, viejo);
  const nuevo = subida.body.documentos_borrador[0].id_documento;
  assert.equal((await api(c, `${raiz}/documentos/${viejo}`, undefined, 'DELETE')).status, 409);
  const r = await solicitar(c, { documentos_ids: [nuevo] });
  assert.equal(r.status, 201);
  const detalle = await api(admin, `/api/admin/solicitudes/${r.body.solicitud.id_solicitud}`);
  assert.deepEqual(detalle.body.documentos.map(d => d.id_documento).sort(), [viejo, nuevo].sort());
  assert.equal((await api(c, `${raiz}/documentos/${nuevo}`, undefined, 'DELETE')).status, 409);
  assert.equal((await resolver(r.body.solicitud.id_solicitud)).status, 200);
  const f = await ficha(c);
  assert.deepEqual(f.documentos.map(d => d.id_documento), [nuevo]);
  assert.equal((await fs.stat(path.join(carpeta, clave))).size, documento.length, 'no se borra el archivo anterior');
  const r2 = await solicitar(c, { descripcion: 'Otro cambio' });
  const form2 = new FormData();
  form2.append('documentos', new Blob([documento], { type: 'application/pdf' }), 'otro.pdf');
  assert.equal((await api(c, `${raiz}/documentos`, form2)).status, 409);
  await resolver(r2.body.solicitud.id_solicitud, 'rechazar');
});

test('rechazar o retirar un respaldo propuesto no cambia los vigentes ni expone archivos', async () => {
  const c = await centro();
  const form = new FormData();
  form.append('documentos', new Blob([documento], { type: 'application/pdf' }), 'propuesta-rechazada.pdf');
  const subida = await api(c, `${raiz}/documentos`, form);
  assert.equal(subida.status, 201);
  const nuevo = subida.body.documentos_borrador[0].id_documento;
  assert.equal((await api(c, `/api/admin/documentos/${nuevo}`)).status, 403);
  assert.equal((await api(null, `/api/admin/documentos/${nuevo}`)).status, 401);
  const publico = await api(c, `/api/clinicas/${c.id}`);
  assert.ok(!JSON.stringify(publico.body).includes(nuevo));
  const r = await solicitar(c, { documentos_ids: [nuevo] });
  const id = r.body.solicitud.id_solicitud;
  assert.equal((await resolver(id, 'rechazar')).status, 200);
  assert.deepEqual((await ficha(c)).documentos, []);
  assert.equal((await api(c, `${raiz}/documentos/${nuevo}`, undefined, 'DELETE')).status, 200);
  assert.deepEqual((await ficha(c)).documentos_borrador, []);
  const detalle = await api(admin, `/api/admin/solicitudes/${id}`);
  assert.deepEqual(detalle.body.documentos.map(d => d.id_documento), [nuevo], 'historial conserva el respaldo rechazado');
  const fila = (await pool.query('SELECT vigente,propuesto,clave_almacenamiento FROM clinicas_documentos WHERE id_documento=$1', [nuevo])).rows[0];
  assert.equal(fila.vigente, false);
  assert.equal(fila.propuesto, false);
  assert.equal((await fs.stat(path.join(carpeta, fila.clave_almacenamiento))).size, documento.length);
});

test('si un servicio cambió, el dictamen revierte toda la transacción', async () => {
  const c = await centro(), anterior = await ficha(c);
  const r = await solicitar(c, { nombre: 'Nombre que no debe aplicarse',
    servicios: [{ categoria: 'its', requisitos: 'Requisitos que no deben aplicarse' }] });
  await pool.query('UPDATE clinicas_servicios SET activo=false WHERE id_clinica=$1 AND id_servicio=$2',
    [c.id, its(anterior).id_servicio]);
  const id = r.body.solicitud.id_solicitud;
  assert.equal((await resolver(id)).status, 409);
  assert.equal((await ficha(c)).clinica.nombre, anterior.clinica.nombre);
  assert.equal((await pool.query('SELECT estado FROM solicitudes_clinicas WHERE id_solicitud=$1', [id])).rows[0].estado, 'pendiente');
});

test('horarios, cupos y bloqueos siguen directos durante una revisión, sin perder reservas', async () => {
  const c = await centro(), f = await ficha(c);
  const cs = (await pool.query('SELECT id_clinica_servicio FROM clinicas_servicios WHERE id_clinica=$1 AND id_servicio=$2',
    [c.id, its(f).id_servicio])).rows[0].id_clinica_servicio;
  const hoy = (await pool.query("SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text hoy")).rows[0].hoy;
  let fecha = sumarDias(hoy, 3);
  while (festivoNacional(fecha)) fecha = sumarDias(fecha, 1);
  const ed = (await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
    VALUES($1,($2::date+'10:00'::time) AT TIME ZONE 'America/Mexico_City') RETURNING id_espacio`, [cs, fecha])).rows[0].id_espacio;
  const uid = (await pool.query("INSERT INTO usuarios(correo,password_hash) VALUES($1,$2) RETURNING id_usuario",
    [`${randomUUID()}@example.invalid`, 'x'.repeat(60)])).rows[0].id_usuario;
  pacientes.push(uid);
  const cita = (await pool.query('INSERT INTO citas(id_usuario,id_espacio) VALUES($1,$2) RETURNING id_cita', [uid, ed])).rows[0].id_cita;
  const r = await solicitar(c, { servicios: [{ categoria: 'its', requisitos: 'En revisión' }] });
  const horarios = Array.from({ length: 7 }, (_, dia_semana) => ({ dia_semana, apertura: '09:00', cierre: '13:00' }));
  assert.equal((await api(c, '/api/clinicas/mi-agenda/horarios', { horarios }, 'PUT')).status, 200);
  const body = { id_clinica_servicio: cs, desde: hoy, hasta: sumarDias(hoy, 14), dias_semana: [0, 1, 2, 3, 4, 5, 6] };
  const p = await api(c, '/api/clinicas/mi-agenda/generacion/previsualizar', body);
  assert.equal(p.status, 200);
  assert.equal((await api(c, '/api/clinicas/mi-agenda/generacion', { ...body, huella: p.body.huella })).status, 201);
  assert.equal((await resolver(r.body.solicitud.id_solicitud)).status, 200);
  assert.ok((await ficha(c)).horarios.every(h => h.apertura === '09:00' && h.cierre === '13:00'));
  assert.equal((await pool.query('SELECT estado FROM citas WHERE id_cita=$1', [cita])).rows[0].estado, 'confirmada');
  assert.equal((await api(c, '/api/clinicas/mi-agenda/bloqueos', { fecha: sumarDias(fecha, 1) })).status, 201);
});

test('alta y retiro de áreas esperan dictamen; el alta incluye los nuevos datos del servicio', async () => {
  const c = await centro();
  await pool.query(`DELETE FROM clinicas_servicios cs USING servicios s WHERE cs.id_servicio=s.id_servicio
    AND cs.id_clinica=$1 AND s.categoria='ILE'`, [c.id]);
  const r = await solicitar(c, { areas_servicio: ['its', 'ile'],
    servicios: [{ categoria: 'ile', detalle_servicio: 'Nuevo servicio revisado', requisitos: 'Requisitos nuevos', modalidad_atencion: 'gratuita', requiere_cita: false }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await ficha(c)).servicios.length, 1);
  assert.equal((await resolver(r.body.solicitud.id_solicitud)).status, 200);
  const ile = (await ficha(c)).servicios.find(s => s.categoria === 'ILE');
  assert.equal(ile.requisitos, 'Requisitos nuevos');
  assert.equal(ile.modalidad_atencion, 'gratuita');
  assert.equal(ile.requiere_cita, false);
  const quitar = await solicitar(c, { areas_servicio: ['ile'] });
  assert.equal((await ficha(c)).servicios.length, 2);
  await resolver(quitar.body.solicitud.id_solicitud);
  assert.equal((await ficha(c)).servicios.length, 1);
});

test('GET /api/clinicas/mi-perfil no queda eclipsado por /api/clinicas/:id', async () => {
  const propia = await centro();
  const aprobada = await api(propia, '/api/clinicas/mi-perfil');
  assert.equal(aprobada.status, 200, JSON.stringify(aprobada.body));
  assert.notEqual(aprobada.body.error, 'Identificador de clínica no válido');
  assert.equal(aprobada.body.clinica.id_clinica, propia.id);
  assert.equal(aprobada.body.clinica.estado_publicacion, 'aprobada');
  assert.ok(Array.isArray(aprobada.body.campos_solo_lectura));
  assert.ok(Array.isArray(aprobada.body.campos_editables_directos));

  const pendienteId = (await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,correo_verificado_en,
    tipo_institucion,municipio_clave,direccion)
    VALUES('Centro pendiente sintético','pendiente',now(),'ong','20067','Dirección pendiente') RETURNING id_clinica`)).rows[0].id_clinica;
  clinicas.push(pendienteId);
  const pendiente = { id: pendienteId,
    ...(await crearSesionActiva(pool, { id: pendienteId, correo: `${pendienteId}@example.invalid`, rol: 'clinica' })) };
  const denegada = await api(pendiente, '/api/clinicas/mi-perfil');
  assert.equal(denegada.status, 403, JSON.stringify(denegada.body));
  assert.equal(denegada.body.codigo, 'CLINICA_EN_POSTULACION');

  const ajena = await centro();
  const ajenaRes = await api(ajena, '/api/clinicas/mi-perfil');
  assert.equal(ajenaRes.status, 200, JSON.stringify(ajenaRes.body));
  assert.equal(ajenaRes.body.clinica.id_clinica, ajena.id);
  assert.notEqual(ajenaRes.body.clinica.id_clinica, propia.id);

  const uid = (await pool.query(`INSERT INTO usuarios(correo,password_hash,correo_verificado_en)
    VALUES($1,$2,now()) RETURNING id_usuario`, [`${randomUUID()}@example.invalid`, 'x'.repeat(60)])).rows[0].id_usuario;
  pacientes.push(uid);
  const usuario = { id: uid, ...(await crearSesionActiva(pool, { id: uid, correo: `${uid}@example.invalid`, rol: 'usuario' })) };
  assert.equal((await api(usuario, '/api/clinicas/mi-perfil')).status, 403);

  assert.equal((await api(null, '/api/clinicas/mi-perfil')).status, 401);
});
