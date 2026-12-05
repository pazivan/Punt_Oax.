-- Las cuentas anteriores y el administrador inicial conservan el acceso.
ALTER TABLE administradores ADD COLUMN correo_verificado_en TIMESTAMPTZ DEFAULT now();
ALTER TABLE administradores ALTER COLUMN correo_verificado_en DROP DEFAULT;
