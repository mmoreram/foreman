import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { BusError } from './bus.ts';
import { agentMcpServers, configFrom, LEGACY_CONFIG_FILE, type Config, type McpServer } from './config.ts';
import { CATALOG } from './catalog.ts';
import { PLUGINS, VIDEO_PLUGIN_IDS, youtubeChannel, type PluginId } from './plugins.ts';

/** Where an MCP server is set: for the whole project (`defaults`) or for one agent (its id). */
export type McpScope = 'defaults' | string;

/** An MCP server Claude Code already knows, that a project can take. */
export type KnownMcp = { name: string; server: McpServer; from: string };

/** What the Configuración tab shows. Env values never leave the server: only their names. */
export function settingsView(config: Config, configPath: string) {
  const rel = (p: string | null) => (p ? relative(config.root, p).split(sep).join('/') || '.' : null);
  const show = (servers: Record<string, McpServer> | undefined) =>
    Object.entries(servers ?? {}).map(([name, s]) => ({ name, ...describe(s) }));
  return {
    configPath,
    configFile: basename(configPath),
    // Projects from before the name keep their agent-bus.json as it is, unless the person says otherwise.
    editable: basename(configPath) !== LEGACY_CONFIG_FILE,
    project: {
      name: config.name,
      root: config.root,
      timezone: config.timezone,
      guide: rel(config.guide),
      todoFile: rel(config.todoFile),
      specs: config.specs.map((d) => rel(d)),
      planners: config.planners,
      mcpName: config.mcpName,
    },
    mcp: {
      defaults: show(config.defaults.mcpServers),
      agents: config.agents.map((a) => ({
        id: a.id,
        name: a.name,
        own: show(a.mcpServers),
        effective: Object.keys(agentMcpServers(config, a)),
      })),
    },
  };
}

/** A server in one line, without secrets: the command and its arguments, or the URL. */
function describe(s: McpServer) {
  return 'url' in s
    ? { kind: s.type, target: s.url, env: Object.keys(s.headers ?? {}) }
    : { kind: 'stdio' as const, target: [s.command, ...(s.args ?? [])].join(' '), env: Object.keys(s.env ?? {}) };
}

/**
 * The MCP servers Claude Code has for this person (user scope, and local scope for this folder)
 * and the project's .mcp.json: what can be imported in one click. Foreman's own are left out.
 */
export function claudeMcpServers(config: Config): (KnownMcp & ReturnType<typeof describe>)[] {
  const out: KnownMcp[] = [];
  const add = (servers: unknown, from: string) => {
    for (const [name, s] of Object.entries((servers && typeof servers === 'object' ? servers : {}) as Record<string, any>)) {
      if (!s || typeof s !== 'object' || name === 'foreman' || name === 'agent-bus') continue;
      if (typeof s.command === 'string' && /\/bin\/(foreman|agent-bus)$/.test(s.command)) continue;
      if (out.some((k) => k.name === name)) continue;
      const server: McpServer =
        s.type === 'http' || s.type === 'sse'
          ? { type: s.type, url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
          : { command: s.command, ...(s.args?.length ? { args: s.args } : {}), ...(s.env && Object.keys(s.env).length ? { env: s.env } : {}) };
      out.push({ name, server, from });
    }
  };
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const file = dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json');
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    add(raw.mcpServers, 'Claude Code (usuario)');
    add(raw.projects?.[config.root]?.mcpServers, 'Claude Code (este proyecto)');
  } catch {}
  try {
    add(JSON.parse(readFileSync(join(config.root, '.mcp.json'), 'utf8')).mcpServers, '.mcp.json del proyecto');
  } catch {}
  return out.map((k) => ({ ...k, ...describe(k.server) }));
}

/** The server set as `name` in `scope`, as written in the config file. */
export function mcpServerAt(configPath: string, scope: McpScope, name: string): McpServer | null {
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  const holder = scope === 'defaults' ? raw.defaults : (raw.agents ?? []).find((a: any) => a.id === scope);
  return holder?.mcpServers?.[name] ?? null;
}

/**
 * Sets (or with null, removes) one MCP server in the project's config file, in `defaults` or in one
 * agent. The whole file is checked as Foreman would load it before anything is written; the server
 * picks the change up by itself, as with any edit. Rewrites the file with two-space JSON.
 */
export function setMcpServer(configPath: string, scope: McpScope, name: string, server: McpServer | null) {
  if (basename(configPath) === LEGACY_CONFIG_FILE)
    throw new BusError(`este proyecto usa ${LEGACY_CONFIG_FILE}, de antes de Foreman: su configuración no se cambia desde el panel`);
  if (!existsSync(configPath)) throw new BusError(`no encuentro ${configPath}`);
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  let holder: any;
  if (scope === 'defaults') holder = raw.defaults ??= {};
  else {
    holder = (raw.agents ?? []).find((a: any) => a.id === scope);
    if (!holder) throw new BusError(`no existe el agente «${scope}»`);
  }
  const servers = { ...holder.mcpServers };
  if (server) servers[name] = server;
  else if (!(name in servers)) throw new BusError(`«${name}» no está en ${scope === 'defaults' ? 'el proyecto' : scope}`);
  else delete servers[name];
  if (Object.keys(servers).length) holder.mcpServers = servers;
  else delete holder.mcpServers;
  if (scope === 'defaults' && !Object.keys(raw.defaults).length) delete raw.defaults;
  try {
    configFrom(raw, configPath);
  } catch (e) {
    throw new BusError((e as Error).message);
  }
  writeFileSync(configPath, JSON.stringify(raw, null, 2) + '\n');
}

/**
 * Starts a stdio MCP server and asks for its tools, the way an agent's run would: whether it works
 * here, before giving it to an agent. Remote ones aren't tried: nothing is sent to them from here.
 */
export function testMcpServer(server: McpServer, cwd: string, timeoutMs = 20_000): Promise<{ ok: true; tools: string[] } | { ok: false; error: string }> {
  if ('url' in server) return Promise.resolve({ ok: false, error: 'Los servidores remotos (http o sse) no se prueban desde aquí: se comprueban en la primera ejecución del agente.' });
  return new Promise((resolveTest) => {
    let done = false;
    let stderr = '';
    let buffer = '';
    const child = spawn(server.command, server.args ?? [], { cwd, env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (r: { ok: true; tools: string[] } | { ok: false; error: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill('SIGTERM');
      resolveTest(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: `No ha respondido en ${timeoutMs / 1000} s.${stderr ? ` ${stderr.trim().slice(-300)}` : ''}` }), timeoutMs);
    const send = (msg: unknown) => child.stdin!.write(JSON.stringify(msg) + '\n');
    child.on('error', (e) => finish({ ok: false, error: `No se puede lanzar «${server.command}»: ${e.message}` }));
    child.on('exit', (code) => finish({ ok: false, error: `Se ha cerrado (código ${code}) antes de responder.${stderr ? ` ${stderr.trim().slice(-300)}` : ''}` }));
    child.stdin!.on('error', () => {});
    child.stderr!.on('data', (d) => (stderr += d));
    child.stdout!.on('data', (d: Buffer) => {
      buffer += d;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish({ ok: false, error: `Error al iniciar: ${msg.error.message ?? JSON.stringify(msg.error)}` });
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        }
        if (msg.id === 2) {
          if (msg.error) return finish({ ok: false, error: `Error al pedir sus herramientas: ${msg.error.message ?? JSON.stringify(msg.error)}` });
          finish({ ok: true, tools: (msg.result?.tools ?? []).map((t: any) => String(t.name)) });
        }
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'foreman', version: '0.1.0' } } });
  });
}

// ── The crew's agents, from the panel ───────────────────────────────────────────────────────────

/** What the panel edits of an agent: as written in the config file (not with the defaults filled). */
export type AgentForm = { id: string; name: string; description: string; prompt: string; color: string | null; owns: string[]; canMessage: string[]; cwd: string | null; browser: boolean; lan: boolean; catalog: string | null; model: string | null };
export const AGENT_LIMITS = { name: 40, description: 600, prompt: 20000, owns: 100, path: 300 };
const HEX = /^#[0-9a-f]{6}$/i;

function editableConfig(configPath: string): any {
  if (basename(configPath) === LEGACY_CONFIG_FILE)
    throw new BusError(`este proyecto usa ${LEGACY_CONFIG_FILE}, de antes de Foreman: su configuración no se cambia desde el panel`);
  if (!existsSync(configPath)) throw new BusError(`no encuentro ${configPath}`);
  return JSON.parse(readFileSync(configPath, 'utf8'));
}

/** Checked as Foreman would load it, then written: the server picks it up by itself. */
function writeChecked(configPath: string, raw: any) {
  try {
    configFrom(raw, configPath);
  } catch (e) {
    throw new BusError((e as Error).message);
  }
  writeFileSync(configPath, JSON.stringify(raw, null, 2) + '\n');
}

export function agentForm(configPath: string, id: string): AgentForm {
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  const a = (raw.agents ?? []).find((x: any) => x.id === id);
  if (!a) throw new BusError(`«${id}» no está en ${basename(configPath)}`);
  return {
    id: a.id, name: a.name ?? '', description: a.description ?? '', prompt: a.prompt ?? '', color: a.color ?? null,
    owns: a.owns ?? [], canMessage: a.canMessage ?? ['*'], cwd: a.cwd ?? null,
    browser: !!a.browser, lan: !!a.lan, catalog: a.catalog ?? null, model: a.model ?? null,
  };
}

/** An id from a name: «Infraestructura y despliegue» → infraestructura-y-despliegue. */
function agentSlug(name: string): string {
  const s = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return /^[a-z]/.test(s) ? s : `agente${s ? `-${s}` : ''}`;
}

/**
 * Creates an agent (no id) or changes one, in the project's config file. Only what the panel edits
 * changes: the rest of the agent (tools, permissions, MCP servers) stays as written. The id never
 * changes, so its tickets keep their owner. `taken`: ids it can't have (advisors, operators…).
 */
export function saveAgent(configPath: string, input: Record<string, unknown>, taken: string[]): AgentForm {
  const raw = editableConfig(configPath);
  const text = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '');
  const list = (k: string) =>
    (Array.isArray(input[k]) ? (input[k] as unknown[]) : typeof input[k] === 'string' ? (input[k] as string).split('\n') : []).map((x) => String(x).trim()).filter(Boolean);
  const name = text('name');
  if (!name) throw new BusError('ponle un nombre');
  if (name.length > AGENT_LIMITS.name) throw new BusError(`el nombre, como mucho ${AGENT_LIMITS.name} caracteres`);
  const description = text('description');
  if (!description) throw new BusError('escribe de qué se encarga: es lo que leen los demás para saber qué pedirle');
  if (description.length > AGENT_LIMITS.description) throw new BusError(`la descripción, como mucho ${AGENT_LIMITS.description} caracteres`);
  const prompt = text('prompt');
  if (!prompt) throw new BusError('escribe su papel: quién es y cómo trabaja');
  if (prompt.length > AGENT_LIMITS.prompt) throw new BusError(`el papel, como mucho ${AGENT_LIMITS.prompt} caracteres`);
  const color = text('color');
  if (color && !HEX.test(color)) throw new BusError('el color, como #3d6b8a');
  const owns = [...new Set(list('owns'))];
  if (owns.length > AGENT_LIMITS.owns) throw new BusError(`como mucho ${AGENT_LIMITS.owns} rutas`);
  for (const o of owns) if (o.length > AGENT_LIMITS.path || /\s/.test(o) || o.startsWith('/') || o.split('/').includes('..')) throw new BusError(`«${o}»: una ruta del repo, relativa a la raíz, sin espacios ni «..»`);
  const canMessage = list('canMessage');
  raw.agents ??= [];
  const ids = new Set<string>(raw.agents.map((a: any) => a.id));
  for (const c of canMessage) if (c !== '*' && !ids.has(c)) throw new BusError(`puede pedir a «${c}», que no es un agente del proyecto`);
  const id = text('id');
  let agent: any;
  if (id) {
    agent = raw.agents.find((a: any) => a.id === id);
    if (!agent) throw new BusError(`«${id}» no está en ${basename(configPath)}`);
  } else {
    const used = new Set([...ids, ...taken, 'human', 'system']);
    const base = agentSlug(name);
    let next = base;
    for (let i = 2; used.has(next); i++) next = `${base}-${i}`;
    agent = { id: next };
    raw.agents.push(agent);
  }
  Object.assign(agent, { name, description, prompt });
  if (color) agent.color = color;
  else delete agent.color;
  if (owns.length) agent.owns = owns;
  else delete agent.owns;
  if (!canMessage.length || (canMessage.length === 1 && canMessage[0] === '*')) delete agent.canMessage;
  else agent.canMessage = canMessage;
  // Foreman's browser: only when the form says so, so older panels leave it as it is.
  if (typeof input.browser === 'boolean') {
    if (input.browser) agent.browser = true;
    else delete agent.browser;
  }
  // The local network (lan.ts), the same way.
  if (typeof input.lan === 'boolean') {
    if (input.lan) agent.lan = true;
    else delete agent.lan;
  }
  writeChecked(configPath, raw);
  return agentForm(configPath, agent.id);
}

/**
 * Adds a role from Foreman's catalog (catalog.ts) to the project: a copy, with `catalog` saying
 * where it came from. Its id is the catalog's if free.
 */
export function addFromCatalog(configPath: string, catalogId: string, taken: string[]): AgentForm {
  const c = CATALOG.find((x) => x.id === catalogId);
  if (!c) throw new BusError(`el catálogo no tiene «${catalogId}»`);
  const raw = editableConfig(configPath);
  raw.agents ??= [];
  const used = new Set<string>([...raw.agents.map((a: any) => a.id), ...taken, 'human', 'system']);
  let id = c.id;
  for (let i = 2; used.has(id); i++) id = `${c.id}-${i}`;
  raw.agents.push({ id, name: c.name, description: c.description, model: c.model, ...(c.browser ? { browser: true } : {}), catalog: c.id, prompt: c.prompt });
  writeChecked(configPath, raw);
  return agentForm(configPath, id);
}

/**
 * Takes an agent out of the config file. Not one the project leans on (a planner, the deploy or
 * docs agent), nor one with tickets still open: those would be left with nobody.
 */
export function removeAgent(configPath: string, id: string, openTickets: number) {
  const raw = editableConfig(configPath);
  if (!(raw.agents ?? []).some((a: any) => a.id === id)) throw new BusError(`«${id}» no está en ${basename(configPath)}`);
  if ((raw.planners ?? []).includes(id)) throw new BusError(`«${id}» es planificador: quítalo antes de planners`);
  for (const k of ['deployAgent', 'deployFixAgent', 'loopAgent', 'docsAgent']) if (raw[k] === id) throw new BusError(`«${id}» es el ${k} del proyecto: cámbialo antes`);
  if (openTickets) throw new BusError(`«${id}» tiene ${openTickets} ticket${openTickets > 1 ? 's' : ''} abierto${openTickets > 1 ? 's' : ''}: ciérralos o pásaselos a otro antes`);
  raw.agents = raw.agents.filter((a: any) => a.id !== id);
  for (const a of raw.agents) if (Array.isArray(a.canMessage)) a.canMessage = a.canMessage.filter((c: string) => c !== id);
  writeChecked(configPath, raw);
}

/**
 * Turns a plugin on in the project's config file, with its agents, or off (null).
 * Checked as Foreman would load it before anything is written.
 */
export function setPlugin(configPath: string, id: PluginId, block: { agents?: unknown; window?: unknown; perDay?: unknown; model?: unknown; size?: unknown; channel?: unknown; nonCommercial?: unknown; aiLabel?: unknown; location?: unknown } | null) {
  if (!PLUGINS.some((p) => p.id === id)) throw new BusError(`no hay ningún plugin «${id}»`);
  const raw = editableConfig(configPath);
  const plugins = { ...raw.plugins };
  if (block) {
    const agents = Array.isArray(block.agents) ? block.agents.filter((a): a is string => typeof a === 'string') : undefined;
    const next: Record<string, unknown> = agents ? { agents } : {};
    // A video plugin's window and daily cap (TikTok, YouTube, X): kept as they were unless given.
    if (id === 'gemini') {
      const was = typeof plugins[id] === 'object' && plugins[id] ? plugins[id] : {};
      for (const k of ['model', 'size'] as const) if (block[k] !== undefined || was[k] !== undefined) next[k] = block[k] ?? was[k];
      if (block.perDay !== undefined || was.perDay !== undefined) next.perDay = block.perDay === undefined ? was.perDay : Number(block.perDay);
    }
    // Freesound, Jamendo: whether the project is non-commercial, kept as it was unless given.
    if (id === 'freesound' || id === 'jamendo') {
      const was = typeof plugins[id] === 'object' && plugins[id] ? plugins[id] : {};
      const nc = block.nonCommercial === undefined ? was.nonCommercial : block.nonCommercial;
      if (nc === true) next.nonCommercial = true;
      else if (nc !== undefined && nc !== false) next.nonCommercial = nc;
    }
    if (VIDEO_PLUGIN_IDS.includes(id)) {
      const was = typeof plugins[id] === 'object' && plugins[id] ? plugins[id] : {};
      if (block.window !== undefined || was.window !== undefined) next.window = block.window ?? was.window;
      if (block.perDay !== undefined || was.perDay !== undefined) next.perDay = block.perDay === undefined ? was.perDay : Number(block.perDay);
      if (id === 'youtube') {
        const channel = block.channel === undefined ? was.channel : block.channel;
        if (channel) next.channel = youtubeChannel(channel);
      }
      // TikTok: the AI label and the location, kept as they were unless given. The label is on
      // unless the project says false, so only that is written down.
      if (id === 'tiktok') {
        const ai = block.aiLabel === undefined ? was.aiLabel : block.aiLabel;
        if (ai !== undefined && ai !== true) next.aiLabel = ai;
        const location = block.location === undefined ? was.location : typeof block.location === 'string' ? block.location.trim() : block.location;
        if (location) next.location = location;
      }
    }
    plugins[id] = next;
  } else delete plugins[id];
  if (Object.keys(plugins).length) raw.plugins = plugins;
  else delete raw.plugins;
  writeChecked(configPath, raw);
}
