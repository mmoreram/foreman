# Acciones

Estado: implementado el 2026-11-11, primera tanda.

## Qué son

Encargos fijos que la persona lanza desde el panel, y que hace al momento un agente con Opus: «haz un commit con todo», «revisa el .gitignore», «resumen del día». No son tickets ni pasan por el tablero, y quedan en su registro.

## Decisiones

- **Lista fija, en el código de Foreman** (`ACTIONS` en `src/actions.ts`): ni por proyecto, ni propuestas por un agente, ni atajos calculados por uso. Cada acción es una definición con su prompt, sus límites y sus herramientas, así que siempre hace lo mismo y se puede pulir.
- **Siempre con Opus.**
- **Cada acción declara sus herramientas.** Las que solo miran no tienen nada que escriba. Ninguna tiene `git push`, web ni ssh; las del tablero solo lo leen (`FOREMAN_ACTION` en el MCP).
- **Las que escriben en el repo** (`writes`):
  - esperan a que ningún agente esté trabajando;
  - mientras esperan o se hacen, el dispatcher no empieza nada nuevo (`Dispatcher.holdFor`), para no llevarse trabajo a medias en un commit;
  - solo una a la vez.
- **Se ejecutan al confirmar.** La propuesta, antes de «Ejecutar», dice qué hará y pide los datos que hagan falta. Lo que haya que enseñar antes de aplicarlo lo dice el prompt de la propia acción.
- **Los Comandos siguen aparte:** son dinámicos (los propone el planificador) y no encajan en una lista fija.

## El panel

- Se abre con **Acciones** en la barra, o escribiendo «Acciones» en la paleta (Ctrl+K / ⌘K), y sale en una ventana en el centro de la pantalla, sobre la página oscurecida.
- Tiene buscador; **Atajos** (fijos, más **Registro de acciones**); y **Colecciones** con flecha, que al abrirse muestran sus acciones a la derecha.
- Al pulsar una acción sale su propuesta y **Ejecutar**.
- **Registro:** lo más nuevo arriba. La acción en marcha, con borde verde intermitente; la que espera a los agentes, con borde discontinuo. Al abrir una se ven sus pasos y lo que dejó, y se puede cancelar.

## Primera tanda

- **Git:**
  - commit con todos los cambios (para si se cuela algo que no debería);
  - qué ha cambiado y por qué;
  - revisar el `.gitignore` (solo toca ese fichero);
  - preparar el push (da el comando; no lo hace).
- **Repositorio:**
  - buscar secretos y lo que no debería subirse (nunca escribe un secreto);
  - limpiar lo que dejan los agentes (lo mueve a `.foreman/papelera/<fecha>/`, sin borrar).
- **Foreman:** resumen del día; revisar los tickets atascados.

## Para más adelante

- Más colecciones (se descartó «Calidad» de momento).
- Que «Preparar el push» deje el comando como tarea con el aviso de «Hecho».
