import { spawn } from 'node:child_process';
import type { Config } from './config.ts';

/**
 * Checks (specs/comprobaciones.md): commands the project declares in its foreman.json that Foreman
 * itself runs when an agent closes a ticket as done after changing files. The ticket only closes
 * when they all pass, and what they printed stays in the close-out as evidence: «done» is no
 * longer only the agent's word.
 */
export type Check = {
  name: string;
  /** Shell command, run with bash from the project root (or `cwd`). Exit 0 passes. */
  run: string;
  /** Relative to the project root. */
  cwd?: string;
  /** Seconds before it counts as failed. */
  timeout: number;
  /** Only when the ticket's owner is one of these. Missing: everyone. */
  agents?: string[];
  /** Only when a touched file starts with one of these (repo paths). Missing: any change. */
  paths?: string[];
};

/** One check as it ran, kept in the close-out. */
export type CheckResult = { name: string; ok: boolean; ms: number; output: string };

export const CHECK_DEFAULT_TIMEOUT = 300;
export const CHECK_MAX_TIMEOUT = 3600;
/** What a check's output keeps: the end, where the verdict usually is. */
export const CHECK_OUTPUT_CHARS = 3000;

/** Checks `checks` in a foreman.json. */
export function parseChecks(raw: unknown): Check[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('checks: tiene que ser una lista de { name, run, timeout?, agents?, paths?, cwd? }');
  const names = new Set<string>();
  return raw.map((c: any, i: number) => {
    const where = `checks[${i}]`;
    if (!c || typeof c !== 'object') throw new Error(`${where}: tiene que ser un objeto`);
    if (typeof c.name !== 'string' || !c.name.trim()) throw new Error(`${where}: falta «name»`);
    if (names.has(c.name.trim())) throw new Error(`${where}: ya hay una comprobación «${c.name.trim()}»`);
    names.add(c.name.trim());
    if (typeof c.run !== 'string' || !c.run.trim()) throw new Error(`${where}: falta «run», el comando`);
    const timeout = c.timeout === undefined ? CHECK_DEFAULT_TIMEOUT : Number(c.timeout);
    if (!Number.isFinite(timeout) || timeout < 5 || timeout > CHECK_MAX_TIMEOUT) throw new Error(`${where}.timeout: segundos, de 5 a ${CHECK_MAX_TIMEOUT}`);
    const strings = (k: string) => {
      if (c[k] === undefined) return undefined;
      if (!Array.isArray(c[k]) || !c[k].every((x: unknown) => typeof x === 'string' && x.trim())) throw new Error(`${where}.${k}: una lista de textos`);
      return c[k].map((x: string) => x.trim());
    };
    if (c.cwd !== undefined && (typeof c.cwd !== 'string' || c.cwd.split('/').includes('..'))) throw new Error(`${where}.cwd: una carpeta del proyecto, sin «..»`);
    return {
      name: c.name.trim(),
      run: c.run.trim(),
      timeout,
      ...(c.cwd ? { cwd: c.cwd } : {}),
      ...(strings('agents') ? { agents: strings('agents') } : {}),
      ...(strings('paths') ? { paths: strings('paths') } : {}),
    };
  });
}

/** A touched file as a repo path: relative to the root, without «./». */
function repoPath(config: Config, file: string): string {
  const f = file.trim().replace(/\\/g, '/');
  const root = config.root.replace(/\\/g, '/').replace(/\/$/, '') + '/';
  return (f.startsWith(root) ? f.slice(root.length) : f).replace(/^\.\//, '');
}

/** The checks a close-out has to pass: none without touched files. */
export function checksFor(config: Config, agent: string, files: string[]): Check[] {
  const touched = files.map((f) => repoPath(config, f)).filter(Boolean);
  if (!touched.length) return [];
  return config.checks.filter(
    (c) =>
      (!c.agents || c.agents.includes(agent)) &&
      (!c.paths || touched.some((f) => c.paths!.some((p) => f.startsWith(p.replace(/^\.\//, '').replace(/\*+$/, ''))))),
  );
}

/** Runs one check, never throwing: a crash or a timeout is a failure with its reason. */
export function runCheck(config: Config, check: Check): Promise<CheckResult> {
  const started = Date.now();
  return new Promise((done) => {
    let out = '';
    const keep = (b: Buffer) => {
      out = (out + b.toString('utf8')).slice(-CHECK_OUTPUT_CHARS * 4);
    };
    const child = spawn('bash', ['-c', check.run], {
      cwd: check.cwd ? `${config.root}/${check.cwd}` : config.root,
      env: { ...process.env, FOREMAN_CHECK: check.name, CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, check.timeout * 1000);
    const finish = (ok: boolean, extra = '') => {
      clearTimeout(timer);
      const text = (out.trim() + extra).trim();
      done({ name: check.name, ok, ms: Date.now() - started, output: text.length > CHECK_OUTPUT_CHARS ? `…${text.slice(-CHECK_OUTPUT_CHARS)}` : text });
    };
    child.on('error', (e) => finish(false, `\n${e.message}`));
    child.on('close', (code) => finish(!timedOut && code === 0, timedOut ? `\n(cortada a los ${check.timeout} s)` : code ? `\n(salió con ${code})` : ''));
  });
}

/**
 * How long all the checks of one close may take together. The agent waits for them in silence, and
 * the dispatcher cuts a run that says nothing for stallMinutes: they have to fit well inside.
 */
export function checksBudget(config: Config): number {
  return Math.max(30, config.limits.stallMinutes * 60 - 60);
}

/**
 * Runs them one after another (they share the repo), stopping at nothing: the agent sees them all.
 * Each gets its own timeout or what is left of the budget, whichever is less.
 */
export async function runChecks(config: Config, checks: Check[]): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const until = Date.now() + checksBudget(config) * 1000;
  for (const c of checks) {
    const left = Math.floor((until - Date.now()) / 1000);
    if (left < 5) {
      out.push({ name: c.name, ok: false, ms: 0, output: `No se ha pasado: las comprobaciones de un cierre tienen ${checksBudget(config)} s entre todas (limits.stallMinutes) y ya se habían gastado.` });
      continue;
    }
    out.push(await runCheck(config, { ...c, timeout: Math.min(c.timeout, left) }));
  }
  return out;
}

const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/** The results in one line each, for the close-out and the panel. */
export function checksLine(results: CheckResult[]): string {
  return results.map((r) => `${r.ok ? '✓' : '✗'} ${r.name} (${seconds(r.ms)})`).join(' · ');
}

/** What the agent reads when its close is refused. */
export function checksRefusal(results: CheckResult[]): string {
  const failed = results.filter((r) => !r.ok);
  return [
    `No cierro el ticket: ${failed.length === 1 ? 'falla la comprobación' : 'fallan las comprobaciones'} ${failed.map((r) => `«${r.name}»`).join(' y ')} del proyecto. ${checksLine(results)}`,
    ...failed.map((r) => `── ${r.name} ──\n${r.output || '(sin salida)'}`),
    'Arréglalo y vuelve a llamar a complete: Foreman las pasa otra vez. Si no se puede arreglar en este ticket, ciérralo con outcome "failed" contando qué falla.',
  ].join('\n\n');
}
