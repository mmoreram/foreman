import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Token usage: every call Foreman makes to Claude, by model, and what it would cost through the
 * API instead of the subscription (specs/uso.md).
 *
 * `claude -p --output-format stream-json` ends with a `result` event whose `modelUsage` has, per
 * model, the tokens and the list-price cost Claude Code works out (`costUSD`, with the long-context
 * tiers and fast mode the API charges). Those figures are the whole session's so far: a resumed
 * session (the Chat, an advisor, a ticket's later runs) carries its earlier turns. So the store
 * keeps the last totals seen for each session and records the difference. A run cut before its
 * `result` still left its messages, each with its own `usage`: those are added up instead.
 */

export type Tokens = { input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; webSearch: number };
export type ModelUse = Tokens & { model: string; costCli: number | null };
/** Where a call comes from. */
export type UsageSource = 'ticket' | 'chat' | 'advisor' | 'action' | 'ghost' | 'ask' | 'setup';
export type UsageContext = { source: UsageSource; agent?: string | null; ticketId?: number | null; ref?: string | null };

const FIELDS = ['input', 'output', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'webSearch'] as const;
const zero = (): Tokens => ({ input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, webSearch: 0 });

/** Reads the events of one call, as they come. */
export class UsageMeter {
  sessionId: string | null = null;
  private messages = new Map<string, { model: string; usage: Record<string, any> }>();
  private totals: ModelUse[] | null = null;
  /**
   * Told as they come, for the panel's pulse (Bus.tapMeter): each tool the run calls, and the new
   * tokens of each message (input, output and cache writes; cache reads are re-reading, not work).
   */
  tap: ((e: { tool?: { name: string; input: unknown }; tokens?: number }) => void) | null = null;
  private told = new Map<string, number>();

  feed(event: any) {
    if (!event || typeof event !== 'object') return;
    if (typeof event.session_id === 'string' && event.session_id) this.sessionId = event.session_id;
    if (event.type === 'assistant' && event.message?.usage && event.message.id) {
      // The same message comes once per content block: the last one holds its usage.
      this.messages.set(event.message.id, { model: String(event.message.model ?? 'desconocido'), usage: event.message.usage });
      if (this.tap) {
        const u = event.message.usage;
        const total = num(u.input_tokens) + num(u.output_tokens) + num(u.cache_creation_input_tokens);
        const delta = total - (this.told.get(event.message.id) ?? 0);
        this.told.set(event.message.id, total);
        if (delta > 0) this.tap({ tokens: delta });
      }
    }
    if (this.tap && event.type === 'assistant' && Array.isArray(event.message?.content))
      for (const part of event.message.content) if (part?.type === 'tool_use' && part.name !== 'StructuredOutput') this.tap({ tool: { name: String(part.name), input: part.input } });
    if (event.type === 'result' && event.modelUsage && typeof event.modelUsage === 'object') this.totals = fromModelUsage(event.modelUsage);
  }

  /** The session's totals when a `result` came; otherwise this call's messages, added up. */
  take(): { cumulative: boolean; models: ModelUse[] } | null {
    if (this.totals) return { cumulative: true, models: this.totals };
    if (!this.messages.size) return null;
    const by = new Map<string, ModelUse>();
    for (const { model, usage: u } of this.messages.values()) {
      const m = by.get(model) ?? { model, ...zero(), costCli: null };
      const w1h = num(u.cache_creation?.ephemeral_1h_input_tokens);
      const w5m = u.cache_creation ? num(u.cache_creation.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens);
      m.input += num(u.input_tokens);
      m.output += num(u.output_tokens);
      m.cacheWrite5m += w5m;
      m.cacheWrite1h += w1h;
      m.cacheRead += num(u.cache_read_input_tokens);
      m.webSearch += num(u.server_tool_use?.web_search_requests);
      by.set(model, m);
    }
    return { cumulative: false, models: [...by.values()] };
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function fromModelUsage(mu: Record<string, any>): ModelUse[] {
  return Object.entries(mu).map(([model, u]) => {
    const has5m = u && 'cacheCreationEphemeral5mInputTokens' in u;
    return {
      model,
      input: num(u?.inputTokens),
      output: num(u?.outputTokens),
      cacheWrite5m: has5m ? num(u.cacheCreationEphemeral5mInputTokens) : num(u?.cacheCreationInputTokens),
      cacheWrite1h: num(u?.cacheCreationEphemeral1hInputTokens),
      cacheRead: num(u?.cacheReadInputTokens),
      webSearch: num(u?.webSearchRequests),
      costCli: typeof u?.costUSD === 'number' ? u.costUSD : null,
    };
  });
}

// ── Store ──────────────────────────────────────────────────────────────────────────────────────

export const USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS token_usage (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  agent TEXT,
  ticket_id INTEGER,
  ref TEXT,
  session_id TEXT,
  model TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  web_search INTEGER NOT NULL DEFAULT 0,
  cost_cli REAL
);
CREATE INDEX IF NOT EXISTS token_usage_at ON token_usage(at);
CREATE INDEX IF NOT EXISTS token_usage_ticket ON token_usage(ticket_id);
CREATE TABLE IF NOT EXISTS token_sessions (
  session_id TEXT NOT NULL,
  model TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  web_search INTEGER NOT NULL DEFAULT 0,
  cost_cli REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, model)
);
`;

const COLS = ['input', 'output', 'cache_write_5m', 'cache_write_1h', 'cache_read', 'web_search'] as const;

export type UsageRow = Tokens & { at: string; source: UsageSource; agent: string | null; ticketId: number | null; ref: string | null; model: string; costCli: number | null };

/** The usage of one database: a project's bus.db, or Foreman's own for what belongs to none. */
export class UsageStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(USAGE_SCHEMA);
  }

  /** Records what a call used. Returns the rows written (none when nothing new was used). */
  record(ctx: UsageContext, sessionId: string | null, taken: { cumulative: boolean; models: ModelUse[] } | null, at = new Date().toISOString()): number {
    if (!taken) return 0;
    let written = 0;
    for (const cur of taken.models) {
      let d: ModelUse = cur;
      if (sessionId) {
        const prev = this.db.prepare('SELECT * FROM token_sessions WHERE session_id = ? AND model = ?').get(sessionId, cur.model) as Record<string, number> | undefined;
        if (taken.cumulative) {
          // What's new since the last time this session was seen. A field below what was seen
          // (a baseline built from a cut run's messages) counts as nothing new.
          if (prev) {
            d = { ...cur };
            FIELDS.forEach((f, i) => (d[f] = Math.max(0, cur[f] - (prev[COLS[i]] ?? 0))));
            d.costCli = cur.costCli == null ? null : Math.max(0, cur.costCli - (prev.cost_cli ?? 0));
          }
          this.saveSession(sessionId, cur, cur.costCli ?? 0);
        } else {
          // A cut run: its messages are new, and the session's next totals will include them.
          const base = prev ? { ...cur, ...Object.fromEntries(FIELDS.map((f, i) => [f, cur[f] + (prev[COLS[i]] ?? 0)])) } : cur;
          this.saveSession(sessionId, base as ModelUse, prev?.cost_cli ?? 0);
        }
      }
      if (FIELDS.every((f) => !d[f]) && !d.costCli) continue;
      this.db
        .prepare('INSERT INTO token_usage (at, source, agent, ticket_id, ref, session_id, model, input, output, cache_write_5m, cache_write_1h, cache_read, web_search, cost_cli) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(at, ctx.source, ctx.agent ?? null, ctx.ticketId ?? null, ctx.ref ?? null, sessionId, d.model, d.input, d.output, d.cacheWrite5m, d.cacheWrite1h, d.cacheRead, d.webSearch, d.costCli);
      written++;
    }
    return written;
  }

  private saveSession(sessionId: string, t: ModelUse, cost: number) {
    this.db
      .prepare(
        `INSERT INTO token_sessions (session_id, model, input, output, cache_write_5m, cache_write_1h, cache_read, web_search, cost_cli) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, model) DO UPDATE SET input = excluded.input, output = excluded.output, cache_write_5m = excluded.cache_write_5m,
           cache_write_1h = excluded.cache_write_1h, cache_read = excluded.cache_read, web_search = excluded.web_search, cost_cli = excluded.cost_cli`,
      )
      .run(sessionId, t.model, t.input, t.output, t.cacheWrite5m, t.cacheWrite1h, t.cacheRead, t.webSearch, cost);
  }

  /** Every row since `since` (ISO), oldest first. */
  rows(since = ''): UsageRow[] {
    return this.db
      .prepare('SELECT * FROM token_usage WHERE at >= ? ORDER BY at, id')
      .all(since)
      .map((r: Record<string, any>) => ({
        at: r.at, source: r.source, agent: r.agent, ticketId: r.ticket_id, ref: r.ref, model: r.model,
        input: r.input, output: r.output, cacheWrite5m: r.cache_write_5m, cacheWrite1h: r.cache_write_1h, cacheRead: r.cache_read, webSearch: r.web_search, costCli: r.cost_cli,
      }));
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM token_usage').get() as { n: number }).n;
  }

  // ── History from the logs ──

  /**
   * Rebuilds the usage of every call already made, from the logs Foreman kept of each one
   * (`<data>/logs/run-<id>.log`, `chat-…`, `advisor-…`, `action-…`, `ghosts-…`), in order.
   * Runs once per database: before, nothing had been recorded. `runAt` gives a run's end.
   */
  backfill(logsDir: string, runInfo: (id: number) => { agent: string; ticketId: number; at: string | null } | null): number {
    if (!existsSync(logsDir)) return 0;
    const files = readdirSync(logsDir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => ({ f, ...logContext(f, runInfo), mtime: statSync(join(logsDir, f)).mtime.toISOString() }))
      .filter((x) => x.ctx)
      .map((x) => ({ ...x, at: x.at ?? x.mtime }))
      .sort((a, b) => a.at.localeCompare(b.at));
    let n = 0;
    for (const x of files) {
      let text: string;
      try {
        text = readFileSync(join(logsDir, x.f), 'utf8');
      } catch {
        continue;
      }
      if (!text.includes('"usage"') && !text.includes('"modelUsage"')) continue;
      // A log can hold several calls (a run that was cut and resumed): one meter each, split at
      // each `result`.
      let meter = new UsageMeter();
      let fed = false;
      for (const line of text.split('\n')) {
        if (!line.startsWith('{') || !(line.includes('"type":"result"') || (line.includes('"type":"assistant"') && line.includes('"usage"')) || line.includes('"subtype":"init"'))) continue;
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        meter.feed(event);
        fed = true;
        if (event.type === 'result') {
          n += this.record(x.ctx!, meter.sessionId, meter.take(), x.at);
          const session = meter.sessionId;
          meter = new UsageMeter();
          meter.sessionId = session;
          fed = false;
        }
      }
      if (fed) n += this.record(x.ctx!, meter.sessionId, meter.take(), x.at);
    }
    return n;
  }
}

/** What a log file was, from its name. */
function logContext(f: string, runInfo: (id: number) => { agent: string; ticketId: number; at: string | null } | null): { ctx: UsageContext | null; at: string | null } {
  const stamp = (s: string | undefined) => (s ? s.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z') : null);
  const iso = (s: string | null) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);
  let m = f.match(/^run-(\d+)\.log$/);
  if (m) {
    const r = runInfo(Number(m[1]));
    return { ctx: { source: 'ticket', agent: r?.agent ?? null, ticketId: r?.ticketId ?? null, ref: m[1] }, at: r?.at ?? null };
  }
  // chat-<agent>-<conversation>-<when>.log; before conversations, chat-<agent>-<when>.log.
  m = f.match(/^chat-(.+?)-(?:(\d+)-)?(\d{4}-\d{2}-\d{2}T.+Z)\.log$/);
  if (m) return { ctx: { source: 'chat', agent: m[1], ref: m[2] ?? null }, at: iso(stamp(m[3])) };
  m = f.match(/^advisor-(.+)-(\d{4}-.+Z)\.log$/);
  if (m) return { ctx: { source: 'advisor', agent: m[1] }, at: iso(stamp(m[2])) };
  m = f.match(/^action-(.+)-(\d{4}-.+Z)\.log$/);
  if (m) return { ctx: { source: 'action', ref: m[1] }, at: iso(stamp(m[2])) };
  m = f.match(/^ghosts-(.+)-(\d{4}-.+Z)\.log$/);
  if (m) return { ctx: { source: 'ghost', ref: m[1] }, at: iso(stamp(m[2])) };
  return { ctx: null, at: null };
}

const globals = new Map<string, UsageStore>();

/**
 * Foreman's own usage, for the calls that belong to no project (the «Nuevo proyecto» assistant):
 * usage.db in Foreman's folder, next to the project registry.
 */
export function globalUsage(configDir: string): UsageStore {
  let store = globals.get(configDir);
  if (!store) {
    mkdirSync(configDir, { recursive: true });
    const db = new DatabaseSync(join(configDir, 'usage.db'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    store = new UsageStore(db);
    globals.set(configDir, store);
  }
  return store;
}

// ── Prices ─────────────────────────────────────────────────────────────────────────────────────

/** Dollars per million tokens (web search: per request). */
export type Price = { input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; webSearch?: number };
export type Prices = { currency: 'USD'; models: Record<string, Price>; updatedAt: string | null };

const ref = (input: number, output: number, cacheRead: number): Price => ({ input, output, cacheWrite5m: input * 1.25, cacheWrite1h: input * 2, cacheRead, webSearch: 0.01 });

/**
 * List prices to fall back on, only for calls whose cost Claude Code didn't give (a run cut before
 * its end) and for models without a price of the person's. Longest prefix wins.
 */
export const REFERENCE_PRICES: Record<string, Price> = {
  'claude-fable-5': ref(10, 50, 0.25),
  'claude-mythos-5': ref(10, 50, 0.25),
  'claude-opus-5-5': ref(4, 20, 0.2),
  'claude-opus-5': ref(5, 25, 0.5),
  'claude-opus-4': ref(5, 25, 0.5),
  'claude-sonnet-5': ref(2, 10, 0.1),
  'claude-sonnet-4': ref(3, 15, 0.3),
  'claude-haiku-5': ref(0.1, 0.5, 0.01),
  'claude-haiku-4': ref(1, 5, 0.1),
};

/** Foreman's own folder (next to the project registry): prices.json and usage.db. */
export function pricesPath(configDir: string) {
  return join(configDir, 'prices.json');
}

export function loadPrices(path: string): Prices {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const models: Record<string, Price> = {};
    for (const [m, p] of Object.entries(raw.models ?? {})) {
      const v = checkPrice(p);
      if (v) models[m] = v;
    }
    return { currency: 'USD', models, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null };
  } catch {
    return { currency: 'USD', models: {}, updatedAt: null };
  }
}

export function savePrices(path: string, models: Record<string, unknown>): Prices {
  const clean: Record<string, Price> = {};
  for (const [m, p] of Object.entries(models)) {
    if (!/^[a-z0-9][a-z0-9.\-]{1,79}$/i.test(m)) throw new Error(`«${m}» no parece el id de un modelo`);
    if (p == null) continue;
    const v = checkPrice(p);
    if (!v) throw new Error(`precio de ${m}: hacen falta entrada, salida, escritura de caché (5 min y 1 h) y lectura de caché, en dólares por millón de tokens`);
    clean[m] = v;
  }
  const out: Prices = { currency: 'USD', models: clean, updatedAt: new Date().toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

function checkPrice(p: any): Price | null {
  const keys = ['input', 'output', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead'] as const;
  if (!p || typeof p !== 'object' || !keys.every((k) => typeof p[k] === 'number' && p[k] >= 0 && p[k] < 10_000)) return null;
  const v: Price = { input: p.input, output: p.output, cacheWrite5m: p.cacheWrite5m, cacheWrite1h: p.cacheWrite1h, cacheRead: p.cacheRead };
  if (typeof p.webSearch === 'number' && p.webSearch >= 0) v.webSearch = p.webSearch;
  return v;
}

const priceFor = (model: string, table: Record<string, Price>) => {
  if (table[model]) return table[model];
  const key = Object.keys(table)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? table[key] : null;
};

/** With a price: tokens × price. */
export function flatCost(t: Tokens, p: Price): number {
  return (t.input * p.input + t.output * p.output + t.cacheWrite5m * p.cacheWrite5m + t.cacheWrite1h * p.cacheWrite1h + t.cacheRead * p.cacheRead) / 1e6 + t.webSearch * (p.webSearch ?? 0.01);
}

/**
 * What a row would cost through the API, and where the figure comes from: the person's price for
 * that model; else Claude Code's list price (which knows the API's tiers); else the reference.
 */
export function costOf(r: Tokens & { model: string; costCli: number | null }, prices: Prices): { usd: number; basis: 'tabla' | 'claude' | 'referencia' | 'sin precio' } {
  const own = prices.models[r.model];
  if (own) return { usd: flatCost(r, own), basis: 'tabla' };
  if (r.costCli != null) return { usd: r.costCli, basis: 'claude' };
  const p = priceFor(r.model, REFERENCE_PRICES);
  return p ? { usd: flatCost(r, p), basis: 'referencia' } : { usd: 0, basis: 'sin precio' };
}

// ── Summaries ──────────────────────────────────────────────────────────────────────────────────

export type UsageSummary = {
  currency: 'USD';
  since: string | null;
  totals: { today: number; week: number; month: number; all: number };
  tokens: Tokens & { calls: number };
  /** One per day from the first one with usage (or `days` back), local dates. */
  days: { date: string; usd: number; byModel: Record<string, number>; tokens: number }[];
  byModel: (Tokens & { model: string; usd: number; basis: string })[];
  bySource: { source: string; usd: number }[];
  byAgent: { agent: string; usd: number; tokens: number }[];
  topTickets: { ticketId: number; usd: number; tokens: number }[];
  /** Rows whose cost came from the reference or had none. */
  estimated: number;
};

const localDay = (iso: string) => new Date(iso).toLocaleDateString('sv-SE');

export function summarize(rows: UsageRow[], prices: Prices, days = 90): UsageSummary {
  const now = Date.now();
  const today = localDay(new Date(now).toISOString());
  const dayMs = 24 * 3600_000;
  const totals = { today: 0, week: 0, month: 0, all: 0 };
  const tokens = { ...zero(), calls: 0 };
  const byDay = new Map<string, { usd: number; byModel: Record<string, number>; tokens: number }>();
  const byModel = new Map<string, Tokens & { model: string; usd: number; bases: Set<string> }>();
  const bySource = new Map<string, number>();
  const byAgent = new Map<string, { usd: number; tokens: number }>();
  const byTicket = new Map<number, { usd: number; tokens: number }>();
  let estimated = 0;
  for (const r of rows) {
    const { usd, basis } = costOf(r, prices);
    if (basis === 'referencia' || basis === 'sin precio') estimated++;
    const t = r.input + r.output + r.cacheWrite5m + r.cacheWrite1h + r.cacheRead;
    const age = now - Date.parse(r.at);
    totals.all += usd;
    if (localDay(r.at) === today) totals.today += usd;
    if (age < 7 * dayMs) totals.week += usd;
    if (age < 30 * dayMs) totals.month += usd;
    FIELDS.forEach((f) => (tokens[f] += r[f]));
    tokens.calls++;
    const d = byDay.get(localDay(r.at)) ?? { usd: 0, byModel: {}, tokens: 0 };
    d.usd += usd;
    d.tokens += t;
    d.byModel[r.model] = (d.byModel[r.model] ?? 0) + usd;
    byDay.set(localDay(r.at), d);
    const m = byModel.get(r.model) ?? { model: r.model, ...zero(), usd: 0, bases: new Set<string>() };
    FIELDS.forEach((f) => (m[f] += r[f]));
    m.usd += usd;
    m.bases.add(basis);
    byModel.set(r.model, m);
    bySource.set(r.source, (bySource.get(r.source) ?? 0) + usd);
    if (r.agent) {
      const a = byAgent.get(r.agent) ?? { usd: 0, tokens: 0 };
      a.usd += usd;
      a.tokens += t;
      byAgent.set(r.agent, a);
    }
    if (r.ticketId) {
      const k = byTicket.get(r.ticketId) ?? { usd: 0, tokens: 0 };
      k.usd += usd;
      k.tokens += t;
      byTicket.set(r.ticketId, k);
    }
  }
  // Every day from the first with usage, or the last `days`, whichever is shorter; empty days too.
  const first = rows.length ? localDay(rows[0].at) : today;
  const start = new Date(Math.max(Date.parse(`${first}T12:00:00`), now - (days - 1) * dayMs));
  const list: UsageSummary['days'] = [];
  for (let d = new Date(start); localDay(d.toISOString()) <= today; d = new Date(d.getTime() + dayMs)) {
    const key = localDay(d.toISOString());
    if (list.at(-1)?.date === key) continue;
    list.push({ date: key, ...(byDay.get(key) ?? { usd: 0, byModel: {}, tokens: 0 }) });
  }
  const sorted = <T extends { usd: number }>(xs: T[]) => xs.sort((a, b) => b.usd - a.usd);
  return {
    currency: 'USD',
    since: rows[0]?.at ?? null,
    totals,
    tokens,
    days: list,
    byModel: sorted([...byModel.values()].map(({ bases, ...m }) => ({ ...m, basis: [...bases].join(', ') }))),
    bySource: sorted([...bySource].map(([source, usd]) => ({ source, usd }))),
    byAgent: sorted([...byAgent].map(([agent, v]) => ({ agent, ...v }))),
    topTickets: sorted([...byTicket].map(([ticketId, v]) => ({ ticketId, ...v }))).slice(0, 10),
    estimated,
  };
}
