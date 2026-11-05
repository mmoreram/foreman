import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { BusError } from './bus.ts';

/**
 * Buttons on the panel's top bar that run one command on the person's machine: reload the local
 * server, rebuild the index, clear a cache. A planner proposes them (set_button); the person sees
 * the exact command and approves it before it can be pressed, and a changed command needs
 * approving again. Pressing it runs the command in the serve process, never from an agent run.
 */

export type ButtonRun = {
  startedAt: string;
  finishedAt: string | null;
  /** null while running, or if it was killed. */
  exitCode: number | null;
  ok: boolean | null;
  timedOut: boolean;
  /** The end of what it wrote (stdout and stderr together). */
  output: string;
};

export type PanelButton = {
  /** What the agent calls it by: lowercase, digits and «-». */
  id: string;
  /** What's written on the button. */
  label: string;
  /** What it is for, in a sentence: the person reads it before approving and on hover. */
  help: string;
  /** Run with sh -c. */
  command: string;
  /** Folder it runs in, relative to the project's root. */
  cwd: string;
  /** Ask «¿Seguro?» before running. */
  confirm: boolean;
  timeoutSeconds: number;
  status: 'proposed' | 'approved';
  by: string;
  at: string;
  approvedAt: string | null;
  lastRun: ButtonRun | null;
};

export const BUTTON_LIMITS = { buttons: 6, label: 24, help: 300, command: 2000, timeoutSeconds: 1800, defaultTimeoutSeconds: 120, output: 8000 };

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Checks what a planner sends; `old` is the button with that id, if there is one. */
export function normalizeButton(raw: Record<string, unknown>, root: string, by: string, old: PanelButton | null, now = new Date().toISOString()): PanelButton {
  const id = text(raw.id);
  if (!/^[a-z][a-z0-9-]{0,29}$/.test(id)) throw new BusError('«id» en minúsculas, cifras y «-», empezando por letra (por ejemplo «recargar-servidor»)');
  const pick = (key: string, fallback: string) => (raw[key] === undefined ? fallback : text(raw[key]));
  const label = pick('label', old?.label ?? '');
  if (!label) throw new BusError('falta «label», lo que pone el botón');
  if (label.length > BUTTON_LIMITS.label) throw new BusError(`«label» como mucho ${BUTTON_LIMITS.label} caracteres: es un botón de la barra`);
  const help = pick('help', old?.help ?? '');
  if (!help) throw new BusError('falta «help»: qué hace, en una frase, para que la persona sepa qué aprueba');
  if (help.length > BUTTON_LIMITS.help) throw new BusError(`«help» como mucho ${BUTTON_LIMITS.help} caracteres`);
  const command = raw.command === undefined ? (old?.command ?? '') : typeof raw.command === 'string' ? raw.command.trim() : '';
  if (!command) throw new BusError('falta «command», lo que ejecuta');
  if (command.length > BUTTON_LIMITS.command) throw new BusError(`«command» como mucho ${BUTTON_LIMITS.command} caracteres: si es más largo, ponlo en un script del repo y llama a ese script`);
  const cwd = pick('cwd', old?.cwd ?? '.') || '.';
  const dir = resolve(root, cwd);
  const rel = relative(root, dir);
  if (isAbsolute(cwd) || rel.startsWith('..')) throw new BusError('«cwd» tiene que ser una carpeta dentro del proyecto, relativa a su raíz');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new BusError(`«cwd»: no existe la carpeta ${cwd}`);
  const confirm = raw.confirm === undefined ? (old?.confirm ?? false) : raw.confirm === true;
  const t = raw.timeout_seconds === undefined ? (old?.timeoutSeconds ?? BUTTON_LIMITS.defaultTimeoutSeconds) : Number(raw.timeout_seconds);
  if (!Number.isInteger(t) || t < 1 || t > BUTTON_LIMITS.timeoutSeconds) throw new BusError(`«timeout_seconds» entre 1 y ${BUTTON_LIMITS.timeoutSeconds}`);
  const out: PanelButton = { id, label, help, command, cwd: rel || '.', confirm, timeoutSeconds: t, status: 'proposed', by, at: now, approvedAt: null, lastRun: old?.lastRun ?? null };
  // What runs, and where, is what the person approved: changing either needs approving again.
  if (old?.status === 'approved' && old.command === out.command && old.cwd === out.cwd) Object.assign(out, { status: 'approved', approvedAt: old.approvedAt });
  return out;
}

/**
 * Runs a button's command. It ends when the command exits, even if it left something running in
 * the background that still holds its output (a server it restarted): that is what «reload» does.
 */
export function runButton(button: PanelButton, root: string, done: (run: ButtonRun) => void): ButtonRun {
  const run: ButtonRun = { startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, ok: null, timedOut: false, output: '' };
  let output = '';
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString('utf8')).slice(-BUTTON_LIMITS.output);
  };
  let child;
  try {
    child = spawn('sh', ['-c', button.command], { cwd: resolve(root, button.cwd), detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FOREMAN_BUTTON: button.id } });
  } catch (e) {
    const failed = { ...run, finishedAt: new Date().toISOString(), ok: false, output: (e as Error).message };
    done(failed);
    return failed;
  }
  child.stdout!.on('data', keep);
  child.stderr!.on('data', keep);
  let finished = false;
  const finish = (code: number | null, error?: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    // Let what's already in the pipes arrive, then let go of them.
    setTimeout(() => {
      child.stdout!.destroy();
      child.stderr!.destroy();
      if (error) output = `${output}${output && !output.endsWith('\n') ? '\n' : ''}${error}`;
      done({ ...run, finishedAt: new Date().toISOString(), exitCode: code, ok: code === 0 && !run.timedOut, output: output.slice(-BUTTON_LIMITS.output) });
    }, 100);
  };
  const timer = setTimeout(() => {
    run.timedOut = true;
    try {
      process.kill(-child.pid!, 'SIGTERM');
    } catch {}
    finish(null, `Foreman lo paró: pasó de ${button.timeoutSeconds} s.`);
  }, button.timeoutSeconds * 1000);
  child.on('error', (e) => finish(null, e.message));
  child.on('exit', (code) => finish(code));
  return run;
}
