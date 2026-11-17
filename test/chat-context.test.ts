import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { contextOf, windowOf } from '../src/chat.ts';
import { loadConfig } from '../src/config.ts';

test('chat: el contexto sale de los mensajes del hilo principal, la ventana del resultado y las compactaciones de Claude Code', () => {
  const main = { type: 'assistant', parent_tool_use_id: null, message: { usage: { input_tokens: 12, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 2_000, output_tokens: 300 } } };
  assert.equal(contextOf(main).tokens, 42_012);
  assert.equal(contextOf({ ...main, parent_tool_use_id: 'toolu_1' }).tokens, null, 'un subagente no cuenta: tiene su propio contexto');
  assert.equal(contextOf({ type: 'result', modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 }, 'claude-haiku-5-5': { contextWindow: 200_000 } } }).window, 1_000_000);
  assert.deepEqual(contextOf({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 28_208, post_tokens: 3_015 } }).compacted, { trigger: 'manual', before: 28_208, after: 3_015 });
  assert.equal(contextOf({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 1, post_tokens: 0 } }).compacted!.trigger, 'auto');
  assert.equal(windowOf('opus[1m]'), 1_000_000);
  assert.equal(windowOf('sonnet'), 200_000);
});

test('chat: cada conversación guarda su contexto, si compacta sola y cuándo se compactó', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ctx-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }] }));
  const bus = new Bus(loadConfig(path));
  const c = bus.startChat({ agent: 'lead', body: 'Hola' });
  assert.equal(c.autoCompact, true, 'compacta sola por defecto, como hasta ahora');
  assert.equal(c.context, null);
  bus.setChatContext(c.id, 84_000, 200_000);
  assert.deepEqual([bus.chatConversation(c.id).context!.tokens, bus.chatConversation(c.id).context!.window], [84_000, 200_000]);
  bus.addChatCompaction(c.id, { trigger: 'manual', before: 84_000, after: 9_000 });
  const after = bus.chatConversation(c.id);
  assert.equal(after.context!.tokens, 9_000, 'tras compactar, lo que queda');
  assert.equal(after.context!.window, 200_000, 'la ventana no cambia');
  assert.deepEqual(after.compactions.map((x) => [x.trigger, x.before, x.after]), [['manual', 84_000, 9_000]]);
  bus.setChatAutoCompact(c.id, false);
  assert.equal(bus.chatConversation(c.id).autoCompact, false);
});

test('chat: «Compactar ahora» manda /compact a su conversación y apunta lo que queda', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ctx-'));
  const path = join(dir, 'foreman.json');
  const fake = join(dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
  const log = join(dir, 'compact.log');
  process.env.FAKE_COMPACT_LOG = log;
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: fake, planners: ['lead'], agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }] }));
  const config = loadConfig(path);
  const bus = new Bus(config);
  const { Chat } = await import('../src/chat.ts');
  const chat = new Chat(bus, config, ['true'], () => {});
  const c = bus.startChat({ agent: 'lead', body: 'Hola' });
  assert.throws(() => chat.compact(c.id), /todavía no tiene nada que compactar/);
  (bus as any).db.prepare('UPDATE chat_conversations SET session_id = ? WHERE id = ?').run('sesion-chat', c.id);
  bus.markChatSeen(c.id, Number.MAX_SAFE_INTEGER);
  const done = chat.compact(c.id);
  assert.equal(chat.view(c.id).compacting, true);
  assert.throws(() => chat.compact(c.id), /ya se está compactando/);
  await done;
  delete process.env.FAKE_COMPACT_LOG;
  const after = bus.chatConversation(c.id);
  assert.deepEqual(after.compactions.map((x) => [x.trigger, x.before, x.after]), [['manual', 84000, 9000]]);
  assert.equal(after.context!.tokens, 9000);
  assert.equal(chat.view(c.id).compacting, false);
  const args: string[] = JSON.parse(readFileSync(log, 'utf8').trim()).args;
  assert.equal(args[args.indexOf('--resume') + 1], 'sesion-chat');
  chat.stop();
});

test('consejeros: cada conversación guarda su contexto, compacta sola o a mano, como el Chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ctx-'));
  const path = join(dir, 'foreman.json');
  const fake = join(dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
  const log = join(dir, 'compact.log');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: fake, planners: ['lead'], agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }] }));
  const config = loadConfig(path);
  const bus = new Bus(config);
  const { Advisors } = await import('../src/advisors.ts');
  const advisors = new Advisors(bus, config, ['true'], () => {});
  advisors.hold = true;
  try {
    const a = advisors.store.save({ name: 'Negocio', role: 'Piensa en el negocio.', model: 'opus' });
    const c = advisors.store.start(a.id, 'Hola');
    const fresh = advisors.store.conversation(c.id);
    assert.deepEqual([fresh.autoCompact, fresh.context, fresh.compactions], [true, null, []], 'compacta sola por defecto');
    advisors.store.setContext(c.id, 84_000, 200_000);
    assert.equal(advisors.store.conversation(c.id).context!.tokens, 84_000);
    advisors.store.setAutoCompact(c.id, false);
    assert.equal(advisors.store.conversation(c.id).autoCompact, false);
    assert.throws(() => advisors.compact(c.id), /todavía no tiene nada que compactar/);
    advisors.store.setSession(c.id, 'sesion-consejero');
    process.env.FAKE_COMPACT_LOG = log;
    const done = advisors.compact(c.id);
    assert.equal(advisors.isCompacting(c.id), true);
    assert.throws(() => advisors.compact(c.id), /ya se está compactando/);
    await done;
    delete process.env.FAKE_COMPACT_LOG;
    const after = advisors.store.conversation(c.id);
    assert.deepEqual(after.compactions.map((x) => [x.trigger, x.before, x.after]), [['manual', 84000, 9000]]);
    assert.deepEqual([after.context!.tokens, after.context!.window], [9000, 200_000]);
    assert.equal(advisors.isCompacting(c.id), false);
    const args: string[] = JSON.parse(readFileSync(log, 'utf8').trim()).args;
    assert.equal(args[args.indexOf('--resume') + 1], 'sesion-consejero');
    assert.equal(args[args.indexOf('--model') + 1], 'opus');
  } finally {
    advisors.stop();
  }
});
