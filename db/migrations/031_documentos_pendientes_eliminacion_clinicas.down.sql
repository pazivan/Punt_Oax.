DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM clinicas_documentos_pendientes_eliminacion) THEN
    RAISE EXCEPTION 'No se puede revertir: hay archivos de documentos pendientes de eliminación; procésalos antes de revertir.';
  END IF;
END $$;
DROP TABLE IF EXISTS clinicas_documentos_pendientes_eliminacion;
