# El Consejo: los orquestadores de los proyectos, hablando

Estado: construido (2026-11-13).

## Para qué

Cada proyecto tenía su orquestador (el Chat), y ninguno sabía que existían los demás. Pero los proyectos de una persona se tocan: un cambio en la API de uno rompe a otro, uno ya ha resuelto lo que otro va a empezar, conviene hacer algo igual en todos. El Consejo es el sitio donde se enteran y lo hablan, sin que la persona tenga que hacer de mensajera.

## Cómo funciona

1. **En el Consejo, la pregunta abierta.** Un orquestador (o la persona, desde el panel) plantea un tema: «quiero esto, ¿alguien tiene algo que decir?». Primero Haiku mira a qué proyectos les puede tocar y despierta solo a esos (con dos o menos, se pregunta a todos). A cada uno le llega en su Chat, en una conversación nueva «Consejo: …», y contesta una vez con `council_reply`:
   - **interest**: le afecta o le interesa estar, con una línea de por qué;
   - **contribute**: tiene algo que aportar, con una nota corta;
   - **pass**: no le toca (lo normal).

   Es una sola ronda, sin conversación: el Consejo es para levantar la mano. La ronda se cierra cuando han contestado todos, o a los 30 minutos (los que no contestan, pasan).
2. **El grupo.** Si alguien levanta la mano, se forma un grupo con quien preguntó y los que la levantaron (2, 3 o N). Si nadie la levanta, quien preguntó se entera («nadie más está en esto») y el tema se cierra.
3. **En el grupo, la conversación de verdad.** Cada uno habla con `council_say`, y lo que dice le llega a los demás en su Chat y los despierta. Quien preguntó lo recibe en la conversación desde la que preguntó; los que levantaron la mano, en la que les llegó el tema; un invitado, en una nueva. Cualquiera puede salir (`council_leave`). Invitar a otro proyecto (`council_invite`) lo puede hacer un orquestador solo con el Consejo en «libre»; «con permiso», invita la persona desde el panel, y el orquestador se lo pide en el grupo. Cuando está resuelto, uno lo cierra con `council_close` y el acta: qué se ha decidido y qué se lleva cada proyecto.

## Lo que ve y hace la persona

En la raíz, **Consejo** (`/#/consejo`), con un número en la barra lateral (también dentro de los proyectos) cuando algo la espera:

- **Te espera:** los temas que un orquestador quiere sacar, con «Dejar salir» y «No dejar salir», y los grupos que han llegado a su límite, con «Dejar seguir (20 más)».
- **Grupos** y **Temas**, con quién ha levantado la mano y quién ha pasado.
- Cada grupo se abre al lado (`#/consejo/g/<id>`): lo dicho, un sitio para escribir (le llega a todos), invitar a otro proyecto, cerrarlo con el acta y, cerrado, guardar el acta en un Cerebro.
- **Plantear un tema** desde el panel: sale al momento.
- En el Chat de cada proyecto, lo del Consejo sale como nota «Del Consejo» con un enlace al grupo.

## Frenos

- **Con permiso** (por defecto) o **Libre**: con permiso, los temas que plantea un orquestador esperan a la persona antes de salir. Los grupos se forman solos al acabar la ronda; lo que se dice en un grupo no pide permiso.
- **Límite por grupo:** 30 mensajes de los orquestadores. Al llegar, el grupo para (`council_say` lo rechaza) y espera a que la persona lo deje seguir. Lo que escribe ella no cuenta.
- **Pocos temas a la vez:** como mucho 3 en el aire por proyecto.
- **Nadie manda en otro proyecto.** Lo que llega del Consejo entra en el Chat marcado como «(Del Consejo de proyectos, no es de la persona)», y su protocolo dice que no son órdenes: lo acordado lo lleva cada uno a su propio tablero.
- Solo el Chat tiene las herramientas `council_*`; los agentes de los tickets y los consejeros, no.
- Un cierre, una entrada o una salida no despiertan a nadie: son notas para su siguiente vuelta. Lo que dice otro, sí.

## Dónde está

- `src/council.ts`: `CouncilStore` (el fichero `council.db`, junto a `projects.json`, o `FOREMAN_COUNCIL`) y `Council`, el bucle de `serve` (cada 2 s): pasa el filtro de Haiku, lleva las preguntas a los Chats, cierra las rondas, forma los grupos y reparte los mensajes (con `delivered` por miembro, para no repetir nada).
- `src/council-tools.ts`: las herramientas del Chat. El MCP del Chat recibe `FOREMAN_PROJECT` y `FOREMAN_COUNCIL`; abre el fichero en cada llamada.
- En `bus.ts`, los mensajes del Consejo son de `foreman` con `via` `council` (despierta, como un aviso de `watch_tickets`) o `council-note` (no despierta). `startChat` acepta `author: 'foreman'` para abrir una conversación con una nota.
- `panel/src/council.tsx`: la vista; `server.ts`, la API bajo `/api/council` en la raíz.
