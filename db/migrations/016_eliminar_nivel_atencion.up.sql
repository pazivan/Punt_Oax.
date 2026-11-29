-- Se retira el criterio no verificado de los centros. Respaldar la BD antes de aplicar.
ALTER TABLE clinicas DROP COLUMN IF EXISTS nivel_atencion;
