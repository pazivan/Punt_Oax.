const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ALIAS, CAMPOS_TEXTO, validarFila, insertarClinica, actualizarClinica } = require('../scripts/importar-filtracion');

test('el importador ignora la columna heredada de nivel de atención', () => {
  assert.equal(Object.hasOwn(ALIAS, 'nivel_atencion'), false);
  assert.equal(CAMPOS_TEXTO.includes('nivel_atencion'), false);
  const fila = validarFila({
    id_origen: 'prueba-nivel', nombre: 'Centro de prueba', municipio: 'Oaxaca de Juárez',
    categoria: 'ITS', nivel_atencion: 'Primer Nivel', verificacion_datos: 'verificado', seleccionado: 'si',
  });
  assert.equal(Object.hasOwn(fila.datos, 'nivel_atencion'), false);
});

test('la migración retira la columna y las consultas de importación no la requieren', async () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '../../db/migrations/016_eliminar_nivel_atencion.up.sql'), 'utf8');
  assert.match(sql, /DROP COLUMN IF EXISTS nivel_atencion/);
  const consultas = [];
  const client = { query: async (texto, valores) => {
    consultas.push({ texto, valores });
    return { rows: [{ id_clinica: 'prueba' }] };
  } };
  const datos = {
    nombre: 'Centro', id_origen: 'prueba', situacion_ubicacion: 'pendiente',
    verificacion_datos: 'verificado',
  };
  await insertarClinica(client, datos);
  await actualizarClinica(client, 'prueba', datos);
  for (const { texto, valores } of consultas) {
    assert.doesNotMatch(texto, /nivel_atencion/);
    assert.equal(Math.max(...[...texto.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]))), valores.length);
  }
});
