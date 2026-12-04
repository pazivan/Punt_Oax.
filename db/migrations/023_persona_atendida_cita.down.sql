DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM citas WHERE paciente_nombre IS NOT NULL OR paciente_apellidos IS NOT NULL) THEN
        RAISE EXCEPTION 'Existen nombres conservados en reservas; no se pueden descartar.';
    END IF;
END $$;
ALTER TABLE citas DROP COLUMN paciente_nombre, DROP COLUMN paciente_apellidos;
