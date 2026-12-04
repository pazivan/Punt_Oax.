DROP FUNCTION IF EXISTS distancia_municipio_postgis_km(varchar, double precision, double precision);
DROP INDEX IF EXISTS idx_municipios_ubicacion_ref;
ALTER TABLE municipios
  DROP COLUMN IF EXISTS ubicacion_ref,
  DROP COLUMN IF EXISTS radio_km,
  DROP COLUMN IF EXISTS longitud_ref,
  DROP COLUMN IF EXISTS latitud_ref;
