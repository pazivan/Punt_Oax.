-- Cada administrador conserva su propia lectura; leer un aviso no resuelve la solicitud.
CREATE TABLE avisos_administracion_vistos (
  administrador_id UUID NOT NULL REFERENCES administradores(id_administrador) ON DELETE CASCADE,
  id_solicitud UUID NOT NULL REFERENCES solicitudes_clinicas(id_solicitud) ON DELETE CASCADE,
  visto_para TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (administrador_id, id_solicitud)
);
