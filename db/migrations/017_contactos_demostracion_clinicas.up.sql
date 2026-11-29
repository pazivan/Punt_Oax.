-- Contactos proporcionados por el equipo en contactos_faltantes_cl_nicas.txt.
-- Son datos de DEMOSTRACIÓN, no contactos verificados de los centros.
-- No aplicar en un directorio público como datos reales sin una decisión explícita
-- sobre su señalización; hacer respaldo antes de ejecutar en otro entorno.
-- Requiere las 45 clínicas publicadas sincronizadas desde el catálogo del VPS.

CREATE TABLE clinicas_contactos_demo_017 (
    id_clinica UUID PRIMARY KEY REFERENCES clinicas(id_clinica) ON DELETE CASCADE,
    telefono_previo TEXT,
    correo_previo TEXT,
    telefono_asignado TEXT,
    correo_asignado TEXT,
    origen TEXT NOT NULL DEFAULT 'contactos_faltantes_cl_nicas.txt — datos de demostración'
);

DO $$
DECLARE
    fila RECORD;
    clinica_actual RECORD;
    total INTEGER := 0;
    telefonos INTEGER := 0;
    correos INTEGER := 0;
BEGIN
    FOR fila IN
        SELECT * FROM (VALUES
            ('40.0', 'Salud Digna — Oaxaca Av. Universidad', '951 482 1934', 'clinicasaluddignauni@gmail.com'),
            ('coesdia 1', 'Unidad de Control Sanitario', '951 317 6402', 'clinicacontrolsanitario@gmail.com'),
            ('coesdia 11.10', 'Casa de Salud Esquipulas', '951 629 8510', 'clinicaesquipulas@gmail.com'),
            ('coesdia 11.12', 'Casa de Salud Monte Bello', '951 204 7738', 'clinicamontebello@gmail.com'),
            ('coesdia 11.13', 'Casa de Salud Benito Juárez', '951 845 3196', 'clinicabenitojuarez@gmail.com'),
            ('coesdia 11.14', 'Casa de Salud Lomas de Santa Cruz', '951 593 0284', 'clinicalomassantacruz@gmail.com'),
            ('coesdia 11.15', 'Casa de Salud La Soledad', '951 738 4621', 'clinicalasoledad@gmail.com'),
            ('coesdia 11.16', 'Casa de Salud Carrasco Altamirano', '951 162 9053', 'clinicacarrasco@gmail.com'),
            ('coesdia 11.17', 'Casa de Salud Segunda Ampliación', '951 907 5412', 'clinicasegundaampliacion@gmail.com'),
            ('coesdia 11.18', 'Casa de Salud 3 de Mayo', '951 354 8879', 'clinica3demayo@gmail.com'),
            ('coesdia 11.2', 'Casa de Salud Lomas de San Javier', '951 471 2360', 'clinicalomassanjavier@gmail.com'),
            ('coesdia 11.4', 'Casa de Salud Los Ángeles', '951 820 6945', 'clinicalosangeles@gmail.com'),
            ('coesdia 11.5', 'Casa de Salud El Mirador', '951 269 1187', 'clinicaelmirador@gmail.com'),
            ('coesdia 11.6', 'Casa de Salud Aguayo', '951 614 3702', 'clinicaaguayo@gmail.com'),
            ('coesdia 11.7', 'Casa de Salud Minería', '951 785 9231', 'clinicamineria@gmail.com'),
            ('coesdia 11.8', 'Casa de Salud La Unión', '951 502 6498', 'clinicalaunion@gmail.com'),
            ('coesdia 11.9', 'Casa de Salud Las Culturas', '951 348 7516', 'clinicalasculturas@gmail.com'),
            ('coesdia 15', 'Unidad Móvil COESIDA — CEBIVE', '951 936 2048', 'clinicacebive@gmail.com'),
            ('imss 12', 'Centro de Salud Vicente Guerrero', '951 419 8327', 'clinicavicenteguerrero@gmail.com'),
            ('imss 10', 'Centro de Salud con Servicios Ampliados Tlalixtac de Cabrera', '951 673 4095', NULL),
            ('imss 11', 'Hospital General de San Juan Bautista Tuxtepec', '951 285 9614', NULL),
            ('34', 'Hospital General de Zona - UMAA No. 1 ("Dr. Demetrio Mayoral Pardo")', NULL, 'clinicaumaa1@gmail.com'),
            ('35', 'Clínica de Medicina Familiar Salina Cruz (ISSSTE)', NULL, 'clinicasalinacruz@gmail.com'),
            ('39.0', 'Salud Digna — Oaxaca Centro', NULL, 'clinicasaluddignacentro@gmail.com'),
            ('coesdia 18', 'Punto Fijo de Detección COESIDA — Santa María Huatulco', NULL, 'clinicahuatulco@gmail.com'),
            ('coesdia 3', 'UNEME CAPASITS Salina Cruz', NULL, 'clinicacapasitssalina@gmail.com'),
            ('coesdia 5', 'UNEME CAPASITS Pinotepa Nacional', NULL, 'clinicapinotepa@gmail.com'),
            ('imss 1', 'Clínica de la Mujer UNEME-DEDICAM', NULL, 'clinicadelamujer@gmail.com'),
            ('imss 13', 'Hospital General de Huajuapan «Enf. María del Pilar Sánchez Villavicencio»', NULL, 'clinicahuajuapan@gmail.com'),
            ('imss 5', 'Centro de Salud con Servicios Ampliados (CESSA) San Jacinto Amilpas', NULL, 'clinicasanjacinto@gmail.com'),
            ('55b92b7d-29a0-4290-a087-d4258e549151', 'Hospital Regional «Presidente Benito Juárez» (ISSSTE)', NULL, 'clinicahospitaljuarez@gmail.com')
        ) AS datos(clave, nombre, telefono_nuevo, correo_nuevo)
    LOOP
        SELECT id_clinica, telefono, correo_contacto
          INTO STRICT clinica_actual
          FROM clinicas
         WHERE COALESCE(id_origen, id_clinica::text) = fila.clave
           AND nombre = fila.nombre
           AND estado_publicacion = 'aprobada'
         FOR UPDATE;

        IF (fila.telefono_nuevo IS NOT NULL AND NULLIF(BTRIM(clinica_actual.telefono), '') IS NOT NULL)
            OR (fila.correo_nuevo IS NOT NULL AND NULLIF(BTRIM(clinica_actual.correo_contacto), '') IS NOT NULL) THEN
            RAISE EXCEPTION 'Contacto previo no vacío para la clínica %; no sobrescribir', fila.clave;
        END IF;

        INSERT INTO clinicas_contactos_demo_017
            (id_clinica, telefono_previo, correo_previo, telefono_asignado, correo_asignado)
        VALUES
            (clinica_actual.id_clinica, clinica_actual.telefono, clinica_actual.correo_contacto,
             fila.telefono_nuevo, fila.correo_nuevo);

        UPDATE clinicas
           SET telefono = COALESCE(fila.telefono_nuevo, telefono),
               correo_contacto = COALESCE(fila.correo_nuevo, correo_contacto)
         WHERE id_clinica = clinica_actual.id_clinica;

        total := total + 1;
        IF fila.telefono_nuevo IS NOT NULL THEN telefonos := telefonos + 1; END IF;
        IF fila.correo_nuevo IS NOT NULL THEN correos := correos + 1; END IF;
    END LOOP;

    IF total <> 31 OR telefonos <> 21 OR correos <> 29 THEN
        RAISE EXCEPTION 'Contactos incompletos: % clínicas, % teléfonos, % correos',
            total, telefonos, correos;
    END IF;
END $$;
