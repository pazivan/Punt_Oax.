-- Conservar el nombre de esta reserva aunque posteriormente se edite el perfil.
-- No reconstruir nombres de citas antiguas: su valor original no está registrado.
ALTER TABLE citas ADD COLUMN paciente_nombre TEXT;
ALTER TABLE citas ADD COLUMN paciente_apellidos TEXT;
