const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const express = require('express');
const { registrarRutasGoogle } = require('../googleAuth');
const { firmar, verificar, clientId } = require('./google-fixture.cjs');

test('biblioteca oficial: valida firma RSA, audiencia, emisor, expiración, identidad y correo verificado', async () => {
  const datos = await verificar(firmar());
  assert.equal(datos.sub, '109876543210987654321');
  assert.equal(datos.email, 'google@puntoax.online');
  const otraClave = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const ahora = Math.floor(Date.now() / 1000);
  const invalidos = [
    'basura', firmar({}, otraClave), firmar({ aud: 'otro-cliente' }),
    firmar({ iss: 'https://atacante.example' }), firmar({ exp: ahora - 1 }),
    firmar({ email_verified: false }), firmar({ email_verified: 'true' }),
    firmar({ sub: '' }), firmar({ sub: 'x'.repeat(256) }), firmar({ email: 'sin-correo' }),
    firmar({ nonce: '' }), firmar({ iat: ahora + 600 }),
  ];
  for (const token of invalidos) {
    await assert.rejects(verificar(token), (error) => error.status === 401 && error.codigo === 'GOOGLE_TOKEN_INVALIDO');
  }
});

test('rutas públicas: Google deshabilitado, origen, tipo de contenido y límite de intentos', async () => {
  const app = express();
  app.use(express.json());
  let consultas = 0;
  registrarRutasGoogle(app, {
    pool: { query: async () => { consultas++; throw new Error('No debe consultar BD'); } },
    env: { GOOGLE_CLIENT_ID: '' },
  });
  const appProtegida = express();
  appProtegida.use(express.json());
  registrarRutasGoogle(appProtegida, {
    env: { GOOGLE_CLIENT_ID: clientId }, limiteIp: async () => false,
  });
  const servidor = app.listen(0, '127.0.0.1');
  const protegido = appProtegida.listen(0, '127.0.0.1');
  await Promise.all([servidor, protegido].map((s) => new Promise((r) => s.once('listening', r))));
  try {
    const pedir = (s, headers) => fetch(`http://127.0.0.1:${s.address().port}/api/auth/google/desafio`, {
      method: 'POST', headers, body: '{}',
    });
    assert.equal((await pedir(servidor, {})).status, 503);
    for (const headers of [
      {}, { Origin: 'https://atacante.example', 'Content-Type': 'application/json', 'X-Puntoax-Google': '1' },
      { Origin: 'http://localhost:5173', 'Content-Type': 'text/plain', 'X-Puntoax-Google': '1' },
      { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
    ]) assert.equal((await pedir(protegido, headers)).status, 403);
    assert.equal((await pedir(protegido, {
      Origin: 'http://localhost:5173', 'Content-Type': 'application/json', 'X-Puntoax-Google': '1',
    })).status, 429);
    assert.equal(consultas, 0);
  } finally {
    await Promise.all([servidor, protegido].map((s) => new Promise((r) => s.close(r))));
  }
});

test('establecer-password exige reautenticación reciente de Google, guarda hash sin desvincular y bloquea duplicados', async () => {
  const { createHash } = require('node:crypto');
  const sha = (v) => createHash('sha256').update(v).digest('hex');

  const cuenta = {
    id_usuario: '11111111-1111-4111-8111-111111111111',
    correo: 'google@puntoax.online',
    nombre: 'Ana',
    apellidos: 'López',
    telefono: null,
    google_sub: '109876543210987654321',
    password_hash: null,
    correo_verificado_en: '2026-12-01T00:00:00Z',
    version_sesion: 0,
    activo: true,
  };
  const desafios = new Map();

  const ejecutarQuery = async (sql, params = []) => {
    if (sql.includes('DELETE FROM desafios_google WHERE vence_en')) return { rows: [] };
    if (sql.includes('INSERT INTO desafios_google')) {
      desafios.set(params[0], {
        id_hash: params[0], navegador_hash: params[1], csrf_hash: params[2], nonce_hash: params[3], tipo: 'acceso',
      });
      return { rows: [] };
    }
    if (sql.includes('DELETE FROM desafios_google') && sql.includes('RETURNING *')) {
      const d = desafios.get(params[0]);
      if (d && d.navegador_hash === params[1] && d.csrf_hash === params[2] && d.tipo === params[3]) {
        desafios.delete(params[0]);
        return { rows: [d] };
      }
      return { rows: [] };
    }
    if (sql.includes('SELECT id_usuario') && sql.includes('FROM usuarios WHERE id_usuario=$1')) {
      return { rows: params[0] === cuenta.id_usuario ? [{ ...cuenta }] : [] };
    }
    if (sql.includes('UPDATE usuarios SET password_hash=$1 WHERE id_usuario=$2')) {
      cuenta.password_hash = params[0];
      return { rows: [] };
    }
    return { rows: [] };
  };

  const poolMock = {
    query: ejecutarQuery,
    connect: async () => ({ query: ejecutarQuery, release: () => {} }),
  };

  const app = express();
  app.use(express.json());
  registrarRutasGoogle(app, {
    pool: poolMock,
    crearSesionActiva: async () => ({ token: 'jwt', sesion_politica: {} }),
    verificarPassword: async () => false,
    hashearPassword: async (pw) => `hash:${pw}`,
    validarPassword: (pw) => (pw.length >= 8 ? null : 'Contraseña débil.'),
    autenticarToken: (req, _res, next) => {
      req.usuario = { id: cuenta.id_usuario, rol: 'usuario', correo: cuenta.correo };
      next();
    },
    requerirRol: () => (_req, _res, next) => next(),
    limiteIp: async () => true,
    env: { GOOGLE_CLIENT_ID: clientId },
    verificar,
  });

  const servidor = app.listen(0, '127.0.0.1');
  await new Promise((r) => servidor.once('listening', r));
  const base = `http://127.0.0.1:${servidor.address().port}`;
  try {
    const pedirDesafio = async () => {
      const r = await fetch(`${base}/api/auth/google/desafio`, {
        method: 'POST',
        headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json', 'X-Puntoax-Google': '1' },
        body: '{}',
      });
      const cookie = r.headers.get('set-cookie').split(';')[0];
      return { ...(await r.json()), cookie };
    };

    // 1. Rechaza si la credencial pertenece a otro usuario de Google
    const d1 = await pedirDesafio();
    const resOtro = await fetch(`${base}/api/auth/google/establecer-password`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173', 'Content-Type': 'application/json',
        'X-Puntoax-Google': '1', Cookie: d1.cookie,
      },
      body: JSON.stringify({
        desafio: d1.desafio, csrf: d1.csrf,
        credential: firmar({ nonce: d1.nonce, sub: 'otro-sub', email: 'otro@puntoax.online' }),
        passwordNueva: 'ClaveSegura1!', passwordConfirmacion: 'ClaveSegura1!',
      }),
    });
    assert.equal(resOtro.status, 403);
    assert.equal((await resOtro.json()).codigo, 'GOOGLE_IDENTIDAD_DISTINTA');
    assert.equal(cuenta.password_hash, null);

    // 1b. Rechaza si la credencial de Google no es reciente (> 5 min de antigüedad)
    const dAntiguo = await pedirDesafio();
    const ahoraSeg = Math.floor(Date.now() / 1000);
    const resAntiguo = await fetch(`${base}/api/auth/google/establecer-password`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173', 'Content-Type': 'application/json',
        'X-Puntoax-Google': '1', Cookie: dAntiguo.cookie,
      },
      body: JSON.stringify({
        desafio: dAntiguo.desafio, csrf: dAntiguo.csrf,
        credential: firmar({ nonce: dAntiguo.nonce, iat: ahoraSeg - 305, exp: ahoraSeg + 600 }),
        passwordNueva: 'ClaveSegura1!', passwordConfirmacion: 'ClaveSegura1!',
      }),
    });
    assert.equal(resAntiguo.status, 401);
    assert.equal((await resAntiguo.json()).codigo, 'GOOGLE_REAUTENTICACION_EXPIRADA');

    // 2. Un error de confirmación no consume el desafío y luego permite éxito con la misma credencial
    const d2 = await pedirDesafio();
    const credValida = firmar({ nonce: d2.nonce });
    const resNoCoincide = await fetch(`${base}/api/auth/google/establecer-password`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173', 'Content-Type': 'application/json',
        'X-Puntoax-Google': '1', Cookie: d2.cookie,
      },
      body: JSON.stringify({
        desafio: d2.desafio, csrf: d2.csrf,
        credential: credValida,
        passwordNueva: 'ClaveSegura1!', passwordConfirmacion: 'Distinta1!',
      }),
    });
    assert.equal(resNoCoincide.status, 400);
    assert.equal((await resNoCoincide.json()).codigo, 'PASSWORD_NO_COINCIDE');

    const resOk = await fetch(`${base}/api/auth/google/establecer-password`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173', 'Content-Type': 'application/json',
        'X-Puntoax-Google': '1', Cookie: d2.cookie,
      },
      body: JSON.stringify({
        desafio: d2.desafio, csrf: d2.csrf,
        credential: credValida,
        passwordNueva: 'ClaveSegura1!', passwordConfirmacion: 'ClaveSegura1!',
      }),
    });
    assert.equal(resOk.status, 200);
    const bodyOk = await resOk.json();
    assert.equal(bodyOk.tiene_password, true);
    assert.equal(bodyOk.tiene_google, true);
    assert.equal(cuenta.password_hash, 'hash:ClaveSegura1!');
    assert.equal(cuenta.google_sub, '109876543210987654321');
    assert.ok(sha('x'));

    // 3. No permite volver a usar establecer-password si ya tiene contraseña local
    const d3 = await pedirDesafio();
    const resDup = await fetch(`${base}/api/auth/google/establecer-password`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173', 'Content-Type': 'application/json',
        'X-Puntoax-Google': '1', Cookie: d3.cookie,
      },
      body: JSON.stringify({
        desafio: d3.desafio, csrf: d3.csrf,
        credential: firmar({ nonce: d3.nonce }),
        passwordNueva: 'OtraClave2!', passwordConfirmacion: 'OtraClave2!',
      }),
    });
    assert.equal(resDup.status, 409);
    assert.equal((await resDup.json()).codigo, 'PASSWORD_YA_ESTABLECIDO');
  } finally {
    await new Promise((r) => servidor.close(r));
  }
});
