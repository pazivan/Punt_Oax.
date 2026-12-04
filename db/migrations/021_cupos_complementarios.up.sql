-- Una autorización temporal pertenece al cupo, no al horario habitual de la ficha.
ALTER TABLE espacios_disponibles
    ADD COLUMN es_complementario BOOLEAN NOT NULL DEFAULT FALSE;

-- Incluye las canceladas: el índice parcial de citas activas no sirve para
-- consultar el historial de cada cupo en el calendario.
CREATE INDEX idx_citas_espacio_calendario ON citas (id_espacio);
