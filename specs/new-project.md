# Especificación: instalar Foreman y crear proyectos desde el panel

Estado: **diseño aprobado el 2026-11-04**. Pedido por la persona para que un amigo que ya usa Claude Code pueda clonar el repo, arrancarlo y montar sus propios proyectos sin escribir `foreman.json` a mano.

## 1. Instalar

```bash
git clone <repo> && cd <repo>
bin/foreman setup    # comprueba Node 22.18+ y claude, instala las dependencias y compila el panel
bin/foreman serve    # abre el panel en http://localhost:4477
```

- `setup` comprueba la versión de Node (el lanzador ya busca uno válido en el `PATH` y en nvm), que `claude` esté instalado y responda, instala con el `npm` de ese Node (`npm ci`) y compila el panel. Si algo falta, dice qué y cómo arreglarlo, y no sigue.
- `serve` arranca **sin ningún proyecto**: el panel lleva a «Nuevo proyecto». El puerto es `--port`, o `FOREMAN_PORT`, o el `port` del primer proyecto, o 4477.
- Si faltan las dependencias, `serve` lo dice y manda a `setup` en vez de dar un error de import.

## 2. Nuevo proyecto

En `/new/` (también desde el selector de proyectos, «＋ Nuevo proyecto»):

1. **La carpeta.** La persona escribe una ruta (se admite `~`). Foreman la mira sin tocar nada:
   - no existe, o está vacía: proyecto nuevo;
   - tiene ficheros: proyecto existente (enseña lo que reconoce: git, README, `package.json`, `CLAUDE.md`…);
   - tiene `foreman.json`: ya usa Foreman, y se ofrece **añadirlo tal cual** (valida la configuración y lo registra);
   - ya está registrado: lo dice y enlaza a su panel.
2. **La conversación.** Con un asistente: `claude -p` con la suscripción de la persona, sesión que se retoma (recuerda lo hablado), en esa carpeta si existe. Solo puede **leer** (`Read`, `Glob`, `Grep`), sin MCP ni más herramientas. Si hay código, lo lee y resume lo que cree que es el proyecto; si no, pregunta qué se quiere construir. Pregunta de una en una hasta entender el objetivo y propone el equipo.
3. **La propuesta.** El asistente la escribe en un bloque ` ```foreman-propuesta ` con JSON: `name`, `summary`, `planners`, `agents` (con `id`, `name`, `description`, `prompt` y, si hace falta, `owns` y `canMessage`) y `guide` (Markdown: la guía del proyecto para sus agentes). El servidor la saca del mensaje, la valida como un `foreman.json` y la enseña al lado del chat. Si no es válida, se lo devuelve al asistente para que la corrija (una vez por respuesta). La persona la retoca hablando.
4. **Crear.** Con la propuesta válida, «Crear el proyecto»:
   - crea la carpeta si no existe;
   - escribe `foreman.json` y la guía en `docs/foreman.md` (no sobrescribe nada: si ya existe alguno, se para y lo dice);
   - crea `.foreman/` con un `.gitignore` propio (`*`), para no tocar el `.gitignore` del proyecto;
   - lo registra y lo abre en el servidor que ya está corriendo, sin reiniciar, y lleva a su panel.

**Lo que el asistente no hace:** escribir código, `git init`, instalar nada ni tocar ficheros. Solo lee y propone; lo único que se escribe es lo del paso 4, cuando la persona lo pide.

**Lo que fija Foreman**, diga lo que diga la propuesta: `defaults.permissionMode` `auto`, `defaults.disallowedTools` con `git push` y `npm publish`, `timezone` la del sistema. El primer planificador es el del chat y el del loop.

## 3. Datos

- La conversación de alta vive junto al registro (`~/.config/foreman/`, o la carpeta de `FOREMAN_PROJECTS`): `setup.json` con la carpeta, los mensajes, la sesión y la propuesta. Hay una a la vez; «Empezar de nuevo» la descarta. Sobrevive a reiniciar Foreman.
- Los registros de cada respuesta, en `setup-logs/`.

## 4. Decisiones del constructor

- Una conversación de alta a la vez: es una herramienta personal.
- El asistente usa el modelo por defecto de Claude Code y `runTimeoutMinutes` (30) como tiempo máximo por respuesta.
- La propuesta va en un bloque de texto, no en una herramienta MCP: no hace falta otro servidor y se puede leer en el registro.
