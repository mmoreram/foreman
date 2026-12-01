# Permisos

Pedido el 18 de noviembre de 2026: que Foreman pueda pedirle a la persona permiso expreso para algo, y que **solo ella** pueda darlo. El primer caso fue TikTok: el Chat respondía que no se podía publicar un vídeo «a mano», porque lo publicaba Foreman a una hora al azar dentro de la franja. Ahora, ante una orden expresa («súbelo ya»), el Chat pide el permiso y, en cuanto ella lo concede, Foreman lo publica.

## Qué es

Una petición con una línea («Publicar ya en TikTok «Uno»», «Borrar la rama release-2024 del remoto») y, si hace falta, el porqué. Sale en los avisos del panel, los primeros, con **Conceder** y **Denegar** (y **Ver el vídeo** o **Ver el chat** si viene de ahí). No hay más formas de decidirla:

- ni el supervisor (no responde «seguir» a un permiso, ni despierta un ticket que espera uno),
- ni un consejero (no tienen las herramientas), ni el Consejo,
- ni otro agente, ni un mensaje que diga que la persona está de acuerdo: el prompt de los agentes les dice que un permiso solo vale si `permission_status` lo da por concedido o si se lo dice Foreman con su número.

El servidor solo acepta la decisión desde el panel en un navegador: además de la cabecera `X-Foreman`, el navegador manda solo `Sec-Fetch-Site: same-origin` (`fromBrowser` en `server.ts`). Un `curl` de un agente no la lleva salvo que la falsifique a propósito: esto para un error o un agente al que un texto ha convencido, no a un programa empeñado en ello en este ordenador (el panel no tiene usuarios). La persona eligió que bastara con un botón.

## Herramientas

Todas las tienen los agentes en sus tickets y el Chat (no los consejeros, las acciones ni los fantasmas):

- `ask_permission`: `title` (una línea, 200 caracteres) y `detail` (opcional). Desde un ticket, el ticket espera (`awaiting: permission`, en marcha y sin despertar) hasta que ella decide, y entonces se despierta con la respuesta; si pidió varios, cuando los ha decidido todos. Desde el Chat, la respuesta llega a su conversación como «Tu permiso» (`author: foreman`, `via: permission`) y la despierta, como un aviso de `watch_tickets`.
- `permission_status`: los que ha pedido, o uno, y en qué están.
- `permission_withdraw`: retira uno suyo que aún espera.

## Permisos que hace Foreman

Algunos no son un sí o un no para el agente: son algo que el agente no puede hacer y que Foreman hace al concederlo (`action` distinta de `free`, con su manejador en `serve`: `Permissions.on`). Si al concederlo no se puede (la sesión de TikTok ha caducado, el vídeo ha cambiado), el permiso sigue esperando y la persona ve el error en el aviso.

- `tiktok_publish_now`: publicar ya un vídeo de TikTok. Lo piden `tiktok_submit` con `now: true` (uno nuevo) y `tiktok_publish_now` (uno ya pedido: esperando, aprobado para más tarde o fallido). Al concederlo, el vídeo queda aprobado con la hora de ahora (`payload.now`) y `serve` lo publica en la siguiente vuelta, fuera de la franja y del máximo al día; si falla, «Reintentar» lo vuelve a intentar ahora. Mientras espera el permiso, el aviso de siempre («Revisar») no sale: lo sustituye el del permiso, y aprobarlo desde la revisión es concederlo. Si el vídeo se cancela, se sustituye o se rechaza, el permiso se retira.

Lo que pasa al publicar un vídeo pedido desde el Chat (publicado con su enlace, fallido) llega a la conversación como nota, sin despertarla.

## Dónde está

`src/permissions.ts` (la tabla `permissions` está en el `SCHEMA` de `bus.ts`, y la espera del ticket en `Bus.awaitPermission` y `Bus.permissionDecided`), las herramientas en `mcp.ts` (`permissionTools`), los avisos y `/api/permissions/<id>/(grant|deny)` en `server.ts`.
