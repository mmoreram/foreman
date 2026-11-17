# Tickets parados: el planificador primero, y a la persona con instrucciones

Estado: implementado el 2026-11-14; desde el 2026-11-15, nada llega a la persona sin instrucciones del planificador.

## Por qué

Una pregunta de un agente o un parón llegaba a la persona tal cual: mucho texto, escrito para otro agente, sin decir qué se le pide ni para qué. Ahora el primer planificador lo ve siempre antes: lo decide si puede (y la persona lo permite) y, si no, le escribe unas instrucciones.

## La opción

Por proyecto (`settings.unblocker` en su base de datos; Configuración → Panel y funcionamiento → «Tickets parados»):

- **`human`** (por defecto, «Te los explica»): el planificador solo escribe las instrucciones; no responde por la persona.
- **`planner`** («Decide lo que pueda»): responde lo que puede decidir y pasa a la persona, con instrucciones, lo demás.

## Qué pasa por el planificador

`Bus.routeToPlanner`, llamado desde:

1. `askHuman` (también `ask_requester` en un ticket abierto por la persona).
2. `finishRun`, cuando la ejecución falla, termina sin cerrar ni pedir nada, o se ha cortado por tiempo más veces de las que `escalateCut` lleva al planificador (esas, solo instrucciones).
3. `escalate` (el límite `maxRunsPerTicket`): solo instrucciones; es un freno al gasto y lo quita la persona.
4. `reassign` cuando se pasa de `maxReassigns`: solo instrucciones.

El ticket del planificador se titula:

- «Instrucciones para la persona: #N», en modo `human`, en los casos de solo instrucciones y a partir de la cuarta vez seguida en un ticket sin un mensaje de la persona (`ROUTE_LIMIT` = 3);
- «Responder por la persona a #N: pregunta de X» o «Desbloquear #N: se ha parado», en modo `planner`.

Lleva la pregunta, sus opciones o los campos de su formulario. El ticket parado queda en «En marcha» con `awaiting: 'tickets'` y `wait_for` en el del planificador; una nota de sistema lo cuenta.

## Qué no pasa por él

- Los tickets del propio planificador.
- Los despliegues.
- Los permisos de comandos de las máquinas (`askApproval`).
- Los proyectos sin planificador.

## Cómo responde el planificador

- **Lo decide** (solo en modo `planner`): `complete` en su ticket. `releaseWaiters` le pasa el resumen al ticket parado y lo despierta.
- **Es de la persona:** `pass_to_human` (`ticket_id` = el parado, `instructions` obligatorio; solo planificadores). Las instrucciones se guardan como un mensaje `instructions` en el parado, que pasa a «Te espera» con su pregunta tal cual. El ticket del planificador se cierra.
- En un ticket «Instrucciones para la persona», cerrar de otro modo (`complete`, `close`) no despierta al parado: `releaseWaiters` lo pasa igualmente a la persona, con el resumen como instrucciones. Lo hace cumplir el código, no solo el prompt; así el planificador no puede saltarse a la persona ni quitar el freno de `maxRunsPerTicket`.

Las instrucciones (`INSTRUCTIONS_GUIDE` en `bus.ts`) tienen tres partes: **Qué necesito de ti**, **Para qué** y **Cómo** (con la opción que recomienda). Nada de historial ni de detalles que no necesite.

Qué es de la persona:

- lo que solo sabe o puede hacer ella: una prueba en su navegador o en un aparato, una cuenta, un gusto suyo, un dato que no está en ningún sitio;
- lo irreversible o hacia fuera: desplegar, publicar, borrar datos, escribir a alguien, gastar dinero.

## En el panel

- El ticket empieza por «Te toca», un recuadro rosa (`--you`) con las instrucciones y la caja de respuesta (opciones o formulario) debajo. La pregunta del agente queda plegada en «Lo que pregunta». Si no hay instrucciones (los casos directos), el recuadro lleva la pregunta.
- `waitingQuestions` da el texto de las instrucciones (`instructions: true`) a la tarjeta, la franja «Te espera» y la línea de por qué está parado; la imagen sigue siendo la de la pregunta.
