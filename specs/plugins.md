# Plugins

Pedido el 16 de noviembre de 2026: llevar a Foreman lo que Instabuilder hace con Instagram (publicar los posts que preparan los agentes) para usarlo en otros proyectos, como el primero de una serie de plugins.

## Qué es un plugin

Un servicio de fuera (Instagram, y más adelante otros) que Foreman conecta a un proyecto. El plugin no guarda las cosas del proyecto ni lee sus carpetas: cada proyecto guarda lo suyo donde y como quiera, y se conecta con el plugin siguiendo lo que este define. Cada plugin trae:

- **Su estándar**: qué datos le pasa un agente (para Instagram, qué es un post). Es la única forma de hablar con él.
- **Sus herramientas** para los agentes (`mcp__foreman__instagram_*`), en el MCP de Foreman: no es un servidor MCP aparte.
- **Sus credenciales**, que guarda Foreman en los secretos del proyecto (`~/.config/foreman/secrets/<proyecto>/plugins/<plugin>.json`, la misma carpeta que las de las máquinas). Ningún agente las ve: ni en los tickets, ni en los ficheros del proyecto, ni en el panel.
- **La gestión de lo que sale hacia fuera**, que siempre pasa por la persona: nada se publica sin su aprobación en el panel. Las peticiones se guardan en la base de datos del proyecto (`plugin_approvals`), con lo que el agente pasó.
- **Su configuración en Configuración → Plugins**: la sección es la lista de plugins, cada uno con su estado en una línea (activado, la cuenta, lo que espera); al pulsar uno, su configuración se abre en el panel lateral: activarlo, elegir sus agentes y conectar la cuenta, con las instrucciones para conseguir el token desplegables en el mismo panel.

Los plugins vienen con Foreman (`src/plugins.ts` y uno por plugin, como `src/instagram.ts`). No se instalan plugins de terceros: tendrían acceso a credenciales.

Cada proyecto conecta su propia cuenta. Un proyecto no puede usar la cuenta de otro.

### Desactivar, desconectar y borrar

Son tres cosas distintas:

- **Desactivar** quita el plugin del `foreman.json`: sus agentes dejan de tener sus herramientas. En un proyecto de antes del nombre (`agent-bus.json`) el panel no lo cambia; lo explica y propone desconectar.
- **Desconectar** (`disconnect`) deja la clave, el token o la sesión en este ordenador, apagado (`off` en el secreto, con cuándo; `src/kept.ts`):
  - Para todo lo que lo usa (herramientas, publicadores, widgets, avisos), `read<Plugin>Secret` no da nada, como si no estuviera conectado. Lo aprobado espera.
  - El panel lo enseña desconectado, con **Volver a conectar** (`reconnect`: vuelve tal cual, sin pegar nada ni iniciar sesión, y sin comprobarlo con el servicio) y la opción de borrarlo.
  - En TikTok, YouTube y X la sesión sigue en su perfil de Chrome.
- **Borrar** (`forget`: «Borrar la clave», «Borrar el token», «Cerrar la sesión») lo quita de este ordenador. En TikTok, YouTube y X borra también el perfil de Chrome.

Hasta el 19 de noviembre de 2026, desconectar borraba.

**Un plugin nuevo** tiene que hacer lo mismo:
- su secreto lleva `off`; su `read<Plugin>Secret` pasa por `live` y hay un `kept<Plugin>Secret` para el panel (`src/kept.ts`);
- tiene `disconnect`, `reconnect` y `forget`, con sus rutas (`/api/<plugin>/disconnect|reconnect|forget`);
- su `view()` da la conexión guardada, con `off`;
- en el panel usa `Disconnected` (`panel/src/plugins.tsx`).

`test/plugins-disconnect.test.ts` recorre `PLUGINS`: falla (y `tsc` también) hasta que el plugin nuevo esté en él y cumpla.

## En el `foreman.json`

```json
"plugins": {
  "instagram": { "agents": ["director"] }
}
```

`agents`: los agentes que tienen las herramientas del plugin (en sus tickets y en el Chat). Por defecto, los planificadores. `"instagram": true` lo activa con eso. Sin `plugins`, el proyecto no tiene ninguno. Configuración → Plugins escribe esto con `settings.ts`, como los servidores MCP.

## Instagram

### Qué es un post

Lo que el agente le pasa a `instagram_submit`:

- `title`: un nombre corto para reconocerlo (120 caracteres).
- `caption`: el texto exacto que se publica, hashtags incluidos. Como mucho 2.200 caracteres y 30 hashtags.
- `images`: las rutas de las imágenes en el proyecto (relativas a su raíz, nunca fuera de él), en orden. JPEG de 1080×1350 (4:5), entre 1 y 10, hasta 8 MB cada una. Una sola se publica como post suelto; varias, como carrusel. Cómo se hacen no es cosa del plugin.
- `slot` (opcional): cuándo sale, en ISO 8601 con desfase. Sin él, en cuanto se aprueba.
- `ref` (opcional): cómo lo llama el proyecto (su carpeta, su id), para reconocerlo en lo que vuelve. Una petición nueva con la misma `ref` sustituye a la que había sin publicar.

Al pedirlo, Foreman copia las imágenes (junto a la base de datos del proyecto, `.foreman/plugins/instagram/<petición>/`). Lo que la persona ve y aprueba es esa copia, y es lo que sale: si el proyecto cambia sus ficheros después, no afecta, y para cambiar el post se pide otra vez. La copia se borra cuando el post sale, se rechaza o se cancela. Como la copia está junto a la base de datos, donde los agentes pueden escribir, Foreman guarda su huella (el caption, la hora y los bytes de cada imagen) y la comprueba al aprobarlo y antes de publicarlo: si no coincide, no lo aprueba ni lo publica. Lo mismo con el vídeo de TikTok (el caption, el día y el vídeo); y como el vídeo se sube unos segundos después de comprobarlo, Foreman lo lee una vez, comprueba esos bytes y sube una copia de ellos que deja en los secretos del proyecto (donde los agentes no escriben), y que borra al terminar.

### Reels

Pedido el 18 de noviembre de 2026, para publicar un mismo vídeo en varias plataformas. En vez de `images`, el agente pasa `video` (la ruta de un MP4 o MOV del proyecto, hasta 300 MB; vertical 9:16, de 3 s a 15 min) y sale como reel, también en el feed (`media_type: REELS`, `share_to_feed`). Va por el mismo camino que las imágenes: Foreman copia el vídeo al pedirlo (`reel.mp4`), lo sube al mismo almacenamiento, Instagram lo lee de ahí y lo procesa (hasta 20 minutos) antes de publicarlo, y después se borra. La revisión enseña el vídeo.

### Herramientas

- `instagram_standard`: lo anterior, para leerlo antes de preparar un post.
- `instagram_check`: comprueba un post con los mismos datos que `instagram_submit`, sin pedir nada.
- `instagram_submit`: pide la aprobación. Devuelve el número de la petición.
- `instagram_posts`: las peticiones y en qué están (esperando, aprobado, publicado con su enlace, rechazado con el motivo, fallido con el error, cancelado), filtrando por estado o por `ref`.
- `instagram_cancel`: cancela una que no ha salido.
- `instagram_status`: la cuenta conectada, sus contadores y cuándo caduca la conexión.
- `instagram_stats`: las métricas de lo publicado (por `id` o `ref`; sin ninguno, todo) o de cualquier post de la cuenta por su dirección (`url`: instagram.com/p/… o /reel/…, entre sus últimos 100). La API solo deja leer las de la cuenta conectada. Las devuelve; el proyecto las guarda donde quiera.

No hay herramienta para publicar: publica Foreman. El prompt de los agentes con el plugin les dice que existe, que lo que pase les llega al ticket para apuntarlo en sus posts, y que no publican nunca.

### Aprobar y publicar

1. El agente pide la aprobación con `instagram_submit`.
2. Sale un aviso en el panel. **Revisar** abre el post como lo verá Instagram (las imágenes en carrusel y el caption, `#/instagram/<id>`) con **Aprobar** y **Rechazar**. El motivo de un rechazo le llega al agente en su ticket como palabras de la persona y lo despierta (si estaba cerrado, se reabre). Aprobar y **Reintentar** solo los acepta el servidor desde el panel en un navegador (`fromBrowser`, como los permisos de `specs/permisos.md`), en Instagram, TikTok, YouTube, X y un grupo (`/api/videos/<grupo>/approve`): un agente con `curl` no puede aprobar lo suyo.
3. A la hora del `slot` (o enseguida, si no lo hay), `serve` lo publica (cada 30 s mira lo que toca; con `--no-dispatch` no publica nada).
4. Mientras espera y una vez aprobado, el post sale en **Programados** (la pestaña que antes se llamaba Autopilot), en la lista y en el calendario, junto a las programaciones: al pulsarlo se abre su revisión.
5. Lo que pasa llega como nota al ticket desde el que se pidió (aprobado, publicado con su enlace, fallido con el error), sin despertarlo: el agente lo apunta en su post la próxima vez. Un fallo sale como aviso con **Reintentar**, **Ver**, **Ya se publicó** y **Cancelar** (lo mismo en su revisión). «Ya se publicó» es para cuando sí ha salido (a mano, o el intento publicó aunque diera error): queda como publicado, con el enlace si la persona lo pone (solo http o https), y «Cancelar» lo deja cancelado. En los dos casos Foreman no lo vuelve a intentar, borra su copia y se lo dice al agente en una nota, sin despertarlo. Vale para Instagram, TikTok, YouTube y X (`POST /api/<plugin>/<id>/published`, con `url` opcional, y `/cancel`).

### Nunca dos veces

Meta a veces responde con un error (su límite de peticiones, «Application request limit reached») a una publicación que sí ha salido. El 15 de noviembre de 2026, con el script de antes, eso hizo que un post de Rondalla saliera varias veces: cada «Reintentar» volvía a publicarlo. Por eso el plugin:

- **Antes de cada intento** mira las últimas publicaciones de la cuenta (`/me/media`, o `/<id>/media` con Unified login). Si ya hay una con el mismo caption publicada después de pedirse, la da por publicada y no publica nada. Si no puede mirarlo, no publica: falla con el motivo.
- **Guarda el contenedor** (lo que Instagram prepara antes de publicar, `containerId` en el resultado) antes de publicarlo. Un reintento publica ese mismo contenedor, que Meta no publica dos veces, en vez de preparar otro; si Instagram dice que ya está publicado, lo busca en la cuenta.
- **Si Meta da error al publicar**, vuelve a mirar la cuenta antes de darlo por fallido.
- **Pregunta menos:** el estado del contenedor se mira cada vez más espaciado (empezando a los 3 s y hasta 30 s, durante 5 minutos como mucho), en vez de cada 3 s. Con el límite de peticiones, el error dice que hay que esperar una hora antes de reintentar.

### Las imágenes en internet

Instagram solo publica imágenes que estén en una dirección pública, y Foreman funciona en un ordenador sin una. Al publicar, el plugin sube las imágenes con un nombre al azar a una dirección que acepta PUT (el enlace pre-autenticado de un bucket, como el que ya usa Instabuilder), comprueba que se leen, y después de publicar intenta borrarlas (si el almacenamiento no deja, que lo limpie su propia regla). Se pone en Configuración → Plugins de cualquier proyecto y la comparten todos (`~/.config/foreman/secrets/plugins/storage.json`); el panel solo enseña a qué servidor va y cuándo caduca. Esto no tiene nada que ver con cómo se hacen las imágenes: solo es el paso para que Instagram pueda leerlas.

### La conexión

En Configuración → Plugins → Instagram, la persona pega el token de la cuenta, con las instrucciones para conseguirlo desplegables en el mismo panel. Meta tiene dos formas, y Foreman acepta las dos (`api` en el secreto):

- **Unified login** (`facebook`): la única que Meta da a las apps nuevas desde 2026. La app tiene que pertenecer a un portfolio empresarial; el token se usa en `graph.facebook.com` (`FOREMAN_FACEBOOK_API`, por defecto `v27.0`), la cuenta se saca de `/me/assigned_instagram_accounts` y, por defecto, no caduca. Si esa lista sale vacía, a la configuración le falta `business_management`.
- **Inicio de sesión de Instagram** (`instagram`): la de las apps antiguas, como la de Rondalla. Se usa en `graph.instagram.com`, vale 60 días y Foreman la renueva sola cuando tiene más de una semana.

Al conectar, Foreman prueba primero la de Instagram y luego la de Unified login, lo guarda en los secretos del proyecto y el panel enseña qué tipo es y el error si no ha podido renovarlo. Las rutas para publicar y para las métricas son las mismas en los dos; solo cambia la dirección.

### Cuando Meta bloquea el acceso

El 19 de noviembre de 2026 Meta bloqueó la cuenta que hay detrás de la app y las tres cuentas de Instagram conectadas dejaron de responder a la vez: `API access blocked.`, código 200, subcódigo 5258005, incluso para lecturas. Foreman seguía llamando (el widget cada 30 min, cada post al llegar su hora) y cada post contaba como un fallo. Desde entonces:

- **Los errores de Meta, en castellano y con qué hacer** (`metaMessage`), con las palabras de Meta entre comillas:
  - bloqueo del acceso (200 con «access blocked» o el subcódigo 5258005);
  - bloqueo por sus normas (368);
  - token caducado o revocado (190);
  - límite de peticiones (4, 17, 32 y 613);
  - falta de permisos (10, o 200 sin bloqueo).
- **Pausa.** Un bloqueo o un token que ya no vale pone la conexión en pausa (`paused` en el secreto, con cuándo y por qué). Lo detecta cualquier llamada: al publicar, el widget de seguidores, `instagram_status` e `instagram_stats`, o la renovación del token. Mientras dura:
  - Foreman no hace ninguna llamada a Meta: ni publica, ni lee seguidores, ni estadísticas, ni renueva.
  - Las herramientas de los agentes dicen que está en pausa y por qué.
  - Un post al que le pilla el bloqueo vuelve a «aprobado», con el contenedor que tuviera preparado. Ni falla ni se avisa al agente.
- **Un solo aviso** en el panel, en vez de uno por post, con «Ya está desbloqueado». Configuración → Plugins → Instagram enseña lo mismo.
- **«Ya está desbloqueado»** (`resume`, `/api/instagram/resume`) hace una sola lectura (los seguidores):
  - si Meta deja entrar, quita la pausa y lo aprobado sale en la siguiente vuelta, mirando antes si ya estaba en la cuenta;
  - si no, sigue en pausa y dice que sigue bloqueado.
  - Volver a conectar la cuenta también quita la pausa.

## TikTok, YouTube y X: vídeos con Chrome

TikTok, YouTube (Shorts) y X publican igual, con Chrome y la sesión de la persona, porque ninguna de sus APIs deja publicar en público a una herramienta como esta sin una auditoría (en YouTube, los vídeos subidos por una app sin auditar se quedan en privado). Lo común está en `src/video.ts` (`VideoPublisher`, las herramientas, el estándar, la hora, la sesión y los permisos de «publícalo ya») y `src/studio.ts` (el navegador). Lo de cada página, en su conductor (`VideoDriver`): `tiktok.ts` (con `tiktok-browser.ts`), `youtube.ts` y `x.ts`. Cada una tiene sus herramientas (`<plataforma>_standard`, `_check`, `_submit`, `_publish_now`, `_posts`, `_cancel`, `_status`), su franja y su máximo al día en el `foreman.json` (`"youtube": { "agents": [...], "window": {...}, "perDay": 1 }`), su sesión (`plugins/<plataforma>.json` y `plugins/<plataforma>-chrome` en los secretos del proyecto) y su sitio en Configuración → Plugins, en la revisión (`#/youtube/<id>`, `#/x/<id>`) y en Programados. Lo de abajo de TikTok (la hora, publicar nunca dos veces, la verificación, «publícalo ya») vale para las tres.

**La miniatura** (`cover`, pedido el 18 de noviembre de 2026): una imagen del proyecto (JPEG o PNG de hasta 2 MB, con la proporción del vídeo) que va con él, copiada y sellada igual que el vídeo (entra en su huella) y que se ve en la revisión. Cada conductor dice qué puede hacer con ella (`cover.can`): TikTok la sube en «Editar portada» → «Subir portada» → «Confirmar»; YouTube, si YouTube Studio ofrece subir miniatura (a muchos Shorts no se la ofrece desde el ordenador, y las personalizadas piden el canal verificado); X no deja ponerla. Donde no se puede, el vídeo sale igual y la nota que llega al agente lo dice («Sin tu miniatura: …»). Si el cuadro de la portada de TikTok no está como espera, lo cierra y sigue sin ella; si no consigue cerrarlo, para. Pedir un vídeo sin miniatura donde la plataforma la acepta funciona, pero la respuesta le recuerda al agente que cada vídeo lleva la suya. En Instagram, la portada de un reel es un JPEG y va como `cover_url`, por el mismo almacenamiento.

Antes de publicar, Foreman comprueba la duración de un MP4 o MOV (su cabecera `mvhd`): un Short, hasta 3 minutos (más largo, YouTube no lo trata como Short); en X, hasta 140 s.

### YouTube Shorts

Lo que el agente le pasa a `youtube_submit`: `title` (el nombre en el panel, no se publica), `video_title` (el título del Short: una línea, 100 caracteres, sin `<` ni `>`), `description` (opcional, 5.000), `video` (MP4, MOV o WebM, hasta 2 GB y 3 minutos), `day` y `ref`. **El canal.** Una cuenta de Google puede tener varios canales, y YouTube Studio abre el último que se usó. Por eso el canal del proyecto se pone en Configuración → Plugins → YouTube (`"youtube": { "channel": "@micanal" }`): su @nombre, su id (`UC…`) o una dirección que los lleve. Con el @nombre, Foreman abre antes `youtube.com/@nombre` con la sesión de la persona y saca el id de su dirección canónica (`/channel/UC…`). Cada página de Studio la abre por la dirección del canal (`/channel/<id>/…`) y comprueba que Studio se ha quedado en él; si abre otro, lo vuelve a intentar por la dirección y, si sigue en otro, para sin subir nada diciendo qué canal ha abierto. Lo comprueba otra vez antes de elegir el fichero y antes de publicar. Sin canal no se puede pedir, aprobar ni publicar (pedido el 18 de noviembre de 2026, al ver que publicaba en otro canal de la misma cuenta).

Publica en YouTube Studio (`studio.youtube.com`): abre el canal, la subida (`/channel/<canal>/videos/upload?d=ud`), sube el vídeo, escribe el título y la descripción (borrando el nombre del fichero que pone YouTube), marca «No, no es contenido creado para niños», pasa los pasos con «Siguiente», lo pone en «Público», espera a que termine de subirse y pulsa «Publicar». El enlace (`youtube.com/shorts/<id>`) lo saca del diálogo de «Vídeo publicado». Si al publicar YouTube aún lo está procesando, en vez de ese diálogo sale «Video processing» (o «Procesando vídeo»), solo con «Cerrar» y sin enlace: eso también cuenta como publicado (se hace público al terminar), y el enlace lo busca en la lista del canal. El 18 de noviembre de 2026, sin esto, Foreman se quedó esperando una verificación que no existía. Nunca dos veces: antes mira las listas de Shorts y de vídeos del canal; uno con el mismo título cuenta como publicado, salvo un borrador (lo que deja un intento que no llegó a publicar). La sesión: la persona entra con la cuenta de Google que gestiona el canal (cookies `LOGIN_INFO`, `SID`).

### X

Lo que el agente le pasa a `x_submit`: `title` (el nombre en el panel), `text` (el texto exacto: 280, contados como X, con un enlace como 23 y un emoji o un carácter chino como 2), `video` (MP4 o MOV, hasta 512 MB y 140 s), `day` y `ref`. Publica en `x.com/compose/post`: sube el vídeo al `fileInput`, escribe el texto, espera a que X lo procese y pulsa «Postear»; el enlace lo saca del aviso «Tu post se ha enviado». En X, Escape cierra el post entero y Enter (o Tab) eligen una sugerencia de # o @: para cerrar las sugerencias antes de un salto de línea escribe un espacio (queda al final de esa línea, invisible). Al terminar de escribir intenta cerrarlas quitando el foco del texto, pero en x.com siguen abiertas, con una capa transparente sobre toda la página que solo sirve para cerrarlas: tapan «Post» y su primer clic solo las cierra (el 18 de noviembre de 2026 un post se quedó sin publicar por eso hasta que la persona lo pulsó, y otro falló con «no encuentro el botón de publicar»). Antes de pulsar «Post» mira si algo lo tapa y, si es así, pulsa donde eso las cierra sin elegir nada: la capa (el sitio de «Post», si no es una sugerencia) o un hueco vacío del post, nunca una sugerencia, el texto, un botón o un enlace; después comprueba que el texto sigue igual. Si «Post» sigue tapado o el texto ha cambiado, para y no publica. Con «Post» libre, y si al cabo de unos segundos el post sigue ahí, con su texto y el botón activo y sin el aviso de enviado, X no tomó el clic: lo pulsa una vez más. Nunca dos veces: antes mira los posts del perfil; uno que empieza igual (sin contar los enlaces, que X acorta) cuenta como publicado. La sesión: la cookie `auth_token`.

Las páginas de YouTube Studio y de x.com están imitadas en `test/video-platforms.test.ts` con lo que leen los conductores; las de verdad cambian, y lo primero es probar cada una con la cuenta de la persona.

## TikTok

Pedido el 17 de noviembre de 2026: lo mismo que Instagram, para TikTok, y que cada vídeo salga a una hora distinta dentro de una franja («todas las noches de 7 a 8, pero siempre a horas al azar»).

### Por qué con un navegador

La API oficial (Content Posting API) solo publica en privado (`SELF_ONLY`, con la cuenta privada) para las apps que TikTok no ha auditado, y sus normas ponen como ejemplo de lo que no aceptan «una herramienta para subir contenido a las cuentas que gestionas tú o tu equipo». Con la API, lo único posible sería dejar borradores. La persona eligió publicar con su propia sesión en el Chrome de su ordenador, sabiendo que va contra las condiciones de TikTok y que el riesgo es para la cuenta. No es indetectable, ni se presenta así.

### Qué es un vídeo

Lo que el agente le pasa a `tiktok_submit`: `title` (120), `caption` (el texto exacto, 2.200 caracteres), `video` (la ruta en el proyecto: MP4, MOV o WebM, reconocido por sus primeros bytes, hasta 512 MB), `day` (opcional, AAAA-MM-DD) y `ref` (opcional, como en Instagram). No hay hora: la elige Foreman. Foreman copia el vídeo (`.foreman/plugins/tiktok/<petición>/`) y lo aprobado es esa copia. Herramientas: `tiktok_standard`, `tiktok_check`, `tiktok_submit`, `tiktok_publish_now`, `tiktok_posts`, `tiktok_cancel` y `tiktok_status`.

### Publicar ya, por orden de la persona

Pedido el 18 de noviembre de 2026: el Chat decía que no se podía subir un vídeo «a mano». Ante una orden expresa («súbelo ya»), el agente pasa `now: true` a `tiktok_submit` (o usa `tiktok_publish_now` con el número de uno ya pedido) y Foreman le pide a la persona un permiso expreso (`specs/permisos.md`). En cuanto lo concede en el aviso, Foreman lo publica en la siguiente vuelta, fuera de la franja y del máximo al día. Solo con una orden suya; el resto sigue la franja.

### La hora

`"plugins": { "tiktok": { "agents": [...], "window": { "from": "19:00", "to": "20:00" }, "perDay": 1, "aiLabel": false, "location": "Barcelona" } }` (los dos últimos, opcionales; sin `aiLabel`, la etiqueta de IA se pone), en la zona del proyecto; se cambia en Configuración → Plugins → TikTok. Al aprobar, `pickSlot` elige un instante al azar dentro de la franja del día pedido, o del primero que quepa: nunca en un día que ya tiene `perDay`, nunca a menos de 4 minutos de la hora del día de los 7 anteriores, ni a menos de 20 minutos de otro del mismo día, ni antes de 10 minutos desde ahora. Si 20 intentos al azar no encuentran hueco, elige al azar entre los minutos libres de la franja; si no queda ninguno, pasa al día siguiente. Si Foreman no estaba en marcha cuando tocaba y la franja ya ha pasado, lo pasa a la siguiente y se lo dice al ticket. «Reintentar» elige otra hora en la franja.

### La sesión

En Configuración → Plugins → TikTok, **Iniciar sesión** abre Chrome (`tiktok-browser.ts`) con un perfil solo para el proyecto (`~/.config/foreman/secrets/<proyecto>/plugins/tiktok-chrome`) en la página de entrada de TikTok. La persona entra como siempre; Foreman mira las cookies cada 2 s y, cuando aparece `sessionid`, guarda que hay sesión (`plugins/tiktok.json`: la cuenta como ella la nombró, cuándo y hasta cuándo vale la cookie) y cierra la ventana. Foreman nunca ve la contraseña ni guarda las cookies fuera del perfil. «Cerrar la sesión» borra el perfil.

### Publicar

Cada 30 s, `serve` mira lo que toca; de uno en uno (Chrome no abre el mismo perfil dos veces) y nunca con `--no-dispatch`. Chrome lo lanza Foreman, en una ventana visible, sin el modo de automatización (`navigator.webdriver` es falso sin parches). El orden:

1. Abre TikTok Studio y espera como una persona (3–6,5 s). Si no hay sesión, falla diciéndolo.
2. **Nunca dos veces:** mira la lista de publicaciones (`/tiktokstudio/content`). Si ya hay una con el principio del caption, la da por publicada sin subir nada. Una cuenta sin publicaciones dice solo «Aún no hay publicaciones» (o «Cargar el primer vídeo»): eso cuenta como lista leída y vacía (el 18 de noviembre de 2026 el primer vídeo de una cuenta nueva no salió por no reconocerlo). Si no puede leer la lista, no publica.
3. Sube el vídeo al `<input type="file">` de la página (sin el diálogo del sistema) y espera a que termine (hasta 15 minutos).
4. Pone el cursor en la descripción y comprueba que está dentro antes de seleccionar nada (si no, vuelve a pulsar; con el cursor fuera, Ctrl+A seleccionaría la página entera, como pasó el 18 de noviembre de 2026), borra lo que TikTok pone (el nombre del fichero) y escribe el caption carácter a carácter (un emoji cuenta como uno), a 60–140 ms; antes de cada salto de línea y al final cierra las sugerencias de # y @. Comprueba que el texto ha quedado exactamente igual; si no, no publica.
Después, si hay miniatura, la pone («Editar portada»: solo cuenta el cuadro que aparece con ese clic). Justo antes de publicar vuelve a comprobar que el texto es el aprobado.
5. Comprueba que «¿Quién puede ver este vídeo?» está en «Todos»; si no, lo cambia, y si no puede, no publica.
   - Salvo con `"aiLabel": false` (la etiqueta va activada por defecto desde el 2026-11-26: con ella apagada, Bad Sad Banana siguió sacando vídeos sin etiqueta, y TikTok le puso la suya al de la paella y lo dejó en 0 visitas), activa «Contenido generado por IA» y confirma su diálogo; si no la encuentra o no se queda activada, no publica. TikTok deja fuera de «Para ti» el contenido de IA que va sin etiqueta: el 2026-11-20, los vídeos de Bad Sad Banana subidos por Foreman sin ella se quedaron en 0–4 visitas, y el subido a mano con la etiqueta (`aigcLabelType: "1"` en su página) en 166.
   - Con `"location": "Barcelona"`, la escribe en «Ubicación» y elige el primer lugar que ofrece TikTok que empiece así. Si no puede, el vídeo sale igual, y lo dice en la nota y en la revisión (`result.warnings`).
6. Espera 3–5 s, apunta que va a pulsar (`clickedAt`) y pulsa Publicar. Si TikTok pide confirmar («Publicar ahora»), lo confirma.
7. Si en 20 s no confirma o sale una verificación (CAPTCHA), deja la ventana abierta, avisa en el panel y en el escritorio (`notify-send`) y espera hasta media hora a que la persona lo resuelva. Si no confirma, mira otra vez la lista antes de darlo por fallido. Si Chrome se cierra después de pulsar (la persona cierra la ventana o Chrome se cae), abre otro y mira la lista antes de darlo por fallido; si no puede mirar o aún no aparece, lo dice sin afirmar que no ha salido.

Lo busca todo por lo que lee una persona, en castellano o en inglés. Si algo no está como espera, para con una captura de la pantalla (`pantalla.png`, junto a la copia), que se ve en la revisión del vídeo. Un fallo después de pulsar Publicar lo dice, y el reintento vuelve a mirar la lista antes de nada.

### En el panel

Como Instagram: un aviso por vídeo que espera, la revisión (`#/tiktok/<id>`, con el vídeo, el caption y cuándo sale), el aviso del fallo con **Reintentar**, y el vídeo en Programados (los que esperan, el día pedido; los aprobados, su hora). Mientras publica o espera una verificación, el panel dice en qué paso está.

### Por hacer

- Las métricas (habría que leerlas de TikTok Studio).
- Los carruseles de fotos.

### Estadísticas de un post

`<plataforma>_stats` (`tiktok_stats`, `youtube_stats`, `x_stats`) da las cifras de un post leyendo su página pública con el Chrome de la cuenta del proyecto: de uno que publicó Foreman (`id`, o `ref` para todos los publicados con ella) o de cualquier post público de la plataforma, de esta cuenta o de otra (`url`). Como solo `serve` puede abrir ese Chrome (el mismo perfil que publica, y Chrome no deja abrirlo dos veces), la herramienta deja la petición en `plugin_reads` y espera: el publicador de cada plataforma la coge cada 3 s cuando no está publicando ni con la sesión abierta (`VideoPublisher.read`), la lee y deja el resultado. Si en 2 minutos nadie la ha cogido (Foreman parado, o con `--no-dispatch`) lo dice. Mientras lee, Configuración → Plugins enseña «Leyendo las estadísticas…».

- **TikTok:** la página del vídeo (`tiktok.com/@cuenta/video/<id>`): los datos que lleva (`__UNIVERSAL_DATA_FOR_REHYDRATION__`, exactos: visualizaciones, me gusta, comentarios, compartidos, guardados, reposts, la cuenta y la fecha) o, si no están, los contadores de la pantalla («1,2 K»).
- **YouTube:** la página del vídeo (`watch?v=<id>`, desde cualquier dirección: un Short, youtu.be o la de Studio): las visualizaciones (exactas, de los datos del reproductor), los me gusta (la etiqueta del botón) y los comentarios (su cabecera, que carga al bajar).
- **X:** la página del post (`x.com/cuenta/status/<id>`): la etiqueta de su fila de botones («3 respuestas, 2 reposts, 10 Me gusta, 1 elemento guardado, 456 reproducciones») o, si no, el número de cada botón (sin número, cero).

Un vídeo de Foreman sin su dirección guardada (TikTok a veces no la da al publicar) se busca en la lista de la cuenta, como para no publicar dos veces, y desde entonces se guarda. Un post que la plataforma dice que no existe, o una página sin cifras, se dice en su línea, sin inventar nada. Son lecturas de páginas: al probarlas con las cuentas de verdad pueden hacer falta ajustes, como pasó al publicar.

## Un vídeo en varias plataformas

Pedido el 18 de noviembre de 2026: que si la persona pide un vídeo, los agentes lo preparen una vez y Foreman lo suba a cada plataforma con su plugin. Que salgan a la vez no importa: cada una sale a su hora.

`video_submit` (en `src/crosspost.ts`), para el agente que tiene más de uno de TikTok, YouTube, X e Instagram: el `title`, el `video`, la `ref`, el `day` y, por cada plataforma, un objeto con su texto (`tiktok: { caption }`, `youtube: { video_title, description }`, `x: { text }`, `instagram: { caption, slot }`). Comprueba todas antes de pedir nada: si algo no cumple en una (el texto de X es largo, una cuenta no está conectada, el vídeo dura más de lo que acepta una), no pide ninguna y dice todo lo que falla. Si cumplen, crea la petición de cada plugin (las mismas que `<plataforma>_submit`, unidas por `payload.group`): el resto es de cada plugin (la copia, la hora, nunca dos veces, lo que vuelve al ticket). `video_posts` dice en qué está cada una.

En el panel, un aviso por grupo («quiere publicar «Receta» en TikTok, YouTube, X e Instagram») con **Revisar** y **Aprobar en todas**; en la revisión de cada plataforma, una franja con las demás, cómo va cada una, **Aprobar en todas** y **Rechazar todas…** (`/api/videos/<grupo>`). Con `now: true`, un solo permiso (`videos_publish_now`) que al concederlo lo publica ya en todas.

## Gemini (imágenes)

Pedido el 18 de noviembre de 2026: que los agentes puedan crear imágenes con la API de Gemini.

### Qué es

Un plugin sin nada que aprobar: no sale nada hacia fuera. Da a los agentes elegidos `gemini_image` (una descripción, dónde guardarla en el proyecto y, si hace falta, la proporción, el tamaño e imágenes de referencia del proyecto) y `gemini_status` (cuántas quedan hoy). La imagen se guarda donde dice el agente, con la extensión del formato que devuelve Google (normalmente PNG); nunca fuera del proyecto ni en la carpeta de Foreman o de git, y si ya hay un fichero, la nueva se guarda al lado salvo `overwrite`. Las referencias, PNG, JPEG o WebP del proyecto, hasta 14 y de 7 MB.

### La API

`generateContent` de Gemini (`https://generativelanguage.googleapis.com/v1`, `FOREMAN_GEMINI_API` en los tests), con la clave en la cabecera `x-goog-api-key`, `responseModalities: ["TEXT", "IMAGE"]` e `imageConfig` (`aspectRatio`, `imageSize` 1K/2K/4K). Los modelos (noviembre de 2026): `gemini-nano-banana-2.1` (el recomendado, por defecto), `gemini-3.1-flash-image`, `gemini-3.1-flash-lite-image` y `gemini-3-pro-image`. Imagen ya no existe en la API. Todas llevan la marca de agua SynthID y no tienen fondo transparente. Los errores de Google se dicen en palabras (clave no válida, sin facturación, sin crédito, límite de peticiones).

### Dinero de verdad

Las imágenes no tienen nivel gratuito: cada una se cobra a la clave (de unos 3 a 24 céntimos de dólar según modelo y tamaño). Por eso:

- cada proyecto tiene un máximo de imágenes al día (`perDay`, 30 por defecto), que se cuenta en su zona horaria;
- cada imagen se apunta (`gemini_images` en su base de datos: quién, para qué ticket, el modelo, el tamaño, el prompt, dónde quedó y lo que costaría según la lista de precios de Google);
- Uso de la IA tiene una sección aparte, «Imágenes con Gemini», que dice que eso sí es dinero de verdad;
- el prompt de los agentes les dice que describan bien a la primera, que no pidan variantes para elegir y que miren la imagen antes de usarla, y que el brief y las reglas del proyecto mandan (si piden arte dibujado a mano, no la usan).

### En el `foreman.json`

`"plugins": { "gemini": { "agents": ["arte"], "model": "gemini-nano-banana-2.1", "size": "1K", "perDay": 30 } }`. En Configuración → Plugins → Gemini: los agentes, el modelo, el tamaño por defecto, el máximo al día, la clave (con cómo conseguirla en AI Studio y la facturación) y las últimas imágenes con su prompt. La clave se guarda en los secretos del proyecto (`plugins/gemini.json`); el panel solo enseña sus últimas cuatro letras.

## Freesound (sonidos)

Pedido el 19 de noviembre de 2026: que un proyecto busque sonidos ambientales en Freesound para sus vídeos de redes, solo con licencias libres.

### Qué es

Un plugin sin nada que aprobar, como Gemini: trae sonidos al proyecto y no publica nada. Usa la APIv2 de Freesound (`https://freesound.org/apiv2`, `FOREMAN_FREESOUND_API` en los tests): la búsqueda (`/search/`, filtrando por `license:"Creative Commons 0"` o `"Attribution"`) y el sonido (`/sounds/<id>/`), con la clave del proyecto en la cabecera `Authorization: Token …`. La previsualización se baja de la dirección que da Freesound (`previews`), solo si es de freesound.org, y sin la clave. Descarga la previsualización, no el original: dura lo mismo que el sonido, comprimida (MP3 de unos 128 kbps u OGG de unos 192), que basta para un vídeo de redes. El original (WAV, FLAC) pide OAuth2 y queda fuera.

### Las licencias

Las elige el agente en cada petición, sabiendo lo que usa: `licenses` es `["cc0"]` por defecto, o `["cc0", "cc-by"]` si acepta las que piden citar al autor. Sampling+ y las sin obras derivadas no se pueden pedir nunca; las no comerciales (CC BY-NC), solo en un proyecto no comercial (abajo). La búsqueda filtra por el nombre de la licencia, pero Freesound devuelve la dirección de su texto (`http://creativecommons.org/licenses/by/4.0/`): Foreman solo da por buenas `publicdomain/zero` y `licenses/by` (con su versión, que va en el crédito), y descarta el resto aunque Freesound lo devuelva. La descarga vuelve a recibir `licenses` y no descarga un sonido cuya licencia no esté entre ellas. Con CC-BY, la respuesta trae la línea del crédito ya escrita y le recuerda que va en el texto del post.

### Herramientas

- `freesound_search`: `query`, `licenses`, `min_duration` y `max_duration` (segundos, opcionales), `sort` (`score`, `rating_desc`, `downloads_desc`, `duration_asc`, `duration_desc`, `created_desc`) y `page`. Hasta 15 sonidos, con su id, nombre, autor, licencia, duración, etiquetas, valoración y enlace.
- `freesound_download`: `id`, `path` en el proyecto, `licenses`, `format` (`mp3` u `ogg`) y `overwrite`. Guarda la previsualización con la extensión de su formato y, al lado, `<fichero>.json` con el id, el nombre, el autor, la licencia (`CC0` o `CC BY 4.0`, y su dirección en `licenseUrl`), el enlace y el crédito, para que quien monte o publique el vídeo después sepa qué citar. Las rutas, como en `gemini_image`: nunca fuera del proyecto, ni en `.foreman` ni en `.git`, y si ya hay un fichero, al lado salvo `overwrite`. La ruta acaba en un nombre de fichero: `.` o `sonidos/..` no valen (su `.mp3` caería fuera del proyecto; lo mismo en `gemini_image`).
- `freesound_status`: si hay clave y cuántas peticiones lleva en el último minuto y en el último día, con sus límites (`/apiv2/usage/`, que no cuenta para el límite).

Freesound deja unas 60 peticiones por minuto y 2.000 al día; si salta su límite, el error lo dice en palabras. No hay máximo propio: no cuesta dinero.

### En el `foreman.json`

`"plugins": { "freesound": { "agents": ["video"] } }`. En Configuración → Plugins → Freesound: los agentes y la clave (con cómo conseguirla en freesound.org/apiv2/apply), que se guarda en los secretos del proyecto (`plugins/freesound.json`); el panel solo enseña sus últimas cuatro letras.

## Jamendo (música)

Pedido el 19 de noviembre de 2026: lo mismo que Freesound, para música, para los vídeos de TikTok de Bad Sad Banana (no comercial).

### Qué es

Un plugin sin nada que aprobar: trae canciones al proyecto. Usa la API v3 de Jamendo (`https://api.jamendo.com/v3.0`, `FOREMAN_JAMENDO_API` en los tests) con el *client id* del proyecto, que Jamendo pide en la dirección de cada petición (`client_id`): Foreman nunca escribe esas direcciones en los logs ni en los errores. Las condiciones de la API: gratis para uso no comercial (hasta 35.000 peticiones al mes); el uso comercial (anuncios, afiliados, promocionar un negocio) pide hablar antes con licensing@jamendo.com. Hay que citar al artista, a Jamendo como fuente y enlazar la canción.

### Las licencias

Todo Jamendo es Creative Commons y todo pide cita. Las elige el agente en cada petición: `licenses` es `["cc-by"]` por defecto, o `["cc-by", "cc-by-sa"]` si acepta que el vídeo quede también bajo CC BY-SA. Las ND no se pueden pedir nunca (poner una canción en un vídeo es una obra derivada); las NC, solo en un proyecto no comercial (abajo). Foreman lo comprueba con la dirección de la licencia de cada canción (`license_ccurl`: `licenses/by/3.0/` o `licenses/by-sa/3.0/`, con o sin país) y descarta el resto aunque Jamendo lo devuelva. Tampoco descarga una canción cuyo artista no deja descargarla (`audiodownload_allowed`).

### Herramientas

- `jamendo_search`: `query` (texto libre: título, artista, álbum, etiquetas), `tags` (todas), `fuzzytags` (alguna), `vocalinstrumental` (`instrumental`, `vocal`), `speed` (`verylow`, `low`, `medium`, `high`, `veryhigh`), `min_duration` y `max_duration`, `order` (`relevance`, `popularity_total`, `popularity_month`, `downloads_total`, `releasedate_desc`, `duration_asc`, `duration_desc`), `licenses` y `page`. Hasta 15 canciones por página, con su id, título, artista, licencia, duración, etiquetas (géneros, instrumentos y ambiente) y enlace.
- `jamendo_download`: `id`, `path`, `licenses`, `format` (`mp3`, el MP3 de buena calidad, por defecto; `ogg` o `flac`) y `overwrite`. Guarda la canción y, al lado, `<fichero>.json` con el id, el título, el artista, la licencia y su dirección, el enlace y el crédito: `"<título>" de <artista> (<enlace>), licencia CC BY 3.0, vía Jamendo`. Las rutas, como en Freesound. La descarga solo sigue direcciones de jamendo.com.
- `jamendo_status`: si hay clave y cuántas peticiones lleva el proyecto este mes, de 35.000 (Foreman las cuenta: Jamendo no lo dice).

### En el `foreman.json`

`"plugins": { "jamendo": { "agents": ["video"] } }`. En Configuración → Plugins → Jamendo (en «Arte y efectos»): los agentes y la clave (el *client id* de devportal.jamendo.com), en los secretos del proyecto (`plugins/jamendo.json`); el panel solo enseña sus últimas cuatro letras.

## Licencias no comerciales (Freesound y Jamendo)

Pedido el 19 de noviembre de 2026, para Bad Sad Banana, que no gana dinero. En Configuración → Plugins → Freesound o Jamendo, la persona marca «Este proyecto es no comercial» (`"nonCommercial": true` en el bloque del plugin; lo marca ella, nunca un agente, porque es algo que se dice del proyecto). Entonces el agente puede pedir, en cada búsqueda o descarga, `cc-by-nc` (Freesound) o `cc-by-nc` y `cc-by-nc-sa` (Jamendo); si no las pide, sigue como antes. Sin la marca, pedirlas da un error que dice dónde se activa, y una descarga NC por id se rechaza. Lo descargado así lleva su crédito (las NC también piden cita) y `"nonCommercial": true` en su `.json`, para encontrar los vídeos afectados si un día el proyecto gana dinero. Las sin obras derivadas (ND) y Sampling+ siguen fuera siempre.

## Categorías

Pedido el 19 de noviembre de 2026: Configuración → Plugins agrupa los plugins por categoría, con un título por grupo. Cada plugin lleva la suya en `PLUGINS` (`category`): **Redes sociales** (Instagram, TikTok, YouTube y X), **Proveedores de IA** (Gemini) y **Arte y efectos** (Freesound y Jamendo). Un buscador encima de la lista filtra por nombre, descripción y categoría, sin distinguir mayúsculas ni acentos.

## Instabuilder y «Una cosa nueva cada día»

Siguen como están, sin tocar sus ficheros. Para pasarse al plugin basta con activarlo (`"plugins": { "instagram": { "agents": [ … ] } }`), conectar la cuenta y que su editor, en vez de publicar con su script, le pase cada post aprobado por el equipo a `instagram_submit` con la ruta de su carpeta como `ref`. Instabuilder usa `agent-bus.json`: se activa a mano en ese fichero.

## Por hacer, más adelante

- Stories.
- Otros plugins con la misma forma (por ejemplo, otras redes o el correo). TikTok ya está, arriba.
