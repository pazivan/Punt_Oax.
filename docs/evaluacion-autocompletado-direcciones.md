# Evaluación de autocompletado de direcciones para PuntOax (Oaxaca)

Objetivo: comparar opciones gratuitas o de bajo costo para sugerir direcciones durante el registro/edición de clínicas en Oaxaca, evaluar su viabilidad técnica y definir cómo se integraría sin reemplazar la validación de coherencia geográfica.

> **Regla obligatoria:** Incluso si se implementa autocompletado en el futuro, la validación de coherencia entre municipio, código postal, localidad/colonia y coordenadas del marcador sigue siendo obligatoria tanto en frontend como en backend (`#160`).

---

## 1. Comparativa de alternativas

| Alternativa | Cobertura en Oaxaca (urbana vs rural) | Términos de uso y restricciones | Límites y costo | Recursos / complejidad |
| :--- | :--- | :--- | :--- | :--- |
| **Nominatim público (OpenStreetMap)** | Buena en Oaxaca de Juárez y cabeceras principales; **baja/irregular en zonas rurales**, agencias y comunidades indígenas (muchas calles sin nombre o sin numeración). | Prohíbe uso intensivo de autocompletado tecla por tecla desde el cliente; exige `User-Agent` identificable, caché y atribución `© OpenStreetMap`. | Máximo **1 req/s** global; gratuito sin SLA. | Baja (requiere proxy en backend con debounce >= 500 ms y caché, no directo desde navegador). |
| **Photon (Komoot / OSM)** | Similar a Nominatim (basado en datos OSM): aceptable en zonas urbanas, incompleta en localidades rurales de Oaxaca. | Instancia pública sin garantía de disponibilidad; si se usa intensivamente recomiendan auto-hospedar. | Sin API key en instancia demo, sujeto a bloqueo por tráfico. | Media-alta si se auto-hospeda (~2-4 GB RAM solo para México en Elasticsearch/OpenSearch). |
| **Geoapify / LocationIQ / Mapbox (Free Tier)** | Media-alta en zonas urbanas; en rural depende también de OSM/fuentes abiertas y suele resolver solo hasta municipio/localidad. | Requieren API key en backend o dominio restringido y atribución; Mapbox prohíbe almacenar resultados fuera de sesión salvo términos específicos. | Geoapify ~3,000 créditos/día; LocationIQ ~5,000 req/día; Mapbox 100,000 geocodes/mes gratis. | Baja-media; riesgo de quedar corto si crece tráfico o de depender de tarjeta/cuota externa. |
| **Catálogo local SEPOMEX + INEGI** | **100% de los 570 municipios de Oaxaca** (ya en el proyecto) y cobertura oficial de códigos postales/asentamientos urbanos y rurales registrados. No incluye búsqueda por calle/número exacto. | Datos públicos oficiales (INEGI / Correos de México); sin restricciones de tráfico ni envío de datos a terceros. | **Ilimitado** y $0 MXN. | Muy baja: consultas locales en PostgreSQL/JSON sin latencia de red ni dependencias externas. |

---

## 2. Recomendación

No conviene depender únicamente de APIs gratuitas de geocodificación abierta para autocompletado tecla-por-tecla por dos motivos:
1. En Oaxaca (especialmente fuera de Valles Centrales y cabeceras grandes) muchas sedes están en localidades rurales donde OSM no tiene nomenclatura de calles ni códigos postales completos.
2. Nominatim público prohíbe el autocompletado directo desde navegador y limita a 1 petición/segundo para toda la aplicación.

**Opción viable recomendada (enfoque híbrido sin costo fijo):**
1. **Base oficial local (SEPOMEX + INEGI):** autocompletar y cruzar **código postal -> municipio + colonia/localidad** desde catálogo local en PostgreSQL (sin límites ni fallos de red).
2. **Búsqueda bajo demanda ("Buscar en mapa", opcional):** usar un endpoint proxy en backend (`GET /api/ubicacion/sugerir`) con debounce de 600 ms, mínimo 4 caracteres, caché en memoria y `User-Agent` propio hacia Nominatim (o Geoapify free tier si se aprueba llave), disparado solo al pulsar un botón de búsqueda o tras pausa larga, nunca en cada tecla.

---

## 3. Arquitectura propuesta (si se decide implementar después)

1. **Entrada del usuario:**
   - El usuario selecciona primero el **Municipio** (catálogo oficial de 570 municipios) y opcionalmente captura **Código Postal** y **Dirección**.
   - Un botón opcional `"Ubicar dirección aproximada en el mapa"` (o sugerencia con debounce >= 600 ms) consulta al backend.
2. **Proxy en Backend (`GET /api/ubicacion/sugerir`):**
   - Exige sesión autenticada (rol `clinica` o `administrador`) y rate limit por usuario.
   - Normaliza la consulta acotándola a `municipio, Oaxaca, México`, revisa caché local (TTL 24 h) y consulta al proveedor respetando `<= 1 req/s`.
   - Devuelve máximo 5 sugerencias con `etiqueta`, `calle`, `colonia`, `codigo_postal`, `municipio`, `latitud`, `longitud` y `precision` (`calle`, `localidad`, `municipio`).
3. **Al seleccionar una sugerencia en el frontend:**
   - Rellena únicamente los campos vacíos (o pide confirmación antes de sobreescribir `codigo_postal` / `direccion`) y **centra el mapa de `SelectorUbicacionMapa` en `[latitud, longitud]` dejando la ubicación en estado provisional ("Sin confirmar")** para que la clínica ajuste el marcador visualmente y pulse **"Confirmar ubicación"**.
4. **Validación obligatoria al guardar/enviar:**
   - Al guardar borrador, enviar postulación o solicitar actualización, frontend y backend ejecutan igualmente la validación de coherencia geográfica (`#160`) contra municipio oficial, CP y polígonos/centroides en PostGIS.

---

## 4. Conclusión sobre dependencias

Para esta etapa **no se instalan paquetes nuevos ni se contrata ningún proveedor externo**. La base de municipios (`municipios-oaxaca.json` y migración `014`) junto con `SelectorMunicipio` y `SelectorUbicacionMapa` cubren el flujo principal sin costo adicional.
