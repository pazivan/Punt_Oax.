-- Registro acumulativo: cerrar o corregir una atención nunca reemplaza eventos.
CREATE TABLE citas_historial_atencion (
    id_cambio BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_cita UUID NOT NULL REFERENCES citas(id_cita) ON DELETE CASCADE,
    revision_anterior BIGINT NOT NULL CHECK (revision_anterior >= 0),
    estado_anterior TEXT NOT NULL,
    estado_nuevo TEXT NOT NULL,
    cuenta_responsable UUID NOT NULL,
    realizado_en TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_cita, revision_anterior),
    CHECK (
        (estado_anterior = 'confirmada' AND estado_nuevo IN ('completada', 'no_asistio'))
        OR (estado_anterior = 'completada' AND estado_nuevo = 'no_asistio')
        OR (estado_anterior = 'no_asistio' AND estado_nuevo = 'completada')
    )
);
CREATE INDEX idx_historial_atencion_cita ON citas_historial_atencion (id_cita, id_cambio DESC);
