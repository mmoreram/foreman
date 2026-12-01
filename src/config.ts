import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseChecks, type Check } from './checks.ts';
import { parseSubagents, type ProjectSubagent } from './subagents.ts';
import { parsePlugins, type ProjectPlugins } from './plugins.ts';

export type AgentConfig = {
  id: string;
  name: string;
  description: string;
  /** Working directory, relative to the config file. */
  cwd: string;
  /** Role instructions appended to Claude Code's system prompt. */
  prompt: string;
  /** Colour that identifies the agent in the panel (CSS colour). Defaults to one from PALETTE. */
  color?: string;
  /** Repo paths this agent owns, as globs relative to the root (`**`, `*`). The most specific match wins. */
  owns?: string[];
  /** Agent ids this agent may open tickets for. `["*"]` means all. */
  canMessage: string[];
  /** Claude Code's --model: «opus», «sonnet», «haiku» or a full model id. The panel's choice wins (Bus.agentModel); with neither, Opus. */
  model?: string;
  permissionMode?: 'acceptEdits' | 'auto' | 'bypassPermissions' | 'manual' | 'dontAsk' | 'plan';
  allowedTools?: string[];
  disallowedTools?: string[];
  /**
   * MCP servers besides Foreman's, as in .mcp.json: { name: { command, args?, env? } } (or a
   * remote one: { type: "http" | "sse", url, headers? }). Their tools, mcp__<name>__*, are allowed;
   * disallowedTools still wins. An agent's add to those in `defaults`, and win on the same name.
   */
  mcpServers?: Record<string, McpServer>;
  /**
   * Set on an operator (machines.ts): the machine it works on. Operators live in the database,
   * not in the foreman.json; Bus.syncMachineAgents puts them here.
   */
  machine?: string;
  /** Gives it Foreman's browser (the browse tool, browser.ts): a headless Chrome to try the web like a person. */
  browser?: boolean;
  /**
   * It may work on several tickets of its own at the same time, each in its own run (off by
   * default). For agents whose tickets don't step on each other, like researching items of a list.
   * The panel's choice wins (Bus.agentParallel); the project's «tareas a la vez» caps the total.
   */
  parallel?: boolean;
  /** Gives it the local network, read only (lan.ts): ping, finding devices, ports, names. */
  lan?: boolean;
  /** Set when it was added from Foreman's catalog (catalog.ts): the role it came from. */
  catalog?: string;
};

/** One MCP server, in the shape of .mcp.json. */
export type McpServer =
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> };

export type Limits = {
  /** Agent runs at the same time. Agents share the repo, so 1 is the safe default. */
  maxConcurrentRuns: number;
  /** How deep a chain of tickets can go (human → A → B is depth 1). */
  maxDepth: number;
  /** Open subtickets one ticket can have. */
  maxOpenChildren: number;
  /** Runs on one ticket before it goes back to the human. */
  maxRunsPerTicket: number;
  /** Times a ticket can be passed on with `reassign` before it goes to the human. */
  maxReassigns: number;
  /** Runs started in the last 60 minutes (rolling); above it the dispatcher waits. Null: no limit. */
  maxRunsPerHour: number | null;
  /**
   * Brake for a single run, passed as --max-budget-usd. With a Claude subscription nothing is
   * billed: it's Claude Code's API-price estimate, used here only to stop a runaway run.
   */
  maxBudgetPerRunUsd: number;
  runTimeoutMinutes: number;
  /** Minutes without any output from the run before it counts as stuck and is cut. */
  stallMinutes: number;
  /**
   * Seconds a run may stay alive after Claude Code printed its final result. It shouldn't, but it
   * waits for commands its agent left in the background (a «while …; sleep» that never ends, a dev
   * server), and meanwhile it holds a run slot: with one task at a time, nothing else starts.
   * Past it, the run is ended, with everything it left running.
   */
  resultGraceSeconds: number;
  /**
   * Minutes a run that gave its result may wait for the commands it launched with
   * run_in_background (a deploy, a build): when one ends, Claude Code starts another turn with it,
   * as in the terminal. Past it, the run is ended with what is still running. The run's own
   * timeout still applies.
   */
  backgroundWaitMinutes: number;
  /**
   * Times one ticket can ask to be woken later (check_back) to look at something running outside
   * its run, such as a long import. Those wakes don't count for maxRunsPerTicket; past this, the
   * ticket goes to the person.
   */
  maxCheckBacks: number;
  /**
   * Runs cut in a row (timeout or stuck) that are retried on their own, resuming the session.
   * Past it, the ticket goes to the human.
   */
  maxTimeoutRetries: number;
  /**
   * The most context a conversation (a ticket, the Chat, an advisor) is meant to hold, in tokens:
   * the window Claude Code compacts against (CLAUDE_CODE_AUTO_COMPACT_WINDOW), whatever the model's
   * own window is, and the 100 % of the panel's context bars.
   */
  contextTokens: number;
  /**
   * Tokens at which a conversation compacts by itself: Claude Code does it mid-run (as a % of
   * contextTokens, via CLAUDE_AUTOCOMPACT_PCT_OVERRIDE), and Foreman after a Chat or advisor answer
   * that ends above it. Null: Claude Code's default. (An old compactAtPercent is read as a % of contextTokens.)
   */
  compactAtTokens: number | null;
  /**
   * Tokens at which a ticket stops resuming its session: the next run starts with a clean context,
   * the whole ticket and what its earlier runs said. Null: it always resumes.
   */
  freshAtTokens: number | null;
  /** Characters of a Bash output an agent sees (BASH_MAX_OUTPUT_LENGTH); past them it goes to a file. Null: Claude Code's default. */
  bashOutputChars: number | null;
  /**
   * Plan usage (%) of the 5-hour or the weekly window at which no new runs start, until that
   * window resets. Runs already going finish. Null: never.
   */
  pauseAtQuotaPercent: number | null;
  /** Like runTimeoutMinutes, for deploy runs: checks, build and upload take longer than a normal ticket. */
  deployTimeoutMinutes: number;
  /** Autopilot schedules, active or paused, per project. */
  maxSchedules: number;
  /** Tickets the autopilot opens per day (project's local day), all schedules together. */
  maxScheduledPerDay: number;
  /** How late a missed occurrence can still open its ticket (catch_up "once"). */
  scheduleCatchUpHours: number;
  /** Images an agent can attach to one message, from 1 to MAX_AGENT_IMAGES. */
  maxImagesPerMessage: number;
};

export type Config = {
  /** The project's name in the panel. Defaults to the root folder's name. */
  name: string;
  /**
   * The name of Foreman's MCP server for this project's agents, so its tools are mcp__<name>__*.
   * «agent-bus» for a project configured with agent-bus.json (before Foreman had its name), so
   * its guides and its agents' habits keep working; «foreman» otherwise.
   */
  mcpName: string;
  /** Absolute directory of the config file; agent cwds resolve against it. */
  root: string;
  db: string;
  port: number;
  claudeBin: string;
  /** Colour for the person in the panel. */
  humanColor: string;
  /**
   * Agents that may open new top-level tickets, besides the person. Everyone else only opens
   * subtickets: dependencies of a ticket of theirs that is in progress.
   */
  planners: string[];
  /** The project's task list (absolute path). The panel shows it and closed tickets tick their item. */
  todoFile: string;
  /** The agent that runs the deploys you start from the panel's Deploy tab. */
  deployAgent: string;
  /**
   * Who gets the ticket when a deploy fails on its checks or build (a code problem): it fixes it or
   * hands it to whoever owns the code. By default, the first planner; null turns it off.
   */
  deployFixAgent: string | null;
  /**
   * The planner the loop wakes for its turns (see specs/loop.md). By default, the first planner;
   * null takes the loop out of the project.
   */
  loopAgent: string | null;
  /**
   * The agent that documents what a closed root ticket changes for the product's users. With
   * one, closing a root ticket as done asks for «docs» and opens it a ticket. Null: no such rule.
   */
  docsAgent: string | null;
  /** Who reads that documentation, in the words the agents see («las tiendas que usan Tinysearch»). */
  docsAudience: string;
  /** The project's own guide for its agents (who is who, who owns what, its rules): absolute path, or null. */
  guide: string | null;
  /**
   * Folders with the project's specs (absolute): the .md files agents write so others can build
   * from them. The panel lists them in its Specs tab. By default, «docs» if the root has it.
   */
  specs: string[];
  /** IANA zone for the autopilot's dates and times. */
  timezone: string;
  /** False: schedules never fire and the schedule tools refuse. */
  autopilot: boolean;
  defaults: Pick<AgentConfig, 'permissionMode' | 'allowedTools' | 'disallowedTools' | 'model' | 'mcpServers'>;
  limits: Limits;
  agents: AgentConfig[];
  /** The project's subagents, on top of Foreman's (see subagents.ts); false takes one of Foreman's out. */
  subagents: Record<string, ProjectSubagent | false>;
  /** Commands Foreman runs before a ticket that changed files closes as done (checks.ts). */
  checks: Check[];
  /** The plugins the project uses (plugins.ts, specs/plugins.md), with their settings. */
  plugins: ProjectPlugins;
  /** The project's simulation mode for the ghosts (specs/fantasmas.md), as it declares it; null if it has none. */
  ghosts: GhostsConfig | null;
};

/**
 * A project's simulation mode for the ghosts: how Foreman brings up an isolated copy of the
 * product and what test data the ghosts get. Declared by the project, so a study uses it as is
 * instead of guessing it from the repo.
 */
export type GhostsConfig = { url: string; start: string; setup: string; perGhost: boolean; allow: string[]; data: string; notes: string };

export function parseGhosts(raw: unknown): GhostsConfig | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('ghosts: tiene que ser un objeto { url, start, setup, perGhost, allow, data, notes }');
  const r = raw as Record<string, unknown>;
  const str = (k: string) => {
    if (r[k] === undefined) return '';
    if (typeof r[k] !== 'string') throw new Error(`ghosts.${k}: tiene que ser un texto`);
    return (r[k] as string).trim();
  };
  const url = str('url');
  if (!url) throw new Error('ghosts.url: dónde empiezan los fantasmas (puede llevar {port})');
  if (r.perGhost !== undefined && typeof r.perGhost !== 'boolean') throw new Error('ghosts.perGhost: true o false');
  if (r.allow !== undefined && !(Array.isArray(r.allow) && r.allow.every((a) => typeof a === 'string'))) throw new Error('ghosts.allow: una lista de direcciones');
  return { url, start: str('start'), setup: str('setup'), perGhost: r.perGhost === true, allow: (r.allow as string[] | undefined) ?? [], data: str('data'), notes: str('notes') };
}

const DEFAULT_LIMITS: Limits = {
  maxConcurrentRuns: 1,
  maxDepth: 3,
  maxOpenChildren: 4,
  maxRunsPerTicket: 5,
  maxReassigns: 2,
  maxRunsPerHour: null,
  maxBudgetPerRunUsd: 3,
  runTimeoutMinutes: 30,
  stallMinutes: 10,
  resultGraceSeconds: 20,
  backgroundWaitMinutes: 25,
  maxCheckBacks: 30,
  maxTimeoutRetries: 2,
  contextTokens: 200_000,
  compactAtTokens: 150_000,
  freshAtTokens: 120_000,
  bashOutputChars: 15_000,
  pauseAtQuotaPercent: 90,
  deployTimeoutMinutes: 60,
  maxSchedules: 20,
  maxScheduledPerDay: 24,
  scheduleCatchUpHours: 12,
  maxImagesPerMessage: 10,
};

/** Where a conversation compacts by itself, as a % of contextTokens (the panel's context bars), or null. */
export function compactAtPercent(limits: Limits): number | null {
  return limits.compactAtTokens ? Math.min(100, Math.round((limits.compactAtTokens / limits.contextTokens) * 100)) : null;
}

/** The most images an agent can attach to one message: an Instagram carousel. */
export const MAX_AGENT_IMAGES = 20;

export const HUMAN = 'human';

/** Distinct hues that read on light and dark backgrounds, for agents without a `color`. */
const PALETTE = ['#3b6fd8', '#c2409a', '#7a55d6', '#e8590c', '#1f9e89', '#4f9a2f', '#c94f4f', '#2a9bc4'];

/** The config file of a project, at its root. */
export const CONFIG_FILE = 'foreman.json';
/**
 * The name it had before Foreman: projects that still use it keep everything as it was (their
 * data in .agent-bus/, their tools as mcp__agent-bus__*).
 */
export const LEGACY_CONFIG_FILE = 'agent-bus.json';

/** The config file in a folder: foreman.json, or agent-bus.json in an older project. Null if neither. */
export function configIn(folder: string): string | null {
  for (const name of [CONFIG_FILE, LEGACY_CONFIG_FILE]) if (existsSync(resolve(folder, name))) return resolve(folder, name);
  return null;
}

export function loadConfig(path: string): Config {
  const file = resolve(path);
  return configFrom(JSON.parse(readFileSync(file, 'utf8')), file);
}

/** A config as if `raw` were the foreman.json at `file`: checks it and fills the defaults. */
export function configFrom(raw: any, file: string): Config {
  const root = resolve(dirname(file), raw.root ?? '.');
  const legacy = basename(file) === LEGACY_CONFIG_FILE;
  const agents: AgentConfig[] = (raw.agents ?? []).map((a: AgentConfig, i: number) => ({
    ...a,
    color: a.color ?? PALETTE[i % PALETTE.length],
    cwd: resolve(root, a.cwd ?? '.'),
    canMessage: a.canMessage ?? ['*'],
  }));
  const ids = new Set<string>();
  for (const a of agents) {
    if (!/^[a-z][a-z0-9-]*$/.test(a.id)) throw new Error(`agent id inválido: ${a.id}`);
    if (a.id === HUMAN || ids.has(a.id)) throw new Error(`agent id duplicado o reservado: ${a.id}`);
    ids.add(a.id);
  }
  const mcpName = legacy ? 'agent-bus' : 'foreman';
  checkMcpServers(raw.defaults?.mcpServers, 'defaults.mcpServers', mcpName);
  for (const a of agents) checkMcpServers(a.mcpServers, `${a.id}.mcpServers`, mcpName);
  for (const p of raw.planners ?? [])
    if (!ids.has(p)) throw new Error(`planners: no existe el agente «${p}»`);
  const docsAgent = raw.docsAgent === undefined ? (ids.has('docs') ? 'docs' : null) : raw.docsAgent;
  if (docsAgent !== null && !ids.has(docsAgent)) throw new Error(`docsAgent: no existe el agente «${docsAgent}»`);
  const deployFixAgent = raw.deployFixAgent === undefined ? (raw.planners?.[0] ?? null) : raw.deployFixAgent;
  if (deployFixAgent !== null && !ids.has(deployFixAgent)) throw new Error(`deployFixAgent: no existe el agente «${deployFixAgent}»`);
  const loopAgent = raw.loopAgent === undefined ? (raw.planners?.[0] ?? null) : raw.loopAgent;
  if (loopAgent !== null && !(raw.planners ?? []).includes(loopAgent))
    throw new Error(`loopAgent: «${loopAgent}» tiene que ser uno de los planners (abre tickets nuevos)`);
  const timezone = raw.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat('es-ES', { timeZone: timezone });
  } catch {
    throw new Error(`timezone: zona horaria desconocida «${timezone}» (usa un nombre IANA, como Europe/Madrid)`);
  }
  const specs = raw.specs === undefined ? (existsSync(resolve(root, 'docs')) ? ['docs'] : []) : [raw.specs].flat();
  if (!specs.every((d: unknown) => typeof d === 'string' && d.trim())) throw new Error('specs: pon una carpeta o una lista de carpetas');
  const { compactAtPercent, ...rawLimits } = raw.limits ?? {};
  const limits: Limits = { ...DEFAULT_LIMITS, ...rawLimits };
  // Before compactAtTokens: a % of the window, now of contextTokens.
  if (compactAtPercent !== undefined && rawLimits.compactAtTokens === undefined)
    limits.compactAtTokens = compactAtPercent == null ? null : Math.round((limits.contextTokens * compactAtPercent) / 100);
  limits.maxImagesPerMessage = Math.min(MAX_AGENT_IMAGES, Math.max(1, Math.floor(limits.maxImagesPerMessage)));
  return {
    name: raw.name ?? basename(root),
    mcpName,
    root,
    db: resolve(root, raw.db ?? `${legacy ? '.agent-bus' : '.foreman'}/bus.db`),
    port: raw.port ?? 4477,
    claudeBin: raw.claudeBin ?? 'claude',
    humanColor: raw.humanColor ?? '#c99a06',
    planners: raw.planners ?? [],
    todoFile: resolve(root, raw.todoFile ?? 'TODO.md'),
    deployAgent: raw.deployAgent ?? 'deploy',
    deployFixAgent,
    loopAgent,
    docsAgent,
    docsAudience: raw.docsAudience ?? 'quien usa el producto',
    guide: raw.guide ? resolve(root, raw.guide) : null,
    specs: [...new Set(specs.map((d: string) => resolve(root, d)))],
    timezone,
    autopilot: raw.autopilot ?? true,
    defaults: raw.defaults ?? {},
    limits,
    agents,
    subagents: parseSubagents(raw.subagents),
    checks: parseChecks(raw.checks),
    plugins: parsePlugins(raw.plugins, agents.map((a) => a.id), raw.planners ?? []),
    ghosts: parseGhosts(raw.ghosts),
  };
}

/**
 * Checks a `mcpServers` block. Foreman's own name is taken: its server carries the agent's
 * identity, and a second one with that name would replace it.
 */
function checkMcpServers(servers: unknown, where: string, mcpName: string) {
  if (servers === undefined) return;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error(`${where}: tiene que ser un objeto { nombre: { command, args? } }`);
  const strings = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
  for (const [name, s] of Object.entries(servers as Record<string, any>)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`${where}: nombre de servidor inválido «${name}» (letras, números, _ y -)`);
    if (name === mcpName) throw new Error(`${where}: «${name}» es el servidor de Foreman en este proyecto; ponle otro nombre`);
    if (!s || typeof s !== 'object') throw new Error(`${where}.${name}: tiene que ser un objeto`);
    if (s.type === 'http' || s.type === 'sse') {
      if (typeof s.url !== 'string' || !s.url.trim()) throw new Error(`${where}.${name}: falta «url»`);
      if (s.headers !== undefined && !strings(s.headers)) throw new Error(`${where}.${name}.headers: tiene que ser un objeto de textos`);
      continue;
    }
    if (s.type !== undefined && s.type !== 'stdio') throw new Error(`${where}.${name}.type: stdio, http o sse`);
    if (typeof s.command !== 'string' || !s.command.trim()) throw new Error(`${where}.${name}: falta «command»`);
    if (s.args !== undefined && !(Array.isArray(s.args) && s.args.every((x: unknown) => typeof x === 'string')))
      throw new Error(`${where}.${name}.args: tiene que ser una lista de textos`);
    if (s.env !== undefined && !strings(s.env)) throw new Error(`${where}.${name}.env: tiene que ser un objeto de textos`);
  }
}

/** The MCP servers an agent gets besides Foreman's: those in `defaults`, and its own on top. */
export function agentMcpServers(config: Config, agent: AgentConfig): Record<string, McpServer> {
  return { ...config.defaults.mcpServers, ...agent.mcpServers };
}

/** A setting from the environment: FOREMAN_<name>, or AGENT_BUS_<name> as it was called before. */
export function fromEnv(name: string): string | undefined {
  return process.env[`FOREMAN_${name}`] ?? process.env[`AGENT_BUS_${name}`];
}

export function canMessage(config: Config, from: string, to: string): boolean {
  if (from === HUMAN) return true;
  const agent = config.agents.find((a) => a.id === from);
  return !!agent && (agent.canMessage.includes('*') || agent.canMessage.includes(to));
}
