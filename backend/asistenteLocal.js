const { municipios } = require('../frontend/src/data/municipios-oaxaca.json');
const { fechaValida } = require('./horarios');
const { interpretarFechaPublica } = require('./asistenteFechas');

const normalizar = texto => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const municipiosOrdenados = municipios.map(m => ({ nombre: m.nombre, clave: normalizar(m.nombre) }))
  .sort((a, b) => b.clave.length - a.clave.length);

function interpretarConsulta(pregunta, ahora = Date.now()) {
  const texto = normalizar(pregunta);
  const args = {};
  const personal = /\b(mi|mis)\s+(proxima[s]?\s+)?cita[s]?\b|\b(tengo|tenia)\s+(una\s+)?citas?\b/.test(texto);
  if (personal) {
    const fecha = texto.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    if (fecha && !fechaValida(fecha)) return { tipo: 'aclarar', mensaje: 'Indica una fecha válida con formato AAAA-MM-DD.' };
    if (/\b(cancelar|reservar|reprogramar|cambiar|agendar)\b/.test(texto)) return { tipo: 'navegacion', ruta: '/mis-citas' };
    if (fecha || /\b(hoy|manana)\b/.test(texto)) {
      return { tipo: 'personal', herramienta: 'consultarMisCitasPorFecha', args: { fecha: fecha || (texto.includes('manana') ? 'manana' : 'hoy') } };
    }
    if (/\bproxima\b/.test(texto)) return { tipo: 'personal', herramienta: 'consultarMiProximaCita', args };
    if (/\bestado\b/.test(texto) || UUID.test(texto)) {
      return { tipo: 'personal', herramienta: 'consultarEstadoDeMiCita', args: { id_cita: texto.match(UUID)?.[0] } };
    }
    const estado = texto.includes('cancelad') ? 'cancelada' : texto.includes('completad') ? 'completada'
      : texto.includes('no asist') ? 'no_asistio' : texto.includes('confirmad') ? 'confirmada'
        : texto.includes('pendiente') || texto.includes('proximas') ? 'proximas' : 'todas';
    return { tipo: 'personal', herramienta: 'consultarMisCitas', args: { estado } };
  }
  // Nada de estos textos se remite a Gemini, ni siquiera para clasificarlos.
  if (/\b(urgencia|emergencia|sangrado abundante|no puedo respirar|desmayo)\b/.test(texto)) return { tipo: 'urgencia' };
  if (/\b(tengo|siento|soy|estoy|me duele|mi nombre|me llamo|diagnostico|tratamiento|sintoma|embarazada|positivo|positiva|curp|expediente|mi domicilio|mi direccion)\b/.test(texto) ||
      /\bcitas? de (?!centros?\b|clinicas?\b|salud\b)/.test(texto) ||
      /@|\b\d{6,}\b|\b\d{1,3}[.,]\d{3,}/.test(texto.replace(UUID, ''))) return { tipo: 'privada' };

  const palabras = ` ${texto.replace(/[?.!,]/g, ' ')} `;
  const coincidencias = municipiosOrdenados.filter(m => palabras.includes(` ${m.clave} `));
  const distintos = coincidencias.filter(m => !coincidencias.some(otro => otro !== m && otro.clave.includes(m.clave)));
  if (distintos.length > 1) return { tipo: 'aclarar', mensaje: 'Mencionaste varios municipios. Indica uno para consultar sus centros sin mezclar resultados.' };
  const municipio = distintos[0];
  if (municipio) args.municipio = municipio.nombre;
  const its = /\b(its|vih|sifilis)\b/.test(texto);
  const ile = /\b(ile|aborto|interrupcion legal del embarazo)\b/.test(texto);
  if (its || ile) args.servicio = its && ile ? 'ambos' : its ? 'its' : 'ile';
  const id = pregunta.match(UUID)?.[0];
  if (id) args.id_clinica = id;
  const requisito = /\bine\b/.test(texto) ? 'INE'
    : /\bidentificacion oficial\b/.test(texto) ? 'identificación oficial'
      : /\bcomprobante de domicilio\b/.test(texto) ? 'comprobante de domicilio' : null;
  const nombreEntreComillas = pregunta.match(/["“]([^"”]{2,120})["”]/)?.[1]?.trim();
  const nombreExplicito = pregunta.match(/(?:del (?:centro|hospital)|de la (?:cl[ií]nica|unidad))\s+(.+?)[?.!]*$/i)?.[1]?.trim();
  if (!id && (nombreEntreComillas || nombreExplicito)) args.nombre = nombreEntreComillas || nombreExplicito;

  let consulta = texto;
  if (municipio) consulta = consulta.replace(municipio.clave, '');
  if (args.nombre) consulta = consulta.replace(normalizar(args.nombre), '');
  const limpiarBusqueda = valor => valor
    .replace(/^(?:(?:pruebas?|servicios?|deteccion|vacunas?|vacunacion|analisis|estudios?)\s+(?:de|para|contra)\s+)+/, '')
    .replace(/\s+(?:que\s+)?(?:ofrece[n]?|realiza[n]?|hace[n]?|tiene[n]?)\s+(?:el|la|los|las)\s+(?:clinica|centro|hospital).*$/, '')
    .replace(/\s+(?:para|el)\s+(?:(?:el|dia|de)\s+)*(?:manana|hoy|pasado manana|\d).*$/, '')
    .replace(/\s+(?:como\s+(?:un\s+)?requisito|antes de|para (?:acudir|asistir|la consulta)|por favor|en\s+(?:el|la)\b).*$/, '')
    .replace(/\s+(?:en|de la clinica|del centro)\s*$/, '')
    .replace(/[?¿!¡"“”.,]+/g, '').trim().slice(0, 100);
  const requisitoLibre = consulta.match(/\b(?:piden|pidan|solicitan|exigen|aceptan|requieren|necesito llevar|llevar|presentar)\s+(?:(?:llevar|presentar|tu|su|mi|el|la|los|las|un|una)\s+)*(.+)/)?.[1];
  const requisitoBuscado = requisito || (requisitoLibre ? limpiarBusqueda(requisitoLibre) : '');
  const disponibilidad = /\b(disponibilidad|cupos?|citas? disponibles|horas? disponibles)\b/.test(consulta);
  if (disponibilidad) {
    const fechas = interpretarFechaPublica(pregunta, ahora);
    if (fechas.error) return { tipo: 'aclarar', mensaje: fechas.error };
    Object.assign(args, fechas);
  }
  const servicioLibre = consulta.match(/\b(?:pruebas?|deteccion|servicios?|vacunas?|vacunacion|analisis|estudios?)\s+(?:rapidas?\s+)?(?:de|del|para|contra)\s+(.+)/)?.[1]
    || consulta.match(/\b(?:ofrecen|ofrece|ofrezcan|realizan|realiza|hacen|hace)\s+(?:(?:las?|los?|el|un[ao]s?)\s+)?(.+)/)?.[1]
    || consulta.match(/\b(?:clinicas?|centros?|hospitales?)\s+(?:con|que tienen)\s+(.+)/)?.[1];
  const textoBuscado = servicioLibre ? limpiarBusqueda(servicioLibre) : '';
  const servicioEspecifico = textoBuscado && !/^(?:its|vih|sifilis|ile|aborto|interrupcion legal del embarazo)(?:\s+(?:y|e|o)\s+(?:its|vih|sifilis|ile|aborto|interrupcion legal del embarazo))*$|\b(?:cupos?|citas?|disponibilidad|horarios?)\b/.test(textoBuscado);
  // No convertir un municipio desconocido o un nombre ambiguo en "todos".
  const lugar = pregunta.match(/\ben\s+(?!(?:qu[eé]\s+)?(?:cl[ií]nicas?|centros?|hospitales?)\b)(.+?)[?.!]*$/i)?.[1]?.trim();
  if (!municipio && lugar && !args.nombre && !id && !/^oaxaca$/i.test(lugar)) {
    return { tipo: 'aclarar', mensaje: 'Indica el municipio oficial completo o escribe el nombre del centro entre comillas para buscarlo sin confusiones.' };
  }

  let herramienta;
  if (/\b(cercan[oa]s?|cerca|distancia)\b/.test(consulta)) herramienta = 'buscarCentrosCercanos';
  else if (disponibilidad) herramienta = !servicioEspecifico && (args.nombre || args.id_clinica) ? 'consultarDisponibilidad' : 'buscarDisponibilidad';
  else if (requisitoBuscado && !/^cita(?: previa)?$/.test(requisitoBuscado)) herramienta = 'consultarRequisitos';
  else if (/\b(horarios?|abre|abren|cierr[ae]n?|atienden a)\b/.test(consulta)) herramienta = 'consultarHorarios';
  else if (/\b(modalidad(?:es)?|costos?|cuesta|cuestan|precio[s]?|gratuit[oa]s?|cobran|de pago|mixt[oa]s?)\b/.test(consulta)) herramienta = 'consultarCostos';
  else if (requisito || /\b(requisitos?|documentos?|necesito llevar|requiere cita)\b/.test(consulta)) herramienta = 'consultarRequisitos';
  else if (/\b(ficha|informacion del centro|direccion|telefono)\b/.test(consulta)) herramienta = 'obtenerFichaCentro';
  else if (servicioEspecifico) herramienta = 'buscarInformacionCatalogo';
  else if (/\b(servicios?)\b/.test(consulta)) herramienta = 'consultarServicios';
  else if (its || ile || /\b(centros?|clinicas?|hospitales?|buscar|donde)\b/.test(texto)) herramienta = 'buscarCentros';
  if (herramienta) {
    if (herramienta === 'consultarRequisitos' && requisitoBuscado && !/^cita(?: previa)?$/.test(requisitoBuscado)) args.requisito = requisitoBuscado;
    if (herramienta === 'buscarInformacionCatalogo') args.texto = textoBuscado;
    if (herramienta === 'buscarDisponibilidad' && servicioEspecifico) args.texto = textoBuscado;
    return { tipo: 'publica', herramienta, args };
  }
  if (/\b(citas?|agendar|reservar)\b/.test(texto)) return { tipo: 'navegacion', ruta: '/agendar-cita' };
  if (/\b(sesion|contrasena|cuenta|registro)\b/.test(texto)) return { tipo: 'navegacion', ruta: '/login' };
  if (/\b(hola|ayuda|funciona|puntoax|mapa|favoritos)\b/.test(texto)) return { tipo: 'navegacion', ruta: '/mapa' };
  return { tipo: 'aclarar' };
}

function respuestaOrientacion(plan) {
  if (plan.tipo === 'urgencia') return 'Si estás ante una emergencia, llama al 911 o acude a urgencias. PuntOax no evalúa síntomas ni sustituye una valoración médica.';
  if (plan.tipo === 'privada') return 'Para proteger tu privacidad, esta consulta no se enviará a la IA externa. No puedo dar diagnósticos ni consultar datos de otras personas. Puedes buscar un centro en [Mapa de centros](/mapa) o revisar tus propias citas en [Mis citas](/mis-citas).';
  if (plan.tipo === 'navegacion') {
    if (plan.ruta === '/mis-citas') return 'Puedes consultar y gestionar tus reservas desde [Mis citas](/mis-citas). El asistente es de solo lectura: no reserva, cancela ni modifica citas.';
    if (plan.ruta === '/agendar-cita') return 'Para reservar, elige centro, servicio y un cupo disponible en [Agendar cita](/agendar-cita). Revisa los requisitos registrados antes de confirmar. El asistente no realiza la reserva por ti.';
    if (plan.ruta === '/login') return 'Puedes entrar, registrarte o recuperar tu acceso desde [Iniciar sesión](/login). Nunca compartas aquí tu contraseña ni códigos de verificación.';
    return 'En PuntOax puedes buscar centros por municipio y servicio en [Mapa de centros](/mapa), consultar sus fichas y guardar favoritos; reservar en [Agendar cita](/agendar-cita) y revisar tus reservas en [Mis citas](/mis-citas).';
  }
  return plan.mensaje || 'Puedo consultar centros, servicios, horarios, modalidad de atención, requisitos y cupos registrados. Puedes indicar un servicio, una fecha, el municipio completo o el nombre del centro entre comillas. También puedes usar el [Mapa de centros](/mapa).';
}

// Texto del catálogo se renderiza como texto, no como instrucciones/Markdown.
const seguro = v => String(v ?? '').replace(/[[\]<>*`]/g, '').replace(/\]\(/g, '').slice(0, 1400);
function describirResultado(nombre, r) {
  if (r?.error) return `No pude completar la consulta: ${seguro(r.error)} Puedes revisar el [Mapa de centros](/mapa).`;
  if (r?.requiere_ubicacion_o_municipio) return seguro(r.mensaje);
  const centros = r?.centros || (r?.centro ? [r.centro] : []);
  if (!centros.length) return `${seguro(r?.aviso || r?.mensaje || 'No encontré centros aprobados que coincidan con esa consulta.')} Puedes ajustar la búsqueda en el [Mapa de centros](/mapa).`;
  const descripcion = centros.slice(0, 5).map(c => {
    const lineas = [`**${seguro(c.nombre)}**${c.municipio ? ` · ${seguro(c.municipio)}` : ''}`];
    if (c.direccion) lineas.push(`Dirección: ${seguro(c.direccion)}`);
    if (c.distancia_km != null) lineas.push(`Distancia aproximada en línea recta: ${Number(c.distancia_km).toFixed(2)} km.`);
    const horarios = c.horarios || [];
    if (nombre === 'consultarHorarios' || nombre === 'obtenerFichaCentro') {
      lineas.push(horarios.length ? horarios.map(h => `${seguro(h.dia)}: ${seguro(h.descripcion)}`).join('\n')
        : c.horario_texto ? `Horario registrado: ${seguro(c.horario_texto)}` : 'Horario no registrado; confirma con el centro.');
      lineas.push('El horario general no equivale a cupos disponibles.');
    }
    const items = c.costos || c.requisitos || c.servicios || [];
    for (const s of items) {
      lineas.push(`Servicio: ${seguro(s.servicio || s.nombre)}`);
      if (s.detalle_servicio) lineas.push(seguro(s.detalle_servicio));
      if (nombre === 'consultarCostos' || nombre === 'obtenerFichaCentro') lineas.push(
        s.estado_costo === 'pendiente' || !s.modalidad_atencion
          ? 'Modalidad de atención no registrada o pendiente de confirmar; no implica gratuidad.'
          : `Modalidad de atención: ${seguro(s.etiqueta_modalidad || 'Por confirmar')}.${s.nota ? ` ${seguro(s.nota)}` : ''}`
      );
      if (nombre === 'consultarRequisitos' || nombre === 'obtenerFichaCentro' || nombre === 'buscarInformacionCatalogo') {
        lineas.push(`Requisitos: ${seguro(s.requisitos || 'No registrados; confirma con el centro.')}`);
        if (s.estado_requisitos && s.estado_requisitos !== 'confirmado') lineas.push('Requisitos pendientes de confirmar con el centro.');
        if (s.requiere_cita != null) lineas.push(`Requiere cita previa: ${s.requiere_cita ? 'Sí' : 'No'}.`);
      }
    }
    if (nombre === 'consultarDisponibilidad' || nombre === 'buscarDisponibilidad') {
      const datos = nombre === 'buscarDisponibilidad' ? c : r;
      lineas.push(`Cupos disponibles consultados: ${Number(datos.total_cupos_disponibles || 0)}.`);
      for (const cupo of datos.proximos_cupos_disponibles || []) lineas.push(`${seguro(cupo.fecha)} · ${seguro(cupo.hora)} h · ${seguro(cupo.servicio)}`);
      lineas.push('La disponibilidad puede cambiar; confirma tu reserva en [Agendar cita](/agendar-cita).');
    }
    if (c.id_clinica) lineas.push(`[Ver ficha](/mapa?centro=${c.id_clinica})`);
    return lineas.join('\n');
  }).join('\n\n');
  if (r.texto_buscado) return `Centros que mencionan ${seguro(r.texto_buscado)} en sus servicios o requisitos registrados:\n\n${descripcion}\n\nLa mención corresponde a lo publicado por cada clínica. Revisa el detalle de su ficha para confirmar el servicio y sus condiciones.`;
  if (r.desde && r.hasta) return `Disponibilidad consultada del ${seguro(r.desde)} al ${seguro(r.hasta)} (hora de Oaxaca):\n\n${descripcion}`;
  return r.requisito_buscado
    ? `${descripcion}\n\nEstos centros mencionan ${seguro(r.requisito_buscado)} en sus requisitos registrados. Revisa la lista completa en su ficha; esto no significa que ese documento sea suficiente ni que sea el único aceptado.`
    : descripcion;
}

module.exports = { interpretarConsulta, respuestaOrientacion, describirResultado };
