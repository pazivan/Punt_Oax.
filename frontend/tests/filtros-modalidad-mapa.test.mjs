import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  coincideFiltroHorario,
  coincideFiltroModalidad,
  coincideFiltroServicio,
  coincideFiltroTipoInstitucion,
  modalidadVisibleCentro,
} from '../src/utils/centros.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('#165: no mezcla modalidad de ITS con ILE al filtrar', () => {
  const clinicaItsGratuitaIlePago = {
    id_clinica: 'c-mixta',
    nombre: 'Clínica Integral Oaxaca',
    tipo_institucion: 'ong',
    categorias: ['ITS', 'ILE'],
    servicios: ['Detección de ITS', 'Interrupción Legal del Embarazo (ILE)'],
    servicios_detallados: [
      { categoria: 'ITS', nombre: 'Detección de ITS', modalidad_atencion: 'gratuita' },
      { categoria: 'ILE', nombre: 'Interrupción Legal del Embarazo (ILE)', modalidad_atencion: 'de_pago' },
    ],
    horarios: [{ dia_semana: 1, apertura: '08:00', cierre: '16:00', es_24_horas: false }],
  };

  // Caso crítico de coordinación: ITS gratuita + ILE de pago NUNCA debe aparecer como ILE gratuita
  assert.equal(coincideFiltroServicio(clinicaItsGratuitaIlePago, 'Aborto'), true);
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'gratuita', 'Aborto'), false);
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'de_pago', 'Aborto'), true);

  // Para ITS sí coincide como gratuita y no como de_pago
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'gratuita', 'ITS'), true);
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'de_pago', 'ITS'), false);

  // Para Ambos y Todos la sede es mixta, nunca completamente gratuita
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'gratuita', 'Ambos'), false);
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'mixta', 'Ambos'), true);
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'gratuita', 'todos'), false);
  assert.equal(coincideFiltroModalidad(clinicaItsGratuitaIlePago, 'mixta', 'todos'), true);

  // Etiqueta visible según filtro de servicio activo
  assert.equal(modalidadVisibleCentro(clinicaItsGratuitaIlePago, 'ITS'), 'gratuita');
  assert.equal(modalidadVisibleCentro(clinicaItsGratuitaIlePago, 'Aborto'), 'de_pago');
  assert.equal(modalidadVisibleCentro(clinicaItsGratuitaIlePago, 'todos'), 'mixta');
});

test('#165: nunca deduce gratuidad cuando la modalidad es desconocida ni desde tipo_institucion', () => {
  const publicaSinModalidad = {
    id_clinica: 'c-pub-null',
    nombre: 'Centro Público Sin Modalidad',
    tipo_institucion: 'publica',
    categorias: ['ITS'],
    servicios: ['Detección de ITS'],
    servicios_detallados: [
      { categoria: 'ITS', nombre: 'Detección de ITS', modalidad_atencion: null },
    ],
    horarios: [{ dia_semana: 6, apertura: '09:00', cierre: '14:00', es_24_horas: false }],
  };

  assert.equal(coincideFiltroModalidad(publicaSinModalidad, 'gratuita', 'todos'), false);
  assert.equal(coincideFiltroModalidad(publicaSinModalidad, 'gratuita', 'ITS'), false);
  assert.equal(coincideFiltroModalidad(publicaSinModalidad, 'todos', 'ITS'), true);
  assert.equal(coincideFiltroTipoInstitucion(publicaSinModalidad, 'publica'), true);
  assert.equal(coincideFiltroHorario(publicaSinModalidad, 'fines-semana'), true);
  assert.equal(modalidadVisibleCentro(publicaSinModalidad, 'todos'), null);

  // Clínica privada con jornada gratuita: tipo_institucion y modalidad conviven de forma independiente
  const privadaConJornadaGratuita = {
    id_clinica: 'c-priv-free',
    nombre: 'Clínica Privada Jornada',
    tipo_institucion: 'privada',
    categorias: ['ITS'],
    servicios: ['Detección de ITS'],
    servicios_detallados: [
      { categoria: 'ITS', nombre: 'Detección de ITS', modalidad_atencion: 'gratuita' },
    ],
    horarios: [{ dia_semana: 2, apertura: '00:00', cierre: '23:59', es_24_horas: true }],
  };

  assert.equal(coincideFiltroTipoInstitucion(privadaConJornadaGratuita, 'privada'), true);
  assert.equal(coincideFiltroModalidad(privadaConJornadaGratuita, 'gratuita', 'ITS'), true);
  assert.equal(coincideFiltroHorario(privadaConJornadaGratuita, '24-horas'), true);
  assert.equal(coincideFiltroHorario(privadaConJornadaGratuita, 'nocturno'), false);
});

test('#165: MapaCentros integra selectores de modalidad y tipo de institucion sin turno nocturno', () => {
  const fuenteMapa = fs.readFileSync(
    path.resolve(__dirname, '../src/components/Inicio/MapaCentros.jsx'),
    'utf8'
  );
  assert.match(fuenteMapa, /Filtrar por modalidad de atención/);
  assert.match(fuenteMapa, /Filtrar por tipo de institución/);
  assert.doesNotMatch(fuenteMapa, /value:\s*['"]nocturno['"]/);
});
