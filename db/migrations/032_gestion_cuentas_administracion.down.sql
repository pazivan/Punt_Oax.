DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM enlaces_cuentas_admin WHERE vence_en > now()) THEN
    RAISE EXCEPTION 'Hay invitaciones o cambios de correo pendientes. Espera a que venzan antes de revertir.';
  END IF;
END $$;
DROP TABLE enlaces_cuentas_admin;
DROP TABLE acciones_administracion;
DROP TRIGGER usuarios_revision_admin ON usuarios;
DROP TRIGGER clinicas_revision_admin ON clinicas;
DROP FUNCTION incrementar_revision_admin();
ALTER TABLE usuarios DROP COLUMN revision_admin;
ALTER TABLE clinicas DROP COLUMN revision_admin;
