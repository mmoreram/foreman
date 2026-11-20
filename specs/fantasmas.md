# Fantasmas: usuarios simulados que prueban el producto

Estado: construido (2026-11-12). El modo simulación declarado por el proyecto, lo que falta, la ficha de cada fantasma y el informe a partir de las fichas, el 2026-11-20. Los perfiles del proyecto y las limitaciones del navegador, también el 2026-11-20 (diseño en `docs/superpowers/specs/2026-11-20-perfiles-fantasmas-design.md`). Las decisiones marcadas con *(decisión)* las tomé yo, a falta de la persona; se pueden cambiar.

## Para qué

Hoy quien construye se pone la nota: el agente escribe el código, los tests, los pasa y dice «hecho». Los fantasmas son la mirada de fuera: decenas de usuarios simulados, cada uno con un navegador y un objetivo, que usan el producto **sin ver nunca el código**. Lo que valen no son sus opiniones (los modelos son amables, se parecen entre sí y no se juegan nada), sino **lo que les pasa**: dónde se atascan, qué no encuentran, qué falla, cuántos de 40 abandonan en el mismo paso. Por eso todo lo observado va con su evidencia (capturas y el paso exacto) y las opiniones van aparte, como hipótesis.

## El recorrido de una tanda

0. **Elegir** (la persona). «Nueva tanda» pide qué probar, qué **perfiles** del proyecto entran (uno a uno, o «Todos») y cuántos fantasmas de cada uno. Cada perfil entra una vez; solo los aceptados. La tanda guarda una copia de cada perfil como uno de sus tipos (`profileToType`, con `profileId`): editar o borrar el perfil después no la cambia.
1. **Preparar** (Opus, solo lee el repo). Lee el corpus del proyecto (README, docs, specs, código, TODO, la guía) y propone:
   - un **resumen del producto** (qué es, para quién, sus recorridos principales);
   - el **entorno de pruebas**: si el proyecto declara su **modo simulación** (ver *Entorno*), lo usa tal cual y solo comprueba en el repo que se sostiene; si no, lo propone él: la URL donde juegan los fantasmas y, si hace falta, el comando que levanta una copia aislada, el que prepara la entrada de cada fantasma y los datos de prueba;
   - **lo que falta** para que los fantasmas trabajen bien (una copia aislada, datos de prueba, APIs de pago apagadas…), cada cosa marcando si bloquea;
   - **los objetivos de cada perfil en esta tanda**, adaptados a lo que quiere probar la persona; si no dice nada, los habituales del perfil. Los perfiles no los inventa ni los cambia: son el público que ha definido la persona (ver *Perfiles y limitaciones*).
2. **Revisar** (la persona). La tanda queda en borrador: se edita a mano el resumen, el entorno y cada perfil de la tanda (su copia: el perfil no cambia); se cambia uno con una frase («más desconfiado») y lo reescribe Opus; se añade alguien solo a esta tanda describiéndolo; se quitan; se cambia cuántos de cada uno. Lo que falta se ve encima del entorno. Nada se lanza sin «Lanzar».
3. **Lanzar**. Si algo bloquea (ver *Lo que falta*), «Lanzar» lo dice y no lanza; «Lanzar igualmente» lo hace si la persona lo ha comprobado. Primero, las **personas** de cada tipo: las de un perfil salen **al azar de su reserva** (`pickPeople`); si no hay bastantes, Haiku crea las que faltan (una llamada por tipo, sin repetir nombres de la tanda ni de la reserva) y se **añaden a la reserva** del perfil, así que la siguiente tanda ya las encuentra. Las de relleno, si Haiku da menos, nunca entran en la reserva. Un tipo sin perfil (añadido a mano, o de una tanda de antes) las crea como siempre. Después se levanta el entorno: si no arranca y no ha salido ningún fantasma, la tanda **vuelve al borrador** con lo que falló (el final de su registro), apuntado en lo que falta; las personas se quedan. Cada fantasma es una ejecución de Claude Code con su modelo (*(decisión)* Haiku por defecto: hace mejor de usuario poco experto que Opus fingiéndolo), su ficha de persona y solo las herramientas del navegador. Van varios a la vez (*(decisión)* 4 por defecto, de 1 a 10).
4. **La ficha de cada fantasma** (Haiku). Al terminar cada uno, otra llamada, sin su papel ni herramientas, lee su visita entera y escribe su ficha: por objetivo, qué esperaba y qué se encontró según los pasos (no según lo que dice el fantasma), con los pasos que lo muestran; lo que le pasó (fallo, fricción, opinión, lo que fue bien) con su paso; dónde se paró; su recorrido en una línea; si su veredicto **cuadra** con lo que hizo, y hasta tres cambios que le habrían evitado lo que le pasó. El fantasma no propone nada mientras navega: hace de usuario, no de consultor *(decisión de la persona y mía: separar el papel del análisis)*.
5. **Agrupar** (Opus). Lee las fichas, no los pasos: con 100 fantasmas, los pasos tal cual no caben (y antes se cortaban por el principio, perdiendo dónde se rendían). Si quiere comprobar algo, el recorrido entero de cada uno está en una carpeta (`recorridos/<fantasma>.txt`) que puede leer (Read, Grep, Glob; nada más). Solo esa carpeta: los recorridos llevan el texto de las páginas del producto, y una página podría intentar que Opus leyera otra cosa (los secretos, por ejemplo) y la pusiera en el informe que va al Chat. Por eso esas herramientas solo leen dentro de ella (`Read(./**)` y `blockReadsOutsideWorkingDirectories`), sin Bash. Junta lo parecido en hallazgos con cuántos fantasmas tropezaron y su evidencia; escribe el **informe** y propone **N acciones**. Quitar duplicados o resumir antes con Haiku se descartó: agrupar bien es lo difícil, y se perderían quién y cuántos. Las cuentas las hace Foreman, no el modelo: cuántos logran cada objetivo, cuántos abandonan, pasos de media, **dónde se paran** (la última página de los que no lo lograron todo), **los errores técnicos que se repiten** y cuántos veredictos **no cuadran**. Las fichas que falten (un reinicio, una tanda de antes) se escriben al empezar a agrupar.
6. **Pasar al master**. Cada acción tiene «Pasar al Chat» (abre una conversación con el planificador, con la evidencia), y hay «Pasar todas» (una conversación con todas). El Chat decide los tickets.
7. **Repetir la tanda**. Crea otra con los mismos tipos, las mismas personas (las de la tanda, no un sorteo nuevo de la reserva) y el mismo entorno; su informe se compara con la anterior («antes lograban pagar 9 de 40; ahora 34»).

## Perfiles y limitaciones

El público del proyecto no cambia de una tanda a otra, así que se define una vez: los **perfiles** (`src/ghost-profiles.ts`, tabla `ghost_profiles`). Un perfil dice **quién es** la persona; la tanda dice **qué se prueba**. Cada uno lleva su nombre, quién es (un texto: su vida, qué sabe y qué no, cómo se comporta), sus **limitaciones** (casillas de una lista fija, `GHOST_LIMITATIONS`), otras limitaciones en texto libre, su paciencia, su idioma, su modelo, sus **objetivos habituales** (los de una tanda que no dice qué probar) y su **reserva de personas**.

- **Las limitaciones** son de dos clases, y el panel las enseña separadas:

  | En el navegador | Qué hace |
  |---|---|
  | Móvil | Pantalla de móvil, táctil y su agente de usuario (`device: mobile`) |
  | Red lenta | 400 ms de latencia y poco ancho de banda (`network: slow`) |
  | Móvil viejo | Móvil y red lenta (las marca y no se desmarcan mientras esté), y la CPU cuatro veces más lenta (`Emulation.setCPUThrottlingRate`) |
  | Baja visión | La página al 200 % (`deviceScaleFactor` 2 con la mitad de ancho CSS): cabe la mitad, y lo demás queda «más abajo» |
  | Temblor en las manos | Cada `pulsar` cae hasta 14 px del centro, al azar: un botón pequeño o pegado a otro se falla de verdad, y el fantasma ve lo que ha pulsado («Te ha temblado la mano: has pulsado [2] en vez de [1]») |
  | Solo teclado | Sin `pulsar` ni `elegir`: `tecla` (Tab, Mayús+Tab, Intro, espacio, flechas) y `escribir` en lo que tiene el foco, que la pantalla marca con `[foco]` |
  | Poca paciencia | La paciencia a 12 acciones (subirla a mano desmarca la casilla) |

  Las de **solo texto** (lee con dificultad, poca soltura con la tecnología, desconfía, se distrae) van en el prompt del fantasma, en el de sus personas y en su ficha. Lo que no está en la lista (el daltonismo, por ejemplo: el fantasma ve la página como texto, no como imagen) se escribe en «Otras limitaciones». Cuando los fantasmas vean la pantalla como imagen, la lista crecerá.
- **Las casillas mandan** en el dispositivo y la red: el perfil no tiene un selector aparte. El idioma es un campo, no una limitación.
- **La reserva de personas.** Se llena sola, la primera vez que una tanda necesita gente de ese perfil. Si cambia quién es (la descripción, las limitaciones, las otras limitaciones o el idioma), las personas ya no le encajan: se vacía, y el editor lo avisa antes de guardar. Cambiar los objetivos habituales, la paciencia o el modelo no la toca. En el editor se puede quitar a alguien.
- **De dónde salen.** A mano («+» → «Vacío»); a partir de una frase, que Opus convierte en perfil («+» → «A partir de una frase»); con **«Proponer perfiles»**, en el que Opus lee el repo y deja varios como **propuestos**, que la persona acepta o descarta uno a uno (ninguna tanda usa uno propuesto; si Foreman se reinicia a medias, se descarta lo propuesto y se vuelve a proponer); o con **«Copiar los de la tanda #N»**, que convierte los tipos de una tanda terminada (con sus personas) en perfiles.
- **Comparar.** Se compara una tanda con su repetición, que tiene las mismas personas. Dos tandas nuevas de los mismos perfiles sacan de la misma reserva y se parecen más que antes, pero cada una prueba otra cosa: no se comparan número a número.

## El fantasma

- **Sin el código.** Su `cwd` es una carpeta vacía; no tiene ninguna herramienta de Claude Code (`--tools ""`), ni web, ni Foreman: solo el navegador (`mcp__foreman__*` con `FOREMAN_GHOST_RUN`). Su sistema solo lleva su ficha, sus objetivos y cómo comportarse.
- **El navegador** es un Chrome headless propio de cada fantasma, que dura toda su visita (`src/ghost-browser.ts`, por el protocolo de DevTools, sin dependencias; el `browse` de los agentes, `src/browser.ts`, abre uno por llamada). Ve la página como texto: lo visible, en orden, y cada cosa que se puede tocar con su número (`[12] botón «Pagar»`), marcando lo que está más abajo de la pantalla. Herramientas: `mirar`, `ir` (solo a direcciones del producto), `pulsar`, `escribir` (con `enviar` para pulsar Intro), `elegir` (desplegables), `tecla`, `desplazar`, `atras`, `esperar` (hasta 30 s, para respuestas lentas como la de un asistente), `anotar` (una fricción, un fallo, una opinión o algo que le gustó, en el momento) y `rendirse`.
- **Limitaciones reales.** El tipo dice su dispositivo (móvil o escritorio: tamaño de pantalla, táctil, agente de usuario), su red (normal o lenta, con latencia y ancho de banda limitados) y su paciencia (cuántas acciones aguanta; al acabarse, se le dice que termine). Lo que cambia lo que le pasa está en el navegador, no solo en el prompt.
- **Fuera del producto, nada.** El navegador solo carga páginas del origen del producto (y de los que se añadan a mano); los recursos de otros sitios (fuentes, CDN) sí cargan. 
- **Lo técnico, aparte.** Los errores de la consola, las excepciones y las respuestas 4xx/5xx de cada paso se guardan como evidencia para el informe, pero el fantasma no los ve: una persona no los vería.
- **Datos de prueba.** Si el entorno los trae (`data`: cuentas, una tarjeta de pruebas), cada fantasma los recibe tal cual. Nunca un guion de cómo se usa el producto: lo que miden los fantasmas es si alguien que llega por primera vez se aclara, y con un manual saldría bien aunque fuera confuso.
- **Cada paso** guarda la acción, la URL, una captura (JPEG) y lo técnico. Al terminar, el fantasma da su veredicto con salida estructurada (`--json-schema`): cada objetivo (logrado, a medias, no lo logró, se rindió), cómo fue, qué esperaba y qué se encontró, lo que sintió en una frase y sus opiniones.

## Entorno

*(decisión)* Los fantasmas nunca juegan en producción sin que la persona lo decida: crearían cuentas, pedidos o conversaciones de verdad.

### El modo simulación del proyecto

Cada proyecto puede **declarar** cómo se le prueba con fantasmas, en el bloque `ghosts` de su `foreman.json` (`parseGhosts` en `config.ts`), con los mismos campos que abajo:

```json
"ghosts": {
  "url": "http://127.0.0.1:{port}/",
  "start": "npm run sim",
  "perGhost": false,
  "setup": "",
  "allow": [],
  "data": "Cuenta: demo@example.com / contraseña: prueba1234. Tarjeta de pruebas: 4242 4242 4242 4242.",
  "notes": "El asistente usa un modelo simulado: no gasta API."
}
```

Declarado, la preparación lo usa tal cual (en el panel sale como «modo simulación del proyecto») y Opus solo comprueba en el repo que se sostiene. Sin declarar, lo deduce Opus como antes y dice qué le falta al proyecto para tenerlo. *(decisión)* El acuerdo es entre Foreman y el proyecto, antes de lanzar: el fantasma no se presenta al producto ni el producto sabe que lo usa un fantasma, porque un producto que sabe que es una prueba se comporta distinto que en producción. La copia sí puede tener sus servicios de fuera simulados (pagos, correo, IA): eso es cosa del modo simulación, no del fantasma.

### Cómo preparar un proyecto para los fantasmas

Es el estándar de Foreman para todos los proyectos: lo que tiene que cumplir un modo simulación. La misma lista está en el código (`SIMULATION_STANDARD` en `ghosts.ts`): Opus la usa al preparar una tanda, para comprobar el modo declarado o decir qué le falta a un proyecto sin él, y un test exige que esta sección diga lo mismo. Si cambia, se cambia en los dos sitios.

1. **Una copia aislada que arranca con un comando.** Escucha en 127.0.0.1, en el puerto `FOREMAN_GHOST_PORT`. Corre en la raíz del repo, sin pedir nada (nada interactivo).
2. **Sus datos, aparte.** Todo lo que guarda (base de datos, ficheros, sesiones) va en `FOREMAN_GHOST_DIR`, una carpeta vacía que da Foreman. Nunca toca las bases de datos ni los ficheros reales.
3. **En primer plano.** Sin daemonizar (nada de `docker -d`, `&`, `nohup` ni `pm2`); mejor con `exec`. Foreman lo para con SIGTERM a su grupo de procesos, y tiene que pararse entero.
4. **Lista en 2 minutos.** La dirección responde (cualquier respuesta que no sea 5xx) antes de 2 minutos.
5. **Como en producción.** Las mismas pantallas, flujos y textos. Sin banners de «modo prueba» ni pantallas de depuración: el producto no sabe que lo usa un fantasma.
6. **Los servicios de fuera, apagados o simulados.** Pagos en modo de pruebas, correos y SMS a un registro, nada publicado en redes. Si usa un modelo de IA, el más barato o uno simulado, dicho en `notes`.
7. **El estado de alguien nuevo.** Arranca como lo encontraría quien llega por primera vez. Si hace falta entrar con una cuenta, las de prueba se crean al arrancar.
8. **Cada fantasma, lo suyo.** `perGhost` si en una copia compartida se mezclarían sus datos (la misma cuenta, el mismo hogar). `setup` si cada uno necesita su entrada: usa `FOREMAN_GHOST_N`, `FOREMAN_GHOST_NAME` y su perfil (`FOREMAN_GHOST_PROFILE`, su número, y `FOREMAN_GHOST_PROFILE_NAME`; también en `start` con `perGhost`), y su última línea es su dirección. La entrada de cada uno depende de su perfil, nunca de su número.
9. **Datos, nunca un manual.** `data` lleva solo datos de prueba (cuentas, contraseñas, una tarjeta de pruebas). Cómo se usa el producto lo descubren los fantasmas: es lo que se mide.
10. **Declarado en el foreman.json.** El bloque `ghosts` (url, start, perGhost, setup, allow, data, notes). `allow`: otros orígenes que necesite abrir; el resto se bloquea. `notes`: costes y lo que no se puede probar. Foreman lo relee al cambiarlo; en una tanda en borrador, «Volver a comprobar el entorno» lo aplica.
11. **Comprobado.** Lanzado a mano con un puerto y una carpeta temporal, la dirección responde; dos a la vez, con puertos y carpetas distintos, no comparten datos; con SIGTERM se para entero; no escribe nada fuera de su carpeta.

A un agente que prepara su proyecto le basta con pedirle: «Prepara el modo simulación para los fantasmas de Foreman siguiendo el estándar de `specs/fantasmas.md` (*Cómo preparar un proyecto para los fantasmas*) y declara el bloque `ghosts` en el `foreman.json`. Si algo no se puede hacer sin cambios grandes, no lo inventes: dime qué falta». El contrato de los agentes (`docs/contract.md`, *Fantasmas*) les dice que existe.

### Los campos

La preparación los propone (o los copia del modo declarado), y la persona aprueba al lanzar:

- `url`: dónde empieza. Puede llevar `{port}`.
- `start` (opcional): el comando que levanta una copia aislada. Corre en la raíz del repo, con `FOREMAN_GHOST_PORT` (un puerto libre) y `FOREMAN_GHOST_DIR` (una carpeta vacía de la tanda, para sus datos). Foreman espera a que la URL responda (hasta 2 min) y lo para al terminar.
- `perGhost`: una copia para cada fantasma (su puerto, su carpeta), cuando en una compartida se mezclarían sus datos: todos entrarían con la misma cuenta o en el mismo hogar. La propuso Opus al preparar Sosego, donde el modo local es un solo hogar.
- `setup` (opcional): un comando por fantasma (con `FOREMAN_GHOST_N`, `FOREMAN_GHOST_NAME`, `FOREMAN_GHOST_PROFILE` y `FOREMAN_GHOST_PROFILE_NAME`) cuya última línea es la URL de entrada de ese fantasma (por ejemplo, un enlace de invitación).
- `allow`: otros orígenes que puede visitar.
- `data`: los datos de prueba que reciben los fantasmas (cuentas, contraseñas, una tarjeta de pruebas). Nunca cómo se usa el producto.
- `notes`: lo que la persona debe saber antes de lanzar. *(decisión)* La preparación tiene que avisar aquí si el producto llama a APIs de pago (un asistente con su clave de Anthropic, por ejemplo): los fantasmas gastan cuota del plan, pero el producto gasta su API. Debe proponer, si el producto lo permite, su configuración más barata.

Los comandos se enseñan tal cual, junto a «Lanzar».

### Lo que falta

La tanda guarda lo que le falta al entorno (`readiness`: cada cosa con su texto, si bloquea y de dónde viene). Lo de Foreman se recalcula cada vez que cambia el entorno: **sin copia aislada y sin modo declarado, bloquea** (los fantasmas usarían la URL tal cual, quizá producción); sin modo declarado, avisa sin bloquear. Lo de Opus (lo que ha visto en el repo) se queda. Si el entorno no arranca al lanzar, se añade lo que falló, y se quita al cambiar el entorno. Con algo que bloquea, el panel enseña «Lanzar igualmente» en vez de «Lanzar», y pide confirmación. *(decisión)* No se lanza solo con el entorno a medias, como se pidió al principio («seguir y avisar»): seguir sin copia aislada sería jugar en producción. **«Volver a comprobar el entorno»**, en el borrador, es para cuando el proyecto ha arreglado lo que le faltaba: Opus vuelve a mirar solo el entorno (con el modo simulación como diga el `foreman.json` en ese momento, sin reiniciar Foreman) y se recalcula lo que falta; lo revisado (el producto, los perfiles, sus objetivos) se queda.

## Datos

Tablas en el `SCHEMA` de `bus.ts`: `ghost_profiles` (los perfiles del proyecto, con sus limitaciones, sus objetivos habituales, su reserva de personas y si es una propuesta), `ghost_studies` (la tanda: estado, resumen, entorno, lo que falta, tipos, informe, hallazgos, acciones, métricas, la tanda anterior), `ghost_runs` (cada fantasma: tipo, persona, estado, veredicto, ficha) y `ghost_steps` (cada paso). Las capturas, en `<carpeta de la base de datos>/ghosts/<tanda>/<fantasma>/`; los recorridos que lee Opus al agrupar, en `.../ghosts/<tanda>/recorridos/`. Estados de una tanda: `preparing`, `draft`, `running`, `aggregating`, `done`, `failed`, `cancelled`.

Las personas de cada tipo salen de la reserva de su perfil o se crean al lanzar (Haiku), sabiendo las que ya hay para no repetir nombres ni apellidos, y se guardan en la tanda (y las nuevas, en la reserva). Una propuesta de perfiles en marcha se marca en `settings` (`ghostProfilesProposing`), y su último error en `ghostProfilesProposeError`.

Al reiniciar Foreman: una preparación o un informe cortados se repiten; una tanda en marcha sigue (los fantasmas cortados se dan por cortados y los que faltaban se lanzan).

## Panel

Pestaña **Fantasmas** (en Más): a la izquierda, «Nueva tanda» (solo con algún perfil aceptado), los **perfiles** (cada uno con sus limitaciones de navegador; los propuestos, con «Aceptar» y «Descartar»; sin ninguno, «Proponer perfiles» y «Copiar los de la tanda #N») y las tandas. Cada perfil abre su editor en el panel lateral de configuración (`panel/src/ghost-profiles.tsx`). A la derecha, la tanda: su cabecera (título, estado y lo que se puede hacer) y debajo **pestañas**, que se quedan arriba al desplazarse. En borrador: **Producto**, **Perfiles** y **Entorno** (con un punto ámbar si le falta algo y rojo si algo bloquea), y la barra de **Lanzar** fija abajo, que avisa si el entorno no está listo. En marcha o terminada: **Informe** (la frase, las cifras, los objetivos por perfil, las acciones con «Pasar al Chat» y el informe completo, plegado), **Hallazgos** (lo que les pasó, dónde se paran y los errores técnicos que se repiten), **Fantasmas** (cada uno con su última captura; es la pestaña que se abre mientras va), **Comparación** (si repite otra tanda) y **Planteamiento** (el producto, los perfiles y el entorno con que se lanzó, para leer). Cada fantasma se abre en el panel lateral con su veredicto (qué esperaba y qué se encontró), su ficha y sus pasos con capturas.

## Límites

*(decisión)* Como mucho 100 fantasmas por tanda, 12 tipos (perfiles en una tanda), 5 objetivos por tipo y 80 acciones por fantasma; 30 minutos por fantasma. Una tanda a la vez por proyecto.

## Probado

- Una tienda de prueba con dos trampas (un banner que en el móvil esconde «Comprar» y un teléfono con espacios rechazado con un «Dato no válido» sin decir el campo): los fantasmas encontraron las dos, y además que no se ve el precio final ni la franja de entrega. El informe corrigió la conclusión equivocada de un fantasma con lo que vivieron los demás.
- La preparación sobre Sosego, solo leyendo el repo: 30 fantasmas en 8 tipos (hijo que cuida a distancia, madre con prisa con red lenta, persona mayor, catalanohablante, baja visión, inglesa residente…), una copia local aislada (sin Telegram ni Google, los datos en la carpeta de la tanda) y el aviso del gasto de API del asistente.
