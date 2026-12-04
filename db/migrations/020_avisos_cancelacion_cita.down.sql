-- El migrador ejecuta este archivo dentro de una transacción. No permitir
-- inserciones entre la comprobación y la retirada de la tabla.
LOCK TABLE avisos_cancelacion_cita IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM avisos_cancelacion_cita) THEN
        RAISE EXCEPTION 'Existen avisos de cancelación; no se pueden descartar.';
    END IF;
END $$;
DROP TABLE avisos_cancelacion_cita;
