DO $$
DECLARE v_nombre text;
BEGIN
  SELECT conname INTO v_nombre FROM pg_constraint
   WHERE conrelid = 'migracion_municipios_reporte'::regclass AND contype = 'p';
  IF v_nombre IS NOT NULL THEN
    EXECUTE format('ALTER TABLE migracion_municipios_reporte DROP CONSTRAINT %I', v_nombre);
  END IF;
  SELECT conname INTO v_nombre FROM pg_constraint
   WHERE conrelid = 'migracion_municipios_reporte'::regclass AND contype = 'f'
     AND confrelid = 'clinicas'::regclass;
  IF v_nombre IS NOT NULL THEN
    EXECUTE format('ALTER TABLE migracion_municipios_reporte DROP CONSTRAINT %I', v_nombre);
  END IF;
END $$;
ALTER TABLE migracion_municipios_reporte
  ADD COLUMN IF NOT EXISTS id_reporte uuid NOT NULL DEFAULT gen_random_uuid(),
  ALTER COLUMN id_clinica DROP NOT NULL;
ALTER TABLE migracion_municipios_reporte ADD PRIMARY KEY (id_reporte);
ALTER TABLE migracion_municipios_reporte
  ADD CONSTRAINT uq_migracion_municipios_reporte_clinica UNIQUE (id_clinica);
ALTER TABLE migracion_municipios_reporte
  ADD CONSTRAINT migracion_municipios_reporte_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica) ON DELETE SET NULL;

UPDATE solicitudes_clinicas sc
SET datos_ficha = (CASE WHEN jsonb_typeof(sc.datos_ficha) = 'object' THEN sc.datos_ficha ELSE '{}'::jsonb END)
  || jsonb_build_object('clinica',
    (CASE WHEN jsonb_typeof(sc.datos_ficha->'clinica') = 'object' THEN sc.datos_ficha->'clinica' ELSE '{}'::jsonb END)
    || jsonb_build_object(
      'nombre', COALESCE(NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'nombre'), ''), c.nombre),
      'municipio', COALESCE(NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'municipio'), ''), c.municipio),
      'tipo_institucion', COALESCE(NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'tipo_institucion'), ''), c.tipo_institucion),
      'codigo_referencia', COALESCE(NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'codigo_referencia'), ''), c.codigo_referencia),
      'correo_contacto', COALESCE(NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'correo_contacto'), ''), c.correo_contacto),
      'telefono', COALESCE(NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'telefono'), ''), c.telefono)
    ))
FROM clinicas c
WHERE sc.id_clinica = c.id_clinica
  AND (
    NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'nombre'), '') IS NULL
    OR NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'municipio'), '') IS NULL
    OR NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'tipo_institucion'), '') IS NULL
    OR NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'codigo_referencia'), '') IS NULL
    OR NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'correo_contacto'), '') IS NULL
    OR NULLIF(BTRIM(sc.datos_ficha->'clinica'->>'telefono'), '') IS NULL
  );

DO $$
DECLARE v_nombre text;
BEGIN
  SELECT conname INTO v_nombre FROM pg_constraint
   WHERE conrelid = 'solicitudes_clinicas'::regclass AND contype = 'f'
     AND confrelid = 'clinicas'::regclass;
  IF v_nombre IS NOT NULL THEN
    EXECUTE format('ALTER TABLE solicitudes_clinicas DROP CONSTRAINT %I', v_nombre);
  END IF;
END $$;
ALTER TABLE solicitudes_clinicas ALTER COLUMN id_clinica DROP NOT NULL;
ALTER TABLE solicitudes_clinicas
  ADD CONSTRAINT solicitudes_clinicas_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica) ON DELETE SET NULL;

DO $$
DECLARE v_nombre text;
BEGIN
  SELECT conname INTO v_nombre FROM pg_constraint
   WHERE conrelid = 'clinicas_documentos'::regclass AND contype = 'f'
     AND confrelid = 'clinicas'::regclass;
  IF v_nombre IS NOT NULL THEN
    EXECUTE format('ALTER TABLE clinicas_documentos DROP CONSTRAINT %I', v_nombre);
  END IF;
END $$;
ALTER TABLE clinicas_documentos
  ADD CONSTRAINT clinicas_documentos_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica) ON DELETE CASCADE;
