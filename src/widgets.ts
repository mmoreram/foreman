import type { Bus } from './bus.ts';
import { BusError } from './bus.ts';
import type { Config } from './config.ts';
import { igCounts, pausedText, pauseIfBlocked, readIgSecret } from './instagram.ts';
import type { PluginId } from './plugins.ts';
import { readVideoSecret } from './video.ts';

/**
 * Widgets (specs/widgets.md): small live pieces of a project's top bar. A provider (a plugin today;
 * a machine, the loop's goal, a check… tomorrow) gives data, never markup: the panel draws every
 * widget with the same pieces, so they all look alike and none runs code in the browser. Values
 * that cost something to read (an API call, a page) are read by `serve` in the background, kept in
 * the project's settings and shown from there.
 */

export type WidgetStatus = 'ok' | 'stale' | 'error' | 'off';

/** What the bar draws. */
export type Widget = {
  /** `<provider>:<name>`, e.g. `instagram:account`. */
  id: string;
  /** Who offers it, e.g. `plugin:instagram`. */
  provider: string;
  /** What it is, for the tooltip and screen readers. */
  title: string;
  /** Its icon (a platform's mark, or one of Foreman's) in a flat colour. */
  mark: { icon: string; color: string };
  /** http(s) opens in another tab; `#/…` is a view of the panel, in the same one. */
  href: string | null;
  /** A number (shown short, «1,2 mil») or a short text. */
  value: { n: number; approx: boolean; unit: string } | { text: string } | null;
  /** The tooltip's detail. */
  lines: string[];
  status: WidgetStatus;
  /** When its value was read. */
  readAt: string | null;
};

/** What a source says without reading anything (cheap: called each time the bar is drawn). */
export type WidgetBase = {
  title: string;
  mark: { icon: string; color: string };
  href: string | null;
  /** Who the value belongs to (the account): a value read for another one isn't shown. Null: nothing to read. */
  key: string | null;
  /** Why it doesn't work, if it doesn't (shown off, its link goes where it is fixed). */
  off: string | null;
  lines?: string[];
};

/** One widget a provider offers. */
export type WidgetSource = {
  id: string;
  provider: string;
  /** For Configuración → Widgets. */
  name: string;
  description: string;
  /** Offered now (its plugin is on). */
  offered(): boolean;
  base(): WidgetBase;
  /** Reads its value (network). Without it, the widget has no value. */
  read?: () => Promise<{ n: number; approx?: boolean } | { text: string }>;
  /** The value's unit, for a number. */
  unit?: string;
  /** How often its value is read. */
  everyMinutes?: number;
};

/** What was read, kept in settings.widgetValues. */
type Stored = { key: string; value?: { n: number; approx?: boolean } | { text: string }; at?: string; error?: string; errorAt?: string };
type Prefs = { removed: string[]; order: string[] };

/** A failed read is tried again after this, at most (or the source's own interval, if shorter). */
const RETRY_MINUTES = 30;

/** Each project's widgets: what its providers offer, what the person installed, and their values. */
export class Widgets {
  private bus: Bus;
  private sources: WidgetSource[];
  private changed: () => void;
  private reading = new Set<string>();

  constructor(bus: Bus, sources: WidgetSource[], changed: () => void) {
    this.bus = bus;
    this.sources = sources;
    this.changed = changed;
  }

  private prefs(): Prefs {
    try {
      const p = JSON.parse(this.bus.setting('widgets') ?? '{}');
      return { removed: Array.isArray(p.removed) ? p.removed.map(String) : [], order: Array.isArray(p.order) ? p.order.map(String) : [] };
    } catch {
      return { removed: [], order: [] };
    }
  }

  private savePrefs(p: Prefs) {
    this.bus.setSetting('widgets', JSON.stringify(p));
    this.changed();
  }

  private values(): Record<string, Stored> {
    try {
      return JSON.parse(this.bus.setting('widgetValues') ?? '{}') ?? {};
    } catch {
      return {};
    }
  }

  private store(id: string, s: Stored) {
    this.bus.setSetting('widgetValues', JSON.stringify({ ...this.values(), [id]: s }));
  }

  /** The ones offered now, in the person's order (new ones at the end, in the providers' order). */
  private offered(): WidgetSource[] {
    const { order } = this.prefs();
    const list = this.sources.filter((s) => s.offered());
    const rank = (id: string) => {
      const i = order.indexOf(id);
      return i < 0 ? order.length + this.sources.findIndex((s) => s.id === id) : i;
    };
    return list.sort((a, b) => rank(a.id) - rank(b.id));
  }

  private source(id: string): WidgetSource {
    const s = this.sources.find((x) => x.id === id && x.offered());
    if (!s) throw new BusError(`no hay ningún widget «${id}» en este proyecto (su plugin tiene que estar activado)`);
    return s;
  }

  /** The bar: the installed ones, in order, as it draws them. */
  views(): Widget[] {
    const { removed } = this.prefs();
    return this.offered()
      .filter((s) => !removed.includes(s.id))
      .map((s) => this.view(s));
  }

  /** Configuración → Widgets: every one offered, installed or not. */
  catalog() {
    const { removed } = this.prefs();
    return this.offered().map((s) => ({ ...this.view(s), name: s.name, description: s.description, installed: !removed.includes(s.id), reads: !!s.read, everyMinutes: s.everyMinutes ?? null }));
  }

  private view(s: WidgetSource): Widget {
    const base = s.base();
    const stored = this.values()[s.id];
    const mine = stored && base.key && stored.key === base.key ? stored : null;
    const lines = [...(base.lines ?? [])];
    let status: WidgetStatus = 'ok';
    if (base.off) {
      status = 'off';
      lines.push(base.off);
    } else if (s.read) {
      if (mine?.error && (!mine.at || (mine.errorAt ?? '') > mine.at)) {
        status = mine.value ? 'stale' : 'error';
        lines.push(`No he podido leerlo${mine.errorAt ? ` (${local(mine.errorAt)})` : ''}: ${mine.error}`);
      }
      if (!mine?.value && !mine?.error) lines.push('Todavía sin leer.');
    }
    const v = !base.off && mine?.value ? mine.value : null;
    return {
      id: s.id,
      provider: s.provider,
      title: base.title,
      mark: base.mark,
      href: base.href,
      value: v ? ('text' in v ? { text: v.text } : { n: v.n, approx: !!v.approx, unit: s.unit ?? '' }) : null,
      lines,
      status,
      readAt: v ? (mine?.at ?? null) : null,
    };
  }

  install(id: string) {
    this.source(id);
    const p = this.prefs();
    this.savePrefs({ ...p, removed: p.removed.filter((x) => x !== id) });
    void this.refresh(id).catch(() => {});
  }

  remove(id: string) {
    this.source(id);
    const p = this.prefs();
    this.savePrefs({ ...p, removed: [...new Set([...p.removed, id])] });
  }

  /** One place up or down among the ones offered. */
  move(id: string, by: -1 | 1) {
    this.source(id);
    const ids = this.offered().map((s) => s.id);
    const i = ids.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const p = this.prefs();
    // The ones not offered now keep their place after these.
    this.savePrefs({ ...p, order: [...ids, ...p.order.filter((x) => !ids.includes(x))] });
  }

  /** Reads one now («Actualizar»), or every installed one that can be read. */
  async refresh(id?: string) {
    const list = id ? [this.source(id)] : this.offered().filter((s) => !this.prefs().removed.includes(s.id));
    await Promise.all(list.map((s) => this.read(s)));
  }

  /** In the background: the installed ones whose value is due. */
  async tick(nowMs = Date.now()) {
    const { removed } = this.prefs();
    const values = this.values();
    const due = this.offered().filter((s) => {
      if (!s.read || removed.includes(s.id)) return false;
      const base = s.base();
      if (base.off || !base.key) return false;
      const v = values[s.id];
      if (!v || v.key !== base.key) return true;
      const every = (s.everyMinutes ?? 60) * 60_000;
      const last = Math.max(v.at ? Date.parse(v.at) : 0, v.errorAt ? Date.parse(v.errorAt) : 0);
      const failed = !!v.errorAt && (!v.at || v.errorAt > v.at);
      return nowMs - last >= (failed ? Math.min(every, RETRY_MINUTES * 60_000) : every);
    });
    await Promise.all(due.map((s) => this.read(s)));
  }

  private async read(s: WidgetSource) {
    if (!s.read || this.reading.has(s.id)) return;
    const base = s.base();
    if (base.off || !base.key) return;
    this.reading.add(s.id);
    const was = this.values()[s.id];
    const kept = was && was.key === base.key ? was : { key: base.key };
    try {
      const value = await s.read();
      this.store(s.id, { key: base.key, value, at: new Date().toISOString() });
    } catch (e) {
      this.store(s.id, { ...kept, key: base.key, error: (e as Error).message.slice(0, 300), errorAt: new Date().toISOString() });
    } finally {
      this.reading.delete(s.id);
      this.changed();
    }
  }
}

const local = (iso: string) => new Date(iso).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// ── The platforms' widgets ──────────────────────────────────────────────────────────────────────

/**
 * How the public pages are read: a plain request, as any browser would make it, without the
 * person's session or anything of the project. Replaceable in the tests.
 */
export const widgetNet = {
  async page(url: string, headers: Record<string, string> = {}): Promise<string> {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml',
        ...headers,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`la página respondió ${res.status}`);
    return res.text();
  },
};

/** A count as the platforms abbreviate it: «46.7M», «974K», «1.2B», «12,345». */
export function compactCount(raw: string): { n: number; approx: boolean } | null {
  const m = raw.trim().match(/^([\d.,]+)\s*([KMB])?$/i);
  if (!m) return null;
  const unit = m[2]?.toUpperCase();
  if (!unit) {
    const n = Number(m[1].replace(/[.,]/g, ''));
    return Number.isFinite(n) ? { n, approx: false } : null;
  }
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return { n: Math.round(n * { K: 1e3, M: 1e6, B: 1e9 }[unit as 'K' | 'M' | 'B']), approx: true };
}

/** TikTok's public profile page carries the account's stats in its data: followerCount, exact. */
export function tiktokFollowers(html: string): number | null {
  const m = html.match(/"stats":\{[^{}]*?"followerCount":(\d+)/) ?? html.match(/"followerCount":(\d+)/);
  return m ? Number(m[1]) : null;
}

/**
 * A YouTube channel's page (in English): its header says «46.7M subscribers», rounded as YouTube
 * shows it. The header's own part comes first; failing that, the line «@handle • N subscribers» of
 * that same channel (other channels' cards on the page have their own).
 */
export function youtubeSubscribers(html: string, handle: string | null): { n: number; approx: boolean } | null {
  const header = html.indexOf('pageHeaderRenderer');
  const own = header >= 0 ? html.slice(header).match(/"content":"([\d.,]+[KMB]?) subscribers?"/) : null;
  if (own) return compactCount(own[1]);
  const vanity = handle ?? html.match(/"vanityChannelUrl":"https?:\/\/www\.youtube\.com\/(@[\w.-]+)"/)?.[1] ?? null;
  if (!vanity) return null;
  const esc = vanity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = html.match(new RegExp(`"content":"[^"]{0,4}${esc}[^"]{0,6}\\s•\\s[^\\d"]{0,4}([\\d.,]+[KMB]?) subscribers?`));
  return line ? compactCount(line[1]) : null;
}

/** An account name as the person wrote it («@cuenta», «cuenta», its address), or null if it isn't one. */
export function accountName(raw: string | null | undefined): string | null {
  const v = String(raw ?? '')
    .trim()
    .replace(/^https?:\/\/[^/]+\/+/, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
  return /^[\w.-]{1,40}$/.test(v) ? v : null;
}

const MARK_COLOR: Record<'instagram' | 'tiktok' | 'youtube' | 'x', string> = {
  instagram: '#E4405F',
  tiktok: '#FE2C55',
  youtube: '#FF0000',
  // X's mark is black on white: in the panel, the text's own colour (light or dark theme).
  x: 'currentColor',
};

const FIX = '#/settings/plugins';

/** The «Cuenta» widget of each platform plugin that is on in the project. */
export function platformWidgets(config: Config): WidgetSource[] {
  const on = (id: PluginId) => () => !!config.plugins?.[id];
  const video = (id: 'tiktok' | 'youtube' | 'x') => readVideoSecret(config, id);
  return [
    {
      id: 'instagram:account',
      provider: 'plugin:instagram',
      name: 'Instagram · Cuenta',
      description: 'El logo de Instagram, que abre la cuenta del proyecto, con sus seguidores (de la API de Instagram, cada hora).',
      offered: on('instagram'),
      unit: 'seguidores',
      everyMinutes: 60,
      base: () => {
        const c = readIgSecret(config);
        const mark = { icon: 'instagram', color: MARK_COLOR.instagram };
        if (!c) return { title: 'Instagram', mark, href: FIX, key: null, off: 'La cuenta de Instagram no está conectada: conéctala en Configuración → Plugins.' };
        // On hold (Meta blocked it): not read until the person says it is solved.
        if (c.paused) return { title: `Instagram · @${c.username}`, mark, href: FIX, key: c.userId, off: `${pausedText(c.paused)}.` };
        return { title: `Instagram · @${c.username}`, mark, href: `https://www.instagram.com/${encodeURIComponent(c.username)}/`, key: c.userId, off: null };
      },
      read: async () => {
        const c = readIgSecret(config);
        if (!c) throw new Error('la cuenta no está conectada');
        const n = (
          await igCounts(c).catch((e) => {
            pauseIfBlocked(config, e);
            throw e;
          })
        ).followers_count;
        if (typeof n !== 'number') throw new Error('Instagram no ha dado los seguidores');
        return { n };
      },
    },
    {
      id: 'tiktok:account',
      provider: 'plugin:tiktok',
      name: 'TikTok · Cuenta',
      description: 'El logo de TikTok, que abre la cuenta del proyecto, con sus seguidores (de su perfil público, cada 3 horas).',
      offered: on('tiktok'),
      unit: 'seguidores',
      everyMinutes: 180,
      base: () => {
        const name = accountName(video('tiktok')?.account);
        const mark = { icon: 'tiktok', color: MARK_COLOR.tiktok };
        if (!name) return { title: 'TikTok', mark, href: FIX, key: null, off: 'No sé cuál es la cuenta de TikTok: inicia sesión en Configuración → Plugins → TikTok y escribe su @nombre.' };
        return { title: `TikTok · @${name}`, mark, href: `https://www.tiktok.com/@${encodeURIComponent(name)}`, key: name.toLowerCase(), off: null };
      },
      read: async () => {
        const name = accountName(video('tiktok')?.account);
        if (!name) throw new Error('no sé cuál es la cuenta');
        const n = tiktokFollowers(await widgetNet.page(`https://www.tiktok.com/@${encodeURIComponent(name)}`));
        if (n === null) throw new Error('su perfil público no ha dado los seguidores (TikTok pudo pedir una verificación)');
        return { n };
      },
    },
    {
      id: 'youtube:account',
      provider: 'plugin:youtube',
      name: 'YouTube · Canal',
      description: 'El logo de YouTube, que abre el canal del proyecto, con sus suscriptores (redondeados, como los enseña YouTube; de la página pública del canal, cada 3 horas).',
      offered: on('youtube'),
      unit: 'suscriptores',
      everyMinutes: 180,
      base: () => {
        const ch = youtubeTarget(config);
        const mark = { icon: 'youtube', color: MARK_COLOR.youtube };
        if (!ch) return { title: 'YouTube', mark, href: FIX, key: null, off: 'No sé cuál es el canal: ponlo en Configuración → Plugins → YouTube (su @nombre).' };
        return { title: `YouTube · ${ch.label}`, mark, href: ch.url, key: ch.label.toLowerCase(), off: null };
      },
      read: async () => {
        const ch = youtubeTarget(config);
        if (!ch) throw new Error('no sé cuál es el canal');
        // SOCS: the cookie of «reject all» in the consent page, which otherwise comes first in Europe.
        const r = youtubeSubscribers(await widgetNet.page(ch.url, { Cookie: 'SOCS=CAI' }), ch.label.startsWith('@') ? ch.label : null);
        if (!r) throw new Error('la página del canal no ha dado los suscriptores (puede que los tenga ocultos)');
        return r;
      },
    },
    {
      id: 'x:account',
      provider: 'plugin:x',
      name: 'X · Cuenta',
      description: 'El logo de X, que abre la cuenta del proyecto. Sin seguidores: X no enseña nada sin iniciar sesión.',
      offered: on('x'),
      base: () => {
        const name = accountName(video('x')?.account);
        const mark = { icon: 'x', color: MARK_COLOR.x };
        if (!name) return { title: 'X', mark, href: FIX, key: null, off: 'No sé cuál es la cuenta de X: inicia sesión en Configuración → Plugins → X y escribe su @nombre.' };
        return { title: `X · @${name}`, mark, href: `https://x.com/${encodeURIComponent(name)}`, key: name.toLowerCase(), off: null, lines: ['Sin seguidores: X no los enseña sin iniciar sesión.'] };
      },
    },
  ];
}

/** The project's YouTube channel: the plugin's (@handle or UC…), or the account written when signing in. */
function youtubeTarget(config: Config): { label: string; url: string } | null {
  const set = config.plugins?.youtube?.channel ?? null;
  const ch = set ?? (accountName(readVideoSecret(config, 'youtube')?.account) ? `@${accountName(readVideoSecret(config, 'youtube')?.account)}` : null);
  if (!ch) return null;
  if (ch.startsWith('UC')) return { label: ch, url: `https://www.youtube.com/channel/${ch}` };
  return { label: ch, url: `https://www.youtube.com/${encodeURIComponent(ch).replace('%40', '@')}` };
}
