const { test } = require('node:test');
const assert = require('node:assert/strict');
const { crearAdministrador, registrarRutasAdminAdministradores } = require('../adminAdministradores');
const proveedor = { listo: () => true };
const dominio = async () => ({ ok: true });
const enviar = async () => {};

test('crea un administrador con correo normalizado y guarda solo el hash', async () => {
  let parametros;
  const pool = { query: async (_sql, params) => { parametros = params; return { rows: [{ nombre: params[0], correo: params[1] }] }; } };
  const resultado = await crearAdministrador(pool, { nombre: ' Ana ', correo: ' ANA@correo.mx ', password: 'Clave123!' }, async () => 'hash-seguro', enviar, proveedor, dominio);
  assert.equal(resultado.status, 201);
  assert.deepEqual(parametros, ['Ana', 'ana@correo.mx', 'hash-seguro']);
  assert.equal(resultado.body.administrador.password_hash, undefined);
});

test('rechaza datos inválidos y duplicados', async () => {
  const pool = { query: async () => { throw Object.assign(new Error(), { code: '23505' }); } };
  const hash = async () => 'hash';
  assert.equal((await crearAdministrador(pool, { nombre: '', correo: 'a@b.mx', password: 'Clave123!' }, hash, enviar, proveedor, dominio)).status, 400);
  assert.equal((await crearAdministrador(pool, { nombre: 'Ana', correo: 'invalido', password: 'Clave123!' }, hash, enviar, proveedor, dominio)).status, 400);
  assert.equal((await crearAdministrador(pool, { nombre: 'Ana', correo: 'a@b.mx', password: 'debil' }, hash, enviar, proveedor, dominio)).status, 400);
  assert.equal((await crearAdministrador(pool, { nombre: 'Ana', correo: 'a@b.mx', password: 'Clave123!' }, hash, enviar, proveedor, dominio)).status, 409);
});

test('rechaza direcciones que el proveedor de correo no puede atender', async () => {
  const pool = { query: async () => { throw new Error('no debe consultar la base'); } };
  const resultado = await crearAdministrador(pool, { nombre: 'Ana', correo: 'ana@demo.puntoax.invalid', password: 'Clave123!' }, async () => 'hash', enviar, proveedor, dominio);
  assert.equal(resultado.status, 503);
});

test('la ruta exige autenticación y rol administrador', () => {
  let ruta, middleware;
  const autenticarToken = () => {};
  registrarRutasAdminAdministradores({ post: (path, ...args) => { ruta = path; middleware = args; } }, {
    pool: {}, autenticarToken, requerirRol: (roles) => { assert.deepEqual(roles, ['administrador']); return 'rol'; }, hashearPassword: () => {},
  });
  assert.equal(ruta, '/api/admin/administradores');
  assert.equal(middleware[0], autenticarToken);
  assert.equal(middleware[1], 'rol');
});

test('si falla el correo, elimina la cuenta pendiente', async () => {
  const consultas = [];
  const pool = { query: async (sql, args) => { consultas.push([sql, args]); return { rows: [{ id_administrador: 'id', nombre: 'Ana', correo: 'a@b.mx' }] }; } };
  const fallo = async () => { throw new Error('fallo'); };
  const resultado = await crearAdministrador(pool, { nombre: 'Ana', correo: 'a@b.mx', password: 'Clave123!' }, async () => 'hash', fallo, proveedor, dominio);
  assert.equal(resultado.status, 503);
  assert.match(consultas[1][0], /DELETE FROM administradores.*correo_verificado_en IS NULL/);
});
