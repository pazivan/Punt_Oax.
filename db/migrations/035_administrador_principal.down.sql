DROP TABLE acciones_administradores;
DROP INDEX administrador_principal_unico;
ALTER TABLE administradores DROP CONSTRAINT administrador_principal_activo,
  DROP COLUMN es_principal, DROP COLUMN activo;
