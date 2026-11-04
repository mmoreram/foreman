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

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-decisions-'));
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', claudeBin: fake, agents: ['p', 'q'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }),
  );
  const config = loadConfig(path);
  return { dir, path, config, bus: new Bus(config) };
}

test('decisiones: cada agente tiene su modo, por defecto el de siempre', () => {
  const { bus } = setup();
  assert.equal(bus.decisionMode('p'), 'safe');
  bus.setDecisionMode('p', 'ask');
  bus.setDecisionMode('q', 'auto');
  assert.deepEqual(bus.decisionModes(), { p: 'ask', q: 'auto' });
  bus.setDecisionMode('p', 'safe');
  assert.deepEqual(bus.decisionModes(), { q: 'auto' }, 'el de por defecto no se guarda');
  assert.throws(() => bus.setDecisionMode('nadie', 'ask'), /no existe el agente/);
  assert.throws(() => bus.setDecisionMode('p', 'loco' as any), /modo de decisión/);
});

test('decisiones: el modo llega al protocolo de la siguiente ejecución', async () => {
  const { dir, path, config, bus } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const run = async (agent: string) => {
    const t = ticket(bus, { from: 'human', to: agent });
    const d = new Dispatcher(bus, config, mcp, () => {});
    d.tick();
    const start = Date.now();
    while (bus.ticket(t.id).status !== 'done' && bus.ticket(t.id).status !== 'waiting' && Date.now() - start < 20_000) await new Promise((r) => setTimeout(r, 50));
    d.stop();
  };
  try {
    bus.setDecisionMode('p', 'ask');
    await run('p');
    bus.setDecisionMode('q', 'auto');
    await run('q');
  } finally {
    delete process.env.FAKE_CLAUDE_LOG;
  }
  const [a, b] = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.match(a.system, /la persona quiere decidir[\s\S]*no elijas tú/);
  assert.match(b.system, /elige siempre la opción que recomendarías[\s\S]*sigue prohibido/);
  assert.doesNotMatch(b.system, /la persona quiere decidir/);
});
