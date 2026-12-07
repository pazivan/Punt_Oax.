const { fechaValida, enHorarioReservableSql } = require('./horarios');
const { sumarDias, VENTANA_AGENDA_DIAS } = require('./generadorCupos');
const { festivoNacional } = require('./agendaClinica');
const { resolverMunicipio } = require('../frontend/src/utils/municipios.mjs');
const { fechaMexico } = require('./asistenteFechas');

const normalizar = texto => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const patron = texto => `\\m${normalizar(texto).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}\\M`;
const normalizarSql = expresion => `translate(LOWER(COALESCE(${expresion}, '')), 'áéíóúüñ', 'aeiouun')`;

function filtrosPublicos(args, condiciones, valores) {
  const agregar = valor => { valores.push(valor); return `$${valores.length}`; };
  if (args.municipio) {
    const municipio = resolverMunicipio(args.municipio);
    if (!municipio) return 'Indica el nombre oficial completo del municipio de Oaxaca.';
    condiciones.push(`c.municipio_clave = ${agregar(municipio.cvegeo)}`);
  }
  if (args.servicio === 'its' || args.servicio === 'ile') {
    condiciones.push(`LOWER(TRIM(s.categoria)) = ${agregar(args.servicio)}`);
  } else if (args.servicio === 'ambos') {
    condiciones.push(`EXISTS (SELECT 1 FROM clinicas_servicios cs2 JOIN servicios s2 USING(id_servicio)
      WHERE cs2.id_clinica=c.id_clinica AND cs2.activo AND s2.activo AND LOWER(TRIM(s2.categoria))='its')
      AND EXISTS (SELECT 1 FROM clinicas_servicios cs2 JOIN servicios s2 USING(id_servicio)
      WHERE cs2.id_clinica=c.id_clinica AND cs2.activo AND s2.activo AND LOWER(TRIM(s2.categoria))='ile')`);
  }
  if (args.id_clinica) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.id_clinica)) return 'El identificador de clínica no es válido.';
    condiciones.push(`c.id_clinica = ${agregar(args.id_clinica)}::uuid`);
  }
  if (args.nombre) condiciones.push(`${normalizarSql('c.nombre')} = ${agregar(normalizar(args.nombre))}`);
  return null;
}

async function buscarInformacionCatalogo(db, args = {}) {
  const texto = typeof args.texto === 'string' ? args.texto.trim().slice(0, 100) : '';
  if (!texto) return { error: 'Indica qué servicio o información buscas en las clínicas.' };
  const valores = [patron(texto)];
  const condiciones = ["c.estado_publicacion='aprobada'", 'cs.activo', 's.activo'];
  const error = filtrosPublicos(args, condiciones, valores);
  if (error) return { error };
  // Buscar también en el detalle y requisitos de cada servicio, antes de limitar
  // los centros. Una categoría ITS/ILE no sustituye lo escrito por la clínica.
  condiciones.push(`(${normalizarSql('s.nombre')} ~ $1 OR ${normalizarSql('s.descripcion')} ~ $1
    OR ${normalizarSql('cs.detalle_servicio')} ~ $1 OR ${normalizarSql('cs.requisitos')} ~ $1)`);
  const { rows } = await db.query(`SELECT c.id_clinica, c.nombre, c.municipio, c.direccion,
    json_agg(json_build_object('nombre',s.nombre,'detalle_servicio',cs.detalle_servicio,
      'requisitos',cs.requisitos,'categoria',s.categoria) ORDER BY s.nombre) AS servicios
    FROM clinicas c JOIN clinicas_servicios cs USING(id_clinica) JOIN servicios s USING(id_servicio)
    WHERE ${condiciones.join(' AND ')}
    GROUP BY c.id_clinica ORDER BY c.nombre, c.id_clinica LIMIT 5`, valores);
  return { centros: rows, total: rows.length, texto_buscado: texto,
    aviso: `No encontré centros aprobados que mencionen ${texto} en sus servicios o requisitos registrados.` };
}

async function buscarDisponibilidad(db, args = {}) {
  const desde = args.desde ?? fechaMexico();
  if (!fechaValida(desde) || desde < '0001-01-01') return { error: 'Indica una fecha inicial válida con formato AAAA-MM-DD.' };
  const hasta = args.hasta ?? sumarDias(desde, Math.min(29, (Date.parse('9999-12-31') - Date.parse(desde)) / 86400000));
  if (!fechaValida(desde) || !fechaValida(hasta) || desde < '0001-01-01' || hasta < desde ||
      (Date.parse(hasta) - Date.parse(desde)) / 86400000 >= VENTANA_AGENDA_DIAS) {
    return { error: `Indica fechas válidas en un intervalo de hasta ${VENTANA_AGENDA_DIAS} días.` };
  }
  const festivos = [];
  for (let fecha = desde; fecha <= hasta;) {
    if (festivoNacional(fecha)) festivos.push(fecha);
    if (fecha === hasta) break;
    fecha = sumarDias(fecha, 1);
  }
  const valores = [desde, hasta, festivos];
  const condiciones = ["c.estado_publicacion='aprobada'", 'cs.activo', 's.activo', 'ed.habilitado',
    'ed.fecha_hora_inicio > NOW()',
    "ed.fecha_hora_inicio >= $1::date::timestamp AT TIME ZONE 'America/Mexico_City'",
    "ed.fecha_hora_inicio < ($2::date+1)::timestamp AT TIME ZONE 'America/Mexico_City'",
    "NOT ((ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date = ANY($3::date[]))",
    enHorarioReservableSql('ed.fecha_hora_inicio', 'cs.id_clinica', { complementario: 'ed.es_complementario' }),
    `NOT EXISTS (SELECT 1 FROM clinicas_dias_bloqueados b WHERE b.id_clinica=c.id_clinica
      AND b.fecha=(ed.fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date)`,
    `NOT EXISTS (SELECT 1 FROM citas ci JOIN espacios_disponibles ocupado USING(id_espacio)
      WHERE ocupado.id_clinica_servicio=ed.id_clinica_servicio AND ci.estado <> 'cancelada'
        AND ocupado.fecha_hora_inicio < ed.fecha_hora_inicio + INTERVAL '1 hour'
        AND ocupado.fecha_hora_inicio + INTERVAL '1 hour' > ed.fecha_hora_inicio)`];
  const error = filtrosPublicos(args, condiciones, valores);
  if (error) return { error };
  if (args.texto) {
    valores.push(patron(args.texto));
    const parametro = `$${valores.length}`;
    condiciones.push(`(${normalizarSql('s.nombre')} ~ ${parametro} OR ${normalizarSql('s.descripcion')} ~ ${parametro}
      OR ${normalizarSql('cs.detalle_servicio')} ~ ${parametro})`);
  }
  const { rows } = await db.query(`WITH disponibles AS (
    SELECT c.id_clinica, c.nombre, c.municipio, c.direccion, ed.fecha_hora_inicio, s.nombre AS servicio,
      COUNT(*) OVER(PARTITION BY c.id_clinica) AS total_cupos_disponibles,
      ROW_NUMBER() OVER(PARTITION BY c.id_clinica ORDER BY ed.fecha_hora_inicio,s.nombre,ed.id_espacio) AS posicion
    FROM espacios_disponibles ed JOIN clinicas_servicios cs USING(id_clinica_servicio)
      JOIN servicios s USING(id_servicio) JOIN clinicas c ON c.id_clinica=cs.id_clinica
    WHERE ${condiciones.join(' AND ')}
  ) SELECT id_clinica,nombre,municipio,direccion,total_cupos_disponibles,
    json_agg(json_build_object(
      'fecha',to_char(fecha_hora_inicio AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD'),
      'hora',to_char(fecha_hora_inicio AT TIME ZONE 'America/Mexico_City','HH24:MI'),
      'servicio',servicio) ORDER BY fecha_hora_inicio,servicio) AS proximos_cupos_disponibles
    FROM disponibles WHERE posicion <= 15
    GROUP BY id_clinica,nombre,municipio,direccion,total_cupos_disponibles
    ORDER BY MIN(fecha_hora_inicio),nombre,id_clinica LIMIT 5`, valores);
  return { desde, hasta, total: rows.length, centros: rows.map(c => ({ ...c,
    habilitado_citas: true, total_cupos_disponibles: Number(c.total_cupos_disponibles) })),
  aviso: `No encontré cupos disponibles en centros aprobados del ${desde} al ${hasta} para esa búsqueda.` };
}

module.exports = { buscarInformacionCatalogo, buscarDisponibilidad };
