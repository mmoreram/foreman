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

Al pedirlo, Foreman copia las imágenes (junto a la base de datos del proyecto, `.foreman/plugins/instagram/<petición>/`). Lo que la persona ve y aprueba es esa copia, y es lo que sale: si el proyecto cambia sus ficheros después, no afecta, y para cambiar el post se pide otra vez. La copia se borra cuando el post sale, se rechaza o se cancela.

### Herramientas

- `instagram_standard`: lo anterior, para leerlo antes de preparar un post.
- `instagram_check`: comprueba un post con los mismos datos que `instagram_submit`, sin pedir nada.
- `instagram_submit`: pide la aprobación. Devuelve el número de la petición.
- `instagram_posts`: las peticiones y en qué están (esperando, aprobado, publicado con su enlace, rechazado con el motivo, fallido con el error, cancelado), filtrando por estado o por `ref`.
- `instagram_cancel`: cancela una que no ha salido.
- `instagram_status`: la cuenta conectada, sus contadores y cuándo caduca la conexión.
- `instagram_stats`: las métricas de lo publicado, de una o de todas. Las devuelve; el proyecto las guarda donde quiera.

No hay herramienta para publicar: publica Foreman. El prompt de los agentes con el plugin les dice que existe, que lo que pase les llega al ticket para apuntarlo en sus posts, y que no publican nunca.

### Aprobar y publicar

1. El agente pide la aprobación con `instagram_submit`.
2. Sale un aviso en el panel. **Revisar** abre el post como lo verá Instagram (las imágenes en carrusel y el caption, `#/instagram/<id>`) con **Aprobar** y **Rechazar**. El motivo de un rechazo le llega al agente en su ticket como palabras de la persona y lo despierta (si estaba cerrado, se reabre).
3. A la hora del `slot` (o enseguida, si no lo hay), `serve` lo publica (cada 30 s mira lo que toca; con `--no-dispatch` no publica nada).
4. Mientras espera y una vez aprobado, el post sale en **Programados** (la pestaña que antes se llamaba Autopilot), en la lista y en el calendario, junto a las programaciones: al pulsarlo se abre su revisión.
5. Lo que pasa llega como nota al ticket desde el que se pidió (aprobado, publicado con su enlace, fallido con el error), sin despertarlo: el agente lo apunta en su post la próxima vez. Un fallo sale como aviso con **Reintentar**.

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

## Instabuilder y «Una cosa nueva cada día»

Siguen como están, sin tocar sus ficheros. Para pasarse al plugin basta con activarlo (`"plugins": { "instagram": { "agents": [ … ] } }`), conectar la cuenta y que su editor, en vez de publicar con su script, le pase cada post aprobado por el equipo a `instagram_submit` con la ruta de su carpeta como `ref`. Instabuilder usa `agent-bus.json`: se activa a mano en ese fichero.

## Por hacer, más adelante

- Reels y stories (vídeo).
- Otros plugins con la misma forma (por ejemplo, otras redes o el correo).
