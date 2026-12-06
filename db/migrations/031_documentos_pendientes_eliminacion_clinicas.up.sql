CREATE TABLE IF NOT EXISTS clinicas_documentos_pendientes_eliminacion (
  clave_almacenamiento uuid PRIMARY KEY,
  creado_en timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
