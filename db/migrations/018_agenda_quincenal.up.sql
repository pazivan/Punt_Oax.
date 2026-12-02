-- Control persistente por servicio: una publicación cada quincena de 15 días.
CREATE TABLE IF NOT EXISTS agenda_quincenas (
    id_clinica_servicio UUID PRIMARY KEY
        REFERENCES clinicas_servicios(id_clinica_servicio) ON DELETE CASCADE,
    hasta DATE NOT NULL,
    publicada_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Los cupos previos no se modifican. Su última fecha futura se toma como
-- referencia para impedir que se publiquen más bloques por adelantado.
INSERT INTO agenda_quincenas (id_clinica_servicio, hasta)
SELECT id_clinica_servicio,
       MAX((fecha_hora_inicio AT TIME ZONE 'America/Mexico_City')::date)
FROM espacios_disponibles
WHERE fecha_hora_inicio > NOW()
GROUP BY id_clinica_servicio
ON CONFLICT (id_clinica_servicio) DO NOTHING;
