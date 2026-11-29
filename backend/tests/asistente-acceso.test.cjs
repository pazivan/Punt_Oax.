const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { autenticarToken, requerirRol } = require('../auth');
const { registrarRutasAsistente } = require('../asistenteIA');

test('el endpoint rechaza visitantes y tokens inválidos antes de consultar al asistente', async () => {
  const app = express();
  app.use(express.json());
  registrarRutasAsistente(app, { pool: null, autenticarToken, requerirRol });
  const servidor = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => servidor.once('listening', resolve));
    const url = `http://127.0.0.1:${servidor.address().port}/api/asistente/consultar`;
    const opciones = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pregunta: 'Hola' }) };
    const visitante = await fetch(url, opciones);
    assert.equal(visitante.status, 401);
    assert.equal((await visitante.json()).codigo, 'SESION_REQUERIDA');
    const tokenInvalido = await fetch(url, { ...opciones, headers: { ...opciones.headers, Authorization: 'Bearer invalido' } });
    assert.notEqual(tokenInvalido.status, 200);
  } finally {
    await new Promise((resolve) => servidor.close(resolve));
  }
});

test('solo el rol usuario pasa la autorización del asistente', async () => {
  const app = express();
  app.use(express.json());
  const autenticarPrueba = (req, _res, next) => { req.usuario = { rol: req.get('x-rol-prueba') }; next(); };
  registrarRutasAsistente(app, { pool: null, autenticarToken: autenticarPrueba, requerirRol });
  const servidor = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => servidor.once('listening', resolve));
    const url = `http://127.0.0.1:${servidor.address().port}/api/asistente/consultar`;
    for (const rol of ['clinica', 'administrador']) {
      const respuesta = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-rol-prueba': rol },
        body: JSON.stringify({ pregunta: 'Hola' }),
      });
      assert.equal(respuesta.status, 403);
    }
    const paciente = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-rol-prueba': 'usuario' },
      body: JSON.stringify({ pregunta: '' }),
    });
    assert.equal(paciente.status, 400);
    assert.match((await paciente.json()).error, /Escribe una pregunta/);
  } finally {
    await new Promise((resolve) => servidor.close(resolve));
  }
});
