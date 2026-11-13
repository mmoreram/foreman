import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ACTIONS, Actions, COLLECTIONS } from '../src/actions.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-actions-'));
  const path = join(dir, 'foreman.json');
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: fake, planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  const config = loadConfig(path);
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const bus = new Bus(config);
  return { bus, config, log, actions: new Actions(bus, config, mcp, () => {}) };
}

function until(check: () => boolean, ms = 15_000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = (): void => void (check() ? resolve() : Date.now() - start > ms ? reject(new Error('timeout')) : setTimeout(poll, 50));
    poll();
  });
}

test('acciones: una lista fija, cada una con su colección, su prompt y sus herramientas; nunca push ni web', () => {
  assert.equal(new Set(ACTIONS.map((a) => a.id)).size, ACTIONS.length);
  for (const a of ACTIONS) {
    assert.ok(COLLECTIONS.some((c) => c.id === a.collection), a.id);
    assert.ok(a.prompt.length > 100 && a.does.length, a.id);
    assert.ok(!a.tools.some((t) => /push|WebFetch|WebSearch/.test(t)), a.id);
    // What writes says so (it waits for the agents); what only reads has nothing that writes.
    const writesTools = a.tools.some((t) => /^(Edit|Write)$|git (add|commit)|mv:|mkdir:/.test(t));
    assert.equal(a.writes, writesTools, a.id);
  }
  assert.deepEqual(COLLECTIONS.map((c) => c.id), ['git', 'repo', 'foreman']);
});

test('acciones: se ejecutan con Opus y sus herramientas, y quedan en el registro, lo más nuevo arriba', async () => {
  const { actions, log } = setup();
  try {
    const r = actions.start('git-changes');
    await until(() => actions.get(r.id).status === 'done');
    const done = actions.get(r.id);
    assert.match(done.result!, /^Acción git-changes hecha/);
    assert.deepEqual(done.steps, ['$ git status']);
    const c = actions.start('git-commit', { message: 'Arregla el buscador' });
    await until(() => actions.get(c.id).status === 'done');
    assert.match(actions.get(c.id).result!, /Mensaje del commit \(opcional\): Arregla el buscador/, 'lo que indicó la persona va en el prompt');
    assert.deepEqual(actions.list().map((x) => x.id), [c.id, r.id]);
  } finally {
    actions.stop();
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls[0].model, 'opus');
  assert.ok(calls[0].disallowed.includes('Bash(git push:*)') && calls[0].disallowed.includes('WebFetch'));
  assert.ok(!calls[0].allowed.includes('Edit'), 'la que solo mira no edita');
  assert.ok(calls[1].allowed.includes('Bash(git commit:*)'));
});

test('acciones: la que escribe espera a que no haya agentes trabajando, y mientras tanto el tablero no empieza nada', async () => {
  const { actions } = setup();
  let working = 1;
  actions.agentsWorking = () => working;
  try {
    const r = actions.start('git-ignore');
    assert.equal(actions.get(r.id).status, 'waiting');
    assert.match(actions.writing()!, /espera a que terminen los agentes/);
    assert.throws(() => actions.start('git-ignore'), /ya está en marcha o esperando/);
    const read = actions.start('foreman-day');
    await until(() => actions.get(read.id).status === 'done');
    assert.equal(actions.get(r.id).status, 'waiting', 'las que solo miran no esperan');
    working = 0;
    actions.pump();
    await until(() => actions.get(r.id).status === 'done');
    assert.equal(actions.writing(), null);

    const w = actions.start('repo-cleanup');
    assert.equal(actions.get(w.id).status, 'running', 'sin agentes, empieza en el acto');
    await until(() => actions.get(w.id).status === 'done');
  } finally {
    actions.stop();
  }
});

test('acciones: una que esperaba se puede cancelar, y lo que cortó un reinicio queda dicho', () => {
  const { bus, actions } = setup();
  actions.agentsWorking = () => 1;
  const r = actions.start('git-commit');
  actions.cancel(r.id);
  assert.equal(actions.get(r.id).status, 'cancelled');
  bus.db.prepare("UPDATE action_runs SET status = 'running' WHERE id = ?").run(r.id);
  actions.resume();
  assert.match(actions.get(r.id).error!, /Foreman se reinició/);
  assert.throws(() => actions.start('nada'), /no existe la acción/);
  actions.stop();
});
