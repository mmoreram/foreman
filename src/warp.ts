import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { fromEnv } from './config.ts';

/**
 * Cloudflare WARP on this computer (specs/warp.md), up only while a machine that needs it is
 * connected. Its service (warp-svc) takes a lot of memory even disconnected, so when no machine
 * needs it Foreman disconnects it and stops the service. It never cuts a WARP the person connected
 * herself: one that was already connected when a machine asked for it, or that she connected since,
 * stays as it is. Starting and stopping the service needs root: a sudoers rule for exactly those two
 * commands, which she adds once (Foreman only uses `sudo -n`, never asks for a password).
 */

export type WarpView = {
  installed: boolean;
  /** The service runs (null: unknown). */
  service: boolean | null;
  connected: boolean | null;
  /** Foreman connected it (and so disconnects it when no machine needs it). */
  ours: boolean;
  /** The machines that need it now. */
  users: string[];
  /** Whether the sudoers rule lets Foreman start and stop the service. */
  canManage: boolean | null;
  /** The command that adds that rule. */
  setup: string;
  error: string | null;
  checkedAt: string | null;
};

export class WarpError extends Error {}

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const cliCmd = () => words(fromEnv('WARP_CLI') ?? 'warp-cli');
const systemctlBin = () => fromEnv('WARP_SYSTEMCTL') ?? '/usr/bin/systemctl';
const sudoCmd = () => words(fromEnv('WARP_SUDO') ?? 'sudo');
const unit = () => fromEnv('WARP_SERVICE') ?? 'warp-svc';

function run(cmd: string[], timeout = 20_000): Promise<{ code: number | null; out: string; missing: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    let missing = false;
    const child = spawn(cmd[0], cmd.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') missing = true;
      out += e.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), missing });
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Warp {
  private users = new Map<string, string>();
  private ours = false;
  private chain: Promise<unknown> = Promise.resolve();
  private downTimer: NodeJS.Timeout | null = null;
  private last: Omit<WarpView, 'users' | 'ours' | 'setup'> = { installed: true, service: null, connected: null, canManage: null, error: null, checkedAt: null };
  onChange: () => void = () => {};

  /** How long it waits, once no machine needs it, before taking it down (a reconnection soon after reuses it). */
  graceMs = Number(fromEnv('WARP_GRACE_MS') ?? 2 * 60_000);

  /** The command that lets Foreman start and stop the service, without a password and nothing else. */
  setupCommand(): string {
    const rule = `${userInfo().username} ALL=(root) NOPASSWD: ${systemctlBin()} start ${unit()}, ${systemctlBin()} stop ${unit()}`;
    return `echo '${rule}' | sudo tee /etc/sudoers.d/foreman-warp && sudo chmod 440 /etc/sudoers.d/foreman-warp`;
  }

  view(): WarpView {
    return { ...this.last, users: [...new Set(this.users.values())], ours: this.ours, setup: this.setupCommand() };
  }

  /** One at a time: bringing it up and taking it down never cross. */
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.catch(() => {});
    return next;
  }

  private async cli(...args: string[]) {
    return run([...cliCmd(), '--accept-tos', ...args]);
  }

  private async serviceActive(): Promise<boolean> {
    const r = await run([systemctlBin(), 'is-active', unit()]);
    return r.code === 0 && /^active/m.test(r.out);
  }

  /** Connected, disconnected, or null when the service doesn't answer. */
  private async status(): Promise<boolean | null> {
    const r = await this.cli('status');
    if (r.missing) {
      this.last.installed = false;
      return null;
    }
    this.last.installed = true;
    if (/Status update:\s*Connected/i.test(r.out)) return true;
    if (/Status update:\s*(Disconnected|Connecting|Unable)/i.test(r.out)) return false;
    return null;
  }

  private async service(action: 'start' | 'stop'): Promise<void> {
    const r = await run([...sudoCmd(), '-n', systemctlBin(), action, unit()], 60_000);
    if (r.code === 0) return void (this.last.canManage = true);
    if (/password is required|a password|no tty|not allowed|may not run/i.test(r.out)) {
      this.last.canManage = false;
      throw new WarpError(`Foreman no tiene permiso para ${action === 'start' ? 'arrancar' : 'parar'} el servicio de WARP. Añádelo una vez, en una terminal: ${this.setupCommand()}`);
    }
    throw new WarpError(`no se ha podido ${action === 'start' ? 'arrancar' : 'parar'} el servicio de WARP: ${r.out.split('\n').pop() || `código ${r.code}`}`);
  }

  private stamp(error: string | null) {
    this.last.error = error;
    this.last.checkedAt = new Date().toISOString();
    this.onChange();
  }

  /** Reads how it is now (for the panel): never changes anything. */
  async refresh(): Promise<WarpView> {
    await this.serial(async () => {
      this.last.service = await this.serviceActive();
      this.last.connected = this.last.service ? await this.status() : (await this.status(), false);
      if (this.last.canManage === null && this.last.installed) {
        const r = await run([...sudoCmd(), '-n', '-l', systemctlBin(), 'stop', unit()]);
        this.last.canManage = r.code === 0;
      }
      this.stamp(this.last.error);
    });
    return this.view();
  }

  /** A machine (`key`, named `label`) needs it: up and connected when this resolves, or WarpError. */
  need(key: string, label: string): Promise<void> {
    this.users.set(key, label);
    if (this.downTimer) clearTimeout(this.downTimer), (this.downTimer = null);
    return this.serial(async () => {
      try {
        let running = await this.serviceActive();
        const before = running ? await this.status() : null;
        if (!this.last.installed) throw new WarpError('Cloudflare WARP no está instalado en este ordenador (no encuentro warp-cli)');
        if (before === true) {
          this.last.service = true;
          this.last.connected = true;
          return this.stamp(null);
        }
        if (!running) {
          await this.service('start');
          running = true;
          this.ours = true;
        }
        // The service answers a moment after it starts.
        let state: boolean | null = null;
        for (let i = 0; i < 40 && (state = await this.status()) === null; i++) await sleep(500);
        if (state === null) throw new WarpError('el servicio de WARP no contesta');
        if (!state) {
          const r = await this.cli('connect');
          if (r.code !== 0) throw new WarpError(`warp-cli connect: ${r.out.split('\n').pop() || `código ${r.code}`}`);
          this.ours = true;
          for (let i = 0; i < 60 && !(state = await this.status()); i++) await sleep(500);
          if (!state) throw new WarpError('WARP no termina de conectarse (mira si te pide iniciar sesión en Cloudflare Zero Trust)');
        }
        this.last.service = true;
        this.last.connected = true;
        this.stamp(null);
      } catch (e) {
        this.users.delete(key);
        this.stamp((e as Error).message);
        if (!this.users.size) this.scheduleDown();
        throw e instanceof WarpError ? e : new WarpError((e as Error).message);
      }
    });
  }

  /** That machine no longer needs it: down after a while if no other one does. */
  release(key: string) {
    if (!this.users.delete(key)) return;
    this.onChange();
    if (!this.users.size) this.scheduleDown();
  }

  /** At start: if no machine has asked for it by then, it goes down (as the person isn't using it). */
  settle(delayMs: number) {
    setTimeout(() => {
      if (!this.users.size && !this.downTimer) void this.down().catch(() => {});
    }, delayMs).unref();
  }

  private scheduleDown() {
    if (this.downTimer) clearTimeout(this.downTimer);
    this.downTimer = setTimeout(() => {
      this.downTimer = null;
      void this.down().catch(() => {});
    }, this.graceMs);
    this.downTimer.unref?.();
  }

  /** Disconnects it (only if Foreman connected it) and stops the service (only if nobody is connected). */
  down(): Promise<void> {
    return this.serial(async () => {
      if (this.users.size) return;
      try {
        const running = await this.serviceActive();
        if (!running) {
          this.ours = false;
          this.last.service = false;
          this.last.connected = false;
          return this.stamp(null);
        }
        let state = await this.status();
        if (!this.last.installed) return this.stamp(null);
        if (state && this.ours) {
          await this.cli('disconnect');
          for (let i = 0; i < 20 && (state = await this.status()); i++) await sleep(500);
        }
        this.ours = false;
        this.last.service = true;
        this.last.connected = state;
        // Connected by the person: hers, it stays.
        if (state) return this.stamp(null);
        await this.service('stop');
        this.last.service = false;
        this.last.connected = false;
        this.stamp(null);
      } catch (e) {
        this.stamp((e as Error).message);
      }
    });
  }
}

/** The one of this computer: every project's machines share it. */
export const warp = new Warp();
