const { fechaValida } = require('./horarios');
const { sumarDias } = require('./generadorCupos');

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const normalizar = texto => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function fechaMexico(ahora = Date.now()) {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ahora);
  const campos = Object.fromEntries(partes.map(p => [p.type, p.value]));
  return `${campos.year}-${campos.month}-${campos.day}`;
}

// Las fechas públicas se interpretan en Oaxaca, nunca según el reloj del navegador
// ni por inferencia de un proveedor externo.
function interpretarFechaPublica(pregunta, ahora = Date.now()) {
  const texto = normalizar(pregunta);
  const hoy = fechaMexico(ahora);
  let fecha;
  const iso = texto.match(/\b\d{4}-\d{2}-\d{2}\b/);
  const numerica = texto.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  const escrita = texto.match(new RegExp(`\\b(\\d{1,2}|primero)\\s+(?:de\\s+)?(${MESES.join('|')})(?:\\s+(?:de[l]?\\s+)?(\\d{4}|(?:el\\s+)?proximo\\s+ano|(?:el\\s+)?ano\\s+que\\s+viene|(?:el\\s+)?ano\\s+actual|este\\s+ano))?\\b`));
  if (iso) fecha = iso[0];
  else if (numerica) fecha = `${numerica[3]}-${numerica[2].padStart(2, '0')}-${numerica[1].padStart(2, '0')}`;
  else if (escrita) {
    let anio = Number(hoy.slice(0, 4));
    const explicito = escrita[3];
    if (/^\d{4}$/.test(explicito || '')) anio = Number(explicito);
    else if (/proximo|viene/.test(explicito || '')) anio++;
    const mes = String(MESES.indexOf(escrita[2]) + 1).padStart(2, '0');
    const dia = escrita[1] === 'primero' ? '01' : escrita[1].padStart(2, '0');
    fecha = `${anio}-${mes}-${dia}`;
    if (!explicito && fecha < hoy) fecha = `${anio + 1}-${mes}-${dia}`;
  } else if (/\bpasado\s+manana\b/.test(texto)) fecha = sumarDias(hoy, 2);
  else if (/\bmanana\b/.test(texto) && !/\bpor la manana\b/.test(texto)) fecha = sumarDias(hoy, 1);
  else if (/\bhoy\b/.test(texto)) fecha = hoy;
  if (!fecha && new RegExp(`\\b(${MESES.join('|')}|lunes|martes|miercoles|jueves|viernes|sabado|domingo|semana)\\b`).test(texto)) {
    return { error: 'Indica el día que quieres consultar; por ejemplo, mañana o 2 de enero de 2027.' };
  }
  if (!fecha) return {};
  if (!fechaValida(fecha) || fecha < '0001-01-01') return { error: 'Indica una fecha válida; por ejemplo, 2027-01-02 o 2 de enero de 2027.' };
  return { desde: fecha, hasta: fecha };
}

module.exports = { fechaMexico, interpretarFechaPublica };
