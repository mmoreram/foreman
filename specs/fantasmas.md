# Fantasmas: usuarios simulados que prueban el producto

Estado: construido (2026-11-12). Las decisiones marcadas con *(decisión)* las tomé yo, a falta de la persona; se pueden cambiar.

## Para qué

Hoy quien construye se pone la nota: el agente escribe el código, los tests, los pasa y dice «hecho». Los fantasmas son la mirada de fuera: decenas de usuarios simulados, cada uno con un navegador y un objetivo, que usan el producto **sin ver nunca el código**. Lo que valen no son sus opiniones (los modelos son amables, se parecen entre sí y no se juegan nada), sino **lo que les pasa**: dónde se atascan, qué no encuentran, qué falla, cuántos de 40 abandonan en el mismo paso. Por eso todo lo observado va con su evidencia (capturas y el paso exacto) y las opiniones van aparte, como hipótesis.

## El recorrido de una tanda

1. **Preparar** (Opus, solo lee el repo). Lee el corpus del proyecto (README, docs, specs, código, TODO, la guía) y propone:
   - un **resumen del producto** (qué es, para quién, sus recorridos principales);
   - el **entorno de pruebas**: la URL donde juegan los fantasmas y, si hace falta, el comando que levanta una copia aislada y el que prepara la entrada de cada fantasma (ver *Entorno*);
   - **N tipos de usuario**: quién es, qué quiere, qué sabe y qué no, sus **limitaciones** concretas (dispositivo, red, paciencia, lectura, accesibilidad), sus **patrones de comportamiento** y sus **objetivos** con cómo se sabe si lo logró; y un reparto de cuántos de cada tipo.
   La persona puede decirle qué quiere probar y cuántos fantasmas en total.
2. **Revisar** (la persona). La tanda queda en borrador: se edita a mano el resumen, el entorno y cada tipo; se cambia un tipo con una frase («más desconfiado») y lo reescribe Opus; se añade un tipo describiéndolo; se quitan; se cambia cuántos de cada uno. Nada se lanza sin «Lanzar».
3. **Lanzar**. Primero se crean las **personas** de cada tipo (una llamada por tipo: N personas distintas dentro de su tipo, con nombre y detalles). Después, cada fantasma es una ejecución de Claude Code con su modelo (*(decisión)* Haiku por defecto: hace mejor de usuario poco experto que Opus fingiéndolo), su ficha y solo las herramientas del navegador. Van varios a la vez (*(decisión)* 4 por defecto, de 1 a 10).
4. **Agrupar** (Opus). Junta las fricciones parecidas en hallazgos (fallo, fricción, opinión, lo que va bien) con cuántos fantasmas tropezaron y su evidencia; escribe el **informe** y propone **N acciones**. Las cuentas (cuántos logran cada objetivo, cuántos abandonan, pasos de media) las hace Foreman, no el modelo.
5. **Pasar al master**. Cada acción tiene «Pasar al Chat» (abre una conversación con el planificador, con la evidencia), y hay «Pasar todas» (una conversación con todas). El Chat decide los tickets.
6. **Repetir la tanda**. Crea otra con los mismos tipos, las mismas personas y el mismo entorno; su informe se compara con la anterior («antes lograban pagar 9 de 40; ahora 34»).

## El fantasma

- **Sin el código.** Su `cwd` es una carpeta vacía; no tiene ninguna herramienta de Claude Code (`--tools ""`), ni web, ni Foreman: solo el navegador (`mcp__foreman__*` con `FOREMAN_GHOST_RUN`). Su sistema solo lleva su ficha, sus objetivos y cómo comportarse.
- **El navegador** es un Chrome headless propio de cada fantasma, que dura toda su visita (`src/ghost-browser.ts`, por el protocolo de DevTools, sin dependencias; el `browse` de los agentes, `src/browser.ts`, abre uno por llamada). Ve la página como texto: lo visible, en orden, y cada cosa que se puede tocar con su número (`[12] botón «Pagar»`), marcando lo que está más abajo de la pantalla. Herramientas: `mirar`, `ir` (solo a direcciones del producto), `pulsar`, `escribir` (con `enviar` para pulsar Intro), `elegir` (desplegables), `tecla`, `desplazar`, `atras`, `esperar` (hasta 30 s, para respuestas lentas como la de un asistente), `anotar` (una fricción, un fallo, una opinión o algo que le gustó, en el momento) y `rendirse`.
- **Limitaciones reales.** El tipo dice su dispositivo (móvil o escritorio: tamaño de pantalla, táctil, agente de usuario), su red (normal o lenta, con latencia y ancho de banda limitados) y su paciencia (cuántas acciones aguanta; al acabarse, se le dice que termine). Lo que cambia lo que le pasa está en el navegador, no solo en el prompt.
- **Fuera del producto, nada.** El navegador solo carga páginas del origen del producto (y de los que se añadan a mano); los recursos de otros sitios (fuentes, CDN) sí cargan. 
- **Lo técnico, aparte.** Los errores de la consola, las excepciones y las respuestas 4xx/5xx de cada paso se guardan como evidencia para el informe, pero el fantasma no los ve: una persona no los vería.
- **Cada paso** guarda la acción, la URL, una captura (JPEG) y lo técnico. Al terminar, el fantasma da su veredicto con salida estructurada (`--json-schema`): cada objetivo (logrado, a medias, no lo logró, se rindió) y cómo, lo que sintió en una frase y sus opiniones.

## Entorno

*(decisión)* Los fantasmas nunca juegan en producción sin que la persona lo decida: crearían cuentas, pedidos o conversaciones de verdad. La preparación propone, y la persona aprueba al lanzar:

- `url`: dónde empieza. Puede llevar `{port}`.
- `start` (opcional): el comando que levanta una copia aislada. Corre en la raíz del repo, con `FOREMAN_GHOST_PORT` (un puerto libre) y `FOREMAN_GHOST_DIR` (una carpeta vacía de la tanda, para sus datos). Foreman espera a que la URL responda (hasta 2 min) y lo para al terminar.
- `perGhost`: una copia para cada fantasma (su puerto, su carpeta), cuando en una compartida se mezclarían sus datos: todos entrarían con la misma cuenta o en el mismo hogar. La propuso Opus al preparar Sosego, donde el modo local es un solo hogar.
- `setup` (opcional): un comando por fantasma (con `FOREMAN_GHOST_N` y `FOREMAN_GHOST_NAME`) cuya última línea es la URL de entrada de ese fantasma (por ejemplo, un enlace de invitación).
- `allow`: otros orígenes que puede visitar.
- `notes`: lo que la persona debe saber antes de lanzar. *(decisión)* La preparación tiene que avisar aquí si el producto llama a APIs de pago (un asistente con su clave de Anthropic, por ejemplo): los fantasmas gastan cuota del plan, pero el producto gasta su API. Debe proponer, si el producto lo permite, su configuración más barata.

Los comandos se enseñan tal cual, junto a «Lanzar».

## Datos

Tablas en el `SCHEMA` de `bus.ts`: `ghost_studies` (la tanda: estado, resumen, entorno, tipos, informe, hallazgos, acciones, métricas, la tanda anterior), `ghost_runs` (cada fantasma: tipo, persona, estado, veredicto) y `ghost_steps` (cada paso). Las capturas, en `<carpeta de la base de datos>/ghosts/<tanda>/<fantasma>/`. Estados de una tanda: `preparing`, `draft`, `running`, `aggregating`, `done`, `failed`, `cancelled`.

Las personas de cada tipo se crean al lanzar (Sonnet), sabiendo las que ya hay para no repetir nombres ni apellidos, y se guardan en la tanda.

Al reiniciar Foreman: una preparación o un informe cortados se repiten; una tanda en marcha sigue (los fantasmas cortados se dan por cortados y los que faltaban se lanzan).

## Panel

Pestaña **Fantasmas** (en Más): las tandas a la izquierda; a la derecha, la tanda según su estado (preparando, borrador para revisar, en marcha con cada fantasma y su última captura, el informe). Cada fantasma se abre en el panel lateral con sus pasos y capturas.

## Límites

*(decisión)* Como mucho 100 fantasmas por tanda, 12 tipos, 5 objetivos por tipo y 80 acciones por fantasma; 30 minutos por fantasma. Una tanda a la vez por proyecto.

## Probado

- Una tienda de prueba con dos trampas (un banner que en el móvil esconde «Comprar» y un teléfono con espacios rechazado con un «Dato no válido» sin decir el campo): los fantasmas encontraron las dos, y además que no se ve el precio final ni la franja de entrega. El informe corrigió la conclusión equivocada de un fantasma con lo que vivieron los demás.
- La preparación sobre Sosego, solo leyendo el repo: 30 fantasmas en 8 tipos (hijo que cuida a distancia, madre con prisa con red lenta, persona mayor, catalanohablante, baja visión, inglesa residente…), una copia local aislada (sin Telegram ni Google, los datos en la carpeta de la tanda) y el aviso del gasto de API del asistente.
