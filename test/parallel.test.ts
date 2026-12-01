import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { Dispatcher, systemPrompt } from '../src/dispatcher.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup(limits: object, agents: object[]) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-parallel-'));
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: fake, limits, agents: agents.map((a: any) => ({ name: a.id, description: a.id, prompt: 'x', ...a })) }));
  const config = loadConfig(path);
  const bus = new Bus(config);
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  return { config, bus, d: new Dispatcher(bus, config, mcp, () => {}) };
}

test('un agente con «parallel» trabaja en varios tickets suyos a la vez, sin pasar del total del proyecto', () => {
  process.env.FAKE_CLAUDE_SLOW_MS = '3000';
  const { bus, d } = setup({ maxConcurrentRuns: 3 }, [{ id: 'research', parallel: true }, { id: 'b' }]);
  try {
    ticket(bus, { from: 'human', to: 'b', title: 'Otro (lento)' });
    for (const n of [1, 2, 3]) ticket(bus, { from: 'human', to: 'research', title: `Investiga ${n} (lento)` });
    d.tick();
    const runs = d.runningRuns();
    assert.equal(runs.length, 3, 'las tareas a la vez del proyecto son el tope');
    assert.equal(runs.filter((r) => r.agent === 'research').length, 2, 'research ocupa los huecos que quedan; su tercer ticket espera');
    assert.equal(runs.filter((r) => r.agent === 'b').length, 1);
  } finally {
    d.stop();
    delete process.env.FAKE_CLAUDE_SLOW_MS;
  }
});

test('sin «parallel», un agente sigue de uno en uno; lo elegido en el panel gana', () => {
  process.env.FAKE_CLAUDE_SLOW_MS = '3000';
  const { bus, d } = setup({ maxConcurrentRuns: 3 }, [{ id: 'research' }]);
  try {
    assert.equal(bus.agentParallel('research'), false);
    for (const n of [1, 2, 3]) ticket(bus, { from: 'human', to: 'research', title: `Investiga ${n} (lento)` });
    d.tick();
    assert.equal(d.runningRuns().length, 1);
    bus.setAgentParallel('research', true);
    d.tick();
    assert.equal(d.runningRuns().length, 3);
  } finally {
    d.stop();
    delete process.env.FAKE_CLAUDE_SLOW_MS;
  }
});

test('en paralelo: sí o no, y el agente de deploy siempre de uno en uno', () => {
  const { bus, config } = setup({}, [{ id: 'research' }, { id: 'deploy' }]);
  assert.throws(() => bus.setAgentParallel('deploy', true), /agente de deploy/);
  bus.setAgentParallel('deploy', false);
  assert.equal(bus.canRunParallel('deploy'), false);
  bus.setAgentParallel('research', true);
  assert.equal(bus.agentParallel('research'), true);
  const agent = config.agents.find((a) => a.id === 'research')!;
  const t = ticket(bus, { from: 'human', to: 'research', title: 'x' });
  assert.match(systemPrompt(config, agent, bus.ticket(t.id), 'safe', bus), /Trabajas en paralelo/);
  bus.setAgentParallel('research', false);
  assert.doesNotMatch(systemPrompt(config, agent, bus.ticket(t.id), 'safe', bus), /Trabajas en paralelo/);
});
