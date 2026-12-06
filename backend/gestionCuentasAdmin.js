const { randomBytes, createHash } = require('node:crypto');
const { REGEX_CORREO, validarTelefono, normalizarTelefono, verificarDominioCorreo } = require('./validacionesRegistro');
const { errorNombre } = require('../frontend/src/utils/nombres.mjs');
const { validarCoherenciaUbicacionServidor } = require('./ubicacion');
const { finCitaSql } = require('./estadosAtencion');
const { permitido, plantilla } = require('./correo');
const { registrarAccionAdmin } = require('./auditoriaAdmin');
const { consultarUsuario } = require('./adminUsuarios');

const CUENTAS = Object.freeze({
  usuario: { tabla: 'usuarios', id: 'id_usuario', correo: 'correo' },
  clinica: { tabla: 'clinicas', id: 'id_clinica', correo: 'correo_acceso' },
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAMPOS_FICHA = ['nombre','tipo_institucion','descripcion','telefono','correo_contacto','sitio_web','municipio','municipio_clave','localidad','direccion','codigo_postal','ubicacion_maps_url','latitud','longitud','servicios','horarios'];
const hashToken = token => createHash('sha256').update(token).digest('hex');
function fallo(status, mensaje, campos) { const error = new Error(mensaje); error.status = status; error.campos = campos; throw error; }
function validarId(id) { if (!UUID.test(id || '')) fallo(400, 'Identificador de cuenta no válido.'); }
function objeto(body, permitidos) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fallo(400, 'Envía los datos de la cuenta.');
  if (Object.keys(body).some(c => !permitidos.includes(c))) fallo(400, 'La solicitud contiene campos que no se pueden modificar.');
}
function revisarRevision(body, fila) {
  if (!/^\d{1,18}$/.test(String(body.revision ?? ''))) fallo(400, 'Actualiza el formulario antes de guardar.');
  if (String(body.revision) !== String(fila.revision_admin)) fallo(409, 'La cuenta cambió mientras la editabas. Vuelve a abrir el formulario.');
}
async function transaccion(pool, fn) {
  const db = await pool.connect();
  try { await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE'); const resultado = await fn(db); await db.query('COMMIT'); return resultado; }
  catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}
async function cuentaBloqueada(db, rol, id) {
  validarId(id);
  const c = CUENTAS[rol];
  const { rows } = await db.query(`SELECT ${c.id} AS id, ${c.correo} AS correo, version_sesion, correo_verificado_en,
    revision_admin, password_hash${rol === 'usuario' ? ', google_sub, activo' : ''} FROM ${c.tabla} WHERE ${c.id}=$1 FOR UPDATE`, [id]);
  if (!rows[0]) fallo(404, 'La cuenta ya no existe.');
  return rows[0];
}
async function validarCorreo(correo, proveedor, validarDominio) {
  if (typeof correo !== 'string' || correo.trim().length > 255 || !REGEX_CORREO.test(correo.trim())) fallo(400, 'Escribe un correo electrónico válido.');
  const limpio = correo.trim().toLowerCase();
  if (!permitido(limpio) || !proveedor.listo()) fallo(503, 'El envío de correo no está disponible. Inténtalo más tarde.');
  const dominio = await validarDominio(limpio);
  if (!dominio.ok) fallo(400, dominio.error);
  return limpio;
}
function datosUsuario(body) {
  const datos = {};
  for (const campo of ['nombre','apellidos']) {
    if (!Object.hasOwn(body, campo)) continue;
    const error = errorNombre(body[campo], { apellidos: campo === 'apellidos' });
    if (error) fallo(400, error, { [campo]: error });
    datos[campo] = typeof body[campo] === 'string' ? body[campo].trim() || null : null;
  }
  if (Object.hasOwn(body, 'telefono')) {
    const error = validarTelefono(body.telefono);
    if (error) fallo(400, error, { telefono: error });
    datos.telefono = normalizarTelefono(body.telefono);
  }
  return datos;
}
async function guardarEnlace(db, proveedor, { rol, cuenta, correo, tipo, adminId }) {
  const token = randomBytes(32).toString('hex');
  await db.query(`INSERT INTO enlaces_cuentas_admin(token_hash,rol,cuenta_id,tipo,correo_anterior,correo_nuevo,version_sesion,administrador_id,vence_en)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+$9::interval)
    ON CONFLICT(rol,cuenta_id,tipo) DO UPDATE SET token_hash=EXCLUDED.token_hash,
    correo_anterior=EXCLUDED.correo_anterior,correo_nuevo=EXCLUDED.correo_nuevo,
    version_sesion=EXCLUDED.version_sesion,administrador_id=EXCLUDED.administrador_id,vence_en=EXCLUDED.vence_en`,
  [hashToken(token),rol,cuenta.id,tipo,cuenta.correo,correo,cuenta.version_sesion,adminId,tipo === 'activacion' ? '48 hours' : '30 minutes']);
  const base = process.env.APP_URL || 'https://puntoax.online';
  if (!/^https:\/\//.test(base)) fallo(503, 'El enlace de activación no está configurado.');
  const enlace = `${base.replace(/\/$/,'')}/confirmar-cuenta?tipo=${tipo}&rol=${rol}&token=${token}`;
  const titulo = tipo === 'activacion' ? 'Activa tu cuenta' : 'Confirma tu nuevo correo';
  const mensaje = tipo === 'activacion'
    ? `Administración creó una cuenta de ${rol === 'clinica' ? 'clínica' : 'usuario'} para ti. Verifica este correo y elige tu contraseña con el siguiente enlace. Vence en 48 horas.`
    : 'Administración solicitó cambiar el correo de tu cuenta. Confirma esta dirección con el siguiente enlace; vence en 30 minutos. Hasta entonces se mantiene tu correo actual.';
  try { await proveedor.enviar(correo, plantilla(titulo, mensaje, enlace, titulo)); }
  catch { fallo(503, 'No se pudo enviar el correo. No se guardaron los cambios; vuelve a intentarlo.'); }
}
async function guardarDatosFicha(db, id, cambios, deps) {
  const ficha = await deps.cargarFicha(id, db);
  if (!ficha) fallo(404, 'Clínica no encontrada.');
  const { rows: pendientes } = await db.query("SELECT 1 FROM solicitudes_clinicas WHERE id_clinica=$1 AND estado='pendiente' LIMIT 1", [id]);
  if (pendientes.length) fallo(409, 'Resuelve primero la solicitud pendiente de la clínica para evitar sobrescribirla.');
  const anterior = ficha.clinica;
  if (['servicios','horarios','ubicacion','direccion','municipio_clave','codigo_postal','localidad'].some(c=>Object.hasOwn(cambios,c))) {
    await db.query('SELECT id_clinica_servicio FROM clinicas_servicios WHERE id_clinica=$1 FOR UPDATE',[id]);
    await db.query(`SELECT e.id_espacio FROM espacios_disponibles e JOIN clinicas_servicios s
      ON s.id_clinica_servicio=e.id_clinica_servicio WHERE s.id_clinica=$1 FOR UPDATE OF e`,[id]);
  }
  if (['municipio','municipio_clave','codigo_postal','localidad','direccion','ubicacion'].some(c=>Object.hasOwn(cambios,c))) {
    const ubicacion = { ...anterior, ...cambios, ...(cambios.ubicacion || {}) };
    const coherencia = await validarCoherenciaUbicacionServidor(ubicacion, db);
    if (!coherencia.coherente) fallo(400, 'Revisa la coherencia entre municipio, dirección y marcador en el mapa.', coherencia.errores);
  }
  const ordenHorarios = lista => lista.map(h=>[h.dia_semana,h.apertura,h.cierre,!!h.es_24_horas,!!h.cruza_medianoche].join('/')).sort();
  const cambiaHorario = cambios.horarios && JSON.stringify(ordenHorarios(cambios.horarios)) !== JSON.stringify(ordenHorarios(ficha.horarios));
  let cambiaAreas = false;
  if (cambios.servicios) {
    const {rows} = await db.query('SELECT id_servicio FROM servicios WHERE activo AND nombre=ANY($1::text[])',
      [cambios.servicios.map(s=>deps.nombresServicios[s.categoria])]);
    cambiaAreas = JSON.stringify(rows.map(s=>s.id_servicio).sort()) !== JSON.stringify(ficha.servicios.map(s=>s.id_servicio).sort());
  }
  const cambiaUbicacion = ['direccion','municipio_clave','codigo_postal','localidad'].some(c => Object.hasOwn(cambios,c) && (cambios[c] || '') !== (anterior[c] || '')) ||
    (cambios.ubicacion && (Number(anterior.latitud) !== cambios.ubicacion.latitud || Number(anterior.longitud) !== cambios.ubicacion.longitud));
  if (cambiaHorario || cambiaAreas || cambiaUbicacion) {
    const { rows: [v] } = await db.query(`SELECT EXISTS(SELECT 1 FROM espacios_disponibles e
      JOIN clinicas_servicios s ON s.id_clinica_servicio=e.id_clinica_servicio
      WHERE s.id_clinica=$1 AND ((e.habilitado AND ${finCitaSql('e.fecha_hora_inicio')} > now()) OR
      EXISTS(SELECT 1 FROM citas c WHERE c.id_espacio=e.id_espacio AND c.estado='confirmada'))) AS activos`, [id]);
    if (v.activos) fallo(409, 'La clínica tiene citas o cupos activos. Puedes corregir su contacto, pero debes resolver su agenda antes de cambiar ubicación, áreas u horarios.');
  }
  const columnas = Object.keys(cambios).filter(c => !['servicios','horarios','ubicacion'].includes(c));
  if (columnas.length) await db.query(`UPDATE clinicas SET ${columnas.map((c,i)=>`${c}=$${i+1}`).join(',')} WHERE id_clinica=$${columnas.length+1}`, [...columnas.map(c=>cambios[c]),id]);
  if (cambios.ubicacion) await db.query('UPDATE clinicas SET ubicacion_geo=ST_SetSRID(ST_MakePoint($1,$2),4326)::geography WHERE id_clinica=$3', [cambios.ubicacion.longitud,cambios.ubicacion.latitud,id]);
  if (cambios.servicios) await deps.guardarServicios(db,id,cambios.servicios);
  if (cambios.horarios) {
    const error = await deps.guardarHorarios(db,id,cambios.horarios);
    if (error) fallo(400,error);
  }
  const resultado = await deps.cargarFicha(id,db);
  if (['aprobada','suspendida'].includes(anterior.estado_publicacion) && resultado.faltantes.some(f=>!ficha.faltantes.includes(f))) {
    fallo(400, 'Una clínica publicada debe conservar su ficha completa.', { ficha: resultado.faltantes.join(', ') });
  }
  return resultado;
}

function registrarGestionCuentasAdmin(app, deps) {
  const { pool, autenticarToken, requerirRol, hashearPassword, verificarPassword, validarPassword, proveedor, limiteIp } = deps;
  const validarDominio = deps.validarDominio || verificarDominioCorreo;
  const soloAdmin = [autenticarToken, requerirRol(['administrador'])];
  const manejar = fn => async (req,res) => {
    try {
      if (!await limiteIp(req,'verificar')) return res.status(429).json({ error:'Demasiadas solicitudes. Inténtalo más tarde.' });
      const resultado = await fn(req);
      return res.status(resultado.status || 200).json(resultado.body);
    } catch (error) {
      if (error.status) return res.status(error.status).json({error:error.message,...(error.campos ? {campos:error.campos} : {})});
      if (error.code === '23505') return res.status(409).json({error:'El correo ya está registrado. Comprueba los datos.'});
      if (['23503','40001','40P01'].includes(error.code)) return res.status(409).json({error:'La cuenta cambió o tiene datos relacionados. Actualiza la página e inténtalo de nuevo.'});
      if (['23514','22001','22P02'].includes(error.code)) return res.status(400).json({error:'Los datos enviados no cumplen el formato requerido.'});
      console.error('Error de gestión administrativa:',error.code || '',error.message);
      return res.status(500).json({error:'No se pudo completar la operación. Inténtalo de nuevo.'});
    }
  };
  for (const [rol,c] of Object.entries(CUENTAS)) {
    const ruta = rol === 'clinica' ? '/api/admin/clinicas' : '/api/admin/usuarios';
    app.post(ruta,...soloAdmin,manejar(async req => {
      objeto(req.body,rol === 'clinica' ? [...CAMPOS_FICHA,'correo_acceso'] : ['nombre','apellidos','telefono','correo']);
      const correo = await validarCorreo(req.body[c.correo],proveedor,validarDominio);
      let datos;
      if (rol === 'clinica') {
        const {cambios,errores} = deps.validarEntradaFicha(req.body);
        if (!cambios.nombre) errores.nombre = 'El nombre de la clínica es obligatorio.';
        if (Object.keys(errores).length) fallo(400,'Revisa los campos marcados.',errores);
        datos = cambios;
      } else datos = datosUsuario(req.body);
      const hash = await hashearPassword(randomBytes(40).toString('base64url'));
      return transaccion(pool,async db => {
        let id;
        if (rol === 'clinica') {
          const {rows} = await db.query("INSERT INTO clinicas(nombre,correo_acceso,password_hash,estado_publicacion) VALUES($1,$2,$3,'borrador') RETURNING id_clinica",[datos.nombre,correo,hash]);
          id = rows[0].id_clinica;
          await guardarDatosFicha(db,id,datos,deps);
        } else {
          const {rows} = await db.query('INSERT INTO usuarios(nombre,apellidos,telefono,correo,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING id_usuario',[datos.nombre || null,datos.apellidos || null,datos.telefono || null,correo,hash]);
          id = rows[0].id_usuario;
        }
        const cuenta = await cuentaBloqueada(db,rol,id);
        await guardarEnlace(db,proveedor,{rol,cuenta,correo,tipo:'activacion',adminId:req.usuario.id});
        await registrarAccionAdmin(db,req.usuario.id,rol,id,'crear');
        return {status:201,body:{mensaje:'Cuenta creada. Enviamos una invitación para verificar el correo y establecer la contraseña.',id}};
      });
    }));
    app.get(`${ruta}/:id/edicion`,...soloAdmin,manejar(async req => {
      validarId(req.params.id);
      // La revisión y los campos se leen del mismo snapshot.
      return transaccion(pool,async db => {
        const fila = await cuentaBloqueada(db,rol,req.params.id);
        const datos = rol === 'clinica' ? await deps.cargarFicha(req.params.id,db) : (await consultarUsuario(db,req.params.id)).body;
        return {body:{...datos,revision:String(fila.revision_admin)}};
      });
    }));
    app.patch(`${ruta}/:id`,...soloAdmin,manejar(async req => {
      objeto(req.body,rol === 'clinica' ? [...CAMPOS_FICHA,'revision'] : ['nombre','apellidos','telefono','revision']);
      let datos;
      if (rol === 'clinica') {
        const {cambios,errores} = deps.validarEntradaFicha(req.body);
        if (Object.keys(errores).length) fallo(400,'Revisa los campos marcados.',errores);
        datos = cambios;
      } else datos = datosUsuario(req.body);
      if (!Object.keys(datos).length) fallo(400,'No hay datos para actualizar.');
      return transaccion(pool,async db => {
        const fila = await cuentaBloqueada(db,rol,req.params.id); revisarRevision(req.body,fila);
        if (rol === 'clinica') await guardarDatosFicha(db,req.params.id,datos,deps);
        else {
          const campos = Object.keys(datos);
          await db.query(`UPDATE usuarios SET ${campos.map((k,i)=>`${k}=$${i+1}`).join(',')} WHERE id_usuario=$${campos.length+1}`,[...campos.map(k=>datos[k]),req.params.id]);
        }
        await registrarAccionAdmin(db,req.usuario.id,rol,req.params.id,'editar',Object.keys(datos));
        return {body:{mensaje:'Datos actualizados correctamente.'}};
      });
    }));
    app.post(`${ruta}/:id/invitacion`,...soloAdmin,manejar(async req => transaccion(pool,async db => {
      objeto(req.body || {},[]);
      const cuenta = await cuentaBloqueada(db,rol,req.params.id);
      if (cuenta.correo_verificado_en) fallo(409,'La cuenta ya está verificada. Su responsable puede recuperar la contraseña desde el acceso.');
      if (!cuenta.correo) fallo(409,'Esta clínica todavía no tiene una cuenta responsable.');
      if (rol === 'usuario' && !cuenta.activo) fallo(409,'Reactiva la cuenta antes de enviar una invitación.');
      await guardarEnlace(db,proveedor,{rol,cuenta,correo:cuenta.correo,tipo:'activacion',adminId:req.usuario.id});
      await registrarAccionAdmin(db,req.usuario.id,rol,req.params.id,'reenviar_invitacion');
      return {body:{mensaje:'Invitación enviada. El enlace anterior ya no es válido.'}};
    })));
    app.post(`${ruta}/:id/correo`,...soloAdmin,manejar(async req => {
      objeto(req.body,['correo','revision','password_actual']);
      const correo = await validarCorreo(req.body.correo,proveedor,validarDominio);
      return transaccion(pool,async db => {
        const cuenta = await cuentaBloqueada(db,rol,req.params.id); revisarRevision(req.body,cuenta);
        const {rows:[admin]} = await db.query('SELECT password_hash FROM administradores WHERE id_administrador=$1',[req.usuario.id]);
        if (typeof req.body.password_actual !== 'string' || Buffer.byteLength(req.body.password_actual)>1024 || !admin || !await verificarPassword(req.body.password_actual,admin.password_hash)) fallo(403,'La contraseña del administrador no es correcta.');
        if (!cuenta.correo) fallo(409,'Esta clínica no tiene una cuenta de acceso.');
        if (!cuenta.password_hash) fallo(409,'La persona debe establecer una contraseña local antes de cambiar su correo de acceso.');
        if (correo === cuenta.correo?.toLowerCase().trim()) fallo(400,'Escribe un correo distinto al actual.');
        const {rows} = await db.query(`SELECT 1 FROM ${c.tabla} WHERE LOWER(TRIM(${c.correo}))=$1`,[correo]);
        if (rows.length) fallo(409,'El correo ya está registrado.');
        await guardarEnlace(db,proveedor,{rol,cuenta,correo,tipo:cuenta.correo_verificado_en ? 'correo' : 'activacion',adminId:req.usuario.id});
        await registrarAccionAdmin(db,req.usuario.id,rol,req.params.id,'solicitar_correo');
        return {body:{mensaje:'Enviamos la confirmación al nuevo correo. El actual se mantiene hasta verificarlo. Si la cuenta no estaba activada, su responsable deberá elegir una contraseña.'}};
      });
    }));
  }
  app.delete('/api/admin/usuarios/:id',...soloAdmin,manejar(async req => {
    objeto(req.body,['password']);
    if (typeof req.body.password !== 'string' || !req.body.password || Buffer.byteLength(req.body.password)>1024) fallo(400,'Ingresa tu contraseña de administrador.');
    return transaccion(pool,async db => {
      await cuentaBloqueada(db,'usuario',req.params.id);
      const {rows:[admin]} = await db.query('SELECT password_hash FROM administradores WHERE id_administrador=$1',[req.usuario.id]);
      if (!admin || !await verificarPassword(req.body.password,admin.password_hash)) fallo(403,'La contraseña del administrador no es correcta.');
      const {rows} = await db.query("SELECT 1 FROM citas WHERE id_usuario=$1 AND estado='confirmada' LIMIT 1",[req.params.id]);
      if (rows.length) fallo(409,'No se puede eliminar: el usuario tiene citas activas. Finaliza o cancela las citas primero.');
      await db.query("DELETE FROM sesiones_activas WHERE rol='usuario' AND cuenta_id=$1",[req.params.id]);
      await db.query("DELETE FROM desafios_correo WHERE rol='usuario' AND cuenta_id=$1",[req.params.id]);
      await db.query("DELETE FROM enlaces_cuentas_admin WHERE rol='usuario' AND cuenta_id=$1",[req.params.id]);
      await db.query('DELETE FROM usuarios WHERE id_usuario=$1',[req.params.id]);
      await registrarAccionAdmin(db,req.usuario.id,'usuario',req.params.id,'eliminar');
      return {body:{mensaje:'El usuario y sus registros relacionados se eliminaron permanentemente.'}};
    });
  }));
  app.post('/api/auth/confirmar-cuenta',manejar(async req => {
    objeto(req.body,['token','password']);
    const {token,password} = req.body;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fallo(400,'Enlace inválido o vencido.');
    // Leer sin bloquear para adquirir siempre primero el bloqueo de la cuenta.
    const {rows:[referencia]} = await pool.query('SELECT rol,cuenta_id FROM enlaces_cuentas_admin WHERE token_hash=$1',[hashToken(token)]);
    if (!referencia) fallo(400,'Enlace inválido o vencido. Solicita una nueva invitación a administración.');
    return transaccion(pool,async db => {
      const cuenta = await cuentaBloqueada(db,referencia.rol,referencia.cuenta_id);
      const {rows:[enlace]} = await db.query('SELECT *,vence_en>now() AS vigente FROM enlaces_cuentas_admin WHERE token_hash=$1 FOR UPDATE',[hashToken(token)]);
      if (!enlace || !enlace.vigente || enlace.version_sesion !== cuenta.version_sesion || enlace.correo_anterior !== cuenta.correo) fallo(400,'Enlace inválido o vencido. Solicita uno nuevo.');
      if (referencia.rol === 'usuario' && !cuenta.activo) fallo(409,'La cuenta está desactivada. Contacta con administración.');
      const c = CUENTAS[enlace.rol];
      if (enlace.tipo === 'activacion') {
        if (cuenta.correo_verificado_en) fallo(409,'La cuenta ya está activada.');
        const error = validarPassword(password);
        if (error) fallo(400,error);
        const hash = await hashearPassword(password);
        await db.query(`UPDATE ${c.tabla} SET password_hash=$1,correo_verificado_en=now(),version_sesion=version_sesion+1,${c.correo}=$3 WHERE ${c.id}=$2`,[hash,cuenta.id,enlace.correo_nuevo]);
      } else {
        if (!cuenta.correo_verificado_en || !cuenta.password_hash) fallo(409,'La cuenta cambió. Solicita otra confirmación.');
        await db.query(`UPDATE ${c.tabla} SET ${c.correo}=$1,correo_verificado_en=now(),version_sesion=version_sesion+1${enlace.rol === 'usuario' ? ',google_sub=NULL' : ''} WHERE ${c.id}=$2`,[enlace.correo_nuevo,cuenta.id]);
      }
      await db.query('DELETE FROM enlaces_cuentas_admin WHERE rol=$1 AND cuenta_id=$2',[enlace.rol,cuenta.id]);
      await db.query('DELETE FROM desafios_correo WHERE rol=$1 AND cuenta_id=$2',[enlace.rol,cuenta.id]);
      await db.query('DELETE FROM sesiones_activas WHERE rol=$1 AND cuenta_id=$2',[enlace.rol,cuenta.id]);
      await registrarAccionAdmin(db,enlace.administrador_id,enlace.rol,cuenta.id,enlace.tipo === 'activacion' ? 'activar' : 'confirmar_correo');
      return {body:{mensaje:enlace.tipo === 'activacion' ? 'Cuenta activada. Ya puedes iniciar sesión con tu contraseña.' : 'Correo actualizado. Inicia sesión con tu nuevo correo.',rol:enlace.rol}};
    });
  }));
}
module.exports = { registrarGestionCuentasAdmin, hashToken, datosUsuario };
