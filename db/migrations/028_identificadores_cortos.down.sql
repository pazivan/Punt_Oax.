-- Reversión de la migración 028 (identificadores cortos)

ALTER TABLE citas DROP CONSTRAINT IF EXISTS chk_citas_codigo_referencia_formato;
DROP INDEX IF EXISTS uq_citas_codigo_referencia;
ALTER TABLE citas DROP COLUMN IF EXISTS codigo_referencia;

ALTER TABLE solicitudes_clinicas DROP CONSTRAINT IF EXISTS chk_solicitudes_codigo_referencia_formato;
DROP INDEX IF EXISTS uq_solicitudes_clinicas_codigo_referencia;
ALTER TABLE solicitudes_clinicas DROP COLUMN IF EXISTS codigo_referencia;

ALTER TABLE clinicas DROP CONSTRAINT IF EXISTS chk_clinicas_codigo_referencia_formato;
DROP INDEX IF EXISTS uq_clinicas_codigo_referencia;
ALTER TABLE clinicas DROP COLUMN IF EXISTS codigo_referencia;

DROP FUNCTION IF EXISTS generar_codigo_referencia(TEXT, TEXT);
DROP SEQUENCE IF EXISTS seq_codigo_referencia_cita;
DROP SEQUENCE IF EXISTS seq_codigo_referencia_solicitud;
DROP SEQUENCE IF EXISTS seq_codigo_referencia_clinica;
