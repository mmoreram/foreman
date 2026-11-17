# {{name}}

Cuenta de Instagram @{{account}}: {{about}}. Para {{audience}}. Publica en {{language}}, {{perWeek}} posts a la semana.

- Quién hace qué, de quién es cada ruta y las reglas del equipo: docs/foreman.md.
- Formato de los datos (cuenta, post.md, estados, design.json): docs/formato.md.
- La cuenta: accounts/{{account}}/ (brief.md, rules.md, calendar.md, ideas.md, visual.md, posts/). Lee brief.md y rules.md antes de trabajar; rules.md manda sobre el brief.

## Herramientas

- `tools/design <carpeta del post>` genera images/01.jpg… desde design.json. `tools/design info` lista fuentes y plantillas.
- Usa siempre el lanzador `tools/design`, nunca `node tools/design.ts`: busca solo un Node 22.18 o más nuevo (también en nvm).
- La herramienta es del proyecto: arte puede cambiarla y ampliarla (plantillas, fuentes en assets/fonts). Si hay que reinstalar sus dependencias, `npm install` en tools/ con ese mismo Node; con uno viejo, sharp se queda sin su parte nativa.
- Comprobar tipos: `cd tools && npx tsc --noEmit`, con Node 22.18 o más nuevo.

## Reglas

- Nada se publica sin aprobación de la persona. Publica Foreman, con su plugin de Instagram: el editor le pide la aprobación de cada post (instagram_submit) y ningún agente publica.
- Lo que no se puede comprobar no se publica.
- El arte es siempre original.
- Las credenciales de Instagram no salen nunca en tickets, logs ni ficheros. No hay git push.
