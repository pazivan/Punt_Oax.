ALTER TABLE administradores
  ADD COLUMN es_principal BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN activo BOOLEAN NOT NULL DEFAULT true,
  ADD CONSTRAINT administrador_principal_activo CHECK (NOT es_principal OR activo);
CREATE UNIQUE INDEX administrador_principal_unico ON administradores (es_principal) WHERE es_principal;

-- Sin claves foráneas para conservar el registro cuando se retira una cuenta.
CREATE TABLE acciones_administradores (
  id_accion BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id UUID NOT NULL,
  cuenta_id UUID NOT NULL,
  accion TEXT NOT NULL CHECK (accion IN ('crear', 'activar', 'desactivar', 'eliminar', 'transferir_principal')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
