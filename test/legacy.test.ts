import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { configIn, fromEnv, loadConfig } from '../src/config.ts';
import { Dispatcher } from '../src/dispatcher.ts';
import { registryPath } from '../src/projects.ts';
import { inspectFolder } from '../src/setup.ts';
import { ticket } from './helpers.ts';

// Projects set up before Foreman had its name keep working exactly as they did.

const HERE = dirname(fileURLToPath(import.meta.url));
const agents = [{ id: 'dev', name: 'Dev', description: 'x', prompt: 'x' }];

function project(file: string, extra: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'foreman-legacy-'));
  writeFileSync(join(root, file), JSON.stringify({ planners: ['dev'], agents, ...extra }));
  return { root, path: join(root, file) };
}

test('legacy: agent-bus.json conserva sus datos en .agent-bus y sus herramientas mcp__agent-bus__*', () => {
  const old = project('agent-bus.json');
  const config = loadConfig(old.path);
  assert.equal(config.mcpName, 'agent-bus');
  assert.equal(config.db, join(old.root, '.agent-bus/bus.db'));
  assert.equal(configIn(old.root), old.path);
  assert.equal(inspectFolder(old.root).config, old.path);

  const fresh = loadConfig(project('foreman.json').path);
  assert.equal(fresh.mcpName, 'foreman');
  assert.match(fresh.db, /\/\.foreman\/bus\.db$/);
  // A db set in the config wins either way (Tinysearch sets it).
  assert.equal(loadConfig(project('agent-bus.json', { db: 'x/y.db' }).path).db.endsWith('/x/y.db'), true);
});

test('legacy: un agente de un proyecto con agent-bus.json recibe sus herramientas con el nombre de siempre', async () => {
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const old = project('agent-bus.json', { claudeBin: fake });
  const config = loadConfig(old.path);
  const bus = new Bus(config);
  const log = join(old.root, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  try {
    const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', old.path];
    const d = new Dispatcher(bus, config, mcp, () => {});
    const t = ticket(bus, { from: 'human', to: 'dev' });
    d.tick();
    const start = Date.now();
    while (bus.ticket(t.id).status !== 'done' && bus.ticket(t.id).status !== 'waiting' && Date.now() - start < 20_000) await new Promise((r) => setTimeout(r, 50));
    d.stop();
  } finally {
    delete process.env.FAKE_CLAUDE_LOG;
  }
  const call = JSON.parse(readFileSync(log, 'utf8').split('\n')[0]);
  assert.ok(call.allowed.includes('mcp__agent-bus__*'));
  assert.match(call.system, /las herramientas mcp__agent-bus__\*/);
});

test('legacy: las variables AGENT_BUS_* y el registro de ~/.config/agent-bus siguen valiendo', () => {
  const saved = { ...process.env };
  try {
    delete process.env.FOREMAN_PORT;
    process.env.AGENT_BUS_PORT = '4500';
    assert.equal(fromEnv('PORT'), '4500');
    process.env.FOREMAN_PORT = '4600';
    assert.equal(fromEnv('PORT'), '4600', 'el nombre nuevo manda');

    delete process.env.FOREMAN_PROJECTS;
    delete process.env.AGENT_BUS_PROJECTS;
    const home = mkdtempSync(join(tmpdir(), 'foreman-home-'));
    process.env.HOME = home;
    assert.equal(registryPath(), join(home, '.config/foreman/projects.json'));
    mkdirSync(join(home, '.config/agent-bus'), { recursive: true });
    writeFileSync(join(home, '.config/agent-bus/projects.json'), '{"projects":[]}');
    assert.equal(registryPath(), join(home, '.config/agent-bus/projects.json'), 'mientras solo exista el viejo');
    mkdirSync(join(home, '.config/foreman'), { recursive: true });
    writeFileSync(join(home, '.config/foreman/projects.json'), '{"projects":[]}');
    assert.equal(registryPath(), join(home, '.config/foreman/projects.json'));
  } finally {
    process.env = saved;
  }
});
