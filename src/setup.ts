import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BusError, MODELS } from './bus.ts';
import { CONFIG_FILE, configFrom, configIn, LEGACY_CONFIG_FILE } from './config.ts';
import { claudeLogin, describeTool, LOGIN_HELP, runError } from './dispatcher.ts';
import { addProject, registered } from './projects.ts';
import { CATALOG, catalogNote } from './catalog.ts';
import { globalUsage, UsageMeter } from './usage.ts';

/** What Foreman sees in a folder before anything is written there. */
export type FolderInfo = {
  folder: string;
  exists: boolean;
  /** Exists with nothing in it (or doesn't exist): a project from scratch. */
  empty: boolean;
  /** Path of its foreman.json (or agent-bus.json), if it already has one. */
  config: string | null;
  /** Id in the registry, if it is already registered. */
  registered: string | null;
  /** Things it recognises: git, README, package.json… */
  signals: string[];
};

export type ProposalAgent = { id: string; name: string; description: string; prompt: string; model?: string; owns?: string[]; canMessage?: string[]; catalog?: string; browser?: boolean };

/** The team the assistant proposes, in the shape it writes it. */
export type Proposal = { name: string; summary: string; planners: string[]; agents: ProposalAgent[]; guide: string };

export type SetupMessage = { id: number; author: 'human' | 'assistant'; body: string; at: string; steps: string[]; error?: boolean };

type Saved = {
  folder: FolderInfo;
  messages: SetupMessage[];
  /** Last message id the assistant has read. */
  seen: number;
  session: string | null;
  proposal: Proposal | null;
  proposalError: string | null;
  startedAt: string;
};

export type SetupView = (Omit<Saved, 'seen' | 'session'> & { running: { startedAt: string; steps: string[] } | null }) | null;

const CONTRACT = resolve(dirname(fileURLToPath(import.meta.url)), '../docs/contract.md');
const FENCE = 'foreman-propuesta';
const SIGNALS: [string, string][] = [
  ['.git', 'git'],
  ['README.md', 'README.md'],
  ['CLAUDE.md', 'CLAUDE.md'],
  ['package.json', 'package.json'],
  ['pyproject.toml', 'pyproject.toml'],
  ['composer.json', 'composer.json'],
  ['Cargo.toml', 'Cargo.toml'],
  ['go.mod', 'go.mod'],
  ['TODO.md', 'TODO.md'],
  ['docs', 'docs/'],
  ['src', 'src/'],
];
const MAX_AGENTS = 12;
const MAX_STEPS = 200;
/** What every new project gets, whatever the proposal says. */
const SAFE_DEFAULTS = { permissionMode: 'auto', disallowedTools: ['Bash(git push*)', 'Bash(npm publish*)'] };
const GUIDE = 'docs/foreman.md';

const PROTOCOL = (f: FolderInfo) => `
# Tu papel: dar de alta un proyecto en Foreman

La persona quiere montar un equipo de agentes de Claude Code (Foreman Crew) para un proyecto, en la carpeta ${f.folder}. ${
  f.empty
    ? 'La carpeta está vacía o todavía no existe: el proyecto empieza de cero.'
    : `La carpeta ya tiene cosas (${f.signals.join(', ') || 'ficheros'}): es un proyecto que existe.`
} Tu trabajo es entender el proyecto y proponer el equipo. Hablas con la persona en un chat del panel: lo que escribas al final de tu turno es tu respuesta. En español, breve y claro, en Markdown.

## Cómo funciona Foreman (para que propongas bien)

Los agentes se piden trabajo con tickets. Un dispatcher lanza \`claude -p\` por ticket, en la carpeta del proyecto, con el rol del agente añadido al prompt de sistema. El contrato común que leen todos está en ${CONTRACT}: léelo si necesitas detalle.
- **Planificadores** (\`planners\`): pueden abrir tickets nuevos. El primero es con quien la persona habla en el chat del panel, y quien decide en el loop. Los demás solo abren subtickets de su trabajo.
- **owns**: las rutas del repo que son de cada agente (globs relativos a la raíz, \`**\` y \`*\`). Sirve para saber a quién pedir un cambio.
- **prompt**: el rol del agente, en segunda persona («Eres…»): qué hace, qué es suyo, qué no toca y a quién pide lo que no es suyo.
- **model**: con qué modelo de Claude trabaja cada agente: \`opus\`, \`sonnet\` o \`haiku\`. Opus razona mejor y gasta la cuota del plan más deprisa: para el planificador del chat y para los roles que revisan o deciden la arquitectura. Sonnet, para casi todo el trabajo de código. Haiku, para lo sencillo y repetitivo (documentación rutinaria, ordenar datos, triaje). Es obligatorio en cada agente; la persona lo puede cambiar luego en la pestaña Agentes.
- Un agente con id \`deploy\` es el que despliega desde la pestaña Deploy. Propónlo solo si el proyecto se despliega y la persona lo quiere.
- Nadie hace \`git push\` ni publica: Foreman lo bloquea.

## El catálogo de Foreman

Roles ya escritos que puedes proponer tal cual. Para usar uno, pon en el agente \`"catalog": "<id>"\` con su \`id\`, \`name\` y \`model\`, y deja \`description\` y \`prompt\` vacíos si te valen los del catálogo (o escríbelos si hay que adaptarlo al proyecto). El \`qa\` y el \`seo\` llevan el navegador de Foreman para probar la web.
${catalogNote()}

## Cómo trabajas

1. ${f.empty ? 'Pregunta qué quiere construir.' : 'Mira la carpeta (README, CLAUDE.md, la estructura, el manifiesto del paquete) y resume en pocas líneas lo que crees que es el proyecto. Pregunta si es así.'}
2. Pregunta de una en una lo que necesites: el objetivo, qué partes tiene, qué se despliega y dónde, qué no se debe tocar. No hagas un interrogatorio: con 3 o 4 respuestas suele bastar.
3. Propón un equipo pequeño: de 2 a 5 agentes, uno o dos planificadores. Mejor pocos y claros que muchos que se pisan.
4. Escribe la propuesta entera, cada vez que cambie, en un bloque así (JSON válido, sin comentarios):

\`\`\`${FENCE}
{
  "name": "Nombre del proyecto",
  "summary": "Una o dos frases: qué es y qué busca.",
  "planners": ["dev"],
  "agents": [
    { "id": "dev", "name": "Desarrollo", "description": "Lo que ven los demás de este agente.", "model": "sonnet", "owns": ["src/**"], "prompt": "Eres…" }
  ],
  "guide": "# Guía del proyecto para los agentes\\n\\nQuién es quién, de quién es cada ruta y las reglas del proyecto."
}
\`\`\`

   Los \`id\` en minúsculas, con letras, números y guiones. El bloque no se le enseña a la persona tal cual: el panel lo pinta al lado del chat. Fuera del bloque, cuéntale en dos líneas qué propones y por qué, y pregúntale qué cambiaría.
5. Cuando le guste, dile que pulse «Crear el proyecto». Lo crea el panel, no tú.

## Límites

- Solo puedes leer. No escribes ficheros, no ejecutas comandos, no haces \`git init\` ni instalas nada.
- No escribas código del proyecto: eso lo harán los agentes desde el tablero.
`;

/** Expands ~ and makes the path absolute (relative paths are taken from the home folder). */
export function folderPath(input: string): string {
  const s = input.trim();
  if (!s) throw new BusError('escribe la ruta de una carpeta');
  const expanded = s === '~' ? homedir() : s.startsWith('~/') ? join(homedir(), s.slice(2)) : s;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(homedir(), expanded);
}

export function inspectFolder(input: string, registry?: string): FolderInfo {
  const folder = folderPath(input);
  const exists = existsSync(folder);
  if (exists && !statSync(folder).isDirectory()) throw new BusError(`${folder} es un fichero, no una carpeta`);
  const entries = exists ? readdirSync(folder).filter((n) => n !== '.DS_Store') : [];
  const config = exists ? configIn(folder) : null;
  return {
    folder,
    exists,
    empty: entries.length === 0,
    config,
    registered: config ? (registered(config, registry)?.id ?? null) : null,
    signals: SIGNALS.filter(([name]) => entries.includes(name)).map(([, label]) => label),
  };
}

/** The foreman.json a proposal becomes. */
export function proposalConfig(p: Proposal, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return {
    name: p.name,
    root: '.',
    timezone,
    guide: GUIDE,
    planners: p.planners,
    defaults: SAFE_DEFAULTS,
    agents: p.agents.map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      ...(a.model ? { model: a.model } : {}),
      cwd: '.',
      ...(a.owns?.length ? { owns: a.owns } : {}),
      ...(a.canMessage?.length ? { canMessage: a.canMessage } : {}),
      ...(a.browser ? { browser: true } : {}),
      ...(a.catalog ? { catalog: a.catalog } : {}),
      prompt: a.prompt,
    })),
  };
}

/** Checks a proposal as Foreman would load it. Returns it cleaned up, or throws with what's wrong. */
export function checkProposal(raw: unknown, folder: string): Proposal {
  const r = raw as Partial<Proposal> | null;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  if (!r || typeof r !== 'object') throw new Error('la propuesta tiene que ser un objeto JSON');
  if (!str(r.name)) throw new Error('falta «name»');
  if (!Array.isArray(r.agents) || !r.agents.length) throw new Error('falta «agents», con al menos un agente');
  if (r.agents.length > MAX_AGENTS) throw new Error(`como mucho ${MAX_AGENTS} agentes`);
  if (!Array.isArray(r.planners) || !r.planners.length) throw new Error('falta «planners», con al menos un planificador');
  const agents = r.agents.map((a, i) => {
    // A role from the catalog fills in what the proposal left out.
    const from = str(a?.catalog) ? CATALOG.find((c) => c.id === str(a.catalog)) : undefined;
    if (str(a?.catalog) && !from) throw new Error(`el catálogo no tiene «${str(a.catalog)}» (hay ${CATALOG.map((c) => c.id).join(', ')})`);
    if (from) a = { ...a, description: str(a.description) || from.description, prompt: str(a.prompt) || from.prompt, model: str(a.model) || from.model, name: str(a.name) || from.name };
    for (const k of ['id', 'name', 'description', 'prompt'] as const)
      if (!str(a?.[k])) throw new Error(`al agente ${i + 1} le falta «${k}»`);
    const list = (v: unknown, what: string) => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new Error(`«${what}» de ${a.id} tiene que ser una lista de textos`);
      return v as string[];
    };
    const model = str(a.model);
    if (!(MODELS as readonly string[]).includes(model)) throw new Error(`«model» de ${a.id}: tiene que ser ${MODELS.join(', ')}`);
    return {
      id: str(a.id), name: str(a.name), description: str(a.description), prompt: str(a.prompt), model, owns: list(a.owns, 'owns'), canMessage: list(a.canMessage, 'canMessage'),
      ...(from ? { catalog: from.id, ...(from.browser ? { browser: true } : {}) } : {}),
    };
  });
  const proposal: Proposal = { name: str(r.name), summary: str(r.summary), planners: r.planners.map(str), agents, guide: str(r.guide) };
  configFrom(proposalConfig(proposal), join(folder, CONFIG_FILE));
  return proposal;
}

/** Takes the last proposal block out of a reply: the text without the blocks, and what was in the last one. */
export function extractProposal(text: string): { body: string; block: string | null } {
  const re = new RegExp('```' + FENCE + '[^\\n]*\\n([\\s\\S]*?)```', 'g');
  let block: string | null = null;
  for (const m of text.matchAll(re)) block = m[1].trim();
  return { body: text.replace(re, '').replace(/\n{3,}/g, '\n\n').trim(), block };
}

/**
 * The «Nuevo proyecto» conversation: one at a time, kept beside the registry so it survives a
 * restart. Each message is a headless Claude Code turn, with the person's own subscription, that
 * resumes the same session and can only read.
 */
export class Setup {
  private child: ChildProcess | null = null;
  private current: { startedAt: string; steps: string[] } | null = null;
  private stopped = false;
  private file: string;

  private dir: string;
  private claudeBin: string;
  private timeoutMs: number;
  private registry: string | undefined;
  private onChange: () => void;

  constructor(opts: { dir: string; claudeBin: string; timeoutMs: number; registry?: string; onChange: () => void }) {
    this.dir = opts.dir;
    this.claudeBin = opts.claudeBin;
    this.timeoutMs = opts.timeoutMs;
    this.registry = opts.registry;
    this.onChange = opts.onChange;
    this.file = join(opts.dir, 'setup.json');
  }

  view(): SetupView {
    const s = this.load();
    if (!s) return null;
    const { seen, session, ...rest } = s;
    return { ...rest, running: this.current };
  }

  inspect(folder: string): FolderInfo {
    return inspectFolder(folder, this.registry);
  }

  /** Starts the conversation for a folder without its config; the assistant speaks first. */
  start(input: string) {
    if (this.load()) throw new BusError('ya hay un proyecto a medias: termínalo o empieza de nuevo');
    const folder = this.inspect(input);
    if (folder.config) throw new BusError(`esa carpeta ya tiene ${basename(folder.config)}: añádela tal cual`);
    // Better now than as the assistant's first answer.
    if (claudeLogin(this.claudeBin)?.loggedIn === false) throw new BusError(LOGIN_HELP);
    this.save({ folder, messages: [], seen: 0, session: null, proposal: null, proposalError: null, startedAt: new Date().toISOString() });
    this.onChange();
    this.run(`La carpeta es ${folder.folder}. Empieza.`);
  }

  send(body: string) {
    const s = this.load();
    if (!s) throw new BusError('no hay ningún proyecto a medias');
    if (!body.trim()) throw new BusError('el mensaje está vacío');
    this.push(s, { author: 'human', body: body.trim(), steps: [] });
    this.pump();
  }

  cancel() {
    this.child?.kill('SIGTERM');
  }

  /** Forgets the conversation; nothing was written in the folder. */
  reset() {
    this.cancel();
    this.child = null;
    this.current = null;
    rmSync(this.file, { force: true });
    this.onChange();
  }

  stop() {
    this.stopped = true;
    this.cancel();
  }

  /**
   * Writes the project from the proposal and registers it. Never overwrites: if foreman.json (or
   * an older agent-bus.json) or the guide is already there, it stops. Returns the config and the registry id.
   */
  create(): { configPath: string; id: string } {
    const s = this.load();
    if (!s) throw new BusError('no hay ningún proyecto a medias');
    if (this.child) throw new BusError('espera a que el asistente termine de responder');
    if (!s.proposal) throw new BusError('todavía no hay una propuesta válida');
    const { folder } = s.folder;
    const configPath = join(folder, CONFIG_FILE);
    const guidePath = join(folder, GUIDE);
    for (const p of [configPath, join(folder, LEGACY_CONFIG_FILE), guidePath]) if (existsSync(p)) throw new BusError(`${p} ya existe: no lo sobrescribo`);
    mkdirSync(dirname(guidePath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(proposalConfig(s.proposal), null, 2) + '\n');
    writeFileSync(guidePath, (s.proposal.guide || `# ${s.proposal.name}\n\n${s.proposal.summary}`) + '\n');
    // The bus's data stays out of the project's git without touching its .gitignore.
    mkdirSync(join(folder, '.foreman'), { recursive: true });
    writeFileSync(join(folder, '.foreman', '.gitignore'), '*\n');
    const id = addProject(configPath, undefined, this.registry);
    rmSync(this.file, { force: true });
    this.onChange();
    return { configPath, id };
  }

  /** Registers a folder that already has its foreman.json (or agent-bus.json). */
  register(input: string): { configPath: string; id: string } {
    const folder = this.inspect(input);
    if (!folder.config) throw new BusError('esa carpeta no tiene foreman.json');
    if (folder.registered) throw new BusError(`ya está registrada como «${folder.registered}»`);
    try {
      return { configPath: folder.config, id: addProject(folder.config, undefined, this.registry) };
    } catch (e) {
      throw new BusError(`su ${basename(folder.config)} no carga: ${(e as Error).message}`);
    }
  }

  private load(): Saved | null {
    if (!existsSync(this.file)) return null;
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return null;
    }
  }

  private save(s: Saved) {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file, JSON.stringify(s, null, 2));
  }

  private push(s: Saved, m: Omit<SetupMessage, 'id' | 'at'>) {
    s.messages.push({ id: (s.messages.at(-1)?.id ?? 0) + 1, at: new Date().toISOString(), ...m });
    this.save(s);
    this.onChange();
  }

  /** Sends what the person wrote while the assistant was busy, all together. */
  private pump() {
    if (this.child || this.stopped) return;
    const s = this.load();
    if (!s) return;
    const unseen = s.messages.filter((m) => m.author === 'human' && m.id > s.seen);
    if (!unseen.length) return;
    s.seen = unseen.at(-1)!.id;
    this.save(s);
    this.run(unseen.map((m) => m.body).join('\n\n'));
  }

  private run(prompt: string, retry = false) {
    const s = this.load()!;
    const { folder } = s.folder;
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--name', 'foreman nuevo proyecto',
      '--append-system-prompt', PROTOCOL(this.inspectSafe(s.folder)),
      '--tools', 'Read,Glob,Grep',
      '--allowedTools', 'Read', 'Glob', 'Grep',
      '--add-dir', dirname(CONTRACT),
      '--mcp-config', JSON.stringify({ mcpServers: {} }),
      '--strict-mcp-config',
      '--permission-mode', 'auto',
      '--permission-prompts', 'none',
      ...(s.session ? ['--resume', s.session] : []),
    ];
    const startedAt = new Date().toISOString();
    const logPath = join(this.dir, 'setup-logs', `${startedAt.replace(/[:.]/g, '-')}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    const log = createWriteStream(logPath);
    log.write(`# nuevo proyecto · ${folder} · ${startedAt}\n\n`);
    const child = spawn(this.claudeBin, args, { cwd: existsSync(folder) ? folder : homedir(), env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin!.on('error', () => {});
    child.stdin!.end(prompt);
    this.child = child;
    const steps: string[] = [];
    this.current = { startedAt, steps };
    this.onChange();

    let out: any = null;
    let sessionId: string | null = null;
    let stderr = '';
    let pending = '';
    const meter = new UsageMeter();
    let cut: string | null = null;
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      meter.feed(event);
      if (event.type === 'result') out = event;
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      for (const part of event.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part.type !== 'tool_use' || steps.length >= MAX_STEPS) continue;
        steps.push(describeTool(part.name, part.input).replaceAll(`${folder}/`, ''));
        this.onChange();
      }
    };
    child.stdout!.on('data', (d: Buffer) => {
      log.write(d);
      pending += d;
      const lines = pending.split('\n');
      pending = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr!.on('data', (d) => ((stderr += d), log.write(d)));
    const timeout = setTimeout(() => {
      cut = `La respuesta superó el tiempo máximo (${Math.round(this.timeoutMs / 60_000)} min).`;
      child.kill('SIGTERM');
    }, this.timeoutMs);

    let finished = false;
    const finish = (code: number | null, spawnError?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      log.end();
      onLine(pending);
      try {
        globalUsage(this.dir).record({ source: 'setup', ref: basename(folder) }, meter.sessionId, meter.take());
      } catch {}
      // Reset while it was answering: that conversation is gone, and a new one may be running.
      if (this.child !== child) return;
      this.child = null;
      this.current = null;
      const s = this.load();
      if (!s || this.stopped) return this.onChange(); // reset while it was answering
      const ok = !cut && code === 0 && out && !out.is_error && typeof out.result === 'string';
      if (sessionId && (ok || !s.session)) s.session = sessionId;
      let again: string | null = null;
      if (ok) {
        const { body, block } = extractProposal(out.result);
        if (block !== null) {
          try {
            s.proposal = checkProposal(JSON.parse(block), folder);
            s.proposalError = null;
          } catch (e) {
            s.proposalError = (e as Error).message;
            if (!retry) again = `El panel no puede usar tu última propuesta: ${s.proposalError}. Corrígela y escríbela entera otra vez en el bloque ${FENCE}, sin repetir lo que ya me has dicho.`;
          }
        }
        this.push(s, { author: 'assistant', body: body || (block !== null ? 'He actualizado la propuesta.' : '(sin respuesta)'), steps });
      } else {
        const killed = !spawnError && code === null;
        if (!killed && s.session) s.session = null; // a resumed session that fails may be gone
        const error = cut ?? (spawnError ? `no he podido lanzar ${this.claudeBin}: ${spawnError.message}` : killed ? 'Respuesta cancelada.' : runError(out?.result || stderr.trim().slice(-1000) || `código de salida ${code}`));
        this.push(s, { author: 'assistant', body: error, steps, error: true });
      }
      if (again) this.run(again, true);
      else this.pump();
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  }

  /** The folder as it is now (it may have been created since), falling back to what was saved. */
  private inspectSafe(saved: FolderInfo): FolderInfo {
    try {
      return this.inspect(saved.folder);
    } catch {
      return saved;
    }
  }
}
