# {{name}}

Cuenta de TikTok @{{account}}: {{about}}. Para {{audience}}. Publica en {{language}}, como mucho un vídeo al día, a una hora al azar entre las {{from}} y las {{to}}.

- Quién hace qué, de quién es cada ruta y las reglas del equipo: docs/foreman.md.
- Formato de los datos (cuenta, post.md, estados, design.json, video.json): docs/formato.md.
- La cuenta: accounts/{{account}}/ (brief.md, rules.md, calendar.md, ideas.md, visual.md, posts/). Lee brief.md y rules.md antes de trabajar; rules.md manda sobre el brief.

## Herramientas

- `tools/design <carpeta del post>` genera los fotogramas images/01.jpg… (1080×1920) desde design.json. `tools/design info` lista fuentes y plantillas.
- `tools/video <carpeta del post>` monta video/final.mp4 (1080×1920, 30 fps) con esos fotogramas, según video.json: cuánto dura cada uno, su movimiento, los fundidos y la música. Necesita ffmpeg. `tools/video info` lista movimientos y límites.
- Cada vídeo tiene su miniatura en video/cover.jpg (1080×1920, JPEG): `tools/video` la deja al montarlo (el primer fotograma, o la que diga `"cover"` en video.json) y `tools/cover <post> --at <s>` o `--image <ruta>` la cambia. Se pasa a Foreman con el vídeo (`cover`).
- Usa siempre los lanzadores (`tools/design`, `tools/video`, `tools/cover`), nunca `node tools/…ts`: buscan solos un Node 22.18 o más nuevo (también en nvm).
- Las herramientas son del proyecto: arte puede cambiarlas y ampliarlas. Si hay que reinstalar sus dependencias, `npm install` en tools/ con ese mismo Node; con uno viejo, sharp se queda sin su parte nativa.
- Comprobar tipos: `cd tools && npx tsc --noEmit`, con Node 22.18 o más nuevo.

## Reglas

- Nada se publica sin aprobación de la persona. Publica Foreman, con su plugin de TikTok: el editor le pide la aprobación de cada vídeo (tiktok_submit) y ningún agente publica, ni con scripts ni con un navegador.
- Lo que no se puede comprobar no se publica.
- El arte es siempre original, y la música, solo la que la persona da con derecho a usarla.
- Las credenciales y la sesión de TikTok no salen nunca en tickets, logs ni ficheros. No hay git push.
