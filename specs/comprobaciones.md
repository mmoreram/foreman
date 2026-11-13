# Comprobaciones

Estado: implementado el 2026-11-12.

## Qué son

Comandos que el proyecto declara en su `foreman.json` (los tests, el typecheck, el lint) y que **Foreman pasa él mismo** cuando un agente cierra como hecho un ticket en el que ha cambiado ficheros. Si alguna falla, el ticket no se cierra: el agente recibe la salida y sigue con él. Si pasan, su resultado queda en el cierre como prueba.

Hasta ahora «hecho» era la palabra del agente, con el veredicto del subagente verificador en `verified`. Con comprobaciones, hay algo que el agente no puede saltarse.

## Decisiones

- **Las pasa Foreman, no el agente.** Las ejecuta el servidor MCP del agente al llamar a `complete`, con `bash -c` en la raíz del proyecto (o en su `cwd`), con `CI=1` y `FOREMAN_CHECK=<nombre>` en el entorno. Pasa con código de salida 0.
- **Solo al cerrar como `done` con ficheros en `files`.** Un ticket que solo mira, uno que se cierra como `failed`, los deploys (tienen sus propios pasos) y los turnos del loop no las pasan.
- **Cada una puede limitarse** a unos agentes (`agents`) o a unos ficheros (`paths`: prefijos de rutas del repo; vale con que un fichero tocado empiece por uno).
- **Una tras otra**, porque comparten el repositorio, y sin parar en la primera que falla: el agente las ve todas.
- **Caben en el margen del dispatcher.** Mientras se pasan, el agente está callado, y el dispatcher corta una ejecución que no dice nada en `stallMinutes`. Por eso todas juntas tienen como mucho `stallMinutes × 60 − 60` segundos (9 minutos con los 10 por defecto); cada una, su `timeout` o lo que quede, lo que sea menos. La que no llega a empezar cuenta como fallida, con el motivo.
- **Primero se valida el cierre** (`Bus.complete` con `dryRun`): si falta `docs` o `lesson`, el agente lo sabe antes de esperar a los tests.
- **Fallar deja rastro:** un mensaje de sistema en el ticket con el resultado, y el ticket queda debiendo una **lección** al cerrarse (ver [lecciones.md](lecciones.md)).

## El foreman.json

```json
"checks": [
  { "name": "tests", "run": "npm test" },
  { "name": "tipos", "run": "npx tsc --noEmit", "paths": ["src/"], "timeout": 120 },
  { "name": "e2e", "run": "npm run e2e", "agents": ["web"] }
]
```

| Campo | Obligatorio | Qué es |
|---|---|---|
| `name` | Sí | Único en el proyecto. Es lo que ve la persona. |
| `run` | Sí | El comando. |
| `timeout` | No | Segundos, de 5 a 3600. Por defecto, 300. |
| `paths` | No | Solo si se toca un fichero que empieza por uno de estos. |
| `agents` | No | Solo para estos agentes. |
| `cwd` | No | Carpeta del proyecto donde ejecutarlo, sin `..`. |

## Lo que ve cada uno

- **El agente:** su protocolo dice qué comprobaciones hay y le pide pasarlas antes de cerrar. Si `complete` falla por ellas, recibe «No cierro el ticket: falla la comprobación «tests»…», con el final de la salida de cada una (3.000 caracteres como mucho).
- **El cierre:** lleva «Comprobaciones de Foreman: ✓ tests (12 s) · ✓ tipos (3 s)», y el detalle (con la salida) va en el `meta` del mensaje.
- **La persona:** en el ticket y en Informes, las comprobaciones con su resultado y su salida desplegable. En Configuración, la tarjeta **Comprobaciones** con las del proyecto (o un ejemplo de cómo ponerlas).

## Código

`src/checks.ts`: `parseChecks` (lo usa `configFrom`), `checksFor`, `runCheck`, `runChecks`, `checksBudget` y los textos. El cierre está en la herramienta `complete` de `src/mcp.ts` (su `run`). Tests en `test/checks.test.ts`.
