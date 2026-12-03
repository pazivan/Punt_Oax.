DROP INDEX IF EXISTS idx_clinicas_servicios_modalidad_activo;
ALTER TABLE clinicas_servicios
  DROP CONSTRAINT IF EXISTS chk_clinicas_servicios_modalidad_atencion,
  DROP COLUMN IF EXISTS modalidad_atencion;
