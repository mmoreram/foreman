# Trabajar en paralelo con la especificación de otro ticket

Pedido el 17 de noviembre de 2026. Ejemplo: «Construir la página Configuración» se reparte en dos tickets, crear la página (#1) y poner en el menú de arriba el enlace a ella (#2). Hasta ahora #2 dependía de #1 (`after`) y esperaba a que se cerrara, aunque no necesitaba la página hecha: solo saber cómo se llama, en qué dirección está y quién la ve. Con esto, #2 espera solo a eso, y los dos trabajan en paralelo.

## Dos tipos de dependencia

Quien reparte el trabajo (un planificador, o un agente al pedir una dependencia) elige para cada una:

- **Necesita el resultado** (`after`, como hasta ahora): el ticket no empieza hasta que el otro se cierra. Por ejemplo, «borrar la tabla vieja» después de «migrar los datos».
- **Necesita una especificación** (`needs_spec`): el ticket empieza en cuanto el otro publica su especificación. Si lo que necesita son nombres, rutas, formatos, endpoints, textos o decisiones, es esto.

En el tablero, un ticket que espera una especificación está en **Bloqueado**, con «Esperando especificación de #1».

**La persona** también lo elige, en el panel:

- **Al crear un ticket** («Nuevo ticket» → *Espera a*): los tickets abiertos a los que espera y, para cada uno, «a que se cierre» o «solo a su especificación».
- **En el detalle de un ticket que espera** (*Espera a*): cada ticket al que espera, cómo, y un botón para cambiarlo («Basta con su especificación» o «Esperar a que se cierre»). Si la especificación ya está publicada, el ticket la recibe y puede empezar en ese momento. Las esperas que ya existían no cambian solas: se cambian así.

## La especificación de un ticket

Es lo que el ticket va a hacer y cómo, con lo que otros necesitan saber para trabajar a la vez: nombres, rutas, parámetros, formatos, textos y decisiones. Va **en el propio ticket** (`contract`): casi siempre es efímera. Si algo de ella vale a largo plazo, el agente lo pasa a las specs del proyecto.

- **`publish_spec`** la publica o la cambia. Es inmediata, aunque el agente siga trabajando: los tickets que la esperaban quedan libres en ese momento, sin esperar a que acabe su turno.
- **La especificación va primero.** Si un ticket tiene a alguien esperando su especificación (o una pregunta), su agente lo ve al empezar el turno y la publica antes de nada. En el resto de tickets es un buen hábito, no una obligación.
- **Si cambia,** Foreman avisa a los tickets que ya se apoyaron en ella (los que la recibieron o a los que se contestó), con la versión nueva, y despierta a los que están en marcha para que revisen si les afecta.
- **Si el ticket se cierra sin publicarla,** los que la esperaban siguen, con un aviso: decidirán con lo que haya.

## Preguntar a otro ticket

Si a un agente le falta algo concreto de otro ticket que no está en su especificación, lo pregunta con **`ask_spec`** (el ticket y las preguntas). Su ticket queda «Esperando especificación de #N» hasta que le contestan, y su turno termina, como con `wait_for`.

Contesta, por orden de lo que llegue antes:

1. **Una copia de la conversación del otro agente**, en paralelo. Si el ticket preguntado ya ha trabajado (tiene sesión), `serve` abre una copia de su conversación (`claude --resume <sesión> --fork-session`) que solo puede leer (`--tools Read Glob Grep`), le pasa las preguntas y su respuesta es la respuesta. No espera a que el otro agente acabe su turno ni lo interrumpe.
2. **El propio agente**, con **`answer_spec`**: las preguntas le llegan en su ticket. Es el camino si su ticket aún no ha empezado (no hay conversación que copiar) o si la copia no ha podido contestar.

Cada respuesta se añade a la especificación del ticket preguntado: queda como compromiso, no como charla. Si contestó la copia, el agente de verdad lo ve en su ticket al empezar su siguiente turno: lo respeta o, si no puede, cambia su especificación (y se avisa a quien preguntó).

## En el protocolo de los agentes

- `ask_spec` es una forma más de terminar el turno.
- Al repartir: `needs_spec` cuando basta con un acuerdo, `after` cuando hace falta el resultado.
- Con tickets o preguntas esperando: la especificación (o la respuesta) antes de nada.
- Los agentes comparten la carpeta: dos tickets en paralelo no deben tocar los mismos ficheros. Si los tocan, es `after`.

## Datos

- `tickets.contract`: la especificación (`text`, `version`, `at` y `readers`, los tickets que se apoyaron en ella).
- `tickets.spec_wait`: los tickets cuya especificación espera este.
- `spec_questions`: cada pregunta (de qué ticket a cuál, el texto, la respuesta, quién contestó: el agente o la copia, y su estado).
- `awaiting: 'spec'`: un ticket en marcha que espera una respuesta o una especificación.
