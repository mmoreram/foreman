# Recetas

Estado: implementado el 2026-11-12.

## Qué son

Una cadena de tickets que el proyecto hace una y otra vez (preparar una versión, dar de alta un cliente, una auditoría SEO), con huecos para rellenar. Al lanzarla se abren todos sus tickets a la vez, cada uno esperando a los que necesita, así que en el tablero se ve la cadena entera y el dispatcher empieza cada paso cuando le toca.

## Decisiones

- **Por pasos con `after`:** cada paso es un ticket normal. Por defecto espera al anterior; con `after` dice a cuáles (`[]` empieza a la vez que el primero). Se apoya en el `after` de `create_ticket`, que ya existía.
- **Quién hace cada paso** se resuelve al lanzarla: un id de agente, un rol del [catálogo](catalogo.md) («qa»: el agente del proyecto que venga de ese rol) o `@planner` (el primer planificador). Al lanzarla desde el panel se puede cambiar; si nadie del equipo hace un paso, hay que elegir a quién, o no se lanza nada.
- **Parámetros** con `{{id}}` en el título, el porqué, el contexto, los criterios y los límites. Los obligatorios se piden; los opcionales sin valor quedan «(sin indicar)».
- **Todo o nada:** se abren en una transacción.
- **Foreman trae tres** (revisar y probar un cambio, auditoría SEO, preparar una versión). **El proyecto guarda las suyas** en su base de datos: se crean desde el Chat («guarda esto como receta») con `save_recipe`. Una del proyecto con el id de una de Foreman la sustituye; las de Foreman no se borran.
- **En el autopilot:** una programación puede lanzar una receta en vez de abrir un ticket (`recipe` y `recipe_params` en `schedule_ticket`). Todos sus tickets llevan la programación; el último es el que mira «no abrir si el anterior sigue abierto».
- **Solo planificadores** (el Chat entre ellos) las listan, lanzan, guardan y borran con herramientas. La persona, desde el panel.

## Herramientas (planificadores)

| Herramienta | Qué hace |
|---|---|
| `list_recipes` | Las recetas, con sus parámetros y quién hace cada paso aquí. |
| `run_recipe` | `id`, `params`, `assign?`: abre sus tickets de parte del planificador. |
| `save_recipe` | `name`, `description`, `params`, `steps` (`key`, `agent`, `title`, `why`, `context?`, `done_when?`, `limits?`, `after?`). |
| `delete_recipe` | `id`. |

## Datos

- `recipes`: `id`, `body` (JSON), `created_by`, fechas.
- `recipe_runs`: cada lanzamiento, con sus parámetros y sus tickets.
- Columna nueva en `tickets`: `recipe_run`.
- En la plantilla de una programación: `recipe` (`{ id, params }`).

## El panel

Pestaña **Recetas** (en «Más»): una tarjeta por receta con sus pasos, quién los hace y en qué orden («empieza», «a la vez», «después del 1 y del 2»), y **Lanzar**, que pide los parámetros y quién hace cada paso. Debajo, las lanzadas, con el estado de sus tickets.

## Código

`src/recipes.ts` (`RecipeStore`, `BUILTIN_RECIPES`, `checkRecipe`), las herramientas en `src/mcp.ts` y `openScheduledRecipe` en `src/bus.ts`. Tests en `test/recipes.test.ts`.
