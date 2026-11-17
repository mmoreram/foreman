# Consejeros que piden cosas al Chat

Estado: implementado el 2026-11-11.

## Por qué

Un consejero piensa con la persona y escribe specs, pero no podía hacer que nada se construyera: la persona tenía que copiar lo decidido y pedírselo al Chat. Ahora el consejero lo propone él, y la persona decide.

## Qué se quiso

- El consejero le pide cosas al **Chat** (el orquestador), no al tablero: el orquestador sigue siendo quien planifica y reparte en tickets.
- **Con permiso, por defecto.** La propuesta es una tarjeta en la conversación del consejero, con el mensaje y el porqué: «Enviar al Chat», «Editar» (retocar antes de enviar) o «Descartar».
- **Permiso permanente**, por consejero (modo «Libre»): envía sin preguntar.
- Cada propuesta enviada abre una **conversación nueva** en el Chat, para no mezclarse con lo que la persona hable con el orquestador.

## Cómo es

- Herramienta `propose_to_chat` (`message`, `why`), solo para consejeros (`src/mcp.ts`). Escribe en `advisor_proposals`: `pending` o, con «Libre» y cupo, `approved`.
- `serve` envía las aprobadas (`Advisors.flush`): al aprobarlas la persona, en cuanto vuelve una herramienta del consejero, al terminar su turno y al arrancar. Cada una abre una conversación del Chat titulada «De <consejero>: …», con el mensaje marcado (`chat.via`). La autora sigue siendo la persona, porque lo permitió. El orquestador recibe quién lo manda, con qué permiso y por qué.
- El consejero se entera en su siguiente turno de lo que decidió la persona (enviada, retocada con el texto final, descartada o fallida).
- Límites: 5 propuestas esperando por conversación; en «Libre», 10 al día por consejero, y pasado eso vuelve a pedir permiso.
- Panel: tarjeta en la conversación del consejero, «!» en su peón mientras espera, modo en su ficha de Configuración y etiqueta del consejero en el mensaje del Chat.
- Contexto (pedido el 17 de noviembre de 2026): cada conversación de un consejero mide su contexto y compacta como las del Chat (`src/context.ts`, compartido): la píldora junto al título, fuera del scroll, «Compactar ahora» y «Compactar sola» por conversación (columnas `context_*`, `auto_compact` y `compactions` de `advisor_conversations`).

## Lo que no hace

- Los consejeros no trabajan solos: «Libre» es sin preguntar, pero solo mientras hablan con la persona. Programarlos (como el autopilot) sería otro paso.
- No abren tickets ni hablan con los agentes de la crew directamente.
