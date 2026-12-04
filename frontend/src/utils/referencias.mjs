export const PREFIJOS_REFERENCIA = Object.freeze({
  CLINICA: 'CLN',
  SOLICITUD: 'SOL',
  CITA: 'CIT',
});

export const ALFABETO_REFERENCIA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REGEX_CODIGO_CLINICA = /^CLN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
export const REGEX_CODIGO_SOLICITUD = /^SOL-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
export const REGEX_CODIGO_CITA = /^CIT-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
export const REGEX_CODIGO_CUALQUIERA = /^(CLN|SOL|CIT)-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

export function normalizarIdentificador(valor) {
  return typeof valor === 'string' ? valor.trim() : '';
}

export function normalizarCodigoReferencia(valor) {
  return normalizarIdentificador(valor).toUpperCase();
}

export function esUuid(valor) {
  return REGEX_UUID.test(normalizarIdentificador(valor));
}

export function esCodigoClinica(valor) {
  return REGEX_CODIGO_CLINICA.test(normalizarCodigoReferencia(valor));
}

export function esCodigoSolicitud(valor) {
  return REGEX_CODIGO_SOLICITUD.test(normalizarCodigoReferencia(valor));
}

export function esCodigoCita(valor) {
  return REGEX_CODIGO_CITA.test(normalizarCodigoReferencia(valor));
}

export function esIdentificadorClinica(valor) {
  return esUuid(valor) || esCodigoClinica(valor);
}

export function esIdentificadorSolicitud(valor) {
  return esUuid(valor) || esCodigoSolicitud(valor);
}

export function esIdentificadorCita(valor) {
  return esUuid(valor) || esCodigoCita(valor);
}
