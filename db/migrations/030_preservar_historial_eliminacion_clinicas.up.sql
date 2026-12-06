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
ALTER TABLE clinicas_documentos ALTER COLUMN id_clinica DROP NOT NULL;
ALTER TABLE clinicas_documentos
  ADD CONSTRAINT clinicas_documentos_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica) ON DELETE SET NULL;
