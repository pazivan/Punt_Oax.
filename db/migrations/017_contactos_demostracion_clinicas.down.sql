-- Solo revierte los contactos que todavía coinciden con los asignados por 017.
-- Cualquier corrección posterior se conserva.
UPDATE clinicas AS c
   SET telefono = CASE WHEN a.telefono_asignado IS NOT NULL
                           AND c.telefono IS NOT DISTINCT FROM a.telefono_asignado
                       THEN a.telefono_previo ELSE c.telefono END,
       correo_contacto = CASE WHEN a.correo_asignado IS NOT NULL
                                  AND c.correo_contacto IS NOT DISTINCT FROM a.correo_asignado
                              THEN a.correo_previo ELSE c.correo_contacto END
  FROM clinicas_contactos_demo_017 AS a
 WHERE c.id_clinica = a.id_clinica;

DROP TABLE clinicas_contactos_demo_017;
