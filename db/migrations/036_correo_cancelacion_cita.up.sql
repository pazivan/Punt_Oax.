-- No reenviar por correo avisos históricos que ya existían en la plataforma.
ALTER TABLE avisos_cancelacion_cita
  ADD COLUMN correo_estado TEXT NOT NULL DEFAULT 'omitida'
    CHECK (correo_estado IN ('pendiente','enviada','omitida')),
  ADD COLUMN correo_intentos INTEGER NOT NULL DEFAULT 0 CHECK (correo_intentos >= 0),
  ADD COLUMN correo_proximo_intento TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN correo_enviado_en TIMESTAMPTZ;
ALTER TABLE avisos_cancelacion_cita ALTER COLUMN correo_estado SET DEFAULT 'pendiente';
CREATE INDEX avisos_cancelacion_correo_pendiente ON avisos_cancelacion_cita(correo_proximo_intento, creado_en)
  WHERE correo_estado='pendiente';
