# Contrato de coordinación #163 y #161: Servicios, requisitos individuales y desactivación lógica

## 1. Requisitos específicos por servicio (#163)

### Ficha pública y catálogo
- Se eliminó el bloque agrupado de requisitos generales a nivel centro en la ficha pública (`DetalleCentro.jsx`) y el campo raíz `requisitos` en `fichaPublica` (`backend/catalogoPublico.js`).
- Los requisitos se exponen y muestran exclusivamente dentro de cada servicio activo individual (`ServicioCentro.jsx`).

### Contrato estable en la API pública para agendamiento
En `GET /api/clinicas`, `GET /api/clinicas/cercanas` y `GET /api/clinicas/:id`, cada servicio activo (`clinicas_servicios.activo = TRUE AND servicios.activo = TRUE`) expone la siguiente estructura normalizada en `servicios_detallados` (y también en `servicios` de `GET /api/clinicas/:id`):

```json
{
  "id_clinica_servicio": "uuid",
  "id_servicio": "uuid",
  "nombre": "Detección de ITS",
  "categoria": "ITS",
  "detalle_servicio": "string | null",
  "requisitos": "string | null",
  "modalidad_atencion": "gratuita | de_pago | mixta | null",
  "requiere_cita": true
}
```

- `costo` y `costo_texto` se conservan únicamente como historia en la BD: no se
  publican ni se aceptan como campos de edición activos. La modalidad y los
  requisitos pertenecen a cada `id_clinica_servicio`, no al centro completo.
- En postulaciones se exige modalidad por cada área seleccionada. En datos
  heredados y revisiones puede ser `NULL`: mostrarla como no registrada/por confirmar con el centro,
  nunca inferir gratuidad ni incluirla en filtros de modalidad confirmada.
- Catálogo, mapa/cercanía y asistente usan el mismo contrato de modalidades.

### Agendamiento y resumen de cita (coordinación con Miguel)
- `GET /api/clinicas/:id/espacios` devuelve en cada espacio `id_clinica_servicio`, `id_servicio`, `nombre_servicio`, `categoria`, `requisitos` (`string | null`) y `requiere_cita` tomando únicamente servicios activos (`cs.activo = TRUE AND s.activo = TRUE`).
- `POST /api/citas`, `GET /api/citas`, `GET /api/citas/:id` y `GET /api/citas/operaciones/:idOperacion` devuelven `requisitos` del `id_clinica_servicio` reservado siempre que la clínica permanezca aprobada y el servicio activo; si el servicio se retira o la clínica se suspende, `requisitos` se reporta como `null`.
- Las referencias CLN/SOL/CIT son persistentes y visibles; no sustituyen los UUID
  internos, las relaciones ni el UUID `id_operacion` usado para repetir/recuperar
  una reserva sin duplicarla. Rige `acuerdo-identificadores-cortos.md`.

## 2. Persistencia, retirada y reactivación de servicios (#161)

### Formularios de clínica (borrador y panel aprobado)
- Al desmarcar un área (`ITS` o `ILE`) y volverla a marcar antes de guardar o enviar solicitud, se recuperan en memoria `detalle`, `requisitos`, modalidad y condición de cita mediante `alternarSeleccionServicio` (`frontend/src/utils/servicios.mjs`).
- Si el área permanece desmarcada al guardar borrador, postular o solicitar actualización, sus datos no se envían como activos.

### Desactivación lógica e integridad histórica
- Al retirar un servicio (en borrador o al aprobarse una solicitud de actualización en `backend/adminClinicas.js`), nunca se ejecuta `DELETE` sobre `clinicas_servicios`, `espacios_disponibles` ni `citas`.
- La fila conserva su `id_clinica_servicio` (manteniendo intactas las relaciones con citas pasadas, confirmadas e historial de atención) y pasa a `activo = FALSE`, limpiando en ese mismo paso `detalle_servicio = NULL`, `requisitos = NULL`, `modalidad_atencion = NULL` y restableciendo `requiere_cita = TRUE`. Los campos históricos `costo` y `costo_texto` no se borran.
- Disponibilidad futura al retirar un servicio:
  - En cuanto `clinicas_servicios.activo = FALSE`, sus cupos futuros dejan de ofrecerse en `GET /api/clinicas/:id/espacios`, dejan de contar en `acepta_citas` y `POST /api/citas` rechaza cualquier intento de nueva reserva con `409`.
  - Las citas ya existentes vinculadas a ese `id_clinica_servicio` permanecen consultables en paciente, clínica y supervisión administrativa.
- Reactivación futura:
  - Si la clínica vuelve a activar esa área posteriormente, reutiliza el mismo `id_clinica_servicio` (`ON CONFLICT (id_clinica, id_servicio)`), exige capturar la nueva descripción del servicio y parte con textos limpios sin restaurar textos obsoletos previos al retiro.
  - Los servicios que permanecieron activos y los demás campos no editados de la clínica se conservan sin alteración tanto al postular como al solicitar actualización, aprobar o rechazar.

## 3. Límites de la transición histórica (026–028)

- 026 aporta puntos/radios estimados para 52 de 570 municipios, no polígonos
  municipales oficiales. Sin referencia la validación es parcial; no se debe
  presentar como comprobación municipal completa ni corregir ubicaciones existentes
  automáticamente.
- 027 no borra precios históricos. Su criterio, en orden de prioridad, es:
  1. Texto que contenga `mixt`, `cuota de recuperaci`, `escala` o `subsidi`: `mixta`.
  2. Importe cero o texto exacto “gratuito”, “gratuita”, “sin costo”: `gratuita`.
  3. Importe positivo o texto exacto “de pago”, “pago”, “con costo”: `de_pago`.
  4. Cualquier otro caso: `NULL`.
  La primera regla prevalece incluso sobre un importe numérico; la segunda
  prevalece sobre la tercera ante datos contradictorios. “Cuota de recuperación”
  o “subsidiado” se agrupan por convención histórica como `mixta`, no demuestran
  que haya prestaciones gratuitas. Se requiere confirmación del centro para
  resolver ambigüedades; no inventar una clasificación distinta ni reescribir
  automáticamente los snapshots antiguos.
- 028 agrega referencias sin reemplazar UUID ni reiniciar identidades u operaciones.
  020–025 permanecen intactas.
