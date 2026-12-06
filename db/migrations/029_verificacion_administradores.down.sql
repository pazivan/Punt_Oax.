DELETE FROM desafios_correo WHERE rol = 'administrador' AND tipo = 'verificacion';
ALTER TABLE administradores DROP COLUMN IF EXISTS correo_verificado_en;
