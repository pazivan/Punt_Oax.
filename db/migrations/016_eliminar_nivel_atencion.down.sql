-- La columna se recupera vacía; para recuperar valores antiguos se requiere un respaldo.
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS nivel_atencion VARCHAR(50);
