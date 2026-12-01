# Formato de datos: cuenta, vídeos y diseño

Todo lo que saben los agentes de la cuenta está en ficheros. El agente que no encuentra algo aquí no lo inventa: lo pide con un ticket a quien corresponda (ver docs/foreman.md).

## La cuenta

```
accounts/{{account}}/
  brief.md                      ← editor: el «cerebro» de la cuenta
  rules.md                      ← editor (lo dicta la persona)
  calendar.md                   ← editor: ritmo y horas
  learnings.md                  ← editor: lo que vamos aprendiendo (comentarios, lo que gusta)
  ideas.md                      ← investigador: el banco de ideas
  investigacion/                ← investigador: notas y fuentes guardadas
  visual.md                     ← arte: memoria visual (plantillas base, elementos recurrentes)
  media/                        ← editor: material real que da la persona (media/music/: su música)
  media/media.md                ← editor: qué es cada fichero de media/
  posts/<AAAA-MM-DD>-<slug>/    ← un vídeo (ver abajo)
```

### brief.md

Todos los agentes lo leen antes de trabajar. Secciones: **Cuenta** (usuario, idioma, zona horaria), **Público**, **Tono de voz** (con ejemplos), **Pilares temáticos**, **Sí / No**, **Formato de los vídeos** (duración, ritmo, texto en pantalla, música), **Estilo visual** (paleta `#rrggbb` de fondo, texto y acento; fuente de `tools/design info`; tamaños mínimos; qué imágenes encajan y cuáles no; las zonas que tapa TikTok), **Creatividad** y **Fuentes fiables**.

### rules.md

Normas y preferencias que fija la persona. **Mandan sobre el brief**: si chocan, gana la regla. Cada regla dice a quién se aplica (todos, editor, investigador, verificador, arte o qa).

### calendar.md

Ritmo (como mucho uno al día), la franja en la que Foreman publica ({{from}}–{{to}}, a una hora al azar), zona horaria y programaciones activas. Lo publicado y lo programado se ve en `posts/`.

### ideas.md

El banco de ideas, de investigador. Cada idea es una sección `## N. Título` con: **Gancho**; **Ángulo** (qué la hace sorprendente); **Pilar**; **Fuentes** con enlace; **Ojo** (matices y dudas para el verificador); **Caducidad** (efemérides, o «ninguna»); **Estado**: `abierta`, `usada en <post>` o `descartada`. Solo investigador escribe aquí: el editor le pide los cambios de estado.

## Un vídeo

```
posts/2026-11-17-abejas-que-bailan/
  post.md          ← editor: frontmatter de estado y guion
  verificacion.md  ← verificador: veredicto dato a dato
  art/             ← arte: bocetos y SVG propios
  design.json      ← arte: el diseño de los fotogramas
  images/01.jpg…   ← arte (generadas con tools/design): los fotogramas, 1080×1920, en orden
  video.json       ← arte: el montaje (duración, movimiento, fundidos, música)
  video/final.mp4  ← arte (montado con tools/video): lo que se publica
  video/cover.jpg  ← arte (la deja tools/video al montar; tools/cover para cambiarla): la miniatura
  qa.md            ← qa: último control
```

### post.md

```markdown
---
account: {{account}}
status: draft
day: 2026-11-17
idea: <título de la idea en ideas.md>
---
# Las abejas bailan para hablar

## Ficha
- Pilar: …
- Tema: …
- Ángulo: …
- Idea: … (de ideas.md)

## Caption
El texto exacto que se publicará, hashtags incluidos.

## Fotogramas
1. Gancho (0–2 s) — qué se ve / texto en pantalla: «…»
2. … (poco texto en cada uno; cuántos segundos)

## Fuentes
- Dato: «…» → fuente con enlace
```

El frontmatter es plano, una clave por línea. Claves: `account`, `status`, `day` (el día en que debe salir, AAAA-MM-DD; la hora la elige Foreman), `idea`; `request` (el número de la petición de aprobación en Foreman); `slot` (la hora que eligió Foreman al aprobarlo), `published_at`, `url` y `error`, que el editor copia de lo que le cuenta Foreman. Solo el editor lo cambia.

**Estados:**

| status | Significa |
|---|---|
| `draft` | El editor escribe el guion |
| `verifying` | En el verificador |
| `design` | En arte |
| `qa` | En el control de calidad |
| `pending_approval` | Pedido a Foreman (`request`), esperando a la persona |
| `scheduled` | Aprobado por la persona en el panel; Foreman lo publica en `slot`, la hora al azar que eligió |
| `published` | Publicado por Foreman (con `published_at` y, si TikTok la da, `url`) |
| `failed` | Falló la publicación (`error`); la persona lo reintenta desde el panel |
| `discarded` | Descartado |

Solo Foreman publica, y solo lo que la persona ha aprobado en su panel. El caption tiene como máximo 2.200 caracteres (cuántos hashtags usa la cuenta, en rules.md).

## Diseño: design.json

La herramienta es del proyecto y la mantiene arte: puede añadir plantillas y fuentes (en tools/assets/fonts, con su licencia) cuando la cuenta las necesite. Si cambia una plantilla, que no rompa los posts que ya la usan.

`tools/design <carpeta del post>` lee `design.json` y escribe los fotogramas `images/01.jpg`, `02.jpg`… a 1080×1920 (vertical, 9:16). Antes borra los JPEG que hubiera en `images/`. Un vídeo tiene de 1 a 30 fotogramas. Úsalo siempre con el lanzador (`tools/design`), no con node: busca solo un Node 22.18 o más nuevo.

```json
{
  "font": "lora",
  "handle": "{{account}}",
  "palette": { "background": "#FBF6EC", "text": "#1F2A36", "accent": "#B4462A" },
  "slides": [
    { "template": "cover", "title": "Titular", "subtitle": "Subtítulo" },
    { "template": "text", "subtitle": "Etiqueta", "title": "Título", "body": ["Punto 1", "Punto 2"] },
    { "template": "svg", "svg": "art/02.svg" },
    { "template": "quote", "quote": "La cita", "attribution": "Autor" }
  ]
}
```

| Plantilla | Para qué |
|---|---|
| `cover` | Titular grande arriba y, si hay `image`, la imagen debajo. El primer fotograma: el gancho. |
| `text` | Etiqueta (`subtitle`), titular y de 1 a 6 puntos (`body`). |
| `quote` | Una cita (`quote`) con su autor (`attribution`). |
| `image` | La imagen a sangre con el titular sobre un degradado oscuro. |
| `svg` | Un dibujo propio (`svg`, 1080×1920) que ocupa toda la imagen: ilustraciones, esquemas, mapas sencillos. |
| `original` | La imagen tal cual, sin texto. |
| `phone` | Titular y una captura dentro de un marco de móvil. |

- **Rutas:** `image` y `svg` son relativas a la carpeta del post o a la raíz del repo, y tienen que estar dentro del repo.
- **`edit`:** `crop` (fracciones de 0 a 1), `flip` (`horizontal` o `vertical`) y `rotate` (`90`, `180` o `270`). Se aplica antes de la plantilla.
- **Paleta y fuente:** la paleta se corrige sola si el texto no contrasta 4,5:1. Fuentes en `tools/design info`; si no pones fuente, se usa `inter`.
- **Pie:** sale con `@handle` y la posición (`2/5`). En TikTok el pie queda tapado: si no aporta, quita `handle`.
- `tools/design info` lista plantillas y fuentes.

## Montaje: video.json

`tools/video <carpeta del post>` monta `video/final.mp4` (1080×1920, 30 fps, H.264 y AAC) con los fotogramas. Sin `video.json`, cada fotograma dura 3 s con un zoom lento y un fundido entre ellos, sin música.

```json
{
  "slides": [
    { "image": "images/01.jpg", "seconds": 2, "motion": "zoom-in" },
    { "image": "images/02.jpg", "seconds": 3.5, "motion": "left" },
    { "image": "images/03.jpg", "seconds": 3, "motion": "none" }
  ],
  "transition": "fade",
  "transitionSeconds": 0.4,
  "music": "../../media/music/tema.mp3",
  "musicVolume": 0.8,
  "musicStart": 12
}
```

- **`seconds`:** de 0,8 a 15 por fotograma; el vídeo, como mucho 180 s. Con fundidos, cada uno se solapa con el siguiente lo que dure la transición.
- **`motion`:** `zoom-in`, `zoom-out`, `left`, `right` o `none` (`tools/video info`).
- **`transition`:** `fade` o `none`; `transitionSeconds`, hasta 1,5.
- **`music`:** relativa a la carpeta del post o a la raíz; solo la que la persona deja en `media/music/` con derecho a usarla. `musicStart`: desde qué segundo; se funde al final. Sin música, el vídeo lleva una pista silenciosa.
- Mira el vídeo entero antes de entregarlo: que el texto se lea en lo que dura cada fotograma.

## Miniatura: video/cover.jpg

Cada vídeo tiene su miniatura, siempre en `video/cover.jpg`, al lado de `video/final.mp4`: un JPEG de 1080×1920 de menos de 2 MB. Es lo que se ve antes de darle al play (en el perfil, en las búsquedas) y Foreman la sube con el vídeo: TikTok la pone de portada, y si el vídeo sale también en otras redes, la usa donde se pueda.

- **La hace sola `tools/video`** al montar el vídeo: por defecto, el primer fotograma (el gancho).
- **Para elegir otra**, `"cover"` en video.json: la ruta de una imagen (`"images/03.jpg"`, `"art/portada.png"`, que se recorta a 9:16) o un segundo del vídeo (`"cover": 4.5`). O a mano: `tools/cover <post> --at <segundos>` o `tools/cover <post> --image <ruta>`.
- **Que se entienda en pequeño:** en la cuadrícula del perfil se ve del tamaño de un sello. Una imagen clara y, si lleva texto, pocas palabras grandes, lejos de los bordes.
- La pasa el editor a Foreman en `cover`, con el vídeo.

## Lo nuevo primero

- Cada post cuenta algo nuevo: tema y ángulo que no estén en los posts recientes (mira su *Ficha*).
- Nada que tenga que ser real se inventa: fotos de personas o lugares reales, documentos, citas. O se dibuja de forma claramente ilustrada y original, o se pide a la persona.
- Si faltan imágenes, se crean; no se cambia la idea para encajarla en lo que ya hay.
- El primer segundo decide: el gancho se lee entero en el primer fotograma.
