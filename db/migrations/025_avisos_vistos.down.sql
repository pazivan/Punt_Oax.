DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM citas WHERE recordatorio_visto_para IS NOT NULL)
     OR EXISTS (SELECT 1 FROM avisos_cancelacion_cita WHERE visto_en IS NOT NULL)
     OR EXISTS (SELECT 1 FROM solicitudes_clinicas WHERE resolucion_vista_para IS NOT NULL) THEN
    RAISE EXCEPTION 'No se puede descartar el reconocimiento persistido de los avisos';
  END IF;
END $$;
ALTER TABLE solicitudes_clinicas DROP COLUMN resolucion_vista_para;
ALTER TABLE avisos_cancelacion_cita DROP COLUMN visto_en;
ALTER TABLE citas DROP COLUMN recordatorio_visto_para;
