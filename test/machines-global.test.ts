import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { GlobalMachines, machineSecretsDir, MachineStore, readSecret, remoteCommand, secretsDir, tmuxSession } from '../src/machines.ts';

const ROLE = 'La VPS de producción de Nestor. Nunca borres /srv.';

/** Two projects sharing Foreman's secrets (where its machines live). */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'foreman-mglobal-'));
  process.env.FOREMAN_SECRETS = join(root, 'secrets');
  delete process.env.FOREMAN_MACHINES_DB;
  const project = (name: string, agents: string[]) => {
    const dir = join(root, name);
    mkdirSync(dir);
    const path = join(dir, 'foreman.json');
    writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: [agents[0]], agents: agents.map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
    const config = loadConfig(path);
    const bus = new Bus(config);
    return { config, bus, store: new MachineStore(bus) };
  };
  return { root, sosego: project('nestor', ['lead']), roomfit: project('ikea-builder', ['lead', 'web']) };
}

test('máquinas globales: una máquina que vivía en un proyecto sube a Foreman con su acceso y sus secretos, y sigue asignada', () => {
  const { sosego } = setup();
  // As it was before: only in the project, with its secrets (and Foreman's key) in the project's folder.
  sosego.bus.db
    .prepare("INSERT INTO machines (id, name, color, host, user, role, model, mode, tmux, read_only, autostart, advisors_look, advisor_catalog, auth_method, created_at) VALUES ('vps', 'VPS', '#3d6b8a', 'vps.example.com', 'ubuntu', ?, 'sonnet', 'free', 1, '[]', 1, 0, NULL, 'foreman', '2026-11-01T00:00:00Z')")
    .run(ROLE);
  const old = secretsDir(sosego.config);
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'vps_ed25519'), 'CLAVE PRIVADA');
  writeFileSync(join(old, 'vps_ed25519.pub'), 'ssh-ed25519 AAAA foreman-vps');
  writeFileSync(join(old, 'vps.json'), JSON.stringify({ password: 's3creta', key: join(old, 'vps_ed25519') }));
  assert.equal(GlobalMachines.open(), null, 'sin máquinas, Foreman no crea su almacén');

  assert.deepEqual(sosego.store.moveUp(sosego.config), ['vps']);
  assert.deepEqual(sosego.store.moveUp(sosego.config), [], 'una sola vez');
  const g = GlobalMachines.open()!.get('vps')!;
  assert.deepEqual([g.host, g.user, g.authMethod], ['vps.example.com', 'ubuntu', 'foreman']);
  // Its secrets, now Foreman's: the same password, the key moved, nothing left in the project.
  const s = readSecret(sosego.config, 'vps');
  assert.equal(s.password, 's3creta');
  assert.equal(s.key, join(machineSecretsDir(), 'vps_ed25519'));
  assert.equal(readFileSync(s.key!, 'utf8'), 'CLAVE PRIVADA');
  for (const f of ['vps.json', 'vps_ed25519', 'vps_ed25519.pub']) assert.ok(!existsSync(join(old, f)), `${f} ya no está en el proyecto`);
  // Still the project's, as it was: its operator, its mode; its old tmux session renamed on connecting.
  const m = sosego.store.get('vps');
  assert.deepEqual([m.mode, m.role, m.shared, m.tmuxLegacy], ['free', ROLE, true, true]);
  assert.ok(sosego.bus.config.agents.some((a) => a.id === 'vps' && a.machine === 'vps'));
  const cmd = remoteCommand(true, tmuxSession(sosego.config), true);
  assert.match(cmd, new RegExp(`tmux has-session -t '=${tmuxSession(sosego.config)}' 2>/dev/null \\|\\| tmux rename-session -t '=foreman' '${tmuxSession(sosego.config)}'`));
  assert.ok(!remoteCommand(true, 'foreman-x-1234', false).includes('rename-session'));
});

test('máquinas globales: otro proyecto se la asigna con su propio modo; la conexión es una para todos', () => {
  const { sosego, roomfit } = setup();
  const vps = sosego.store.save({ name: 'VPS', host: 'ubuntu@vps.example.com', role: ROLE, mode: 'free' });
  assert.equal(vps.shared, true, 'una máquina nueva ya es de Foreman');
  assert.deepEqual(roomfit.store.unassigned().map((c) => c.id), ['vps']);
  assert.throws(() => roomfit.store.save({ machine: 'vps', role: '' }), /papel/);
  const mine = roomfit.store.save({ machine: 'vps', role: 'Solo para mirar los logs de Roomfit.', mode: 'look' });
  assert.deepEqual([mine.mode, mine.host, mine.user], ['look', 'vps.example.com', 'ubuntu']);
  assert.equal(sosego.store.get('vps').mode, 'free', 'el modo es de cada proyecto');
  assert.deepEqual(roomfit.store.unassigned(), []);
  assert.throws(() => roomfit.store.save({ machine: 'vps', role: ROLE }), /ya está en este proyecto/);
  // A change of how to reach it, from either project, is seen by both.
  roomfit.store.save({ ...roomfit.store.get('vps'), host: 'vps2.example.com' });
  assert.equal(sosego.store.get('vps').host, 'vps2.example.com');
  assert.equal(sosego.store.get('vps').mode, 'free', 'sin tocar lo del otro proyecto');
  // Each project, its own tmux session.
  assert.notEqual(tmuxSession(sosego.config), tmuxSession(roomfit.config));
  assert.match(tmuxSession(roomfit.config), /^foreman-ikea-builder-[0-9a-f]{4}$/);
  // Out of one project: it stays in Foreman and in the other.
  roomfit.store.remove(roomfit.config, 'vps');
  assert.ok(GlobalMachines.open()!.get('vps'));
  assert.equal(sosego.store.get('vps').host, 'vps2.example.com');
  assert.ok(!roomfit.bus.config.agents.some((a) => a.id === 'vps'));
});

test('máquinas globales: una máquina no se asigna donde su operador chocaría con un agente', () => {
  const { sosego, roomfit } = setup();
  sosego.store.save({ name: 'Web', host: 'web.example.com', role: ROLE });
  assert.equal(GlobalMachines.open()!.get('web')!.host, 'web.example.com');
  assert.throws(() => roomfit.store.save({ machine: 'web', role: ROLE }), /ya hay un agente «web»/);
  // A new one with that name in Roomfit gets another id, unique in Foreman too.
  assert.equal(roomfit.store.save({ name: 'Web', host: 'otra.example.com', role: ROLE }).id, 'web-2');
});
