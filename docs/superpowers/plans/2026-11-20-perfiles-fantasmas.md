# Perfiles de fantasmas: plan de construcción

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Los perfiles de usuario pasan a ser del proyecto (con limitaciones que actúan de verdad en el navegador) y cada tanda elige cuáles entran, sacando sus personas al azar de la reserva de cada perfil.

**Architecture:** Un módulo nuevo, `src/ghost-profiles.ts`, con la lista fija de limitaciones, el tipo `GhostProfile`, su almacén (tabla `ghost_profiles`) y la conversión de perfil a `GhostType`. `ghosts.ts` cambia la creación, la preparación y el lanzamiento de una tanda para partir de perfiles. `ghost-browser.ts` y `ghostTools` aplican las limitaciones del navegador. En el panel, la barra lateral de Fantasmas gana la sección Perfiles y su editor.

**Tech Stack:** TypeScript con type stripping (Node 22.18+), `node:sqlite`, Preact y esbuild en el panel, Chrome por DevTools, `node --test` con `test/fake-claude.mjs`.

**Spec:** `docs/superpowers/specs/2026-11-20-perfiles-fantasmas-design.md`

## Global Constraints

- Los textos del panel y de los agentes, en español; los comentarios del código, en inglés.
- Un cambio de esquema solo con `CREATE TABLE IF NOT EXISTS` en el `SCHEMA` o con `ALTER TABLE` en `Bus.migrate()`: las bases de datos de los proyectos son reales.
- Las tandas de antes (sin `profileId`) se ven y se repiten igual que hoy.
- Una tanda guarda una copia de sus perfiles y de sus personas: editar o borrar un perfil no la cambia.
- Límites que siguen: 100 fantasmas por tanda, 12 tipos (ahora, perfiles por tanda), 5 objetivos y 80 de paciencia.
- Una limitación marcada `navegador` tiene que actuar en `GhostBrowser` o en `ghostTools`, nunca solo en el prompt.
- **Sin commits.** La persona solo quiere commits cuando los pide, y `ghosts.ts`, `ghosts.tsx`, `bus.ts`, `server.ts` y los tests llevan cambios suyos sin commit que no se deben arrastrar. Cada tarea acaba con los tests en verde, sin commit.
- Las pruebas del panel, desde una copia en el scratchpad con otro puerto, `--no-dispatch` y `FOREMAN_PROJECTS` vacío (ver `CLAUDE.md`). Nunca se toca el Foreman del 4477.

## Review Focus

1. **Un perfil borrado o editado mientras una tanda suya está en borrador o en marcha.** La tanda sigue con su copia, y lanzar no falla porque el perfil ya no exista (las personas nuevas no se guardan en ningún sitio). Test en la tarea 3.
2. **Una reserva con más personas que las pedidas.** Se sacan `count` al azar, sin repetir, y una tanda con dos tipos del mismo perfil no puede darse: un perfil entra una vez por tanda. Test en la tarea 3.
3. **«Solo teclado» en una página sin nada con foco.** `escribir` dice «No hay ningún campo con el foco: muévete con Tab» y no escribe en `body`. Test en la tarea 2.
4. **Temblor en un botón grande.** El clic desviado sigue cayendo dentro, así que el temblor no hace fallar lo que es fácil de pulsar. Test en la tarea 2.
5. **Reiniciar Foreman a mitad de «Proponer perfiles».** Al arrancar se repite, y no quedan propuestas duplicadas: la repetición borra antes las propuestas sin aceptar. Test en la tarea 4.

---

### Task 1: Limitaciones, perfiles y su tabla

**Files:**
- Create: `src/ghost-profiles.ts`
- Modify: `src/bus.ts` (añadir `ghost_profiles` al `SCHEMA`, junto a `ghost_studies`)
- Test: `test/ghost-profiles.test.ts`

**Interfaces:**
- Produces:
  - `type LimitationId = 'movil' | 'red-lenta' | 'movil-viejo' | 'baja-vision' | 'temblor' | 'solo-teclado' | 'poca-paciencia' | 'lee-mal' | 'poca-soltura' | 'desconfia' | 'se-distrae'`
  - `type Limitation = { id: LimitationId; name: string; effect: string; where: 'navegador' | 'texto' }`
  - `const GHOST_LIMITATIONS: Limitation[]` (las 7 primeras, `navegador`; las 4 últimas, `texto`)
  - `type GhostProfile = { id: number; name: string; description: string; limitations: LimitationId[]; limits: string; device: Device; network: NetworkSpeed; patience: number; language: string; model: GhostModel; goals: GhostGoal[]; people: Persona[]; proposed: boolean; createdAt: string; updatedAt: string }`
  - `normalizeLimitations(raw: unknown): LimitationId[]`: solo ids conocidos y sin repetir. Si está `movil-viejo`, añade `movil` y `red-lenta`.
  - `applyLimitations(p: Pick<GhostProfile,'limitations'|'patience'|'device'|'network'>): { device; network; patience }`: `movil` → `mobile`, si no `desktop`; `red-lenta` → `slow`, si no `normal`; `poca-paciencia` → `min(patience, 12)`.
  - `class GhostProfiles { constructor(bus: Bus); list(opts?: { proposed?: boolean }): GhostProfile[]; get(id: number): GhostProfile; create(input: Partial<GhostProfile>): GhostProfile; update(id: number, patch: Partial<GhostProfile>): { profile: GhostProfile; peopleCleared: boolean }; remove(id: number): void; accept(id: number): GhostProfile; addPeople(id: number, people: Persona[]): void }`
  - `IDENTITY_FIELDS = ['description', 'limitations', 'limits', 'language']`: si cambia alguno, `update` vacía `people` y devuelve `peopleCleared: true`. Como el dispositivo sale de `movil`, ya va incluido en `limitations`.
  - `profileToType(p: GhostProfile, count: number, goals: GhostGoal[] | null): GhostType`: `who = description`, `knows = ''`, `patterns = ''`, `wants` = los objetivos unidos con «; », `limits` = los `effect` de sus limitaciones más `limits`, `people = []`, `profileId = p.id`, `limitations = p.limitations`, más `applyLimitations`.
- `GhostType` (en `ghosts.ts`) gana `profileId?: number` y `limitations?: LimitationId[]`; `normalizeType` los conserva.

- [ ] **Step 1: Write the failing tests** in `test/ghost-profiles.test.ts` (Bus con un `foreman.json` temporal, como en `test/ghosts.test.ts`):
  - `perfiles: crear, editar y borrar`: `create({ name: 'Mayor', description: 'Jubilada', limitations: ['baja-vision', 'x'] })` guarda `limitations: ['baja-vision']`, `device: 'desktop'` y `patience: 30`. `remove` lo quita de `list()`.
  - `perfiles: «móvil viejo» implica móvil y red lenta`: `create({ limitations: ['movil-viejo'] })` da `limitations` con `movil`, `red-lenta` y `movil-viejo`, `device: 'mobile'` y `network: 'slow'`. `update(id, { limitations: ['movil-viejo', 'poca-paciencia'] })` da `patience: 12`.
  - `perfiles: cambiar quién es vacía la reserva; los objetivos no`: tras `addPeople(id, [p1, p2])`, `update(id, { goals: [...] })` da `peopleCleared: false` y 2 personas; `update(id, { description: 'Otra' })` da `peopleCleared: true` y 0 personas.
  - `perfiles: de perfil a tipo`: `profileToType(p, 3, null)` da `count: 3`, `profileId: p.id`, `who === p.description` y los objetivos del perfil. Con objetivos de la tanda, usa esos.
  - `perfiles: la tabla aparece en una base de datos de antes`: abrir un `Bus` sobre un `bus.db` creado sin `ghost_profiles` (borrar la tabla y volver a abrir) la crea, y las tandas que había siguen ahí.
- [ ] **Step 2:** `node --test test/ghost-profiles.test.ts`. Debe fallar con «Cannot find module '../src/ghost-profiles.ts'».
- [ ] **Step 3:** Escribir `src/ghost-profiles.ts` y la tabla:
  - `ghost_profiles (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', limitations TEXT NOT NULL DEFAULT '[]', limits TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT 'desktop', network TEXT NOT NULL DEFAULT 'normal', patience INTEGER NOT NULL DEFAULT 30, language TEXT NOT NULL DEFAULT 'es-ES', model TEXT NOT NULL DEFAULT 'haiku', goals TEXT NOT NULL DEFAULT '[]', people TEXT NOT NULL DEFAULT '[]', proposed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`.
  - Los textos se comprueban como en `normalizeType`. Nombre obligatorio: `BusError('ponle un nombre al perfil')`.
- [ ] **Step 4:** `node --test test/ghost-profiles.test.ts test/ghosts.test.ts` en verde, y `npx tsc -p tsconfig.json` sin errores.
- [ ] **Step 5:** Sin commit: se deja en la copia de trabajo.

### Task 2: Las limitaciones en el navegador

**Files:**
- Modify: `src/ghost-browser.ts` (`BrowserOptions`, `start`, `click`, `type`, `SNAPSHOT`)
- Modify: `src/ghosts.ts` (`ghostTools`)
- Test: `test/ghosts.test.ts` (tests nuevos con `skip: NO_CHROME`)

**Interfaces:**
- Consumes: `LimitationId` y `GhostType.limitations` (tarea 1).
- Produces:
  - `BrowserOptions` gana `slowCpu?: boolean`, `zoom?: number` (1 o 2), `tremor?: number` (px; 0 = sin temblor), `keyboardOnly?: boolean` y `random?: () => number` (para los tests).
  - `browserLimits(limitations: LimitationId[] | undefined): Pick<BrowserOptions, 'slowCpu' | 'zoom' | 'tremor' | 'keyboardOnly'>`, exportada desde `ghost-profiles.ts`: `movil-viejo` → `slowCpu`; `baja-vision` → `zoom: 2`; `temblor` → `tremor: 14`; `solo-teclado` → `keyboardOnly`.
  - `GhostBrowser.type(ref: number | null, text, submit)`: con `null`, escribe en `document.activeElement`.

- [ ] **Step 1: Write the failing tests** (con la tienda de `setup()`):
  - `navegador: baja visión ve la mitad`: con la misma página, larga (40 párrafos), `snapshot()` con `zoom: 2` deja menos líneas antes de «más abajo» que con `zoom: 1`.
  - `navegador: el temblor desvía el clic`: con `tremor: 14` y `random` fijo a 1 (desvío máximo), un enlace de 6×6 px junto a otro hace que el clic caiga en el vecino, y `click` dice «Te ha temblado la mano: has pulsado [n] en vez de [m]». Un botón de 200×60 sigue recibiendo el clic (Review Focus 4).
  - `navegador: solo teclado`: `ghostTools` de un fantasma con `limitations: ['solo-teclado']` no ofrece `pulsar` ni `elegir`; `escribir` no pide `ref`. Sin foco, responde «No hay ningún campo con el foco: muévete con Tab» (Review Focus 3). Tras `tecla Tab` hasta un campo, la pantalla marca `[foco]` en él.
  - `navegador: el móvil viejo frena la CPU`: con `slowCpu`, `start()` manda `Emulation.setCPUThrottlingRate` con `rate: 4`. Se comprueba envolviendo `send` y guardando sus llamadas.
- [ ] **Step 2:** `node --test test/ghosts.test.ts`. Los tests nuevos fallan.
- [ ] **Step 3:** Implementarlo:
  - `start`: con `zoom: 2`, `setDeviceMetricsOverride` con `width/2` y `height/2` y `deviceScaleFactor: 2`; la ventana y la captura quedan del mismo tamaño. Con `slowCpu`, `Emulation.setCPUThrottlingRate { rate: 4 }`.
  - `click`: con `tremor`, desplaza `x` e `y` cada uno en `(random()*2-1)*tremor`, mira qué `data-ghost-ref` hay en ese punto (`document.elementFromPoint`) y, si no es el pedido, lo dice.
  - `SNAPSHOT` gana un parámetro `markFocus` que añade ` [foco]` a la línea de `document.activeElement`.
  - `ghostTools`: pasa `browserLimits(t?.limitations)` a `GhostBrowser`; con `keyboardOnly`, quita `pulsar` y `elegir`, y `escribir` va sin `ref`.
- [ ] **Step 4:** `node --test test/ghosts.test.ts` en verde y `tsc` limpio.
- [ ] **Step 5:** Sin commit: se deja en la copia de trabajo.

### Task 3: Una tanda a partir de perfiles

**Files:**
- Modify: `src/ghosts.ts` (`create`, `preparePrompt`, `PREPARE_SCHEMA`, `prepare`, `begin`, `ghostSystem`, `peoplePrompt`, `reviewPrompt`, `rewritePrompt`)
- Modify: `test/fake-claude.mjs` (la preparación devuelve `goals` por perfil)
- Test: `test/ghosts.test.ts`

**Interfaces:**
- Consumes: `GhostProfiles` y `profileToType` (tarea 1).
- Produces:
  - `Ghosts.profiles: GhostProfiles`
  - `Ghosts.create(input: { note?: string; profiles: { id: number; count: number }[] }): Study`. Errores: `'elige al menos un perfil'`, `'ese perfil aún es una propuesta: acéptalo antes'`, `'un perfil solo puede entrar una vez'` y el total de más de 100.
  - Al crear, `study.types` = `profileToType(p, count, null)` por perfil y `total` = la suma de `count`.
  - `PREPARE_SCHEMA` cambia `types` por `goals: { profile: number; goals: GhostGoal[] }[]`. `prepare` sustituye los objetivos de cada tipo por los suyos (si Opus no los da, se quedan los habituales del perfil).
  - `pickPeople(pool: Persona[], n: number, random = Math.random): Persona[]`, exportada: `n` sin repetir (Fisher-Yates).

- [ ] **Step 1: Write the failing tests:**
  - `fantasmas: una tanda sale de los perfiles elegidos`: con dos perfiles, `create({ note: 'el pago', profiles: [{ id: a, count: 2 }, { id: b, count: 1 }] })` da `types` con esos nombres y `total: 3`. El prompt de preparar dice «Lo que quiere probar la persona: el pago», lleva los dos perfiles con su id, y no pide tipos.
  - `fantasmas: las personas salen al azar de la reserva y la completan`: un perfil con 5 personas y `count: 3` lanza con 3 de esas 5, sin llamar a «personas». Uno con 1 persona y `count: 3` llama a «personas» por 2; el perfil termina con 3 en su reserva y la tanda con las mismas 3.
  - `fantasmas: «Repetir» usa las mismas personas aunque la reserva cambie`: después de lanzar, `addPeople` al perfil y `rerun(id)`: los tipos de la copia tienen exactamente las personas de la original.
  - `fantasmas: un perfil borrado no rompe su tanda` (Review Focus 1): crear la tanda, `profiles.remove(a)` y lanzar. Las personas se crean y la tanda corre, sin error.
  - `pickPeople` (Review Focus 2): con `random` fijo, devuelve `n` distintas; con `n` mayor que la reserva, la reserva entera.
  - Actualizar el test grande de `preparar, revisar, lanzar…` a `create({ note, profiles })`.
- [ ] **Step 2:** `node --test test/ghosts.test.ts`. Fallan.
- [ ] **Step 3:** Implementarlo:
  - En `begin`, por cada tipo con `profileId` y perfil vivo: `pickPeople(perfil.people, count)`; si faltan, Haiku crea las que faltan y `profiles.addPeople(profileId, nuevas)`. Sin perfil, como hoy.
  - Los prompts se saltan las líneas con el campo vacío (`knows`, `patterns`).
  - `create` deja de usar `total` suelto: `NewStudy` lo manda por perfil (tarea 5).
- [ ] **Step 4:** Tests en verde y `tsc` limpio.
- [ ] **Step 5:** Sin commit: se deja en la copia de trabajo.

### Task 4: Proponer perfiles y copiarlos de una tanda; las rutas

**Files:**
- Modify: `src/ghosts.ts` (`proposeProfiles`, `profilesFromStudy`, `resume`)
- Modify: `src/server.ts` (rutas)
- Modify: `test/fake-claude.mjs` (`--name` con «perfiles» y con «perfil frase»)
- Test: `test/ghosts.test.ts`

**Interfaces:**
- Consumes: `GhostProfiles` (tarea 1).
- Produces:
  - `Ghosts.proposeProfiles(note?: string): void`: si ya hay una propuesta en marcha, `BusError('ya estoy proponiendo perfiles')`. Guarda `settings.ghost_profiles_proposing = '1'`. Opus solo lee el repo (las mismas herramientas que `prepare`), con el schema `{ profiles: GhostProfile-like[] }`, y crea cada uno con `proposed: true`. Al acabar, borra la marca.
  - `Ghosts.proposing(): boolean`
  - `Ghosts.profileFromText(text: string): Promise<GhostProfile>`: Opus convierte una frase en un perfil aceptado (el mismo prompt que `addTypePrompt`, adaptado a perfil, sin `count`). Ruta: `POST /api/ghosts/profiles` con `{ fromText }`.
  - `Ghosts.profilesFromStudy(studyId: number): GhostProfile[]`: cada tipo pasa a ser un perfil aceptado, con sus personas. `description` = `who`, `knows` y `patterns` unidos con un salto de línea.
  - En `resume`, con la marca puesta: borra los `proposed` y vuelve a proponer (Review Focus 5).
  - Rutas GET: `/api/ghosts/profiles` → `{ profiles, limitations: GHOST_LIMITATIONS, proposing }`.
  - Rutas POST: `/api/ghosts/profiles` (crear), `/api/ghosts/profiles/<id>/update`, `/api/ghosts/profiles/<id>/remove`, `/api/ghosts/profiles/<id>/accept`, `/api/ghosts/profiles/propose` y `/api/ghosts/profiles/from-study/<studyId>`. Todas devuelven lo mismo que el GET; `update` añade `peopleCleared`.
  - `/api/ghosts` (POST) pasa a `ghosts.create({ note: body.note, profiles: body.profiles })`.

- [ ] **Step 1: Write the failing tests:**
  - `fantasmas: proponer perfiles los deja como propuestas`: tras `proposeProfiles()` y esperar a que `proposing()` sea falso, hay 2 perfiles `proposed`. `create` con uno de ellos da error; tras `accept`, funciona.
  - `fantasmas: un perfil a partir de una frase`: `profileFromText('Persona mayor que desconfía')` crea un perfil aceptado con el nombre que devuelve el falso.
  - `fantasmas: copiar los perfiles de una tanda de antes`: una tanda creada con `store.create({ fields: { types: [tipo con 2 personas] } })` da un perfil con esas 2 personas y `proposed: false`.
  - `fantasmas: una propuesta cortada se repite sin duplicar` (Review Focus 5): poner la marca y un perfil `proposed` a mano, `resume()` y esperar. Quedan solo los nuevos.
- [ ] **Step 2:** Fallan.
- [ ] **Step 3:** Implementar los métodos y las rutas, junto a las de `/api/ghosts` en `server.ts`, con `changed()` tras cada escritura.
- [ ] **Step 4:** Tests en verde, `tsc` limpio y `bin/foreman test` entero en verde.
- [ ] **Step 5:** Sin commit: se deja en la copia de trabajo.

### Task 5: El panel

**Files:**
- Modify: `panel/src/ghosts.tsx` (barra lateral, `NewStudy`, `ProfileEditor` nuevo)
- Modify: `panel/src/styles/ghosts.css`

**Interfaces:**
- Consumes: las rutas de la tarea 4.

- [ ] **Step 1:** En la barra lateral, entre «+ Nueva tanda» y la lista, la sección **Perfiles**:
  - Un «+» con dos opciones: «Vacío» y «A partir de una frase». La frase va a `/api/ghosts/profiles` con `{ fromText }`; `create` la convierte con Opus usando `addTypePrompt`, que se reutiliza.
  - Una fila por perfil: nombre, iconos de sus limitaciones de navegador y la marca «propuesto» con «Aceptar» y «Descartar».
  - Sin perfiles: «Proponer perfiles» y, si hay tandas, «Copiar los de la tanda #N» (la última terminada).
  - Mientras se propone, «Opus está leyendo el proyecto…».
  - «Nueva tanda», desactivado sin perfiles aceptados, con el título «Primero define los perfiles».
- [ ] **Step 2:** `ProfileEditor`, en `SidePanel` con `config`:
  - Nombre, descripción, idioma, modelo, paciencia y objetivos habituales (hasta 5).
  - Las limitaciones con casillas, en dos grupos: «En el navegador» y «Solo en el texto», cada una con su `effect` debajo. «Móvil viejo» marca y bloquea «Móvil» y «Red lenta».
  - Otras limitaciones (texto libre).
  - La reserva de personas, con «Quitar» en cada una.
  - «Borrar perfil».
  - Si se va a cambiar algo de `IDENTITY_FIELDS` y hay personas, el botón de guardar avisa: «Se crearán personas nuevas; las tandas hechas no cambian».
- [ ] **Step 3:** `NewStudy`:
  - «Qué quieres probar».
  - Una casilla por perfil aceptado y «Todos».
  - Un número por perfil elegido; al cambiar el total, se reparte a partes iguales y el resto va a los primeros.
  - «Preparar la tanda» manda `{ note, profiles: [{ id, count }] }`.
- [ ] **Step 4:** Probarlo en una copia del repo en el scratchpad, con un `foreman.json` de prueba, otro puerto, `--no-dispatch`, `FOREMAN_PROJECTS` vacío y `claudeBin` apuntando a `test/fake-claude.mjs`. Con playwright-core de `/var/www/tinysearch/node_modules` y `/usr/bin/google-chrome`, capturar:
  - la barra lateral con perfiles;
  - el editor;
  - «Nueva tanda» con dos perfiles elegidos;
  - una tanda preparada.

  Revisarlo en tema oscuro y claro y a 390 px de ancho.
- [ ] **Step 5:** Sin commit: se deja en la copia de trabajo.

### Task 6: Documentación

**Files:**
- Modify: `specs/fantasmas.md`, `docs/guia.md` (sección Fantasmas), `CLAUDE.md` (la línea de `ghosts.ts` y `ghost-profiles.ts`)

- [ ] **Step 1:** En `specs/fantasmas.md`:
  - Reescribir el paso 1 de «El recorrido de una tanda»: se eligen perfiles y Opus adapta los objetivos.
  - Añadir la sección «Perfiles y limitaciones», con la tabla de limitaciones de navegador y lo que hace cada una.
  - En «Datos», `ghost_profiles`.
  - En «Panel», la sección Perfiles.
- [ ] **Step 2:** `docs/guia.md`, lo mismo para quien usa el panel. `CLAUDE.md`, la línea de `ghost-profiles.ts`.
- [ ] **Step 3:** `bin/foreman test` en verde.
- [ ] **Step 4:** Sin commit: se deja en la copia de trabajo.
