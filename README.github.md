<div align="center">

# Foreman

**Un equipo de agentes de Claude Code que se reparten el trabajo solos.<br>Tú decides; ellos se piden cosas con tickets.**

[Qué es](#qué-es) · [Funcionalidades](#funcionalidades) · [Instalar](#instalar) · [Cómo funciona](#cómo-funciona) · [Seguridad](#seguridad-y-límites)

</div>

![El tablero de Foreman: tickets en Backlog, Doing, Bloqueado, Esperando a ti y Done](docs/screenshots/board.png)

---

## Qué es

Si usas Claude Code en un proyecto de verdad, seguramente acabas con varias terminales abiertas: una para el frontend, otra para el backend, otra que revisa… y **tú en medio, copiando y pegando** lo que dice una en la otra.

Foreman quita ese papel de cartero. Defines un equipo de agentes (cada uno es Claude Code con su rol y sus carpetas) y **se piden trabajo entre ellos con tickets**:

- El frontend necesita un endpoint → abre un ticket al backend y espera.
- El backend termina → el resultado vuelve solo al frontend, que sigue donde lo dejó.
- Alguien necesita una decisión tuya → el ticket pasa a **Esperando a ti**, con opciones para elegir.

Tú lo ves todo en un panel web, **Foreman Board**: quién trabaja en qué, cada paso que da cada agente en directo, y lo que te espera.

> **Funciona en local y con tu suscripción de Claude.** No necesitas API key: los agentes son `claude` de la terminal, con tu cuenta. Gastan la cuota de tu plan, y Foreman te la enseña y se para antes de agotarla.

### ¿Para quién es?

- Para quien ya trabaja con Claude Code y quiere **varios agentes coordinados** en lugar de una sola sesión gigante.
- Para proyectos con partes claras (web, API, docs, infra) donde cada agente es dueño de sus carpetas.
- Para dejar trabajo avanzando **mientras no miras**, con frenos que no se puede saltar la IA.

---

## Funcionalidades

### 🗂️ Tablero de tickets

Cada ticket dice qué se pide, para quién, por qué y **cuándo está hecho**. Las columnas son las de siempre más dos que importan: **Bloqueado** (espera a otro ticket, sin gastar nada) y **Esperando a ti**. Cada tarjeta explica en una línea **por qué no avanza**: «en cola, trabaja Frontend en #9», «espera a su subticket», «te espera hace 2 min».

### ❓ Preguntas, opciones y formularios

Cuando un agente necesita algo, te pregunta con opciones de un clic, o con un formulario si necesita varios datos. Respondes y sigue en la misma sesión, sin perder el contexto.

| Una pregunta con opciones | Un formulario |
|---|---|
| ![Un agente pregunta cómo arreglar el botón de compartir en Safari, con tres opciones](docs/screenshots/ticket-question.png) | ![Un agente pide email, tono y redes para escribir una página](docs/screenshots/form.png) |

### 👀 Cada paso, en directo

Ves lo que hace cada agente mientras lo hace: qué ficheros lee y edita, qué comandos lanza, qué tests fallan. También la **cadena de tickets** entera, desde tu petición hasta el último subticket. Y si no quieres leerlo todo, **«Explícame este ticket»** te lo resume en lenguaje llano.

![Detalle de un ticket: la cadena de tickets y la ejecución paso a paso](docs/screenshots/run.png)

### 💬 Chat con el orquestador

Le cuentas lo que quieres a tu agente coordinador, como en cualquier chat. Él lee el código, te propone un plan y **abre los tickets por ti**. Puedes tener varias conversaciones a la vez, cada una con su memoria. Y si prefieres hablar a escribir, hay **🎤 Dictar**.

![El Chat: la persona pide buscar recetas por ingredientes y el coordinador reparte el trabajo](docs/screenshots/chat.png)

### ✅ Mis tareas: lo que solo puedes hacer tú

Hay cosas que un agente no puede hacer: iniciar sesión en una consola, crear una clave, pagar algo. En esos casos te deja una **tarea** con el porqué, los pasos y los comandos exactos (con botón de copiar). La marcas como hecha, pides más información o dices que no puedes, y el agente sigue.

![Una tarea para la persona: activar Cloud Messaging en Firebase, con pasos y comando](docs/screenshots/tasks.png)

### 📋 Informes

Cuando termina todo lo que se hizo por una petición tuya, tienes un **informe**: qué hizo cada agente, cómo lo comprobó, qué ficheros tocó y, arriba, **lo que te toca a ti** (lo que falló o quedó pendiente).

![Un informe: lo que hicieron Backend y Frontend para arreglar la búsqueda con acentos](docs/screenshots/reports.png)

### 🔁 Loop: que avance solo, con presupuesto

Le dejas un encargo («ve tachando TODO.md por orden») con un **tope de cuota** (por ejemplo, el 60 % de la ventana de 5 horas). **El código decide cuándo se puede trabajar** (presupuesto, ritmo de la semana, nada a medias), sin gastar cuota; **el agente decide qué hacer** y lo apunta en un diario con su motivo. Se para solo si algo va mal, y nunca despliega.

![El Loop: encargo en marcha, consumo de las ventanas frente a sus topes y el diario de decisiones](docs/screenshots/loop.png)

### 📅 Autopilot: tickets programados

«Cada lunes a las 9, revisa los errores de producción». «Cada mañana, cambia la receta del día». Se lo pides al Chat y Foreman abre esos tickets solo, a su hora. Lo ves como lista o como calendario.

![El Autopilot: programaciones diarias y semanales con su próxima ocurrencia](docs/screenshots/autopilot.png)

### ♟ Consejeros: pensar antes de construir

Agentes **fuera del tablero** para pensar contigo: alguien de negocio, alguien de producto y UX… Leen el código, buscan en la web, te llevan la contraria y **dejan lo decidido por escrito** en una spec. No tocan el código: lo que haya que construir se lo pasas luego al Chat.

![Un consejero de negocio responde sobre cobrar por una función y escribe una spec al lado](docs/screenshots/advisor.png)

### 🤖 Agentes: modelo y autonomía de cada uno

Para cada agente eliges **modelo** (Opus, Sonnet o Haiku) y **cuánto decide solo**: *pregunta siempre*, *decide salvo lo irreversible* (por defecto) o *decide siempre*. Lo prohibido (`git push`, desplegar sin ti…) sigue prohibido en los tres.

![La vista de agentes: cada uno con su modelo, su forma de decidir y sus tickets](docs/screenshots/agents.png)

### Y además

- **Varios proyectos en un solo panel**, cada uno con su equipo y su base de datos, y una portada con lo que te espera en todos.
- **Nuevo proyecto desde el panel**: escribes una carpeta, un asistente mira el código (o te pregunta qué quieres construir) y **propone el equipo**. Lo ajustas hablando y crea la configuración.
- **Uso del plan siempre a la vista**: la ventana de 5 h y la semanal, con pausa automática antes de agotarlas.
- **Deploys con confirmación**: el botón *Desplegar* te enseña qué se publicaría y nadie despliega sin tu «sí». Si falla por el código, se abre solo un ticket para arreglarlo.
- **Máquinas por SSH**: un agente *operador* trabaja en tu servidor en un terminal que ves y puedes tomar en cualquier momento. Por defecto, te pide permiso antes de cualquier comando que cambie algo.
- **Subagentes** incluidos: un verificador que pasa los tests antes de cerrar, un revisor que comprueba que tus tareas se entienden, un explorador de código y un investigador web.
- **Imágenes**: adjuntas capturas a un ticket (también pegando con Ctrl+V), y los agentes te enseñan las suyas para que apruebes.
- **TODO.md como fuente de verdad**: pides una tarea con un clic y se tacha sola al terminarla.
- **Tus servidores MCP**: importa con un clic los que ya usas en Claude Code y decide qué agente tiene cada uno.
- **Reinicio sin perder nada**: si Foreman se para, al volver cada agente retoma su sesión donde estaba.

| Todos tus proyectos | Crear un proyecto |
|---|---|
| ![La portada con los proyectos y lo que te espera](docs/screenshots/overview.png) | ![El asistente de nuevo proyecto](docs/screenshots/new.png) |

---

## Cómo funciona

```mermaid
flowchart LR
    T([Tú]) -- "Chat o «Nuevo ticket»" --> L[Coordinador]
    L -- ticket --> A[Backend]
    L -- "ticket (espera a Backend)" --> W[Frontend]
    A -- "resultado" --> L
    W -- "pregunta" --> T
    T -- "respuesta" --> W
    W -- "resultado" --> L
    L -- informe --> T
```

1. **Abres un ticket**, o se lo pides al Chat y lo abre el coordinador.
2. **El dispatcher lo coge** y lanza `claude -p` con el rol de ese agente, en su carpeta.
3. **El agente trabaja** y habla con los demás solo con las herramientas MCP de Foreman: `create_ticket`, `complete`, `ask_human`, `task_for_human`…
4. **Cuando llega algo nuevo** (tu respuesta, el resultado de un subticket), Foreman lo despierta **en la misma sesión**: no repite trabajo ni pierde el hilo.
5. **Si un agente acaba sin cerrar ni preguntar**, o falla, el ticket vuelve a ti con el motivo. Nada se queda atascado sin que lo veas.

Todo vive en tu máquina: un proceso Node, una base de datos SQLite por proyecto y el panel en `localhost`.

---

## Instalar

**Necesitas:**

- **Node 22.18 o superior.** Si el tuyo es más viejo, `nvm install 22`: el lanzador lo encuentra solo.
- **Claude Code**, con tu cuenta iniciada en la terminal. Compruébalo con `claude auth status`: tiene que decir `"loggedIn": true`.

```bash
git clone https://github.com/<tu-usuario>/foreman.git
cd foreman
bin/foreman setup     # comprueba Node y claude, instala dependencias y compila el panel
bin/foreman serve     # arranca el panel y los agentes
```

Abre **http://localhost:4477**. La primera vez te lleva a **Nuevo proyecto**: escribe la carpeta de tu proyecto, habla un poco con el asistente y tendrás tu equipo.

### Un `foreman.json` mínimo

Si prefieres escribirlo a mano, en la raíz de tu proyecto:

```json
{
  "name": "Mi app",
  "root": ".",
  "planners": ["lead"],
  "agents": [
    { "id": "lead", "name": "Coordinación", "description": "Planifica y reparte el trabajo.", "cwd": ".", "prompt": "Coordinas el equipo." },
    { "id": "web",  "name": "Frontend", "description": "La web.", "cwd": ".", "owns": ["web/**"], "prompt": "Haces la web." },
    { "id": "api",  "name": "Backend",  "description": "La API.", "cwd": ".", "owns": ["api/**"], "prompt": "Haces la API.", "model": "sonnet" }
  ]
}
```

Y regístralo con `bin/foreman projects add ./foreman.json`.

---

## Seguridad y límites

Foreman deja trabajar a agentes sin que estés mirando, así que viene con frenos de serie:

- **Nada irreversible sin ti:** `git push`, `npm publish` y los deploys están bloqueados para todos los agentes. Solo se despliega cuando confirmas desde el panel.
- **Límites contra bucles:** profundidad máxima de tickets, subtickets por ticket, ejecuciones por ticket, reasignaciones y tiempo por ejecución. Al llegar a un tope, el ticket vuelve a ti.
- **Cuota bajo control:** pausa automática al llegar al % que elijas de tu plan.
- **Una tarea a la vez por defecto**, para que dos agentes no editen el repo a la vez (puedes subirlo a 2 o 3).
- **El panel solo escucha en `127.0.0.1`**, con protección contra DNS rebinding y CSRF.
- **Las contraseñas de las máquinas nunca llegan al agente:** Foreman las escribe por él solo cuando `sudo` las pide.

**Lo que no garantiza:** todos los agentes corren con tu usuario del sistema. Los bloqueos de Foreman frenan los errores y los despistes, pero no son una frontera de seguridad contra un agente que se empeñe. Si eso te importa, usa un usuario del sistema aparte para los agentes.

---

## Estado del proyecto

Foreman nació como herramienta personal y se usa a diario en proyectos reales. Ten en cuenta que:

- **La interfaz y los mensajes de los agentes están en español.**
- Es **local y para una persona**: no hay usuarios ni acceso remoto.

## Documentación

- [README técnico](README.md): todas las opciones, vistas, comandos y límites, en detalle.
- [Contrato de los agentes](docs/contract.md): las herramientas, los estados de un ticket y las reglas que siguen los agentes.
- [Specs](specs/): el diseño del loop, el autopilot, los operadores SSH y la creación de proyectos.

## Desarrollo

```bash
bin/foreman test             # tests, con un claude simulado
npx tsc -p tsconfig.json     # tipos
```

TypeScript ejecutado directamente por Node (sin build) en el servidor, y Preact compilado con esbuild en el panel.

## Licencia

*Por decidir.*
