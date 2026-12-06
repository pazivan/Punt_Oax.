ALTER TABLE clinicas ADD COLUMN revision_admin BIGINT NOT NULL DEFAULT 0;
ALTER TABLE usuarios ADD COLUMN revision_admin BIGINT NOT NULL DEFAULT 0;
CREATE FUNCTION incrementar_revision_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.revision_admin := OLD.revision_admin + 1; RETURN NEW; END;
$$;
CREATE TRIGGER clinicas_revision_admin BEFORE UPDATE ON clinicas FOR EACH ROW EXECUTE FUNCTION incrementar_revision_admin();
CREATE TRIGGER usuarios_revision_admin BEFORE UPDATE ON usuarios FOR EACH ROW EXECUTE FUNCTION incrementar_revision_admin();

CREATE TABLE acciones_administracion (
  id_accion BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  administrador_id UUID REFERENCES administradores(id_administrador) ON DELETE SET NULL,
  rol_cuenta TEXT NOT NULL CHECK (rol_cuenta IN ('usuario','clinica')),
  cuenta_id UUID NOT NULL,
  accion TEXT NOT NULL,
  campos TEXT[] NOT NULL DEFAULT '{}',
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX acciones_administracion_cuenta ON acciones_administracion(rol_cuenta, cuenta_id, creado_en DESC);

CREATE TABLE enlaces_cuentas_admin (
  token_hash TEXT PRIMARY KEY,
  rol TEXT NOT NULL CHECK (rol IN ('usuario','clinica')),
  cuenta_id UUID NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('activacion','correo')),
  correo_anterior TEXT NOT NULL,
  correo_nuevo TEXT NOT NULL,
  version_sesion INTEGER NOT NULL,
  administrador_id UUID REFERENCES administradores(id_administrador) ON DELETE SET NULL,
  vence_en TIMESTAMPTZ NOT NULL,
  UNIQUE (rol, cuenta_id, tipo)
);
