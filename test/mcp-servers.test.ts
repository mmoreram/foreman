import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { Chat } from '../src/chat.ts';
import { loadConfig } from '../src/config.ts';
import { Dispatcher } from '../src/dispatcher.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRAPLING = { command: '/home/x/.local/bin/scrapling', args: ['mcp'] };

function project(extra: Record<string, unknown>, agents: Record<string, unknown>[] = [{ id: 'p' }, { id: 'q' }], file = 'foreman.json') {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-mcp-'));
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const path = join(dir, file);
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      claudeBin: fake,
      planners: ['p'],
      agents: agents.map((a) => ({ name: String(a.id), description: 'x', prompt: 'x', ...a })),
      ...extra,
    }),
  );
  return { dir, path };
}

/** The claude calls of one ticket run per agent, in order. */
async function runs(path: string, dir: string, agents: string[]) {
  const config = loadConfig(path);
  const bus = new Bus(config);
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  try {
    for (const agent of agents) {
      const t = ticket(bus, { from: 'human', to: agent });
      const d = new Dispatcher(bus, config, mcp, () => {});
      d.tick();
      const start = Date.now();
      while (!['done', 'waiting'].includes(bus.ticket(t.id).status) && Date.now() - start < 20_000) await new Promise((r) => setTimeout(r, 50));
      d.stop();
    }
  } finally {
    delete process.env.FAKE_CLAUDE_LOG;
  }
  return readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

test('mcpServers: sin ellos, todo es como antes', async () => {
  const { dir, path } = project({});
  const [call] = await runs(path, dir, ['q']);
  assert.deepEqual(Object.keys(call.mcp), ['foreman']);
  assert.deepEqual(call.allowed, ['mcp__foreman__*']);
});

test('mcpServers: los de defaults y los del agente se suman, y el del agente gana', async () => {
  const { dir, path } = project({ defaults: { mcpServers: { ScraplingServer: SCRAPLING, docs: { type: 'http', url: 'https://example.com/mcp' } } } }, [
    { id: 'p' },
    { id: 'q', mcpServers: { ScraplingServer: { command: '/otra/scrapling', args: ['mcp', '--v'] }, github: { command: 'gh-mcp' } }, disallowedTools: ['mcp__github__delete_repo'] },
  ]);
  const [p, q] = await runs(path, dir, ['p', 'q']);
  assert.deepEqual(Object.keys(p.mcp), ['foreman', 'ScraplingServer', 'docs']);
  assert.deepEqual(p.mcp.ScraplingServer, SCRAPLING);
  assert.deepEqual(p.allowed, ['mcp__foreman__*', 'mcp__ScraplingServer__*', 'mcp__docs__*']);

  assert.deepEqual(Object.keys(q.mcp), ['foreman', 'ScraplingServer', 'docs', 'github']);
  assert.deepEqual(q.mcp.ScraplingServer, { command: '/otra/scrapling', args: ['mcp', '--v'] });
  assert.deepEqual(q.allowed, ['mcp__foreman__*', 'mcp__ScraplingServer__*', 'mcp__docs__*', 'mcp__github__*']);
  assert.ok(q.disallowed.includes('mcp__github__delete_repo'), 'disallowedTools sigue mandando');
  // Foreman's server still carries who is calling.
  assert.equal(q.mcp.foreman.env.FOREMAN_AGENT, 'q');
});

test('mcpServers: el chat también los recibe', async () => {
  const { dir, path } = project({}, [{ id: 'p', mcpServers: { ScraplingServer: SCRAPLING } }, { id: 'q' }]);
  const config = loadConfig(path);
  const bus = new Bus(config);
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const chat = new Chat(bus, config, mcp, () => {});
  try {
    const c = chat.start('Hola');
    const start = Date.now();
    while (!bus.chat(c.id).some((m) => m.author === 'p') && Date.now() - start < 20_000) await new Promise((r) => setTimeout(r, 50));
  } finally {
    chat.stop();
    delete process.env.FAKE_CLAUDE_LOG;
  }
  const [call] = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(Object.keys(call.mcp), ['foreman', 'ScraplingServer']);
  assert.deepEqual(call.allowed.slice(0, 2), ['mcp__foreman__*', 'mcp__ScraplingServer__*']);
  assert.ok(call.disallowed.includes('mcp__foreman__complete'));
});

test('mcpServers: no deja usar el nombre del servidor de Foreman ni formas que no valen', () => {
  const load = (extra: Record<string, unknown>, agents?: Record<string, unknown>[], file?: string) => () => loadConfig(project(extra, agents, file).path);
  assert.throws(load({ defaults: { mcpServers: { foreman: SCRAPLING } } }), /defaults\.mcpServers: «foreman» es el servidor de Foreman/);
  assert.throws(load({}, [{ id: 'p', mcpServers: { 'agent-bus': SCRAPLING } }], 'agent-bus.json'), /p\.mcpServers: «agent-bus» es el servidor de Foreman/);
  // In a foreman.json, «agent-bus» is just another name (and the other way round).
  assert.doesNotThrow(load({}, [{ id: 'p', mcpServers: { 'agent-bus': SCRAPLING } }]));
  assert.throws(load({}, [{ id: 'p', mcpServers: { x: { args: ['mcp'] } } }]), /p\.mcpServers\.x: falta «command»/);
  assert.throws(load({}, [{ id: 'p', mcpServers: { x: { command: 'c', args: 'mcp' } } }]), /args: tiene que ser una lista/);
  assert.throws(load({}, [{ id: 'p', mcpServers: { 'con espacio': SCRAPLING } }]), /nombre de servidor inválido/);
  assert.throws(load({}, [{ id: 'p', mcpServers: { x: { type: 'http' } } }]), /falta «url»/);
  assert.throws(load({ defaults: { mcpServers: [SCRAPLING] } }), /tiene que ser un objeto/);
});
