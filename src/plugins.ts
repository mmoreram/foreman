import type { DatabaseSync } from 'node:sqlite';

/**
 * Plugins (specs/plugins.md): services outside Foreman (Instagram first) that a project connects.
 * They come with Foreman: each one brings tools for the agents it is given to, credentials kept in
 * the project's secrets, a standard for the project's files, and whatever goes out (publishing)
 * always passes through the person: what she approves is kept here, with a fingerprint of the
 * content, and only that goes out.
 */

export type PluginId = 'instagram';

/** The plugins Foreman has, for the panel. */
export const PLUGINS: { id: PluginId; name: string; description: string }[] = [
  {
    id: 'instagram',
    name: 'Instagram',
    description: 'Publica en la cuenta de Instagram del proyecto los posts que preparan los agentes, después de que los apruebes, y trae sus métricas.',
  },
];

/** A plugin in a project's foreman.json, checked and with its defaults. */
export type PluginSettings = {
  /** The agents that get its tools. */
  agents: string[];
};

export type ProjectPlugins = Partial<Record<PluginId, PluginSettings>>;

/**
 * The `plugins` block of a foreman.json: { instagram: { agents? } } (or true). Without agents, the
 * planners get it. The plugin never reads the project's folders: agents hand it what it needs.
 * Plain Error, as the rest of the config.
 */
export function parsePlugins(raw: unknown, agentIds: string[], planners: string[]): ProjectPlugins {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('plugins: tiene que ser un objeto { instagram: { agents? } }');
  const out: ProjectPlugins = {};
  for (const [id, v] of Object.entries(raw as Record<string, any>)) {
    if (!PLUGINS.some((p) => p.id === id)) throw new Error(`plugins: no hay ningún plugin «${id}» (hay: ${PLUGINS.map((p) => p.id).join(', ')})`);
    if (v === false) continue;
    const s = v === true ? {} : v;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`plugins.${id}: tiene que ser un objeto`);
    const agents = s.agents ?? planners;
    if (!Array.isArray(agents) || !agents.every((a: unknown) => typeof a === 'string')) throw new Error(`plugins.${id}.agents: una lista de ids de agente`);
    for (const a of agents) if (!agentIds.includes(a)) throw new Error(`plugins.${id}.agents: no existe el agente «${a}»`);
    out[id as PluginId] = { agents: [...new Set(agents as string[])] };
  }
  return out;
}

// ── What the person approves ────────────────────────────────────────────────────────────────────

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'publishing' | 'published' | 'failed';

export type Approval = {
  id: number;
  plugin: PluginId;
  /** How the project calls it (its own id or path for the post), to recognise it; may be empty. */
  item: string;
  /** What the agent handed over (Instagram: the caption and the names of the copied images). */
  payload: Record<string, any>;
  title: string;
  /** When it goes out (ISO with offset), or null: as soon as it is approved. */
  slot: string | null;
  /** The fingerprint of what was handed over (it can't change: a new request replaces it). */
  hash: string;
  status: ApprovalStatus;
  agent: string | null;
  ticketId: number | null;
  requestedAt: string;
  decidedAt: string | null;
  /** Why she turned it down, or why it went back to her. */
  note: string | null;
  /** What came of publishing it (Instagram: mediaId, permalink) or its error. */
  result: Record<string, unknown> | null;
  updatedAt: string;
};

export const APPROVALS_SCHEMA = `
CREATE TABLE IF NOT EXISTS plugin_approvals (
  id INTEGER PRIMARY KEY,
  plugin TEXT NOT NULL,
  item TEXT NOT NULL,
  title TEXT NOT NULL,
  slot TEXT,
  hash TEXT NOT NULL,
  status TEXT NOT NULL,
  agent TEXT,
  ticket_id INTEGER,
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  note TEXT,
  result TEXT,
  payload TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plugin_approvals_item ON plugin_approvals (plugin, item);
CREATE INDEX IF NOT EXISTS plugin_approvals_status ON plugin_approvals (plugin, status);
`;

const now = () => new Date().toISOString();

const toApproval = (r: Record<string, any>): Approval => ({
  id: Number(r.id),
  plugin: r.plugin,
  item: r.item,
  payload: r.payload ? JSON.parse(r.payload) : {},
  title: r.title,
  slot: r.slot ?? null,
  hash: r.hash,
  status: r.status,
  agent: r.agent ?? null,
  ticketId: r.ticket_id == null ? null : Number(r.ticket_id),
  requestedAt: r.requested_at,
  decidedAt: r.decided_at ?? null,
  note: r.note ?? null,
  result: r.result ? JSON.parse(r.result) : null,
  updatedAt: r.updated_at,
});

/** Statuses an item can only be in once at a time: a new request replaces the old one. */
const LIVE: ApprovalStatus[] = ['pending', 'approved', 'failed'];

/** The approvals of a project's plugins, in its database (plugin_approvals). */
export class Approvals {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** The table as the first version made it (one day, without what was handed over). */
  static migrate(db: DatabaseSync) {
    const columns = new Set(db.prepare('PRAGMA table_info(plugin_approvals)').all().map((c) => String(c.name)));
    if (!columns.has('payload')) db.exec('ALTER TABLE plugin_approvals ADD COLUMN payload TEXT');
  }

  get(id: number): Approval | null {
    const r = this.db.prepare('SELECT * FROM plugin_approvals WHERE id = ?').get(id);
    return r ? toApproval(r) : null;
  }

  list(plugin: PluginId, opts: { status?: ApprovalStatus[]; limit?: number } = {}): Approval[] {
    const where = opts.status?.length ? `AND status IN (${opts.status.map(() => '?').join(', ')})` : '';
    return this.db
      .prepare(`SELECT * FROM plugin_approvals WHERE plugin = ? ${where} ORDER BY id DESC LIMIT ?`)
      .all(plugin, ...(opts.status ?? []), opts.limit ?? 200)
      .map(toApproval);
  }

  /** The live ones (waiting, approved or failed) of the same item: a new request replaces them. */
  live(plugin: PluginId, item: string): Approval[] {
    if (!item) return [];
    return this.db
      .prepare(`SELECT * FROM plugin_approvals WHERE plugin = ? AND item = ? AND status IN (${LIVE.map(() => '?').join(', ')})`)
      .all(plugin, item, ...LIVE)
      .map(toApproval);
  }

  /** Asks the person to approve something. */
  request(input: { plugin: PluginId; item: string; title: string; slot: string | null; hash: string; payload: Record<string, unknown>; agent: string | null; ticketId: number | null }): Approval {
    const at = now();
    const id = this.db
      .prepare('INSERT INTO plugin_approvals (plugin, item, title, slot, hash, payload, status, agent, ticket_id, requested_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.plugin, input.item, input.title, input.slot, input.hash, JSON.stringify(input.payload), 'pending', input.agent, input.ticketId, at, at).lastInsertRowid;
    return this.get(Number(id))!;
  }

  /** Changes its status (and what is passed with it). */
  set(id: number, status: ApprovalStatus, fields: { hash?: string; slot?: string | null; note?: string | null; result?: Record<string, unknown> | null; decided?: boolean } = {}): Approval {
    const at = now();
    const sets: string[] = ['status = ?', 'updated_at = ?'];
    const values: (string | null)[] = [status, at];
    if (fields.hash !== undefined) sets.push('hash = ?'), values.push(fields.hash);
    if (fields.slot !== undefined) sets.push('slot = ?'), values.push(fields.slot);
    if (fields.note !== undefined) sets.push('note = ?'), values.push(fields.note);
    if (fields.result !== undefined) sets.push('result = ?'), values.push(fields.result ? JSON.stringify(fields.result) : null);
    if (fields.decided) sets.push('decided_at = ?'), values.push(at);
    this.db.prepare(`UPDATE plugin_approvals SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    return this.get(id)!;
  }
}
