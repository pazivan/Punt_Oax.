-- Revertir elimina autorizaciones temporales. No hacerlo si tienen citas futuras:
-- requieren resolver su continuidad antes de retirar el origen del cupo.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM espacios_disponibles ed JOIN citas ci USING (id_espacio)
        WHERE ed.es_complementario AND ed.fecha_hora_inicio > clock_timestamp()
          AND ci.estado = 'confirmada'
    ) THEN
        RAISE EXCEPTION 'Hay citas futuras en cupos complementarios; resuélvelas antes de revertir.';
    END IF;
END $$;
UPDATE espacios_disponibles SET habilitado = FALSE
WHERE es_complementario AND fecha_hora_inicio > clock_timestamp();
DROP INDEX idx_citas_espacio_calendario;
ALTER TABLE espacios_disponibles DROP COLUMN es_complementario;
