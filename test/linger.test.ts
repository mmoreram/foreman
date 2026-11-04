import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { Dispatcher } from '../src/dispatcher.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// What blocked ikea-builder: an agent closed its ticket and Claude Code gave its result, but it
// kept waiting on a loop its agent left in the background. With one task at a time, nothing else started.
test('una ejecución que ya dio su resultado y no sale se termina, con lo que dejó en segundo plano, y deja paso', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-linger-'));
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      claudeBin: fake,
      limits: { maxConcurrentRuns: 1, resultGraceSeconds: 1 },
      agents: ['linger', 'b'].map((id) => ({ id, name: id, description: id, prompt: 'x' })),
    }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const d = new Dispatcher(bus, config, mcp, () => {});
  try {
    const first = ticket(bus, { from: 'human', to: 'linger', title: 'Deja un bucle' });
    const next = ticket(bus, { from: 'human', to: 'b', title: 'El siguiente' });
    d.tick();
    const start = Date.now();
    while (bus.ticket(next.id).status !== 'done' && Date.now() - start < 20_000) await new Promise((r) => setTimeout(r, 50));

    assert.equal(bus.ticket(first.id).status, 'done');
    assert.equal(bus.ticket(next.id).status, 'done', 'el siguiente ticket ha podido empezar');
    assert.equal(bus.runs(first.id)[0].status, 'ok', 'cuenta como terminada, no como fallo');
    const { loopPid } = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.loopPid);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!alive(loopPid), 'el bucle en segundo plano también se ha terminado');
  } finally {
    d.stop();
    delete process.env.FAKE_CLAUDE_LOG;
  }
});
