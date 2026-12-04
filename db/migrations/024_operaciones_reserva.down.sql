DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM citas_operaciones_reserva) THEN
        RAISE EXCEPTION 'Existen operaciones de reserva confirmadas; no se pueden descartar.';
    END IF;
END $$;
DROP TABLE citas_operaciones_reserva;
