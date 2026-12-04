-- No descartar una auditoría que ya contiene registros.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM citas_historial_atencion) THEN
        RAISE EXCEPTION 'El historial de atención contiene registros; no se puede descartar.';
    END IF;
END $$;
DROP TABLE citas_historial_atencion;
