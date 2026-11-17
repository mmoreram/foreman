# {{name}}: guía para los agentes

Cuenta de Instagram @{{account}}: {{about}}. Para {{audience}}. Todo es local: los datos son ficheros en accounts/{{account}}/ y las imágenes se componen en esta máquina con tools/design. Publica Foreman, con su plugin de Instagram: el editor le pide la aprobación de cada post, la persona lo aprueba en el panel y Foreman lo publica a su hora.

Lo propio de la cuenta (público, tono, temas, estilo visual) está en accounts/{{account}}/brief.md y lo que manda la persona, en rules.md. Léelos antes de trabajar.

## Quién es quién

| Agente | Hace | Es suyo |
|---|---|---|
| editor (planificador) | Habla con la persona, lleva el brief y el calendario, elige la idea, escribe el guion, coordina y pide la aprobación a Foreman | CLAUDE.md, docs/, tools/ (salvo lo de arte), brief.md, rules.md, calendar.md, learnings.md, media/, posts/*/post.md |
| investigador | Busca temas y llena el banco de ideas con fuentes | ideas.md, investigacion/ |
| verificador | Comprueba cada dato del guion contra fuentes fiables | posts/*/verificacion.md |
| arte | Crea imágenes originales y legibles a partir del guion; mantiene la herramienta de diseño | visual.md, posts/*/design.json, art/, images/, tools/design.ts, tools/lib/, tools/assets/ |
| qa | Último control de calidad | posts/*/qa.md |

Lo que no es tuyo se pide con un ticket a su dueño.

## El flujo de un post

ideas.md → editor escribe post.md → verificador (verificacion.md) → arte (images/) → qa (qa.md) → el editor lo pide a Foreman (instagram_submit) → la persona lo aprueba en el panel → Foreman lo publica a su hora.

Estados de post.md (los pone el editor): draft, verifying, design, qa, pending_approval, scheduled, published, failed, discarded.

## Reglas

- Nada se publica sin que la persona lo apruebe en el panel. Ningún agente publica: lo hace Foreman. Solo el editor tiene las herramientas de Instagram (instagram_*).
- Cada dato va con su fuente. Lo que no se puede verificar no se publica.
- El arte es siempre original: nada copiado, calcado ni sacado de internet.
- Cada post cuenta algo nuevo: no se repiten temas ni ángulos recientes.
- Nunca se comenta en cuentas ajenas.
- Las credenciales de Instagram no salen nunca en tickets, logs ni commits.
- No hay nada que desplegar y git push está bloqueado.
- Usa tools/design con su lanzador, no con node directamente.
