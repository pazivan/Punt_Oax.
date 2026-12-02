export function diasConAtencion(horarios = []) {
  const dias = new Set();
  for (const horario of horarios) {
    const dia = Number(horario.dia_semana);
    dias.add(dia);
    if (horario.cruza_medianoche && !horario.es_24_horas && horario.cierre >= '01:00') {
      dias.add((dia + 1) % 7);
    }
  }
  return [...dias].sort((a, b) => a - b);
}
