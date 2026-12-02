-- Los documentos continúan siendo privados. "vigente" distingue el respaldo
-- aprobado de archivos propuestos que todavía no han pasado por revisión.
ALTER TABLE clinicas_documentos
    ADD COLUMN IF NOT EXISTS vigente BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS propuesto BOOLEAN NOT NULL DEFAULT FALSE;
