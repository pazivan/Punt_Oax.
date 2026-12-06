# PuntOax

**PuntOax** es una plataforma web para localizar centros que ofrecen servicios de salud sexual y reproductiva en el estado de Oaxaca. Se enfoca principalmente en establecimientos relacionados con la detección y atención de infecciones de transmisión sexual (ITS) y la interrupción legal del embarazo (ILE).

El proyecto nace de una dificultad frecuente: la información sobre estos servicios se encuentra dispersa entre sitios institucionales, directorios y otros medios de consulta. Esto puede complicar la búsqueda de un centro, la identificación de los servicios que ofrece y la obtención de datos prácticos para acudir a él. PuntOax reúne esa información en una plataforma que permite explorar opciones y consultar sus características desde un mismo lugar.

## Objetivo

Facilitar que las personas encuentren establecimientos de atención en Oaxaca, conozcan sus servicios y ubicación, y puedan tomar una decisión informada sobre dónde solicitar atención.

La plataforma también proporciona herramientas para que las clínicas gestionen su información y sus citas, mientras que el área de administración revisa las solicitudes de incorporación y los cambios que requieren aprobación.

## Funcionalidades principales

### Búsqueda de centros

Las personas con una cuenta pueden explorar establecimientos en un mapa y un directorio. La búsqueda y los filtros ayudan a encontrar opciones según la ubicación y los servicios disponibles.

Cada centro cuenta con una ficha donde se presenta la información registrada, como dirección, horarios, medios de contacto y servicios. Desde la ficha también se pueden abrir indicaciones para llegar mediante un servicio de mapas externo.

La portada y las secciones de información general son públicas. Para consultar el mapa, el directorio y las fichas es necesario registrarse, verificar el correo e iniciar sesión.

### Gestión de citas

Cuando un centro tiene horarios disponibles para reservar, el usuario puede consultar los espacios, seleccionar uno y confirmar su cita. Después puede revisar sus reservas en «Mis citas» y cancelar las que ya no necesite; al cancelarse, el espacio vuelve a quedar disponible conforme a las reglas de la agenda.

Las clínicas cuentan con herramientas para consultar y gestionar las citas asociadas a su establecimiento.

### Incorporación de clínicas

Una clínica puede crear su cuenta y completar los datos de su establecimiento, incluidos los servicios, horarios, ubicación y documentos requeridos. Antes de publicarse, la información se envía a revisión.

El área de administración puede revisar la solicitud, aprobarla o rechazarla con observaciones. La aprobación permite que la ficha del centro aparezca en el catálogo. Los cambios posteriores en la información institucional también pueden requerir una nueva revisión.

### Eliminación de clínicas

La clínica puede eliminar permanentemente su cuenta, y un administrador puede eliminar una clínica; en ambos casos se exige la contraseña actual de quien inicia la operación. La eliminación se bloquea si la clínica tiene citas o historial de citas, cupos futuros habilitados o una solicitud pendiente de revisión. Al completarse se eliminan la cuenta y los documentos —si un archivo privado no puede retirarse, se avisa y queda registrado para reintentarlo—, mientras que las solicitudes y los registros de auditoría se conservan como historial. Si la elimina la propia clínica, su sesión se cierra.

### Información y asistencia

PuntOax incluye contenido de orientación general y un asistente de consulta dentro de la plataforma. Estas herramientas ayudan a encontrar información y a navegar por las funciones del sitio; no sustituyen la atención de profesionales de la salud.

## Tipos de cuenta

| Cuenta | Función dentro de PuntOax |
| --- | --- |
| Usuario | Buscar centros, consultar sus fichas y gestionar sus propias citas. |
| Clínica | Registrar información del establecimiento, solicitar su publicación y gestionar su agenda. |
| Administración | Revisar solicitudes de clínicas y supervisar la información y las cuentas correspondientes. |

Cada tipo de cuenta tiene acceso únicamente a las funciones previstas para su rol.

## Tecnologías utilizadas

- **Frontend:** React y Vite para la interfaz web.
- **Mapa:** Leaflet y React Leaflet para mostrar los establecimientos geográficamente.
- **Backend:** Node.js y Express para la API y las reglas de la plataforma.
- **Base de datos:** PostgreSQL y PostGIS para almacenar la información y realizar consultas geográficas.
- **Ejecución:** Docker Compose para organizar los servicios de la aplicación.

## Alcance de la información

PuntOax facilita la localización de establecimientos y la organización de citas, pero **no ofrece diagnósticos, consultas médicas ni atención sanitaria directa**.

Los datos de un centro pueden cambiar con el tiempo. Su publicación en la plataforma indica que pasó por el proceso de revisión correspondiente; no garantiza que sus horarios, disponibilidad o servicios hayan sido confirmados en tiempo real. Antes de acudir, se recomienda confirmar los detalles directamente con el establecimiento.

## Equipo

PuntOax es un proyecto académico desarrollado por **NexoVital Technologies**, equipo de estudiantes de Ingeniería en Sistemas Computacionales del Instituto Tecnológico de Oaxaca.
