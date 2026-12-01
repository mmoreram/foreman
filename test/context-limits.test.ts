import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { Dispatcher, runEnv, systemPrompt } from '../src/dispatcher.ts';
import { Chat } from '../src/chat.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup(limits: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ctxlim-'));
  const path = join(dir, 'foreman.json');
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      claudeBin: fake,
      limits,
      ...extra,
      agents: ['a', 'b'].map((id) => ({ id, name: id.toUpperCase(), description: `agente ${id}`, cwd: '.', prompt: `Eres ${id}.` })),
    }),
  );
  const config = loadConfig(path);
  return { dir, path, config, bus: new Bus(config) };
}

function until(check: () => boolean, ms = 15_000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (check()) return resolve();
      if (Date.now() - start > ms) return reject(new Error('timeout'));
      setTimeout(poll, 50);
    };
    poll();
  });
}

const mcpOf = (path: string) => [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
const calls = (log: string) => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.agent !== undefined);

test('límites de contexto: 200k de máximo, compacta a los 150k, empieza de cero a los 120k y corta la salida de Bash', () => {
  const { config } = setup();
  assert.equal(config.limits.contextTokens, 200_000);
  assert.equal(config.limits.compactAtTokens, 150_000);
  assert.equal(config.limits.freshAtTokens, 120_000);
  assert.equal(config.limits.bashOutputChars, 15_000);
  assert.deepEqual(runEnv(config), {
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000',
    CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '75',
    BASH_MAX_OUTPUT_LENGTH: '15000',
  });
  assert.deepEqual(runEnv(config, { compact: false }), { BASH_MAX_OUTPUT_LENGTH: '15000' }, 'sin compactar sola, solo el corte de Bash');
});

test('límites de contexto: un compactAtPercent de antes sigue valiendo, como % del máximo', () => {
  assert.equal(setup({ compactAtPercent: 60 }).config.limits.compactAtTokens, 120_000);
  assert.equal(setup({ compactAtPercent: null }).config.limits.compactAtTokens, null);
  const off = setup({ compactAtTokens: null, bashOutputChars: null }).config;
  assert.deepEqual(runEnv(off), {}, 'sin umbral ni corte, lo de Claude Code');
});

test('el protocolo pide salidas cortas', () => {
  const { config, bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'a', title: 'T' });
  assert.match(systemPrompt(config, config.agents[0], t, 'safe', bus), /Salidas largas/);
});

function dispatcher(config: Config, path: string, bus: Bus) {
  return new Dispatcher(bus, config, mcpOf(path), () => {});
}

test('tickets: cada ejecución apunta su contexto, y pasado freshAtTokens la siguiente empieza de cero con lo hecho', async () => {
  const { bus, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_CONTEXT = '130000';
  const d = dispatcher(config, path, bus);
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Raíz' });
  d.start(100);
  try {
    await until(() => bus.ticket(t.id).status === 'done');
  } finally {
    d.stop();
    delete process.env.FAKE_CLAUDE_LOG;
    delete process.env.FAKE_CLAUDE_CONTEXT;
  }
  const c = calls(log);
  assert.deepEqual(c.map((x) => x.agent), ['a', 'b', 'a']);
  assert.equal(c[0].env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '200000');
  assert.equal(c[0].env.BASH_MAX_OUTPUT_LENGTH, '15000');
  assert.equal(c[2].resume, null, 'con 130k no retoma la sesión');
  assert.match(c[2].prompt, /contexto limpio/);
  assert.match(c[2].prompt, /Lo que hiciste en este ticket/);
  assert.equal(bus.ticket(t.id).context, 130_000, 'el de su última ejecución');
});

test('tickets: por debajo de freshAtTokens retoma su sesión, como siempre', async () => {
  const { bus, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_CONTEXT = '40000';
  const d = dispatcher(config, path, bus);
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Raíz' });
  d.start(100);
  try {
    await until(() => bus.ticket(t.id).status === 'done');
  } finally {
    d.stop();
    delete process.env.FAKE_CLAUDE_LOG;
    delete process.env.FAKE_CLAUDE_CONTEXT;
  }
  const c = calls(log);
  assert.equal(c[2].resume, `sess-a-${t.id}`);
  assert.equal(bus.ticket(t.id).context, 40_000);
});

test('chat: pasado compactAtTokens, Foreman la compacta al acabar de responder; su ventana es el máximo del proyecto', async () => {
  const { bus, config, path, dir } = setup({}, { planners: ['a'] });
  const compactLog = join(dir, 'compact.log');
  process.env.FAKE_COMPACT_LOG = compactLog;
  process.env.FAKE_CLAUDE_CONTEXT = '160000';
  const chat = new Chat(bus, config, mcpOf(path), () => {});
  try {
    const one = chat.start('Hola').id;
    await until(() => existsSync(compactLog) && !chat.view(one).compacting && bus.chatConversation(one).compactions.length === 1);
    const conv = bus.chatConversation(one);
    assert.deepEqual([conv.context!.tokens, conv.context!.window], [9000, 200_000]);
  } finally {
    chat.stop();
    delete process.env.FAKE_COMPACT_LOG;
    delete process.env.FAKE_CLAUDE_CONTEXT;
  }
});

test('chat: sin «Compactar sola», Foreman no la compacta', async () => {
  const { bus, config, path, dir } = setup({}, { planners: ['a'] });
  const compactLog = join(dir, 'compact.log');
  process.env.FAKE_COMPACT_LOG = compactLog;
  process.env.FAKE_CLAUDE_CONTEXT = '160000';
  const chat = new Chat(bus, config, mcpOf(path), () => {});
  try {
    const c = bus.startChat({ agent: 'a', body: 'Hola' });
    bus.setChatAutoCompact(c.id, false);
    chat.poke();
    await until(() => bus.chat(c.id).some((m) => m.author === 'a') && !chat.running().length);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(existsSync(compactLog), false);
    assert.equal(bus.chatConversation(c.id).context!.tokens, 160_000);
  } finally {
    chat.stop();
    delete process.env.FAKE_COMPACT_LOG;
    delete process.env.FAKE_CLAUDE_CONTEXT;
  }
});

test('consejeros: pasado compactAtTokens, Foreman la compacta al acabar de responder, como el Chat', async () => {
  const { bus, config, path, dir } = setup({}, { planners: ['a'] });
  const compactLog = join(dir, 'compact.log');
  process.env.FAKE_COMPACT_LOG = compactLog;
  process.env.FAKE_CLAUDE_CONTEXT = '160000';
  const { Advisors } = await import('../src/advisors.ts');
  const advisors = new Advisors(bus, config, mcpOf(path), () => {});
  try {
    const a = advisors.store.save({ name: 'Negocio', role: 'Piensa en el negocio.', model: 'opus' });
    const c = advisors.start(a.id, 'Hola');
    await until(() => existsSync(compactLog) && !advisors.isCompacting(c.id) && advisors.store.conversation(c.id).compactions.length === 1);
    const conv = advisors.store.conversation(c.id);
    assert.deepEqual([conv.context!.tokens, conv.context!.window], [9000, 200_000]);
  } finally {
    advisors.stop();
    delete process.env.FAKE_COMPACT_LOG;
    delete process.env.FAKE_CLAUDE_CONTEXT;
  }
});

test('tickets abiertos de antes: su contexto se lee una vez del log de su última ejecución', async () => {
  const { mkdirSync } = await import('node:fs');
  const { bus, config } = setup();
  const open = ticket(bus, { from: 'human', to: 'a', title: 'Abierto' });
  const fresh = ticket(bus, { from: 'human', to: 'a', title: 'Sin sesión' });
  const db = (bus as any).db;
  const logs = join(dirname(config.db), 'logs');
  mkdirSync(logs, { recursive: true });
  const msg = (n: number, sub?: string) => JSON.stringify({ type: 'assistant', parent_tool_use_id: sub ?? null, message: { usage: { input_tokens: 0, cache_read_input_tokens: n, cache_creation_input_tokens: 0 } } });
  for (const [t, lines] of [[open, [msg(50_000), msg(90_000), msg(300_000, 'toolu_sub')]], [fresh, [msg(70_000)]]] as const) {
    db.prepare("INSERT INTO runs (ticket_id, agent, status, started_at) VALUES (?, 'a', 'ok', ?)").run(t.id, new Date().toISOString());
    const run = Number(db.prepare('SELECT MAX(id) AS id FROM runs').get().id);
    writeFileSync(join(logs, `run-${run}.log`), `# ticket #${t.id}\n$ claude -p\n\n${lines.join('\n')}\n`);
  }
  db.prepare("UPDATE tickets SET session_id = 'sess', status = 'backlog' WHERE id = ?").run(open.id);
  assert.equal(bus.backfillTicketContext(), 1, 'solo los que tienen sesión y aún no tienen contexto');
  assert.equal(bus.ticket(open.id).context, 90_000, 'el último del hilo principal; el subagente no cuenta');
  assert.equal(bus.ticket(fresh.id).context, null, 'sin sesión, la próxima empieza de cero');
  assert.equal(bus.backfillTicketContext(), 0, 'ya leído');
});
