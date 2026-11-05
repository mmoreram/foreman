import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { Dispatcher } from '../src/dispatcher.ts';
import { checkProposal, proposalConfig } from '../src/setup.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup(defaults: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-models-'));
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const path = join(dir, 'foreman.json');
  const agents = [
    { id: 'p', name: 'p', description: 'p', prompt: 'x', model: 'opus' },
    { id: 'q', name: 'q', description: 'q', prompt: 'x' },
  ];
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: fake, defaults, agents }));
  const config = loadConfig(path);
  return { dir, path, config, bus: new Bus(config) };
}

test('modelos: lo que eliges en el panel gana a la configuración, y sin nada, Opus', () => {
  const { bus } = setup();
  assert.equal(bus.agentModel('p'), 'opus', 'el de su foreman.json');
  assert.equal(bus.agentModel('q'), 'opus', 'sin nada, el de siempre');
  bus.setAgentModel('p', 'haiku');
  bus.setAgentModel('q', 'sonnet');
  assert.deepEqual(bus.agentModels(), { p: 'haiku', q: 'sonnet' });
  assert.equal(bus.agentModel('p'), 'haiku');
  assert.throws(() => bus.setAgentModel('p', 'gpt'), /opus, sonnet, haiku/);
  assert.throws(() => bus.setAgentModel('nadie', 'opus'), /no existe el agente/);
  assert.equal(setup({ model: 'sonnet' }).bus.agentModel('q'), 'sonnet', 'el de defaults');
});

test('modelos: la siguiente ejecución lleva el modelo elegido', async () => {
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
    await run('p');
    await run('q');
    bus.setAgentModel('q', 'haiku');
    await run('q');
  } finally {
    delete process.env.FAKE_CLAUDE_LOG;
  }
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).model), ['opus', 'opus', 'haiku']);
});

test('modelos: la propuesta de un proyecto nuevo pone uno por agente', () => {
  const base = { name: 'X', summary: '', planners: ['lead'], guide: '' };
  const p = checkProposal({ ...base, agents: [{ id: 'lead', name: 'Lead', description: 'd', prompt: 'x', model: 'opus' }, { id: 'docs', name: 'Docs', description: 'd', prompt: 'x', model: 'haiku' }] }, '/tmp/x');
  assert.deepEqual(proposalConfig(p).agents.map((a) => a.model), ['opus', 'haiku']);
  assert.throws(() => checkProposal({ ...base, agents: [{ id: 'lead', name: 'Lead', description: 'd', prompt: 'x' }] }, '/tmp/x'), /«model» de lead/);
  assert.throws(() => checkProposal({ ...base, agents: [{ id: 'lead', name: 'Lead', description: 'd', prompt: 'x', model: 'gpt-5' }] }, '/tmp/x'), /«model» de lead/);
});
