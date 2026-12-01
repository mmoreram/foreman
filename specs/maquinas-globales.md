# Máquinas globales, asignadas a proyectos

Pedido el 17 de noviembre de 2026: la máquina de Sosego (la VPS de OVH) se quiere usar desde otros proyectos. Hasta ahora una máquina vivía dentro de un proyecto. Ahora vive en Foreman y cada proyecto se asigna las que usa, como los Cerebros.

## Qué es de la máquina y qué del proyecto

- **De la máquina** (global, en la raíz): su nombre, su color, la dirección y el usuario, si usa tmux, cómo se entra (Acceso: lo del `~/.ssh/config`, la clave de Foreman, una clave tuya o la contraseña) y sus secretos (la contraseña, la clave de Foreman, la frase de paso). Se guarda en `machines.db` y sus secretos, en la misma carpeta: `~/.config/foreman/secrets/machines/`.
- **De cada proyecto** (la asignación, en su base de datos): el operador que trabaja en ella (su papel y su modelo; su id es el de la máquina), **el modo** (solo mirar, pedir permiso o libre), los comandos de consulta propios, si se conecta sola al arrancar y si los consejeros pueden mirarla y qué. Una misma máquina puede ser «libre» en un proyecto y «solo mirar» en otro.

Al leer una máquina, el proyecto junta las dos partes: la sesión, los operadores, la cola de comandos y los consejeros siguen como estaban.

## Una conexión por proyecto

Cada proyecto con la máquina asignada abre su propia conexión SSH y su propia sesión de tmux, con su consola y su historial. Dos o tres conexiones a la misma máquina no son un problema para SSH.

- **El nombre de la sesión de tmux:** `foreman-<carpeta del proyecto>-<código>`, donde el código sale de este ordenador y de la base de datos del proyecto. No cambia al renombrar el proyecto, y dos Foreman distintos (el de otra persona contra la misma máquina y el mismo usuario remoto) no acaban en la misma sesión.
- **La sesión de antes** se llamaba `foreman` a secas. El proyecto que tenía la máquina (Sosego), la primera vez que se conecta, la renombra a la suya: no se pierde lo que hubiera en marcha.
- **Al quitar la máquina de un proyecto**, Foreman cierra su sesión de tmux (después de preguntar en el panel).

## En el panel

- **La raíz** tiene «Máquinas», como «Cerebros»: cada máquina con su dirección, su usuario y los proyectos que la tienen asignada; se cambia la conexión (afecta a todos) y se borra cuando ningún proyecto la usa.
- **Desconectar de todo** (en la tarjeta de la máquina, en la raíz, si algún proyecto la tiene conectada): cierra a la vez la conexión de cada proyecto. Siguen asignadas, y con tmux lo que corre en la máquina sigue; un comando de un operador a medias se corta.
- **Bloquear / Desbloquear** (pedido el 18 de noviembre de 2026): bloquear la desconecta antes de todos los proyectos (pidiendo confirmación si alguno la tiene conectada) y, mientras esté bloqueada, nadie se conecta: ni la persona desde una consola, ni la reconexión sola, ni «Conectar al arrancar», ni probar un Acceso, ni los operadores (su herramienta les dice que está bloqueada y que no insistan) ni los consejeros. El bloqueo es de la máquina (`locked` en `machines.db`) y cada conexión lo mira justo antes de abrirse. La consola de cada proyecto enseña «Bloqueada» y no ofrece Conectar.
- **Configuración → Máquinas** de cada proyecto: las asignadas, con su operador, su modo y lo demás del proyecto; **«Asignar una máquina»** elige una de las globales y pide el papel del operador; **«Nueva máquina»** crea una global y se la asigna a la vez. El Acceso (probar cómo entrar y guardarlo) se hace desde la consola de cualquier proyecto que la tenga: vale para todos.

## Migración

Al arrancar `serve`, cada máquina que estaba solo en un proyecto sube a la raíz con su conexión, su Acceso y sus secretos (se copian a la carpeta global y se borran los del proyecto), y queda asignada a ese proyecto con su modo y su operador de siempre. Es idempotente: si ya está en la raíz, no hace nada. Si dos proyectos tenían una máquina con el mismo id, la segunda se queda en su proyecto como estaba y se avisa en el registro.
