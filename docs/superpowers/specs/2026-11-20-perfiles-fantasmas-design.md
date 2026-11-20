# Perfiles de fantasmas

Fecha: 2026-11-20. Diseño para construir; lo que queda por decidir al construir está al final.

## Por qué

Un proyecto tiene un público objetivo, y ese público no cambia de una tanda a otra. Hoy los tipos de usuario solo existen dentro de cada tanda: Opus los inventa al prepararla y la persona los revisa cada vez, así que no puede fijar «esta es mi gente».

La comparación de resultados sigue siendo la de hoy: una tanda con la que repite (`parentId`), con las mismas personas. Las tandas nuevas de los mismos perfiles se parecen más entre sí (la misma reserva de personas), pero no se comparan número a número, porque cada una prueba otra cosa. Comparar por perfil entre tandas cualesquiera queda fuera.

Con este cambio, los **perfiles** pasan a ser del proyecto: se definen una vez y cada tanda elige cuáles entran. El perfil dice **quién es** la persona; la tanda dice **qué se prueba**.

## Objetivos

- Los perfiles del proyecto, cada uno con su nombre, su descripción y sus limitaciones, en la barra lateral de Fantasmas, entre «Nueva tanda» y la lista de tandas.
- Una lista fija de **limitaciones** que Foreman trae escritas y que se marcan en el perfil, además del texto libre para las demás.
- Las limitaciones que se pueden hacer reales en el navegador, hechas reales en el navegador, no solo en el prompt.
- En cada tanda nueva se eligen los perfiles uno a uno, o con «Todos», y cuántos fantasmas de cada uno.
- Las personas concretas de un perfil se guardan en el perfil. Cada tanda saca al azar de ellas y «Repetir» usa exactamente las mismas.

## Lo que no se hace

- Ver la pantalla como imagen. El fantasma sigue viendo la página como texto. Las limitaciones que solo tienen sentido con imagen (daltonismo, contraste) se dejan para cuando haya acceso a la pantalla; hoy se pueden escribir en el texto libre.
- Perfiles compartidos entre proyectos. Cada proyecto tiene su público.
- Cambiar las tandas ya hechas. Siguen con sus tipos tal cual y se ven como hoy.

## Lo que no puede pasar

- Que editar un perfil cambie una tanda ya lanzada o rompa la comparación de una repetición. La tanda guarda una copia del perfil y de sus personas al lanzarse.
- Que una limitación diga «real en el navegador» y solo vaya en el prompt.

## Cómo se construye

### Las dos decisiones

- **Los perfiles, en la base de datos del proyecto** (tabla `ghost_profiles`, en el `SCHEMA` de `bus.ts` y con su migración en `Bus.migrate()`). Se editan desde el panel. Se descartó guardarlos en el `foreman.json` porque obligaría a reiniciar Foreman en cada cambio y a escribir en un fichero del proyecto.
- **Las personas, en el perfil, como una reserva que crece.** Se descartó guardarlas solo en la tanda, como hoy: cada tanda nueva sería gente distinta y solo se podrían comparar las repeticiones.

### El perfil

`ghost_profiles`: `id`, `name`, `description` (quién es, qué sabe y qué no, cómo se comporta, en texto libre), `limitations` (JSON con los ids de la lista fija), `limits` (texto libre con otras limitaciones), `device`, `network`, `patience`, `language`, `model`, `goals` (JSON: objetivos habituales, que se usan si la tanda no dice qué probar), `people` (JSON: la reserva de `Persona`), `created_at` y `updated_at`.

Es lo mismo que un `GhostType` de hoy, salvo `count`, que pasa a ser de la tanda. `who`, `knows` y `patterns` se juntan en `description`, que es lo que la persona escribe. *(Mi decisión.)*

**La copia en la tanda.** `GhostType` no cambia de forma: la tanda guarda `who = description`, `knows` y `patterns` vacíos y `wants` con los objetivos de esa tanda en una frase. Los prompts (`ghostSystem`, `peoplePrompt`, `reviewPrompt`, `aggregatePrompt`, `rewritePrompt`) se saltan los campos vacíos, y así las tandas de antes se siguen viendo igual. *(Mi decisión.)*

**Editar un perfil y su reserva.** Si cambia quién es (la descripción, las limitaciones, las otras limitaciones, el idioma o el dispositivo), las personas de la reserva ya no le encajan: se vacía, y el panel avisa antes de guardar («Se crearán personas nuevas; las tandas hechas no cambian»). Cambiar los objetivos habituales, la paciencia o el modelo no toca la reserva. *(Mi decisión.)*

### Las limitaciones

Una lista fija en el código (`GHOST_LIMITATIONS` en `ghosts.ts`). Cada una lleva su id, su nombre, una línea que dice qué le pasa a la persona y **dónde actúa**: `navegador` o `texto`. El panel enseña cuál es cuál.

Las que actúan en el navegador (`ghost-browser.ts`):

| Limitación | Qué hace el navegador |
|---|---|
| Móvil | Lo que hoy hace `device: mobile` (pantalla, táctil, agente de usuario) |
| Red lenta | Lo que hoy hace `network: slow` |
| Móvil viejo | Red lenta y la CPU frenada (`Emulation.setCPUThrottlingRate`, ×4) |
| Baja visión | Página al 200 % (`deviceScaleFactor` a 2 con la mitad de ancho CSS): cabe la mitad y lo de abajo queda «más abajo» |
| Temblor en las manos | Cada `pulsar` cae a una distancia al azar del centro (hasta ±14 px): un botón pequeño o uno pegado a otro se falla de verdad, y el fantasma ve lo que ha pulsado |
| Solo teclado | Sin `pulsar`: solo `tecla` (Tab, Intro, flechas) y `escribir` en el campo que tiene el foco |
| Poca paciencia | `patience` a 12 |
| Otro idioma | El navegador en el idioma del perfil (`language`), que hoy ya existe |

Las que actúan solo en el texto (van en el prompt del fantasma, en su ficha y en el prompt de las personas): «lee con dificultad», «poca soltura con la tecnología», «desconfía» y «se distrae». Pueden ser más; la lista es fácil de ampliar.

**Casillas y campos.** Las casillas mandan en lo del navegador: el perfil no tiene un selector de dispositivo ni de red aparte. «Móvil» es `device: mobile` (sin marcar, escritorio); «Red lenta» es `network: slow`; «Móvil viejo» implica móvil y red lenta (las marca y no se pueden desmarcar mientras esté), y añade la CPU frenada. «Poca paciencia» pone `patience` a 12, y la paciencia se puede seguir ajustando a mano (si se sube por encima de 12, la casilla se desmarca). «Otro idioma» no es una limitación: el idioma es un campo del perfil, como hoy. *(Mi decisión.)*

**Solo teclado.** Sin `pulsar` ni `elegir`. `escribir` escribe en lo que tiene el foco (sin número). Para moverse, `tecla` (Tab, Mayús+Tab, Intro, espacio, flechas). `desplazar`, `atras` e `ir` se quedan, porque también se hacen con el teclado. La pantalla marca qué tiene el foco (`[foco]`), solo en este modo. *(Mi decisión.)*

### La tanda

- «Nueva tanda» pide qué probar (la nota de hoy), los perfiles (una casilla por perfil y «Todos») y cuántos fantasmas de cada uno (por defecto, el total repartido a partes iguales). El total sigue limitado a 100.
- Al preparar, Opus ya no inventa tipos. Hace el resumen, el pitch y el entorno como hoy y, para cada perfil elegido, **adapta los objetivos** a lo que se quiere probar. Si la tanda no dice qué probar, usa los objetivos habituales del perfil. El resultado sigue siendo `study.types` (una copia del perfil con `count` y los objetivos de esta tanda) y un `profileId` que apunta al perfil. Lo demás de la tanda (lanzar, ficha, informe, comparación) no cambia.
- Al lanzar, cada tipo saca `count` personas **al azar** de la reserva del perfil. Si no hay bastantes, Haiku crea las que faltan (sin repetir nombres) y se **añaden a la reserva**. La tanda guarda las suyas como hoy (`types[i].people`).
- «Repetir» no cambia: copia los tipos con sus personas.
- En el borrador se pueden seguir editando los tipos de esa tanda. Eso no cambia el perfil.

### Si no hay perfiles

Un proyecto sin perfiles no puede crear una tanda hasta tener alguno. En su sitio, la barra lateral ofrece:
- **«Proponer perfiles»**: Opus lee el repo y propone el público, como hoy al preparar, pero solo los perfiles. Se guardan como perfiles **propuestos** (columna `proposed`), marcados así en la barra lateral, con «Aceptar» o «Descartar» en cada uno. Así una propuesta sobrevive a un reinicio, y lo cortado se repite al arrancar, como la preparación de una tanda. Una propuesta a la vez; no espera a que acabe una tanda. Una tanda solo puede usar perfiles aceptados. *(Mi decisión.)*
- **«Copiar los de la tanda #N»**, si hay tandas de antes: convierte sus tipos (con sus personas) en perfiles.

### Panel

```
 Fantasmas
 [+ Nueva tanda]
 PERFILES                  [+]
  ● Hija que cuida a distancia
  ● Persona mayor   👁 baja visión
  ● Madre con prisa  📱 móvil · red lenta
 TANDAS
  #4 Pagar el pedido     hecho
  #3 Registro            hecho
```

- Cada perfil abre el panel lateral de configuración (`SidePanel` con `config`): nombre, descripción, las limitaciones con casillas (agrupadas en «En el navegador» y «Solo en el texto»), otras limitaciones, dispositivo, red, paciencia, idioma, modelo, objetivos habituales, las personas de su reserva (con «Quitar» en cada una) y «Borrar perfil».
- Borrar un perfil no toca las tandas que lo usaron: tienen su copia.
- «+» crea uno vacío o a partir de una frase, que Opus convierte en perfil (lo que hoy hace «añadir un tipo»).

### API y datos

- `GhostProfiles` en `ghosts.ts`: `list`, `get`, `create`, `update`, `remove`, `addPeople`.
- Rutas del proyecto: `GET/POST /api/ghosts/profiles`, `PATCH/DELETE /api/ghosts/profiles/<id>`, `POST /api/ghosts/profiles/propose` y `POST /api/ghosts/profiles/from-study/<id>`.
- `create` de la tanda: `{ note, profiles: [{ id, count }] }`.
- `GhostType` gana `profileId?: number` y `limitations?: string[]`. `GhostBrowser` recibe las limitaciones y aplica las suyas.

### Documentación

- `specs/fantasmas.md`: los perfiles, las limitaciones y el cambio en la preparación.
- `docs/guia.md`: la sección de Fantasmas.
- `CLAUDE.md`: una línea en `ghosts.ts`.

### Tests

- Perfiles: crear, editar, borrar, y la migración sobre una base de datos con tandas de antes.
- Preparación (con `fake-claude`): usa los perfiles elegidos y no inventa tipos.
- Lanzar: saca de la reserva, completa lo que falta y lo añade al perfil; «Repetir» usa las mismas personas.
- Navegador (con el Chrome de la máquina, como los tests de hoy): baja visión reduce lo visible, temblor desplaza el clic, solo teclado no deja pulsar y móvil viejo frena la CPU.

## Lo que queda para quien construye

- Los textos exactos de cada limitación y sus iconos.
- Cómo se reparte el total entre perfiles cuando no es exacto.
- El tamaño del desvío del temblor, si ±14 px resulta demasiado o demasiado poco con productos reales.
