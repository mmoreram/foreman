# Artifacts del proyecto

Pedido el 13 de noviembre de 2026: que los artifacts que crean los agentes queden apuntados en el proyecto, cada uno con su descripción, y que se vean en la barra lateral.

## Qué es

Una página publicada por un agente que sirve al proyecto: un informe, un diseño, un panel, una propuesta. Casi siempre un artifact de claude.ai, pero vale cualquier dirección https. Cada uno tiene `id` (sale del título), `url`, `title`, `description`, quién lo apuntó y cuándo. Se guardan en los ajustes del proyecto (`settings.artifacts`), los más nuevos primero, como mucho 60.

## Quién los lleva

Los agentes, no Foreman: lo dice su protocolo (tickets, Chat y consejeros).

- `add_artifact` (`url`, `title`, `description`): lo apunta. La descripción es obligatoria. Con una `url` (o un `id`) que ya está, lo cambia: republicar en la misma dirección no duplica.
- `remove_artifact` (`artifact`: id o url, `reason`): lo quita cuando ya no vale. No borra la página.
- `list_artifacts`: los que hay, para no publicar otro sobre lo mismo.

Los tienen los agentes en sus tickets, el Chat y los consejeros; las Acciones y los fantasmas, no. La persona puede quitar uno desde el panel (×).

## En el panel

En la barra lateral del proyecto, grupo **Artifacts** con el número total: los tres más nuevos, con el título y la descripción en una línea debajo (entera al pasar el ratón), y el resto tras «N más». También salen en la paleta (Ctrl K).

Se abren **en otra pestaña**: claude.ai manda `frame-ancestors 'self'`, así que dentro de un marco del panel saldrían en blanco, y además necesitan la sesión de claude.ai.

API: `artifacts` en `/api/state` y `POST /p/<id>/api/artifacts/<id>/remove`.
