# Widgets de la barra de arriba

Pedido el 18 de noviembre de 2026: que cada plugin de plataformas (Instagram, TikTok, YouTube y X) ponga en la barra de arriba del proyecto un widget pequeño: el logo de la plataforma en un color plano, que abre la cuenta en otra pestaña, y al lado el número de seguidores. Para eso, Foreman tiene que poder instalar widgets en la barra del proyecto.

## Qué es un widget

Un widget es una pieza pequeña y viva de la barra de arriba de un proyecto: algo que se ve de un vistazo sin abrir nada. Lo ofrece un **proveedor**, que es cualquier parte de Foreman que tenga algo que enseñar ahí. Hoy los proveedores son los plugins de plataformas. Más adelante pueden serlo una máquina (si está conectada), el objetivo del loop (su última medida), una comprobación (si pasa), el uso del plan o una receta.

Un widget no es código del proveedor dentro del panel. El proveedor da **datos** y el panel los pinta siempre con las mismas piezas de Foreman. Así todos los widgets se ven igual, siguen el diseño del panel (`specs/panel.md`) y ninguno puede ejecutar nada en el navegador.

Lo que un widget puede llevar, todo opcional menos la marca y el título:

- **La marca**: un icono de un color plano (el logo de la plataforma, o un icono de Foreman) y su color.
- **El título**: qué es, para quien pasa el ratón por encima y para los lectores de pantalla («Instagram · @cuenta»).
- **Un valor**: un número (se enseña abreviado, «1,2 mil», «46,7 M», y entero al pasar el ratón por encima) o un texto corto. Puede ser aproximado, si la fuente solo da el número redondeado. Lleva su unidad («seguidores», «suscriptores»).
- **Un enlace**: una dirección http o https, que se abre en otra pestaña, o una vista del panel (`#/…`), que se abre en la misma.
- **Las líneas del detalle**: lo que sale al pasar el ratón por encima (la cuenta, cuándo se leyó, por qué no hay número).
- **Su estado**:
  - `ok`: todo bien;
  - `stale`: el último intento de leerlo falló y enseña el valor anterior;
  - `error`: no hay ningún valor que enseñar;
  - `off`: le falta algo para funcionar, por ejemplo una cuenta sin conectar. Se ve apagado y el enlace lleva a donde se arregla.

Un proveedor dice cada cuánto se lee el valor. Leerlo puede costar (una petición a una API, una página) y nunca se hace al pintar la barra: lo lee `serve` en segundo plano y lo guarda. La barra enseña lo último guardado y cuándo se leyó, también después de reiniciar Foreman.

## Instalar, quitar y ordenar

- Un widget **se ofrece** mientras su proveedor está activo: el de Instagram, mientras el plugin de Instagram esté activado en el proyecto.
- Lo que se ofrece **se instala solo**: al activar un plugin, su widget aparece en la barra.
- En **Configuración → Widgets** la persona ve los que se ofrecen. Puede quitar uno (deja de salir, aunque se siga ofreciendo), volver a ponerlo, cambiar el orden y pedir que se lea ya («Actualizar»).
- Lo que se quita y el orden se guardan en los ajustes del proyecto (`settings.widgets`: `removed` y `order`). Los valores leídos, también (`settings.widgetValues`), con la cuenta a la que pertenecen: si cambia la cuenta, el valor viejo no se enseña.
- Si se desactiva el plugin, su widget deja de ofrecerse y sale de la barra. Si se vuelve a activar, vuelve con lo que la persona había decidido.

## En la barra

Los widgets van en la barra de arriba del proyecto, a la izquierda de los Enlaces, en el orden elegido. En pantallas estrechas se ocultan, como los enlaces. Cada uno ocupa poco: la marca y, si lo hay, el valor.

## Los widgets de las plataformas

Cada plugin de plataformas ofrece un widget **«Cuenta»**: la marca de la plataforma, que abre la cuenta del proyecto en otra pestaña, y sus seguidores. Si la cuenta no está conectada o no se sabe cuál es, el widget sale apagado y lleva a Configuración → Plugins.

| Plataforma | Cuenta | Enlace | Seguidores | Cada cuánto |
|---|---|---|---|---|
| Instagram | La conectada (`username` del secreto) | `instagram.com/<cuenta>` | `followers_count` de la API de Instagram, con el token del proyecto | 1 h |
| TikTok | La que la persona escribió al iniciar sesión | `tiktok.com/@<cuenta>` | La página pública del perfil (`followerCount`), exacto | 3 h |
| YouTube | El canal del plugin (`channel`: `@nombre` o `UC…`), o la cuenta escrita al iniciar sesión | `youtube.com/@<canal>` o `/channel/UC…` | La página pública del canal: los suscriptores redondeados que enseña YouTube («46.7M») | 3 h |
| X | La que la persona escribió al iniciar sesión | `x.com/<cuenta>` | No se leen: X no enseña nada sin iniciar sesión. El widget sale con la marca y el enlace, sin número | — |

Las páginas públicas se leen con una petición normal, sin la sesión de la persona ni su Chrome. Se identifica como un navegador cualquiera y no manda nada del proyecto. Si una plataforma cambia su página y deja de dar el número, el widget sigue con el último valor (`stale`) y explica en el detalle que no lo ha podido leer.

## API

- `widgets` en `/api/state`: los instalados, en orden, como los pinta la barra.
- `GET /p/<id>/api/widgets`: los que se ofrecen, con si están instalados, para Configuración → Widgets.
- `POST /p/<id>/api/widgets/<widget>/install`, `/remove`, `/up`, `/down` y `/refresh`.

El código está en `src/widgets.ts` (el concepto, el registro de cada proyecto y los cuatro de las plataformas) y en `panel/src/widgets.tsx` (la barra, las marcas y la sección de Configuración).
