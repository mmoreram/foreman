# Foreman

Equipos de agentes de Claude Code que se piden trabajo con tickets, sin que nadie tenga que pasar los mensajes.

- **Foreman Board** es el panel web: ves cada ticket en **Backlog**, **Doing**, **Esperando a ti** o **Done**, respondes cuando un agente te necesita, hablas con el orquestador, programas trabajo y dejas encargos al loop. Un mismo panel sirve varios proyectos.
- **Foreman Crew** son los agentes: cada uno es Claude Code con su rol, y se comunican solo con las herramientas MCP de Foreman. Su contrato (herramientas, estados y reglas) está en [docs/contract.md](docs/contract.md). Cada proyecto añade lo suyo en su guía (`guide` en su `foreman.json`).

Funciona en local, con tu suscripción de Claude: sin API key. Este README explica cómo ponerlo en marcha.

El código vive aquí; cada proyecto guarda en su repo solo su configuración (`foreman.json`) y sus datos (`.foreman/`, con su propio `.gitignore`).

**Proyectos de antes del nombre.** Un proyecto configurado con `agent-bus.json` sigue funcionando igual, sin tocar nada: sus datos siguen en `.agent-bus/`, sus herramientas se llaman `mcp__agent-bus__*` y `bin/agent-bus` sigue valiendo (llama a `bin/foreman`). También valen las variables `AGENT_BUS_*` y el registro en `~/.config/agent-bus/` mientras no exista `~/.config/foreman/`.

## Instalar

Necesitas:

- **Node 22.18 o superior.** Si el del sistema es más viejo, instala uno con [nvm](https://github.com/nvm-sh/nvm) (`nvm install 22`): el lanzador lo encuentra solo, o lo toma de `FOREMAN_NODE`.
- **Claude Code**, instalado y con tu cuenta: `claude` en el `PATH`, y haber entrado con él en la terminal (`claude auth login`, o abre `claude` y escribe `/login`). Compruébalo con `claude auth status`: tiene que decir `"loggedIn": true`. Tener la sesión abierta en la app de escritorio no basta, porque Foreman usa el `claude` de la terminal. Los agentes usan tu suscripción, sin API key.

```bash
git clone <url-del-repo> foreman
cd foreman
bin/foreman setup     # comprueba Node y claude, instala las dependencias y compila el panel
bin/foreman serve     # arranca el panel y los agentes
```

Abre http://localhost:4477. La primera vez no hay ningún proyecto y el panel te lleva a **Nuevo proyecto** (ver [Añadir un proyecto](#añadir-un-proyecto)). `serve` se queda en marcha en esa terminal: mientras corre, los agentes trabajan; para pararlo, Ctrl+C.

Otro puerto: `bin/foreman serve --port 4500` (o `FOREMAN_PORT`). El panel solo escucha en `127.0.0.1`: no se ve desde otras máquinas.

## Añadir un proyecto

Desde el panel: **Nuevo proyecto**, en el selector de proyectos de arriba a la izquierda (o http://localhost:4477/new/).

1. **Escribe la carpeta** del proyecto (`~/proyectos/mi-app`). Foreman la mira sin tocar nada:
   - si ya tiene `foreman.json`, la añade tal cual;
   - si tiene código, o está vacía, o todavía no existe, empieza una conversación.
2. **Habla con el asistente.** Es Claude Code con tu suscripción, y solo puede leer la carpeta. Si hay código, lo lee y te resume lo que cree que es; si no, te pregunta qué quieres construir. Con unas pocas respuestas propone el equipo de agentes: quién hace qué, quién planifica, qué rutas son de cada uno. La propuesta sale a la derecha y la cambias hablando («junta estos dos», «quita el de deploy»). Puedes escribir o dictar con **🎤 Dictar**: usa el reconocimiento de voz del navegador (Chrome, Edge o Safari; en Firefox no sale), que en Chrome y Edge transcribe en sus servidores.
3. **Crear el proyecto.** Escribe en la carpeta (creándola si hace falta) su `foreman.json` y su guía, `docs/foreman.md`, sin sobrescribir nada; lo añade a Foreman sin reiniciar y abre su panel. El asistente no escribe código ni hace `git init`: eso ya es trabajo para los agentes, desde el tablero.

Los datos de cada proyecto (`bus.db`, registros, adjuntos) van en su `.foreman/`, que lleva su propio `.gitignore`. El diseño está en [specs/new-project.md](specs/new-project.md).

A mano también se puede: escribe el `foreman.json` (ver [Varios proyectos](#varios-proyectos) y [Agentes](#agentes)) y regístralo con `bin/foreman projects add <ruta>/foreman.json`.

## Arrancar

```bash
bin/foreman serve                                   # los proyectos registrados
bin/foreman serve --config <ruta>/foreman.json     # ese primero, y los registrados detrás
```

Sin `--config` usa `FOREMAN_CONFIG`, el `foreman.json` de la carpeta actual o los proyectos registrados; si no hay ninguno, arranca igual y abre Nuevo proyecto. El puerto es `--port`, `FOREMAN_PORT`, el `port` del primer proyecto o 4477.

| Comando | Qué hace |
|---|---|
| `setup` | Una vez, tras clonar: comprueba Node y `claude`, instala las dependencias (`npm ci`) y compila el panel. |
| `serve` | Panel y dispatcher en un solo proceso. Con `--no-dispatch`, solo el panel: los tickets no despiertan a nadie. `--port <n>` cambia el puerto. |
| `send --to dev --title "…" --why "…" --done "…" [--done "…"] [--context --limits --notes --priority]` | Abre un ticket desde la terminal, como tú, con el estándar de ticket. |
| `status` | Tickets abiertos y gasto de hoy. |
| `projects` / `projects add <foreman.json> [--name "…"]` / `projects remove <id>` | Los proyectos que sirve el panel. Ver [Varios proyectos](#varios-proyectos). |
| `test` | Tests, con un `claude` simulado. |

Los datos están en `.foreman/` (en `.gitignore`): `bus.db` (SQLite) y `logs/run-<n>.log`, con la salida completa de cada ejecución.

## Varios proyectos

Un mismo panel puede llevar varios proyectos, cada uno con su `foreman.json`, sus agentes, su repositorio y su `bus.db`. Arriba a la izquierda, el nombre del proyecto es un selector: al cambiarlo pasas a `/p/<id>/` en la misma pestaña que estabas, y su última opción es **Nuevo proyecto**. Si otro proyecto tiene tickets esperándote, el selector lo dice y te avisa con una notificación del escritorio.

Los proyectos registrados están en `~/.config/foreman/projects.json` (o en `FOREMAN_PROJECTS`), que es tuyo y no del repo, porque guarda rutas de otros proyectos. Nuevo proyecto los añade solo; a mano:

1. Crea su `foreman.json` en la raíz de ese repo: `name` (lo que sale en el selector), `root` (`"."`), `planners` y `agents`. El chat habla con su primer planificador.
   Opcionales: `guide` (la guía propia del proyecto para sus agentes, que Foreman les indica), `specs` (la carpeta, o lista de carpetas, de las especificaciones; por defecto, `docs` si existe; `[]` quita la pestaña Specs), `timezone` (zona IANA del autopilot; por defecto, la del sistema), `autopilot` (`false` lo apaga), `deployFixAgent` (quién arregla un deploy que falla en los tests o el build; por defecto, el primer planificador; ver [Deploys](#deploys)), `loopAgent` (el planificador que decide los turnos del [loop](#loop); por defecto, el primero; `null` lo quita), `docsAgent` y `docsAudience`. Si hay un agente de documentación (por defecto, el que se llame `docs`), cerrar como hecho un ticket sin padre pide `docs`: qué cambia para `docsAudience` («quien usa el producto» si no se dice). Sin él, no se pide nada.
2. Regístralo: `bin/foreman projects add /ruta/al/otro/foreman.json`.
3. Reinicia `serve`.

Con `--config`, ese proyecto va primero; si no, el primero registrado. `/` y `/api` sin prefijo apuntan al primero. Si la configuración de un proyecto registrado no carga, el servidor lo dice y arranca con los demás.

Cada proyecto va por su cuenta: su dispatcher, su pausa, sus tareas a la vez, su chat y su relectura de `foreman.json`. Ojo, «tareas a la vez» es por proyecto: con dos proyectos a 1, pueden ir dos agentes a la vez, uno en cada repo, y los dos gastan la misma cuota de tu plan. Para usar las herramientas de Foreman desde una sesión interactiva en el otro repo, registra el servidor en su `.mcp.json` con `--config` apuntando a su `foreman.json` (ver [Usarlo desde una sesión interactiva](#usarlo-desde-una-sesión-interactiva)).

## Cómo funciona

1. **Abres un ticket** desde el panel («Nuevo ticket») o con `send`. Entra en **Backlog**.
2. **El dispatcher lo coge**: lanza `claude -p` en modo headless, en el directorio del agente y con su rol añadido al prompt de sistema. El ticket pasa a **Doing**.
3. **El agente trabaja** y se comunica solo mediante las herramientas MCP de Foreman:

   | Herramienta | Para qué |
   |---|---|
   | `create_ticket` | Pedir trabajo a otro agente. Crea un subticket y el agente termina su turno. |
   | `complete` | Cerrar su ticket con un resumen. Si era un subticket, el resultado llega al ticket padre y despierta a su agente. |
   | `ask_human` | Preguntarte algo o pedirte aprobación. El ticket pasa a **Esperando a ti**. Si necesita varios datos, o que elijas entre opciones, te pone un **formulario**. |
   | `ask_requester` | Preguntar al agente que le abrió el ticket. |
   | `reply` | Escribir una nota, o responder a la pregunta de un subticket. |
   | `task_for_human` | Poner a la persona una tarea que solo puede hacer ella, con pasos, comandos y cuándo está hecha. Sale en **Mis tareas**. Con `blocking` (por defecto) el ticket espera en Bloqueado hasta que la cierre; sin él, el agente sigue. Puede llevar un formulario que rellenas al darla por hecha. `task_reply` responde si la persona pide más información y `task_cancel` la retira. |
   | `chat_form` | Solo el Chat: un formulario debajo de su respuesta. Lo que envías le llega como un mensaje tuyo. |
   | `check_back` | Volver a mirar algo que el agente dejó en marcha fuera de su ejecución (un import de una hora, un build). El ticket pasa a Bloqueado («revisa a las 14:30») sin ocupar ejecución y se despierta en la misma sesión pasados los minutos que diga (de 2 a 240). Estas revisiones no cuentan para `maxRunsPerTicket`; como mucho `maxCheckBacks` (30) seguidas sin que respondas tú. |
   | `wait_for` | Esperar a otros tickets del tablero que no son subtickets suyos. El ticket pasa a **Bloqueado** sin ocupar ejecución y su agente se despierta cuando se cierran todos. Al abrir un ticket, `after` hace lo mismo antes de que empiece. |
   | `set_button` | Solo planificadores: un **botón en la barra de arriba** que ejecuta un comando en tu máquina (recargar el servidor local, regenerar algo). Sale sin aprobar, con borde discontinuo: lo abres, ves el comando exacto y lo apruebas. Si cambia el comando, se vuelve a aprobar. `list_buttons` y `remove_button` los consultan y los quitan; tú los ves todos en Configuración. |
   | `get_ticket`, `list_tickets`, `list_agents` | Consultar. |

4. **Cuando llega algo nuevo** (tu respuesta, el resultado de un subticket, una pregunta), el dispatcher vuelve a despertar al agente con `--resume`: sigue en la misma sesión y solo recibe las novedades.

**Si un agente termina sin cerrar el ticket ni pedir nada**, o si su ejecución falla, el ticket vuelve a ti en «Esperando a ti» con el motivo. Así ningún ticket se queda atascado sin que lo veas.

## El panel

| Vista | Qué ves |
|---|---|
| **Tablero** | Los tickets en Backlog, Doing, **Bloqueado** (los que esperan a sus subtickets, a otros tickets o a quien los pidió, y los abiertos con `after` que aún no pueden empezar: no ocupan ninguna ejecución), Esperando a ti y Done. Puedes filtrar por agente, prioridad o texto. Arriba, el **resumen de hoy** (abiertos, cerrados, fallidos, esperándote, ejecuciones cortadas y ejecuciones por agente; pulsar un agente filtra el tablero) y las **cosas que revisar**: tickets que te esperan desde hace más de un día, reasignados dos veces o más, con dos o más ejecuciones cortadas o fallidas en 24 h, agentes que acaban sin cerrar o fallan muchas herramientas, ficheros editados por dos agentes esta semana y agentes que cierran dejando pendientes. |
| **Mis tareas** | Lo que los agentes necesitan que hagas tú (iniciar sesión, ejecutar algo en tu máquina, pagar o renovar, comprobar algo), aparte de la conversación de los tickets. Cada tarea trae por qué, los pasos, los comandos exactos (con su carpeta, lo que debería salir y un botón para copiarlos), cuándo está hecha y qué tienes que devolver. Se cierra con **Hecho**, **Necesito más información** (se lo pregunta a quien te la puso, que te responde en la misma tarea) o **No puedo hacerla** (con el motivo: el agente busca otro camino). El agente elige en cada una si su ticket espera a que la hagas (sale en Bloqueado, «espera tu tarea») o sigue trabajando mientras tanto. **El Chat también te pone tareas**, sin abrir ticket: lo que hagas en ellas (hecha, una pregunta, no puedo) le llega como un mensaje tuyo y sigue la conversación. Las decisiones siguen en «Esperando a ti». La lista enseña poco (título, por qué, quién y de dónde); al pulsar una se abre a la derecha, en media pantalla, con todo. |
| **Informes** | Lo que ha hecho cada agente para una petición tuya, cuando se ha cerrado todo: lo que el Chat abrió para un mensaje, o un ticket que abriste tú y acabó repartido en subtickets. Arriba, **Para ti**: lo que falló o se canceló, lo que los agentes dejaron pendiente y tus tareas abiertas. Debajo, por agente, cada ticket con su resumen, cómo lo comprobó y los ficheros que tocó. Mientras falta algo, sale «en curso · 2 de 3 cerrados». La lista enseña el título, una línea de resumen y quién ha trabajado; al pulsar uno se abre a la derecha, en media pantalla. Al estar listo te avisa (si tienes los avisos activados) y la pestaña lo marca hasta que lo abres. |
| **Chat** | Hablas directamente con el orquestador (el primer agente de `planners`), fuera de los tickets. Ver [Chat](#chat). |
| **Specs** | Los `.md` de las carpetas de `specs`: la lista a la izquierda, con su título y un buscador, y el documento a la derecha. Los enlaces relativos entre especificaciones se abren en el mismo visor. Cada documento tiene su dirección (`#/specs/f/…`) para pasarla. Ver *Especificaciones* en el [contrato](docs/contract.md). |
| **TODO** | El `todoFile` del proyecto (por defecto, `TODO.md`) tal como está en disco, por secciones: pendientes, pedidas y hechas. En cada tarea pendiente, **Pedir a Desarrollo** abre el formulario de ticket ya relleno. Una tarea pedida muestra su ticket y su estado, y no se puede pedir dos veces. |
| **Actividad** | Todo lo que ha pasado, de lo más nuevo a lo más viejo: tickets abiertos, mensajes, ejecuciones que empiezan y terminan. Carga de 50 en 50 al bajar. Se filtra por agente y se busca por palabras (sin importar acentos ni mayúsculas) en los mensajes y en los títulos de los tickets; `#123` muestra solo ese ticket. |
| **Agentes** | Qué hace cada agente ahora, sus tickets abiertos, lo que ha cerrado y ejecutado hoy y las rutas que son suyas. Y **cómo decide** cuando hay opciones: *Pregunta siempre*, *Decide, salvo lo irreversible* (por defecto: elige lo que recomienda y pregunta antes de borrar, publicar, desplegar o escribir a alguien) o *Decide siempre*. Vale desde su siguiente ejecución y se guarda en la base de datos del proyecto, no en `foreman.json`. Lo que tiene prohibido (`git push`, desplegar sin tu confirmación, los `disallowedTools`) sigue prohibido en los tres. También **con qué modelo trabaja**: *Opus*, *Sonnet* o *Haiku*. Mientras no eliges, usa el `model` de su `foreman.json` (o de `defaults`), y si no hay, Opus. Vale desde su siguiente ejecución, también para el Chat, y se guarda igual en la base de datos. Al crear un proyecto, el asistente propone un modelo para cada agente y lo escribe en su `foreman.json`. |
| **Conversaciones** | Cada pareja que se ha abierto tickets (tú ↔ dev, dev ↔ frontend…) como un chat: los tickets que se abren y todos sus mensajes, en orden, separados por ticket. |
| **Histórico** | Los tickets cerrados que has archivado, de lo último archivado a lo más viejo, con buscador (texto o `#número`) y filtro por agente. Se abren como cualquier ticket. **Archivar** en la columna Done del tablero pasa ahí todos los cerrados; en el detalle de un ticket cerrado puedes archivarlo solo o devolverlo al tablero. Archivar no cambia nada más del ticket, y reabrirlo lo devuelve al tablero. |
| **Loop** | El encargo que dejas al proyecto para que avance solo (un objetivo, cuándo está cumplido y sus límites), con su presupuesto: tope de la ventana de 5 h (60 % por defecto) y el ritmo de la semana. Enseña si está en marcha y qué espera ahora («Esperando a que terminen #212 y #213», «Ventana de 5 h al 64 %…»), las dos ventanas contra sus topes, **Turno ahora**, **Pausar**, **Reanudar**, **Editar** y **Parar**, y el **diario**: cada turno con su decisión, su motivo y los tickets que abrió. Ver [Loop](#loop). |
| **Autopilot** | Las programaciones: tickets que Foreman abre solo, en una fecha o con una regla («cada lunes a las 9:00»). Las crea un planificador cuando se lo pides en el Chat. Se ven como **Lista** (la regla, la próxima ocurrencia y su último ticket) o como **Calendario** por semana o por mes, con flechas y «Hoy», filtro por agente y la opción de ocultar las recurrentes; la elección se recuerda por proyecto. En el calendario, lo pasado sale con su resultado (abierta, con enlace al ticket, o saltada y por qué) y lo que está en pausa, atenuado; en el móvil, la semana es una lista por días. Al pulsar una programación se abre su detalle, con sus imágenes, su vista previa, su historial y **Pausar**, **Reanudar**, **Lanzar ahora** o **Borrar**. Ver [Autopilot](#autopilot). |
| **Configuración** | Los datos del proyecto (carpeta, fichero de configuración, planificadores, zona horaria, guía, especificaciones y TODO) y sus **servidores MCP**: los de todo el proyecto y los de cada agente. Puedes **importar con un clic los que ya tienes en Claude Code** (tus MCP de usuario, los de ese proyecto y su `.mcp.json`), añadir uno a mano (comando, argumentos y variables, o una URL), **probarlo** (Foreman lo arranca y lista sus herramientas, como lo haría un agente) y quitarlo. Los cambios se escriben en `foreman.json`, después de comprobar que Foreman puede cargarlo; Foreman lo relee solo y valen desde la siguiente ejecución. Los valores de las variables no se enseñan, solo sus nombres. En un proyecto con `agent-bus.json` es solo de lectura. Ver [Agentes](#agentes). |
| **Deploy** | El botón **Desplegar** y el registro de todos los deploys, con su estado, su duración y la lista de novedades de cada uno. Ver [Deploys](#deploys). |

La barra de arriba deja a la vista Tablero, Mis tareas, Chat, Informes y Deploy; el resto de pestañas está en **Más**, y **⚙** abre la Configuración, donde están también el tema, los avisos y las tareas a la vez.

Si un ticket te espera porque Foreman te lo ha devuelto (una ejecución que falló o se cortó, un límite), junto a **Responder** sale **Seguir**: responde «Sigue donde lo dejaste.» y el agente retoma su sesión. Lo que hayas escrito va debajo, como indicación.

Cada ticket abierto dice en una línea **por qué no avanza**: quién trabaja en él, a qué subtickets espera, qué pregunta te ha hecho, si está en cola y cuántos tiene delante, o qué lo frena (pausa, cuota, otro agente ocupado). Sale en la tarjeta y en el detalle.

Cada ejecución guarda **un resumen de lo que hizo**: ficheros leídos y editados, comandos (y cuántos de tests), búsquedas, herramientas que fallaron y lo que hizo en Foreman (abrir tickets, preguntarte, cerrar). Se ve en la cabecera de la ejecución y en Actividad.

En el detalle, **Cadena de tickets** dibuja el árbol entero desde el ticket que lo empezó, y **Explícame este ticket** pide a Haiku un resumen en lenguaje llano (qué se pidió, qué se ha hecho, qué falta, qué te toca). Se guarda con el ticket y avisa cuando hay novedades desde que se escribió. Gasta un poco de cuota, solo cuando lo pulsas.

En el detalle de un ticket ves sus partes (qué, para quién, por qué…), la conversación y cada **ejecución paso a paso**: lo que el agente escribe, los ficheros que lee o edita, los comandos que lanza y las herramientas que fallan. Mientras una ejecución está en marcha, sus pasos van apareciendo en directo. El dispatcher los toma de `claude -p --output-format stream-json`.

Arriba, junto a las pestañas, está el **uso de tu plan de Claude**: la ventana de 5 horas y la semanal, con el % gastado y cuándo se reinicia cada una (en rojo a partir del 90 %). Al llegar a `pauseAtQuotaPercent`, Foreman deja de empezar ejecuciones hasta que se reinicia esa ventana. El dato llega con cada ejecución de un agente. Si no ha corrido nada en 10 minutos y tienes el panel abierto, el servidor lo pide con una llamada mínima a Haiku (sin herramientas ni sesión guardada). ↻ lo pide en el momento. Cuenta también lo que gastas en tus sesiones interactivas, porque la cuota es la de tu cuenta.

Al crear un ticket puedes adjuntar hasta 6 imágenes (PNG, JPEG, GIF o WebP, 5 MB cada una): elígelas, arrástralas al formulario o pega una captura con Ctrl+V. Se guardan en `.foreman/attachments/<ticket>/` y el ticket le da al agente sus rutas para que las abra con `Read`. No se admite SVG porque puede llevar scripts.

Todo el texto de tickets y mensajes se muestra como Markdown. El renderizado genera elementos de Preact, nunca HTML, así que lo que escribe un agente no puede inyectar código en el panel.

## Chat

La pestaña **Chat** es una conversación con el orquestador, el primer agente de `planners`. Cada mensaje lanza una vuelta de Claude Code con su rol y sus permisos de siempre, que retoma la sesión del chat: recuerda lo hablado. Mientras piensa ves en directo lo que hace (ficheros, comandos, consultas a Foreman) y puedes **cancelar**. Lo que escribas mientras tanto se queda en cola y lo lee junto en la vuelta siguiente. Cada respuesta guarda sus acciones, desplegables debajo.

Puede consultar Foreman (`list_tickets`, `get_ticket`) y, como planificador, abrir tickets nuevos para repartir trabajo; esos tickets siguen en el tablero y no le despiertan en el chat. Aquí no tiene `complete`, `ask_human` ni `ask_requester`: si necesita algo, te lo pregunta en su respuesta. **Conversación nueva** olvida la sesión; el historial se queda en pantalla. **Limpiar conversaciones antiguas** borra del todo lo anterior a la última conversación nueva (pide confirmación; no se puede deshacer).

El chat no espera a la pausa ni cuenta para el límite de tareas a la vez, porque tú estás esperando. Comparte el repositorio con los agentes que estén trabajando. Usa la misma cuota del plan y `runTimeoutMinutes` como tiempo máximo por respuesta. Se guarda en la tabla `chat` y los registros, en `.foreman/logs/chat-*.log`. Si el panel no está a la vista cuando responde, te avisa con una notificación del escritorio.

## Autopilot

Los planificadores programan tickets con `schedule_ticket`, `list_schedules`, `update_schedule` y `delete_schedule`, de una vez (`at`) o recurrentes (`repeat`). En cada vuelta del dispatcher, Foreman abre los que tocan, de parte de quien los programó, con la fecha de la ocurrencia en el título y un apartado «Programado» en el ticket. Las horas son de reloj en la zona `timezone` del proyecto (por defecto, la del sistema). Una programación puede llevar `images` (rutas del repo, copiadas al programar en `.foreman/attachments/schedules/<id>/`) y `preview` (Markdown, hasta 2.000 caracteres): el panel los enseña en la lista, el calendario y el detalle, y cada ticket que abre los lleva. Las reglas completas, con duplicados, bus parado y pausa, están en el contrato ([docs/contract.md](docs/contract.md#autopilot)). Con `--no-dispatch` no se abre nada, y con `"autopilot": false` las herramientas desaparecen.

## Loop

El autopilot abre una tarea a una hora; el loop persigue un objetivo con un presupuesto. Le dejas un encargo en la pestaña Loop (uno por proyecto) y Foreman avanza solo:

- **El código decide cuándo se puede**, sin gastar cuota. Cada 30 s mira si el loop está activo, si no hay un turno ni tickets suyos abiertos, si ha pasado la espera que pidió el último turno (y al menos 15 minutos), si la cuota es de hace menos de 20 minutos (si no, la pide) y si queda presupuesto: la ventana de 5 h por debajo del tope del encargo y la semana al ritmo de los días que han pasado (en el día *n* de la ventana, hasta *n* × 100/7 %).
- **El agente del loop decide qué hacer.** Cuando se puede, Foreman le abre un *turno*: un ticket con el encargo, la cuota, el diario y el tablero. El agente lo cierra con `loop_decide`: abrir tickets (`work`, hasta 3 por defecto), esperar (`wait`) o dar el encargo por cumplido (`done`). Si necesita algo de ti, te pregunta en el turno, y el loop espera tu respuesta.
- **Se para solo** si 3 tickets suyos seguidos fallan, si 3 turnos de trabajo seguidos no cierran bien ninguno, si se abre un ticket para arreglar un deploy o si llega la fecha de fin. Nunca despliega.

El agente del loop es `loopAgent` en `foreman.json`: por defecto, el primer planificador, y tiene que ser uno; `null` quita la pestaña. Las reglas para los agentes están en el contrato ([docs/contract.md](docs/contract.md#loop)) y el diseño, en [specs/loop.md](specs/loop.md).

## Imágenes de los agentes

Los agentes adjuntan imágenes del repo con `images` en `create_ticket`, `reply`, `ask_human`, `ask_requester` y `complete`. Foreman copia cada una en `.foreman/attachments/<ticket>/` al enviarla, así que lo que apruebas es lo que viste. En el panel salen numeradas bajo el mensaje y se abren a pantalla completa (← →, Esc). Si un ticket te espera con imágenes, su pregunta va arriba del detalle y la primera imagen se ve en la tarjeta. Si escribes algo y pulsas una de las opciones, la respuesta lleva la opción y tu texto debajo («Cambios» y qué cambiar). Límites y seguridad, en el contrato ([docs/contract.md](docs/contract.md#imágenes)).

## Deploys

**Desplegar** abre a la derecha qué se publicaría: elegir entre solo hosting o hosting y backend, y los tickets cerrados como hechos desde el último deploy correcto. **No** lo cierra sin hacer nada. **Sí, desplegar** abre un ticket de prioridad alta para el agente de deploy (`deployAgent` en `foreman.json`, por defecto `deploy`). Solo hay un deploy abierto a la vez.

Mientras despliega, el mismo panel muestra los pasos en orden: Preparación, Comprobaciones, Build, Preview, Producción y Verificación. El agente los marca con la herramienta `step` al empezarlos y al acabarlos, con una línea de detalle (el resumen de `check:deploy`, la URL del preview…). Debajo de cada paso aparece en directo lo que hace: comandos, texto, fallos de herramientas, preguntas y respuestas. Si se para, pregunta con opciones; por defecto, **Puedes seguir** y **Cancelar el deploy**. También puedes escribir otra respuesta. **Cancelar el deploy** cierra el ticket y corta la ejecución en el momento.

**Si falla por el código**, en los pasos **Comprobaciones** (tests y typecheck) o **Build**, el agente marca el paso como fallido con el error tal cual y cierra el deploy como `failed`, sin arreglarlo. Entonces Foreman abre un ticket de prioridad alta a `deployFixAgent` (en `foreman.json`; por defecto, el primer planificador) con lo que falló y el cierre del deploy. Ese agente lo arregla o lo deriva a quien sea dueño del código, y no despliega: cuando esté arreglado, relanzas el deploy tú. Mientras ese ticket esté abierto, otro deploy que falle se anota en él en vez de abrir otro. Si falla en Preparación, Preview, Producción o Verificación (credenciales, puertos, infraestructura), no se abre nada: eso es tuyo. `"deployFixAgent": null` lo apaga.

Al acabar bien, el agente tiene que cerrar con `changes`, una lista breve de las novedades en palabras de la persona, sacada de los tickets que el deploy llevaba en su contexto. Foreman no deja cerrar un deploy como hecho sin ella. Un deploy no abre ticket a docs: lo que cambia para las tiendas ya lo documentaron los tickets de cada cambio.

**Permisos:** `defaults.disallowedTools` prohíbe `firebase deploy` a todos. Esa prohibición se levanta solo en un ticket de deploy, solo para el agente de deploy y solo para los comandos del objetivo elegido (`firebase deploy --only hosting` y `firebase hosting:channel:deploy`; con backend, además, `--only firestore:rules,storage` y `--only functions`). Los tickets de deploy solo los crea el servidor del panel cuando confirmas: los agentes no pueden abrirlos. Un deploy tiene `deployTimeoutMinutes` (60) en vez de `runTimeoutMinutes` y no se da por bloqueado hasta los 15 minutos sin señales, porque `check:deploy` y la subida pasan mucho rato en un solo comando.

## TODO.md

TODO.md es la fuente de verdad: el panel no guarda ninguna copia. Lo lee en cada cambio (vigila el fichero cada segundo), así que lo que editéis DEV o tú aparece al momento.

Un ticket pedido desde la vista TODO queda enlazado a su tarea por el texto de su primera línea. Cuando ese ticket se cierra con `complete` y outcome `done`, Foreman marca la casilla (`- [ ]` → `- [x]`). Solo toca esa línea. Si no la encuentra porque alguien cambió su texto, no marca nada y lo apunta en el ticket. Un ticket fallido o cancelado no marca nada. El fichero se configura con `todoFile` en `foreman.json` (por defecto, `TODO.md` en la raíz).

## Salvaguardas

En `foreman.json`, apartado `limits`:

| Límite | Por defecto | Qué evita |
|---|---|---|
| `maxConcurrentRuns` | 1 | Que dos agentes editen el repo a la vez. Es el valor de partida: en la cabecera del panel puedes elegir 1, 2 o 3 tareas a la vez, y esa elección se guarda en Foreman y manda sobre este valor. |
| `maxDepth` | 3 | Cadenas largas de tickets (humano → A → B → C). |
| `maxOpenChildren` | 4 | Que un ticket abra subtickets sin parar. |
| `maxRunsPerTicket` | 5 | Bucles entre agentes. Al llegar al tope, el ticket vuelve a ti. Cuando respondes, el contador se pone a cero. |
| `maxReassigns` | 2 | Que un ticket vaya de agente en agente sin que nadie lo reconozca como suyo. Al llegar al tope, va a ti. |
| `maxRunsPerHour` | sin límite | Opcional, para limitar el consumo de la cuota de tu plan. Cuenta las ejecuciones que han empezado en los últimos 60 minutos. Al llegar al tope, el dispatcher espera a que salga la más antigua de esa hora, y el panel dice a qué hora sigue. |
| `maxBudgetPerRunUsd` | 3 | Freno para una ejecución desbocada (`--max-budget-usd`). |
| `runTimeoutMinutes` | 30 | Ejecuciones demasiado largas: se cortan al llegar al tope. |
| `resultGraceSeconds` | 20 | Que una ejecución que ya ha terminado siga ocupando su hueco. A veces Claude Code da su resultado pero no sale, porque espera a algo que su agente dejó en segundo plano (un bucle que no acaba, un servidor). Pasados estos segundos, Foreman la da por terminada y cierra también lo que dejó en marcha. |
| `stallMinutes` | 10 | Ejecuciones bloqueadas: si pasan tantos minutos sin dar ninguna señal (ni un paso, ni texto), se cortan. |
| `pauseAtQuotaPercent` | 90 | Agotar el plan. Cuando la ventana de 5 h o la semanal llega a ese %, el dispatcher no empieza ninguna ejecución hasta que esa ventana se reinicia; las que están en marcha terminan. El panel dice hasta cuándo. `null`: nunca. |
| `compactAtPercent` | 50 | Que un ticket largo llene el contexto: cada ejecución compacta su conversación al llegar a ese % de la ventana (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`). Importa porque los tickets retoman la misma sesión una y otra vez. `null` deja el valor por defecto de Claude Code. |
| `deployTimeoutMinutes` | 60 | Lo mismo que `runTimeoutMinutes`, para los deploys. |
| `maxSchedules` | 20 | Programaciones del autopilot, activas o en pausa, por proyecto. |
| `maxScheduledPerDay` | 24 | Tickets que abre el autopilot en un día (del proyecto), entre todas las programaciones. Lo que pase se salta y avisa en «Cosas que revisar». |
| `scheduleCatchUpHours` | 12 | Hasta cuánto tarde se abre todavía una ocurrencia perdida con Foreman parado o en pausa (`catch_up: "once"`). |
| `maxImagesPerMessage` | 10 | Imágenes que un agente adjunta a un mensaje, como mucho 20 (un carrusel de Instagram). |
| `maxTimeoutRetries` | 2 | Una ejecución cortada (por tiempo o por bloqueo) se reintenta sola, retomando su sesión para que el agente siga donde lo dejó. Solo si se corta más veces seguidas que este número, el ticket va a ti. Cuentan dentro de `maxRunsPerTicket`. |

**Permisos:** las ejecuciones usan `--permission-mode auto` y `--permission-prompts none`. Lo que necesitaría aprobación se deniega solo, porque nadie está mirando. `defaults.disallowedTools` bloquea `firebase deploy`, `git push` y `npm publish` para todos los agentes. La única excepción es un deploy que confirmas tú desde la pestaña Deploy (ver [Deploys](#deploys)).

**Cerrar un ticket** corta la ejecución que tenga en marcha; queda como `cancelled`.

El botón **Pausar** detiene el dispatcher: no empieza nada nuevo, pero lo que ya está en marcha termina.

**Seguridad del panel:** solo escucha en `127.0.0.1` y comprueba la cabecera `Host`, para evitar ataques de DNS rebinding. Las escrituras exigen la cabecera `X-Foreman`, que otra web no puede enviar sin una petición CORS previa que el panel nunca acepta.

**Coste:** las ejecuciones usan tu suscripción de Claude (no hay API key), así que no se pagan aparte, pero cuentan para los límites de uso del plan. El `total_cost_usd` que devuelve Claude Code es una estimación a precios de API. Foreman solo la usa como freno por ejecución, y el panel no la muestra.

## Agentes

Se definen en el `foreman.json` de cada proyecto: `id`, nombre, descripción (la que ven los demás agentes en `list_agents`), directorio de trabajo, `owns` (las rutas del repo que son suyas, para `who_owns`), `prompt` con el rol y, si hace falta, `model` (`opus`, `sonnet`, `haiku` o el id completo de un modelo; lo que elijas en la pestaña Agentes gana, y sin nada es Opus), `permissionMode`, `allowedTools`, `disallowedTools`, `mcpServers` y `canMessage` (a quién puede abrir tickets; por defecto, a todos).

**Otros servidores MCP** (`mcpServers`): las ejecuciones usan `--strict-mcp-config`, así que un agente solo tiene el servidor de Foreman; ni los MCP de usuario de Claude Code (`claude mcp list`) ni el `.mcp.json` del proyecto le llegan. Para darle otros, ponlos en `mcpServers` con la forma de `.mcp.json`: `{ "nombre": { "command": "…", "args": ["…"], "env": { … } } }`, o uno remoto con `{ "type": "http", "url": "…", "headers": { … } }`. Puede ir en `defaults` (para todos) y en cada agente: los del agente se suman a los de `defaults` y, con el mismo nombre, ganan. Sus herramientas (`mcp__<nombre>__*`) quedan permitidas, en los tickets y en el Chat; `disallowedTools` sigue mandando sobre ellas, así que puedes quitar una concreta (`"mcp__github__delete_repo"`). El nombre del servidor de Foreman (`foreman`, o `agent-bus` en un proyecto con `agent-bus.json`) no se puede usar. La pestaña Agentes enseña qué MCP extra tiene cada uno. Por ejemplo, para que solo `research` pueda hacer scraping:

```json
{ "id": "research", "name": "Investigación", "…": "…",
  "mcpServers": { "ScraplingServer": { "command": "/home/tú/.local/bin/scrapling", "args": ["mcp"] } } }
```

El servidor relee `foreman.json` en cuanto cambia: un agente nuevo empieza a coger sus tickets sin reiniciar, y lo mismo vale para `planners`, `limits` y `defaults`. `port`, `db`, `root` y `todoFile` solo se leen al arrancar. Si el fichero tiene un error, el servidor lo dice en su salida y sigue con la configuración anterior.

**Ojo con la memoria:** todos los agentes de un proyecto trabajan en su repo, así que comparten la memoria automática de Claude Code de ese proyecto, escrita a veces desde el punto de vista de otro agente. El protocolo de Foreman les dice que su rol es el que describe `foreman.json`.

## Usarlo desde una sesión interactiva

Cada proyecto registra el servidor en el `.mcp.json` de su raíz, con su configuración:

```json
{ "mcpServers": { "foreman": { "command": "/ruta/a/foreman/bin/foreman", "args": ["mcp", "--config", "/ruta/al/proyecto/foreman.json"] } } }
```

Cualquier sesión de Claude Code en ese repo lo ofrece después de aprobarlo (`/mcp`). Fuera del dispatcher no hay identidad en el entorno, así que cada herramienta pide `as` (el id del agente). Las ejecuciones del dispatcher usan `--strict-mcp-config` y cargan solo su propia copia, que ya trae la identidad.
