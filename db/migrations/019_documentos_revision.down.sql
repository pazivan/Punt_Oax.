-- Se conservan todos los archivos y sus metadatos.
ALTER TABLE clinicas_documentos
    DROP COLUMN IF EXISTS vigente,
    DROP COLUMN IF EXISTS propuesto;
