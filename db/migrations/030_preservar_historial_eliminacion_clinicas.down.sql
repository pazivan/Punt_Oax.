DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM migracion_municipios_reporte WHERE id_clinica IS NULL)
     OR EXISTS (SELECT 1 FROM solicitudes_clinicas WHERE id_clinica IS NULL)
     OR EXISTS (SELECT 1 FROM clinicas_documentos WHERE id_clinica IS NULL) THEN
    RAISE EXCEPTION 'No se puede revertir: hay historial conservado de clínicas eliminadas; respaldar la BD y revertir manualmente.';
  END IF;
END $$;
ALTER TABLE migracion_municipios_reporte DROP CONSTRAINT migracion_municipios_reporte_id_clinica_fkey;
ALTER TABLE migracion_municipios_reporte DROP CONSTRAINT uq_migracion_municipios_reporte_clinica;
ALTER TABLE migracion_municipios_reporte DROP CONSTRAINT migracion_municipios_reporte_pkey;
ALTER TABLE migracion_municipios_reporte ALTER COLUMN id_clinica SET NOT NULL;
ALTER TABLE migracion_municipios_reporte DROP COLUMN id_reporte;
ALTER TABLE migracion_municipios_reporte ADD PRIMARY KEY (id_clinica);
ALTER TABLE migracion_municipios_reporte
  ADD CONSTRAINT migracion_municipios_reporte_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica);
ALTER TABLE solicitudes_clinicas DROP CONSTRAINT solicitudes_clinicas_id_clinica_fkey;
ALTER TABLE solicitudes_clinicas ALTER COLUMN id_clinica SET NOT NULL;
ALTER TABLE solicitudes_clinicas
  ADD CONSTRAINT solicitudes_clinicas_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica) ON DELETE CASCADE;
ALTER TABLE clinicas_documentos DROP CONSTRAINT clinicas_documentos_id_clinica_fkey;
ALTER TABLE clinicas_documentos ALTER COLUMN id_clinica SET NOT NULL;
ALTER TABLE clinicas_documentos
  ADD CONSTRAINT clinicas_documentos_id_clinica_fkey
  FOREIGN KEY (id_clinica) REFERENCES clinicas(id_clinica) ON DELETE RESTRICT;
