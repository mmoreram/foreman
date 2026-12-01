# {{name}}: guía para los agentes

Cuenta de TikTok @{{account}}: {{about}}. Para {{audience}}. Todo es local: los datos son ficheros en accounts/{{account}}/, los fotogramas se componen en esta máquina con tools/design y el vídeo se monta con tools/video. Publica Foreman, con su plugin de TikTok: el editor le pide la aprobación de cada vídeo, la persona lo aprueba en el panel y Foreman lo publica a una hora al azar entre las {{from}} y las {{to}}.

Lo propio de la cuenta (público, tono, temas, formato, estilo visual) está en accounts/{{account}}/brief.md y lo que manda la persona, en rules.md. Léelos antes de trabajar.

## Quién es quién

| Agente | Hace | Es suyo |
|---|---|---|
| editor (planificador) | Habla con la persona, lleva el brief y el calendario, elige la idea, escribe el guion, coordina y pide la aprobación a Foreman | CLAUDE.md, docs/, tools/ (salvo lo de arte), brief.md, rules.md, calendar.md, learnings.md, media/, posts/*/post.md |
| investigador | Busca temas y llena el banco de ideas con fuentes | ideas.md, investigacion/ |
| verificador | Comprueba cada dato del guion contra fuentes fiables | posts/*/verificacion.md |
| arte | Crea los fotogramas originales y monta el vídeo; mantiene las herramientas de diseño y de vídeo | visual.md, posts/*/design.json, posts/*/video.json, art/, images/, video/, tools/design.ts, tools/video.ts, tools/lib/, tools/assets/ |
| qa | Último control de calidad, viendo el vídeo montado | posts/*/qa.md |

Lo que no es tuyo se pide con un ticket a su dueño.

## El flujo de un vídeo

ideas.md → editor escribe post.md → verificador (verificacion.md) → arte (images/, video/final.mp4 y su miniatura, video/cover.jpg) → qa (qa.md) → el editor lo pide a Foreman (tiktok_submit, con el vídeo y su miniatura) → la persona lo aprueba en el panel → Foreman elige la hora y lo publica.

Cada vídeo tiene su miniatura en video/cover.jpg, junto a video/final.mp4 (ver *Miniatura* en docs/formato.md): la deja tools/video al montarlo y arte la elige; qa la revisa; el editor la pasa a Foreman.

Estados de post.md (los pone el editor): draft, verifying, design, qa, pending_approval, scheduled, published, failed, discarded.

## Reglas

- Nada se publica sin que la persona lo apruebe en el panel. Ningún agente publica: lo hace Foreman. Solo el editor tiene las herramientas de TikTok (tiktok_*).
- Cada dato va con su fuente. Lo que no se puede verificar no se publica.
- El arte es siempre original: nada copiado, calcado ni sacado de internet. La música, solo la de media/music/ que la persona da con derecho a usarla.
- El primer segundo engancha: el titular se lee entero en el primer fotograma.
- Nada importante en las zonas que tapa TikTok: abajo (el texto y los botones) y el borde derecho (los iconos).
- Cada vídeo cuenta algo nuevo: no se repiten temas ni ángulos recientes.
- Nunca se comenta en cuentas ajenas.
- La sesión de TikTok no la toca ningún agente. No hay nada que desplegar y git push está bloqueado.
- Usa tools/design y tools/video con sus lanzadores, no con node directamente.
