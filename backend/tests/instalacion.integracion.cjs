const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Pool } = require('pg');
const { obtenerArchivosMigracion } = require('../scripts/migrador');
const { eliminarClinica, procesarArchivosPendientes } = require('../eliminarClinica');
const { consultarSolicitud, resolverSolicitud, obtenerDocumento } = require('../adminClinicas');
if (process.env.PUNTOAX_TEST_DB !== '1' || !process.env.PGDATABASE?.startsWith('puntoax_s4_test') ||
    process.env.PGHOST !== '127.0.0.1' || ['5432', '55441'].includes(process.env.PGPORT)) throw new Error('Solo PostgreSQL desechable local.');
const admin = new Pool({ database: 'postgres' });
const migrador = path.resolve(__dirname, '../scripts/migrador.js');
after(async () => { await admin.end(); await require('../db').end(); });
async function nueva(t) {
  const nombre = `puntoax_s4_test_inst_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE ${nombre}`);
  const db = new Pool({ database: nombre });
  t.after(async () => { await db.end(); await admin.query(`DROP DATABASE ${nombre}`); });
  return { nombre, db };
}
function ejecutar(nombre, modo, comando = 'up') {
  const env = { ...process.env, PGDATABASE: nombre, ALLOW_DEMO_SEEDS: '0' };
  if (modo === undefined) delete env.PUNTOAX_INSTALACION; else env.PUNTOAX_INSTALACION = modo;
  return spawnSync(process.execPath, [migrador, comando], { env, encoding: 'utf8' });
}
function exito(r) { assert.equal(r.status, 0, r.stdout + r.stderr); }
async function anterior(db, aplicada017) {
  for (const mig of obtenerArchivosMigracion().filter(m => m.version <= '019' && !['002', '017'].includes(m.version))) {
    await db.query(await fs.readFile(mig.upPath, 'utf8'));
    await db.query('INSERT INTO schema_migrations(version,nombre) VALUES($1,$2) ON CONFLICT DO NOTHING', [mig.version, mig.nombre]);
  }
  if (aplicada017) {
    // Estado de una instalación que YA aplicó la corrección histórica.
    await db.query(`CREATE TABLE clinicas_contactos_demo_017 (
      id_clinica uuid PRIMARY KEY REFERENCES clinicas(id_clinica), telefono_previo text,
      correo_previo text, telefono_asignado text, correo_asignado text, origen text)`);
    await db.query("INSERT INTO schema_migrations(version,nombre) VALUES('017','017_contactos_demostracion_clinicas')");
  }
}

test('instalación: requiere decisión explícita y demo sigue rechazando un catálogo incompleto', async t => {
  const { nombre, db } = await nueva(t);
  const indecisa = ejecutar(nombre);
  assert.notEqual(indecisa.status, 0);
  assert.match(indecisa.stderr, /Decide explícitamente/);
  const demo = ejecutar(nombre, 'demo');
  assert.notEqual(demo.status, 0);
  assert.match(demo.stderr, /query returned no rows/);
  assert.equal((await db.query("SELECT max(version) v FROM schema_migrations")).rows[0].v, '016');
  assert.equal((await db.query("SELECT to_regclass('clinicas_contactos_demo_017') t")).rows[0].t, null);
  assert.equal((await db.query("SELECT count(*)::int n FROM schema_migrations_decisiones")).rows[0].n, 0);
  exito(ejecutar(nombre, 'oficial'));
  assert.equal((await db.query('SELECT max(version) v FROM schema_migrations')).rows[0].v, '031');
});

test('instalación oficial vacía: esquema completo, sin personas/contactos ficticios y 017 no aplicada visible y persistente', async t => {
  const { nombre, db } = await nueva(t);
  const inicial = ejecutar(nombre, 'oficial'); exito(inicial);
  assert.match(inicial.stdout, /NO APLICABLE.*017/);
  for (const tabla of ['usuarios', 'clinicas', 'administradores']) {
    assert.equal((await db.query(`SELECT count(*)::int n FROM ${tabla}`)).rows[0].n, 0);
  }
  assert.equal((await db.query("SELECT count(*)::int n FROM schema_migrations WHERE version='017'")).rows[0].n, 0);
  const decisiones = (await db.query('SELECT * FROM schema_migrations_decisiones')).rows;
  assert.equal(decisiones.length, 1);
  assert.equal(decisiones[0].decision, 'no_aplicable');
  const repetida = ejecutar(nombre); exito(repetida);
  assert.match(repetida.stdout, /NO APLICABLE.*017/);
  assert.deepEqual((await db.query('SELECT * FROM schema_migrations_decisiones')).rows, decisiones);
  const status = ejecutar(nombre, undefined, 'status'); exito(status);
  assert.match(status.stdout, /NO APLICABLE.*017/);
  assert.notEqual(ejecutar(nombre, 'demo').status, 0, 'no convertir una instalación oficial a demo automáticamente');
});

for (const aplicada of [false, true]) {
  test(`upgrade 019→031 conserva catálogo, relaciones e histórico con 017 ${aplicada ? 'ya aplicada' : 'no aplicada'}`, async t => {
    const { nombre, db } = await nueva(t); await anterior(db, aplicada);
    const c = (await db.query(`INSERT INTO clinicas(nombre,municipio_clave,estado_publicacion,telefono,correo_contacto)
      VALUES('Centro sintético existente','20067','aprobada','+529511234567','centro@example.invalid') RETURNING id_clinica`)).rows[0].id_clinica;
    const legacy = (await db.query(`INSERT INTO clinicas(nombre,municipio_clave,municipio,tipo_institucion,estado_publicacion,telefono,correo_contacto)
      VALUES('Clínica legacy sintética','20067','Oaxaca de Juárez','publica','aprobada','+529511234568','legacy@example.invalid') RETURNING id_clinica`)).rows[0].id_clinica;
    const legacySolicitud = (await db.query(
      `INSERT INTO solicitudes_clinicas(id_clinica,estado,datos_ficha) VALUES($1,'aprobada','{}') RETURNING id_solicitud`, [legacy])).rows[0].id_solicitud;
    const u = (await db.query("INSERT INTO usuarios(correo,password_hash) VALUES('persona@example.invalid',repeat('x',60)) RETURNING id_usuario")).rows[0].id_usuario;
    const cs = (await db.query("INSERT INTO clinicas_servicios(id_clinica,id_servicio,requisitos) SELECT $1,id_servicio,'Requisito sintético' FROM servicios LIMIT 1 RETURNING id_clinica_servicio", [c])).rows[0].id_clinica_servicio;
    for (const [i, estado] of ['confirmada', 'cancelada', 'completada', 'no_asistio'].entries()) {
      const e = (await db.query("INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado) VALUES($1,now()+($2::int*interval '1 day'),$3) RETURNING id_espacio", [cs, i === 0 ? 10 : -i, i !== 1])).rows[0].id_espacio;
      await db.query('INSERT INTO citas(id_usuario,id_espacio,estado) VALUES($1,$2,$3)', [u, e, estado]);
    }
    if (aplicada) await db.query("INSERT INTO clinicas_contactos_demo_017 VALUES($1,NULL,NULL,'valor sintético previo',NULL,'fixture de instalación histórica')", [c]);
    await db.query("INSERT INTO administradores(nombre,correo,password_hash) VALUES('Admin histórico','admin-historico@example.invalid',repeat('x',60))");
    const antes = {};
    for (const tabla of ['clinicas', 'usuarios', 'clinicas_servicios', 'espacios_disponibles', 'citas']) antes[tabla] = (await db.query(`SELECT to_jsonb(t) j FROM ${tabla} t ORDER BY to_jsonb(t)::text`)).rows;
    const r = ejecutar(nombre, 'oficial'); exito(r);
    const nuevas = { clinicas: ['codigo_referencia'], clinicas_servicios: ['modalidad_atencion'],
      espacios_disponibles: ['es_complementario'],
      citas: ['paciente_nombre', 'paciente_apellidos', 'recordatorio_visto_para', 'codigo_referencia'] };
    for (const [tabla, filas] of Object.entries(antes)) {
      const quitar = (nuevas[tabla] || []).map(campo => `-'${campo}'`).join('');
      assert.deepEqual((await db.query(`SELECT to_jsonb(t)${quitar} j FROM ${tabla} t ORDER BY (to_jsonb(t)${quitar})::text`)).rows, filas);
    }
    assert.equal((await db.query("SELECT count(*)::int n FROM schema_migrations_decisiones WHERE version='017'")).rows[0].n, aplicada ? 0 : 1);
    if (aplicada) assert.equal((await db.query('SELECT telefono_asignado FROM clinicas_contactos_demo_017')).rows[0].telefono_asignado, 'valor sintético previo');
    assert.equal((await db.query('SELECT max(version) v FROM schema_migrations')).rows[0].v, '031');
    assert.ok((await db.query("SELECT correo_verificado_en FROM administradores WHERE correo='admin-historico@example.invalid'")).rows[0].correo_verificado_en,
      'la migración 029 conserva el acceso del administrador previo');
    assert.equal((await db.query('SELECT modalidad_atencion FROM clinicas_servicios WHERE id_clinica_servicio=$1', [cs])).rows[0].modalidad_atencion, null);
    const referencias = async () => ({
      clinicas: (await db.query('SELECT id_clinica,codigo_referencia FROM clinicas ORDER BY id_clinica')).rows,
      citas: (await db.query('SELECT id_cita,codigo_referencia FROM citas ORDER BY id_cita')).rows,
    });
    const codigos = await referencias();
    for (const [tabla, prefijo] of [['clinicas', 'CLN'], ['citas', 'CIT']]) {
      const valores = codigos[tabla].map(f => f.codigo_referencia);
      for (const valor of valores) assert.match(valor, new RegExp(`^${prefijo}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$`));
      assert.equal(new Set(valores).size, valores.length);
    }
    exito(ejecutar(nombre));
    assert.deepEqual(await referencias(), codigos, 'reaplicar no sustituye referencias ni UUID');
    const legacyTrasMigrar = (await db.query('SELECT datos_ficha FROM solicitudes_clinicas WHERE id_solicitud=$1', [legacySolicitud])).rows[0].datos_ficha;
    assert.equal(legacyTrasMigrar.clinica?.nombre, 'Clínica legacy sintética');
    assert.equal(legacyTrasMigrar.clinica?.municipio, 'Oaxaca de Juárez');
    assert.equal(legacyTrasMigrar.clinica?.tipo_institucion, 'publica');
    assert.equal(legacyTrasMigrar.clinica?.correo_contacto, 'legacy@example.invalid');
    assert.equal(legacyTrasMigrar.clinica?.telefono, '+529511234568');
    assert.match(legacyTrasMigrar.clinica?.codigo_referencia ?? '', /^CLN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
    await db.query(`UPDATE clinicas SET correo_acceso='legacy-acceso@example.invalid', password_hash=repeat('x',60) WHERE id_clinica=$1`, [legacy]);
    const eliminadaLegacy = await eliminarClinica(db, {
      idClinica: legacy, actor: { rol: 'clinica', id: legacy }, password: 'secreta-sintetica',
      verificarPassword: async () => true, prepararCarpetaDocumentos: async () => os.tmpdir(),
    });
    assert.equal(eliminadaLegacy.status, 200, JSON.stringify(eliminadaLegacy.body));
    assert.equal((await db.query('SELECT id_clinica FROM solicitudes_clinicas WHERE id_solicitud=$1', [legacySolicitud])).rows[0].id_clinica, null);
    const detalleLegacy = await consultarSolicitud(db, legacySolicitud);
    assert.equal(detalleLegacy.status, 200);
    assert.equal(detalleLegacy.body.solicitud.nombre_clinica, 'Clínica legacy sintética');
  });
}

test('migrador: rechaza decisiones alteradas y prefijos duplicados antes de aplicar SQL ambiguo', async t => {
  const { nombre, db } = await nueva(t); exito(ejecutar(nombre, 'oficial'));
  await db.query("UPDATE schema_migrations_decisiones SET sha256=repeat('0',64) WHERE version='017'");
  const r = ejecutar(nombre);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Decisión de instalación incompatible/);
  const carpeta = await fs.mkdtemp(path.join(os.tmpdir(), 'puntoax-prefijos-'));
  t.after(async () => { for (const f of await fs.readdir(carpeta)) await fs.unlink(path.join(carpeta, f)); await fs.rmdir(carpeta); });
  await fs.writeFile(path.join(carpeta, '020_avisos.up.sql'), 'CREATE TABLE aviso(id int);');
  await fs.writeFile(path.join(carpeta, '020_coherencia.up.sql'), 'CREATE TABLE geografia(id int);');
  assert.throws(() => obtenerArchivosMigracion(carpeta), /duplicado: 020/);
});

test('eliminación 030-031: borra documentos y archivos, conserva historial y bloquea citas, cupos y pendientes', async t => {
  const { nombre, db } = await nueva(t); exito(ejecutar(nombre, 'oficial'));
  const carpeta = await fs.mkdtemp(path.join(os.tmpdir(), 'puntoax-eliminacion-'));
  t.after(async () => { await fs.rm(carpeta, { recursive: true, force: true }); });
  const preparar = async () => carpeta;
  const hashSintetico = 'h'.repeat(60);
  const verificar = async (pw, hash) => pw === 'secreta-sintetica' && hash === hashSintetico;
  const crearClinica = async (sufijo) => (await db.query(
    `INSERT INTO clinicas(nombre,municipio_clave,estado_publicacion,telefono,correo_contacto,correo_acceso,password_hash)
     VALUES($1,'20067','aprobada','+529511234567',$2,$2,$3) RETURNING id_clinica`,
    [`Clínica sintética ${sufijo}`, `clinica-${sufijo}@example.invalid`, hashSintetico])).rows[0].id_clinica;
  const crearDocumento = async (idClinica, { archivo = true } = {}) => {
    const clave = randomUUID();
    const contenido = Buffer.from('%PDF-1.4\nsintetico\n%%EOF');
    const fila = (await db.query(
      `INSERT INTO clinicas_documentos(id_clinica,clave_almacenamiento,nombre_original,mime,tamano_bytes,sha256)
       VALUES($1,$2,'sintetico.pdf','application/pdf',$3,$4) RETURNING id_documento`,
      [idClinica, clave, contenido.length, 'a'.repeat(64)])).rows[0];
    if (archivo) await fs.writeFile(path.join(carpeta, clave), contenido);
    return { id: fila.id_documento, clave };
  };
  const intentar = (id, { actor = { rol: 'clinica', id }, password = 'secreta-sintetica' } = {}) => eliminarClinica(db, {
    idClinica: id, actor, password,
    verificarPassword: verificar, prepararCarpetaDocumentos: preparar,
  });
  const servicioDe = async (id) => (await db.query(
    `INSERT INTO clinicas_servicios(id_clinica,id_servicio,requisitos)
     SELECT $1,id_servicio,'Requisito sintético' FROM servicios LIMIT 1 RETURNING id_clinica_servicio`, [id])).rows[0].id_clinica_servicio;

  const principal = await crearClinica('principal');
  const docSnapshot = await crearDocumento(principal);
  const docSinSnapshot = await crearDocumento(principal);
  const solicitud = (await db.query(
    `INSERT INTO solicitudes_clinicas(id_clinica,estado,datos_ficha) VALUES($1,'aprobada',$2) RETURNING id_solicitud`,
    [principal, { clinica: { nombre: 'Clínica sintética principal' }, documentos: [{ id_documento: docSnapshot.id }] }])).rows[0].id_solicitud;
  const reporte = (await db.query(
    `INSERT INTO migracion_municipios_reporte(id_clinica,municipio_original,municipio_clave,resultado)
     VALUES($1,'Municipio sintético','20067','coincidencia_normalizada') RETURNING id_reporte`, [principal])).rows[0].id_reporte;

  const claveAjena = randomUUID();
  await db.query('INSERT INTO clinicas_documentos_pendientes_eliminacion(clave_almacenamiento) VALUES($1)', [claveAjena]);
  await fs.mkdir(path.join(carpeta, claveAjena));

  const eliminada = await intentar(principal);
  assert.equal(eliminada.status, 200, JSON.stringify(eliminada.body));
  assert.equal(eliminada.body.advertencia, undefined);
  assert.deepEqual((await db.query(
    'SELECT clave_almacenamiento FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento=$1', [claveAjena])).rows,
    [{ clave_almacenamiento: claveAjena }], 'un pendiente ajeno no se atribuye a esta clínica ni se borra');
  assert.ok((await fs.stat(path.join(carpeta, claveAjena))).isDirectory(), 'el archivo ajeno fallido queda intacto');
  await fs.rm(path.join(carpeta, claveAjena), { recursive: true });
  await db.query('DELETE FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento=$1', [claveAjena]);
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [principal])).rows.length, 0);
  assert.deepEqual((await db.query(
    'SELECT id_documento FROM clinicas_documentos WHERE clave_almacenamiento = ANY($1::uuid[])',
    [[docSnapshot.clave, docSinSnapshot.clave]])).rows, [], 'los documentos se eliminan con la clínica');
  for (const clave of [docSnapshot.clave, docSinSnapshot.clave]) {
    await assert.rejects(fs.stat(path.join(carpeta, clave)), { code: 'ENOENT' });
  }
  assert.deepEqual((await db.query(
    'SELECT clave_almacenamiento FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento = ANY($1::uuid[])',
    [[docSnapshot.clave, docSinSnapshot.clave]])).rows, [], 'sin pendientes tras borrar los archivos');
  const sol = (await db.query('SELECT id_clinica,estado FROM solicitudes_clinicas WHERE id_solicitud=$1', [solicitud])).rows[0];
  assert.equal(sol.id_clinica, null);
  assert.equal(sol.estado, 'aprobada');
  const rep = (await db.query('SELECT id_clinica,municipio_original FROM migracion_municipios_reporte WHERE id_reporte=$1', [reporte])).rows[0];
  assert.equal(rep.id_clinica, null);
  assert.equal(rep.municipio_original, 'Municipio sintético');
  const detalle = await consultarSolicitud(db, solicitud);
  assert.equal(detalle.status, 200);
  assert.equal(detalle.body.solicitud.nombre_clinica, 'Clínica sintética principal');
  assert.deepEqual(detalle.body.documentos, []);
  assert.equal((await obtenerDocumento(db, docSnapshot.id, preparar)).status, 404);
  assert.equal((await resolverSolicitud(db, solicitud, { decision: 'aprobar' })).status, 409);

  const conCita = await crearClinica('cita');
  const docCita = await crearDocumento(conCita);
  const csCita = await servicioDe(conCita);
  const usuario = (await db.query(
    `INSERT INTO usuarios(correo,password_hash) VALUES('persona-cita@example.invalid',repeat('x',60)) RETURNING id_usuario`)).rows[0].id_usuario;
  const espCita = (await db.query(
    `INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado)
     VALUES($1,now()-interval '1 day',TRUE) RETURNING id_espacio`, [csCita])).rows[0].id_espacio;
  await db.query(`INSERT INTO citas(id_usuario,id_espacio,estado) VALUES($1,$2,'completada')`, [usuario, espCita]);
  const bloqueoCita = await intentar(conCita);
  assert.equal(bloqueoCita.status, 409);
  assert.ok(bloqueoCita.body.motivos.some((m) => m.includes('citas')));
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [conCita])).rows.length, 1);
  assert.ok((await fs.stat(path.join(carpeta, docCita.clave))).size > 0, 'un bloqueo no borra documentos');

  const conCupo = await crearClinica('cupo');
  const csCupo = await servicioDe(conCupo);
  await db.query(
    `INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio,habilitado)
     VALUES($1,now()+interval '10 days',TRUE)`, [csCupo]);
  const bloqueoCupo = await intentar(conCupo);
  assert.equal(bloqueoCupo.status, 409);
  assert.ok(bloqueoCupo.body.motivos.some((m) => m.includes('cupos')));
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [conCupo])).rows.length, 1);

  const conPendiente = await crearClinica('pendiente');
  await db.query(`INSERT INTO solicitudes_clinicas(id_clinica,estado,datos_ficha) VALUES($1,'pendiente','{}')`, [conPendiente]);
  const bloqueoPendiente = await intentar(conPendiente);
  assert.equal(bloqueoPendiente.status, 409);
  assert.ok(bloqueoPendiente.body.motivos.some((m) => m.includes('pendiente')));
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [conPendiente])).rows.length, 1);

  const conClaveMala = await crearClinica('clave-mala');
  const docClaveMala = await crearDocumento(conClaveMala);
  const claveMala = await intentar(conClaveMala, { password: 'incorrecta-sintetica' });
  assert.equal(claveMala.status, 403);
  assert.equal(claveMala.body.codigo, 'PASSWORD_INCORRECTA');
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [conClaveMala])).rows.length, 1);
  assert.ok((await fs.stat(path.join(carpeta, docClaveMala.clave))).size > 0, 'una contraseña incorrecta no borra documentos');

  const intrusa = await crearClinica('intrusa');
  const victima = await crearClinica('victima');
  const docVictima = await crearDocumento(victima);
  const ajena = await intentar(victima, { actor: { rol: 'clinica', id: intrusa } });
  assert.equal(ajena.status, 403);
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [victima])).rows.length, 1);
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [intrusa])).rows.length, 1);
  assert.ok((await fs.stat(path.join(carpeta, docVictima.clave))).size > 0, 'otra clínica no puede eliminar esta cuenta');

  const administrador = (await db.query(
    `INSERT INTO administradores(nombre,correo,password_hash) VALUES('Admin eliminación','admin-eliminacion@example.invalid',$1) RETURNING id_administrador`,
    [hashSintetico])).rows[0].id_administrador;
  const porAdmin = await crearClinica('por-admin');
  const docPorAdmin = await crearDocumento(porAdmin);
  const adminClaveMala = await intentar(porAdmin, { actor: { rol: 'administrador', id: administrador }, password: 'incorrecta-sintetica' });
  assert.equal(adminClaveMala.status, 403);
  assert.equal(adminClaveMala.body.codigo, 'PASSWORD_INCORRECTA');
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [porAdmin])).rows.length, 1);
  const porAdminOk = await intentar(porAdmin, { actor: { rol: 'administrador', id: administrador } });
  assert.equal(porAdminOk.status, 200, JSON.stringify(porAdminOk.body));
  assert.equal(porAdminOk.body.advertencia, undefined);
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [porAdmin])).rows.length, 0);
  assert.equal((await db.query(
    'SELECT id_documento FROM clinicas_documentos WHERE clave_almacenamiento=$1', [docPorAdmin.clave])).rows.length, 0);
  await assert.rejects(fs.stat(path.join(carpeta, docPorAdmin.clave)), { code: 'ENOENT' });

  const conFallo = await crearClinica('fallo');
  const docFallo = await crearDocumento(conFallo, { archivo: false });
  await fs.mkdir(path.join(carpeta, docFallo.clave));
  const resFallo = await intentar(conFallo);
  assert.equal(resFallo.status, 200);
  assert.match(resFallo.body.advertencia, /no se pudieron eliminar todos los archivos/);
  assert.equal((await db.query('SELECT 1 FROM clinicas WHERE id_clinica=$1', [conFallo])).rows.length, 0);
  assert.deepEqual((await db.query(
    'SELECT id_documento FROM clinicas_documentos WHERE clave_almacenamiento=$1', [docFallo.clave])).rows, []);
  assert.ok((await fs.stat(path.join(carpeta, docFallo.clave))).isDirectory(), 'el fallo de unlink queda sin afirmar como eliminado');
  assert.deepEqual((await db.query(
    'SELECT clave_almacenamiento FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento=$1', [docFallo.clave])).rows,
    [{ clave_almacenamiento: docFallo.clave }], 'el fallo tras el COMMIT queda registrado para reintentar');
  await fs.rm(path.join(carpeta, docFallo.clave), { recursive: true });
  await fs.writeFile(path.join(carpeta, docFallo.clave), 'sintetico');
  assert.equal(await procesarArchivosPendientes(db, preparar), 0);
  await assert.rejects(fs.stat(path.join(carpeta, docFallo.clave)), { code: 'ENOENT' });
  assert.deepEqual((await db.query(
    'SELECT clave_almacenamiento FROM clinicas_documentos_pendientes_eliminacion WHERE clave_almacenamiento=$1', [docFallo.clave])).rows, []);
});

test('migrador: reversión local 031→019 y reaplicación conservan la decisión de instalación', async t => {
  const { nombre, db } = await nueva(t); exito(ejecutar(nombre, 'oficial'));
  const antes = (await db.query('SELECT * FROM schema_migrations_decisiones')).rows;
  for (let i = 0; i < 12; i++) exito(ejecutar(nombre, undefined, 'down'));
  assert.equal((await db.query('SELECT max(version) v FROM schema_migrations')).rows[0].v, '019');
  exito(ejecutar(nombre));
  assert.equal((await db.query('SELECT max(version) v FROM schema_migrations')).rows[0].v, '031');
  assert.deepEqual((await db.query('SELECT * FROM schema_migrations_decisiones')).rows, antes);
});
