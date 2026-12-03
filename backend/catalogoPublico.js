// La auditoría permanece en BD. La API pública no expone valores pendientes,
// ni siquiera si una sede ya tenía teléfono u horarios antes de la importación.
// Contrato #163: los requisitos se publican únicamente dentro de cada servicio
// individual activo, nunca combinados en un campo general de la clínica.

function normalizarServicioPublico(servicio) {
  if (!servicio || typeof servicio !== 'object') return servicio;
  const requisitosLimpios =
    typeof servicio.requisitos === 'string' && servicio.requisitos.trim()
      ? servicio.requisitos.trim()
      : null;
  const detalleLimpio =
    typeof servicio.detalle_servicio === 'string' && servicio.detalle_servicio.trim()
      ? servicio.detalle_servicio.trim()
      : null;
  const costoTextoLimpio =
    typeof servicio.costo_texto === 'string' && servicio.costo_texto.trim()
      ? servicio.costo_texto.trim()
      : null;
  const tieneCosto =
    servicio.costo !== null &&
    servicio.costo !== undefined &&
    String(servicio.costo).trim() !== '' &&
    Number.isFinite(Number(servicio.costo));

  return {
    ...servicio,
    id_clinica_servicio: servicio.id_clinica_servicio ?? null,
    id_servicio: servicio.id_servicio ?? null,
    nombre: servicio.nombre ?? '',
    categoria: servicio.categoria ?? null,
    detalle_servicio: detalleLimpio,
    requisitos: requisitosLimpios,
    costo: tieneCosto ? Number(servicio.costo) : null,
    costo_texto: costoTextoLimpio,
    requiere_cita: Boolean(servicio.requiere_cita ?? true),
  };
}

function fichaPublica(ficha) {
  const { revision_catalogo: revision, ...publica } = ficha;
  delete publica.requisitos;

  if (Array.isArray(publica.servicios_detallados)) {
    publica.servicios_detallados = publica.servicios_detallados.map(normalizarServicioPublico);
  }
  if (Array.isArray(publica.servicios) && publica.servicios.some((s) => s && typeof s === 'object')) {
    publica.servicios = publica.servicios.map(normalizarServicioPublico);
  }

  if (!revision) return publica;
  for (const campo of revision.campos_no_publicar || []) {
    if (['telefono', 'correo_contacto', 'codigo_postal'].includes(campo)) publica[campo] = null;
    if (campo === 'horario') {
      publica.horario = null;
      publica.horarios = [];
      if ('modalidad_horario' in publica) publica.modalidad_horario = null;
    }
  }
  // Las notas internas pueden contener el teléfono/horario descartado.
  publica.datos_por_confirmar = null;
  return publica;
}

module.exports = { fichaPublica, normalizarServicioPublico };
