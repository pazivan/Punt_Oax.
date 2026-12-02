export function diasConAtencion(horarios = []) {
  const dias = new Set();
  for (const horario of horarios) {
    if (!horario.cruza_medianoche) dias.add(Number(horario.dia_semana));
  }
  return [...dias].sort((a, b) => a - b);
}
