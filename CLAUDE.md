# Foreman

**Foreman** (antes «queue panel» o «agent bus»; renombrado el 2026-11-04): cola de tickets entre agentes de Claude Code, con panel web, dispatcher, chat con el orquestador, autopilot (tickets programados) e imágenes de los agentes. Un mismo proceso sirve varios proyectos. El panel es **Foreman Board** y los agentes, **Foreman Crew**. Nació como herramienta personal; ahora se prepara para GitHub, para que la use también un amigo de la persona.

La carpeta sigue siendo `/var/www/queue-panel`: no se renombra, porque los `.mcp.json` de los proyectos y el proceso en marcha apuntan aquí.

Hasta el 2026-11-01 vivía en `/var/www/tinysearch/tools/agent-bus`; se movió aquí para usarla también en otros proyectos (la copia vieja se borró el 2026-11-02). La conversación en la que se construyó continúa en esta carpeta.

## Dónde está cada cosa

- `src/`: servidor y lógica (TypeScript con type stripping de Node, sin build).
  - `bus.ts`: SQLite, reglas, programaciones e imágenes.
  - `dispatcher.ts`: lanza `claude -p` por ticket y contiene el protocolo que leen los agentes.
  - `chat.ts`: el chat con el primer planificador, en conversaciones (`chat_conversations`), cada una con su sesión; varias responden a la vez.
  - `advisors.ts`: los consejeros (Consejeros), agentes fuera del tablero con conversaciones guardadas; leen, escriben en las specs y proponen cosas al Chat (`advisor_proposals`: con permiso o, en modo «Libre», solas; ver `specs/consejeros-y-chat.md`). Sus tablas están en el `SCHEMA` de `bus.ts`.
  - `mcp.ts`: las herramientas `mcp__foreman__*` (`mcp__agent-bus__*` en los proyectos con `agent-bus.json`).
  - `schedule.ts`: fechas y zonas horarias del autopilot.
  - `loop.ts`: tipos y cuentas del presupuesto del loop (el resto del loop está en `bus.ts`).
  - `projects.ts`: registro de proyectos.
  - `buttons.ts`: los comandos (menú Comandos de la barra de arriba) que pone un planificador (`set_button`) y que se ejecutan al pulsarlos, una vez aprobados.
  - `setup.ts`: «Nuevo proyecto», el asistente que mira una carpeta, propone el equipo y crea el `foreman.json`.
  - `subagents.ts`: los subagentes que Foreman da a cada ejecución (`--agents`): revisor de tareas, verificador, explorador e investigador, más los del `foreman.json`.
  - `webguard.ts`: lo que protege a los consejeros de la *prompt injection* (`specs/consejeros-seguridad.md`): tachar secretos, leer webs sin tocar la red local, limpiarlas y revisarlas con Haiku sin herramientas. La marca de «ha mirado una máquina» está en `advisors.ts` y la hace cumplir `bin/foreman-guard`, un hook PreToolUse.
  - `machines.ts`: las máquinas de los operadores (agentes con una máquina por SSH; ver `specs/operadores-ssh.md`). Contiene la sesión que abre `serve` con el `ssh` del sistema (tmux, reconexión y contraseña con `bin/foreman-askpass`), la cola `machine_commands` por la que el MCP de un operador le pide comandos a `serve`, los modos y los secretos (`~/.config/foreman/secrets`). Los operadores entran en `config.agents` con `Bus.syncMachineAgents`.
  - `specs.ts`: las especificaciones (`.md` de las carpetas de `specs`) que enseña la pestaña Specs.
  - `server.ts`: HTTP y SSE, un handler por proyecto bajo `/p/<id>/`.
- `panel/`: Preact. esbuild lo compila al arrancar `serve` en `panel/dist/`.
  - `overview.tsx`: la pantalla de la raíz (`/`), con todos los proyectos; lee `/api/overview` cada 3 s.
  - `machines.tsx`: las máquinas en el panel: el botón redondo de la barra, el panel lateral que abre (`/m/<id>` al final de cualquier vista, con la lista de máquinas si hay más de una), la consola (xterm) y su tarjeta en Configuración.
  - `advisors.tsx`: la vista de un consejero (`#/advisor/<id>` abre la última conversación, `/c/<n>` una concreta y `/nueva` una nueva; `/d/<ruta>` abre al lado uno de sus documentos, que `advisors.ts` apunta en `advisor_documents` cuando los escribe), su pestaña con el peón y su tarjeta en Configuración.
- `docs/contract.md`: el contrato común para los agentes. Cada proyecto añade lo suyo en su guía (`guide` en su `foreman.json`).
- `specs/`: diseños registrados (autopilot e imágenes, pedido por Instabuilder; el loop; instalar y crear proyectos desde el panel).
- `test/`: `node --test` con un `claude` simulado (`test/fake-claude.mjs`) y un `ssh` simulado (`test/fake-ssh.py`, que hace de máquina este mismo ordenador con un pseudo-terminal).

## Proyectos que lo usan

Los dos son de antes del nombre: siguen con `agent-bus.json`, `.agent-bus/`, `bin/agent-bus` en su `.mcp.json` y herramientas `mcp__agent-bus__*`. Foreman los trata igual que siempre (ver *Proyectos de antes del nombre* en `docs/guia.md`). No hay que migrarlos ni tocar sus ficheros.

- **Tinysearch:** `/var/www/tinysearch/agent-bus.json`, con su guía en `docs/agent-bus.md` y sus datos en `/var/www/tinysearch/.agent-bus/`. Su `.mcp.json` apunta aquí.
- **Instabuilder:** `/var/www/instabuilder/agent-bus.json`, registrado en `~/.config/agent-bus/projects.json`. Su director pidió el autopilot y las imágenes.

## Trabajar aquí

- **Node 22.18 o superior.** El del sistema es viejo; `bin/foreman` busca uno en nvm, por ejemplo `/home/mmoreram/.nvm/versions/node/v22.23.3/bin`.
- **Tests:** `bin/foreman test`, y para los tipos `npx tsc -p tsconfig.json` (con Node 22 en el `PATH`).
- **Probar el panel:** con un `foreman.json` de prueba en el scratchpad, otro `port`, `--no-dispatch` y `FOREMAN_PROJECTS` apuntando a un fichero vacío, para no tocar el Foreman de verdad (que corre en el 4477). Mejor desde una copia del repo en el scratchpad: `serve` recompila `panel/dist/`, y el servidor de verdad lo sirve desde el disco, así que probar desde aquí cambia el panel que está usando la persona. Para verlo en el navegador: playwright-core de `/var/www/tinysearch/node_modules` con `/usr/bin/google-chrome`. Ojo: `--no-dispatch` no para el Chat; si la prueba le escribe (un mensaje, un formulario, una tarea del Chat), lanza un `claude` de verdad. Pon `"claudeBin"` del `foreman.json` de prueba apuntando a `test/fake-claude.mjs`.
- **El Foreman de verdad lo arranca la persona:**
  ```bash
  /var/www/queue-panel/bin/foreman serve
  ```
  Sin `--config` sirve los proyectos registrados (Tinysearch primero, en el 4477). El comando viejo, `bin/agent-bus serve --config /var/www/tinysearch/agent-bus.json`, sigue valiendo.
  Nunca lo pares ni lo reinicies tú. Se reinicia desde el panel (Configuración → Reiniciar Foreman): `bin/foreman serve` lo vuelve a arrancar al salir con 75, y al arrancar retoma lo cortado (`recoverOrphanRuns`, `chat.resume`, `advisors.resume`).
- **Un cambio en el esquema** se hace con una migración en `Bus.migrate()`: las bases de datos de los proyectos son reales.

## Cómo trabaja la persona conmigo

- Habla en español. El texto del panel y de los agentes, en español.
- Nunca desplegar, publicar ni hacer `git push`. Commits solo si los pide. Esta carpeta todavía no es un repo git; se subirá a GitHub como «foreman».
- Usa Claude con suscripción, sin API key: las ejecuciones de los agentes gastan cuota del plan, no dinero. No mostrar costes en euros ni en dólares.
- El diseño de Foreman Board es mío (es mi herramienta), pero no el de los productos de los proyectos.
- Prefiere que decida yo cuando la decisión es técnica. Antes de algo irreversible o que afecte a lo que está en marcha, pregunta.

## Pendiente

- Preguntas abiertas sin responder:
  - La vista Actividad: ¿convertirla en un diario por días o quitarla?
  - Orquestador como servicio en Firebase (cada usuario con su suscripción, los agentes conectados con una clave): ¿empezar por el modelo de datos de Firestore y la API?
