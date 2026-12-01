# El contexto de los agentes

Cuánto puede llegar a ocupar la conversación de un agente y quién lo regula. Se aplica a los tickets, el Chat y los consejeros.

## De dónde salió

Se miraron los logs de todos los proyectos el 2026-11-19:

- **Tickets** (1.686 ejecuciones):
  - Empezaban con unos 30k tokens y llegaban a una mediana de 66k.
  - 299 pasaban de 100k y el pico fue de 233k.
- **Chat** (851 respuestas):
  - Empezaban en 78k de mediana, porque retoman la conversación.
  - 171 pasaban de 150k y una conversación llegó a 421k.
- **Compactaciones:** ninguna en toda la muestra. Antes se compactaba al 50 % de la ventana del modelo, y Opus 5.5 trabaja con 1M: eso eran 500k, a los que no se llegaba nunca.
- **Lo que llenaba los tickets:** la salida de los comandos (Bash, sobre todo ficheros leídos con `cat` y `sed`) y las capturas.

## Cómo es cada conversación

- **Un ticket** tiene una sesión propia. Cuando su agente vuelve a despertar en él (tras una respuesta, un subticket, un `check_back`…), la retoma y solo recibe las novedades. Un ticket nuevo empieza de cero.
- **El Chat y los consejeros** tienen una sesión por conversación, que crece mientras se siga en ella.

## Los límites (`limits` del `foreman.json`)

| Límite | Por defecto | Qué hace |
|---|---|---|
| `contextTokens` | 200k | El máximo. Claude Code compacta contra él (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`) aunque el modelo tenga 1M. Es el 100 % de las barras del panel. |
| `compactAtTokens` | 150k | Dónde compacta (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` = 75 % de 200k). |
| `freshAtTokens` | 120k | Un ticket cuya última ejecución acabó por encima no retoma su sesión. |
| `bashOutputChars` | 15.000 | `BASH_MAX_OUTPUT_LENGTH`. Lo que pasa de ahí, Claude Code lo deja en un fichero. |

Un `compactAtPercent` de antes sigue valiendo y se lee como % de `contextTokens`. `runEnv` (`dispatcher.ts`) pone estas variables en el entorno de cada `claude` que lanza Foreman.

## Quién lo aplica

- **A mitad de una ejecución**, Claude Code compacta solo a los 150k. Vale para los tickets, para el Chat y los consejeros con «Compactar sola», y para las acciones y los fantasmas.
- **Al terminar una respuesta del Chat o de un consejero que acaba por encima de 150k**, Foreman la compacta enseguida (`compactSession`), antes del siguiente mensaje. Lo que llegue mientras tanto espera. Con «Compactar sola» desmarcada no lo hace, y en el entorno solo va el corte de Bash.
- **Al empezar la ejecución de un ticket cuyo contexto pasa de 120k**, Foreman olvida su sesión y la ejecución empieza de cero. El agente recibe:
  - el ticket entero, con su conversación;
  - «Lo que hiciste en este ticket»: lo que dijo al acabar sus últimas tres ejecuciones;
  - el aviso de que mire el estado real de los ficheros antes de rehacer nada.
- **El protocolo** pide salidas cortas: los logs van a un fichero y se miran con `tail` o `grep`, y los ficheros grandes se leen por trozos.

## Lo que se ve

- **El contexto de cada ticket** se guarda en `tickets.context_tokens`:
  - durante la ejecución, cada vez que cambia en 2k o más;
  - al terminar, con lo que queda.
  - Se borra cuando el ticket pierde su sesión (porque empieza de cero o se reasigna).
- **La tarjeta** de un ticket abierto lleva una barra fina en el borde de abajo con el % sobre `contextTokens`. Su color:
  - neutra por debajo de `freshAtTokens`;
  - ámbar desde `freshAtTokens` (la próxima ejecución empezará de cero);
  - roja desde `compactAtTokens`.
- **El Chat y los consejeros** guardan como ventana `contextTokens` cuando compactan solos, así que su píldora «Contexto N %» se lee sobre el mismo máximo.
