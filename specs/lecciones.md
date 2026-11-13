# Lecciones

Estado: implementado el 2026-11-12.

## Qué son

Lo que el equipo aprende cuando algo sale mal, escrito por el agente que lo vivió y aprobado por la persona. Las aprobadas van en el prompt de todos los agentes del proyecto y del Chat, así que nadie tropieza dos veces en lo mismo.

Son la **memoria del proyecto**, no un cerebro: un cerebro se monta en varios proyectos, y una lección vale para el suyo.

## Decisiones

- **La escribe el agente al cerrar**, con el campo `lesson` de `complete`. Es quien sabe qué ha pasado.
- **Es obligatoria cuando el ticket se ha complicado:**
  - han fallado las comprobaciones del proyecto en un intento de cierre ([comprobaciones.md](comprobaciones.md));
  - la persona lo ha **reabierto** porque no estaba bien.
  El ticket guarda por qué la debe (`lesson_due`: `checks` o `reopened`) hasta que se cierra.
- **Voluntaria al fallar** (`outcome: "failed"`): si la pone, se recoge; si no, el cierre no se rechaza. Un fallo de fuera no tiene por qué enseñar nada.
- **«ninguna»** vale siempre: no propone nada.
- **La persona decide:** cada lección llega **por revisar**. Puede aprobarla tal cual, reescribirla antes de aprobarla o descartarla. También puede escribir las suyas, que entran aprobadas, y quitar una aprobada.
- **En el prompt, las 40 más recientes aprobadas**, en una sección «Lecciones del proyecto», en el de los agentes del tablero y el del Chat. Los consejeros no: no hacen el trabajo.
- **Viven en la base de datos del proyecto**, no en su CLAUDE.md: así valen también los proyectos de antes del nombre sin tocar sus ficheros.

## Datos

Tabla `lessons`: `id`, `ticket_id`, `agent`, `cause` (`checks`, `reopened`, `failed`, `own`), `text` (500 caracteres como mucho), `status` (`proposed`, `approved`, `discarded`), `created_at`, `decided_at`. Columna nueva en `tickets`: `lesson_due`.

## El panel

- **Configuración → Lecciones:** las que están por revisar, con su texto editable, quién la propuso, por qué y en qué ticket, y «Aprobar» / «Descartar»; debajo, las aprobadas con «Quitar», y un campo para añadir una.
- **Inicio:** las que están por revisar salen en «Necesitan tu atención».
- **El ticket:** un mensaje de sistema dice que se ha propuesto una lección.

## Código

`Bus.lessons`, `decideLesson`, `addLesson`, `lessonsNote`, `noteChecksFailed` y la parte de `complete` y `reopen`, en `src/bus.ts`. Tests en `test/checks.test.ts`.
