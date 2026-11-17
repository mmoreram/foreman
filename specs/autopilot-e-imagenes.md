# Especificación: autopilot e imágenes de los agentes

Estado: **implementado el 2026-11-01**. Pedido por el director de Instabuilder (`/var/www/instabuilder`); Foreman vive ahora en `/var/www/queue-panel` (antes, `/var/www/tinysearch/tools/agent-bus`). El contrato vigente para los agentes está en [docs/contract.md](../docs/contract.md) (secciones *Imágenes* y *Autopilot*); este documento queda como registro del diseño.

**Decisiones tomadas** (las preguntas abiertas de la sección 5): todas como se proponían. Una ocurrencia perdida se abre una vez si han pasado menos de 12 h; lo que cae durante una pausa cuenta como perdido; sin formulario en el panel en esta versión (se crean desde el Chat); 20 programaciones y 24 tickets programados al día; 10 imágenes por mensaje por defecto (hasta 20 con `limits.maxImagesPerMessage`), y las copias se guardan con el ticket; los tickets programados los abre quien creó la programación.

**Diferencias con lo propuesto:**
- El planificador mira las programaciones en cada vuelta del dispatcher (cada 2 s), no cada 30 s.
- Con `"autopilot": false`, las cuatro herramientas no aparecen (en vez de aparecer y dar error).
- La regla `docs` ya está generalizada: `docsAgent` (por defecto, el agente `docs` si existe; si no, ninguno) y `docsAudience` (por defecto, «quien usa el producto»). La pestaña Deploy solo sale si el proyecto tiene agente de deploy.
- Arreglos de paso: con `--no-dispatch`, las acciones del panel ya no arrancan ejecuciones; y un `claude` que sale sin leer su entrada ya no tumba el servidor.

## 0. Lo que ya existe y lo que hay que arreglar antes

**Ya existe:**

- **Botones de aprobación.** `ask_human` con `options` ya sale como botones en el detalle del ticket. `["Aprovar", "Canvis", "Descartar"]` funciona hoy: el botón responde con ese texto exacto y el ticket vuelve a su dueño.
- **Tickets programados, como apaño.** `foreman send --config <foreman.json> --to director --title "…" --why "…"` abre un ticket como la persona. Con un `crontab` del sistema ya se pueden programar tickets sin tocar Foreman. Lo que no da: verlas en el panel, que las gestione `director` y las reglas de huecos, duplicados y pausa. Sirve para empezar mientras no esté el autopilot.

**Había que arreglar antes (hecho), porque Foreman arrastraba cosas de Tinysearch:**

- **La regla de `docs` (abrir un ticket de documentación al cerrar):** el protocolo del sistema y la descripción de `complete` hablan de «las tiendas que usan Tinysearch». Pasarán a salir solo si el proyecto tiene un agente de documentación.
  - Hasta entonces: **no llaméis `docs` a ningún agente de Instabuilder**, o Foreman os exigirá el campo `docs` al cerrar.
  - Nuevo campo `docsAgent` (por defecto `null` si no hay ningún agente `docs`).
- **La pestaña Deploy:** sale aunque el proyecto no tenga agente de deploy. Se ocultará en ese caso.

## 1. Autopilot: tickets programados y recurrentes

### 1.1 Modelo

Una **programación** describe un ticket (los mismos campos del estándar de ticket) y cuándo abrirlo. Puede ser **de una vez** (`at`) o **recurrente** (`repeat`). Foreman la guarda en su base de datos, en la tabla `schedules`, y apunta cada ocurrencia en `schedule_runs`.

| Campo | Tipo | Notas |
|---|---|---|
| `id` | entero | |
| `to`, `title`, `why`, `context`, `done_when`, `limits`, `notes`, `priority` | como en `create_ticket` | La plantilla del ticket |
| `at` | `"YYYY-MM-DDTHH:mm"` | Hora local del proyecto. Excluye `repeat` |
| `repeat` | objeto, ver abajo | Excluye `at` |
| `starts_on`, `ends_on` | `"YYYY-MM-DD"` | Opcionales, solo con `repeat` |
| `skip_if_open` | booleano, por defecto `true` | Ver [duplicados](#14-duplicados) |
| `catch_up` | `"once"` o `"skip"`, por defecto `"once"` | Ver [ocurrencias perdidas](#15-ocurrencias-perdidas-ordenador-apagado) |
| `status` | `active`, `paused`, `finished` o `deleted` | `finished` cuando ya no habrá más ocurrencias |
| `paused_by` | `human`, el id de un agente o `null` | |
| `created_by` | `human` o el id de un planificador | Será el `from` de los tickets |
| `next_run_at` | ISO UTC | Calculado por Foreman |
| `last_ticket_id` | entero o `null` | |

`repeat`:

```ts
{
  freq: 'daily' | 'weekly' | 'monthly',
  every?: number,                 // cada N días, semanas o meses; por defecto 1, de 1 a 12
  weekdays?: ('mon'|'tue'|'wed'|'thu'|'fri'|'sat'|'sun')[],  // obligatorio con weekly
  month_days?: number[],          // obligatorio con monthly: 1..31, o -1 para el último día
  times: string[],                // "HH:mm", de 1 a 6 al día
}
```

«3 posts por semana» queda así: `{ freq: "weekly", weekdays: ["mon","wed","fri"], times: ["09:00"] }`.

He elegido un formato estructurado y no cron por tres razones: se valida campo a campo con errores claros, el panel lo puede decir en palabras («cada lunes, miércoles y viernes a las 9:00») y un agente no se equivoca con la sintaxis de cron.

### 1.2 Zona horaria

- **Nuevo campo `timezone`** en `foreman.json`, con un nombre IANA como `"Europe/Madrid"`. Por defecto, la zona del sistema donde corre Foreman.
- **`at` y `times` son hora de reloj local:** «las 9:00» son las 9:00 también después del cambio de hora.
  - Una hora que no existe (las 2:30 del día que se adelanta el reloj) pasa a la primera hora válida.
  - Una hora repetida (el día que se retrasa) cuenta solo la primera vez.
- **Formato:** Foreman guarda `next_run_at` en UTC. Las herramientas y el panel muestran la hora local con la zona.

### 1.3 El planificador de Foreman

- **Cada cuánto mira:** dentro del dispatcher de cada proyecto, cada 30 s. Con `--no-dispatch` no se dispara nada. Para cada programación `active` con `next_run_at <= ahora`, aplica, en una sola transacción y en este orden:
  1. **Si el proyecto está en pausa,** no hace nada: la ocurrencia sigue pendiente. Al reanudar, se trata como tardía (punto 2).
  2. **Si llega tarde,** es decir, `ahora - next_run_at` es mayor que la tolerancia, aplica las reglas de [ocurrencias perdidas](#15-ocurrencias-perdidas-ordenador-apagado).
  3. **Si `skip_if_open` y el último ticket de esa programación sigue abierto** (no está en Done), salta la ocurrencia, la apunta como `skipped_open` y añade una nota de sistema en ese ticket.
  4. **Si el proyecto ya ha abierto `limits.maxScheduledPerDay` tickets programados hoy,** salta la ocurrencia como `skipped_limit` y lo avisa en «Cosas que revisar».
  5. **Si no se da nada de lo anterior, abre el ticket:**
     - `from` = `created_by`;
     - `to`, campos y prioridad, de la plantilla;
     - título con la fecha de la ocurrencia: «Planifica la semana de X · lun 3 nov».
     - El ticket guarda `schedule_id` y su texto incluye un apartado **Programado** con la regla en palabras y la fecha local de la ocurrencia. Así el agente sabe qué día le toca sin calcularlo.
  6. **Calcula la siguiente ocurrencia,** siempre en el futuro. Si no hay más (`at` ya usado o pasado `ends_on`), la programación pasa a `finished`.
- **Por qué no hay duplicados:** el ticket y el avance de `next_run_at` van en la misma transacción. Un reinicio en mitad no repite la ocurrencia ni la pierde.
- **La cuota no se mira al abrir:** abrir un ticket no gasta cuota. Si el plan está al límite (`pauseAtQuotaPercent`), el ticket espera en Backlog como cualquier otro y el dispatcher lo empieza cuando se reinicia la ventana. La pausa sí se mira (punto 1), porque pausar significa que no quieres que se mueva nada.
- **El límite de tareas a la vez y las prioridades** se aplican igual que a cualquier ticket.

### 1.4 Duplicados

- **Por defecto (`skip_if_open: true`):** si el ticket de la ocurrencia anterior sigue abierto (Backlog, Doing o Esperando a ti), la nueva se salta. Ejemplo: si el ticket del lunes sigue esperando tu aprobación, el lunes siguiente no abre otro igual.
- **Con `skip_if_open: false`:** abre siempre. Sirve para tareas independientes entre sí, como «busca ideas nuevas cada día».

### 1.5 Ocurrencias perdidas (ordenador apagado)

La tolerancia es `limits.scheduleCatchUpHours`, por defecto 12 h, y se puede cambiar por programación.

- **`catch_up: "once"`** (por defecto):
  - Si la ocurrencia más reciente que se perdió está dentro de la tolerancia, se abre **un solo ticket** al volver, aunque se hayan perdido varias.
  - El resto se apuntan como `skipped_late`.
  - Si todas quedan fuera de la tolerancia, se saltan todas.
  - Ejemplo: «cada lunes a las 9:00» con el ordenador encendido a las 14:00 se abre a las 14:00. Encendido el martes a las 10:00, ya no.
- **`catch_up: "skip"`:** solo se abre si llega con menos de 10 minutos de retraso. Si no, se salta.

El panel enseña las saltadas, con el motivo, en el historial de cada programación.

**[pregunta]** ¿Te va bien «una vez si han pasado menos de 12 h» como comportamiento por defecto? La alternativa es «una vez siempre, por tarde que sea».

### 1.6 Herramientas MCP

Solo las ven los **planificadores**: no salen en la lista de herramientas de los demás, y si las llaman reciben el error `solo los planificadores programan tickets`. Las fechas van en hora local del proyecto.

**`schedule_ticket`**: crea una programación.

| Parámetro | Tipo | Obligatorio |
|---|---|---|
| `to`, `title`, `why` | string | sí |
| `context`, `limits`, `notes` | string | no |
| `done_when` | string[] | no |
| `priority` | `alta`, `normal` o `baja` | no |
| `at` | `"YYYY-MM-DDTHH:mm"` | uno de los dos, `at` o `repeat` |
| `repeat` | objeto (ver 1.1) | uno de los dos, `at` o `repeat` |
| `starts_on`, `ends_on` | `"YYYY-MM-DD"` | no |
| `skip_if_open` | booleano | no (`true`) |
| `catch_up` | `once` o `skip` | no (`once`) |

Devuelve el id, la regla en palabras y las **3 próximas ocurrencias**, para que el agente compruebe que es lo que quería.

Errores:
- el agente `to` no existe;
- `at` y `repeat` a la vez, o ninguno de los dos;
- formato de hora o de fecha inválido;
- `at` en el pasado;
- `weekly` sin `weekdays`;
- `monthly` sin `month_days`;
- más de 6 `times`;
- `ends_on` anterior a `starts_on`;
- se ha llegado a `limits.maxSchedules`;
- `create_ticket` rechazaría ese ticket: por ejemplo, el título vacío o el «por qué» vacío.

**`list_schedules`**: `{ include_finished?: boolean }`. Una línea por programación: id, estado, para quién, título, la regla en palabras, la próxima ocurrencia y el último ticket con su estado.

**`update_schedule`**: `{ id: number, ...cualquier campo de schedule_ticket, paused?: boolean }`.
- Es un cambio parcial: solo cambia los campos que se pasan.
- Si cambia el cuándo, recalcula `next_run_at` desde ahora. Los tickets ya abiertos no se tocan.
- Errores: los mismos de `schedule_ticket`, y además:
  - `no existe la programación #N`;
  - `está borrada`;
  - `la pausó la persona: pídele que la reanude`. Un agente no puede reanudar lo que pausó la persona, pero sí puede pausar lo que sea.

**`delete_schedule`**: `{ id: number, reason: string }`.
- El borrado es lógico: queda el historial y los tickets conservan su `schedule_id`.
- Error: `no existe la programación #N`.

Para «lanzar ya» basta con `create_ticket`, que ya existe; por eso no hay una herramienta aparte. Lo mismo pasa con los tickets de una sola vez: no se añade `run_at` a `create_ticket`, porque `schedule_ticket` con `at` lo cubre y así se ve en la misma lista del panel.

### 1.7 Panel

Una pestaña nueva, **Autopilot** (desde el 16 de noviembre de 2026, **Programados**: enseña también las publicaciones de Instagram del plugin, ver `specs/plugins.md`), con una fila por programación:
- estado (activa, en pausa con quién la pausó, terminada);
- para quién y el título;
- la regla en palabras;
- la próxima ocurrencia en hora local («lun 3 nov, 9:00 · en 2 días»);
- el último ticket enlazado, con su estado.

Acciones de cada fila: **Pausar / Reanudar**, **Lanzar ahora** (abre el ticket ya, sin mover la próxima ocurrencia) y **Borrar**, que pide confirmación. Al desplegar una fila se ven sus últimas 20 ocurrencias: abierta, con su ticket, o saltada, con el motivo.

Además:
- Los tickets que abre el autopilot llevan la marca «⟳ programado» en la tarjeta y en el detalle, con un enlace a su programación.
- En «Cosas que revisar» aparece un aviso si hoy se ha saltado alguna ocurrencia por el límite diario, o si una programación lleva 3 ocurrencias seguidas saltadas porque su ticket sigue abierto.

**[pregunta]** En esta primera versión, crear y editar programaciones se hace desde el Chat (lo hace `director`), y el panel solo pausa, reanuda, lanza y borra. ¿Quieres también un formulario para crearlas y editarlas en el panel?

### 1.8 Configuración nueva

```jsonc
{
  "timezone": "Europe/Madrid",       // por defecto, la del sistema
  "autopilot": true,                 // false: no se dispara nada y las herramientas devuelven error
  "limits": {
    "maxSchedules": 20,              // programaciones activas o en pausa por proyecto
    "maxScheduledPerDay": 24,        // tickets abiertos por el autopilot al día, en total
    "scheduleCatchUpHours": 12       // tolerancia de catch_up "once"
  }
}
```

## 2. Imágenes de los agentes en los tickets

### 2.1 Cómo se referencian: copia en el momento de la llamada

- **Qué pasa el agente:** rutas del repo, relativas a `root` o absolutas pero dentro de `root`, **en el orden en que quiere que se vean**.
- **Qué hace Foreman:** copia cada imagen en `.foreman/attachments/<ticket>/m<mensaje>-<n>.<ext>` y la sirve desde ahí.

**Por qué se copian y no se sirven en directo:** lo que la persona aprueba tiene que ser exactamente lo que vio. Si `art` cambia `slide-2.png` después del `ask_human`, la copia sigue siendo la versión aprobada, y el historial del ticket no se rompe si la carpeta del post se mueve o se borra. Cuesta disco, y por eso hay límites.

### 2.2 Límites y seguridad

- **Formatos:** PNG, JPEG, GIF y WebP, detectados por los primeros bytes del fichero, no por la extensión. **Nada de SVG**, porque puede llevar scripts, ni HEIC.
- **Tamaño:** 5 MB por imagen, el mismo `MAX_IMAGE_BYTES` que ya usa la persona.
- **Cantidad:**
  - Hasta `limits.maxImagesPerMessage` por mensaje: por defecto 10, máximo 20, que es lo que admite un carrusel de Instagram.
  - Hasta 200 MB de imágenes por ticket.
- **Rutas:**
  - Se resuelven con `realpath`; el resultado tiene que quedar dentro del `realpath` de `root`, así que un enlace simbólico que salga del repo se rechaza.
  - Se rechaza lo que esté dentro de `.git/` o `.foreman/`.
  - Solo ficheros normales.
- **La llamada es atómica:** si una imagen falla, no se publica nada y el error dice cuál y por qué. Por ejemplo: `posts/x/3.png: no es una imagen PNG, JPEG, GIF ni WebP`, `fuera del repo`, `pesa 7,2 MB (máximo 5 MB)` o `no existe`.
- **Cómo se sirven:** con su `content-type` real, `X-Content-Type-Options: nosniff` y solo desde `127.0.0.1`, como el resto del panel.

### 2.3 Herramientas MCP que cambian

Se añade el parámetro opcional `images: string[]` (rutas, en orden) a:

| Herramienta | Uso |
|---|---|
| `ask_human` | Pedir la aprobación de un post: las imágenes y el caption en `question`, y `options` como botones |
| `complete` | Entregar el resultado: el post terminado |
| `reply` | Enseñar algo en mitad del trabajo |
| `ask_requester` | Preguntar al agente que lo pidió, enseñando algo |
| `create_ticket` | Pasar imágenes a otro agente: por ejemplo, de `art` a `editor` |

Cualquier agente puede usarlo en sus propios tickets, con los mismos permisos que ya tiene cada herramienta.

**El agente que recibe las imágenes** las ve en el texto del ticket. Por cada mensaje con imágenes hay una lista con la ruta de la copia y la ruta original del repo, y puede abrirlas con `Read`.

### 2.4 Panel

- **Galería:** un mensaje con imágenes muestra el texto en Markdown (el caption) y, debajo, una tira de miniaturas en orden con su número (1/5, 2/5…), que respeta la proporción de cada imagen.
- **Visor:** al pulsar una miniatura se abre a pantalla completa, con ← y → para pasar de una a otra, Esc para cerrar y la ruta original debajo.
- **Detalle del ticket:**
  - Si el ticket está en «Esperando a ti», la pregunta pendiente y su galería salen arriba del todo, junto a los botones de las opciones.
  - En el tablero, la tarjeta de un ticket que te espera con imágenes muestra la primera en miniatura.
- **Botones con texto** (cambio general, útil para «Canvis»): si has escrito algo en la caja de respuesta y pulsas una opción, la respuesta es `Canvis` seguida de tu texto en un párrafo aparte. Sin texto, la respuesta es solo la opción, como hoy.

### 2.5 Configuración nueva

```jsonc
{ "limits": { "maxImagesPerMessage": 10 } }   // de 1 a 20
```

## 3. Cambios en `docs/foreman.md` (el contrato)

- **Tabla de herramientas:**
  - Se añade `images?` a `ask_human`, `complete`, `reply`, `ask_requester` y `create_ticket`, con las reglas de 2.1 y 2.2.
  - Nueva sección «Autopilot» con `schedule_ticket`, `list_schedules`, `update_schedule` y `delete_schedule`: solo planificadores, el formato de `repeat`, la zona horaria, las reglas de 1.3 a 1.5 y la nota de que un agente no reanuda lo que pausó la persona.
- **Estándar de ticket:** un ticket programado lleva el apartado «Programado» con la ocurrencia. El agente trabaja para esa fecha y no abre programaciones nuevas por iniciativa propia: solo cuando la persona lo pide.
- **Regla 4 (lo irreversible):** pedir aprobación de algo que se va a publicar se hace con `ask_human` con `images` y `options`.
- **Regla `docs`:** pasa a depender de `docsAgent` y deja de mencionar Tinysearch.

## 4. Qué tiene que hacer Instabuilder

**En `foreman.json`:**
- `"timezone": "Europe/Madrid"`;
- `"planners": ["director"]`;
- ningún agente con id `docs`.
- Si queréis carruseles de más de 10: `"limits": { "maxImagesPerMessage": 20 }`.

**En los prompts:**
- **`director`:**
  - Programa con `schedule_ticket` solo cuando la persona lo pide en el Chat, y le confirma las 3 próximas ocurrencias.
  - Antes de programar, mira `list_schedules` para no duplicar.
  - Pide la aprobación de cada post con `ask_human` con imágenes y opciones.
- **`art`:** entrega con `complete` e `images`.
- **`editor`:** revisa con las imágenes que recibe.

Ejemplos:

```jsonc
// director, cuando la persona pide «3 posts por semana para @cuentax»
schedule_ticket({
  "to": "director",
  "title": "Planifica los posts de @cuentax",
  "why": "La persona quiere 3 posts por semana en @cuentax",
  "context": "Calendario y tono en accounts/cuentax/README.md",
  "repeat": { "freq": "weekly", "weekdays": ["mon"], "times": ["09:00"] },
  "skip_if_open": true
})
// → «Programación #3: cada lunes a las 9:00 (Europe/Madrid). Próximas: lun 3 nov 9:00, lun 10 nov 9:00, lun 17 nov 9:00.»

// cada día, ideas nuevas: tareas independientes, así que abre aunque la anterior siga abierta
schedule_ticket({ "to": "writer", "title": "Busca ideas nuevas para @cuentax", "why": "Banco de ideas",
  "repeat": { "freq": "daily", "times": ["08:30"] }, "skip_if_open": false, "catch_up": "skip" })

// una sola vez
schedule_ticket({ "to": "director", "title": "Revisa los resultados del lanzamiento", "why": "Lo pidió la persona",
  "at": "2026-11-10T18:00" })

list_schedules({})
update_schedule({ "id": 3, "repeat": { "freq": "weekly", "weekdays": ["mon", "thu"], "times": ["09:00"] } })
update_schedule({ "id": 3, "paused": true })
delete_schedule({ "id": 3, "reason": "La persona cierra la cuenta" })

// art → editor
create_ticket({ "to": "editor", "title": "Revisa el carrusel del post 2026-11-03", "why": "Listo para revisión",
  "images": ["posts/2026-11-03/1.jpg", "posts/2026-11-03/2.jpg", "posts/2026-11-03/3.jpg"] })

// art entrega
complete({ "summary": "Carrusel de 3 imágenes a 1080×1350", "files": ["posts/2026-11-03/1.jpg", "…"],
  "images": ["posts/2026-11-03/1.jpg", "posts/2026-11-03/2.jpg", "posts/2026-11-03/3.jpg"] })

// director pide la aprobación del post terminado
ask_human({
  "question": "Post del lun 3 nov para @cuentax. ¿Lo programo?\n\n**Caption**\n\n> Texto del caption…\n\n#hashtag1 #hashtag2",
  "images": ["posts/2026-11-03/1.jpg", "posts/2026-11-03/2.jpg", "posts/2026-11-03/3.jpg"],
  "options": ["Aprovar", "Canvis", "Descartar"]
})
// Te despiertan con «Aprovar», «Descartar» o «Canvis\n\n<lo que ha escrito la persona>».

reply({ "body": "Primera versión de la portada, para ver hacia dónde va", "images": ["posts/2026-11-03/1.jpg"] })
```

## 5. Preguntas abiertas para la persona

1. **Ocurrencias perdidas:** ¿por defecto «una vez si han pasado menos de 12 h» o «una vez siempre»? (1.5)
2. **Pausa del proyecto:** las ocurrencias que caen durante la pausa, ¿se tratan como perdidas (propuesta) o se descartan siempre?
3. **Formulario en el panel** para crear y editar programaciones, ¿sí o no en la primera versión? (1.7)
4. **Límites:** ¿20 programaciones y 24 tickets programados al día por proyecto son razonables?
5. **Imágenes:** ¿10 por mensaje por defecto, o 20? ¿Se borran las copias al archivar el ticket? Propuesta: no, se guardan con el ticket.
6. **Quién abre los tickets programados:** quien creó la programación (`director`), que es la propuesta y hace que le despierten cuando el ticket se cierra, o un autor propio «autopilot».
