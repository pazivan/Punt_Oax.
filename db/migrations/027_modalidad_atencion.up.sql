-- Sustituir precios específicos en la interfaz y contratos activos por modalidad de atención (#164),
-- conservando las columnas históricas costo y costo_texto sin pérdida de datos previos.
ALTER TABLE clinicas_servicios
  ADD COLUMN IF NOT EXISTS modalidad_atencion VARCHAR(20);

ALTER TABLE clinicas_servicios
  DROP CONSTRAINT IF EXISTS chk_clinicas_servicios_modalidad_atencion;

ALTER TABLE clinicas_servicios
  ADD CONSTRAINT chk_clinicas_servicios_modalidad_atencion
  CHECK (modalidad_atencion IS NULL OR modalidad_atencion IN ('gratuita', 'de_pago', 'mixta'));

UPDATE clinicas_servicios
SET modalidad_atencion = CASE
  WHEN costo_texto ~* '(mixt|cuota de recuperaci|escala|subsidi)' THEN 'mixta'
  WHEN (costo IS NOT NULL AND costo = 0)
    OR LOWER(BTRIM(COALESCE(costo_texto, ''))) IN ('gratuito', 'gratuita', 'sin costo') THEN 'gratuita'
  WHEN (costo IS NOT NULL AND costo > 0)
    OR LOWER(BTRIM(COALESCE(costo_texto, ''))) IN ('de pago', 'pago', 'con costo') THEN 'de_pago'
  ELSE NULL
END
WHERE modalidad_atencion IS NULL;

CREATE INDEX IF NOT EXISTS idx_clinicas_servicios_modalidad_activo
  ON clinicas_servicios (modalidad_atencion)
  WHERE activo = TRUE AND modalidad_atencion IS NOT NULL;
