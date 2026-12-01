# Freesound plugin and plugin categories — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `freesound` plugin that lets chosen agents search Freesound and download previews of CC0 (and, when they ask, CC-BY) sounds into the project, plus categories in Configuración → Plugins.

**Architecture:** A new `src/freesound.ts` modelled on `src/gemini.ts` (secret in the project's secrets, agent tools in Foreman's MCP, a `FreesoundPlugin` class for the panel), wired through `plugins.ts`, `mcp.ts`, `server.ts`, `settings.ts`, `dispatcher.ts`, `chat.ts`. The panel gets a `FreesoundSettings` side panel and groups the plugin list by a new `category` field.

**Tech Stack:** Node 22 TypeScript (type stripping, no build), `node:test`, Preact panel.

**Spec:** `specs/plugins.md`, sections «Freesound (sonidos)» and «Categorías».

## Global Constraints

- Allowed licenses are only `cc0` → Freesound `"Creative Commons 0"` and `cc-by` → `"Attribution"`. Default `["cc0"]`. Anything else in `licenses` is an error; NonCommercial and Sampling+ can never be requested.
- API base `https://freesound.org/apiv2`, overridable with env `FOREMAN_FREESOUND_API` (read with `fromEnv('FREESOUND_API')` from `config.ts`). Key in header `Authorization: Token <key>`, never in a URL.
- Endpoints: `GET /search/?query=&filter=&sort=&fields=&page=&page_size=15`, `GET /sounds/<id>/?fields=…`, `GET /usage/`. Error bodies carry `detail`.
- Search `fields`: `id,name,username,license,duration,tags,avg_rating,num_downloads,url,previews`.
- Sort values exposed: `score`, `rating_desc`, `downloads_desc`, `duration_asc`, `duration_desc`, `created_desc`.
- Preview keys: `preview-hq-mp3` (format `mp3`, default) and `preview-hq-ogg` (format `ogg`). Download the preview URL only if its host is `freesound.org` or ends in `.freesound.org`; the key is never sent to it.
- Secret file: `<secretsDir>/plugins/freesound.json`, `{ apiKey, connectedAt, lastError }`, mode 0600; the panel only sees `…` + last 4 chars.
- Paths: same rules as `gemini_image` (inside the project, not in Foreman's data folder nor `.git`); reuse its `inProject` (export it from `gemini.ts`).
- Sidecar: `<file>.json` next to the audio, `{ id, name, author, license, url, credit }`.
- Credit line format: `"<name>" por <username> (<url>), licencia CC BY` (Freesound reports only «Attribution», not its version); for CC0, `credit` is `null`.
- Panel and agent text in Spanish; code comments in English. Category labels: `Redes sociales`, `Proveedores de IA`, `Arte y efectos`.
- No commits: the person commits when she asks.

## Review Focus

- A sound whose license is `Attribution NonCommercial` reaching `freesound_download` by id (not from a filtered search) → refused, nothing written.
- The agent passes `licenses: ["cc-by-nc"]` or `["sampling+"]` → error naming the two allowed values.
- A `previews` URL on another host (e.g. a tampered response) → refused, no fetch.
- Invalid key (401 `{"detail":"Invalid token."}`) and throttling (429) → errors in words, no file.
- The target file exists without `overwrite` → saved beside it (`-<base36>` suffix), like Gemini, with its own sidecar.

---

### Task 1: Categories in `PLUGINS` and the grouped list

**Files:**
- Modify: `src/plugins.ts` (type `PluginId`, `PLUGINS`)
- Modify: `panel/src/plugins.tsx` (`PluginsData.list` type, `PluginsSettings`)
- Modify: `panel/src/styles/plugins.css` (group heading)
- Test: `test/plugins-categories.test.ts` (new)

**Interfaces:**
- Produces: `export type PluginCategory = 'social' | 'ai' | 'art'`; `export const PLUGIN_CATEGORIES: { id: PluginCategory; name: string }[]` in order `social` («Redes sociales»), `ai` («Proveedores de IA»), `art` («Arte y efectos»); each `PLUGINS` entry gains `category: PluginCategory`. `/api/plugins` sends `categories: PLUGIN_CATEGORIES` beside `list`.

- [ ] **Step 1: Write the failing test** — `plugins: cada plugin tiene una categoría conocida`: every `PLUGINS` item's `category` is in `PLUGIN_CATEGORIES`; `instagram`, `tiktok`, `youtube`, `x` are `social`; `gemini` is `ai`.
- [ ] **Step 2: Run** `bin/foreman test` (or `node --test test/plugins-categories.test.ts`) — expected FAIL (no `category`).
- [ ] **Step 3: Implement** the type, constant and fields; in `server.ts` add `categories: PLUGIN_CATEGORIES` to the `/api/plugins` response. In `PluginsSettings`, render one `<h3 class="plugin-group">` per category that has plugins, each followed by its own `<ul class="plugin-list">` with the existing rows. CSS: `.plugin-group { margin: 18px 0 0; font: 600 12px var(--disp); text-transform: uppercase; letter-spacing: .06em; color: var(--soft); }` and `.plugin-group + .plugin-list { margin-top: 8px; }`.
- [ ] **Step 4: Run** the test — PASS; `npx tsc -p tsconfig.json` clean.

### Task 2: Config and secret for `freesound`

**Files:**
- Create: `src/freesound.ts` (secret part)
- Modify: `src/plugins.ts` (`PluginId` gains `'freesound'`; `PLUGINS` entry `{ id: 'freesound', name: 'Freesound (sonidos)', category: 'art', description: 'Da a los agentes que elijas una herramienta para buscar sonidos en Freesound y guardarlos en el proyecto, solo con licencias libres (CC0, y CC BY si el agente lo pide sabiendo que hay que citar al autor). Con tu clave de la API, gratis.' }`)
- Modify: `src/settings.ts` (`setPlugin` accepts `'freesound'`; only `agents`)
- Test: `test/freesound.test.ts` (new; imitated API with `createServer` as in `test/gemini.test.ts`)

**Interfaces:**
- Produces in `src/freesound.ts`: `type FreesoundSecret = { apiKey: string; connectedAt: string; lastError: string | null }`; `readFreesoundSecret(config: Config): FreesoundSecret | null`; `writeFreesoundSecret(config: Config, s: FreesoundSecret | null): void`; `class FreesoundError extends Error { status: number }`; `call(path: string, key: string): Promise<any>` (GET, 30 s timeout, throws `FreesoundError(explain(status, body))`).
- `explain`: 401 → `'Freesound no acepta la clave: cópiala otra vez de freesound.org/apiv2/apply'`; 429 → `'Freesound limita las peticiones ahora mismo (unas 60 por minuto y 2.000 al día): espera un poco'`; 404 → `'Freesound no tiene ese sonido'`; else `` `Freesound: ${detail || `HTTP ${status}`}` ``.

- [ ] **Step 1: Write the failing test** — `freesound: la configuración`: `parsePlugins({ freesound: true }, ['a'], ['a']).freesound` deep-equals `{ agents: ['a'] }`; `setPlugin` on a temp `foreman.json` with `{ agents: ['arte'] }` writes `plugins.freesound.agents`.
- [ ] **Step 2: Run** — FAIL (unknown plugin).
- [ ] **Step 3: Implement** the `PLUGINS` entry, the secret helpers (copy Gemini's 0700/0600 handling) and `call`/`explain`.
- [ ] **Step 4: Run** — PASS.

### Task 3: The agent tools

**Files:**
- Modify: `src/freesound.ts` (tools, note)
- Modify: `src/gemini.ts` (export `inProject`)
- Modify: `src/mcp.ts` (after Gemini: push `freesoundTools(bus, s, env.agent)` when the agent is in `plugins.freesound.agents`)
- Modify: `src/dispatcher.ts:142`, `src/chat.ts:283` (append `freesoundNote(config, agent.id)` after `geminiNote`)
- Test: `test/freesound.test.ts`

**Interfaces:**
- Consumes: Task 2's `call`, `readFreesoundSecret`; `inProject(config, p, what)` from `gemini.ts`.
- Produces: `freesoundTools(bus: Bus, s: PluginSettings, agent: string)` → `[freesound_search, freesound_download, freesound_status]` (same `{ name, description, inputSchema, call, run? }` shape as Gemini; `search`/`download`/`status` use `run` because they await the network, `call` throws like Gemini's); `freesoundNote(config: Config, agent: string): string`; `LICENSES = { cc0: 'Creative Commons 0', 'cc-by': 'Attribution' }`; `licenseFilter(list: string[]): string` → `license:("Creative Commons 0" OR "Attribution")`.

Imitated API (in the test): `/search/` returns two sounds (one CC0, one Attribution) with `previews['preview-hq-mp3']` pointing at the test server's `/previews/<id>.mp3` — the test sets `FOREMAN_FREESOUND_PREVIEW_HOSTS=127.0.0.1` so the host check accepts it (read with `fromEnv('FREESOUND_PREVIEW_HOSTS')`, comma list, added to `freesound.org`); `/sounds/3/` is `Attribution NonCommercial`; `/sounds/4/` has a preview on `evil.example`; `/usage/` returns `{ current: { burst: { num: 3, limit: 60 }, sustained: { num: 40, limit: 2000 } } }`; any request without `Authorization: Token buena` gets 401 `{ detail: 'Invalid token.' }`; mode `quota` → 429.

- [ ] **Step 1: Write the failing tests**
  - `freesound: solo los agentes elegidos y con clave`: tools absent for `lead`; `freesound_search` without secret rejects `/la clave de Freesound no está puesta/`.
  - `freesound: busca solo con licencias libres`: `search({ query: 'lluvia' })` → request `filter` contains `license:("Creative Commons 0")` and `Authorization` header, no `token=` in URL; result text lists id, name, author, license, duration. `licenses: ['cc0','cc-by']` → filter `license:("Creative Commons 0" OR "Attribution")`. `min_duration: 10, max_duration: 60` → filter also has `duration:[10 TO 60]`. `licenses: ['cc-by-nc']` rejects `/solo cc0 y cc-by/`. `sort: 'rating'` rejects listing the six values.
  - `freesound: descarga la previsualización con su crédito`: `download({ id: 1, path: 'sonidos/lluvia' })` writes `sonidos/lluvia.mp3` (bytes from the fake) and `sonidos/lluvia.mp3.json` with `license: 'Creative Commons 0'`, `credit: null`. `download({ id: 2, path: 'sonidos/viento' })` (Attribution) with default licenses rejects `/es CC BY.*licenses/`; with `licenses: ['cc0','cc-by']` succeeds, sidecar `credit` matches `/^"[^"]+" por \w+ \(https?:\/\/[^)]+\), licencia CC BY/` and the reply contains the credit and `va en el texto del post`. `format: 'ogg'` writes `.ogg`.
  - Review Focus: id 3 (NonCommercial) rejects even with both licenses and writes nothing; id 4 rejects `/no es de freesound\.org/` and the fake server never sees a request for `evil.example`; existing file without `overwrite` → reply `/Ya había un fichero/` and a `-\w+\.mp3` sibling with its own `.json`; `path: '../fuera'` → `/no está dentro del proyecto/`; key `mala` → `/no acepta la clave/`; mode `quota` → `/limita las peticiones/`.
  - `freesound_status` → `/La clave está puesta[\s\S]*3 de 60 en el último minuto[\s\S]*40 de 2000 en el último día/`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Download flow: validate `licenses` → `GET /sounds/<id>/?fields=id,name,username,license,url,previews` → check `license` ∈ the asked Freesound names (else error saying which license it has and that NonCommercial/others are never allowed) → check preview host → `fetch` it (no auth header, 120 s timeout, max 100 MB) → write `<base>.<format>` (or the `-<base36>` sibling) and its `.json`. Search results as plain text, one sound per block. Note text: tells the agent what the tools are for, that `licenses` defaults to CC0, that asking for `cc-by` means crediting the author in the post text with the line the tool gives, and that the `.json` beside each sound records it for whoever publishes.
- [ ] **Step 4: Run** `bin/foreman test` and `npx tsc -p tsconfig.json` — PASS.

### Task 4: Panel: connect the key and choose agents

**Files:**
- Modify: `src/freesound.ts` (`FreesoundPlugin`)
- Modify: `src/server.ts` (construct beside Gemini at ~234; `freesound: freesound.view()` in `/api/plugins`; routes `POST /api/plugins/freesound` → `setPlugin(…, body.on ? { agents: body.agents } : null)` then reload as Gemini does; `POST /api/freesound/connect`, `POST /api/freesound/disconnect`)
- Modify: `panel/src/plugins.tsx` (`FreesoundView` type, `pluginState` line, `FreesoundSettings`, render it in the side panel)
- Test: `test/freesound.test.ts`

**Interfaces:**
- Produces: `class FreesoundPlugin { constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void); connect(apiKey: string): Promise<FreesoundView>; disconnect(): void; view(): FreesoundView }`, `type FreesoundView = { on: boolean; agents: string[]; connection: { connectedAt: string; hint: string; error: string | null } | null }`. `connect` checks the key with `GET /usage/`.

- [ ] **Step 1: Write the failing test** — `freesound: la clave se comprueba y no la ve ningún agente`: `connect('mala')` rejects `/no acepta la clave/` and nothing is saved; `connect('buena')` → `view().connection.hint === '…uena'`, and `JSON.stringify(view)` doesn't contain `"buena"`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `FreesoundPlugin`, the routes and `FreesoundSettings` (same structure as `GeminiSettings` without model/size/perDay: agents fieldset «Agentes que pueden buscar sonidos», key input with a `<details>` «Cómo conseguir la clave»: create an account, go to freesound.org/apiv2/apply, create credentials, copy the «Client secret/Api key»; activate/save/deactivate buttons). `pluginState` line: `clave puesta` / `sin clave`.
- [ ] **Step 4: Run** tests and `npx tsc -p tsconfig.json` — PASS.
- [ ] **Step 5: Check the panel** from a copy of the repo in the scratchpad (per `CLAUDE.md`: test `foreman.json`, another port, `--no-dispatch`, empty `FOREMAN_PROJECTS`, `claudeBin` → `test/fake-claude.mjs`), screenshot Configuración → Plugins with playwright-core from `/var/www/tinysearch/node_modules` and `/usr/bin/google-chrome`: three groups in order, Freesound under «Arte y efectos», its side panel opens.

### Task 5: Docs

**Files:**
- Modify: `CLAUDE.md` (the `plugins.ts` bullet: add `freesound.ts`, sounds from Freesound, CC0/CC BY previews, and that the list is grouped by category)
- Modify: `docs/guia.md` (the plugins section: a Freesound paragraph matching the spec)

- [ ] **Step 1:** Edit both; run `bin/foreman test` once more — all PASS.
