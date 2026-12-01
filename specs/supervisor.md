# El supervisor: que nada se quede parado sin motivo

Estado: construido (2026-11-15).

## Para qué

Con [desbloqueo](desbloqueo.md), el planificador mira cada ticket que se para en el momento en que se para. Pero hay cosas que se escapan y que nadie vuelve a mirar: tickets que esperan a otros que ya se cerraron, tickets en «En marcha» que nada va a despertar, y cosas que llevan horas en «Te espera» cuando solo hacía falta decir «seguir». El supervisor es quien barre eso. Va aparte del orquestador: el orquestador es Opus y conversación, y despertarlo cada 10 minutos gastaría cuota y le llenaría el Chat; casi todo lo que hay que ver se ve en la base de datos, gratis.

## Qué hace, cada 10 minutos y por proyecto

1. **Con código (sin IA), lo que no decide nada** (`Bus.supervisorTidy`):
   - Un ticket que espera a otros (`wait_for`) ya cerrados o que ya no existen: le cuenta cómo acabaron, como haría `releaseWaiters`, y lo suelta (si ya no espera a nada más, sigue).
   - Un ticket en «En marcha» sin ejecución que nada va a despertar: sus subtickets ya están cerrados, la tarea que esperaba ya no está abierta, su temporizador venció hace rato, ya no espera a ningún ticket, o se quedó en marcha sin nadie. Lo despierta. Solo si lleva 15 minutos sin cambios.
   - Una conversación del Chat cuyos tickets se cerraron todos después de su última respuesta y solo dejaron notas, sin que nada la despertara: le escribe «Ya no queda abierto ningún ticket…» (`via: closed`), que la despierta. Solo si la nota lleva 15 minutos sin respuesta y es de las últimas 6 horas, y una vez por ticket (`Bus.supervisorQuietChats`). Es la red de seguridad: lo normal es que la despierte el propio cierre del último ticket abierto de la conversación (`tellChatClosed`, ver abajo).
2. **Con Haiku, lo que solo pide «seguir»** (`Bus.supervisorCandidates`, `verdictPrompt`): de lo que espera a la persona, Haiku lee lo que ella vería (la pregunta, o las instrucciones del planificador, y lo último que entregó el agente) y dice si basta con que siga. Si basta, el supervisor responde por ella (`Bus.supervisorContinue`) con lo que hay que decirle al agente; si no, lo apunta como «Es tuyo» y no vuelve a preguntar por esa misma pregunta.

Solo es «seguir» si no hay que elegir entre alternativas reales, no es irreversible ni hacia fuera (desplegar, publicar, borrar, escribir a alguien, gastar), no hace falta nada que solo tenga la persona y no es un error que haya que investigar. Ante la duda, es de la persona. Si la pregunta tiene opciones, la respuesta tiene que ser una de ellas tal cual.

## El Chat no se queda esperando

Cuando se cierra un ticket que abrió el Chat, a su conversación le llega una nota que no la despierta. Pero si era **el último** abierto de esa conversación, la nota es `via: closed` y sí la despierta (`chatWakes`), aunque el orquestador no pusiera un aviso con `watch_tickets`: sigue con el paso siguiente o le cuenta a la persona cómo ha quedado. Un solo turno por tanda, no uno por ticket. Los avisos siguen sirviendo para despertarse antes (al cerrarse el primero, o unos concretos).

## Lo que nunca toca

- El límite de ejecuciones por ticket (`maxRunsPerTicket`): su respuesta no pone a cero `runs_since_human`, como sí hace la de la persona, y un ticket en el límite no lo mira.
- Los cortes repetidos por tiempo y los tickets que nadie reconoce como suyos: son frenos, de la persona.
- Los despliegues, los permisos de las máquinas y los formularios.
- Lo preguntado hace menos de 5 minutos: primero lo ve la persona.
- Un mismo ticket, más de dos veces (`SUPERVISOR_MAX_CONTINUES`): la tercera es de la persona.
- Si la persona ha respondido entre medias, no hace nada.

## Dónde se ve

- En cada ticket, sus mensajes son de «Supervisor». El agente los recibe como del supervisor de Foreman, en lugar de la persona.
- En la franja en directo, cada cosa que hace.
- En Configuración → Panel y funcionamiento → **Supervisor**: encenderlo o apagarlo (`settings.supervisor`, encendido por defecto), «Revisar ahora» y lo último que ha hecho, con enlace a cada ticket. Se guarda en `supervisor_log`.

## Dónde está

`src/supervisor.ts` (la vuelta, el prompt y la lectura de lo que dice Haiku) y, en `bus.ts`, `supervisorTidy`, `supervisorCandidates`, `supervisorContinue`, `supervisorLeave` y `supervisor_log`. Lo arranca `serve` con el dispatcher (la primera vuelta, a los 2 minutos de arrancar) y se para mientras Foreman espera para reiniciarse.
