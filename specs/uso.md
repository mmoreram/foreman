# Uso de la IA

Pedido el 12 de noviembre de 2026: guardar todos los tokens que gasta Foreman y poder ver cuánto habría costado cada proyecto si se pagara por API en vez de con la suscripción, con su evolución.

Con la suscripción no se paga por token. Esta es la única parte del panel que habla de dinero, y siempre como **equivalente por API**: una medida del uso, no una factura.

## Qué se guarda

Cada llamada de Foreman a Claude, por modelo, en la tabla `token_usage` de la base de datos del proyecto:

| Origen (`source`) | Qué es |
| --- | --- |
| `ticket` | La ejecución de un agente en un ticket (con el agente, el ticket y la ejecución) |
| `chat` | Una vuelta del Chat (agente y conversación) |
| `advisor` | Una vuelta de un consejero |
| `action` | Una Acción |
| `ghost` | Una ejecución de Fantasmas |
| `ask` | Una pregunta suelta a Haiku: el uso del plan, «Explícame este ticket», la revisión de una web |
| `setup` | El asistente de «Nuevo proyecto», que no es de ningún proyecto: va a `usage.db` de Foreman, junto al registro de proyectos |

Por cada una: entrada, salida, escritura de caché a 5 minutos y a 1 hora, lectura de caché, búsquedas web y el coste a precio de lista que calcula Claude Code (`costUSD` de `modelUsage`, que ya aplica los tramos de contexto largo y el modo rápido).

`UsageMeter` (`src/usage.ts`) lee el `stream-json` de cada llamada. Todos los sitios que lanzan `claude -p` le pasan cada evento y, al cerrar, guardan lo que diga.

### Las sesiones que se retoman

El `modelUsage` del evento `result` es el de toda la sesión: una sesión que se retoma (el Chat y los consejeros en cada mensaje, un ticket en su siguiente ejecución) arrastra lo de antes. Por eso `token_sessions` guarda los últimos totales vistos de cada sesión y modelo, y se registra solo la diferencia. Un `result` repetido no suma nada.

Una ejecución cortada antes de su `result` no trae totales, pero sí el `usage` de cada mensaje: se suman (cada mensaje una vez, aunque llegue en varios eventos) y se añaden a la base de la sesión, para que la vuelta siguiente no los repita. Su coste no lo da Claude Code: va con el precio de referencia de su modelo, y la vista dice cuántas llamadas son.

### El historial

Al abrir un proyecto, antes de que arranque nada, `Bus.backfillUsage()` reconstruye una sola vez todo lo anterior desde los logs de cada llamada (`<datos>/logs/`), en orden, con la misma resta por sesión. La fecha de cada una sale de la ejecución (`runs`) o del nombre del log. En Nestor: 196 MB de logs, 1.047 registros, poco más de un segundo, y la suma cuadra al céntimo con el último total de cada sesión.

## Precios

`prices.json`, en la carpeta de Foreman (junto a `projects.json`), vale para todos los proyectos. En dólares por millón de tokens: entrada, salida, escritura de caché (5 min y 1 h) y lectura de caché; y por búsqueda web, si se pone.

Para cada llamada, el coste sale de:

1. **El precio de la persona** para ese modelo, si lo ha puesto: tokens × precio, tal cual.
2. **El de Claude Code**, si no: el precio de lista con los tramos que la API cobra según el tamaño de cada petición. Es el que cuadra con lo que costaría de verdad, y no se puede rehacer desde los totales.
3. **El de referencia** (`REFERENCE_PRICES`), solo para las llamadas cortadas y los modelos sin ninguno de los dos.

Cambiar un precio recalcula todo el historial, porque lo que se guarda son tokens.

## En el panel

- **Uso de la IA** de un proyecto (`#/usage`, en «Más»): hoy, 7 días, 30 días y el total; el coste por día apilado por modelo (30 días, 90 o un año) con el detalle de cada día al pasar el ratón; por modelo (con sus tokens, que sirve de tabla de la gráfica), por origen y por agente; y los tickets que más han gastado.
- **Uso de la IA** de todo Foreman (`#/uso`, en la raíz): lo mismo para todos los proyectos, apilado por proyecto, y **Precios por modelo** para cambiar la tabla.

Los colores de los modelos son siempre los mismos (Opus, Sonnet, Haiku, Fable, otros), de la paleta validada en los dos temas (`--series-1…5` en `panel/src/styles/theme.css`).

API: `GET /p/<id>/api/usage?days=N`, `GET /api/usage?days=N` y `GET`/`POST /api/prices`.
