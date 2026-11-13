import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { costOf, loadPrices, savePrices, summarize, UsageMeter, UsageStore } from '../src/usage.ts';

const store = () => new UsageStore(new DatabaseSync(':memory:'));
const result = (session: string, opus: { out: number; cost: number }, extra: Record<string, unknown> = {}) => ({
  type: 'result',
  session_id: session,
  modelUsage: {
    'claude-opus-5-5': { inputTokens: 10, outputTokens: opus.out, cacheReadInputTokens: 1000, cacheCreationEphemeral5mInputTokens: 0, cacheCreationEphemeral1hInputTokens: 50, webSearchRequests: 0, costUSD: opus.cost },
    ...extra,
  },
});
const meterOf = (...events: unknown[]) => {
  const m = new UsageMeter();
  for (const e of events) m.feed(e);
  return m;
};
const record = (s: UsageStore, m: UsageMeter, ctx = { source: 'chat' as const, agent: 'nucleo' }) => s.record(ctx, m.sessionId, m.take());

test('uso: una sesión que se retoma guarda solo lo nuevo de cada vuelta', () => {
  const s = store();
  // The Chat resumes the same session: Claude Code's totals carry the earlier turns.
  record(s, meterOf({ type: 'system', subtype: 'init', session_id: 'a' }, result('a', { out: 100, cost: 2 })));
  record(s, meterOf(result('a', { out: 160, cost: 2.5 })));
  record(s, meterOf(result('a', { out: 400, cost: 4 }, { 'claude-haiku-5-5': { inputTokens: 5, outputTokens: 7, costUSD: 0.01 } })));
  const rows = s.rows();
  assert.deepEqual(
    rows.map((r) => [r.model, r.output, r.costCli]),
    [
      ['claude-opus-5-5', 100, 2],
      ['claude-opus-5-5', 60, 0.5],
      ['claude-opus-5-5', 240, 1.5],
      ['claude-haiku-5-5', 7, 0.01],
    ],
  );
  // Only the first turn had new cache reads and writes; the rest is the same session's.
  assert.equal(rows[1].cacheRead, 0);
  assert.equal(rows[0].cacheWrite1h, 50);
});

test('uso: el mismo resultado dos veces no cuenta dos veces', () => {
  const s = store();
  const m = meterOf(result('b', { out: 50, cost: 1 }));
  record(s, m);
  record(s, meterOf(result('b', { out: 50, cost: 1 })));
  assert.equal(s.rows().length, 1);
});

test('uso: una ejecución cortada suma sus mensajes, y la siguiente vuelta no los repite', () => {
  const s = store();
  const msg = (id: string, out: number) => ({
    type: 'assistant',
    session_id: 'c',
    message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 3, output_tokens: out, cache_read_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 0 } } },
  });
  // The same message comes once per content block: counted once.
  record(s, meterOf(msg('m1', 10), msg('m1', 10), msg('m2', 30)), { source: 'ticket', agent: 'dev' } as any);
  let rows = s.rows();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].output, rows[0].cacheRead, rows[0].cacheWrite5m, rows[0].costCli], [40, 200, 40, null]);
  // Resumed and finished: the session's totals include the cut part.
  record(
    s,
    meterOf({
      type: 'result',
      session_id: 'c',
      modelUsage: { 'claude-sonnet-5-5': { inputTokens: 9, outputTokens: 70, cacheReadInputTokens: 500, cacheCreationEphemeral5mInputTokens: 40, cacheCreationEphemeral1hInputTokens: 0, costUSD: 0.3 } },
    }),
  );
  rows = s.rows();
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[1].output, rows[1].cacheRead, rows[1].cacheWrite5m], [30, 300, 0]);
  // Its cost had no figure before: all of it goes on the turn that finished.
  assert.equal(rows[1].costCli, 0.3);
});

test('uso: el precio propio de un modelo manda; sin él, el de Claude Code; sin ninguno, la referencia', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-'));
  const file = join(dir, 'prices.json');
  assert.deepEqual(loadPrices(file).models, {});
  const row = { model: 'claude-opus-5-5', input: 1_000_000, output: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, webSearch: 0, costCli: 99 };
  assert.deepEqual(costOf(row, loadPrices(file)), { usd: 99, basis: 'claude' });
  assert.deepEqual(costOf({ ...row, costCli: null }, loadPrices(file)), { usd: 24, basis: 'referencia' });
  savePrices(file, { 'claude-opus-5-5': { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 } });
  assert.deepEqual(costOf(row, loadPrices(file)), { usd: 30, basis: 'tabla' });
  assert.throws(() => savePrices(file, { 'claude-opus-5-5': { input: 5 } }), /hacen falta/);
  assert.deepEqual(costOf({ ...row, model: 'otro', costCli: null }, loadPrices(file)), { usd: 0, basis: 'sin precio' });
});

test('uso: el resumen reparte por día, modelo, origen, agente y ticket', () => {
  const s = store();
  const now = new Date().toISOString();
  s.record({ source: 'ticket', agent: 'dev', ticketId: 7 }, 'x', { cumulative: true, models: [{ model: 'claude-opus-5-5', input: 1, output: 2, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 3, webSearch: 0, costCli: 1.5 }] }, now);
  s.record({ source: 'chat', agent: 'nucleo' }, 'y', { cumulative: true, models: [{ model: 'claude-haiku-5-5', input: 1, output: 1, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, webSearch: 0, costCli: 0.5 }] }, now);
  const sum = summarize(s.rows(), { currency: 'USD', models: {}, updatedAt: null });
  assert.equal(sum.totals.today, 2);
  assert.equal(sum.totals.all, 2);
  assert.equal(sum.days.at(-1)!.usd, 2);
  assert.deepEqual(sum.byModel.map((m) => m.model), ['claude-opus-5-5', 'claude-haiku-5-5']);
  assert.deepEqual(sum.bySource, [{ source: 'ticket', usd: 1.5 }, { source: 'chat', usd: 0.5 }]);
  assert.deepEqual(sum.topTickets, [{ ticketId: 7, usd: 1.5, tokens: 6 }]);
  assert.equal(sum.tokens.calls, 2);
});

test('uso: se reconstruye de los logs, en orden, una sola vez por sesión', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-'));
  const logs = join(dir, 'logs');
  mkdirSync(logs);
  const line = (o: unknown) => `${JSON.stringify(o)}\n`;
  // A run that finished twice (its result came twice), and a Chat turn of the old naming.
  writeFileSync(join(logs, 'run-3.log'), `# ticket\n${line({ type: 'system', subtype: 'init', session_id: 'r' })}${line(result('r', { out: 10, cost: 1 }))}${line(result('r', { out: 10, cost: 1 }))}`);
  writeFileSync(join(logs, 'chat-nucleo-2026-11-05T10-08-44-073Z.log'), line(result('k', { out: 5, cost: 0.4 })));
  writeFileSync(join(logs, 'chat-nucleo-4-2026-11-06T10-08-44-073Z.log'), line(result('k', { out: 9, cost: 0.6 })));
  writeFileSync(join(logs, 'notas.txt'), 'nada');
  const s = store();
  const n = s.backfill(logs, (id) => (id === 3 ? { agent: 'dev', ticketId: 12, at: '2026-11-07T09:00:00.000Z' } : null));
  assert.equal(n, 3);
  const rows = s.rows();
  assert.deepEqual(
    rows.map((r) => [r.source, r.agent, r.ticketId, Math.round(r.costCli! * 100) / 100, r.at.slice(0, 10)]),
    [
      ['chat', 'nucleo', null, 0.4, '2026-11-05'],
      ['chat', 'nucleo', null, 0.2, '2026-11-06'],
      ['ticket', 'dev', 12, 1, '2026-11-07'],
    ],
  );
});
