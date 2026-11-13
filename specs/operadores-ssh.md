# Especificación: operadores, agentes con una máquina por SSH

Estado: **implementado el 2026-11-11**, fases 1 a 4. Cómo se usa, en la [guía](../docs/guia.md) (*Máquinas y operadores*); lo que ven los agentes, en [docs/contract.md](../docs/contract.md) (*Operadores*).

**Diferencias con lo propuesto:**
- **El `ssh-agent` propio (§7) no se ha hecho.** Con todos los agentes corriendo con el mismo usuario del sistema, no añade una frontera de verdad: su socket y la clave serían igual de alcanzables que el fichero de secretos. Sí están la clave propia de cada máquina (§2.4) y el bloqueo de `ssh` y de la carpeta de secretos a los demás agentes. La frontera de verdad sería correr los agentes con otro usuario.
- **Pasar ficheros (§8, fase 4)** está hecho: `terminal_upload` y `terminal_download`, por la conexión maestra y solo dentro del repo.
- **Las órdenes del operador se ven en la consola con una cola** (`; __fm <id> $?`): es como Foreman sabe que acabaron y con qué código. Con tmux, la salida se lee con `tmux capture-pane`; sin él, del flujo de la consola.
- **Escribir en la consola toma el teclado** sin pulsar antes «Tomar el control» (ese botón también está), salvo mientras corre un comando del operador.
- **Las aprobaciones son preguntas del ticket** con «Ejecutar» y «No ejecutar», y no una tarjeta aparte. Mientras se ejecuta lo aprobado, el ticket queda en `awaiting: machine`.

**Decidido con la persona (2026-11-11):**
- **Credenciales.** La VPS puede entrar con usuario y contraseña. Se pide desde la consola, y el agente tiene que poder usarla siempre: para entrar, para reconectar y para `sudo`. Se resuelve guardándola Foreman, que la escribe por él sin que el agente la vea (§2.4).
- **Modo por defecto.** Un operador nuevo empieza en «Pide permiso».
- **tmux.** Si la VPS no lo tiene, se instala desde la ficha (§6).

## Acceso (2026-11-11)

Cómo entra Foreman en cada máquina (`machines.auth_method`, `auth_key`): lo que diga `~/.ssh/config`, la contraseña, la clave de Foreman o una de las claves de la persona en `~/.ssh`. Un cambio se prueba antes con un `ssh` aparte, sin el maestro (`ControlPath=none`) y, para las claves, con `PreferredAuthentications=publickey`, para que no cuente entrar con la contraseña. Solo se guarda si entra, y vale desde la próxima conexión. Desde la consola también se instala una clave en el `authorized_keys` y se retira la de Foreman. La frase de paso de una clave la contesta `bin/foreman-askpass` (`FOREMAN_SSH_PASSPHRASE`), distinta de la contraseña.

Los demás agentes tienen además vetado `~/.ssh` (leer y editar) y `ssh-keygen`. En su prompt sale qué máquinas hay y quién es su operador (`machinesNote`), para que no pidan SSH a la persona.

## Los consejeros y las máquinas (2026-11-11)

Los consejeros ven las máquinas sin ejecutar nada (`machines_list`, `machine_look`, `machine_log`). Si en la ficha de la máquina está marcado «Los consejeros pueden mirar» (`advisors_look`, apagado por defecto), lanzan con `machine_query` comandos que solo miran, por la conexión maestra y aparte de la consola del operador: sin terminal y sin escribir donde él trabaja. Cada consulta queda en `machine_commands` con `actor` = el consejero. Para cambiar algo, lo proponen al Chat (`propose_to_chat`), que se lo encarga al operador.

## 1. Qué es

Un **operador** es un agente del equipo con una máquina a su cargo, conectada por SSH. Recibe encargos como tickets (tuyos, del Chat o de otros agentes) y los hace en esa máquina. Solo él la usa. Su consola se puede abrir a un lado del panel para verla en directo y escribir en ella.

El primer caso: una VPS, con la consola abierta todo el tiempo, y la persona escribiendo también.

Lo que pidió la persona:
- N operadores, cada uno con su conexión.
- Solo ese operador se conecta a su máquina.
- Su consola se abre en un lateral del panel.
- La persona también escribe en ella.
- La conexión se queda abierta, no se abre y se cierra con cada encargo.

**Por qué es un agente del equipo y no un subagente.** Un subagente de Claude Code vive dentro de una ejecución y se acaba con ella, y hereda los permisos de quien lo lanza. Así, el agente padre podría hacer lo mismo que él, y nunca sería «el único que se conecta». Un operador, en cambio, es un agente más:
- es dueño de sus tickets;
- tiene su color y su forma de decidir;
- tiene herramientas que los demás no tienen.

## 2. La idea clave: la sesión es de Foreman

El operador **no** hace `ssh` desde su Bash. Foreman abre la sesión, la mantiene y la comparte:

```
          ┌──────────── Foreman (serve) ────────────┐
operador ─┤ mcp__foreman__terminal_*  ─┐            │
          │                            ├─► sesión ──┼──► ssh -tt vps ──► tmux «foreman»
persona ──┤ panel: consola (xterm.js) ─┘  (una por  │
          │                                operador)│
          └─────────────────────────────────────────┘
```

Lo que se gana:
- **Exclusividad.** Las herramientas de la terminal solo las tiene el operador. Ver el límite en §7.
- **Consola en vivo.** Lo que pasa en la sesión llega al panel tal cual. La persona y el agente ven la misma pantalla.
- **Persistencia.** La sesión no depende de que haya una ejecución en marcha. Sigue abierta entre encargos, con su carpeta, sus variables y lo que haya en marcha.
- **Claves fuera del alcance de los agentes.** Foreman usa el `ssh` del sistema, con el `~/.ssh/config`, las claves y el `known_hosts` de la persona. Ninguna clave pasa por un prompt, un chat ni la base de datos.

### 2.1 La conexión

- Se lanza `ssh -tt <host> -o ServerAliveInterval=30 -o StrictHostKeyChecking=yes`.
  - `<host>` es un alias de `~/.ssh/config` o `host[:puerto]`, con el usuario de la máquina delante (`usuario@host`) si tiene uno.
  - **Contraseña.** Si la máquina la pide, `ssh` la pregunta a Foreman con `SSH_ASKPASS` (§2.4); nunca se queda colgado esperando un teclado que no existe.
  - **Máquina nueva.** Con `StrictHostKeyChecking`, si la máquina no está en `known_hosts`, no conecta. La primera vez, el panel enseña su huella con «Confiar en esta máquina», y Foreman la añade a `known_hosts` con `ssh-keyscan`.
- **Recomendado: tmux en la VPS.** La sesión remota es `tmux new -A -s foreman`. Así sobrevive:
  - a un corte de red;
  - a un reinicio de Foreman (encaja con el reinicio sin perder estado que ya existe);
  - a que la persona cierre el panel.

  Al reconectar, Foreman vuelve a entrar en el mismo tmux y todo sigue donde estaba.

  Sin tmux también funciona, pero un corte pierde la carpeta, las variables y lo que esté en marcha.
- **Reconexión automática.** Si se cae, Foreman reintenta con espera creciente y lo enseña en el panel («reconectando…»). Un encargo en marcha recibe el error y decide.
- **Sin dependencias nativas.** No se usa `node-pty`: el terminal lo pone el lado remoto (`-tt`). El tamaño es fijo (por ejemplo, 140×40) y el panel lo adapta con xterm.js. Con tmux se ajusta con `resize-window`.

### 2.2 La consola en el panel

- **Dónde se abre.** Un panel lateral, como el detalle de un ticket, con un terminal de verdad: xterm.js, compilado con esbuild como el resto. Será la primera dependencia nueva del panel.
- **Cómo viaja.** La salida llega por el SSE del proyecto (o un SSE propio de la consola). Lo que teclea la persona va por POST.
- **Desde dónde se abre:**
  - el detalle de un ticket del operador: «Ver consola»;
  - el indicador de quién trabaja, cuando es un operador;
  - Agentes y Configuración;
  - y a pantalla completa en `#/console/<operador>`.
- **Encabezado:** la máquina, si está conectada, quién tiene el control, el modo, y «Cortar» (mata lo que corre, Ctrl+C) y «Desconectar».

### 2.3 Escribir tú: el control

La sesión es una sola y la comparten dos. Para no pisarse, el teclado lo tiene uno a la vez:

- **El agente** ejecuta comandos con sus herramientas (§3). Mientras uno está en marcha, la consola lo marca.
- **La persona** pulsa **«Tomar el control»** y escribe directamente:
  - Si había un comando del agente en marcha, sigue hasta acabar; la persona decide si lo corta.
  - Mientras tanto, las herramientas del agente responden «la persona está usando la consola» y él espera o deja el ticket esperando.
- **«Devolver»** le pasa el control de nuevo. El agente recibe una nota con lo que se ve en pantalla, por si la persona cambió algo.
- **Contraseñas** (por ejemplo, `sudo`): si Foreman tiene guardada la de la máquina, la escribe solo (§2.4). Si no, la escribe la persona con el control. El terminal no las muestra, así que no quedan ni en la pantalla ni en el registro.

### 2.4 Usuario y contraseña: el agente las usa sin verlas

La máquina puede entrar con usuario y contraseña, y el agente tiene que poder entrar, reconectar y usar `sudo` sin esperar a la persona. Pero si viera la contraseña, iría a su prompt, al modelo, a los registros de la ejecución y a todo lo que escriba. Por eso la guarda Foreman y es Foreman quien la escribe:

- **Dónde se guarda.** En `~/.config/foreman/secrets/<proyecto>/<operador>.json`, con permisos `600`, fuera del repo y de la base de datos. Nunca sale en el panel una vez guardada: solo «contraseña guardada · Cambiar · Olvidar».
- **Cómo se pide la primera vez.**
  - Al conectar, si la máquina pide contraseña y no hay ninguna guardada, la consola enseña encima del terminal, no dentro, los campos de usuario y contraseña. El usuario viene relleno con el que ha usado, y cambiarlo ahí lo cambia en la máquina, porque muchas veces la máquina quiere un usuario concreto. Si marca «Recordar», la contraseña se guarda solo cuando ha servido para entrar; una que no deja entrar se olvida.
  - Lo mismo si se pide en mitad de un encargo y no hay ninguna guardada: el ticket pasa a esperarte con «La VPS pide contraseña», y la consola enseña el campo.
- **Al entrar.** `ssh` la pide por `SSH_ASKPASS` a un pequeño programa de Foreman, que se la da. No pasa por el terminal.
- **Para `sudo`.** Foreman vigila la pantalla. Cuando aparece una petición de contraseña (`[sudo] password for …`, `Password:`) justo después de un comando del operador, la escribe él. Esas peticiones no muestran lo que se teclea, así que no queda en la pantalla, ni en el registro, ni en lo que lee el agente.
- **Lo que sabe el agente.** `terminal_status` le dice si hay contraseña guardada. Su protocolo le explica que Foreman la escribe por él, que nunca debe pedirla, escribirla ni intentar leerla, y que, si no hay ninguna guardada, deje el encargo esperando a la persona.
- **Mejor aún, una clave.** Tras la primera entrada con contraseña, la ficha ofrece «Usar una clave en vez de la contraseña»: Foreman crea una clave solo para esa máquina y la instala en su `authorized_keys`. Desde ahí entra con ella, y la contraseña queda solo para `sudo`.

## 3. Herramientas del operador

Solo aparecen en las ejecuciones del operador dueño de esa sesión. El servidor MCP sabe quién es cada ejecución.

| Herramienta | Qué hace |
|---|---|
| `terminal_run` | `command`, `timeout_seconds?`. Escribe el comando y espera a que acabe. Devuelve la salida (recortada si es larga) y el código de salida. Por dentro añade un marcador (`; echo __fm_<nonce>_$?`) para saber cuándo acaba; el panel lo oculta. |
| `terminal_send` | `keys`. Para lo interactivo: contestar una pregunta, Ctrl+C, salir de un programa. |
| `terminal_read` | Lo que se ve en pantalla ahora y lo último que salió. Para mirar después de un `send` o de un corte. |
| `terminal_status` | Si está conectada, quién tiene el control, si hay algo en marcha y en qué carpeta está. |

Además tiene las de cualquier agente: `complete`, `ask_human`, `create_ticket`… Los demás agentes le piden cosas abriéndole tickets. Por ejemplo: «mira por qué el servicio no arranca», o «despliega la versión X cuando acabe el build».

**Lo que el operador no tiene:** Bash local. Para lo que necesita en local (leer el repo para entender qué despliega) le basta Read, Glob y Grep. Así, todo lo que hace en la máquina pasa por la sesión, queda a la vista y se puede auditar.

## 4. Modos: cuánto puede hacer solo

Cada operador tiene un modo, que se cambia en el panel. Es su equivalente a la forma de decidir de los agentes:

| Modo | Qué hace el operador |
|---|---|
| **Solo mirar** | Solo ejecuta lo que está en una lista de comandos de consulta (`ls`, `cat`, `tail`, `journalctl`, `systemctl status`, `df`, `ps`, `docker ps`…, ampliable por operador). Lo demás se rechaza con una explicación. |
| **Pide permiso** (por defecto) | Los comandos de consulta, directos. Cualquier otro deja el ticket esperándote, con el comando exacto y su porqué. Pulsas «Ejecutar» o «No». Si lo apruebas, Foreman lo ejecuta y despierta al operador con el resultado. Es el mismo ciclo que `ask_human`, así que no hay una ejecución bloqueada esperando. |
| **Libre** | Ejecuta todo sin preguntar. Todo queda grabado, y «Cortar» o «Desconectar» lo paran al momento. |

La lista de consulta es una ayuda, no una frontera: `cat` puede leer un secreto, y una tubería puede esconder otra cosa. Por eso un comando con `;`, `&&`, `|` o redirecciones nunca cuenta como consulta en «Pide permiso».

## 5. Registro

- **Todo lo que sale en la sesión** se guarda por operador y por día en su carpeta de datos (`.foreman/terminals/<operador>/AAAA-MM-DD.log`), con un límite de tamaño.
- **Cada comando del agente** queda en los pasos del ticket, con el comando, el código de salida y la duración, como hoy las herramientas. Desde ahí se salta al trozo de consola de ese momento.
- **Lo que teclea la persona** no se guarda pulsación a pulsación; solo lo que sale en pantalla.

## 6. Configuración

Los operadores se crean en **Configuración → Máquinas**, y se guardan en la base de datos del proyecto, igual que los consejeros. Así valen también en los proyectos con `agent-bus.json` y no tocan su configuración.

| Campo | Notas |
|---|---|
| Nombre, color | Como un agente. |
| Máquina | Alias de `~/.ssh/config` o `host[:puerto]`. Escrito como `usuario@host`, el usuario pasa a su campo. |
| Usuario | Con el que entra. Vacío: el `User` de `~/.ssh/config` o, si no hay, el usuario local. |
| Papel | Su prompt: qué es esa máquina, qué corre, qué no tocar nunca. |
| Modelo | Por defecto, sonnet. |
| Modo | Solo mirar, Pide permiso o Libre. |
| tmux | Sí (por defecto) o no. Si «Probar conexión» ve que falta, ofrece «Instalar tmux». Detecta el gestor de paquetes (`apt-get`, `dnf`, `yum`, `apk`) y lo instala con `sudo`, usando la contraseña guardada si hace falta. Antes enseña el comando exacto. |
| Usuario y contraseña | Ver §2.4. Se piden la primera vez desde la consola; aquí solo se cambian u olvidan. |
| Comandos de consulta | Los que se añaden a la lista por defecto. |
| Arrancar al abrir Foreman | Si la sesión se abre sola o a mano. |

En la ficha, un botón **«Probar conexión»** comprueba tres cosas: que entra, que la máquina está en `known_hosts` y si tiene tmux. Si algo falla, explica cómo arreglarlo.

Como mucho, 10 operadores por proyecto.

## 7. Seguridad: lo que esto garantiza y lo que no

Todos los agentes corren con el mismo usuario del sistema que Foreman, así que la exclusividad no es absoluta:

- **Lo que sí garantiza.**
  - Solo el operador tiene las herramientas de la sesión.
  - El operador no tiene Bash local.
  - A los demás agentes, Foreman les niega `ssh`, `scp`, `sftp`, `rsync` y `mosh` en su Bash (con `disallowedTools`), y el protocolo se lo prohíbe.
- **Lo que no.** Un agente con Bash que quisiera saltárselo a propósito podría usar las claves de `~/.ssh` por otro camino.
- **Para cerrarlo de verdad:** una clave solo para esa máquina, protegida con contraseña y cargada en un `ssh-agent` propio de Foreman. Solo el proceso de Foreman conoce su socket, y no se pasa al entorno de los agentes. Así, aunque un agente viera la clave en disco, no podría usarla. Propongo dejarlo para una segunda fase, como opción en la ficha.
- **La contraseña guardada (§2.4)** tiene el mismo límite: está en un fichero del mismo usuario. Para que los demás agentes no la lean por descuido, a todos les niego leer `~/.config/foreman/secrets` (Read, Grep y `cat`/`grep` en Bash). Es un freno contra despistes, no contra alguien que se empeñe.

## 8. Fuera de esta versión

- Pasar ficheros (subir o bajar). Más adelante sería una herramienta `terminal_upload` con aprobación.
- Varias sesiones por operador, túneles y reenvío de puertos.
- Máquinas Windows.
- Operadores que comparten máquina.

## 9. Fases

1. **Sesión y consola.**
   - La conexión con tmux y la reconexión.
   - Usuario y contraseña: preguntarlos desde la consola, guardarlos, escribirlos al entrar y en `sudo`, y «Confiar en esta máquina».
   - «Instalar tmux».
   - La consola en el lateral y a pantalla completa. (Después, el 2026-11-11: un solo panel lateral que abre el botón redondo de la barra, con la lista de máquinas a su izquierda si hay más de una.)
   - La persona escribe y toma el control.
   - Configuración → Máquinas, con «Probar conexión».

   Ya se puede usar a mano, sin agente.
2. **El operador.**
   - Agente con tickets y las herramientas `terminal_*`.
   - Modos «Solo mirar» y «Libre».
   - Pasos en el ticket y registro.
   - Bloqueo de `ssh` en los demás agentes.
3. **Pide permiso.** La aprobación de comandos desde el ticket y desde la consola.
4. **Opcional.** El `ssh-agent` propio (§7) y pasar ficheros.

## 10. Preguntas abiertas

Ninguna. Las tres de la propuesta están respondidas arriba (tmux, modo por defecto y contraseña).
