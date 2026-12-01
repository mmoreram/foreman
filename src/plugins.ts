import type { DatabaseSync } from 'node:sqlite';

/**
 * Plugins (specs/plugins.md): services outside Foreman (Instagram first) that a project connects.
 * They come with Foreman: each one brings tools for the agents it is given to, credentials kept in
 * the project's secrets, a standard for the project's files, and whatever goes out (publishing)
 * always passes through the person: what she approves is kept here, with a fingerprint of the
 * content, and only that goes out.
 */

export type PluginId = 'instagram' | 'tiktok' | 'youtube' | 'x' | 'gemini' | 'freesound' | 'jamendo';

/** How Configuración → Plugins groups them, in this order. */
export type PluginCategory = 'social' | 'ai' | 'art';
export const PLUGIN_CATEGORIES: { id: PluginCategory; name: string }[] = [
  { id: 'social', name: 'Redes sociales' },
  { id: 'ai', name: 'Proveedores de IA' },
  { id: 'art', name: 'Arte y efectos' },
];

/** The plugins Foreman has, for the panel. */
export const PLUGINS: { id: PluginId; name: string; category: PluginCategory; description: string }[] = [
  {
    id: 'instagram',
    category: 'social',
    name: 'Instagram',
    description: 'Publica en la cuenta de Instagram del proyecto los posts y los reels que preparan los agentes, después de que los apruebes, y trae sus métricas.',
  },
  {
    id: 'tiktok',
    category: 'social',
    name: 'TikTok',
    description: 'Publica en la cuenta de TikTok del proyecto los vídeos que preparan los agentes, después de que los apruebes, cada uno a una hora al azar dentro de su franja. Lo hace con Chrome y tu sesión, en este ordenador.',
  },
  {
    id: 'youtube',
    category: 'social',
    name: 'YouTube Shorts',
    description: 'Publica en el canal de YouTube del proyecto los vídeos cortos que preparan los agentes, después de que los apruebes, cada uno a una hora al azar dentro de su franja. Lo hace con Chrome y tu sesión, en este ordenador.',
  },
  {
    id: 'x',
    category: 'social',
    name: 'X (Twitter)',
    description: 'Publica en la cuenta de X del proyecto los posts con vídeo que preparan los agentes, después de que los apruebes, cada uno a una hora al azar dentro de su franja. Lo hace con Chrome y tu sesión, en este ordenador.',
  },
  {
    id: 'gemini',
    category: 'ai',
    name: 'Gemini (imágenes)',
    description: 'Da a los agentes que elijas una herramienta para crear imágenes con los modelos de Google (Nano Banana), con tu clave de la API. Cada imagen cuesta dinero de verdad: tiene un máximo al día.',
  },
  {
    id: 'freesound',
    category: 'art',
    name: 'Freesound (sonidos)',
    description: 'Da a los agentes que elijas una herramienta para buscar sonidos en Freesound y guardarlos en el proyecto, solo con licencias libres (CC0, y CC BY si el agente lo pide sabiendo que hay que citar al autor). Con tu clave de la API, gratis.',
  },
  {
    id: 'jamendo',
    category: 'art',
    name: 'Jamendo (música)',
    description: 'Da a los agentes que elijas una herramienta para buscar música en Jamendo (por texto, etiquetas, ritmo, instrumental o con voz) y guardarla en el proyecto, solo con licencias que se pueden usar en un vídeo (CC BY, y CC BY-SA si el agente lo pide), con el crédito de cada canción. Gratis para uso no comercial.',
  },
];

/** The plugins that publish a video with Chrome and the person's session (video.ts): each with its window. */
export const VIDEO_PLUGIN_IDS: string[] = ['tiktok', 'youtube', 'x'];

/** Gemini's image models (gemini.ts has their names and prices); the first is the default. */
export const GEMINI_MODEL_IDS = ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-3-pro-image'] as const;
export const GEMINI_SIZES = ['1K', '2K', '4K'] as const;

/** TikTok's window: posts go out at a random time between these two (local, HH:MM), never at the same time twice. */
export type PostWindow = { from: string; to: string };
export const DEFAULT_WINDOW: PostWindow = { from: '19:00', to: '20:00' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** A window as the person writes it, checked: from before to, at least a quarter of an hour wide. */
export function checkWindow(raw: unknown, where = 'window'): PostWindow {
  const w = raw as { from?: unknown; to?: unknown } | null;
  const from = String(w?.from ?? '');
  const to = String(w?.to ?? '');
  if (!HHMM.test(from) || !HHMM.test(to)) throw new Error(`${where}: dos horas HH:MM, { "from": "19:00", "to": "20:00" }`);
  if (minutes(to) - minutes(from) < 15) throw new Error(`${where}: «to» tiene que ser al menos un cuarto de hora después de «from» (la franja no cruza la medianoche)`);
  return { from, to };
}

/** A plugin in a project's foreman.json, checked and with its defaults. */
export type PluginSettings = {
  /** The agents that get its tools. */
  agents: string[];
  /** TikTok: when its posts go out (a random time inside it) and how many a day at most. */
  window?: PostWindow;
  perDay?: number;
  /** Gemini: the model and the default size of its images (perDay: images a day at most). */
  model?: string;
  size?: string;
  /** YouTube: the project's channel, its id (UC…) or its @handle; opened by its address before anything. */
  channel?: string;
  /**
   * TikTok: its videos carry AI-made content, so Foreman turns on its «AI-generated content» label
   * (unlabelled, TikTok keeps them out of «For You»). On unless the project says `false`.
   */
  aiLabel?: boolean;
  /** TikTok: the place its videos are tagged with («Barcelona»), picked from TikTok's own list. */
  location?: string;
  /** Freesound, Jamendo: the person says the project is non-commercial, so NC licenses can be asked for. */
  nonCommercial?: boolean;
};

/**
 * A YouTube channel as the person gives it: its id (UC…) or an address that carries it
 * (studio.youtube.com/channel/UC…, youtube.com/channel/UC…), or its @handle (or youtube.com/@handle),
 * which Foreman turns into the id from the channel's page before publishing (youtube.ts).
 */
export function youtubeChannel(raw: unknown): string {
  const v = String(raw ?? '').trim();
  const id = v.match(/(?:^|\/channel\/)(UC[\w-]{22})(?:[/?#]|$)/);
  if (id) return id[1];
  const handle = v.match(/^(?:https?:\/\/(?:www\.|m\.)?youtube\.com\/)?@([\w.-]{3,30})\/?(?:[?#].*)?$/);
  if (handle) return `@${handle[1]}`;
  throw new Error('plugins.youtube.channel: el @nombre del canal (@micanal, o https://www.youtube.com/@micanal), su id (UC…) o su dirección en YouTube Studio (https://studio.youtube.com/channel/UC…)');
}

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
    const settings: PluginSettings = { agents: [...new Set(agents as string[])] };
    if (VIDEO_PLUGIN_IDS.includes(id)) {
      settings.window = s.window === undefined ? { ...DEFAULT_WINDOW } : checkWindow(s.window, `plugins.${id}.window`);
      const perDay = s.perDay ?? 1;
      if (!Number.isInteger(perDay) || perDay < 1 || perDay > 10) throw new Error(`plugins.${id}.perDay: cuántos vídeos al día como mucho, de 1 a 10`);
      settings.perDay = perDay;
    }
    if (id === 'tiktok') {
      if (s.aiLabel !== undefined && typeof s.aiLabel !== 'boolean') throw new Error('plugins.tiktok.aiLabel: true si sus vídeos llevan contenido hecho con IA (Foreman les pone la etiqueta, y es lo que hace si no se dice), o false');
      settings.aiLabel = s.aiLabel !== false;
    }
    if (id === 'tiktok' && s.location !== undefined && s.location !== null && s.location !== '') {
      if (typeof s.location !== 'string' || !s.location.trim() || s.location.length > 80) throw new Error('plugins.tiktok.location: el lugar en el que se ubican sus vídeos, como lo busca TikTok («Barcelona»)');
      settings.location = s.location.trim();
    }
    // YouTube: which of the account's channels is the project's (an account may have several).
    if (id === 'youtube' && s.channel !== undefined && s.channel !== null && s.channel !== '') settings.channel = youtubeChannel(s.channel);
    if ((id === 'freesound' || id === 'jamendo') && s.nonCommercial !== undefined) {
      if (typeof s.nonCommercial !== 'boolean') throw new Error(`plugins.${id}.nonCommercial: true si el proyecto es no comercial (deja usar licencias NC), o false`);
      if (s.nonCommercial) settings.nonCommercial = true;
    }
    if (id === 'gemini') {
      const model = s.model ?? GEMINI_MODEL_IDS[0];
      if (!(GEMINI_MODEL_IDS as readonly string[]).includes(model)) throw new Error(`plugins.gemini.model: ${GEMINI_MODEL_IDS.join(', ')}`);
      const size = s.size ?? '1K';
      if (!(GEMINI_SIZES as readonly string[]).includes(size)) throw new Error(`plugins.gemini.size: ${GEMINI_SIZES.join(', ')}`);
      const perDay = s.perDay ?? 30;
      if (!Number.isInteger(perDay) || perDay < 1 || perDay > 500) throw new Error('plugins.gemini.perDay: cuántas imágenes al día como mucho, de 1 a 500');
      Object.assign(settings, { model, size, perDay });
    }
    out[id as PluginId] = settings;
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
-- What an agent asks a Chrome plugin to read (a post's statistics): queued by its MCP server, read by serve, which has the browser.
CREATE TABLE IF NOT EXISTS plugin_reads (
  id INTEGER PRIMARY KEY,
  plugin TEXT NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL,
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS plugin_reads_status ON plugin_reads (plugin, status);
`;

/** A link the person gives (where something already went out): http(s) only, or nothing. */
export function publicUrl(raw: unknown): string | null {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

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

  /** The approvals asked together (video_submit, crosspost.ts), oldest first. */
  group(group: string): Approval[] {
    return this.db.prepare("SELECT * FROM plugin_approvals WHERE json_extract(payload, '$.group') = ? ORDER BY id").all(group).map(toApproval);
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
  set(id: number, status: ApprovalStatus, fields: { hash?: string; slot?: string | null; note?: string | null; result?: Record<string, unknown> | null; payload?: Record<string, unknown>; decided?: boolean } = {}): Approval {
    const at = now();
    const sets: string[] = ['status = ?', 'updated_at = ?'];
    const values: (string | null)[] = [status, at];
    if (fields.hash !== undefined) sets.push('hash = ?'), values.push(fields.hash);
    if (fields.slot !== undefined) sets.push('slot = ?'), values.push(fields.slot);
    if (fields.note !== undefined) sets.push('note = ?'), values.push(fields.note);
    if (fields.result !== undefined) sets.push('result = ?'), values.push(fields.result ? JSON.stringify(fields.result) : null);
    if (fields.payload !== undefined) sets.push('payload = ?'), values.push(JSON.stringify(fields.payload));
    if (fields.decided) sets.push('decided_at = ?'), values.push(at);
    this.db.prepare(`UPDATE plugin_approvals SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    return this.get(id)!;
  }
}
