-- Migración 028: Identificadores cortos únicos, legibles y persistentes
-- Conserva intactos los UUID de llaves primarias y foráneas.

CREATE SEQUENCE IF NOT EXISTS seq_codigo_referencia_clinica START 1 INCREMENT 1;
CREATE SEQUENCE IF NOT EXISTS seq_codigo_referencia_solicitud START 1 INCREMENT 1;
CREATE SEQUENCE IF NOT EXISTS seq_codigo_referencia_cita START 1 INCREMENT 1;

CREATE OR REPLACE FUNCTION generar_codigo_referencia(prefijo TEXT, nombre_secuencia TEXT)
RETURNS VARCHAR(20)
LANGUAGE plpgsql
AS $$
DECLARE
  alfabeto CONSTANT TEXT := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  base CONSTANT BIGINT := 31;
  modulo CONSTANT BIGINT := 887503681;
  indice BIGINT;
  valor BIGINT;
  codigo TEXT := '';
  pos INT;
BEGIN
  indice := nextval(nombre_secuencia::regclass);
  valor := ((indice * 265443571) + 104729) % modulo;
  FOR i IN 1..6 LOOP
    pos := ((valor % base)::INT) + 1;
    codigo := substr(alfabeto, pos, 1) || codigo;
    valor := valor / base;
  END LOOP;
  RETURN UPPER(BTRIM(prefijo)) || '-' || codigo;
END;
$$;

-- 1. Clínicas (CLN-XXXXXX)
ALTER TABLE clinicas
  ADD COLUMN IF NOT EXISTS codigo_referencia VARCHAR(20);

WITH pendientes AS (
  SELECT id_clinica
  FROM clinicas
  WHERE codigo_referencia IS NULL
  ORDER BY fecha_registro ASC, id_clinica ASC
)
UPDATE clinicas c
SET codigo_referencia = generar_codigo_referencia('CLN', 'seq_codigo_referencia_clinica')
FROM pendientes p
WHERE c.id_clinica = p.id_clinica
  AND c.codigo_referencia IS NULL;

ALTER TABLE clinicas
  ALTER COLUMN codigo_referencia SET DEFAULT generar_codigo_referencia('CLN', 'seq_codigo_referencia_clinica');
ALTER TABLE clinicas
  ALTER COLUMN codigo_referencia SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_clinicas_codigo_referencia
  ON clinicas (codigo_referencia);

ALTER TABLE clinicas DROP CONSTRAINT IF EXISTS chk_clinicas_codigo_referencia_formato;
ALTER TABLE clinicas ADD CONSTRAINT chk_clinicas_codigo_referencia_formato
  CHECK (codigo_referencia ~ '^CLN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$');

-- 2. Solicitudes de clínicas (SOL-XXXXXX)
ALTER TABLE solicitudes_clinicas
  ADD COLUMN IF NOT EXISTS codigo_referencia VARCHAR(20);

WITH pendientes AS (
  SELECT id_solicitud
  FROM solicitudes_clinicas
  WHERE codigo_referencia IS NULL
  ORDER BY fecha_solicitud ASC, id_solicitud ASC
)
UPDATE solicitudes_clinicas sc
SET codigo_referencia = generar_codigo_referencia('SOL', 'seq_codigo_referencia_solicitud')
FROM pendientes p
WHERE sc.id_solicitud = p.id_solicitud
  AND sc.codigo_referencia IS NULL;

ALTER TABLE solicitudes_clinicas
  ALTER COLUMN codigo_referencia SET DEFAULT generar_codigo_referencia('SOL', 'seq_codigo_referencia_solicitud');
ALTER TABLE solicitudes_clinicas
  ALTER COLUMN codigo_referencia SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_solicitudes_clinicas_codigo_referencia
  ON solicitudes_clinicas (codigo_referencia);

ALTER TABLE solicitudes_clinicas DROP CONSTRAINT IF EXISTS chk_solicitudes_codigo_referencia_formato;
ALTER TABLE solicitudes_clinicas ADD CONSTRAINT chk_solicitudes_codigo_referencia_formato
  CHECK (codigo_referencia ~ '^SOL-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$');

-- 3. Citas (CIT-XXXXXX)
ALTER TABLE citas
  ADD COLUMN IF NOT EXISTS codigo_referencia VARCHAR(20);

WITH pendientes AS (
  SELECT id_cita
  FROM citas
  WHERE codigo_referencia IS NULL
  ORDER BY fecha_reserva ASC, id_cita ASC
)
UPDATE citas ci
SET codigo_referencia = generar_codigo_referencia('CIT', 'seq_codigo_referencia_cita')
FROM pendientes p
WHERE ci.id_cita = p.id_cita
  AND ci.codigo_referencia IS NULL;

ALTER TABLE citas
  ALTER COLUMN codigo_referencia SET DEFAULT generar_codigo_referencia('CIT', 'seq_codigo_referencia_cita');
ALTER TABLE citas
  ALTER COLUMN codigo_referencia SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_citas_codigo_referencia
  ON citas (codigo_referencia);

ALTER TABLE citas DROP CONSTRAINT IF EXISTS chk_citas_codigo_referencia_formato;
ALTER TABLE citas ADD CONSTRAINT chk_citas_codigo_referencia_formato
  CHECK (codigo_referencia ~ '^CIT-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$');
