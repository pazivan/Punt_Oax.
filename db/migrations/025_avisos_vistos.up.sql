-- Reconocimiento de los avisos existentes, independiente de su acción o estado.
ALTER TABLE citas ADD COLUMN recordatorio_visto_para TIMESTAMPTZ;
ALTER TABLE avisos_cancelacion_cita ADD COLUMN visto_en TIMESTAMPTZ;
ALTER TABLE solicitudes_clinicas ADD COLUMN resolucion_vista_para TIMESTAMPTZ;
