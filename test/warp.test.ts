import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { GlobalMachines, MachineSession, MachineStore } from '../src/machines.ts';
import { Warp, warp } from '../src/warp.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, 'fake-warp.mjs');

type State = { service: boolean; connected: boolean; sudo: boolean; log: string[] };

/** A fake WARP (test/fake-warp.mjs), as this computer would have it. */
function fakeWarp(initial: Partial<State> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-warp-'));
  const file = join(dir, 'warp.json');
  writeFileSync(file, JSON.stringify({ service: true, connected: false, sudo: true, log: [], ...initial }));
  chmodSync(FAKE, 0o755);
  process.env.FAKE_WARP_STATE = file;
  process.env.FOREMAN_WARP_CLI = `${FAKE} cli`;
  process.env.FOREMAN_WARP_SYSTEMCTL = `${FAKE}`;
  process.env.FOREMAN_WARP_SUDO = `${FAKE} sudo`;
  return {
    dir,
    state: (): State => JSON.parse(readFileSync(file, 'utf8')),
    set: (s: Partial<State>) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...s })),
  };
}
// FOREMAN_WARP_SYSTEMCTL is one word (the fake script): it gets «systemctl» as its mode through a wrapper.
function systemctlWrapper(dir: string) {
  const w = join(dir, 'systemctl');
  writeFileSync(w, `#!/bin/sh\nexec ${FAKE} systemctl "$@"\n`);
  chmodSync(w, 0o755);
  process.env.FOREMAN_WARP_SYSTEMCTL = w;
  // sudo runs that same systemctl: «sudo -n <systemctl> start warp-svc».
  const s = join(dir, 'sudo');
  writeFileSync(s, `#!/bin/sh\n[ "$1" = "-n" ] || exit 1\nshift\nif [ "$1" = "-l" ]; then shift; exec ${FAKE} sudo -n -l "$@"; fi\nshift\nexec ${FAKE} sudo -n systemctl "$@"\n`);
  chmodSync(s, 0o755);
  process.env.FOREMAN_WARP_SUDO = s;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 15_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timeout');
    await sleep(50);
  }
}

test('WARP: lo arranca y lo conecta cuando una máquina lo necesita, y lo para cuando ya no', async () => {
  const f = fakeWarp({ service: false });
  systemctlWrapper(f.dir);
  const w = new Warp();
  w.graceMs = 100;
  await w.need('a', 'VPS');
  assert.deepEqual([f.state().service, f.state().connected], [true, true]);
  assert.deepEqual(w.view().users, ['VPS']);
  assert.equal(w.view().ours, true);
  // Two machines: it stays up until the last one lets go.
  await w.need('b', 'Raspberry');
  w.release('a');
  await sleep(300);
  assert.equal(f.state().connected, true, 'la otra aún lo usa');
  w.release('b');
  await until(() => !f.state().service);
  assert.equal(f.state().connected, false);
  assert.equal(w.view().ours, false);
  // A reconnection within the wait reuses it: nothing goes down.
  await w.need('a', 'VPS');
  w.release('a');
  await w.need('a', 'VPS');
  await sleep(300);
  assert.equal(f.state().service, true);
});

test('WARP: nunca corta uno que la persona tenía conectado', async () => {
  const f = fakeWarp({ service: true, connected: true });
  systemctlWrapper(f.dir);
  const w = new Warp();
  w.graceMs = 50;
  await w.need('a', 'VPS');
  assert.equal(w.view().ours, false);
  w.release('a');
  await sleep(400);
  assert.deepEqual([f.state().service, f.state().connected], [true, true], 'sigue como estaba');
  assert.ok(!f.state().log.some((l) => /disconnect|stop/.test(l)));
  // At start, with no machine asking: one she connected stays; one nobody uses goes down.
  w.settle(10);
  await sleep(400);
  assert.equal(f.state().service, true);
  f.set({ connected: false });
  w.settle(10);
  await until(() => !f.state().service);
});

test('WARP: sin el permiso de sudo lo dice, con el comando para darlo', async () => {
  const f = fakeWarp({ service: false, sudo: false });
  systemctlWrapper(f.dir);
  const w = new Warp();
  await assert.rejects(w.need('a', 'VPS'), /no tiene permiso para arrancar el servicio de WARP[\s\S]*sudoers\.d\/foreman-warp/);
  assert.deepEqual(w.view().users, [], 'no se queda apuntada');
  assert.match(w.setupCommand(), /NOPASSWD: \S+ start warp-svc, \S+ stop warp-svc/);
  const v = await w.refresh();
  assert.equal(v.canManage, false);
  assert.equal(v.service, false);
});

test('WARP: una máquina que lo necesita lo conecta antes de entrar, y lo suelta al desconectarse', async () => {
  const f = fakeWarp({ service: false });
  systemctlWrapper(f.dir);
  warp.graceMs = 100;
  const dir = mkdtempSync(join(tmpdir(), 'foreman-warp-m-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }] }));
  mkdirSync(join(dir, 'home'));
  chmodSync(join(HERE, 'fake-ssh.py'), 0o755);
  process.env.FOREMAN_SSH_BIN = join(HERE, 'fake-ssh.py');
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  process.env.FAKE_SSH_HOME = join(dir, 'home');
  const config = loadConfig(path);
  const store = new MachineStore(new Bus(config));
  const m = store.save({ name: 'VPS', host: 'root@vps.test', role: 'Una VPS.', tmux: false, warp: true });
  assert.equal(m.warp, true);
  assert.equal(GlobalMachines.open()!.get('vps')!.warp, true, 'es de la máquina, para todos los proyectos');
  const s = new MachineSession(store.get('vps'), config, () => {});
  s.connect();
  try {
    await until(() => s.state === 'on');
    const log = f.state().log;
    assert.ok(log.some((l) => /systemctl start warp-svc/.test(l)) && log.some((l) => /cli --accept-tos connect/.test(l)), log.join('\n'));
  } finally {
    s.disconnect();
  }
  await until(() => !f.state().service);
  // Unmarked, it doesn't touch WARP.
  store.save({ ...store.get('vps'), warp: false });
  const before = f.state().log.length;
  const s2 = new MachineSession(store.get('vps'), config, () => {});
  s2.connect();
  try {
    await until(() => s2.state === 'on');
    assert.equal(f.state().log.length, before);
  } finally {
    s2.disconnect();
  }
});
