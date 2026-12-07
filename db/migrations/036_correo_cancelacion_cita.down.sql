DROP INDEX avisos_cancelacion_correo_pendiente;
ALTER TABLE avisos_cancelacion_cita DROP COLUMN correo_estado, DROP COLUMN correo_intentos,
  DROP COLUMN correo_proximo_intento, DROP COLUMN correo_enviado_en;
