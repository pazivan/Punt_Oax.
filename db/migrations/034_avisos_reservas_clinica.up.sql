ALTER TABLE citas ADD COLUMN reserva_clinica_vista_para TIMESTAMPTZ;

-- Las reservas anteriores no deben anunciarse como nuevas al habilitar la función.
UPDATE citas SET reserva_clinica_vista_para = fecha_reserva;
