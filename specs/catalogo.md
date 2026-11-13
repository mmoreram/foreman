# Catálogo de agentes

Estado: implementado el 2026-11-12.

## Qué es

Roles ya escritos que se añaden a un proyecto con un clic: QA, revisor de código, SEO, redactor, DevOps, documentación y datos. Cada uno trae su descripción (lo que leen los demás), su papel (el prompt), el modelo recomendado y, si le hace falta, el navegador de Foreman.

## Decisiones

- **Añadir es copiar.** El rol se escribe en el `foreman.json` del proyecto con `"catalog": "<id>"`, que dice de dónde vino. Desde ahí es un agente más: se cambia como cualquier otro, y mejorar el catálogo no cambia los que ya están añadidos.
- **El id es el del catálogo** si está libre (`qa`); si no, `qa-2`.
- **Se reconoce lo que ya hay:** un agente con ese id o con `catalog` igual cuenta como «ya está», aunque se llame distinto.
- **«Nuevo proyecto» los propone.** El asistente conoce el catálogo; en su propuesta basta `{ "id": "qa", "catalog": "qa" }` y Foreman rellena nombre, descripción, papel, modelo y navegador. Si el proyecto lo necesita, puede adaptar el papel.
- **Las recetas los usan:** un paso de receta puede decir `"agent": "qa"` y lo hace el agente del proyecto que venga de ese rol ([recetas.md](recetas.md)).
- **Proyectos de antes del nombre** (`agent-bus.json`): se ve, pero no se añade desde el panel; su configuración se cambia a mano.

## Los roles

| Id | Para qué | Modelo | Navegador |
|---|---|---|---|
| `qa` | Prueba el producto como una persona, deja capturas y abre subtickets con los fallos. No toca código. | Sonnet | Sí |
| `revisor` | Revisa cambios de otros: fallos, seguridad, lo que rompe; cada hallazgo con un caso que lo demuestra. | Opus | No |
| `seo` | Auditorías y cambios de SEO, por impacto. | Sonnet | Sí |
| `redactor` | Textos del producto, la web y redes, con el tono de la marca (consulta los cerebros). | Sonnet | No |
| `devops` | Build, CI, scripts de despliegue, dependencias. Nunca despliega fuera de un deploy confirmado. | Sonnet | No |
| `docs` | Documentación para quien usa el producto. | Haiku | No |
| `datos` | Responde con datos: consultas de solo lectura, informes, métricas. | Sonnet | No |

## El panel

En la pestaña **Agentes**, la última columna tiene **Del catálogo** (abre el catálogo a la derecha, con «Añadir» en cada rol y «Ya está» en los que el proyecto tiene) y **Escribir uno nuevo**. Al añadir uno se abre su configuración. En la configuración de cualquier agente hay una casilla **Navegador de Foreman** ([qa.md](qa.md)).

## Código

`src/catalog.ts` (`CATALOG`, `catalogView`, `catalogNote`), `addFromCatalog` en `src/settings.ts` y la parte del catálogo en `src/setup.ts`. Tests en `test/recipes.test.ts`.
