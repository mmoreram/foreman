# Foreman

**Foreman**: cola de tickets entre agentes de Claude Code, con panel web, dispatcher, chat con el orquestador, consejeros, máquinas por SSH con su operador, autopilot (tickets programados) e imágenes de los agentes. Un mismo proceso sirve varios proyectos. El panel es **Foreman Board** y los agentes, **Foreman Crew**. Antes se llamaba «agent bus»: los proyectos de entonces (con `agent-bus.json`) tienen que seguir funcionando sin tocarlos (ver *Proyectos de antes del nombre* en `docs/guia.md`).

Lo personal de cada uno (rutas, proyectos propios, cómo trabaja) va en un `CLAUDE.local.md`, que no se sube al repo.

## Dónde está cada cosa

- `src/`: servidor y lógica (TypeScript con type stripping de Node, sin build).
  - `bus.ts`: SQLite, reglas, programaciones e imágenes.
  - `dispatcher.ts`: lanza `claude -p` por ticket y contiene el protocolo que leen los agentes.
  - `chat.ts`: el chat con el primer planificador, en conversaciones (`chat_conversations`), cada una con su sesión; varias responden a la vez.
  - `actions.ts`: las Acciones: la lista fija (`ACTIONS`, cada una con su prompt y sus herramientas, siempre con Opus) y sus ejecuciones, con su registro (`action_runs`). Las que escriben en el repo esperan a los agentes y paran el dispatcher (`holdFor`) mientras duran. Ver `specs/acciones.md`.
  - `advisors.ts`: los consejeros (Consejeros), agentes fuera del tablero con conversaciones guardadas; leen, escriben en las specs y proponen cosas al Chat (`advisor_proposals`: con permiso o, en modo «Libre», solas; ver `specs/consejeros-y-chat.md`). Sus tablas están en el `SCHEMA` de `bus.ts`.
  - `mcp.ts`: las herramientas `mcp__foreman__*` (`mcp__agent-bus__*` en los proyectos con `agent-bus.json`).
  - `schedule.ts`: fechas y zonas horarias del autopilot.
  - `usage.ts`: el uso de tokens de cada llamada a Claude y lo que costaría por API (`specs/uso.md`): `UsageMeter`, que lee el `stream-json` de cada llamada; `UsageStore` (`token_usage`, con la resta por sesión de `token_sessions` y la reconstrucción desde los logs); los precios de `prices.json`, en la carpeta de Foreman, y los resúmenes. Todo sitio que lance `claude -p` le pasa sus eventos y guarda al cerrar.
  - `loop.ts`: tipos y cuentas del presupuesto del loop y de su objetivo medible (el resto del loop está en `bus.ts`; la medida la pasa `serve`).
  - `projects.ts`: registro de proyectos.
  - `buttons.ts`: los comandos (menú Comandos de la barra de arriba) que pone un planificador (`set_button`) y que se ejecutan al pulsarlos, una vez aprobados.
  - `setup.ts`: «Nuevo proyecto», el asistente que mira una carpeta, propone el equipo y crea el `foreman.json`.
  - `settings.ts`: lo que el panel cambia del `foreman.json` (servidores MCP, agentes), comprobando el fichero entero antes de escribir.
  - `subagents.ts`: los subagentes que Foreman da a cada ejecución (`--agents`): revisor de tareas, verificador, explorador e investigador, más los del `foreman.json`.
  - `brains.ts`: los Cerebros (`specs/cerebros.md`): conocimiento global (webs, documentos, carpetas) en `~/.config/foreman/brains/`, que se monta en proyectos. El almacén con su índice FTS5, la lectura de fuentes (`BrainReader`, en `serve`, que revisa lo de fuera con `webguard`) y la nota para los prompts (`brainsNote`). Las herramientas `brain_*` están en `mcp.ts`.
  - `webguard.ts`: lo que protege a los consejeros de la *prompt injection* (`specs/consejeros-seguridad.md`): tachar secretos, leer webs sin tocar la red local, limpiarlas y revisarlas con Haiku sin herramientas. La marca de «ha mirado una máquina» está en `advisors.ts` y la hace cumplir `bin/foreman-guard`, un hook PreToolUse.
  - `machines.ts`: las máquinas de los operadores (agentes con una máquina por SSH; ver `specs/operadores-ssh.md`). Contiene la sesión que abre `serve` con el `ssh` del sistema (tmux, reconexión, Acceso, y contraseña o frase de paso con `bin/foreman-askpass`), la cola `machine_commands` por la que el MCP de un operador le pide comandos a `serve`, los modos y los secretos (`~/.config/foreman/secrets`). Los operadores entran en `config.agents` con `Bus.syncMachineAgents`.
  - `checks.ts`: las comprobaciones (`checks` del `foreman.json`) que Foreman pasa al cerrar como hecho un ticket que ha tocado ficheros (`specs/comprobaciones.md`). Las lecciones que deja un ticket complicado están en `bus.ts` (`specs/lecciones.md`).
  - `browser.ts`: el navegador de Foreman, un Chrome sin ventana por el protocolo DevTools, sin dependencias; la herramienta `browse` de los agentes con `browser: true` (`specs/qa.md`).
  - `ghosts.ts`: los Fantasmas, usuarios simulados que prueban el producto con un navegador sin ver el código (`specs/fantasmas.md`): la tanda (preparar con Opus, el borrador, lanzar con su copia aislada del producto, el informe y las acciones que van al Chat), las herramientas del fantasma (`ghostTools`, su MCP con `FOREMAN_GHOST_RUN`) y sus tablas (`ghost_studies`, `ghost_runs`, `ghost_steps`, en el `SCHEMA` de `bus.ts`). `ghost-browser.ts`: su navegador, un Chrome que dura toda la visita y actúa paso a paso (el de `browser.ts` es de una llamada).
  - `lan.ts`: la Red local, lecturas de la red de este ordenador para los consejeros y agentes que la tienen (`lan_*`: ping, buscar aparatos, puertos, nombres, la página de uno), solo a redes privadas (`specs/red-local.md`).
  - `catalog.ts`: el catálogo de agentes (QA, revisor, SEO…) que se copian a un proyecto (`specs/catalogo.md`).
  - `recipes.ts`: las recetas, cadenas de tickets con parámetros, de Foreman o del proyecto, que se lanzan desde el panel, el Chat o el autopilot (`specs/recetas.md`).
  - `specs.ts`: las especificaciones (`.md` de las carpetas de `specs`) que enseña la pestaña Specs.
  - `server.ts`: HTTP y SSE, un handler por proyecto bajo `/p/<id>/`.
- `panel/`: Preact. esbuild lo compila al arrancar `serve` en `panel/dist/`.
  - El diseño del panel está en `specs/panel.md`: la forma (barra lateral, barra de arriba, franja en directo, paleta Ctrl+K), las cuatro vistas de tickets, los tokens y los estándares. Quien toque el panel lo sigue.
  - `shell.tsx`: el marco común a la raíz y a los proyectos: `Sidebar`, `TopBar` con el ritmo (pasos/min), `Dock` (la franja en directo), `Palette` e iconos.
  - `usage.tsx`: Uso de la IA, la de un proyecto y la de todos (`#/uso` en la raíz, con los precios por modelo).
  - `views.tsx`: las vistas de tickets (Tarjetas, Lista, Carriles, Mapa) y la tarjeta.
  - `styles/`: los estilos, dentro del bundle (`dist/app.css`). `theme.css` tiene los tokens y el marco; `base.css`, los componentes de antes, que leen los tokens por sus nombres viejos. `panel/fonts/`: las tipografías, que sirve `server.ts`. `panel/style.css` ya no se usa (se borra tras el primer reinicio con el panel nuevo).
  - `shared.tsx`: tipos y piezas comunes, entre ellas `useTheme` (oscuro por defecto) y `SidePanel`, el único panel lateral: los de configuración (`config`) oscurecen el fondo, bloquean el scroll y solo se cierran con × o Esc. Cada cosa se configura en un solo panel, se abra desde donde se abra.
  - `settings.tsx`: Configuración, una ventana flotante sobre la última vista (`#/settings/<sección>`) con la sección en medio y el menú a la derecha (`SETTINGS_SECTIONS`). Cada sección es una de las tarjetas de configuración.
  - `overview.tsx`: la raíz (`/`), lo de todos los proyectos, con el mismo marco que un proyecto: Inicio (`#/`, con la caja que abre una conversación en el Chat de un proyecto y una tarjeta por sección), Proyectos (`#/proyectos`, la vista de pared con los carriles) y Cerebros; lee `/api/overview` cada 3 s.
  - `brains.tsx`: los Cerebros en el panel: la lista y cada cerebro (`#/cerebros/<id>`) en la raíz, y `BrainsCard`, la tarjeta de Configuración que los monta. Hablan siempre con la API de la raíz (`/api/brains`).
  - `machines.tsx`: las máquinas en el panel: el panel que abre cada máquina de la barra lateral (`/m/<id>` al final de cualquier vista, con la lista de máquinas si hay más de una), la consola (xterm), `MachineEditor` (su configuración, con Acceso) y su tarjeta en Configuración.
  - `ghosts.tsx`: la pestaña Fantasmas (`#/ghosts/f/<tanda>`, y `.<fantasma>` para abrir uno al lado), con sus estilos en `styles/ghosts.css`.
  - `autonomy.tsx`: la pestaña Recetas, el catálogo de agentes (desde Agentes) y las tarjetas de Lecciones y Comprobaciones de Configuración.
  - `advisors.tsx`: la vista de un consejero (`#/advisor/<id>` abre la última conversación, `/c/<n>` una concreta y `/nueva` una nueva; `/d/<ruta>` abre al lado uno de sus documentos, que `advisors.ts` apunta en `advisor_documents` cuando los escribe), `AdvisorEditor` y su tarjeta en Configuración.
- `docs/guia.md`: la guía completa, en español. `docs/contract.md`: el contrato común para los agentes; cada proyecto añade lo suyo en su guía (`guide` en su `foreman.json`).
- `specs/`: diseños registrados (el panel, el uso de la IA, autopilot e imágenes, el loop con su objetivo medible, instalar y crear proyectos desde el panel, operadores, consejeros, acciones, cerebros, comprobaciones, lecciones, catálogo, QA, recetas, fantasmas y red local).
- `test/`: `node --test` con un `claude` simulado (`test/fake-claude.mjs`) y un `ssh` simulado (`test/fake-ssh.py`, que hace de máquina este mismo ordenador con un pseudo-terminal).

## Trabajar aquí

- **Node 22.18 o superior.** `bin/foreman` busca uno en nvm si el del sistema es viejo.
- **Tests:** `bin/foreman test`, y para los tipos `npx tsc -p tsconfig.json` (con Node 22 en el `PATH`).
- **Probar el panel:** con un `foreman.json` de prueba en otra carpeta, otro `port`, `--no-dispatch` y `FOREMAN_PROJECTS` apuntando a un fichero vacío, para no tocar el Foreman que esté en marcha. Mejor desde una copia del repo: `serve` recompila `panel/dist/`, y un Foreman en marcha lo sirve desde el disco, así que probar desde esta carpeta cambia el panel que se está usando. `index.html` y `panel/fonts/` también se leen del disco en cada petición. Ojo: `--no-dispatch` no para el Chat; si la prueba le escribe (un mensaje, un formulario, una tarea del Chat), lanza un `claude` de verdad. Pon `"claudeBin"` del `foreman.json` de prueba apuntando a `test/fake-claude.mjs`. Para las máquinas, `FOREMAN_SSH_BIN=test/fake-ssh.py`.
- **Un Foreman en marcha no se para desde aquí.** Se reinicia desde el panel (Configuración → Reiniciar Foreman): `bin/foreman serve` lo vuelve a arrancar al salir con 75, y al arrancar retoma lo cortado (`recoverOrphanRuns`, `chat.resume`, `advisors.resume`).
- **Un cambio en el esquema** se hace con una migración en `Bus.migrate()`: las bases de datos de los proyectos son reales.
- **El texto del panel y de los agentes, en español.** Los comentarios del código, en inglés.
