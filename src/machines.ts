import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { BusError, MODELS, type Bus } from './bus.ts';
import { fromEnv, HUMAN, type Config } from './config.ts';
import { registryPath } from './projects.ts';
import { warp } from './warp.ts';

/**
 * Operators: agents of the crew with a machine to look after, over SSH (see specs/operadores-ssh.md).
 *
 * The session is Foreman's, not the agent's: `serve` opens it with the system's ssh (the person's
 * ~/.ssh/config, keys and known_hosts), keeps it open, and shares it. The operator works in it
 * with its terminal_* tools, which only it has; the person sees it live in the panel and can type
 * in it. Agents' runs and their MCP servers are other processes: what an operator asks for goes
 * through the machine_commands table, and `serve` does it.
 */

export type MachineMode = 'look' | 'ask' | 'free';
export const MACHINE_MODES: MachineMode[] = ['look', 'ask', 'free'];
export const MODE_LABEL: Record<MachineMode, string> = { look: 'Solo mirar', ask: 'Pide permiso', free: 'Libre' };

export type Machine = {
  id: string;
  name: string;
  color: string;
  /** An alias of ~/.ssh/config, or host[:port]. */
  host: string;
  /** Who it enters as. None: the User of ~/.ssh/config, or ssh's own default (the local user). */
  user: string | null;
  /** Its prompt: what the machine is, what runs on it, what never to touch. */
  role: string;
  model: string;
  mode: MachineMode;
  /** Work inside tmux on the machine, so the session outlives a cut or a restart of Foreman. */
  tmux: boolean;
  /** Read-only commands, besides READ_ONLY, it may run without asking. */
  readOnly: string[];
  /** Connect when Foreman starts. */
  autostart: boolean;
  /** The advisors may run the catalog's queries on it, apart from the operator's console. */
  advisorsLook: boolean;
  /** What they may look at besides the general state. */
  advisorCatalog: AdvisorCatalog;
  /** How Foreman gets in (null: as before there was a choice, its own key if it made one). */
  authMethod: AuthMethod | null;
  /** For «own»: the private key, in ~/.ssh. */
  authKey: string | null;
  /** It's one of Foreman's machines (it may be assigned to other projects too), not only this project's. */
  shared?: boolean;
  /** Its console used the old shared tmux session, renamed to this project's on connecting. */
  tmuxLegacy?: boolean;
  /** Locked from the root's Máquinas: no project connects to it. */
  locked?: boolean;
  /** It is only reached through Cloudflare WARP: Foreman brings WARP up to connect (warp.ts). */
  warp?: boolean;
  createdAt: string;
};

export const MACHINE_LIMITS = { machines: 10, name: 24, role: 6000, host: 200, user: 64, command: 8000, readOnly: 40 };

/** The terminal's size: fixed, so what the operator sees and what the panel draws are the same. */
export const COLS = 140;
export const ROWS = 40;

const now = () => new Date().toISOString();
const COLOR = /^#[0-9a-f]{6}$/i;
const HOST = /^[A-Za-z0-9_.:\-[\]]+$/;
const USER = /^[A-Za-z0-9_.][A-Za-z0-9_.\-]*$/;
const ID = /^[a-z][a-z0-9-]*$/;

function slug(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return /^[a-z]/.test(s) ? s : `maquina${s ? `-${s}` : ''}`;
}

// ── Read-only commands («Solo mirar», and what «Pide permiso» runs without asking) ──────────────

/**
 * Commands that only look. A help, not a wall: «cat» can read a secret. That is why anything with
 * a separator, a pipe, a redirection or a substitution never counts as one.
 */
export const READ_ONLY = [
  'ls', 'll', 'pwd', 'cd', 'cat', 'head', 'tail', 'grep', 'egrep', 'zgrep', 'find', 'tree', 'wc', 'stat', 'file', 'du', 'df',
  'free', 'uptime', 'whoami', 'id', 'hostname', 'uname', 'date', 'ps', 'pgrep', 'top -b', 'which', 'lsblk', 'ss', 'netstat', 'ip a',
  'ip addr', 'ip route', 'journalctl', 'systemctl status', 'systemctl is-active', 'systemctl is-enabled', 'systemctl list-units',
  'systemctl list-timers', 'docker ps', 'docker logs', 'docker images', 'docker inspect', 'docker stats --no-stream', 'docker compose ps',
  'docker compose logs', 'nginx -t', 'git status', 'git log', 'git show', 'git branch', 'apt list', 'dpkg -l', 'crontab -l', 'last', 'w',
];
/** Arguments that make a looking command write or run something. */
const WRITING_ARGS = /(^|\s)(-delete|-exec|-execdir|-ok|-okdir|-fprint\w*|-fls|--vacuum\S*|--rotate|--flush|--sync|--setup-keys|--relinquish-var|--smart-relinquish-var|--update-catalog|--output\S*|-o\s)/;

/**
 * Commands of the list that also change things with some arguments: what they may carry to count
 * as looking. Each gets the words after the command (split on spaces).
 */
const flagsOnly = (allowed: RegExp) => (args: string[]) => args.every((a) => allowed.test(a));
const ARG_RULES: [string, (args: string[]) => boolean][] = [
  // «hostname name» or -F renames the machine.
  ['hostname', flagsOnly(/^-[fIisdAa]+$|^--(fqdn|all-fqdns|ip-address|all-ip-addresses|short|domain|alias)$/)],
  // «date -s» or «date MMDDhhmm» sets the clock.
  ['date', (args) => args.every((a) => /^\+/.test(a) || /^-[uRI]\w*$|^--(utc|rfc-\S+|iso-8601\S*)$/.test(a))],
  // ss -K kills sockets.
  ['ss', (args) => !args.some((a) => /^-\w*K|^--kill/.test(a))],
  // ip only shows: «ip a add …», «ip route del …» change the network.
  ['ip a', (args) => args.length === 0 || /^(show|list|ls)$/.test(args[0])],
  ['ip addr', (args) => args.length === 0 || /^(show|list|ls)$/.test(args[0])],
  ['ip route', (args) => args.length === 0 || /^(show|list|ls|get)$/.test(args[0])],
  // A name creates a branch; -d, -m… delete or move them.
  ['git branch', flagsOnly(/^(-[arv]+|-vv|--(all|remotes|verbose|list|show-current|merged|no-merged|contains)|--format=\S+)$/)],
  // -r, -e, -i, or a file, change the crontab.
  ['crontab -l', (args) => args.length === 0 || (args.length === 2 && args[0] === '-u' && /^[a-z_][a-z0-9_.-]*$/i.test(args[1]))],
  // nginx -s sends a signal (stop, reload).
  ['nginx -t', (args) => !args.some((a) => /^-\w*s|^-g/.test(a))],
  // file -C writes a compiled magic file.
  ['file', (args) => !args.some((a) => /^-\w*C|^--compile/.test(a))],
  // dpkg takes several actions: only the listing.
  ['dpkg -l', (args) => !args.some((a) => a.startsWith('-'))],
];

/** Control characters a command may not carry: all but newline and tab (a \r would run a second line unseen). */
export const COMMAND_CONTROLS = /[\x00-\x08\x0b-\x1f\x7f]/;

export function isReadOnly(command: string, extra: string[] = []): boolean {
  const c = command.trim();
  // Any control character (\r, Ctrl keys, escapes) would type something else than what is shown.
  if (!c || /[\x00-\x1f\x7f]/.test(c)) return false;
  if (/[;&|<>`]|\$\(/.test(c)) return false;
  if (WRITING_ARGS.test(` ${c}`)) return false;
  const match = [...READ_ONLY, ...extra].find((p) => c === p || c.startsWith(`${p} `));
  if (!match) return false;
  for (const [cmd, ok] of ARG_RULES)
    if (c === cmd || c.startsWith(`${cmd} `)) {
      const args = c.slice(cmd.length).trim().split(/\s+/).filter(Boolean);
      if (!ok(args)) return false;
    }
  return true;
}

/**
 * What an advisor may look at on a machine (machine_query): a catalog, never a free command. The
 * general state is always there; services, log files and containers, only the ones the person
 * listed in the machine's card. Foreman builds each command itself from a fixed template, so
 * nothing the advisor writes reaches the shell but a name from those lists.
 */
export type AdvisorCatalog = { services: string[]; logs: string[]; containers: string[] };
export const EMPTY_CATALOG: AdvisorCatalog = { services: [], logs: [], containers: [] };

/** Names a secret file goes by: never in the catalog. */
export const SECRET_NAMES =
  /\.env\b|\.env\.|\.ssh\b|id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|jks|keystore|kdbx)\b|shadow|\/root\b|\.netrc|\.pgpass|\.my\.cnf|\.git-credentials|\.aws\b|\.azure\b|\.gcloud|\.docker\/config|\.kube\b|\.npmrc|\.pypirc|\.htpasswd|wp-config|credential|secret|passw|token|private|environ\b|\.vault|auth\.json|_history\b/i;

const UNIT = /^[A-Za-z0-9@._:-]{1,100}$/;
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const LOG_PATH = /^\/[A-Za-z0-9._@+/-]{1,250}$/;

export function parseCatalog(raw: unknown): AdvisorCatalog {
  const list = (k: keyof AdvisorCatalog): string[] => {
    const v = (raw as any)?.[k];
    const items = (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((x: unknown) => String(x).trim()).filter(Boolean);
    return [...new Set<string>(items)];
  };
  const out = { services: list('services'), logs: list('logs'), containers: list('containers') };
  for (const [k, items] of Object.entries(out)) if (items.length > 30) throw new BusError(`como mucho 30 en ${k}`);
  for (const u of out.services) if (!UNIT.test(u)) throw new BusError(`«${u}»: un servicio es su nombre en systemd (nginx, web.service), sin espacios`);
  for (const c of out.containers) if (!CONTAINER.test(c)) throw new BusError(`«${c}»: un contenedor es su nombre en Docker, sin espacios`);
  for (const l of out.logs) {
    if (!LOG_PATH.test(l) || l.split('/').includes('..')) throw new BusError(`«${l}»: un log es una ruta absoluta (/var/log/nginx/error.log), sin espacios ni «..»`);
    if (SECRET_NAMES.test(l)) throw new BusError(`«${l}»: tiene nombre de fichero con secretos; los consejeros no lo leen`);
  }
  return out;
}

export type Probe = 'system' | 'processes' | 'ports' | 'versions' | 'docker' | 'service' | 'service_logs' | 'log' | 'container_logs';
export const PROBES: Record<Probe, { label: string; target?: keyof AdvisorCatalog; lines?: boolean }> = {
  system: { label: 'carga, memoria y disco' },
  processes: { label: 'los procesos que más CPU usan' },
  ports: { label: 'los puertos abiertos y quién escucha' },
  versions: { label: 'el sistema y las versiones de lo instalado' },
  docker: { label: 'los contenedores de Docker' },
  service: { label: 'el estado de un servicio', target: 'services' },
  service_logs: { label: 'los logs de un servicio (journalctl)', target: 'services', lines: true },
  log: { label: 'las últimas líneas de un log', target: 'logs', lines: true },
  container_logs: { label: 'los logs de un contenedor', target: 'containers', lines: true },
};

/**
 * The command of a probe, from its template; checks the target is one the person listed. Throws
 * what the advisor can do instead.
 */
export function probeCommand(machine: Pick<Machine, 'name' | 'advisorCatalog'>, probe: string, target?: unknown, lines?: unknown): string {
  const p = PROBES[probe as Probe];
  if (!p) throw new BusError(`no existe la consulta «${probe}»: ${Object.keys(PROBES).join(', ')}`);
  const n = Math.min(500, Math.max(1, Math.trunc(Number(lines)) || 100));
  let t = '';
  if (p.target) {
    t = String(target ?? '').trim();
    const allowed = machine.advisorCatalog[p.target];
    if (!allowed.includes(t))
      throw new BusError(
        allowed.length
          ? `«${t}» no está entre los que la persona deja mirar en ${machine.name}: ${allowed.join(', ')}`
          : `en ${machine.name} la persona no ha puesto ningún ${p.target === 'services' ? 'servicio' : p.target === 'logs' ? 'log' : 'contenedor'} que puedas mirar`,
      );
  }
  switch (probe as Probe) {
    case 'system':
      return 'uptime; echo; free -m; echo; df -h -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null || df -h';
    case 'processes':
      return 'ps -eo pid,user,%cpu,%mem,etime,comm --sort=-%cpu | head -n 25';
    case 'ports':
      return 'ss -tlnp 2>/dev/null || ss -tln';
    case 'versions':
      return 'uname -srm; grep -E "^(PRETTY_NAME|VERSION)=" /etc/os-release 2>/dev/null; command -v nginx >/dev/null && nginx -v 2>&1; for c in node python3 php psql mysql docker pm2 redis-server; do command -v $c >/dev/null && echo "$c: $($c --version 2>&1 | head -n 1)"; done; true';
    case 'docker':
      return 'docker ps -a --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"';
    case 'service':
      return `systemctl status ${t} --no-pager -n 0`;
    case 'service_logs':
      return `journalctl -u ${t} --no-pager -n ${n}`;
    case 'log':
      return `tail -n ${n} ${t}`;
    case 'container_logs':
      return `docker logs --tail ${n} ${t} 2>&1`;
  }
}

// ── Access: how Foreman gets into a machine ─────────────────────────────────────────────────────

/**
 * default: what ssh does by itself (~/.ssh/config, the person's keys, her agent), with the saved
 * password if it asks; password: only the password; foreman: the key Foreman made for it; own: one
 * of the person's keys in ~/.ssh, chosen in Acceso.
 */
export type AuthMethod = 'default' | 'password' | 'foreman' | 'own';
export const AUTH_METHODS: AuthMethod[] = ['default', 'password', 'foreman', 'own'];

export type SshKey = { path: string; name: string; type: string; fingerprint: string; comment: string; encrypted: boolean };

/** The folder of the person's keys (~/.ssh; the tests point it elsewhere). */
export function sshDir(): string {
  return fromEnv('SSH_DIR') ?? join(homedir(), '.ssh');
}

/** A key's fingerprint line: «256 SHA256:… comment (ED25519)». */
function fingerprint(pub: string): { type: string; fingerprint: string; comment: string } | null {
  const r = spawnSync('ssh-keygen', ['-lf', pub], { encoding: 'utf8' });
  const m = (r.stdout ?? '').trim().match(/^\d+\s+(\S+)\s+(.*?)\s*\((\w+)\)$/);
  return r.status === 0 && m ? { fingerprint: m[1], comment: m[2], type: m[3] } : null;
}

/** The person's key pairs in ~/.ssh: a .pub with its private key next to it. */
export function ownKeys(): SshKey[] {
  const dir = sshDir();
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.pub'));
  } catch {
    return [];
  }
  const out: SshKey[] = [];
  for (const n of names.sort()) {
    const path = join(dir, n.slice(0, -4));
    if (!existsSync(path)) continue;
    const info = fingerprint(`${path}.pub`);
    if (!info) continue;
    // Without a passphrase, ssh-keygen derives the public key from it; with one, it can't.
    const encrypted = spawnSync('ssh-keygen', ['-y', '-P', '', '-f', path], { encoding: 'utf8', timeout: 5000 }).status !== 0;
    out.push({ path, name: n.slice(0, -4), ...info, encrypted });
  }
  return out;
}

export function authLabel(method: AuthMethod, key: string | null): string {
  return { default: 'lo que diga tu ~/.ssh/config', password: 'la contraseña', foreman: 'la clave de Foreman', own: `tu clave ${key ? basename(key) : ''}` }[method];
}

// ── Secrets: the machine's password and its own key, outside the repo and the database ─────────

/** Where the secrets are: ~/.config/foreman/secrets, one folder per project. */
export function secretsRoot(): string {
  return fromEnv('SECRETS') ?? join(dirname(registryPath()), 'secrets');
}

export function secretsDir(config: Config): string {
  return join(secretsRoot(), createHash('sha256').update(resolve(config.db)).digest('hex').slice(0, 12));
}

/** password: to get in and for sudo; key: Foreman's own key for it; passphrase: the person's key's, if it has one. */
type Secret = { password?: string; key?: string; passphrase?: string };

/**
 * A machine's secrets are Foreman's, not a project's (specs/maquinas-globales.md): every project
 * the machine is assigned to gets in the same way. Before the move they were the project's.
 */
export function machineSecretsDir(): string {
  return join(secretsRoot(), 'machines');
}

function secretFile(id: string) {
  return join(machineSecretsDir(), `${id}.json`);
}

export function readSecret(config: Config, id: string): Secret {
  for (const file of [secretFile(id), join(secretsDir(config), `${id}.json`)]) {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {}
  }
  return {};
}

export function writeSecret(_config: Config, id: string, secret: Secret) {
  const dir = machineSecretsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = secretFile(id);
  if (!secret.password && !secret.key && !secret.passphrase) return void rmSync(file, { force: true });
  writeFileSync(file, JSON.stringify(secret), { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** The machines' host keys accepted from the panel: Foreman's own, the person's ~/.ssh/known_hosts stays as it is. */
function knownHostsFile(): string {
  return join(secretsRoot(), 'known_hosts');
}

// ── The data ───────────────────────────────────────────────────────────────────────────────────

export type CommandKind = 'run' | 'send' | 'read' | 'status' | 'upload' | 'download' | 'query';
export type CommandStatus = 'queued' | 'pending' | 'approved' | 'rejected' | 'running' | 'done' | 'failed';
export type MachineCommand = {
  id: number;
  machine: string;
  ticketId: number | null;
  /** Who asked, when it isn't the operator: an advisor's id. */
  actor: string | null;
  kind: CommandKind;
  input: Record<string, any>;
  why: string | null;
  status: CommandStatus;
  output: string | null;
  exitCode: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

function toMachine(r: Record<string, any>): Machine {
  return {
    id: String(r.id),
    name: String(r.name),
    color: String(r.color),
    host: String(r.host),
    user: r.user ? String(r.user) : null,
    role: String(r.role),
    model: String(r.model),
    mode: MACHINE_MODES.includes(r.mode) ? r.mode : 'ask',
    tmux: !!r.tmux,
    readOnly: JSON.parse(r.read_only ?? '[]'),
    autostart: !!r.autostart,
    advisorsLook: !!r.advisors_look,
    advisorCatalog: r.advisor_catalog ? { ...EMPTY_CATALOG, ...JSON.parse(r.advisor_catalog) } : { ...EMPTY_CATALOG },
    authMethod: AUTH_METHODS.includes(r.auth_method) ? r.auth_method : null,
    authKey: r.auth_key ?? null,
    tmuxLegacy: !!r.tmux_legacy,
    createdAt: String(r.created_at),
  };
}

function toCommand(r: Record<string, any>): MachineCommand {
  return {
    id: Number(r.id),
    machine: String(r.machine),
    ticketId: r.ticket_id == null ? null : Number(r.ticket_id),
    actor: r.actor ?? null,
    kind: r.kind,
    input: JSON.parse(r.input),
    why: r.why ?? null,
    status: r.status,
    output: r.output ?? null,
    exitCode: r.exit_code == null ? null : Number(r.exit_code),
    error: r.error ?? null,
    createdAt: r.created_at,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
  };
}

// ── The machines themselves: Foreman's, assigned to projects (specs/maquinas-globales.md) ────────

/** What a machine is, whatever project uses it: how to reach it and get in. */
export type MachineConn = { id: string; name: string; color: string; host: string; user: string | null; tmux: boolean; warp: boolean; authMethod: AuthMethod | null; authKey: string | null; locked: boolean; createdAt: string };

const CONN_SCHEMA = `CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  host TEXT NOT NULL,
  user TEXT,
  tmux INTEGER NOT NULL DEFAULT 1,
  auth_method TEXT,
  auth_key TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  warp INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`;

export const machinesDbPath = () => fromEnv('MACHINES_DB') ?? join(machineSecretsDir(), 'machines.db');

const toConn = (r: Record<string, any>): MachineConn => ({
  id: String(r.id),
  name: String(r.name),
  color: String(r.color),
  host: String(r.host),
  user: r.user ? String(r.user) : null,
  tmux: !!r.tmux,
  warp: !!r.warp,
  authMethod: AUTH_METHODS.includes(r.auth_method) ? r.auth_method : null,
  authKey: r.auth_key ?? null,
  locked: !!r.locked,
  createdAt: String(r.created_at),
});

/**
 * Foreman's machines (machines.db, beside their secrets): one per machine, whatever projects
 * have it. Opened only when there is one, so a project without machines never creates it.
 */
export class GlobalMachines {
  private db: DatabaseSync;
  private constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(CONN_SCHEMA);
    // Before «Bloquear» (2026-11-18) there was no lock.
    if (!this.db.prepare('PRAGMA table_info(machines)').all().some((c) => c.name === 'locked'))
      this.db.exec('ALTER TABLE machines ADD COLUMN locked INTEGER NOT NULL DEFAULT 0');
    // Before WARP (2026-11-18): none needed it.
    if (!this.db.prepare('PRAGMA table_info(machines)').all().some((c) => c.name === 'warp'))
      this.db.exec('ALTER TABLE machines ADD COLUMN warp INTEGER NOT NULL DEFAULT 0');
  }
  private static opened = new Map<string, GlobalMachines>();

  /** The store, if it exists (or `create`). */
  static open(create = false): GlobalMachines | null {
    const path = machinesDbPath();
    const had = GlobalMachines.opened.get(path);
    if (had) return had;
    if (!create && !existsSync(path)) return null;
    const g = new GlobalMachines(path);
    GlobalMachines.opened.set(path, g);
    return g;
  }

  list(): MachineConn[] {
    return this.db.prepare('SELECT * FROM machines ORDER BY created_at, id').all().map(toConn);
  }

  get(id: string): MachineConn | null {
    const r = this.db.prepare('SELECT * FROM machines WHERE id = ?').get(id);
    return r ? toConn(r) : null;
  }

  /** Adds one with that id (a new machine, or one coming up from a project). */
  add(c: Omit<MachineConn, 'createdAt' | 'locked' | 'warp'> & { createdAt?: string; warp?: boolean }): MachineConn {
    if (this.get(c.id)) throw new BusError(`ya hay una máquina «${c.id}»`);
    this.db
      .prepare('INSERT INTO machines (id, name, color, host, user, tmux, warp, auth_method, auth_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.id, c.name, c.color, c.host, c.user, c.tmux ? 1 : 0, c.warp ? 1 : 0, c.authMethod, c.authKey, c.createdAt ?? now());
    return this.get(c.id)!;
  }

  /** Changes how to reach it: for every project that has it. */
  update(id: string, c: Pick<MachineConn, 'name' | 'color' | 'host' | 'user' | 'tmux'> & { warp?: boolean }) {
    this.db.prepare('UPDATE machines SET name = ?, color = ?, host = ?, user = ?, tmux = ? WHERE id = ?').run(c.name, c.color, c.host, c.user, c.tmux ? 1 : 0, id);
    if (c.warp !== undefined) this.db.prepare('UPDATE machines SET warp = ? WHERE id = ?').run(c.warp ? 1 : 0, id);
  }

  /** «Bloquear»: no project connects to it until it is unlocked (the caller disconnects them first). */
  setLocked(id: string, locked: boolean) {
    this.db.prepare('UPDATE machines SET locked = ? WHERE id = ?').run(locked ? 1 : 0, id);
  }

  setAuth(id: string, method: AuthMethod, key: string | null) {
    this.db.prepare('UPDATE machines SET auth_method = ?, auth_key = ? WHERE id = ?').run(method, method === 'own' ? key : null, id);
  }

  /** Deletes it, with its secrets: only when no project has it (the caller checks). */
  remove(id: string) {
    this.db.prepare('DELETE FROM machines WHERE id = ?').run(id);
    rmSync(secretFile(id), { force: true });
    rmSync(join(machineSecretsDir(), `${id}_ed25519`), { force: true });
    rmSync(join(machineSecretsDir(), `${id}_ed25519.pub`), { force: true });
  }
}

/** Checks how to reach a machine, as the panel gives it (`usuario@host` still works). */
export function checkConn(input: Record<string, unknown>): Pick<MachineConn, 'name' | 'color' | 'host' | 'user' | 'tmux' | 'warp'> {
  const text = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '');
  const name = text('name');
  if (!name) throw new BusError('ponle un nombre');
  if (name.length > MACHINE_LIMITS.name) throw new BusError(`el nombre, como mucho ${MACHINE_LIMITS.name} caracteres`);
  let host = text('host');
  let user = text('user');
  const at = host.lastIndexOf('@');
  if (at >= 0) {
    user ||= host.slice(0, at);
    host = host.slice(at + 1);
  }
  if (!host) throw new BusError('falta la máquina: una IP, un dominio o un alias de ~/.ssh/config');
  if (host.length > MACHINE_LIMITS.host || !HOST.test(host) || host.startsWith('-'))
    throw new BusError('la máquina, como una IP, un dominio (con :puerto si no es el 22) o un alias de ~/.ssh/config, sin espacios');
  if (user && (user.length > MACHINE_LIMITS.user || !USER.test(user)))
    throw new BusError('el usuario, como en la máquina: letras, números, punto, guion o guion bajo, sin espacios');
  const color = typeof input.color === 'string' && COLOR.test(input.color) ? input.color : '#3d6b8a';
  return { name, color, host, user: user || null, tmux: input.tmux === undefined ? true : !!input.tmux, warp: !!input.warp };
}

/**
 * The tmux session a project's console uses on a machine: one per project (specs/maquinas-globales.md),
 * named after the project's folder and a code of this computer and its database, so renaming the
 * project doesn't change it and another Foreman on the same machine and user doesn't share it.
 */
export function tmuxSession(config: Config): string {
  const folder = slug(basename(config.root)).slice(0, 24) || 'proyecto';
  return `foreman-${folder}-${createHash('sha256').update(`${hostname()}:${resolve(config.db)}`).digest('hex').slice(0, 4)}`;
}

/**
 * A project's machines and their commands: its assignments (in its database) joined with
 * Foreman's machines. Used by `serve` and by the operators' MCP servers.
 */
export class MachineStore {
  private bus: Bus;
  constructor(bus: Bus) {
    this.bus = bus;
  }
  private get db() {
    return this.bus.db;
  }

  list(): Machine[] {
    const rows = this.db.prepare('SELECT * FROM machines ORDER BY created_at, id').all();
    return rows.map((r) => this.join(r));
  }

  get(id: string): Machine {
    const r = this.db.prepare('SELECT * FROM machines WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe la máquina «${id}»`);
    return this.join(r);
  }

  /** The assignment with the machine's connection, Foreman's (or its own, before it moved up). */
  private join(r: Record<string, any>): Machine {
    const m = toMachine(r);
    const c = GlobalMachines.open()?.get(m.id);
    return c ? { ...m, name: c.name, color: c.color, host: c.host, user: c.user, tmux: c.tmux, authMethod: c.authMethod, authKey: c.authKey, locked: c.locked, warp: c.warp, shared: true } : m;
  }

  /** Foreman's machines not assigned to this project, to assign one. */
  unassigned(): MachineConn[] {
    const mine = new Set(this.db.prepare('SELECT id FROM machines').all().map((r) => String(r.id)));
    return (GlobalMachines.open()?.list() ?? []).filter((c) => !mine.has(c.id));
  }

  /**
   * Creates one (no id: a new machine of Foreman's, assigned here), assigns one of Foreman's
   * (`machine`: its id), or changes one (id): what is the project's (its operator, mode…) here,
   * how to reach it in Foreman's, for every project that has it.
   */
  save(input: Record<string, unknown>): Machine {
    const text = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '');
    const role = text('role');
    if (!role) throw new BusError('escribe su papel: qué es esa máquina, qué corre en ella y qué no tocar nunca');
    if (role.length > MACHINE_LIMITS.role) throw new BusError(`el papel, como mucho ${MACHINE_LIMITS.role} caracteres`);
    const model = text('model') || 'sonnet';
    if (!(MODELS as readonly string[]).includes(model)) throw new BusError(`el modelo tiene que ser ${MODELS.join(', ')}`);
    const mode = (text('mode') || 'ask') as MachineMode;
    if (!MACHINE_MODES.includes(mode)) throw new BusError('el modo tiene que ser look, ask o free');
    const readOnly = (Array.isArray(input.readOnly) ? input.readOnly : typeof input.readOnly === 'string' ? input.readOnly.split('\n') : [])
      .map((c) => String(c).trim())
      .filter(Boolean);
    if (readOnly.length > MACHINE_LIMITS.readOnly) throw new BusError(`como mucho ${MACHINE_LIMITS.readOnly} comandos de consulta propios`);
    for (const c of readOnly) if (/[;&|<>`\n]|\$\(/.test(c)) throw new BusError(`«${c}»: un comando de consulta no puede llevar ; & | < > ni sustituciones`);
    const autostart = input.autostart === undefined ? true : !!input.autostart;
    const advisorsLook = !!input.advisorsLook;
    const advisorCatalog = parseCatalog(input.advisorCatalog);
    const id = typeof input.id === 'string' ? input.id : '';
    const own = [JSON.stringify(readOnly), autostart ? 1 : 0, advisorsLook ? 1 : 0, JSON.stringify(advisorCatalog)] as const;
    if (id) {
      const before = this.get(id);
      // How to reach it: Foreman's when it has moved up (every project sees the change), else its own.
      const conn = input.host === undefined && input.name === undefined ? { name: before.name, color: before.color, host: before.host, user: before.user, tmux: before.tmux, warp: !!before.warp } : checkConn({ warp: before.warp, ...input });
      const global = GlobalMachines.open()?.get(id);
      if (global) GlobalMachines.open()!.update(id, conn);
      this.db
        .prepare('UPDATE machines SET name = ?, color = ?, host = ?, user = ?, tmux = ?, role = ?, model = ?, mode = ?, read_only = ?, autostart = ?, advisors_look = ?, advisor_catalog = ? WHERE id = ?')
        .run(conn.name, conn.color, conn.host, conn.user, conn.tmux ? 1 : 0, role, model, mode, ...own, id);
      this.bus.syncMachineAgents();
      return this.get(id);
    }
    if (this.list().length >= MACHINE_LIMITS.machines) throw new BusError(`como mucho ${MACHINE_LIMITS.machines} máquinas por proyecto`);
    // Its id names the project's operator: it can't be anyone else's here.
    const advisors = this.db.prepare('SELECT id FROM advisors').all().map((r) => String(r.id));
    const taken = new Set([HUMAN, 'system', ...this.bus.config.agents.map((a) => a.id), ...advisors]);
    let conn: MachineConn;
    if (text('machine')) {
      const found = GlobalMachines.open()?.get(text('machine'));
      if (!found) throw new BusError(`no hay ninguna máquina «${text('machine')}» en Foreman`);
      if (this.db.prepare('SELECT 1 FROM machines WHERE id = ?').get(found.id)) throw new BusError(`«${found.name}» ya está en este proyecto`);
      if (taken.has(found.id)) throw new BusError(`en este proyecto ya hay un agente «${found.id}»: el operador de la máquina se llamaría igual`);
      conn = found;
    } else {
      const c = checkConn(input);
      const g = GlobalMachines.open(true)!;
      const globalIds = new Set(g.list().map((x) => x.id));
      const base = slug(c.name);
      let next = base;
      for (let i = 2; taken.has(next) || globalIds.has(next); i++) next = `${base}-${i}`;
      if (!ID.test(next)) throw new BusError('no he podido sacar un id de ese nombre');
      conn = g.add({ id: next, ...c, authMethod: null, authKey: null });
    }
    this.db
      .prepare('INSERT INTO machines (id, name, color, host, user, role, model, mode, tmux, read_only, autostart, advisors_look, advisor_catalog, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(conn.id, conn.name, conn.color, conn.host, conn.user, role, model, mode, conn.tmux ? 1 : 0, ...own, now());
    this.bus.syncMachineAgents();
    return this.get(conn.id);
  }

  /** How Foreman gets in: only from Acceso, once it has proved it works. */
  setAuth(id: string, method: AuthMethod, key: string | null) {
    this.get(id);
    // Foreman's, when it has moved up: it gets in the same way from every project.
    if (GlobalMachines.open()?.get(id)) GlobalMachines.open()!.setAuth(id, method, key);
    this.db.prepare('UPDATE machines SET auth_method = ?, auth_key = ? WHERE id = ?').run(method, method === 'own' ? key : null, id);
  }

  /**
   * Takes it out of the project: its tickets stay, with nobody to take them, as with an agent taken
   * out of the foreman.json. The machine stays in Foreman, with its secrets, for other projects;
   * one that never moved up (only this project's) goes with its secrets.
   */
  remove(config: Config, id: string) {
    this.get(id);
    this.db.prepare('DELETE FROM machines WHERE id = ?').run(id);
    this.db.prepare("UPDATE machine_commands SET status = 'failed', error = 'la máquina se quitó', finished_at = ? WHERE machine = ? AND status IN ('queued', 'pending', 'approved', 'running')").run(now(), id);
    if (!GlobalMachines.open()?.get(id)) {
      rmSync(join(secretsDir(config), `${id}.json`), { force: true });
      rmSync(join(secretsDir(config), `${id}_ed25519`), { force: true });
      rmSync(join(secretsDir(config), `${id}_ed25519.pub`), { force: true });
    }
    this.bus.syncMachineAgents();
  }

  /**
   * A machine that lived only in this project moves up to Foreman (once, from serve): its
   * connection and its secrets (the key files too); it stays assigned here, as it was. Its old
   * tmux session («foreman») becomes this project's the next time it connects.
   */
  moveUp(config: Config): string[] {
    const moved: string[] = [];
    const rows = this.db.prepare('SELECT * FROM machines').all();
    if (!rows.length) return moved;
    const g = GlobalMachines.open(true)!;
    for (const r of rows) {
      const m = toMachine(r);
      const there = g.get(m.id);
      if (there) {
        if (there.host !== m.host || there.user !== m.user) console.error(`foreman: la máquina «${m.id}» de este proyecto se llama como otra de Foreman (${there.host}): se queda en el proyecto.`);
        continue;
      }
      const old = join(secretsDir(config), `${m.id}.json`);
      const secret = existsSync(old) ? (JSON.parse(readFileSync(old, 'utf8')) as Secret) : {};
      mkdirSync(machineSecretsDir(), { recursive: true, mode: 0o700 });
      for (const ext of ['_ed25519', '_ed25519.pub']) {
        const from = join(secretsDir(config), `${m.id}${ext}`);
        const to = join(machineSecretsDir(), `${m.id}${ext}`);
        if (existsSync(from) && !existsSync(to)) {
          writeFileSync(to, readFileSync(from), { mode: ext === '_ed25519' ? 0o600 : 0o644 });
        }
      }
      if (secret.key && secret.key.startsWith(secretsDir(config))) secret.key = join(machineSecretsDir(), basename(secret.key));
      writeSecret(config, m.id, secret);
      g.add({ id: m.id, name: m.name, color: m.color, host: m.host, user: m.user, tmux: m.tmux, authMethod: m.authMethod, authKey: m.authKey, createdAt: m.createdAt });
      this.db.prepare('UPDATE machines SET tmux_legacy = 1 WHERE id = ?').run(m.id);
      for (const ext of ['.json', '_ed25519', '_ed25519.pub']) rmSync(join(secretsDir(config), `${m.id}${ext}`), { force: true });
      moved.push(m.id);
    }
    if (moved.length) this.bus.syncMachineAgents();
    return moved;
  }

  /** Whether its console's tmux session was the old shared one, to rename it on connecting. */
  tmuxLegacy(id: string): boolean {
    return !!this.db.prepare('SELECT tmux_legacy FROM machines WHERE id = ?').get(id)?.tmux_legacy;
  }

  // Commands: an operator's MCP server queues them, `serve` does them.

  queue(input: { machine: string; ticketId: number | null; kind: CommandKind; input: Record<string, any>; why?: string | null; status?: CommandStatus; actor?: string | null }): number {
    return Number(
      this.db
        .prepare('INSERT INTO machine_commands (machine, ticket_id, actor, kind, input, why, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.machine, input.ticketId, input.actor ?? null, input.kind, JSON.stringify(input.input), input.why ?? null, input.status ?? 'queued', now()).lastInsertRowid,
    );
  }

  command(id: number): MachineCommand {
    const r = this.db.prepare('SELECT * FROM machine_commands WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el comando ${id}`);
    return toCommand(r);
  }

  /** What `serve` has to do now: queued ones, and approved ones. */
  due(): MachineCommand[] {
    return this.db.prepare("SELECT * FROM machine_commands WHERE status IN ('queued', 'approved') ORDER BY id").all().map(toCommand);
  }

  /** The last commands of a machine, for the panel and the ticket. */
  recent(machine: string, limit = 30): MachineCommand[] {
    return this.db.prepare('SELECT * FROM machine_commands WHERE machine = ? ORDER BY id DESC LIMIT ?').all(machine, limit).map(toCommand);
  }

  /** A command of an operator still going (one at a time per machine). */
  running(machine: string): MachineCommand | null {
    const r = this.db.prepare("SELECT * FROM machine_commands WHERE machine = ? AND kind = 'run' AND status = 'running' ORDER BY id DESC LIMIT 1").get(machine);
    return r ? toCommand(r) : null;
  }

  start(id: number) {
    this.db.prepare("UPDATE machine_commands SET status = 'running', started_at = ? WHERE id = ?").run(now(), id);
  }

  finish(id: number, out: { status: 'done' | 'failed'; output?: string | null; exitCode?: number | null; error?: string | null }) {
    this.db
      .prepare('UPDATE machine_commands SET status = ?, output = ?, exit_code = ?, error = ?, finished_at = ? WHERE id = ?')
      .run(out.status, out.output ?? null, out.exitCode ?? null, out.error ?? null, now(), id);
  }

  /** What a stop of Foreman left half-way: nothing is waiting for it any more. */
  abandonRunning(): MachineCommand[] {
    const left = this.db.prepare("SELECT * FROM machine_commands WHERE status = 'running'").all().map(toCommand);
    for (const c of left)
      this.finish(c.id, { status: 'failed', output: c.output, error: 'Foreman se reinició mientras se ejecutaba: no se sabe cómo acabó. Mira la consola (terminal_read).' });
    return left;
  }
}

// ── How an operator works: its part of the protocol ────────────────────────────────────────────

export function operatorProtocol(config: Config, machine: Machine, hasPassword: boolean): string {
  const tool = (n: string) => `mcp__${config.mcpName}__${n}`;
  const mode = {
    look: `Modo «${MODE_LABEL.look}»: solo puedes ejecutar comandos que miran (ls, cat, tail, journalctl, systemctl status, df, ps, docker ps…). Cualquier otro se rechaza: si hace falta, cuéntaselo a la persona con ask_human y deja que ella decida o lo haga.`,
    ask: `Modo «${MODE_LABEL.ask}»: los comandos que miran se ejecutan directamente. Cualquier otro necesita la aprobación de la persona: llama a terminal_run con «why» (por qué hace falta, en una frase que ella entienda) y termina tu turno; Foreman lo ejecuta cuando ella pulse «Ejecutar» y te despierta con lo que salió. Si dice que no, te despiertan con su respuesta. Pide uno cada vez y que cada uno sea completo y claro: nada de encadenar con ; o && cosas distintas para ahorrar aprobaciones.`,
    free: `Modo «${MODE_LABEL.free}»: puedes ejecutar lo que necesites sin preguntar. Todo queda grabado y la persona lo ve en directo. Aun así, lo irreversible (borrar datos, reinstalar, tocar el firewall o el acceso SSH) solo si el ticket lo pide claramente; si no, pregunta con ask_human.`,
  }[machine.mode];
  return `
## Tu máquina: ${machine.name}

Eres el operador de la máquina «${machine.name}» (${address(machine)}), por SSH. Eres el único agente que trabaja en ella: los demás te piden cosas con tickets.${machine.user ? ` Entras como «${machine.user}»${machine.user === 'root' ? '' : ': para lo que necesite root, sudo'}.` : ''}

Foreman mantiene abierta una sesión en ella${machine.tmux ? ', dentro de tmux' : ''}, y trabajas en esa sesión con estas herramientas (no tienes Bash en local, ni puedes usar ssh: todo pasa por la sesión). Tampoco tienes web: con la máquina delante, una página podría intentar que sacaras algo de ella. Si necesitas documentación o buscar un error, pídeselo al planificador con un ticket o a la persona con ask_human:
- ${tool('terminal_run')}: ejecuta un comando en la máquina y espera a que acabe; te da la salida y el código de salida. Sigue en la misma carpeta y con las mismas variables que dejó el anterior. Si tarda más de su «timeout_seconds», sigue en marcha: mira con terminal_read, páralo con terminal_send (ctrl "c") o espera con check_back.
- ${tool('terminal_send')}: teclea en la consola: contestar a un programa que pregunta algo, Ctrl+C (ctrl "c"), salir de un programa. Fuera de «${MODE_LABEL.free}», solo para contestar a un comando tuyo aprobado por la persona; a uno que se ejecutó sin aprobación (solo mira) solo puedes mandarle Ctrl+C.
- ${tool('terminal_read')}: lo que se ve ahora en la consola.
- ${tool('terminal_status')}: si está conectada, quién tiene el teclado, si hay algo en marcha y en qué carpeta estás.
- ${tool('terminal_upload')} y ${tool('terminal_download')}: subir un fichero del repo a la máquina, o bajar uno de la máquina a .foreman/descargas/${machine.id}/ (desde donde lo lees con Read). Cuentan como un comando que cambia algo: en «${MODE_LABEL.ask}», con «why» y aprobación.

${mode}

Reglas de la consola:
- La persona ve la consola en directo y puede escribir en ella. Si ha tomado el control, tus herramientas te lo dicen: Foreman le avisa de que la necesitas y tu ticket queda esperando. No insistas: termina tu turno, y te despiertan cuando te la devuelva.
- Nada de programas a pantalla completa ni que se queden esperando (vim, nano, less, top sin -b, tail -f, watch): usa sus formas que terminan (cat, head, tail -n 100, top -b -n 1, journalctl --no-pager -n 200). Para algo largo, lánzalo con nohup y su log, y vuelve con check_back.
- Contraseñas: ${hasPassword ? 'Foreman tiene guardada la de esta máquina y la escribe por ti cuando sudo la pide (usa sudo tal cual, sin -S ni -p). Cualquier otra petición de contraseña (su, mysql, un programa) no la contesta: para el comando. No la conoces y no la necesitas' : 'Foreman no tiene guardada ninguna contraseña de esta máquina. Si un comando la pide (sudo, por ejemplo), Foreman lo para; entonces pide a la persona con ask_human que la guarde en la consola o que lo haga ella'}. Nunca pidas, escribas ni intentes leer una contraseña, una clave o un token: ni en un comando, ni en un mensaje.
- Antes de cambiar algo, mira cómo está (estado del servicio, configuración actual) y cuenta en el cierre qué había, qué cambiaste y cómo lo comprobaste.
`;
}

/**
 * For everyone else's runs (crew and Chat) in a project with machines: which there are, and that
 * the way to them is a ticket to their operator. Without it an agent only sees its own computer
 * and asks the person for SSH.
 */
export function machinesNote(bus: Bus): string {
  const machines = new MachineStore(bus).list();
  if (!machines.length) return '';
  const list = machines.map((m) => `- ${m.name} (${address(m)}): su operador es «${m.id}».${m.role ? ` ${m.role.split('\n')[0].slice(0, 200)}` : ''}`).join('\n');
  return `
## Las máquinas del proyecto

Trabajas en el ordenador de la persona, no en estas máquinas, y no tienes ssh. Cada máquina tiene un operador, un agente que trabaja en ella por una sesión que Foreman mantiene abierta:
${list}

Lo que haya que mirar o hacer en una de ellas (instalar, configurar, desplegar, leer logs, comprobar el estado) se le pide a su operador con create_ticket, como a cualquier otro agente: qué hace falta, por qué y cómo se sabe que está hecho. No le pidas a la persona acceso por SSH: ya lo tiene el operador.
`;
}

// ── The session, in `serve` ────────────────────────────────────────────────────────────────────

export type SessionState = 'off' | 'connecting' | 'on' | 'reconnecting' | 'needs-password' | 'unknown-host' | 'error';

const STATE_TEXT: Record<SessionState, string> = {
  off: 'desconectada', connecting: 'conectando', on: 'conectada', reconnecting: 'reconectando',
  'needs-password': 'pide una contraseña que la persona tiene que escribir en la consola', 'unknown-host': 'máquina nueva: la persona tiene que confiar en su huella', error: 'sin conexión',
};

/** What a locked machine says, to the person and to whoever wants to use it. */
export const LOCKED = 'La máquina está bloqueada desde Máquinas: nadie se puede conectar hasta que la persona la desbloquee.';

/** Locked from the root's Máquinas (read each time: it is changed from another project's server). */
export function machineLocked(id: string): boolean {
  return GlobalMachines.open()?.get(id)?.locked ?? false;
}

export type SessionView = {
  state: SessionState;
  detail: string | null;
  control: 'agent' | 'human';
  /** The command of the operator going now, if any. */
  busy: { id: number; command: string; startedAt: string } | null;
  /** Null until it has connected once. */
  tmux: boolean | null;
  hasPassword: boolean;
  hasKey: boolean;
  /** For «unknown-host»: what the machine says its keys are. */
  hostKeys: string[] | null;
  /** Who it enters as: the machine's user, or the one ssh would use. */
  user: string | null;
  /** The operator needs the keyboard the person has: since when, for which tickets. */
  wanted: { since: string; tickets: number[] } | null;
  /** How it gets in, in words. */
  access: string;
  /** Approved commands waiting for the keyboard to come back. */
  waiting: number;
  /** Locked from the root's Máquinas: nobody connects to it. */
  locked: boolean;
};

/** The askpass program ssh runs for the password (bin/foreman-askpass). */
const ASKPASS = resolve(dirname(fileURLToPath(import.meta.url)), '../bin/foreman-askpass');
const ESC = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\x1b[()][0-9A-Za-z]/g;
export const stripAnsi = (s: string) => s.replace(ESC, '').replace(/\r(?!\n)/g, '\n').replace(/\r/g, '');
/** What a program asking for a password ends with. */
const PASSWORD_PROMPT = /(\[sudo\] (password|contraseña) [^\n]*|(^|\n)[^\n]{0,60}\b(password|contraseña|passphrase)[^\n]{0,40}):\s*$/i;
const NO_TMUX = 'foreman: esta máquina no tiene tmux';
const MAX_BUFFER = 400_000;
const MAX_OUTPUT = 30_000;

/** ssh's arguments for a machine: «host:port» becomes -p port, and the user goes in front (user@host). */
export function hostArgs(host: string, user: string | null = null): string[] {
  const m = host.match(/^([^:@\s\[\]]+):(\d+)$/);
  const name = m ? m[1] : host;
  const dest = user ? `${user}@${name}` : name;
  return m ? ['-p', m[2], dest] : [dest];
}

/** How a machine reads in the panel and in the protocol: usuario@host. */
export function address(machine: Pick<Machine, 'host' | 'user'>): string {
  return machine.user ? `${machine.user}@${machine.host}` : machine.host;
}

/** The shell's start file: the person's own, plus how Foreman knows a command of the operator ended. */
function rcFiles() {
  // No pagers: a pager is an interactive program (less runs commands with «!»).
  const fm = 'export PAGER=cat SYSTEMD_PAGER=cat GIT_PAGER=cat MANPAGER=cat LESSSECURE=1 SYSTEMD_LESS=FRXMK\n__fm() { mkdir -p "$HOME/.foreman/rc"; printf "%s\\n" "$2" > "$HOME/.foreman/rc/$1"; }\n';
  return {
    bashrc: `[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n${fm}`,
    shrc: `[ -f "$HOME/.shrc" ] && . "$HOME/.shrc"\n${fm}`,
    tmux: 'set -g history-limit 50000\nset -g status-style "bg=colour236,fg=colour250"\nset -g status-right "foreman"\n',
  };
}

/**
 * What runs on the machine when the session opens: the start files, then tmux (or the shell).
 * `session`: the project's tmux session; `legacy`: first rename the old shared one («foreman»),
 * which this project had before machines moved up, so nothing that was going on is lost.
 */
export function remoteCommand(tmux: boolean, session = 'foreman', legacy = false): string {
  const f = rcFiles();
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const shell = `if command -v bash >/dev/null 2>&1; then FM_SH="bash --rcfile $HOME/.foreman/bashrc -i"; else FM_SH="env ENV=$HOME/.foreman/shrc sh -i"; fi`;
  return [
    `stty cols ${COLS} rows ${ROWS} 2>/dev/null`,
    'mkdir -p "$HOME/.foreman/rc"',
    `echo ${b64(f.bashrc)} | base64 -d > "$HOME/.foreman/bashrc"`,
    `echo ${b64(f.shrc)} | base64 -d > "$HOME/.foreman/shrc"`,
    `echo ${b64(f.tmux)} | base64 -d > "$HOME/.foreman/tmux.conf"`,
    shell,
    tmux
      ? `if command -v tmux >/dev/null 2>&1; then ${legacy ? `tmux has-session -t '=${session}' 2>/dev/null || tmux rename-session -t '=foreman' '${session}' 2>/dev/null; ` : ''}exec tmux -f "$HOME/.foreman/tmux.conf" new-session -A -s '${session}' "$FM_SH"; else echo "${NO_TMUX}"; exec $FM_SH; fi`
      : 'exec $FM_SH',
  ].join('; ');
}

type Listener = (data: string) => void;

/**
 * One machine's SSH session: open, kept open, reconnected when it drops. Both the operator and
 * the person type in it, one at a time (`control`).
 */
export class MachineSession {
  machine: Machine;
  private config: Config;
  /** This project's tmux session on the machine (tmuxSession). */
  readonly tmuxName: string;
  private onChange: () => void;
  state: SessionState = 'off';
  detail: string | null = null;
  control: 'agent' | 'human' = 'agent';
  tmux: boolean | null = null;
  hostKeys: string[] | null = null;
  private hostKeyLines: string | null = null;
  /** The password the person typed: until Foreman stops, or saved once it has let it in («Recordar»). */
  private sessionPassword: string | null = null;
  private rememberPassword = false;
  private child: ChildProcess | null = null;
  private stderr = '';
  private buffer = '';
  private listeners = new Set<Listener>();
  private decoder = new StringDecoder('utf8');
  private retries = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private wanted = false;
  /** The operator's command going now: what it typed, and the output since. */
  busy: { id: number; command: string; nonce: string; startedAt: string; since: number; start: number | null; asked: number; answers: boolean; interruptedAt?: number } | null = null;
  /**
   * Tickets that need the keyboard while the person has it: «console» ones wait for it (their
   * operator ended its turn), «approved» ones are commands she approved, waiting to be typed.
   * Shown to her as «… necesita la consola»; given back, the «console» ones wake.
   */
  wants = new Map<number, { kind: 'console' | 'approved'; since: string }>();
  /** Set by the hub: wakes the tickets that waited for the console. */
  onGivenBack: ((ticketIds: number[]) => void) | null = null;

  want(ticketId: number, kind: 'console' | 'approved') {
    if (this.wants.has(ticketId)) return;
    this.wants.set(ticketId, { kind, since: now() });
    this.onChange();
  }

  /** When the person last typed, and when the operator last ran something: it's told if she used the console meanwhile. */
  humanAt = 0;
  agentAt = 0;
  private sockPath: string;

  constructor(machine: Machine, config: Config, onChange: () => void) {
    this.machine = machine;
    this.config = config;
    this.onChange = onChange;
    this.tmuxName = tmuxSession(config);
    const dir = join(tmpdir(), `foreman-ssh-${process.getuid?.() ?? 'u'}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.sockPath = join(dir, createHash('sha256').update(`${config.db}:${machine.id}`).digest('hex').slice(0, 16));
  }

  private secret(): Secret {
    return readSecret(this.config, this.machine.id);
  }
  password(): string | null {
    return this.sessionPassword ?? this.secret().password ?? null;
  }
  private keyPath(): string | null {
    const key = this.secret().key;
    return key && existsSync(key) ? key : null;
  }
  /** A passphrase typed without «Recordar»: until Foreman stops. */
  private sessionPassphrase: string | null = null;
  private passphrase(): string | null {
    return this.sessionPassphrase ?? this.secret().passphrase ?? null;
  }
  /** How it gets in now: the chosen one; before there was a choice, its own key if it made one. */
  authMethod(): AuthMethod {
    return this.machine.authMethod ?? (this.keyPath() ? 'foreman' : 'default');
  }
  /** ssh's options for a way in. */
  private authArgs(method: AuthMethod, key: string | null): string[] {
    if (method === 'password') return ['-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=keyboard-interactive,password'];
    if (method === 'foreman') {
      const k = this.keyPath();
      return k ? ['-i', k, '-o', 'IdentitiesOnly=yes'] : [];
    }
    if (method === 'own' && key) return ['-i', key, '-o', 'IdentitiesOnly=yes'];
    return [];
  }

  view(waiting = 0): SessionView {
    return {
      state: this.state,
      detail: this.detail,
      control: this.control,
      busy: this.busy ? { id: this.busy.id, command: this.busy.command, startedAt: this.busy.startedAt } : null,
      tmux: this.tmux,
      hasPassword: !!this.password(),
      hasKey: !!this.keyPath(),
      access: authLabel(this.authMethod(), this.machine.authKey),
      hostKeys: this.hostKeys,
      wanted: this.control === 'human' && this.wants.size ? { since: [...this.wants.values()].map((w) => w.since).sort()[0], tickets: [...this.wants.keys()] } : null,
      user: this.who(),
      waiting,
      locked: machineLocked(this.machine.id),
    };
  }

  /** What the console shows so far, for a panel that just opened it. */
  screen(): string {
    return this.buffer;
  }

  listen(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(data: string) {
    this.buffer += data;
    if (this.buffer.length > MAX_BUFFER) this.buffer = this.buffer.slice(-MAX_BUFFER * 0.75);
    for (const fn of this.listeners) fn(data);
  }

  /** A line of Foreman's own in the console (not from the machine): dimmed, so it reads apart. */
  private note(text: string) {
    this.emit(`\r\n\x1b[2m── ${text}\x1b[0m\r\n`);
  }

  /** WARP, for a machine that needs it: held while the session is wanted, let go when it isn't. */
  private warpUp = false;
  private warpWaiting = false;
  private get warpKey() {
    return `${this.config.db}:${this.machine.id}`;
  }
  private releaseWarp() {
    if (!this.warpUp) return;
    this.warpUp = false;
    warp.release(this.warpKey);
  }

  private set(state: SessionState, detail: string | null = null) {
    // Nothing more to reach the machine for (closed, or waiting for the person): WARP may go down.
    if (!['connecting', 'on', 'reconnecting'].includes(state) || (this.warpUp && !this.machine.warp)) this.releaseWarp();
    this.state = state;
    this.detail = detail;
    this.onChange();
  }

  /** The base of every ssh call: the host keys files, the password helper, keepalives. */
  private sshBase(auth?: { method: AuthMethod; key: string | null; passphrase?: string | null }): { bin: string; args: string[]; env: NodeJS.ProcessEnv } {
    const method = auth?.method ?? this.authMethod();
    const key = auth ? auth.key : this.machine.authKey;
    const known = `${join(homedir(), '.ssh', 'known_hosts')} ${knownHostsFile()}`;
    return {
      bin: fromEnv('SSH_BIN') ?? 'ssh',
      args: [
        '-o', 'StrictHostKeyChecking=yes',
        '-o', `UserKnownHostsFile=${known}`,
        '-o', 'ServerAliveInterval=30',
        '-o', 'ServerAliveCountMax=3',
        '-o', 'ConnectTimeout=15',
        '-o', 'NumberOfPasswordPrompts=1',
        ...this.authArgs(method, key),
      ],
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        SSH_ASKPASS: ASKPASS,
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: process.env.DISPLAY || ':0',
        FOREMAN_SSH_SECRET: this.password() ?? '',
        FOREMAN_SSH_PASSPHRASE: (auth?.passphrase ?? this.passphrase()) || '',
      },
    };
  }

  connect() {
    if (this.child) return;
    if (machineLocked(this.machine.id)) {
      this.wanted = false;
      if (this.retryTimer) clearTimeout(this.retryTimer), (this.retryTimer = null);
      return this.set('off', LOCKED);
    }
    this.wanted = true;
    if (this.retryTimer) clearTimeout(this.retryTimer), (this.retryTimer = null);
    // Reached only through Cloudflare WARP: WARP up first (warp.ts), then ssh.
    if (this.machine.warp && !this.warpUp) {
      if (this.warpWaiting) return;
      this.warpWaiting = true;
      this.set(this.state === 'reconnecting' ? 'reconnecting' : 'connecting', 'Conectando Cloudflare WARP…');
      warp.need(this.warpKey, this.machine.name).then(
        () => {
          this.warpWaiting = false;
          this.warpUp = true;
          if (this.wanted) this.connect();
          else this.releaseWarp();
        },
        (e) => {
          this.warpWaiting = false;
          if (!this.wanted) return this.set('off');
          this.wanted = false;
          this.set('error', `Esta máquina necesita Cloudflare WARP y no he podido conectarlo: ${(e as Error).message}`);
        },
      );
      return;
    }
    this.set(this.state === 'reconnecting' ? 'reconnecting' : 'connecting');
    this.stderr = '';
    rmSync(this.sockPath, { force: true });
    const base = this.sshBase();
    const args = [...base.args, '-tt', '-M', '-S', this.sockPath, '-o', 'ControlPersist=no', ...hostArgs(this.machine.host, this.machine.user), remoteCommand(this.machine.tmux, this.tmuxName, !!this.machine.tmuxLegacy)];
    const child = spawn(base.bin, args, { env: base.env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.decoder = new StringDecoder('utf8');
    let opened = false;
    let openedAt = 0;
    child.stdin!.on('error', () => {});
    child.stdout!.on('data', (chunk: Buffer) => {
      const text = this.decoder.write(chunk);
      if (!opened) {
        opened = true;
        openedAt = Date.now();
        if (this.tmux === null || this.machine.tmux) this.tmux = this.machine.tmux;
        // Only a password that let it in is saved.
        if (this.rememberPassword && this.sessionPassword) writeSecret(this.config, this.machine.id, { ...this.secret(), password: this.sessionPassword });
        this.rememberPassword = false;
        this.set('on');
        this.note(`conectado a ${this.who()}@${this.machine.host}`);
      }
      if (text.includes(NO_TMUX)) this.tmux = false, this.onChange();
      this.emit(text);
      this.watchPassword();
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', (e) => {
      this.stderr += `\n${e.message}`;
    });
    child.on('close', (code) => {
      this.child = null;
      rmSync(this.sockPath, { force: true });
      // Only a connection that held a while starts the waits again: one that drops right away keeps backing off.
      if (opened && Date.now() - openedAt > 10_000) this.retries = 0;
      this.closed(code, opened);
    });
  }

  /** Why it closed, in words the person can act on, and what comes next. */
  private closed(code: number | null, opened: boolean) {
    const err = this.stderr.trim();
    if (this.busy) this.busyFailed('la conexión se cortó mientras se ejecutaba');
    if (!this.wanted) {
      this.note('desconectado');
      return this.set('off');
    }
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for .* has changed/i.test(err)) {
      this.wanted = false;
      return this.set('error', 'La clave de la máquina ha cambiado desde la última vez. Puede ser una reinstalación o alguien haciéndose pasar por ella: compruébalo antes de volver a confiar en ella (quita su línea vieja de known_hosts).');
    }
    if (/Host key verification failed|No \S+ host key is known|host key is not known/i.test(err)) {
      this.wanted = false;
      this.scanHostKeys();
      return this.set('unknown-host', 'Es la primera vez que Foreman entra en esta máquina: comprueba su huella y confía en ella.');
    }
    if (/Permission denied/i.test(err)) {
      this.wanted = false;
      const asksPassword = /password|keyboard-interactive/i.test(err);
      if (asksPassword && !this.password()) return this.set('needs-password', null);
      if (asksPassword) {
        // It didn't let it in: that password (typed or saved) is no good with this user.
        this.forgetPassword();
        return this.set('needs-password', `No ha podido entrar como «${this.who()}»: o la contraseña no vale, o el usuario no es ese. Revisa los dos.`);
      }
      return this.set('error', `La máquina no deja entrar como «${this.who()}» (${err.split('\n').pop()}). Revisa el usuario en la máquina (Configuración → Máquinas) o la clave en ~/.ssh/config.`);
    }
    if (opened) {
      this.note(`se cortó la conexión${err ? `: ${err.split('\n').pop()}` : ''}`);
      return this.retry();
    }
    if (this.retries > 0) return this.retry();
    this.wanted = false;
    this.set('error', err ? err.split('\n').slice(-3).join(' ') : `ssh terminó (código ${code})`);
  }

  private retry() {
    const delays = [2, 5, 10, 30, 60];
    const wait = delays[Math.min(this.retries, delays.length - 1)];
    this.retries++;
    this.set('reconnecting', `Reconectando en ${wait} s (intento ${this.retries}).`);
    this.retryTimer = setTimeout(() => ((this.retryTimer = null), this.connect()), wait * 1000);
  }

  disconnect() {
    this.wanted = false;
    if (this.retryTimer) clearTimeout(this.retryTimer), (this.retryTimer = null);
    if (this.child) this.child.kill('SIGTERM');
    else this.set('off');
  }

  /** The password the person typed in the console: kept for the session, or saved («Recordar»). */
  setPassword(password: string, remember: boolean) {
    if (!password) throw new BusError('escribe la contraseña');
    this.sessionPassword = password;
    this.rememberPassword = remember;
    this.onChange();
    if (this.state === 'needs-password' || this.state === 'error') this.connect();
  }

  forgetPassword() {
    const { password: _, ...rest } = this.secret();
    writeSecret(this.config, this.machine.id, rest);
    this.sessionPassword = null;
    this.rememberPassword = false;
    this.onChange();
  }

  /** The machine's address, port and user as ssh resolves them (an alias of ~/.ssh/config included). Kept until the machine changes. */
  private resolvedCache: { key: string; value: { host: string; port: string; user: string | null } } | null = null;
  private resolved(): { host: string; port: string; user: string | null } {
    const key = `${this.machine.user ?? ''}@${this.machine.host}`;
    if (this.resolvedCache?.key === key) return this.resolvedCache.value;
    const r = spawnSync(fromEnv('SSH_BIN') ?? 'ssh', ['-G', ...hostArgs(this.machine.host, this.machine.user)], { encoding: 'utf8', timeout: 10_000 });
    const get = (k: string) => r.stdout?.match(new RegExp(`^${k} (.+)$`, 'm'))?.[1]?.trim();
    const value = { host: get('hostname') ?? this.machine.host, port: get('port') ?? '22', user: this.machine.user ?? get('user') ?? null };
    if (r.status === 0) this.resolvedCache = { key, value };
    return value;
  }

  /** Who it enters as: the one of the machine, or the one ssh would use (~/.ssh/config, or the local user). */
  who(): string {
    return this.machine.user ?? this.resolved().user ?? 'tu usuario';
  }

  private scanHostKeys() {
    const { host, port } = this.resolved();
    const scan = spawnSync(fromEnv('SSH_KEYSCAN') ?? 'ssh-keyscan', ['-T', '10', '-p', port, host], { encoding: 'utf8', timeout: 20_000 });
    const lines = (scan.stdout ?? '').split('\n').filter((l) => l.trim() && !l.startsWith('#')).join('\n');
    this.hostKeyLines = lines || null;
    if (!lines) return void (this.hostKeys = null);
    const fp = spawnSync('ssh-keygen', ['-lf', '-'], { input: lines, encoding: 'utf8', timeout: 10_000 });
    this.hostKeys = (fp.stdout ?? '').split('\n').filter(Boolean);
  }

  /** «Confiar en esta máquina»: the keys shown in the panel go into Foreman's known_hosts. */
  trustHost() {
    if (!this.hostKeyLines) throw new BusError('no tengo la huella de la máquina: vuelve a conectar');
    mkdirSync(secretsRoot(), { recursive: true, mode: 0o700 });
    appendFileSync(knownHostsFile(), `${this.hostKeyLines}\n`, { mode: 0o600 });
    this.hostKeys = null;
    this.hostKeyLines = null;
    this.connect();
  }

  // ── The keyboard ──

  /** The person types. With an operator's command going she has to wait for it (or cut it). */
  input(data: string) {
    if (this.state !== 'on' || !this.child) throw new BusError('la consola no está conectada');
    if (this.control === 'agent') {
      if (this.busy && data !== '\x03') throw new BusError('el operador está ejecutando un comando: espera a que acabe, o córtalo con Ctrl+C');
      this.control = 'human';
      this.onChange();
    }
    this.humanAt = Date.now();
    if (data.includes('\x03')) this.interrupted();
    this.child.stdin!.write(data);
  }

  /**
   * A Ctrl+C while a command of the operator runs: bash drops the rest of the line, «__fm» with it,
   * so its end is never written. waitFor then takes the shell back at its prompt as the end.
   */
  private interrupted() {
    if (this.busy) this.busy.interruptedAt = Date.now();
  }

  /** The shell is waiting for a command (nothing of anyone's in front): from tmux, or from what the stream ends with. */
  private async shellIdle(): Promise<boolean> {
    if (this.tmux) {
      const cmd = await this.pane('#{pane_current_command}');
      if (cmd !== null) return /^(-?(ba|z|da|k|fi)?sh)$/.test(cmd);
    }
    return /[$#%>] ?$/.test(stripAnsi(this.buffer.slice(-300)).replace(/\s+$/, ' ').trimEnd() + ' ');
  }

  /** «Tomar el control» / «Devolver». */
  setControl(who: 'agent' | 'human') {
    this.control = who;
    if (who === 'human') this.humanAt = Date.now();
    if (who === 'agent' && this.wants.size) {
      const waiting = [...this.wants].filter(([, w]) => w.kind === 'console').map(([id]) => id);
      this.wants.clear();
      if (waiting.length) this.onGivenBack?.(waiting);
    }
    this.onChange();
  }

  /** Ctrl+C, from the panel's «Cortar», whoever has the keyboard. */
  interrupt() {
    if (!this.child) return;
    this.interrupted();
    this.child.stdin!.write('\x03');
  }

  // ── The operator's commands ──

  /** A command on the master connection, apart from the console: to read back results. */
  exec(command: string, timeoutMs = 20_000, input?: string | Buffer): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((done) => {
      const base = this.sshBase();
      const child = spawn(base.bin, [...base.args, '-S', this.sockPath, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', ...hostArgs(this.machine.host, this.machine.user), command], {
        env: base.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      child.stdout!.on('data', (c) => (stdout += c));
      child.stderr!.on('data', (c) => (stderr += c));
      child.stdin!.on('error', () => {});
      child.stdin!.end(input ?? '');
      child.on('error', (e) => (stderr += e.message));
      child.on('close', (code) => (clearTimeout(timer), done({ code, stdout, stderr })));
    });
  }

  /**
   * An advisor's read-only query: on the master connection, apart from the console (no terminal,
   * so nothing interactive), never typed where the operator works.
   */
  async query(command: string): Promise<{ output: string; exitCode: number | null }> {
    if (machineLocked(this.machine.id)) throw new BusError(LOCKED);
    if (this.state !== 'on') throw new BusError(`la máquina no está conectada (${STATE_TEXT[this.state]}): la persona la conecta desde su consola`);
    const r = await this.exec(command, 30_000);
    const text = (r.stdout + (r.stderr.trim() ? `\n${r.stderr}` : '')).replace(/\s+$/, '');
    return { output: text.length > MAX_OUTPUT ? `[… recortado: van los últimos ${MAX_OUTPUT} caracteres]\n${text.slice(-MAX_OUTPUT)}` : text, exitCode: r.code };
  }

  private async pane(format: string): Promise<string | null> {
    if (!this.tmux) return null;
    const r = await this.exec(`tmux display-message -p -t '${this.tmuxName}' '${format}'`);
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /** Whether the console is at the shell's prompt (with tmux, from what runs in it; without, as far as Foreman knows). */
  async atPrompt(): Promise<boolean> {
    const cmd = await this.pane('#{pane_current_command}');
    if (cmd === null) return !this.busy;
    return /^(-?(ba|z|da|k|fi)?sh)$/.test(cmd);
  }

  /** Why the operator can't use the keyboard now, or null. */
  blocked(): string | null {
    if (machineLocked(this.machine.id)) return `${LOCKED} No insistas: termina con ask_human si la necesitas`;
    if (this.state !== 'on') return `la consola no está conectada (${STATE_TEXT[this.state]}${this.detail ? `: ${this.detail}` : ''}). Si hace falta la persona, pídeselo con ask_human`;
    if (this.control === 'human') return 'la persona está usando la consola. Termina tu turno con check_back (unos minutos) o con ask_human si la necesitas.';
    return null;
  }

  /**
   * Types an operator's command and waits for it, up to timeoutMs. Resolves with its result, or with «still running».
   * `answers`: the operator may type into it with terminal_send (outside «Libre», only a command the
   * person approved: one that only looks ran without her, and typing into it could do anything).
   */
  async run(id: number, command: string, timeoutMs: number, answers = true): Promise<{ done: boolean; output: string; exitCode: number | null; note?: string }> {
    const blocked = this.blocked();
    if (blocked) throw new BusError(blocked);
    if (this.busy) throw new BusError(`hay otro comando tuyo en marcha (${this.busy.command}): espera a que acabe o páralo con terminal_send (ctrl "c")`);
    if (!(await this.atPrompt())) throw new BusError('en la consola hay un programa abierto, no la línea de comandos: míralo con terminal_read y ciérralo con terminal_send');
    const usedByHuman = this.humanAt > this.agentAt;
    const nonce = randomBytes(4).toString('hex');
    let start: number | null = null;
    const pos = await this.pane('#{history_size} #{cursor_y}');
    if (pos) {
      const [h, y] = pos.split(' ').map(Number);
      start = h + y;
    }
    this.busy = { id, command, nonce, startedAt: now(), since: this.buffer.length, start, asked: 0, answers };
    this.agentAt = Date.now();
    this.onChange();
    // sudo asks with a prompt only this command knows: Foreman types the password there and nowhere else.
    const prompt = `export SUDO_PROMPT='[sudo] contraseña de %p (foreman ${nonce}): '; `;
    const line = prompt + (command.includes('\n') ? `{ ${command}\n}; __fm ${nonce} $?` : `${command}; __fm ${nonce} $?`);
    this.child!.stdin!.write(`${line.replace(/\n/g, '\r')}\r`);
    const result = await this.waitFor(nonce, timeoutMs);
    const note = usedByHuman ? 'La persona usó la consola desde tu último comando: si dependes de cómo estaba, mira terminal_read.' : undefined;
    return { ...result, note };
  }

  /** Polls the file the shell writes when the command ends; meanwhile, keeps it «running». */
  private async waitFor(nonce: string, timeoutMs: number): Promise<{ done: boolean; output: string; exitCode: number | null }> {
    const until = Date.now() + timeoutMs;
    while (this.busy?.nonce === nonce) {
      const r = await this.exec(`cat "$HOME/.foreman/rc/${nonce}" 2>/dev/null && rm -f "$HOME/.foreman/rc/${nonce}"`, 10_000);
      if (r.code === 0 && r.stdout.trim() !== '') {
        const exitCode = Number(r.stdout.trim());
        const output = await this.output();
        this.busy = null;
        this.onChange();
        return { done: true, output, exitCode: Number.isFinite(exitCode) ? exitCode : null };
      }
      // Cut with Ctrl+C: the shell back at its prompt is the end (bash dropped the «__fm» that would say so).
      const cut = this.busy?.interruptedAt;
      if (cut && Date.now() - cut > 1000 && this.busy?.nonce === nonce && (await this.shellIdle())) {
        const output = await this.output();
        this.busy = null;
        this.onChange();
        return { done: true, output, exitCode: 130 };
      }
      if (Date.now() >= until) return { done: false, output: await this.output(), exitCode: null };
      await new Promise((r) => setTimeout(r, 400));
    }
    return { done: true, output: '', exitCode: null };
  }

  /** What the running (or just finished) command printed: from tmux's history, or from the stream. */
  private async output(): Promise<string> {
    const b = this.busy;
    if (!b) return '';
    let text: string;
    const pos = b.start !== null ? await this.pane('#{history_size} #{cursor_y}') : null;
    if (pos && b.start !== null) {
      const [h, y] = pos.split(' ').map(Number);
      const r = await this.exec(`tmux capture-pane -p -J -t '${this.tmuxName}' -S ${b.start - h} -E ${y}`, 15_000);
      text = r.stdout;
    } else text = stripAnsi(this.buffer.slice(b.since));
    const lines = text.replace(/\r/g, '').split('\n');
    const echoed = lines.findIndex((l) => l.includes(`__fm ${b.nonce}`));
    let out = echoed >= 0 ? lines.slice(echoed + 1) : lines;
    // The prompt it came back to.
    while (out.length && !out[out.length - 1].trim()) out.pop();
    if (out.length && /[$#%>]\s*$/.test(out[out.length - 1])) out.pop();
    while (out.length && !out[0].trim()) out.shift();
    const joined = out.join('\n').replace(/\s+$/, '');
    return joined.length > MAX_OUTPUT ? `[… recortado: van los últimos ${MAX_OUTPUT} caracteres]\n${joined.slice(-MAX_OUTPUT)}` : joined;
  }

  /** A command still going after its tool gave up waiting: Foreman keeps watching it until it ends. */
  async follow(id: number): Promise<{ done: boolean; output: string; exitCode: number | null }> {
    const b = this.busy;
    if (!b || b.id !== id) return { done: true, output: '', exitCode: null };
    return this.waitFor(b.nonce, 6 * 3600_000);
  }

  private busyFailed(why: string) {
    this.busy = null;
    this.onChange();
    this.note(why);
  }

  /** A password prompt right after an operator's command: Foreman types the saved one (once), or stops it. */
  private watchPassword() {
    const b = this.busy;
    if (!b || this.control !== 'agent') return;
    if (b.asked < 0) return;
    // After typing it once, only a new prompt counts (sudo's «Sorry, try again»).
    const from = b.asked > 0 ? b.asked : b.since;
    const tail = stripAnsi(this.buffer.slice(Math.max(from, this.buffer.length - 400)));
    // Only sudo's prompt with this command's nonce gets the password: any other «Password:» could be
    // a program fishing for it.
    const sudo = tail.endsWith(`(foreman ${b.nonce}): `);
    if (!sudo && !PASSWORD_PROMPT.test(tail)) return;
    const password = this.password();
    if (sudo && password && b.asked === 0) {
      b.asked = this.buffer.length;
      this.child!.stdin!.write(`${password}\r`);
      return;
    }
    // No password, or the saved one didn't do: stop it rather than leave it waiting.
    this.interrupted();
    this.child!.stdin!.write('\x03');
    this.note(
      !sudo
        ? 'el comando pide una contraseña que no es la de sudo: Foreman no la escribe, lo he parado'
        : password
          ? 'la contraseña guardada no ha valido: he parado el comando'
          : 'el comando pide una contraseña y no hay ninguna guardada: lo he parado',
    );
    b.asked = -1;
  }

  /** What is on the screen now: tmux's pane, or the end of the stream. */
  async read(lines = 60): Promise<string> {
    if (this.state !== 'on') return `(la consola no está conectada: ${this.state})`;
    if (this.tmux) {
      const r = await this.exec(`tmux capture-pane -p -J -t '${this.tmuxName}' -S -${lines}`);
      if (r.code === 0) return r.stdout.replace(/\s+$/, '');
    }
    return stripAnsi(this.buffer.slice(-12_000)).split('\n').slice(-lines).join('\n').replace(/\s+$/, '');
  }

  /** The operator types: text (with Enter or not) or a Ctrl key. */
  async send(input: { text?: string; enter?: boolean; ctrl?: string }, mode: MachineMode) {
    const blocked = this.blocked();
    if (blocked) throw new BusError(blocked);
    // Outside «Libre», at the prompt with nothing of its own running, keys could run a command
    // without terminal_run's checks (Ctrl+O, Ctrl+X Ctrl+E…): only Ctrl+C there.
    // And it only answers a command the person approved: one that ran without her (it only looked)
    // has nothing to answer, and a program it opened (a pager, an editor) could run anything.
    if (mode !== 'free' && !this.busy?.answers && input.ctrl?.toLowerCase() !== 'c')
      throw new BusError(
        this.busy
          ? 'ese comando se ejecutó sin aprobación (solo mira): no se le puede escribir nada, solo pararlo con ctrl "c"'
          : 'sin un comando tuyo aprobado en marcha, solo puedes mandar Ctrl+C: los comandos van con terminal_run',
      );
    if (input.ctrl) {
      const k = input.ctrl.toLowerCase();
      const allowed = mode === 'free' ? /^[a-z\\\]]$/ : /^[cdz]$/;
      if (!allowed.test(k) || k === 'm' || k === 'j') throw new BusError(mode === 'free' ? 'ctrl: una letra (c para Ctrl+C, d para Ctrl+D…), no m ni j' : 'ctrl: c, d o z');
      if (k === 'c') this.interrupted();
      this.child!.stdin!.write(String.fromCharCode(k.charCodeAt(0) & 0x1f));
      this.agentAt = Date.now();
      return;
    }
    const text = input.text ?? '';
    if (/[\x00-\x1f\x7f]/.test(text)) throw new BusError('el texto va sin saltos de línea ni caracteres de control: pon enter true para pulsar Enter, o usa ctrl');
    const enter = input.enter ?? true;
    // At the prompt, Enter would run a command without the checks of terminal_run.
    if (enter && mode !== 'free' && !this.busy && (await this.atPrompt()))
      throw new BusError('en la línea de comandos, los comandos van con terminal_run. terminal_send con Enter es para contestar a un programa que pregunta algo');
    this.child!.stdin!.write(text + (enter ? '\r' : ''));
    this.agentAt = Date.now();
  }

  /** Where the shell is now, with tmux. */
  async cwd(): Promise<string | null> {
    return this.pane('#{pane_current_path}');
  }

  // ── Files ──

  /** A file of the repo to the machine, over the master connection (cat into the path). */
  async upload(local: string, remote: string): Promise<string> {
    const blocked = this.state === 'on' ? null : 'la consola no está conectada';
    if (blocked) throw new BusError(blocked);
    if (!existsSync(local) || !statSync(local).isFile()) throw new BusError(`no existe el fichero ${local}`);
    if (statSync(local).size > 50 * 1024 * 1024) throw new BusError('como mucho 50 MB');
    const q = shellQuote(remote);
    const r = await this.exec(`mkdir -p "$(dirname ${q})" && cat > ${q}`, 300_000, readFileSync(local));
    if (r.code !== 0) throw new BusError(`no he podido subirlo: ${r.stderr.trim() || `código ${r.code}`}`);
    return `Subido ${local} → ${remote} (${statSync(local).size} bytes).`;
  }

  async download(remote: string, local: string): Promise<string> {
    if (this.state !== 'on') throw new BusError('la consola no está conectada');
    const r = await this.exec(`cat ${shellQuote(remote)} | base64`, 300_000);
    if (r.code !== 0) throw new BusError(`no he podido bajarlo: ${r.stderr.trim() || `código ${r.code}`}`);
    const data = Buffer.from(r.stdout.replace(/\s+/g, ''), 'base64');
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, data);
    return `Bajado ${remote} → ${local} (${data.length} bytes).`;
  }

  // ── Setup from the panel ──

  /** «Instalar tmux»: with the machine's package manager, through sudo when it isn't root. */
  async installTmux(): Promise<string> {
    if (this.state !== 'on') throw new BusError('conecta antes con la máquina');
    const script = installTmuxScript();
    this.control = 'human';
    this.onChange();
    // In the console, so the person sees it (and types the sudo password there if it isn't saved).
    this.child!.stdin!.write(`${script}\r`);
    this.humanAt = Date.now();
    return script;
  }

  /** «Usar una clave en vez de la contraseña»: a key just for this machine, into its authorized_keys. */
  // ── Acceso ──

  /** Foreman's own key for this machine: made the first time it's needed. */
  private foremanKey(): string {
    const dir = machineSecretsDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = join(dir, `${this.machine.id}_ed25519`);
    if (!existsSync(key)) {
      const g = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', `foreman-${this.machine.id}`, '-f', key, '-q'], { encoding: 'utf8' });
      if (g.status !== 0) throw new BusError(`no he podido crear la clave: ${g.stderr}`);
    }
    if (this.secret().key !== key) writeSecret(this.config, this.machine.id, { ...this.secret(), key });
    return key;
  }

  /** One of the person's keys, as listed (nothing else in ~/.ssh, and not by any other path). */
  private ownKey(path: unknown): SshKey {
    const k = ownKeys().find((x) => x.path === path);
    if (!k) throw new BusError('esa clave no está en tu ~/.ssh (con su .pub al lado)');
    return k;
  }

  /** The public keys the machine lets in now (its user's authorized_keys), as «type base64». */
  private async authorized(): Promise<Set<string> | null> {
    if (this.state !== 'on') return null;
    const r = await this.exec('cat "$HOME/.ssh/authorized_keys" 2>/dev/null; true', 15_000);
    return new Set(r.stdout.split('\n').map((l) => l.trim().split(/\s+/).slice(0, 2).join(' ')).filter(Boolean));
  }

  private static keyId(pubFile: string): string {
    return readFileSync(pubFile, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  }

  /** Acceso, for the panel: how it gets in now, and what it could use instead. */
  async access() {
    const method = this.authMethod();
    const installed = await this.authorized().catch(() => null);
    const foreman = this.keyPath();
    const foremanInfo = foreman ? fingerprint(`${foreman}.pub`) : null;
    return {
      method,
      key: this.machine.authKey,
      label: authLabel(method, this.machine.authKey),
      hasPassword: !!this.password(),
      hasPassphrase: !!this.passphrase(),
      connected: this.state === 'on',
      foremanKey: foreman ? { fingerprint: foremanInfo?.fingerprint ?? '', installed: installed ? installed.has(MachineSession.keyId(`${foreman}.pub`)) : null } : null,
      keys: ownKeys().map((k) => ({ ...k, installed: installed ? installed.has(MachineSession.keyId(`${k.path}.pub`)) : null })),
    };
  }

  /**
   * Tries a way in on a connection of its own (the open one stays as it is). Resolves with null if
   * it got in, or with why not.
   */
  private tryAuth(method: AuthMethod, key: string | null, passphrase: string | null): Promise<string | null> {
    if (machineLocked(this.machine.id)) return Promise.resolve(LOCKED);
    return new Promise((done) => {
      const base = this.sshBase({ method, key, passphrase });
      // A key has to get in by itself: no falling back to the password, or the test would prove nothing.
      const only = method === 'foreman' || method === 'own' ? ['-o', 'PreferredAuthentications=publickey'] : [];
      const child = spawn(base.bin, [...base.args, ...only, '-o', 'ControlMaster=no', '-o', 'ControlPath=none', ...hostArgs(this.machine.host, this.machine.user), 'true'], {
        env: base.env,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      child.stderr!.on('data', (d) => (err += d));
      const timer = setTimeout(() => child.kill('SIGTERM'), 30_000);
      child.on('error', (e) => (err += e.message));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return done(null);
        const last = err.trim().split('\n').filter((l) => !/^Warning: Permanently added/.test(l)).pop() ?? '';
        done(/Permission denied/i.test(last) ? `la máquina no deja entrar como «${this.who()}» con ${authLabel(method, key)}` : last || `ssh terminó con código ${code}`);
      });
    });
  }

  /**
   * «Probar y usar»: tries the new way in apart from the open connection; only if it gets in is it
   * kept, for the next connection (with tmux the session goes on where it was). If it doesn't,
   * nothing changes.
   */
  async setAccess(input: { method?: unknown; key?: unknown; passphrase?: unknown; remember?: unknown }, store: MachineStore) {
    const method = String(input.method ?? '') as AuthMethod;
    if (!AUTH_METHODS.includes(method)) throw new BusError(`el acceso tiene que ser ${AUTH_METHODS.join(', ')}`);
    let key: string | null = null;
    let passphrase: string | null = null;
    if (method === 'password' && !this.password()) throw new BusError('no hay contraseña guardada: escríbela primero en la consola, cuando la pida');
    if (method === 'foreman') {
      if (!this.keyPath()) throw new BusError('Foreman aún no tiene clave para esta máquina: instálala primero («Crear e instalar la clave de Foreman»)');
    }
    if (method === 'own') {
      const k = this.ownKey(input.key);
      key = k.path;
      if (k.encrypted) {
        passphrase = typeof input.passphrase === 'string' && input.passphrase ? input.passphrase : this.machine.authKey === key ? this.passphrase() : null;
        if (!passphrase) throw new BusError(`${k.name} tiene frase de paso: escríbela`);
      }
    }
    const failed = await this.tryAuth(method, key, passphrase);
    if (failed) throw new BusError(`No ha cambiado nada: ${failed}.`);
    store.setAuth(this.machine.id, method, key);
    this.machine = store.get(this.machine.id);
    // The passphrase that worked: saved («Recordar») or for this run of Foreman.
    if (method === 'own' && passphrase) {
      if (input.remember) writeSecret(this.config, this.machine.id, { ...this.secret(), passphrase });
      else {
        const { passphrase: _, ...rest } = this.secret();
        writeSecret(this.config, this.machine.id, rest);
        this.sessionPassphrase = passphrase;
      }
    } else if (method !== 'own' && this.secret().passphrase) {
      const { passphrase: _, ...rest } = this.secret();
      writeSecret(this.config, this.machine.id, rest);
    }
    this.note(`acceso: desde la próxima conexión entra con ${authLabel(method, key)} (probado)`);
    this.onChange();
  }

  /** Adds a public key to the machine's authorized_keys (Foreman's, made if needed, or one of the person's). Changes nothing else. */
  async installKey(which: unknown = 'foreman'): Promise<void> {
    if (this.state !== 'on') throw new BusError('conecta antes con la máquina');
    const pubFile = which === 'foreman' ? `${this.foremanKey()}.pub` : `${this.ownKey(which).path}.pub`;
    const pub = readFileSync(pubFile, 'utf8').trim();
    const r = await this.exec(
      `mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh" && touch "$HOME/.ssh/authorized_keys" && chmod 600 "$HOME/.ssh/authorized_keys" && (grep -qxF ${shellQuote(pub)} "$HOME/.ssh/authorized_keys" || echo ${shellQuote(pub)} >> "$HOME/.ssh/authorized_keys")`,
    );
    if (r.code !== 0) throw new BusError(`no he podido instalarla: ${r.stderr.trim() || `código ${r.code}`}`);
    this.note(`clave ${which === 'foreman' ? 'de Foreman' : basename(String(which))} añadida a ~/.ssh/authorized_keys de la máquina`);
    this.onChange();
  }

  /** Takes Foreman's key out of the machine and forgets it. Only when it isn't the way in. */
  async removeForemanKey(): Promise<void> {
    const key = this.keyPath();
    if (!key) throw new BusError('Foreman no tiene clave para esta máquina');
    if (this.authMethod() === 'foreman') throw new BusError('ahora entra con ella: cambia antes a otro acceso');
    if (this.state !== 'on') throw new BusError('conecta antes con la máquina');
    const pub = readFileSync(`${key}.pub`, 'utf8').trim();
    const r = await this.exec(
      `f="$HOME/.ssh/authorized_keys"; [ -f "$f" ] || exit 0; { grep -vxF ${shellQuote(pub)} "$f" || true; } > "$f.foreman-tmp" && cat "$f.foreman-tmp" > "$f"; rm -f "$f.foreman-tmp"`,
    );
    if (r.code !== 0) throw new BusError(`no he podido quitarla: ${r.stderr.trim() || `código ${r.code}`}`);
    const { key: _, ...rest } = this.secret();
    writeSecret(this.config, this.machine.id, rest);
    rmSync(key, { force: true });
    rmSync(`${key}.pub`, { force: true });
    this.note('clave de Foreman quitada de la máquina y olvidada');
    this.onChange();
  }
}

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function installTmuxScript(): string {
  return (
    'if command -v apt-get >/dev/null; then P="apt-get install -y tmux"; elif command -v dnf >/dev/null; then P="dnf install -y tmux"; ' +
    'elif command -v yum >/dev/null; then P="yum install -y tmux"; elif command -v apk >/dev/null; then P="apk add tmux"; else P=""; fi; ' +
    'if [ -z "$P" ]; then echo "No sé instalar tmux en esta máquina"; elif [ "$(id -u)" = 0 ]; then $P; else sudo $P; fi'
  );
}

// ── All of a project's machines, in `serve` ────────────────────────────────────────────────────

export type MachineView = Omit<Machine, 'role' | 'readOnly'> & { session: SessionView };

/** How long an approved command may run before the ticket hears «still running». */
const APPROVED_TIMEOUT_MS = 30 * 60_000;

/**
 * The sessions of a project's machines, and the queue the operators fill: `serve` does each
 * command in its machine's session and writes the result back for the MCP server waiting on it.
 */
export class Machines {
  store: MachineStore;
  private bus: Bus;
  private config: Config;
  private onChange: () => void;
  private sessions = new Map<string, MachineSession>();
  private working = new Set<number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(bus: Bus, config: Config, onChange: () => void) {
    this.bus = bus;
    this.config = config;
    this.onChange = onChange;
    this.store = new MachineStore(bus);
  }

  /** On start: what a stop left half-way, the sessions that open by themselves, and the queue. */
  start(connect: boolean) {
    for (const c of this.store.abandonRunning())
      if (c.ticketId && c.kind === 'run' && c.status === 'running') {
        try {
          const t = this.bus.ticket(c.ticketId);
          if (t.awaiting === 'machine') this.bus.machineCommandDone(t.id, `Foreman se reinició mientras se ejecutaba el comando aprobado:\n\n    ${c.input.command}\n\nNo se sabe cómo acabó: míralo con terminal_read.`);
        } catch {}
      }
    // Tickets that waited for the console when Foreman stopped: the console starts with the operator again.
    for (const t of this.bus.tickets({ status: 'doing' }))
      if (t.awaiting === 'machine' && this.bus.config.agents.find((a) => a.id === t.owner)?.machine) {
        const pending = this.bus.db.prepare("SELECT 1 FROM machine_commands WHERE ticket_id = ? AND status IN ('pending', 'approved', 'queued', 'running')").get(t.id);
        if (!pending)
          try {
            this.bus.machineCommandDone(t.id, 'Foreman se ha reiniciado: la consola vuelve a ser tuya. Sigue con lo que ibas a hacer (mira antes terminal_read).');
          } catch {}
      }
    if (connect) this.autoconnect();
    this.timer = setInterval(() => this.pump(), 300);
  }

  /** The machines that open by themselves (when Foreman starts with its dispatcher). */
  autoconnect() {
    for (const m of this.store.list()) if (m.autostart) this.session(m.id).connect();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    for (const s of this.sessions.values()) s.disconnect();
  }

  /**
   * Takes a machine out of this project: closes this project's tmux session on it when asked (if it
   * is connected: otherwise it says so), then the connection, then the assignment. The machine stays
   * in Foreman for other projects.
   */
  async unassign(id: string, closeTmux: boolean): Promise<{ tmuxClosed: boolean | null }> {
    const s = this.session(id);
    let tmuxClosed: boolean | null = null;
    if (closeTmux && s.machine.tmux) {
      if (s.state === 'on') tmuxClosed = (await s.exec(`tmux kill-session -t '=${s.tmuxName}'`, 15_000)).code === 0;
      else tmuxClosed = false;
    }
    s.disconnect();
    this.sessions.delete(id);
    this.store.remove(this.config, id);
    this.refresh();
    return { tmuxClosed };
  }

  /** «Desconectar de todo» and «Bloquear» at the root: this project's connection to it, if it has one. Stays assigned. */
  disconnect(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    const was = s.state !== 'off';
    s.disconnect();
    return was;
  }

  session(id: string): MachineSession {
    const m = this.store.get(id);
    let s = this.sessions.get(id);
    if (!s) {
      this.sessions.set(id, (s = new MachineSession(m, this.config, this.onChange)));
      s.onGivenBack = (ids) => {
        for (const t of ids)
          try {
            this.bus.machineCommandDone(t, `La persona te ha devuelto la consola de ${s!.machine.name}: sigue con lo que ibas a hacer (mira antes terminal_read, por si dejó algo distinto).`);
          } catch {}
      };
    }
    s.machine = m;
    return s;
  }

  /** After a machine is saved or taken out. */
  refresh() {
    const ids = new Set(this.store.list().map((m) => m.id));
    for (const [id, s] of this.sessions)
      if (!ids.has(id)) {
        s.disconnect();
        this.sessions.delete(id);
      } else s.machine = this.store.get(id);
    this.onChange();
  }

  views(): MachineView[] {
    return this.store.list().map(({ role: _r, readOnly: _o, ...m }) => {
      const waiting = Number(this.bus.db.prepare("SELECT COUNT(*) AS n FROM machine_commands WHERE machine = ? AND status = 'approved'").get(m.id)?.n ?? 0);
      const s = this.sessions.get(m.id);
      const view: SessionView = s?.view(waiting) ?? {
        state: 'off', detail: null, control: 'agent', busy: null, tmux: null, waiting,
        hasPassword: !!readSecret(this.config, m.id).password, hasKey: !!readSecret(this.config, m.id).key, hostKeys: null, user: m.user, wanted: null,
        access: authLabel(m.authMethod ?? (readSecret(this.config, m.id).key ? 'foreman' : 'default'), m.authKey),
        locked: !!m.locked,
      };
      return { ...m, session: view };
    });
  }

  /** Commands going now, for a restart that waits. */
  busy(): number {
    return [...this.sessions.values()].filter((s) => s.busy).length;
  }

  private pump() {
    for (const c of this.store.due()) {
      if (this.working.has(c.id)) continue;
      let s: MachineSession;
      try {
        s = this.session(c.machine);
      } catch {
        this.store.finish(c.id, { status: 'failed', error: 'la máquina ya no existe' });
        continue;
      }
      // An approved command waits for the keyboard and for the operator's last one to finish.
      if (c.status === 'approved' && s.state === 'on' && s.control === 'human' && c.ticketId) s.want(c.ticketId, 'approved');
      if (c.status === 'approved' && (s.state !== 'on' || s.control !== 'agent' || s.busy)) continue;
      this.working.add(c.id);
      this.store.start(c.id);
      this.onChange();
      this.handle(c, s).finally(() => {
        this.working.delete(c.id);
        this.onChange();
      });
    }
  }

  /** A file of the repo to send: inside it for real (links followed), and not Foreman's or git's. */
  private uploadable(path: string): string {
    const root = realpathSync(this.config.root);
    let full: string;
    try {
      full = realpathSync(resolve(this.config.root, String(path ?? '')));
    } catch {
      throw new BusError(`no existe el fichero ${path}`);
    }
    const rel = relative(root, full);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new BusError('la ruta local tiene que estar dentro del repo');
    if (/^(\.git|\.foreman|\.agent-bus)(\/|$)/.test(rel)) throw new BusError('eso no se sube: es de git o de Foreman');
    return full;
  }

  /** Where a download lands: always under .foreman/descargas/<machine>/, so it can't overwrite code or config. */
  private downloadTarget(machine: string, path: string): string {
    const name = String(path ?? '').replace(/^[/\\]+/, '');
    if (!name || name.split(/[/\\]/).includes('..')) throw new BusError('el destino es un nombre dentro de .foreman/descargas, sin «..»');
    const base = resolve(dirname(this.config.db), 'descargas', machine);
    const full = resolve(base, name);
    if (!full.startsWith(base + '/')) throw new BusError('el destino tiene que quedar dentro de .foreman/descargas');
    mkdirSync(dirname(full), { recursive: true });
    if (realpathSync(dirname(full)) !== dirname(full)) throw new BusError('el destino no puede pasar por un enlace');
    return full;
  }

  private async handle(c: MachineCommand, s: MachineSession) {
    const fail = (e: unknown) => this.store.finish(c.id, { status: 'failed', error: e instanceof BusError ? e.message : `error interno: ${(e as Error).message}` });
    try {
      const m = s.machine;
      if (c.kind === 'status') {
        const v = s.view();
        const cwd = v.state === 'on' ? await s.cwd() : null;
        const lines = [
          `Máquina: ${m.name} (${address(m)}) · modo ${MODE_LABEL[m.mode]}`,
          `Conexión: ${STATE_TEXT[v.state]}${v.detail ? ` (${v.detail})` : ''}${v.tmux === false ? ' · sin tmux' : v.tmux ? ' · en tmux' : ''}`,
          `Teclado: ${v.control === 'human' ? 'lo tiene la persona' : 'tuyo'}`,
          v.busy ? `En marcha: ${v.busy.command} (desde ${v.busy.startedAt})` : 'Nada en marcha.',
          cwd ? `Carpeta: ${cwd}` : '',
          `Contraseña guardada: ${v.hasPassword ? 'sí (Foreman la escribe por ti)' : 'no'}`,
        ];
        return this.store.finish(c.id, { status: 'done', output: lines.filter(Boolean).join('\n') });
      }
      if (c.kind === 'read') return this.store.finish(c.id, { status: 'done', output: await s.read(Number(c.input.lines) || 60) });
      if (c.kind === 'query') {
        // Built here, from the catalog as it is now: what reaches serve is what counts.
        if (!m.advisorsLook) throw new BusError(`la persona no deja a los consejeros consultar «${m.name}»`);
        const command = probeCommand(m, String(c.input.probe ?? ''), c.input.target, c.input.lines);
        const r = await s.query(command);
        return this.store.finish(c.id, { status: 'done', output: `Código de salida: ${r.exitCode ?? '?'}\n${r.output || '(no escribió nada)'}`, exitCode: r.exitCode });
      }
      // The person has the keyboard: the ticket waits for it, and she hears that it's needed.
      if ((c.kind === 'run' || c.kind === 'send') && s.state === 'on' && s.control === 'human' && c.status !== 'approved') {
        if (c.ticketId) {
          this.bus.awaitConsole(c.ticketId, m.name);
          s.want(c.ticketId, 'console');
        }
        throw new BusError(
          'la persona está usando la consola. Foreman le ha avisado de que la necesitas y tu ticket queda esperando: termina tu turno ahora, sin check_back. Cuando te la devuelva, te despierta aquí mismo.',
        );
      }
      if (c.kind === 'send') {
        await s.send(c.input, m.mode);
        await new Promise((r) => setTimeout(r, 800));
        return this.store.finish(c.id, { status: 'done', output: await s.read(30) });
      }
      if (c.kind === 'upload' || c.kind === 'download') {
        const output =
          c.kind === 'upload'
            ? await s.upload(this.uploadable(c.input.local), String(c.input.remote))
            : await s.download(String(c.input.remote), this.downloadTarget(m.id, c.input.local));
        this.store.finish(c.id, { status: 'done', output });
        // Approved by the person: the operator hears it on its ticket.
        if (c.status === 'approved' && c.ticketId && this.bus.ticket(c.ticketId).awaiting === 'machine') this.bus.machineCommandDone(c.ticketId, `La persona aprobó y Foreman hizo: ${output}`);
        return;
      }
      // run
      // Approved by the person: nobody waits on the tool, the ticket hears when it ends.
      const approved = c.status === 'approved';
      const timeout = approved ? APPROVED_TIMEOUT_MS : Math.min(600, Math.max(5, Number(c.input.timeout) || 120)) * 1000;
      const r = await s.run(c.id, String(c.input.command), timeout, approved || m.mode === 'free');
      const text = (x: { output: string; exitCode: number | null; done: boolean }) =>
        x.done ? `Código de salida: ${x.exitCode ?? '?'}\n${x.output || '(no escribió nada)'}` : `Sigue en marcha.\n${x.output}`;
      this.store.finish(c.id, { status: 'done', output: (r.note ? `${r.note}\n\n` : '') + text(r), exitCode: r.exitCode, error: r.done ? null : 'running' });
      const tell = (x: { output: string; exitCode: number | null; done: boolean }) => {
        if (!c.ticketId || !approved) return;
        try {
          const t = this.bus.ticket(c.ticketId);
          if (t.awaiting === 'machine') this.bus.machineCommandDone(t.id, `La persona aprobó y Foreman ejecutó en ${m.name}:\n\n    ${c.input.command}\n\n${text(x)}`);
        } catch {}
      };
      if (r.done) return tell(r);
      // Still going: keep watching it, and record how it ended.
      const end = await s.follow(c.id);
      this.store.finish(c.id, { status: 'done', output: text(end), exitCode: end.exitCode });
      tell(end);
    } catch (e) {
      fail(e);
      if (c.ticketId && c.status === 'approved')
        try {
          if (this.bus.ticket(c.ticketId).awaiting === 'machine')
            this.bus.machineCommandDone(c.ticketId, `No se pudo hacer lo aprobado (${c.input.command ?? `${c.kind} ${c.input.local} ${c.input.remote}`}): ${e instanceof BusError ? e.message : (e as Error).message}`);
        } catch {}
    }
  }
}

/**
 * What the other agents of a project with machines can't do: ssh by themselves, or read the
 * secrets. A brake against slips, not a wall (see specs/operadores-ssh.md §7).
 */
export function sshBans(): string[] {
  const root = secretsRoot();
  // ~/.ssh too: the person's own keys (one may open the machines) are no agent's business.
  const ssh = join(homedir(), '.ssh');
  return [
    'Bash(ssh:*)', 'Bash(scp:*)', 'Bash(sftp:*)', 'Bash(rsync:*)', 'Bash(mosh:*)', 'Bash(ssh-add:*)', 'Bash(ssh-agent:*)', 'Bash(ssh-keygen:*)', 'Bash(ssh-copy-id:*)',
    `Read(/${root}/**)`, `Edit(/${root}/**)`, `Read(/${ssh}/**)`, `Edit(/${ssh}/**)`,
  ];
}

/** The tools an operator's run gets: Foreman's, and reading the repo. Nothing local that runs or writes, and no web. */
/**
 * An operator has its machine (secrets included) in front of it: with the web too, a page could
 * talk it into sending one out. So no web: what it needs to look up, it asks for with a ticket.
 */
export const OPERATOR_TOOLS = ['Read', 'Glob', 'Grep', 'TodoWrite'];
export const OPERATOR_BANS = ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebSearch', 'WebFetch'];
