-- El destinatario y la fecha de la cita se leen de las relaciones existentes.
CREATE TABLE avisos_cancelacion_cita (
    id_cita UUID PRIMARY KEY REFERENCES citas(id_cita) ON DELETE CASCADE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
