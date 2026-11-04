import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { BusError } from './bus.ts';
import { agentMcpServers, configFrom, LEGACY_CONFIG_FILE, type Config, type McpServer } from './config.ts';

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
