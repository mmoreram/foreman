# Formato de datos: cuenta, posts y diseño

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
  media/                        ← editor: material real que da la persona
  media/media.md                ← editor: qué es cada fichero de media/
  posts/<AAAA-MM-DD>-<slug>/    ← un post (ver abajo)
```

### brief.md

Todos los agentes lo leen antes de trabajar. Secciones: **Cuenta** (usuario, idioma, zona horaria), **Público**, **Tono de voz** (con ejemplos), **Pilares temáticos**, **Sí / No**, **Estilo visual** (paleta `#rrggbb` de fondo, texto y acento; fuente de `tools/design info`; tamaños mínimos; qué imágenes encajan y cuáles no), **Creatividad** y **Fuentes fiables**.

### rules.md

Normas y preferencias que fija la persona. **Mandan sobre el brief**: si chocan, gana la regla. Cada regla dice a quién se aplica (todos, editor, investigador, verificador, arte o qa).

### calendar.md

Ritmo ({{perWeek}} posts a la semana), hora preferida, zona horaria y programaciones activas. Lo publicado y lo programado se ve en `posts/`.

### ideas.md

El banco de ideas, de investigador. Cada idea es una sección `## N. Título` con: **Gancho**; **Ángulo** (qué la hace sorprendente); **Pilar**; **Fuentes** con enlace; **Ojo** (matices y dudas para el verificador); **Caducidad** (efemérides, o «ninguna»); **Estado**: `abierta`, `usada en <post>` o `descartada`. Solo investigador escribe aquí: el editor le pide los cambios de estado.

## Un post

```
posts/2026-11-17-abejas-que-bailan/
  post.md          ← editor: frontmatter de estado y guion
  verificacion.md  ← verificador: veredicto dato a dato
  art/             ← arte: bocetos y SVG propios
  design.json      ← arte: el diseño
  images/01.jpg…   ← arte (generadas con tools/design): lo que se publica, en orden
  qa.md            ← qa: último control
```

### post.md

```markdown
---
account: {{account}}
status: draft
slot: 2026-11-17T10:00:00+01:00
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

## Diapositivas
1. Portada — qué se ve / texto: «…»
2. … (poco texto en cada una)

## Fuentes
- Dato: «…» → fuente con enlace
```

El frontmatter es plano, una clave por línea. Claves: `account`, `status`, `slot` (hora prevista, ISO 8601 con desfase), `idea`; `request` (el número de la petición de aprobación en Foreman); `approved_at`, `published_at`, `permalink` y `error`, que el editor copia de lo que le cuenta Foreman. Solo el editor lo cambia.

**Estados:**

| status | Significa |
|---|---|
| `draft` | El editor escribe el guion |
| `verifying` | En el verificador |
| `design` | En arte |
| `qa` | En el control de calidad |
| `pending_approval` | Pedido a Foreman (`request`), esperando a la persona |
| `scheduled` | Aprobado por la persona en el panel (con `approved_at`); Foreman lo publica en `slot` |
| `published` | Publicado por Foreman (con `published_at` y `permalink`) |
| `failed` | Falló la publicación (`error`); la persona lo reintenta desde el panel |
| `discarded` | Descartado |

Solo Foreman publica, y solo lo que la persona ha aprobado en su panel. El caption tiene como máximo 2.200 caracteres y 30 hashtags (cuántos usa la cuenta, en rules.md).

## Diseño: design.json

La herramienta es del proyecto y la mantiene arte: puede añadir plantillas y fuentes (en tools/assets/fonts, con su licencia) cuando la cuenta las necesite. Si cambia una plantilla, que no rompa los posts que ya la usan.

`tools/design <carpeta del post>` lee `design.json` y escribe `images/01.jpg`, `02.jpg`… a 1080×1350. Antes borra los JPEG que hubiera en `images/`. Un post tiene de 1 a 10 imágenes. Úsalo siempre con el lanzador (`tools/design`), no con node: busca solo un Node 22.18 o más nuevo.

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
| `cover` | Titular grande arriba y, si hay `image`, la imagen debajo. La primera de un carrusel. |
| `text` | Etiqueta (`subtitle`), titular y de 1 a 6 puntos (`body`). |
| `quote` | Una cita (`quote`) con su autor (`attribution`). |
| `image` | La imagen a sangre con el titular sobre un degradado oscuro. |
| `svg` | Un dibujo propio (`svg`, 1080×1350) que ocupa toda la imagen: ilustraciones, esquemas, mapas sencillos. |
| `original` | La imagen tal cual, sin texto. |
| `phone` | Titular y una captura dentro de un marco de móvil. |

- **Rutas:** `image` y `svg` son relativas a la carpeta del post o a la raíz del repo, y tienen que estar dentro del repo.
- **`edit`:** `crop` (fracciones de 0 a 1), `flip` (`horizontal` o `vertical`) y `rotate` (`90`, `180` o `270`). Se aplica antes de la plantilla.
- **Paleta y fuente:** la paleta se corrige sola si el texto no contrasta 4,5:1. Fuentes en `tools/design info`; si no pones fuente, se usa `inter`.
- **Pie:** sale con `@handle` y, en carruseles, la posición (`2/5`).
- `tools/design info` lista plantillas y fuentes.

## Lo nuevo primero

- Cada post cuenta algo nuevo: tema y ángulo que no estén en los posts recientes (mira su *Ficha*).
- Nada que tenga que ser real se inventa: fotos de personas o lugares reales, documentos, citas. O se dibuja de forma claramente ilustrada y original, o se pide a la persona.
- Si faltan imágenes, se crean; no se cambia la idea para encajarla en lo que ya hay.
