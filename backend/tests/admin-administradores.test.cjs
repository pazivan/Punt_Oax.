const { test } = require('node:test');
const assert = require('node:assert/strict');
const { crearAdministrador, registrarRutasAdminAdministradores } = require('../adminAdministradores');
const proveedor = { listo: () => true };
const dominio = async () => ({ ok: true });
const enviar = async () => { throw new Error('No debe enviar correo'); };
const hashear = async () => { throw new Error('No debe generar hashes'); };
const cuerpo = { nombre: 'Ana', correo: 'ana@correo.mx', password: 'Clave123!' };
const actor = { id: '11111111-1111-4111-8111-111111111111', rol: 'administrador', version_sesion: 0 };
const cuenta = { id_administrador: actor.id, activo: true, correo_verificado_en: new Date(), version_sesion: 0, es_principal: false };

function conexionDeLectura(filas) {
  return { connect: async () => ({
    release() {},
    query: async sql => {
      if (/^(BEGIN|ROLLBACK|COMMIT|SELECT pg_advisory)/.test(sql)) return { rows: [] };
      if (sql.startsWith('SELECT * FROM administradores')) return { rows: filas };
      if (sql.startsWith('SELECT 1 FROM administradores WHERE es_principal')) return { rows: [{ principal: true }] };
      throw new Error('No debe cambiar cuentas');
    },
  }) };
}

test('valida nombre, correo y política de contraseña antes de operar', async () => {
  const pool = { connect: async () => { throw new Error('No debe acceder a la base'); } };
  for (const invalido of [{ nombre: '' }, { nombre: 'a'.repeat(151) }, { correo: 'invalido' }, { password: 'debil' }]) {
    const resultado = await crearAdministrador(pool, { ...cuerpo, ...invalido }, hashear, enviar, proveedor, dominio, actor);
    assert.equal(resultado.status, 400);
  }
});

test('no permite crear cuentas sin identidad autenticada de administrador', async () => {
  for (const identidad of [undefined, { ...actor, rol: 'usuario' }, { ...actor, id: 'invalido' }]) {
    const resultado = await crearAdministrador(conexionDeLectura([]), cuerpo, hashear, enviar, proveedor, dominio, identidad);
    assert.equal(resultado.status, 403);
  }
});

test('una cuenta eliminada, desactivada, sin verificar o con sesión antigua no puede crear administradores', async () => {
  for (const filas of [[], [{ ...cuenta, activo: false }], [{ ...cuenta, correo_verificado_en: null }], [{ ...cuenta, version_sesion: 1 }]]) {
    assert.equal((await crearAdministrador(conexionDeLectura(filas), cuerpo, hashear, enviar, proveedor, dominio, actor)).status, 403);
  }
});

test('un administrador adicional no puede darse permisos principales desde el formulario', async () => {
  const resultado = await crearAdministrador(conexionDeLectura([cuenta]), { ...cuerpo, es_principal: true }, hashear, enviar, proveedor, dominio, actor);
  assert.equal(resultado.status, 403);
});

test('todas las rutas de gestión y eliminación propia exigen autenticación y rol administrador', () => {
  const rutas = [];
  const app = Object.fromEntries(['get', 'post', 'patch', 'delete'].map(metodo => [metodo, (path, ...middleware) => rutas.push({ metodo, path, middleware })]));
  const autenticarToken = () => {};
  registrarRutasAdminAdministradores(app, {
    pool: {}, autenticarToken, requerirRol: roles => { assert.deepEqual(roles, ['administrador']); return 'rol'; },
  });
  assert.equal(rutas.length, 6);
  for (const ruta of rutas) {
    assert.equal(ruta.middleware[0], autenticarToken);
    assert.equal(ruta.middleware[1], 'rol');
  }
  assert.ok(rutas.find(r => r.metodo === 'delete' && r.path.endsWith('/mi-cuenta')));
});
