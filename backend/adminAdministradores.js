const { REGEX_CORREO, validarPassword, verificarDominioCorreo } = require('./validacionesRegistro');
const { permitido } = require('./correo');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COLUMNAS_PUBLICAS = 'id_administrador, nombre, correo, fecha_registro, correo_verificado_en, es_principal, activo';
const LIMITE = 5;
const fallo = (status, message) => Object.assign(new Error(message), { status });
const correoPrincipal = () => (process.env.ADMIN_PRINCIPAL_CORREO || '').trim().toLowerCase();

async function transaccion(pool, ejecutar) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    // Todas las altas y cambios de permisos comparten este cerrojo, incluso entre workers.
    await db.query('SELECT pg_advisory_xact_lock(734102, 3)');
    // Adopta únicamente la cuenta indicada por la configuración de instalación.
    // No sustituye a un principal existente ni omite la verificación del correo.
    const configurado = correoPrincipal();
    if (REGEX_CORREO.test(configurado)) {
      await db.query(`UPDATE administradores SET es_principal=true
        WHERE LOWER(TRIM(correo))=$1 AND activo
        AND NOT EXISTS (SELECT 1 FROM administradores WHERE es_principal)`, [configurado]);
    }
    const resultado = await ejecutar(db);
    await db.query('COMMIT');
    return resultado;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}
async function autenticarActor(db, actor) {
  if (!actor || actor.rol !== 'administrador' || !UUID.test(actor.id || '')) throw fallo(403, 'Acceso reservado a administración.');
  const { rows: [cuenta] } = await db.query('SELECT * FROM administradores WHERE id_administrador=$1 FOR UPDATE', [actor.id]);
  if (!cuenta?.activo || !cuenta.correo_verificado_en || cuenta.version_sesion !== (actor.version_sesion ?? 0)) {
    throw fallo(403, 'La cuenta ya no tiene acceso. Inicia sesión de nuevo.');
  }
  return cuenta;
}
function exigirPrincipal(actor) {
  if (!actor.es_principal) throw fallo(403, 'Solo el administrador principal puede gestionar otras cuentas de administración.');
}
async function registrar(db, actor, destino, accion) {
  await db.query('INSERT INTO acciones_administradores (actor_id,cuenta_id,accion) VALUES ($1,$2,$3)', [actor, destino, accion]);
}
async function revocar(db, id) {
  await db.query('UPDATE administradores SET version_sesion=version_sesion+1 WHERE id_administrador=$1', [id]);
  await db.query("DELETE FROM sesiones_activas WHERE rol='administrador' AND cuenta_id=$1", [id]);
}

async function crearAdministrador(pool, cuerpo, hashearPassword, enviarDesafio, proveedor, validarDominio = verificarDominioCorreo, actor) {
  const nombre = typeof cuerpo?.nombre === 'string' ? cuerpo.nombre.trim() : '';
  const correo = typeof cuerpo?.correo === 'string' ? cuerpo.correo.trim().toLowerCase() : '';
  if (!nombre || nombre.length > 150) return { status: 400, body: { error: 'El nombre es obligatorio y debe tener como máximo 150 caracteres.' } };
  if (correo.length > 255 || !REGEX_CORREO.test(correo)) return { status: 400, body: { error: 'Ingresa un correo electrónico válido.' } };
  const errorPassword = validarPassword(cuerpo?.password);
  if (errorPassword) return { status: 400, body: { error: errorPassword } };
  try {
    // Comprobar permisos antes de consultar DNS, generar hashes o enviar correos.
    const autorizar = async (db) => {
      const cuenta = await autenticarActor(db, actor);
      const { rows: principales } = await db.query('SELECT 1 FROM administradores WHERE es_principal');
      if (principales.length) exigirPrincipal(cuenta);
      else if (!REGEX_CORREO.test(correoPrincipal()) || correo !== correoPrincipal()) {
        throw fallo(403, 'Primero debe crearse la cuenta principal configurada para esta instalación.');
      }
      const esPrincipal = !principales.length;
      if (!esPrincipal) {
        const { rows: [total] } = await db.query('SELECT count(*)::int AS cantidad FROM administradores WHERE NOT es_principal');
        if (total.cantidad >= LIMITE) throw fallo(409, 'Ya existen cinco administradores adicionales. Elimina una cuenta antes de crear otra.');
      }
      return esPrincipal;
    };
    await transaccion(pool, autorizar);
    if (!permitido(correo) || !proveedor?.listo()) return { status: 503, body: { error: 'El correo no está disponible. Inténtalo más tarde.' } };
    const dominio = await validarDominio(correo);
    if (!dominio.ok) return { status: 400, body: { error: dominio.error } };
    const hash = await hashearPassword(cuerpo.password);
    const cuenta = await transaccion(pool, async (db) => {
      const principal = await autorizar(db);
      const { rows: existentes } = await db.query(`SELECT 1 FROM usuarios WHERE LOWER(TRIM(correo))=$1
        UNION ALL SELECT 1 FROM clinicas WHERE LOWER(TRIM(correo_acceso))=$1`, [correo]);
      if (existentes.length) throw fallo(409, 'Ese correo ya pertenece a otra cuenta. Usa un correo disponible.');
      const { rows: [nueva] } = await db.query(`INSERT INTO administradores (nombre,correo,password_hash,es_principal)
        VALUES ($1,$2,$3,$4) RETURNING ${COLUMNAS_PUBLICAS}`, [nombre, correo, hash, principal]);
      await registrar(db, actor.id, nueva.id_administrador, 'crear');
      return nueva;
    });
    try {
      await enviarDesafio({ rol: 'administrador', correo }, 'verificacion');
    } catch {
      await transaccion(pool, async (db) => {
        await db.query('DELETE FROM administradores WHERE id_administrador=$1 AND correo_verificado_en IS NULL', [cuenta.id_administrador]);
        await db.query("DELETE FROM desafios_correo WHERE rol='administrador' AND cuenta_id=$1", [cuenta.id_administrador]);
      });
      return { status: 503, body: { error: 'No se pudo enviar el código. Inténtalo de nuevo.' } };
    }
    return { status: 201, body: { mensaje: 'Cuenta creada. La persona deberá verificar su correo antes de iniciar sesión.', administrador: cuenta } };
  } catch (error) {
    if (error.status) return { status: error.status, body: { error: error.message } };
    if (error.code === '23505') return { status: 409, body: { error: 'Ya existe un administrador con ese correo.' } };
    if (error.code === '23514') return { status: 400, body: { error: 'Revisa los datos del administrador.' } };
    throw error;
  }
}

function registrarRutasAdminAdministradores(app, { pool, autenticarToken, requerirRol, hashearPassword, verificarPassword, enviarDesafio, proveedor, limiteIp }) {
  const permisos = [autenticarToken, requerirRol(['administrador'])];
  const controlar = (ejecutar) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await ejecutar(req, res); }
    catch (error) {
      if (!error.status) console.error('Gestión de administradores:', error.code || error.name);
      return res.status(error.status || 500).json({ error: error.status ? error.message : 'No se pudo completar la operación.' });
    }
  };
  const limitar = async (req) => {
    if (!await limiteIp(req, 'verificar')) throw fallo(429, 'Demasiadas solicitudes. Inténtalo más tarde.');
  };
  const confirmar = async (cuenta, password) => {
    if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 72 ||
      !await verificarPassword(password, cuenta.password_hash)) throw fallo(403, 'Tu contraseña de administrador es incorrecta.');
  };
  app.get('/api/admin/administradores', ...permisos, controlar(async (req, res) => {
    const resultado = await transaccion(pool, async (db) => {
      const actor = await autenticarActor(db, req.usuario);
      const { rows: [principal] } = await db.query('SELECT correo,correo_verificado_en FROM administradores WHERE es_principal');
      const { rows: [total] } = await db.query('SELECT count(*)::int AS cantidad FROM administradores WHERE NOT es_principal');
      const { rows: cuentas } = actor.es_principal ? await db.query(`SELECT ${COLUMNAS_PUBLICAS} FROM administradores ORDER BY es_principal DESC, fecha_registro, id_administrador`) : { rows: [] };
      return {
        es_principal: actor.es_principal, cuenta_id: actor.id_administrador,
        puede_crear: actor.es_principal ? total.cantidad < LIMITE : !principal && REGEX_CORREO.test(correoPrincipal()),
        correo_inicial: !principal ? correoPrincipal() : null,
        principal_pendiente: Boolean(principal && !principal.correo_verificado_en),
        limite_adicionales: LIMITE, adicionales: total.cantidad, administradores: cuentas,
      };
    });
    res.json(resultado);
  }));
  app.post('/api/admin/administradores', ...permisos, controlar(async (req, res) => {
    await limitar(req);
    const resultado = await crearAdministrador(pool, req.body, hashearPassword, enviarDesafio, proveedor, undefined, req.usuario);
    res.status(resultado.status).json(resultado.body);
  }));

  const gestionar = (accion) => controlar(async (req, res) => {
    await limitar(req);
    const id = accion === 'propia' ? req.usuario.id : req.params.id;
    if (!UUID.test(id || '')) throw fallo(400, 'La referencia de la cuenta no es válida.');
    await transaccion(pool, async (db) => {
      const actor = await autenticarActor(db, req.usuario);
      if (accion !== 'propia') exigirPrincipal(actor);
      await confirmar(actor, req.body?.password);
      const { rows: [destino] } = await db.query('SELECT * FROM administradores WHERE id_administrador=$1 FOR UPDATE', [id]);
      if (!destino) throw fallo(404, 'No se encontró la cuenta de administración.');
      if (destino.es_principal) throw fallo(409, 'Transfiere primero la administración principal a otra cuenta verificada y activa.');
      if (accion === 'principal') {
        if (!destino.activo || !destino.correo_verificado_en) throw fallo(409, 'La nueva cuenta principal debe estar activa y tener el correo verificado.');
        await db.query('UPDATE administradores SET es_principal=false WHERE id_administrador=$1', [actor.id_administrador]);
        await db.query('UPDATE administradores SET es_principal=true WHERE id_administrador=$1', [id]);
        await revocar(db, actor.id_administrador);
        await revocar(db, id);
        await registrar(db, actor.id_administrador, id, 'transferir_principal');
      } else if (accion === 'estado') {
        if (typeof req.body?.activo !== 'boolean') throw fallo(400, 'Indica si la cuenta debe estar activa.');
        if (id === actor.id_administrador) throw fallo(409, 'No puedes desactivar tu propia cuenta desde aquí.');
        await db.query('UPDATE administradores SET activo=$1 WHERE id_administrador=$2', [req.body.activo, id]);
        await revocar(db, id);
        await registrar(db, actor.id_administrador, id, req.body.activo ? 'activar' : 'desactivar');
      } else {
        const { rows: [restantes] } = await db.query(`SELECT count(*)::int AS cantidad FROM administradores
          WHERE id_administrador<>$1 AND activo AND correo_verificado_en IS NOT NULL`, [id]);
        if (!restantes.cantidad) throw fallo(409, 'No se puede eliminar la última cuenta de administración activa y verificada.');
        await registrar(db, actor.id_administrador, id, 'eliminar');
        await db.query("DELETE FROM sesiones_activas WHERE rol='administrador' AND cuenta_id=$1", [id]);
        await db.query("DELETE FROM desafios_correo WHERE rol='administrador' AND cuenta_id=$1", [id]);
        await db.query('DELETE FROM administradores WHERE id_administrador=$1', [id]);
      }
    });
    res.json({ mensaje: accion === 'principal' ? 'Administración principal transferida. Inicia sesión de nuevo.' : accion === 'estado' ? 'Estado de la cuenta actualizado.' : 'Cuenta de administración eliminada.' });
  });
  // La ruta propia debe declararse antes de las rutas con identificador.
  app.delete('/api/admin/administradores/mi-cuenta', ...permisos, gestionar('propia'));
  app.patch('/api/admin/administradores/:id', ...permisos, gestionar('estado'));
  app.delete('/api/admin/administradores/:id', ...permisos, gestionar('eliminar'));
  app.post('/api/admin/administradores/:id/principal', ...permisos, gestionar('principal'));
}
async function prepararAdministradorPrincipal(pool) {
  await transaccion(pool, async () => {});
}
module.exports = { crearAdministrador, registrarRutasAdminAdministradores, prepararAdministradorPrincipal };
