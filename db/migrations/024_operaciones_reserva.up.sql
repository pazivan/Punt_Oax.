-- La operación se confirma en la misma transacción que su única reserva.
CREATE TABLE citas_operaciones_reserva (
    id_usuario UUID NOT NULL REFERENCES usuarios(id_usuario) ON DELETE CASCADE,
    id_operacion UUID NOT NULL,
    solicitud_huella CHAR(64) NOT NULL,
    id_cita UUID NOT NULL UNIQUE REFERENCES citas(id_cita) ON DELETE CASCADE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (id_usuario, id_operacion)
);
