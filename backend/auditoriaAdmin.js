async function registrarAccionAdmin(db, administradorId, rol, cuentaId, accion, campos = []) {
  if (!administradorId) return;
  await db.query(`INSERT INTO acciones_administracion(administrador_id,rol_cuenta,cuenta_id,accion,campos)
    VALUES($1,$2,$3,$4,$5)`, [administradorId, rol, cuentaId, accion, campos]);
}
module.exports = { registrarAccionAdmin };
