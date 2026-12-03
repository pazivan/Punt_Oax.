-- Preservar modalidades capturadas durante la vigencia de 027 en costo/costo_texto
-- únicamente cuando las columnas legadas estaban vacías, evitando pérdida de datos al revertir.
UPDATE clinicas_servicios
SET costo = CASE WHEN modalidad_atencion = 'gratuita' THEN 0 ELSE costo END,
    costo_texto = CASE modalidad_atencion
      WHEN 'gratuita' THEN 'Gratuito'
      WHEN 'de_pago' THEN 'De pago'
      WHEN 'mixta' THEN 'Modalidad mixta (cuota de recuperación)'
      ELSE costo_texto
    END
WHERE modalidad_atencion IS NOT NULL
  AND costo IS NULL
  AND (costo_texto IS NULL OR BTRIM(costo_texto) = '');

DROP INDEX IF EXISTS idx_clinicas_servicios_modalidad_activo;
ALTER TABLE clinicas_servicios
  DROP CONSTRAINT IF EXISTS chk_clinicas_servicios_modalidad_atencion,
  DROP COLUMN IF EXISTS modalidad_atencion;
