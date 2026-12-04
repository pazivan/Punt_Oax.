# Acuerdo técnico #166: Identificadores cortos y preservación de UUID

## Resumen de diseño
La base de datos y las relaciones internas mantienen intactos todos los identificadores UUID (`id_clinica`, `id_solicitud`, `id_cita`), llaves foráneas, rutas existentes e idempotencia por `id_operacion`.

Sobre esas tablas se agrega una referencia corta visible, única, legible y persistente mediante la migración `028_identificadores_cortos` (`db/migrations/028_identificadores_cortos.up.sql`).

## Nombre exacto de campo y formato en la API

### Nombre de campo
- En el recurso principal (`clinica`, `solicitud`, `cita`): **`codigo_referencia`** (`string`).
- En listados o detalles donde se anida la referencia de la clínica relacionada (por ejemplo, `solicitud` o `cita`): **`codigo_referencia_clinica`** (`string`).

### Formato y alfabeto permitido
Se usa un prefijo de entidad seguido de guion y 6 caracteres alfanuméricos en mayúscula de un alfabeto sin ambigüedades visuales (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`, excluye `0`, `O`, `1`, `I`, `L`):

- **Clínicas (`clinicas.codigo_referencia`)**: `^CLN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$` (ejemplo: `CLN-8H4K2M`).
- **Solicitudes (`solicitudes_clinicas.codigo_referencia`)**: `^SOL-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$` (ejemplo: `SOL-3R9P7X`).
- **Citas (`citas.codigo_referencia`)**: `^CIT-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$` (ejemplo: `CIT-5W2N8T`).

### Ejemplo en respuesta de citas (coordinación con Miguel)
```json
{
  "cita": {
    "id_cita": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "codigo_referencia": "CIT-5W2N8T",
    "estado": "confirmada",
    "id_clinica": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "codigo_referencia_clinica": "CLN-8H4K2M"
  }
}
```

- `id_cita` sigue siendo la clave interna y de relaciones en BD.
- `codigo_referencia` es la referencia visible principal en `FolioCita.jsx`, tarjetas/modales de `MisCitasUsuario.jsx`, `MisCitasClinica.jsx` y supervisión administrativa.
- `id_operacion` en `POST /api/citas` y `GET /api/citas/operaciones/:idOperacion` permanece sin cambios como UUID de idempotencia.

## Generación y persistencia (Migración 028)
- Secuencias dedicadas en PostgreSQL (`seq_codigo_referencia_clinica`, `seq_codigo_referencia_solicitud`, `seq_codigo_referencia_cita`) y función `generar_codigo_referencia(prefijo, nombre_secuencia)`.
- Backfill automático sobre registros existentes con `WHERE codigo_referencia IS NULL`.
- `DEFAULT` automático en columnas `NOT NULL` + índice único (`uq_*_codigo_referencia`) + restricción `CHECK` de formato.

## Endpoints que aceptan UUID completo o `codigo_referencia`

### Público autenticado (clínicas aprobadas únicamente)
- `GET /api/clinicas` (devuelve `codigo_referencia` y filtra por nombre, `codigo_referencia` o `id_clinica`).
- `GET /api/clinicas/cercanas` (incluye `codigo_referencia` en cada centro).
- `GET /api/clinicas/:id` (acepta UUID de `id_clinica` o `CLN-XXXXXX`).
- `GET /api/clinicas/:id/espacios` (acepta UUID o `CLN-XXXXXX`).

### Paciente (`usuario`, únicamente sus propias citas)
- `POST /api/citas`, `GET /api/citas`, `GET /api/citas/operaciones/:idOperacion` (devuelven `codigo_referencia` y `codigo_referencia_clinica`).
- `GET /api/citas/:id`, `PATCH /api/citas/:id/cancelar` (aceptan UUID de `id_cita` o `CIT-XXXXXX`, filtrando siempre por `id_usuario`).

### Clínica (`clinica`, únicamente sus propios registros)
- `GET /api/clinicas/mi-ficha`, `GET /api/clinicas/mi-postulacion`, `POST /api/clinicas/mi-ficha/postulacion`, `GET /api/clinicas/mi-ficha/solicitudes`, `POST /api/clinicas/mi-ficha/solicitud-actualizacion`, `POST /api/clinicas/mi-ficha/ubicacion` (devuelven `codigo_referencia`).
- `GET /api/clinicas/mi-citas` (devuelve `codigo_referencia` y `codigo_referencia_clinica`).
- `PATCH /api/citas/:id/estado`, `GET /api/citas/:id/historial-atencion` (aceptan UUID o `CIT-XXXXXX`, filtrando por `id_clinica` del token).

### Administrador (`administrador`)
- `GET /api/admin/solicitudes`, `GET /api/admin/clinicas`, `GET /api/admin/citas` (buscador `q` busca también por `codigo_referencia` y UUID).
- `GET /api/admin/solicitudes/:id`, `PATCH /api/admin/solicitudes/:id` (aceptan UUID o `SOL-XXXXXX`).
- `GET /api/admin/clinicas/:id`, `PATCH /api/admin/clinicas/:id/visibilidad` (aceptan UUID o `CLN-XXXXXX`).
- `GET /api/admin/citas?id_clinica=...`, `GET /api/admin/calendarios?id_clinica=...` (aceptan UUID o `CLN-XXXXXX`).
