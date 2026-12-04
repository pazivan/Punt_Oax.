const { randomUUID } = require('node:crypto');
const { crearSesionActiva } = require('../../auth');
const { sumarDias } = require('../../generadorCupos');
const { festivoNacional } = require('../../agendaClinica');

async function prepararResumen(pool) {
  const centros = [];
  for (const marca of ['Principal', 'Ajena']) {
    const { rows: [centro] } = await pool.query(`INSERT INTO clinicas(nombre,estado_publicacion,
      municipio_clave,direccion,correo_verificado_en) VALUES($1,'aprobada','20067',$2,now()) RETURNING *`,
    [`Centro sintético ${marca} ${randomUUID().slice(0, 8)}`, `Calle sintética ${marca} 123, Oaxaca`]);
    centro.sesion = await crearSesionActiva(pool, { id: centro.id_clinica, rol: 'clinica', correo: 'centro@example.invalid' });
    centros.push(centro);
    for (let d = 0; d < 7; d++) await pool.query(`INSERT INTO horarios_atencion
      (id_clinica,dia_semana,hora_apertura,hora_cierre) VALUES($1,$2,'08:00','12:00')`, [centro.id_clinica, d]);
  }
  const { rows: [sinRequisitos] } = await pool.query(`INSERT INTO servicios(nombre,categoria)
    VALUES($1,'ITS') RETURNING id_servicio`, [`Orientación sintética ${randomUUID()}`]);
  const { rows: catalogo } = await pool.query(`SELECT * FROM servicios WHERE id_servicio=$1 OR
    id_servicio IN (SELECT DISTINCT ON(categoria) id_servicio FROM servicios
      WHERE id_servicio<>$1 ORDER BY categoria,nombre) ORDER BY nombre`, [sinRequisitos.id_servicio]);
  const [centro, ajena] = centros;
  const servicios = [];
  let fecha = sumarDias((await pool.query(`SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text fecha`)).rows[0].fecha, 3);
  while (festivoNacional(fecha)) fecha = sumarDias(fecha, 1);
  for (const s of catalogo) {
    const requisitos = s.id_servicio === sinRequisitos.id_servicio ? null :
      s.categoria === 'ITS' ? 'Documento sintético ITS\nSegunda indicación ITS' : 'Indicación sintética ILE';
    const { rows: [servicio] } = await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio,requisitos)
      VALUES($1,$2,$3) RETURNING *`, [centro.id_clinica, s.id_servicio, requisitos]);
    const { rows: [espacio] } = await pool.query(`INSERT INTO espacios_disponibles
      (id_clinica_servicio,fecha_hora_inicio) VALUES($1,($2::date+'09:00'::time) AT TIME ZONE 'America/Mexico_City') RETURNING *`,
    [servicio.id_clinica_servicio, fecha]);
    servicios.push({ ...s, ...servicio, espacio });
  }
  const its = servicios.find(s => s.categoria === 'ITS' && s.requisitos);
  const ile = servicios.find(s => s.categoria === 'ILE');
  const sin = servicios.find(s => !s.requisitos);
  const { rows: [complementario] } = await pool.query(`INSERT INTO espacios_disponibles
    (id_clinica_servicio,fecha_hora_inicio,es_complementario)
    VALUES($1,($2::date+'17:00'::time) AT TIME ZONE 'America/Mexico_City',TRUE) RETURNING *`,
  [its.id_clinica_servicio, fecha]);
  const { rows: [servicioAjeno] } = await pool.query(`INSERT INTO clinicas_servicios(id_clinica,id_servicio,requisitos)
    VALUES($1,$2,'REQUISITOS AJENOS') RETURNING id_clinica_servicio`, [ajena.id_clinica, its.id_servicio]);
  await pool.query(`INSERT INTO espacios_disponibles(id_clinica_servicio,fecha_hora_inicio)
    VALUES($1,($2::date+'09:00'::time) AT TIME ZONE 'America/Mexico_City')`, [servicioAjeno.id_clinica_servicio, fecha]);
  const { rows: [usuario] } = await pool.query(`INSERT INTO usuarios
    (correo,password_hash,correo_verificado_en,nombre,apellidos,telefono)
    VALUES($1,$2,now(),'Nombre previo','Apellido previo','+529511234567') RETURNING *`,
  [`${randomUUID()}@example.invalid`, 'x'.repeat(60)]);
  const sesion = await crearSesionActiva(pool, { id: usuario.id_usuario, rol: 'usuario', correo: usuario.correo });
  return {
    centro, ajena, its, ile, sin, complementario, fecha, usuario, sesion,
    async limpiar() {
      await pool.query('DELETE FROM sesiones_activas WHERE cuenta_id=ANY($1::uuid[])',
        [[usuario.id_usuario, ...centros.map(c => c.id_clinica)]]);
      await pool.query('DELETE FROM usuarios WHERE id_usuario=$1', [usuario.id_usuario]);
      await pool.query('DELETE FROM clinicas WHERE id_clinica=ANY($1::uuid[])', [centros.map(c => c.id_clinica)]);
      await pool.query('DELETE FROM servicios WHERE id_servicio=$1', [sinRequisitos.id_servicio]);
    },
  };
}
module.exports = { prepararResumen };
