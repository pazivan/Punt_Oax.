const { REGEX_CORREO, validarPassword, verificarDominioCorreo } = require('./validacionesRegistro');
const { permitido } = require('./correo');

async function crearAdministrador(pool, cuerpo, hashearPassword, enviarDesafio, proveedor, validarDominio = verificarDominioCorreo) {
  const nombre = typeof cuerpo?.nombre === 'string' ? cuerpo.nombre.trim() : '';
  const correo = typeof cuerpo?.correo === 'string' ? cuerpo.correo.trim().toLowerCase() : '';
  if (!nombre || nombre.length > 150) return { status: 400, body: { error: 'El nombre es obligatorio y debe tener como máximo 150 caracteres.' } };
  if (correo.length > 255 || !REGEX_CORREO.test(correo)) return { status: 400, body: { error: 'Ingresa un correo electrónico válido.' } };
  const errorPassword = validarPassword(cuerpo?.password);
  if (errorPassword) return { status: 400, body: { error: errorPassword } };
  if (!permitido(correo) || !proveedor?.listo()) return { status: 503, body: { error: 'El correo no está disponible. Inténtalo más tarde.' } };
  const dominio = await validarDominio(correo);
  if (!dominio.ok) return { status: 400, body: { error: dominio.error } };
  try {
    const hash = await hashearPassword(cuerpo.password);
    const { rows } = await pool.query(
      'INSERT INTO administradores (nombre, correo, password_hash) VALUES ($1, $2, $3) RETURNING id_administrador, nombre, correo, fecha_registro',
      [nombre, correo, hash]
    );
    try {
      await enviarDesafio({ rol: 'administrador', correo }, 'verificacion');
    } catch {
      await pool.query('DELETE FROM administradores WHERE id_administrador=$1 AND correo_verificado_en IS NULL', [rows[0].id_administrador]);
      return { status: 503, body: { error: 'No se pudo enviar el código. Inténtalo de nuevo.' } };
    }
    return { status: 201, body: { mensaje: 'Cuenta creada. La persona deberá verificar su correo antes de iniciar sesión.', administrador: rows[0] } };
  } catch (error) {
    if (error.code === '23505') return { status: 409, body: { error: 'Ya existe un administrador con ese correo.' } };
    if (error.code === '23514') return { status: 400, body: { error: 'Ingresa un correo electrónico válido.' } };
    throw error;
  }
}

function registrarRutasAdminAdministradores(app, { pool, autenticarToken, requerirRol, hashearPassword, enviarDesafio, proveedor, limiteIp }) {
  app.post('/api/admin/administradores', autenticarToken, requerirRol(['administrador']), async (req, res) => {
    try {
      if (!await limiteIp(req, 'verificar')) return res.status(429).json({ error: 'Demasiadas solicitudes. Inténtalo más tarde.' });
      const resultado = await crearAdministrador(pool, req.body, hashearPassword, enviarDesafio, proveedor);
      return res.status(resultado.status).json(resultado.body);
    } catch (error) {
      console.error('Error al crear administrador:', error.message);
      return res.status(500).json({ error: 'No se pudo crear el administrador.' });
    }
  });
}
module.exports = { crearAdministrador, registrarRutasAdminAdministradores };
