import { live } from './kept.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BusError, FOREMAN, type Bus } from './bus.ts';
import type { Config } from './config.ts';
import { secretsDir } from './machines.ts';
import { Permissions, type Permission } from './permissions.ts';
import { Approvals, DEFAULT_WINDOW, publicUrl, type Approval, type PluginSettings, type PostWindow } from './plugins.ts';
import { formatLocal, localDate, zonedToUtc } from './schedule.ts';
import { pause, StudioBrowser, StudioError } from './studio.ts';

/**
 * Video posts (specs/plugins.md): what every plugin that publishes a video shares. A video is a
 * file in the project, recognised by its first bytes, never outside the project.
 */

/** What a video file is, from its first bytes: MP4, QuickTime or WebM; null if none. */
export function videoKind(head: Buffer): 'mp4' | 'mov' | 'webm' | null {
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return head.toString('latin1', 8, 12) === 'qt  ' ? 'mov' : 'mp4';
  return null;
}

export const VIDEO_EXT: Record<string, string> = { mp4: '.mp4', mov: '.mov', webm: '.webm' };
export const VIDEO_TYPE: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

export type VideoFile = { path: string; bytes: number; kind: string };

/**
 * A video in the project, checked: inside it, a file, of one of `kinds` and at most `maxBytes`.
 * Adds what is wrong to `problems`, in words; gives back the file (relative to the root) or null.
 */
export function checkVideoFile(config: Config, raw: unknown, problems: string[], opts: { maxBytes: number; kinds: string[] }): VideoFile | null {
  const p = typeof raw === 'string' ? raw.trim() : '';
  if (!p) return problems.push('falta «video», la ruta del vídeo en el proyecto'), null;
  let real: string;
  try {
    real = realpathSync(resolve(config.root, p));
  } catch {
    return problems.push(`no existe el vídeo ${p}`), null;
  }
  const rel = relative(realpathSync(config.root), real);
  if (rel.startsWith('..') || isAbsolute(rel)) return problems.push(`${p} no está dentro del proyecto`), null;
  if (!statSync(real).isFile()) return problems.push(`${p} no es un fichero`), null;
  const bytes = statSync(real).size;
  const head = Buffer.alloc(16);
  const fd = openSync(real, 'r');
  readSync(fd, head, 0, 16, 0);
  closeSync(fd);
  const kind = videoKind(head);
  const names: Record<string, string> = { mp4: 'MP4', mov: 'MOV', webm: 'WebM' };
  const list = opts.kinds.map((k) => names[k]);
  if (!kind || !opts.kinds.includes(kind)) problems.push(`${p} no es un vídeo ${list.length > 1 ? `${list.slice(0, -1).join(', ')} ni ${list.at(-1)}` : list[0]}`);
  if (bytes > opts.maxBytes) problems.push(`${p} pesa ${Math.round(bytes / 1024 / 1024)} MB (como mucho ${opts.maxBytes / 1024 / 1024} MB)`);
  return { path: rel.split(sep).join('/'), bytes, kind: kind ?? extname(real).slice(1) };
}

/** A video's cover (its thumbnail): a JPEG or PNG of the project, as small as the platforms take it. */
export const COVER = { maxBytes: 2 * 1024 * 1024 };
export type CoverFile = { path: string; bytes: number; kind: 'jpg' | 'png' };
export const COVER_TYPE: Record<string, string> = { '.jpg': 'image/jpeg', '.png': 'image/png' };

/** What an image is, from its first bytes. */
export function imageKind(head: Buffer): 'jpg' | 'png' | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (head.length >= 8 && head.readUInt32BE(0) === 0x89504e47) return 'png';
  return null;
}

/** A cover in the project, checked like the video: inside it, a file, JPEG (or PNG where `kinds` says) and up to 2 MB. */
export function checkCoverFile(config: Config, raw: unknown, problems: string[], kinds: ('jpg' | 'png')[] = ['jpg', 'png']): CoverFile | null {
  const p = typeof raw === 'string' ? raw.trim() : '';
  if (!p) return null;
  let real: string;
  try {
    real = realpathSync(resolve(config.root, p));
  } catch {
    return problems.push(`no existe la miniatura ${p}`), null;
  }
  const rel = relative(realpathSync(config.root), real);
  if (rel.startsWith('..') || isAbsolute(rel)) return problems.push(`${p} no está dentro del proyecto`), null;
  if (!statSync(real).isFile()) return problems.push(`${p} no es un fichero`), null;
  const buf = readFileSync(real);
  const kind = imageKind(buf);
  if (!kind || !kinds.includes(kind)) problems.push(`la miniatura ${p} tiene que ser ${kinds.length > 1 ? 'un JPEG o un PNG' : 'un JPEG'}`);
  if (buf.length > COVER.maxBytes) problems.push(`la miniatura ${p} pesa más de 2 MB`);
  return { path: rel.split(sep).join('/'), bytes: buf.length, kind: kind ?? 'jpg' };
}

// ── Video plugins that publish with Chrome and the person's session ─────────────────────────────
//
// TikTok, YouTube (Shorts) and X: none of them lets a tool like this one publish publicly with
// its API without an audit, so Foreman publishes as the person would, with Chrome on this computer
// and the session she started herself in a profile of its own (studio.ts). Against their terms:
// the person chose it knowing that, for her own accounts. What is common lives here; what each
// page is like, in its driver (tiktok.ts, youtube.ts, x.ts).

export type VideoPluginId = 'tiktok' | 'youtube' | 'x';
export const VIDEO_PLUGINS: VideoPluginId[] = ['tiktok', 'youtube', 'x'];

/** A text the platform publishes with the video (TikTok's caption, YouTube's title and description, X's post). */
export type TextField = {
  key: string;
  /** What the person reads next to it in the panel. */
  label: string;
  /** For the agents (the standard and the tools' schema). */
  describe: string;
  max: number;
  required: boolean;
  /** How the platform counts it (by default, characters as a person sees them). */
  count?: (s: string) => number;
  /** A single line (a title). */
  oneLine?: boolean;
  /** Anything else it won't take, in words; null if fine. */
  check?: (s: string) => string | null;
};

/** What a driver gets to compose a post: the sealed file, the texts, and how to say where it is or stop. */
export type ComposeCtx = {
  file: string;
  /** The sealed cover, if the post has one; the driver puts it where the platform lets, or says why not with `coverNote`. */
  cover: string | null;
  coverNote: (why: string) => void;
  /** Something that went out differently from the project's settings (no location), without stopping it. */
  warn: (what: string) => void;
  fields: Record<string, string>;
  settings: PluginSettings;
  stage: (s: string) => void;
  stop: (message: string) => Promise<never>;
};

/** What a platform is like: its video, its texts and its pages. Everything else is common (VideoPublisher). */
export type VideoDriver = {
  id: VideoPluginId;
  name: string;
  video: { maxBytes: number; kinds: string[]; maxSeconds: number | null; spec: string };
  fields: TextField[];
  /** The field that identifies it on the account (it is looked for in the list of posts). */
  matchField: string;
  /** Its finders (studio.ts): loggedOut, done and captcha at least, with what compose and submit use. */
  finders: string;
  loginUrl: () => string;
  /** Opened first: where it is checked that the session is still there. */
  homeUrl: () => string;
  /** Where its session cookie lives, and its names. */
  session: { url: () => string; cookies: string[] };
  /** What a person who signs in does, for the panel. */
  loginHelp: string;
  /** Whether it is already on the account: its address if so, null if not, 'unknown' if the list couldn't be read. */
  findPosted: (b: StudioBrowser, fields: Record<string, string>, settings: PluginSettings) => Promise<{ url: string | null } | null | 'unknown'>;
  /** What the person still has to set before anything can go out (YouTube: which channel), in words; null if nothing. */
  notReady?: (settings: PluginSettings | null) => string | null;
  /** Up to the moment of publishing, without publishing: upload the video, write the texts, make it public. */
  compose: (b: StudioBrowser, ctx: ComposeCtx) => Promise<void>;
  /** Presses «Publicar». False if it can't find it. */
  submit: (b: StudioBrowser) => Promise<boolean>;
  /** Once it went out: its address, if the page shows it right there (otherwise it is looked for with findPosted). */
  postedUrl?: (b: StudioBrowser) => Promise<string | null>;
  /** Whether it can take a cover, and what to say of it to the agents: 'yes', 'maybe' (when the page offers it) or 'no'. */
  cover: { can: 'yes' | 'maybe' | 'no'; note: string };
  /**
   * A post's statistics (the stats tool), read from its public page with the project's Chrome:
   * `postUrl` gives the address to read from any address of one of its posts (null if it isn't one),
   * `read` reads them there.
   */
  stats: { postUrl: (url: string) => string | null; read: (b: StudioBrowser, url: string) => Promise<PostStats> };
};

/** What a post's page says of it: each count, null when the page doesn't show it. */
export type StatKey = 'views' | 'likes' | 'comments' | 'shares' | 'saves' | 'reposts' | 'replies' | 'bookmarks';
export type PostStats = { counts: Partial<Record<StatKey, number | null>>; author?: string | null; published?: string | null; title?: string | null };
export const STAT_LABEL: Record<StatKey, string> = {
  views: 'visualizaciones',
  likes: 'me gusta',
  comments: 'comentarios',
  shares: 'compartidos',
  saves: 'guardados',
  reposts: 'reposts',
  replies: 'respuestas',
  bookmarks: 'guardados',
};
/** One post asked for: Foreman's (its approval, whose address may still be unknown) or any address. */
type StatsTarget = { approval?: number; title?: string; url: string | null; fields?: Record<string, string> };
type StatsResult = StatsTarget & { stats?: PostStats; error?: string; at?: string };

/** How long a stats tool waits for serve to take its read, and to finish it. */
export const statsLimits = { pickMs: 2 * 60_000, readMs: 6 * 60_000 };

export function statsText(d: VideoDriver, results: StatsResult[]): string {
  const n = (v: number) => v.toLocaleString('es-ES');
  const lines = results.map((x) => {
    const who = `${x.approval ? `${x.approval} «${x.title}» ` : ''}${x.url ?? ''}`.trim();
    if (x.error) return `- ${who}: no he podido leerlas: ${x.error}`;
    const c = x.stats!.counts;
    const parts = (Object.keys(STAT_LABEL) as StatKey[]).filter((k) => c[k] != null).map((k) => `${n(c[k]!)} ${STAT_LABEL[k]}`);
    const more = [x.stats!.author ? `de @${x.stats!.author.replace(/^@/, '')}` : '', x.stats!.published ? `publicado ${x.stats!.published.slice(0, 10)}` : ''].filter(Boolean).join(', ');
    return `- ${who}${more ? ` (${more})` : ''}: ${parts.join(', ') || 'su página no enseña ninguna cifra'}.`;
  });
  return `${d.name}, leídas ahora (${new Date().toISOString()}):\n${lines.join('\n')}`;
}

export const norm = (s: string) => s.replace(/[​-‍﻿]/g, '').replace(/\s+/g, ' ').trim();
const graphemes = (s: string) => [...new Intl.Segmenter('es', { granularity: 'grapheme' }).segment(s)].length;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const DATE = /^\d{4}-\d\d-\d\d$/;
export const VT = { title: 120, ref: 300 };

/** How long an MP4 or MOV lasts, in seconds, from its movie header (mvhd); null if it can't tell. */
export function mp4Seconds(buf: Buffer): number | null {
  let at = buf.indexOf('mvhd');
  while (at >= 4) {
    const v = buf[at + 4];
    const p = at + 8;
    if (v === 0 && p + 16 <= buf.length) {
      const scale = buf.readUInt32BE(p + 8);
      if (scale) return buf.readUInt32BE(p + 12) / scale;
    } else if (v === 1 && p + 28 <= buf.length) {
      const scale = buf.readUInt32BE(p + 16);
      if (scale) return Number(buf.readBigUInt64BE(p + 20)) / scale;
    }
    at = buf.indexOf('mvhd', at + 4);
  }
  return null;
}

/** A video post as an agent hands it over, checked. */
export type VideoPost = { title: string; fields: Record<string, string>; day: string | null; ref: string; video: VideoFile | null; seconds: number | null; cover: CoverFile | null };

/** Checks a video post against the platform's standard. Gives back the post and everything that is wrong, in words. */
export function checkVideoPost(d: VideoDriver, config: Config, raw: Record<string, unknown>, nowMs = Date.now()): { post: VideoPost; problems: string[] } {
  const problems: string[] = [];
  const title = text(raw.title);
  if (!title) problems.push('falta «title», un nombre corto para reconocerlo');
  else if (title.length > VT.title) problems.push(`«title» como mucho ${VT.title} caracteres`);
  const ref = text(raw.ref);
  if (ref.length > VT.ref) problems.push(`«ref» como mucho ${VT.ref} caracteres`);
  const fields: Record<string, string> = {};
  for (const f of d.fields) {
    const v = typeof raw[f.key] === 'string' ? (raw[f.key] as string).replace(/\r\n/g, '\n').trim() : '';
    fields[f.key] = v;
    if (!v) {
      if (f.required) problems.push(`falta «${f.key}», ${f.describe.charAt(0).toLowerCase()}${f.describe.slice(1).replace(/\.$/, '')}`);
      continue;
    }
    const n = (f.count ?? graphemes)(v);
    if (n > f.max) problems.push(`«${f.key}» tiene ${n} caracteres (como mucho ${f.max}${f.count ? `, contando como cuenta ${d.name}` : ''})`);
    if (f.oneLine && v.includes('\n')) problems.push(`«${f.key}» va en una sola línea`);
    const bad = f.check?.(v);
    if (bad) problems.push(bad);
  }
  const day = text(raw.day) || null;
  if (day && (!DATE.test(day) || Number.isNaN(Date.parse(day)))) problems.push(`«day: ${day}» tiene que ser una fecha AAAA-MM-DD`);
  else if (day && day < localDate(nowMs, config.timezone)) problems.push(`«day: ${day}» ya ha pasado`);
  const video = checkVideoFile(config, raw.video, problems, d.video);
  let seconds: number | null = null;
  if (video && (video.kind === 'mp4' || video.kind === 'mov') && d.video.maxSeconds) {
    seconds = mp4Seconds(readFileSync(resolve(config.root, video.path)));
    if (seconds != null && seconds > d.video.maxSeconds) problems.push(`${video.path} dura ${Math.round(seconds)} s (en ${d.name}, como mucho ${d.video.maxSeconds} s)`);
  }
  const cover = checkCoverFile(config, raw.cover, problems);
  return { post: { title, fields, day, ref, video, seconds, cover }, problems };
}

/** The texts of an approval, in the driver's order (as they were handed over). */
export const fieldsOf = (d: VideoDriver, a: Approval): Record<string, string> => Object.fromEntries(d.fields.map((f) => [f.key, String(a.payload[f.key] ?? '')]));

/** The fingerprint of a video post: its texts, its day and the video's bytes. (TikTok's, with only its caption, is the one it always had.) */
export function videoHash(fields: Record<string, string>, day: string | null, video: Buffer, cover: Buffer | null = null): string {
  const h = createHash('sha256').update(JSON.stringify({ ...fields, day })).update(video);
  if (cover) h.update('cover').update(cover);
  return h.digest('hex').slice(0, 32);
}

/** Foreman's copy of what an approval goes out with, by the project's database. */
export const videoCopyDir = (config: Config, plugin: VideoPluginId, id: number) => join(dirname(config.db), 'plugins', plugin, String(id));

/** Whether Foreman's copy is still what was asked for (agents can write where it lives): checked on approving and before publishing. */
function intact(d: VideoDriver, config: Config, a: Approval): boolean {
  const dir = videoCopyDir(config, d.id, a.id);
  const file = join(dir, String(a.payload.video ?? ''));
  if (!a.payload.video || !existsSync(file)) return false;
  const cover = a.payload.cover ? join(dir, String(a.payload.cover)) : null;
  if (cover && !existsSync(cover)) return false;
  return videoHash(fieldsOf(d, a), (a.payload.day as string | null) ?? null, readFileSync(file), cover ? readFileSync(cover) : null) === a.hash;
}

// ── When it goes out: a random time inside the window ───────────────────────────────────────────

const minuteOfDay = (ms: number, tz: string) => {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
  return Number(p.slice(0, 2)) * 60 + Number(p.slice(3, 5));
};

/** The window of the day of an instant: when it starts and ends, as instants. */
export function windowOf(ms: number, w: PostWindow, tz: string): { start: number; end: number } {
  const d = localDate(ms, tz);
  return { start: zonedToUtc(d, w.from, tz), end: zonedToUtc(d, w.to, tz) };
}

/**
 * When a video goes out: a random instant inside the window, on `day` (or the first day it fits),
 * never on a day that already has `perDay` and never at the time of day of the latest ones
 * (at least 4 minutes from each), nor less than 10 minutes from now.
 */
export function pickSlot(input: { window: PostWindow; perDay: number; tz: string; taken: string[]; day: string | null; nowMs?: number; rand?: () => number }): string {
  const { window: w, perDay, tz } = input;
  const nowMs = input.nowMs ?? Date.now();
  const rand = input.rand ?? Math.random;
  const takenMs = input.taken.map((s) => Date.parse(s)).filter((n) => !Number.isNaN(n));
  const recent = [...takenMs].sort((a, b) => b - a).slice(0, 7).map((ms) => minuteOfDay(ms, tz));
  const today = localDate(nowMs, tz);
  let day = input.day && input.day > today ? input.day : today;
  for (let i = 0; i < 120; i++, day = localDate(zonedToUtc(day, '12:00', tz) + 86_400_000, tz)) {
    const sameDay = takenMs.filter((ms) => localDate(ms, tz) === day);
    if (sameDay.length >= perDay) continue;
    const start = zonedToUtc(day, w.from, tz);
    const end = zonedToUtc(day, w.to, tz);
    const earliest = Math.max(start, nowMs + 10 * 60_000);
    if (earliest >= end - 60_000) continue;
    const fits = (t: number) => {
      const m = minuteOfDay(t, tz);
      return !recent.some((r) => Math.abs(r - m) < 4) && !sameDay.some((ms) => Math.abs(ms - t) < 20 * 60_000);
    };
    for (let tries = 0; tries < 20; tries++) {
      const t = Math.floor((earliest + rand() * (end - earliest)) / 1000) * 1000;
      if (fits(t)) return new Date(t).toISOString();
    }
    // A crowded window: a random one of the minutes still free in it, before giving up on the day.
    const free: number[] = [];
    for (let t = Math.ceil(earliest / 60_000) * 60_000; t < end; t += 60_000) if (fits(t)) free.push(t);
    if (free.length) return new Date(free[Math.min(free.length - 1, Math.floor(rand() * free.length))] + Math.floor(rand() * 59) * 1000).toISOString();
  }
  throw new BusError(`no encuentro hueco en la franja de ${w.from} a ${w.to} en los próximos 120 días`);
}

// ── The session ─────────────────────────────────────────────────────────────────────────────────

/** The session: which account it is (as the person named it) and what Foreman knows of it. Never the cookies: those stay in Chrome's profile. */
export type VideoSecret = { account: string | null; connectedAt: string; checkedAt: string; sessionExpires: string | null; lastError: string | null; off?: string | null };

const secretFile = (config: Config, id: VideoPluginId) => join(secretsDir(config), 'plugins', `${id}.json`);
/** Chrome's profile for the project's account on a platform: the session lives here, with the secrets. */
export const videoProfile = (config: Config, id: VideoPluginId) => join(secretsDir(config), 'plugins', `${id}-chrome`);

/** The session as Foreman uses it: none while disconnected (see kept.ts). */
export function readVideoSecret(config: Config, id: VideoPluginId): VideoSecret | null {
  return live(keptVideoSecret(config, id));
}
/** The session as it is kept, disconnected or not. */
export function keptVideoSecret(config: Config, id: VideoPluginId): VideoSecret | null {
  try {
    return JSON.parse(readFileSync(secretFile(config, id), 'utf8')) as VideoSecret;
  } catch {
    return null;
  }
}
export function writeVideoSecret(config: Config, id: VideoPluginId, s: VideoSecret | null) {
  const file = secretFile(config, id);
  if (!s) return void rmSync(file, { force: true });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
}

// ── The agents' tools ───────────────────────────────────────────────────────────────────────────

export const videoLabel: Record<string, string> = {
  pending: 'esperando la aprobación de la persona',
  approved: 'aprobado',
  rejected: 'rechazado',
  withdrawn: 'cancelado',
  publishing: 'publicándose',
  published: 'publicado',
  failed: 'falló al publicar',
};

export function videoLine(a: Approval, tz: string): string {
  const r = a.result as { url?: string | null; error?: string } | null;
  const when =
    (a.status === 'approved' || a.status === 'publishing') && a.slot
      ? a.payload.now ? ' para publicarlo ya' : ` para el ${formatLocal(Date.parse(a.slot), tz)}`
      : a.status === 'pending' && a.payload.permission ? ' (pedido publicarlo ya: espera su permiso)' : a.status === 'pending' && a.payload.day ? ` (el ${a.payload.day})` : '';
  const extra = a.status === 'published' ? (r?.url ? ` → ${r.url}` : '') : a.status === 'failed' && r?.error ? `: ${r.error}` : (a.status === 'rejected' || a.status === 'withdrawn') && a.note ? `: «${a.note}»` : '';
  return `${a.id} «${a.title}»${a.item ? ` (${a.item})` : ''} — ${videoLabel[a.status] ?? a.status}${when}${extra}`;
}

export function videoStandardText(d: VideoDriver, s: PluginSettings): string {
  const w = s.window ?? DEFAULT_WINDOW;
  const t = (n: string) => `${d.id}_${n}`;
  return `Qué es un vídeo de ${d.name} para Foreman. Tu proyecto guarda sus vídeos donde y como quiera; para publicar uno se lo pasas a Foreman con ${t('submit')}, con estos datos:

- title: un nombre corto para reconocerlo en el panel (como mucho ${VT.title} caracteres). No se publica.
${d.fields.map((f) => `- ${f.key}${f.required ? '' : ' (opcional)'}: ${f.describe} Como mucho ${f.max} caracteres${f.count ? `, contados como los cuenta ${d.name}` : ''}.`).join('\n')}
- video: la ruta del vídeo en el proyecto (relativa a su raíz). ${d.video.spec}
- cover (opcional): la miniatura, una imagen del proyecto (JPEG o PNG de hasta 2 MB, con la misma proporción que el vídeo: 1080×1920 para uno vertical). ${d.cover.note.replace(/\.?$/, '.')}
- day (opcional): el día en que debe salir, AAAA-MM-DD. Sin él, el primero en que quepa.
- ref (opcional): cómo lo llama tu proyecto (su carpeta, su id). Una petición nueva con la misma ref sustituye a la anterior.

La hora no la eliges: Foreman lo publica a una hora al azar entre las ${w.from} y las ${w.to} (hora del proyecto), distinta cada vez, y como mucho ${s.perDay ?? 1} al día. La elige cuando la persona lo aprueba, y te llega.
La excepción es una orden expresa de la persona («súbelo ya», «publícalo ahora»): entonces pásale now: true a ${t('submit')} (o, si ya lo habías pedido, usa ${t('publish_now')} con su número). Foreman le pide permiso con un aviso en el panel y, en cuanto ella lo concede, lo publica, fuera de la franja y del máximo al día. Solo con una orden suya: nunca porque te parezca buena idea.
Foreman copia el vídeo al pedirlo: lo que la persona aprueba es esa copia, y es lo que sale. Si cambias algo después, vuelve a pedirlo con la misma ref.
Lo que pase (aprobado con su hora, rechazado con su motivo, publicado, fallido) te llega como nota en el ticket desde el que lo pediste. Apúntalo donde tu proyecto guarde sus vídeos.
Comprueba un vídeo con ${t('check')} antes de pedirlo. Publica Foreman, nunca tú.`;
}

export const problemsText = (p: string[]) => `No cumple el estándar:\n${p.map((x) => `- ${x}`).join('\n')}`;

/** Copies the video and asks the person to approve it (what `<plugin>_submit` and video_submit do). */
export function requestVideo(
  bus: Bus,
  d: VideoDriver,
  post: VideoPost,
  who: { agent: string; ticketId: number | null; chatMessageId: number | null; group?: string | null },
): { approval: Approval; replaced: Approval[] } {
  const config = bus.config;
  const approvals = new Approvals(bus.db);
  const v = post.video!;
  const src = resolve(config.root, v.path);
  const replaced = approvals.live(d.id, post.ref);
  const name = `video${VIDEO_EXT[v.kind] ?? '.mp4'}`;
  const req = approvals.request({
    plugin: d.id,
    item: post.ref,
    title: post.title,
    slot: null,
    hash: videoHash(post.fields, post.day, readFileSync(src), post.cover ? readFileSync(resolve(config.root, post.cover.path)) : null),
    payload: { ...post.fields, day: post.day, video: name, bytes: v.bytes, from: v.path, ...(post.cover ? { cover: `cover.${post.cover.kind}`, coverFrom: post.cover.path } : {}), ...(post.seconds != null ? { seconds: post.seconds } : {}), ...(who.chatMessageId ? { chat: who.chatMessageId } : {}), ...(who.group ? { group: who.group } : {}) },
    agent: who.agent,
    ticketId: who.ticketId,
  });
  const dir = videoCopyDir(config, d.id, req.id);
  mkdirSync(dir, { recursive: true });
  copyFileSync(src, join(dir, name));
  if (post.cover) copyFileSync(resolve(config.root, post.cover.path), join(dir, `cover.${post.cover.kind}`));
  const perms = new Permissions(bus);
  for (const old of replaced) {
    approvals.set(old.id, 'withdrawn', { note: `Sustituida por la petición ${req.id}.` });
    if (old.payload.permission) perms.drop(Number(old.payload.permission), `sustituido por la petición ${req.id}`);
    rmSync(videoCopyDir(config, d.id, old.id), { recursive: true, force: true });
  }
  return { approval: req, replaced };
}

/** Asks the person for the permission to publish it now; the approval remembers which one. */
export function askPublishNow(bus: Bus, d: VideoDriver, s: PluginSettings, a: Approval, why: string, who: { agent: string; ticketId: number | null; chatMessageId: number | null }): Permission {
  const w = s.window ?? DEFAULT_WINDOW;
  const first = String(a.payload[d.fields[0].key] ?? '');
  const p = new Permissions(bus).request({
    action: `${d.id}_publish_now`,
    title: `Publicar ya en ${d.name} «${a.title}»`,
    detail:
      `${why ? `${why}\n\n` : ''}En cuanto lo concedas, Foreman lo publica (fuera de la franja de ${w.from} a ${w.to} y del máximo al día). ` +
      `${d.fields[0].label}: «${first.length > 300 ? `${first.slice(0, 300)}…` : first}»`,
    payload: { approval: a.id, plugin: d.id },
    agent: who.agent,
    ticketId: who.ticketId,
    chatMessageId: who.chatMessageId,
  });
  new Approvals(bus.db).set(a.id, a.status, { payload: { ...a.payload, permission: p.id } });
  return p;
}

export function videoTools(bus: Bus, d: VideoDriver, s: PluginSettings, agent: string, ticketId: number | null, chatMessageId: number | null = null) {
  const config = bus.config;
  const approvals = new Approvals(bus.db);
  const perms = new Permissions(bus);
  const t = (n: string) => `${d.id}_${n}`;
  const who = { agent, ticketId, chatMessageId };
  const dropPermission = (a: Approval, note: string) => {
    if (a.payload.permission) perms.drop(Number(a.payload.permission), note);
  };
  const waitsHere = ticketId ? ' Tu ticket espera a que lo conceda: termina tu turno ahora.' : ' Díselo en tu respuesta: su decisión te llegará a esta conversación.';
  const id = { type: 'integer', description: `El número de la petición (de ${t('submit')} o ${t('posts')}).` };
  const own = (n: unknown): Approval => {
    const a = approvals.get(Number(n));
    if (!a || a.plugin !== d.id) throw new BusError(`no existe la petición ${n}`);
    return a;
  };
  const schema = {
    title: { type: 'string', description: `Un nombre corto para reconocerlo en el panel (como mucho ${VT.title} caracteres). No se publica.` },
    ...Object.fromEntries(d.fields.map((f) => [f.key, { type: 'string', description: `${f.describe} Como mucho ${f.max} caracteres.${f.required ? '' : ' Opcional.'}` }])),
    video: { type: 'string', description: `La ruta del vídeo en el proyecto (relativa a la raíz). ${d.video.spec}` },
    cover: { type: 'string', description: `La miniatura (opcional): JPEG o PNG del proyecto, de hasta 2 MB, con la proporción del vídeo. ${d.cover.note.replace(/\.?$/, '.')}` },
    day: { type: 'string', description: 'El día en que debe salir, AAAA-MM-DD. Opcional: sin él, el primero en que quepa. La hora la elige Foreman, al azar dentro de la franja.' },
    ref: { type: 'string', description: 'Cómo lo llama tu proyecto (su carpeta, su id). Opcional; una petición nueva con la misma ref sustituye a la anterior.' },
  };
  const required = ['title', ...d.fields.filter((f) => f.required).map((f) => f.key), 'video'];
  const connected = () => {
    if (!readVideoSecret(config, d.id)) throw new BusError(`la cuenta de ${d.name} del proyecto no está conectada: pídele a la persona que inicie sesión en Configuración → Plugins → ${d.name}`);
    const missing = d.notReady?.(s);
    if (missing) throw new BusError(`${missing}: pídeselo a la persona`);
  };
  return [
    {
      name: t('standard'),
      description: `Qué es un vídeo de ${d.name} para Foreman: los datos que le pasas para publicarlo, lo que tiene que cumplir y cuándo sale. Léelo antes de preparar uno.`,
      inputSchema: { type: 'object', properties: {} },
      call: () => videoStandardText(d, s),
    },
    {
      name: t('check'),
      description: `Comprueba si un vídeo cumple el estándar de ${d.name}, con los mismos datos que ${t('submit')}, sin pedir nada. Dice qué falla.`,
      inputSchema: { type: 'object', properties: schema, required },
      call: (a: Record<string, any>) => {
        const { post, problems } = checkVideoPost(d, config, a);
        return problems.length
          ? problemsText(problems)
          : `Cumple el estándar: vídeo ${post.video!.kind} de ${Math.round(post.video!.bytes / 1024 / 1024)} MB${post.seconds != null ? ` y ${Math.round(post.seconds)} s` : ''}.`;
      },
    },
    {
      name: t('submit'),
      description:
        `Pide a la persona que apruebe un vídeo para publicarlo en la cuenta de ${d.name} del proyecto. Foreman copia el vídeo: lo que ella ve y aprueba es exactamente lo que sale. ` +
        'Si lo aprueba, Foreman elige una hora al azar dentro de la franja del proyecto y lo publica entonces. Lo que pase te llega en este ticket. ' +
        'No hace falta preguntarle con ask_human: esto ya es la pregunta. Tú no publicas nunca.',
      inputSchema: {
        type: 'object',
        properties: {
          ...schema,
          now: {
            type: 'boolean',
            description:
              'true solo cuando la persona te ha ordenado expresamente publicarlo ya («súbelo ahora»). Foreman le pide permiso con un aviso y, en cuanto lo concede, lo publica, ' +
              'fuera de la franja y del máximo al día. Sin day.',
          },
        },
        required,
      },
      call: (a: Record<string, any>) => {
        const { post, problems } = checkVideoPost(d, config, a);
        const now = a.now === true;
        if (now && post.day) problems.push('con «now» no hace falta «day»: sale en cuanto la persona lo permita');
        if (problems.length) throw new BusError(problemsText(problems));
        connected();
        const { approval: req, replaced } = requestVideo(bus, d, post, who);
        const also = replaced.length ? ` (sustituye a ${replaced.map((x) => x.id).join(', ')})` : '';
        const noCover = !post.cover && d.cover.can !== 'no' ? ' Ojo: va sin miniatura; cada vídeo tiene que llevar la suya en «cover» (vuelve a pedirlo con ella y la misma ref).' : '';
        if (now) {
          const p = askPublishNow(bus, d, s, req, '', who);
          return `Pedido a la persona el permiso P${p.id} para publicar ya «${post.title}» (petición ${req.id}${also}). Le sale un aviso con «Conceder»: en cuanto lo conceda, Foreman lo publica.${waitsHere} No lo publiques tú.${noCover}`;
        }
        const w = s.window ?? DEFAULT_WINDOW;
        return `Pedida la aprobación de «${post.title}»: petición ${req.id}${also}. Si la persona lo aprueba, sale ${post.day ? `el ${post.day}` : 'el primer día en que quepa'} a una hora al azar entre las ${w.from} y las ${w.to}. Te llegará lo que pase${ticketId ? ' en este ticket' : ''}. No lo publiques tú.${noCover}`;
      },
    },
    {
      name: t('posts'),
      description: `Los vídeos de ${d.name} que se han pedido a Foreman, los más recientes primero: en qué están (esperando, aprobado con su hora, publicado, rechazado con el motivo, fallido con el error, cancelado).`,
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'withdrawn', 'publishing', 'published', 'failed'], description: 'Solo los que están en este estado (opcional).' },
          ref: { type: 'string', description: 'Solo los de esta ref (opcional).' },
        },
      },
      call: (a: Record<string, any>) => {
        const list = approvals.list(d.id, { status: text(a.status) ? [a.status] : undefined, limit: 50 }).filter((x) => !text(a.ref) || x.item === text(a.ref));
        return list.map((x) => videoLine(x, config.timezone)).join('\n') || 'No hay ninguno.';
      },
    },
    {
      name: t('cancel'),
      description: 'Cancela un vídeo que espera la aprobación, aprobado que aún no ha salido o que falló: no se publicará. Lo publicado no se puede quitar desde aquí.',
      inputSchema: { type: 'object', properties: { id, reason: { type: 'string', description: 'Por qué, en una frase.' } }, required: ['id', 'reason'] },
      call: (a: Record<string, any>) => {
        const x = own(a.id);
        if (!['pending', 'approved', 'failed'].includes(x.status)) throw new BusError(`la petición ${x.id} está ${videoLabel[x.status]}: no se puede cancelar`);
        approvals.set(x.id, 'withdrawn', { note: text(a.reason) || 'Cancelado.' });
        dropPermission(x, 'cancelado el vídeo');
        rmSync(videoCopyDir(config, d.id, x.id), { recursive: true, force: true });
        return `Cancelado: «${x.title}» no se publicará.`;
      },
    },
    {
      name: t('publish_now'),
      description:
        `Cuando la persona te ordena expresamente publicar ya en ${d.name} un vídeo que ya pediste (esperando, aprobado para más tarde o fallido): Foreman le pide permiso con un aviso en el panel ` +
        `y, en cuanto lo concede, lo publica, fuera de la franja y del máximo al día. Solo con una orden suya. Para uno nuevo, ${t('submit')} con now: true.`,
      inputSchema: { type: 'object', properties: { id, why: { type: 'string', description: 'La orden de la persona, con sus palabras si las tienes («me ha dicho en el Chat: súbelo ya»).' } }, required: ['id'] },
      call: (a: Record<string, any>) => {
        const x = own(a.id);
        if (!['pending', 'approved', 'failed'].includes(x.status)) throw new BusError(`la petición ${x.id} está ${videoLabel[x.status]}: no se puede publicar ahora`);
        if (x.status === 'approved' && x.payload.now) return `«${x.title}» ya sale ahora: Foreman lo está publicando.`;
        const open = x.payload.permission ? perms.get(Number(x.payload.permission)) : null;
        if (open?.status === 'pending') return `Ya está pedido: el permiso P${open.id} espera a la persona.`;
        connected();
        const p = askPublishNow(bus, d, s, x, text(a.why), who);
        return `Pedido a la persona el permiso P${p.id} para publicar ya «${x.title}» (petición ${x.id}). En cuanto lo conceda, Foreman lo publica.${waitsHere} No lo publiques tú.`;
      },
    },
    {
      name: t('status'),
      description: `La cuenta de ${d.name} del proyecto, la franja en la que se publica y lo próximo que sale.`,
      inputSchema: { type: 'object', properties: {} },
      call: () => {
        const c = readVideoSecret(config, d.id);
        const w = s.window ?? DEFAULT_WINDOW;
        const next = approvals.list(d.id, { status: ['approved'] }).filter((x) => x.slot).sort((x, y) => x.slot!.localeCompare(y.slot!));
        return [
          c
            ? `Cuenta: ${c.account ?? 'sin nombre'} (sesión iniciada el ${c.connectedAt.slice(0, 10)}${c.lastError ? `; ojo: ${c.lastError}` : ''}).`
            : `La cuenta no está conectada: la persona inicia sesión en Configuración → Plugins → ${d.name}.`,
          `Se publica a una hora al azar entre las ${w.from} y las ${w.to}, como mucho ${s.perDay ?? 1} al día.`,
          next.length ? `Próximos:\n${next.map((x) => `- ${videoLine(x, config.timezone)}`).join('\n')}` : 'No hay nada aprobado esperando.',
        ].join('\n');
      },
    },
    {
      name: t('stats'),
      description:
        `Las estadísticas de un post de ${d.name} (visualizaciones, me gusta, comentarios y lo que enseñe su página), leídas ahora con el Chrome de la cuenta del proyecto. ` +
        `Di cuál: id o ref de uno que haya publicado Foreman (con ref, todos los publicados con ella), o url de cualquier post público de ${d.name}, de esta cuenta o de otra. ` +
        'Tarda un poco: Foreman abre Chrome cuando no está publicando. Te las devuelve: guárdalas donde tu proyecto guarde sus posts.',
      inputSchema: { type: 'object', properties: { id, ref: { type: 'string', description: 'O su ref.' }, url: { type: 'string', description: `O la dirección del post en ${d.name}.` } } },
      call: () => {
        throw new BusError(`esta herramienta espera a ${d.name}: llámala de forma normal`);
      },
      run: async (a: Record<string, any>) => {
        if (!readVideoSecret(config, d.id)) throw new BusError(`la cuenta de ${d.name} del proyecto no está conectada: pídele a la persona que inicie sesión en Configuración → Plugins → ${d.name}`);
        let targets: StatsTarget[];
        if (text(a.url)) {
          const url = d.stats.postUrl(text(a.url));
          if (!url) throw new BusError(`«${text(a.url)}» no es la dirección de un post de ${d.name}`);
          targets = [{ url }];
        } else if (a.id != null || text(a.ref)) {
          const list = a.id != null ? [own(a.id)] : approvals.list(d.id, { status: ['published'] }).filter((x) => x.item === text(a.ref));
          const out = list.filter((x) => x.status === 'published');
          if (!out.length) throw new BusError(a.id != null ? `la petición ${a.id} no está publicada (${videoLabel[list[0].status]})` : `Foreman no ha publicado nada con la ref «${text(a.ref)}» en ${d.name}`);
          targets = out.map((x) => ({ approval: x.id, title: x.title, url: (x.result?.url as string | null) ? d.stats.postUrl(String(x.result!.url)) : null, fields: fieldsOf(d, x) }));
        } else throw new BusError('di cuál: id, ref o url');
        const at = new Date().toISOString();
        const rid = Number(bus.db.prepare("INSERT INTO plugin_reads (plugin, input, status, created_at) VALUES (?, ?, 'pending', ?)").run(d.id, JSON.stringify({ targets }), at).lastInsertRowid);
        const start = Date.now();
        for (;;) {
          const row = bus.db.prepare('SELECT status, output, error FROM plugin_reads WHERE id = ?').get(rid) as { status: string; output: string | null; error: string | null };
          if (row.status === 'done') return statsText(d, JSON.parse(row.output!));
          if (row.status === 'failed') throw new BusError(`no he podido leerlas: ${row.error}`);
          const waited = Date.now() - start;
          if (row.status === 'pending' && waited > statsLimits.pickMs) {
            const gave = bus.db.prepare("UPDATE plugin_reads SET status = 'failed', error = ?, finished_at = ? WHERE id = ? AND status = 'pending'").run('nadie la ha cogido', new Date().toISOString(), rid);
            if (gave.changes) throw new BusError(`Foreman no las ha leído en ${statsLimits.pickMs / 60_000} minutos: o no está en marcha (con su dispatcher), o lleva rato publicando o con la sesión abierta. Prueba más tarde.`);
          }
          if (waited > statsLimits.readMs) throw new BusError(`${d.name} tarda demasiado en enseñarlas: prueba más tarde`);
          await new Promise((r) => setTimeout(r, 700));
        }
      },
    },
  ];
}

/** For an agent with the plugin, in its prompt (tickets and the Chat). */
export function videoNote(config: Config, d: VideoDriver, agent: string): string {
  const s = config.plugins?.[d.id];
  if (!s || !s.agents.includes(agent)) return '';
  const t = (n: string) => `mcp__${config.mcpName}__${d.id}_${n}`;
  return `
## ${d.name}

El proyecto publica en su cuenta de ${d.name} con el plugin de Foreman. Tus vídeos los guardas donde diga el proyecto, cada uno con su miniatura al lado (una imagen de 1080×1920 que se entienda en pequeño: si el proyecto no dice dónde, en la carpeta del vídeo como cover.jpg); para publicar uno se lo pasas a Foreman, con la miniatura en «cover»: lee qué datos lleva con ${t('standard')}, compruébalo con ${t('check')} y pide la aprobación con ${t('submit')}. La persona lo aprueba en el panel y Foreman lo publica a una hora al azar dentro de la franja del proyecto; lo que pase te llega al ticket, y lo apuntas en el vídeo. Si la persona te ordena expresamente publicar uno ya, pásale now: true a ${t('submit')} (o ${t('publish_now')} para uno ya pedido): Foreman le pide permiso y, en cuanto lo concede, lo publica fuera de la franja. No digas que no se puede. Tú no publicas nunca, ni con otras herramientas, ni con scripts, ni con un navegador. ${t('posts')} dice en qué está cada uno, ${t('cancel')} cancela uno que no ha salido y ${t('stats')} lee las estadísticas de uno publicado (o de cualquier post público de ${d.name}, con su dirección).
`;
}

// ── Publishing, in `serve` ──────────────────────────────────────────────────────────────────────

/** What Chrome is doing for the plugin right now, for the panel. */
export type VideoActivity = { kind: 'login' | 'publish' | 'stats'; id: number | null; stage: string; since: string; captchaSince: string | null; error?: string | null };

/** How long it waits for the person to solve a verification, for the upload, and for a sign-in. */
export const videoLimits = { captchaMs: 30 * 60_000, confirmMs: 20_000, uploadMs: 15 * 60_000, loginMs: 15 * 60_000 };

/**
 * What `serve` does for a project with one of these plugins: the person signs in (a Chrome window
 * on the platform's login page), approves (and Foreman picks the time), and at that time it
 * publishes: one at a time, never twice, stopping for a verification until the person solves it.
 */
export class VideoPublisher {
  readonly approvals: Approvals;
  readonly permissions: Permissions;
  readonly driver: VideoDriver;
  /** False (serve with --no-dispatch): nothing goes out. */
  enabled = true;
  activity: VideoActivity | null = null;
  /** The last sign-in, for the panel: how it ended. */
  lastLogin: { ok: boolean; at: string; message: string } | null = null;
  private round: Promise<void> | null = null;
  private bus: Bus;
  private settings: () => PluginSettings | null;
  private changed: () => void;
  private browser: StudioBrowser | null = null;

  constructor(bus: Bus, driver: VideoDriver, settings: () => PluginSettings | null, changed: () => void) {
    this.bus = bus;
    this.driver = driver;
    this.settings = settings;
    this.changed = changed;
    this.approvals = new Approvals(bus.db);
    this.permissions = new Permissions(bus);
  }

  get config() {
    return this.bus.config;
  }

  private get id() {
    return this.driver.id;
  }

  private window(): PostWindow {
    return this.settings()?.window ?? DEFAULT_WINDOW;
  }

  /** What the person still has to set (YouTube: the channel), as an error for approving or publishing. */
  private ready() {
    const missing = this.driver.notReady?.(this.settings());
    if (missing) throw new BusError(missing);
  }

  private newBrowser() {
    return new StudioBrowser(videoProfile(this.config, this.id), { name: this.driver.name, finders: this.driver.finders });
  }

  /** The person signs in: Chrome opens on the platform's login, and Foreman waits for the session. */
  login(account: unknown) {
    if (this.activity) throw new BusError(this.activity.kind === 'login' ? 'la ventana para iniciar sesión ya está abierta' : this.activity.kind === 'stats' ? 'ahora mismo está leyendo unas estadísticas: espera un momento' : 'ahora mismo está publicando: espera a que termine');
    const name = text(account).replace(/^@?/, '@').slice(0, 80);
    mkdirSync(videoProfile(this.config, this.id), { recursive: true, mode: 0o700 });
    this.activity = { kind: 'login', id: null, stage: 'Abriendo Chrome', since: new Date().toISOString(), captchaSince: null };
    this.changed();
    void this.runLogin(name === '@' ? null : name);
  }

  private async runLogin(account: string | null) {
    const b = this.newBrowser();
    this.browser = b;
    let closedByPerson = false;
    b.onExit = () => (closedByPerson = true);
    const end = (ok: boolean, message: string) => {
      this.lastLogin = { ok, at: new Date().toISOString(), message };
      this.activity = null;
      this.browser = null;
      this.changed();
    };
    try {
      await b.start(this.driver.loginUrl());
      this.activity = { ...this.activity!, stage: 'Esperando a que inicies sesión en la ventana de Chrome' };
      this.changed();
      const deadline = Date.now() + videoLimits.loginMs;
      while (Date.now() < deadline && !closedByPerson) {
        const s = await b.session_(this.driver.session.url(), this.driver.session.cookies).catch(() => null);
        if (s) {
          const at = new Date().toISOString();
          const was = readVideoSecret(this.config, this.id);
          writeVideoSecret(this.config, this.id, { account: account ?? was?.account ?? null, connectedAt: at, checkedAt: at, sessionExpires: s.expires, lastError: null });
          this.activity = { ...this.activity!, stage: 'Sesión iniciada: cerrando la ventana' };
          this.changed();
          await pause(2500, 3500);
          await b.close();
          return end(true, 'Sesión iniciada.');
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      await b.close();
      end(false, closedByPerson ? 'Has cerrado la ventana sin iniciar sesión.' : 'No has iniciado sesión en 15 minutos: vuelve a probar.');
    } catch (e) {
      await b.close();
      end(false, (e as Error).message);
    }
  }

  /** Disconnected but kept: Foreman stops using it; the session stays in its Chrome profile. */
  disconnect() {
    if (this.activity) throw new BusError('ahora mismo está usando Chrome: espera a que termine');
    const s = keptVideoSecret(this.config, this.id);
    if (s && !s.off) writeVideoSecret(this.config, this.id, { ...s, off: new Date().toISOString() });
    this.changed();
  }

  /** Connects again the session that was disconnected, without logging in again. */
  reconnect() {
    const s = keptVideoSecret(this.config, this.id);
    if (!s) throw new BusError('no hay ninguna sesión guardada que volver a conectar');
    writeVideoSecret(this.config, this.id, { ...s, off: null });
    this.changed();
    return this.view();
  }

  /** Forgets the session: the profile (and its cookies) is deleted from this computer. */
  forget() {
    if (this.activity) throw new BusError('ahora mismo está usando Chrome: espera a que termine');
    writeVideoSecret(this.config, this.id, null);
    rmSync(videoProfile(this.config, this.id), { recursive: true, force: true });
    this.changed();
  }

  /** For the panel: the session (never the cookies), the window and the recent videos. */
  view() {
    const s = this.settings();
    const c = keptVideoSecret(this.config, this.id);
    return {
      on: !!s,
      name: this.driver.name,
      loginHelp: this.driver.loginHelp,
      agents: s?.agents ?? [],
      window: this.window(),
      perDay: s?.perDay ?? 1,
      channel: s?.channel ?? null,
      aiLabel: s ? s.aiLabel !== false : true,
      location: s?.location ?? null,
      missing: s ? (this.driver.notReady?.(s) ?? null) : null,
      timezone: this.config.timezone,
      connection: c ? { account: c.account, connectedAt: c.connectedAt, checkedAt: c.checkedAt, sessionExpires: c.sessionExpires, error: c.lastError, off: c.off ?? null } : null,
      activity: this.activity,
      lastLogin: this.lastLogin,
      approvals: this.approvals.list(this.id, { limit: 30 }).filter((a) => !(a.status === 'withdrawn' && /^Sustituida/.test(a.note ?? ''))),
    };
  }

  /** For the state the panel reads every time: what waits for her, what failed, and a verification to solve. */
  summary() {
    return {
      // One waiting for the permission to go out now: that permission's notice stands for it.
      pending: this.approvals
        .list(this.id, { status: ['pending'] })
        .filter((a) => this.openPermission(a) == null)
        .map((a) => ({ id: a.id, title: a.title, item: a.item, agent: a.agent, ticketId: a.ticketId, day: (a.payload.day as string | null) ?? null, group: (a.payload.group as string | undefined) ?? null, at: a.requestedAt })),
      failed: this.approvals.list(this.id, { status: ['failed'] }).map((a) => ({ id: a.id, title: a.title, item: a.item, ticketId: a.ticketId, error: String(a.result?.error ?? ''), at: a.updatedAt })),
      captcha: this.activity?.captchaSince ? { id: this.activity.id, since: this.activity.captchaSince } : null,
      activity: this.activity,
    };
  }

  detail(id: number) {
    const a = this.get(id);
    const dir = videoCopyDir(this.config, this.id, id);
    const video = String(a.payload.video ?? '');
    return {
      plugin: this.id,
      name: this.driver.name,
      approval: { ...a, payload: undefined },
      fields: this.driver.fields.map((f) => ({ key: f.key, label: f.label, value: String(a.payload[f.key] ?? '') })),
      caption: String(a.payload[this.driver.fields[0].key] ?? ''),
      day: (a.payload.day as string | null) ?? null,
      video: video && existsSync(join(dir, video)) ? video : null,
      bytes: Number(a.payload.bytes ?? 0),
      seconds: (a.payload.seconds as number | undefined) ?? null,
      from: String(a.payload.from ?? ''),
      group: (a.payload.group as string | undefined) ?? null,
      shot: existsSync(join(dir, 'pantalla.png')),
      cover: a.payload.cover && existsSync(join(dir, String(a.payload.cover))) ? String(a.payload.cover) : null,
      coverNote: a.payload.cover ? this.driver.cover.note : null,
      connected: !!readVideoSecret(this.config, this.id),
      window: this.window(),
      timezone: this.config.timezone,
      when: a.slot ? formatLocal(Date.parse(a.slot), this.config.timezone) : null,
      now: !!a.payload.now,
      permission: this.openPermission(a),
      activity: this.activity?.id === id ? this.activity : null,
    };
  }

  /** One of its approvals; throws if it isn't. */
  get(id: number): Approval {
    const a = this.approvals.get(id);
    if (!a || a.plugin !== this.id) throw new BusError(`no existe la petición ${id}`);
    return a;
  }

  /** The copy of the video, or the screenshot of where it stopped, for the panel. */
  file(id: number, what: 'video' | 'shot' | 'cover'): { path: string; type: string } {
    const a = this.get(id);
    const dir = videoCopyDir(this.config, this.id, id);
    if (what === 'shot') return { path: join(dir, 'pantalla.png'), type: 'image/png' };
    if (what === 'cover') {
      const c = String(a.payload.cover ?? '');
      return { path: join(dir, c || 'sin-miniatura'), type: COVER_TYPE[extname(c)] ?? 'image/jpeg' };
    }
    const name = String(a.payload.video ?? '');
    return { path: join(dir, name), type: VIDEO_TYPE[extname(name)] ?? 'video/mp4' };
  }

  /** When an approved video goes out: a random time in the window, away from the others. */
  private slotFor(day: string | null, except: number, nowMs = Date.now()): string {
    const taken = this.approvals
      .list(this.id, { status: ['approved', 'publishing', 'published'], limit: 500 })
      .filter((x) => x.id !== except && !x.payload.now)
      .map((x) => (x.status === 'published' ? String(x.result?.publishedAt ?? x.slot ?? '') : x.slot ?? ''))
      .filter(Boolean);
    return pickSlot({ window: this.window(), perDay: this.settings()?.perDay ?? 1, tz: this.config.timezone, taken, day, nowMs });
  }

  /** The permission to publish it now that waits for the person, if there is one. */
  openPermission(a: Approval): number | null {
    if (!a.payload.permission) return null;
    const p = this.permissions.get(Number(a.payload.permission));
    return p?.status === 'pending' ? p.id : null;
  }

  /**
   * The person granted publishing it now (permissions.ts, `<plugin>_publish_now`): it goes out in
   * the next round, outside the window and the daily limit. A pending one is approved by the grant.
   */
  publishNow(p: Permission): string {
    const id = Number(p.payload.approval);
    const a = this.approvals.get(id);
    if (!a || a.plugin !== this.id) throw new BusError(`ya no existe la petición ${id}`);
    if (!['pending', 'approved', 'failed'].includes(a.status)) throw new BusError(`«${a.title}» ya está ${videoLabel[a.status]}`);
    if (!readVideoSecret(this.config, this.id)) throw new BusError(`inicia antes sesión en ${this.driver.name} (Configuración → Plugins → ${this.driver.name})`);
    this.ready();
    if (!intact(this.driver, this.config, a)) throw new BusError('el vídeo o el texto han cambiado desde que se pidió: no es lo que estás viendo. Pídele al agente que lo vuelva a pedir');
    const slot = new Date().toISOString();
    // A failed one keeps what it learnt (that it reached «Publicar»): the attempt looks at the account first.
    const result = a.status === 'failed' ? { result: a.result?.clickedAt ? { clickedAt: a.result.clickedAt } : null } : {};
    const done = this.approvals.set(id, 'approved', { slot, note: null, decided: a.status === 'pending', payload: { ...a.payload, now: true }, ...result });
    if (done.ticketId != null && done.ticketId !== p.ticketId) this.note(done, `${this.driver.name}: la persona ha permitido publicar ya «${done.title}» (petición ${done.id}). Foreman lo publica ahora.`, false);
    this.changed();
    return `Foreman publica «${done.title}» (petición ${done.id}) en ${this.driver.name} ahora, en menos de un minuto; lo que pase llegará como nota${done.ticketId != null ? ` al ticket #${done.ticketId}` : done.payload.chat ? ' a esta conversación' : ''}.`;
  }

  approve(id: number) {
    const a = this.approvals.get(id);
    if (!a || a.plugin !== this.id || a.status !== 'pending') throw new BusError('esta petición ya no espera: recarga');
    if (!readVideoSecret(this.config, this.id)) throw new BusError(`inicia antes sesión en ${this.driver.name} (Configuración → Plugins → ${this.driver.name})`);
    this.ready();
    if (!intact(this.driver, this.config, a)) throw new BusError('el vídeo o el texto han cambiado desde que se pidió: no es lo que estás viendo. Recarga, o pídele al agente que lo vuelva a pedir');
    const slot = this.slotFor((a.payload.day as string | null) ?? null, id);
    const done = this.approvals.set(id, 'approved', { decided: true, note: null, slot });
    this.note(done, `${this.driver.name}: la persona ha aprobado «${done.title}» (petición ${done.id}${done.item ? `, ${done.item}` : ''}). Foreman lo publica el ${formatLocal(Date.parse(slot), this.config.timezone)}.`, false);
    this.changed();
    return done;
  }

  reject(id: number, reason: string) {
    const a = this.approvals.get(id);
    if (!a || a.plugin !== this.id || a.status !== 'pending') throw new BusError('esta petición ya no espera: recarga');
    const why = String(reason ?? '').trim();
    if (!why) throw new BusError('di por qué lo rechazas: le llega al agente para que lo arregle');
    const done = this.approvals.set(id, 'rejected', { note: why, decided: true });
    const open = this.openPermission(a);
    if (open != null) this.permissions.drop(open, `la persona ha rechazado el vídeo: ${why}`);
    rmSync(videoCopyDir(this.config, this.id, id), { recursive: true, force: true });
    this.note(
      done,
      `${this.driver.name}: la persona ha rechazado «${done.title}» (petición ${done.id}${done.item ? `, ${done.item}` : ''}). Motivo: ${why}\nArréglalo y vuelve a pedir la aprobación con ${this.id}_submit${done.item ? ' (con la misma ref)' : ''}.`,
      true,
    );
    this.changed();
    return done;
  }

  /** A video that failed goes out again, at a new random time in the window (today, if it still fits); one published «now», now. */
  retry(id: number) {
    const a = this.approvals.get(id);
    if (!a || a.plugin !== this.id || a.status !== 'failed') throw new BusError('solo se reintenta un vídeo que falló');
    const slot = a.payload.now ? new Date().toISOString() : this.slotFor(null, id);
    // What it learnt stays (that it reached «Publicar»): the attempt looks at the account before anything.
    this.approvals.set(id, 'approved', { slot, result: a.result?.clickedAt ? { clickedAt: a.result.clickedAt } : null });
    this.changed();
    return slot;
  }

  /**
   * The person settles one that failed without trying again: it already went out (by hand, or the
   * attempt did publish after all) or it shouldn't. Either way it never goes out from here.
   */
  settle(id: number, how: 'published' | 'cancel', url?: string) {
    const a = this.approvals.get(id);
    if (!a || a.plugin !== this.id || a.status !== 'failed') throw new BusError('solo se cierra así un vídeo que falló: recarga');
    const link = publicUrl(url);
    const done =
      how === 'published'
        ? this.approvals.set(id, 'published', { note: 'La persona dice que ya está publicado.', result: { publishedAt: new Date().toISOString(), url: link, byHand: true } })
        : this.approvals.set(id, 'withdrawn', { note: 'Cancelado por la persona.' });
    const open = this.openPermission(a);
    if (open != null) this.permissions.drop(open, how === 'published' ? 'ya está publicado' : 'la persona lo ha cancelado');
    rmSync(videoCopyDir(this.config, this.id, id), { recursive: true, force: true });
    const what = `«${done.title}» (petición ${done.id}${done.item ? `, ${done.item}` : ''})`;
    this.note(
      done,
      how === 'published'
        ? `${this.driver.name}: falló al publicar ${what}, pero la persona dice que ya está publicado${link ? `: ${link}` : ''}. Foreman no lo vuelve a intentar. Apúntalo en el vídeo como publicado.`
        : `${this.driver.name}: la persona ha cancelado ${what}, que había fallado. No se publicará; no lo vuelvas a pedir si no te lo dice.`,
      false,
    );
    this.changed();
    return done;
  }

  /** What is due goes out, one at a time. Every 30 s from `serve`. */
  tick(nowMs = Date.now()): Promise<void> {
    const run = (this.round ?? Promise.resolve()).then(() => this.publishDue(nowMs));
    this.round = run.catch(() => {});
    return run;
  }

  private async publishDue(nowMs: number) {
    if (!this.enabled || !this.settings() || this.activity) return;
    const due = this.approvals
      .list(this.id, { status: ['approved'] })
      .filter((a) => a.slot && Date.parse(a.slot) <= nowMs)
      .sort((x, y) => x.slot!.localeCompare(y.slot!));
    for (const a of due) {
      // Foreman wasn't running in its window: to the next one, rather than at an odd hour.
      if (!a.payload.now && nowMs > windowOf(Date.parse(a.slot!), this.window(), this.config.timezone).end) {
        const slot = this.slotFor(null, a.id, nowMs);
        this.approvals.set(a.id, 'approved', { slot });
        this.note(a, `${this.driver.name}: «${a.title}» (petición ${a.id}) no salió a su hora porque Foreman no estaba en marcha; sale el ${formatLocal(Date.parse(slot), this.config.timezone)}.`, false);
        this.changed();
        continue;
      }
      try {
        await this.publish(a);
      } finally {
        this.activity = null;
        this.browser = null;
        this.changed();
      }
      // One a round: the next one, in the next.
      return;
    }
  }

  /** The reads the stats tools queued (plugin_reads): one at a time, between publications. Every few seconds from serve. */
  read(): Promise<void> {
    const run = (this.round ?? Promise.resolve()).then(() => this.readDue());
    this.round = run.catch(() => {});
    return run;
  }

  private async readDue() {
    if (!this.enabled || this.activity) return;
    const db = this.bus.db;
    const row = db.prepare("SELECT id, input FROM plugin_reads WHERE plugin = ? AND status = 'pending' ORDER BY id LIMIT 1").get(this.id) as { id: number; input: string } | undefined;
    if (!row) return;
    if (!db.prepare("UPDATE plugin_reads SET status = 'running' WHERE id = ? AND status = 'pending'").run(row.id).changes) return;
    const finish = (status: 'done' | 'failed', fields: { output?: unknown; error?: string }) =>
      db.prepare('UPDATE plugin_reads SET status = ?, output = ?, error = ?, finished_at = ? WHERE id = ?').run(status, fields.output === undefined ? null : JSON.stringify(fields.output), fields.error ?? null, new Date().toISOString(), row.id);
    const { targets } = JSON.parse(row.input) as { targets: StatsTarget[] };
    this.activity = { kind: 'stats', id: null, stage: 'Leyendo estadísticas', since: new Date().toISOString(), captchaSince: null };
    this.changed();
    const b = this.newBrowser();
    this.browser = b;
    const d = this.driver;
    const out: StatsResult[] = [];
    try {
      await b.start(d.homeUrl());
      await pause(1500, 3000);
      for (const t of targets) {
        try {
          let url = t.url;
          // One of Foreman's whose address it didn't get when it went out: the account's list has it.
          if (!url && t.fields && t.approval) {
            const settings = this.settings();
            const found = settings ? await d.findPosted(b, t.fields, settings) : null;
            url = found && found !== 'unknown' && found.url ? d.stats.postUrl(found.url) : null;
            if (!url) throw new StudioError(found === 'unknown' ? `no he podido mirar la lista de ${d.name} para saber su dirección` : `no lo encuentro en la cuenta de ${d.name}`);
            const a = this.approvals.get(t.approval);
            if (a) this.approvals.set(a.id, a.status, { result: { ...(a.result ?? {}), url } });
          }
          if (!url) throw new StudioError('no sé su dirección');
          out.push({ ...t, fields: undefined, url, stats: await d.stats.read(b, url), at: new Date().toISOString() });
        } catch (e) {
          if (b.closed) throw e;
          out.push({ ...t, fields: undefined, error: (e as Error).message });
        }
      }
      finish('done', { output: out });
    } catch (e) {
      finish('failed', { error: (e as Error).message });
    } finally {
      await b.close();
      this.activity = null;
      this.browser = null;
      this.changed();
    }
  }

  private stage(id: number, stage: string) {
    this.activity = { kind: 'publish', id, stage, since: this.activity?.since ?? new Date().toISOString(), captchaSince: this.activity?.captchaSince ?? null };
    this.changed();
  }

  /**
   * Publishes an approved video, never twice: before anything it looks whether it is already on the
   * account (and if it can't look, it doesn't publish); when it can't confirm it went out, it waits
   * for the person, and then looks again before calling it a failure.
   */
  private async publish(a: Approval) {
    const d = this.driver;
    const dir = videoCopyDir(this.config, this.id, a.id);
    const video = join(dir, String(a.payload.video ?? ''));
    const fields = fieldsOf(d, a);
    let clickedAt = (a.result?.clickedAt as string | undefined) ?? null;
    const done = (url: string | null, how: string) => {
      const at = new Date().toISOString();
      this.approvals.set(a.id, 'published', { result: { publishedAt: at, url, ...(clickedAt ? { clickedAt } : {}), ...(coverWhy ? { coverNote: coverWhy } : {}), ...(warnings.length ? { warnings } : {}) } });
      rmSync(dir, { recursive: true, force: true });
      this.note(a, `${d.name}: publicado «${a.title}» (petición ${a.id}${a.item ? `, ${a.item}` : ''})${how}${url ? `: ${url}` : ''}.${coverWhy ? ` Sin tu miniatura: ${coverWhy}.` : ''}${warnings.map((w) => ` Ojo: ${w}.`).join('')} Apúntalo en el vídeo.`, false);
    };
    const fail = (error: string) => {
      this.approvals.set(a.id, 'failed', { result: { error, ...(clickedAt ? { clickedAt } : {}) } });
      this.note(a, `${d.name}: no se ha podido publicar «${a.title}» (petición ${a.id}): ${error}. La persona puede reintentarlo desde el panel.`, false);
    };
    this.approvals.set(a.id, 'publishing', { result: clickedAt ? { clickedAt } : null });
    if (!existsSync(video)) return fail('falta la copia del vídeo: vuelve a pedirlo');
    // What goes up is read once, checked, and handed to Chrome from where agents can't write:
    // a copy that changed between the check and the upload would otherwise go out unchecked.
    const bytes = readFileSync(video);
    const coverCopy = a.payload.cover ? join(dir, String(a.payload.cover)) : null;
    if (coverCopy && !existsSync(coverCopy)) return fail('falta la copia de la miniatura: vuelve a pedirlo');
    const coverBytes = coverCopy ? readFileSync(coverCopy) : null;
    if (videoHash(fields, (a.payload.day as string | null) ?? null, bytes, coverBytes) !== a.hash)
      return fail('la copia del vídeo ha cambiado desde que la aprobaste, así que no la publico: que el agente lo vuelva a pedir');
    mkdirSync(secretsDir(this.config), { recursive: true, mode: 0o700 });
    const sealedDir = mkdtempSync(join(secretsDir(this.config), `${this.id}-subida-`));
    chmodSync(sealedDir, 0o700);
    const sealed = join(sealedDir, `video${extname(video)}`);
    writeFileSync(sealed, bytes, { mode: 0o600 });
    const sealedCover = coverCopy && coverBytes ? join(sealedDir, `cover${extname(coverCopy)}`) : null;
    if (sealedCover) writeFileSync(sealedCover, coverBytes!, { mode: 0o600 });
    // What happened to the cover, said with what happened to the post (a platform may not take one).
    let coverWhy: string | null = coverCopy && d.cover.can === 'no' ? d.cover.note : null;
    const warnings: string[] = [];
    if (!readVideoSecret(this.config, this.id)) return fail(`la cuenta no está conectada: inicia sesión en Configuración → Plugins → ${d.name}`);
    const settings = this.settings();
    const missing = d.notReady?.(settings);
    if (!settings || missing) return fail(missing ?? `el plugin de ${d.name} no está activado`);
    rmSync(join(dir, 'pantalla.png'), { force: true });
    const b = this.newBrowser();
    this.browser = b;
    const stop = async (message: string): Promise<never> => {
      const shot = await b.screenshot(join(dir, 'pantalla.png'));
      throw Object.assign(new StudioError(message), { shot });
    };
    const lost = `la sesión de ${d.name} se ha cerrado: vuelve a iniciarla en Configuración → Plugins → ${d.name}`;
    try {
      this.stage(a.id, `Abriendo ${d.name}`);
      await b.start(d.homeUrl());
      await pause(3000, 6500);
      if ((await b.eval<boolean>('F.loggedOut()')) || !(await b.session_(d.session.url(), d.session.cookies))) {
        this.sessionLost();
        return await stop(lost);
      }
      // Already out (an earlier attempt that did go out)? Then it is done.
      this.stage(a.id, 'Mirando si ya está publicado');
      const out = await d.findPosted(b, fields, settings);
      if (out === 'unknown') return await stop(`no he podido mirar tus publicaciones en ${d.name} para comprobar que no estaba ya, así que no lo publico`);
      if (out) return done(out.url, ', que ya estaba en la cuenta (no se ha vuelto a publicar)');

      await d.compose(b, { file: sealed, cover: d.cover.can === 'no' ? null : sealedCover, coverNote: (why) => (coverWhy = why), warn: (w) => warnings.push(w), fields, settings, stage: (s) => this.stage(a.id, s), stop });
      await pause(3000, 5000);

      this.stage(a.id, 'Publicando');
      // From here it may go out: a retry looks at the account first.
      clickedAt = new Date().toISOString();
      this.approvals.set(a.id, 'publishing', { result: { clickedAt } });
      if (!(await d.submit(b))) return await stop('no encuentro el botón de publicar');
      const confirmed = await this.confirm(b);
      if (!confirmed) {
        const later = await d.findPosted(b, fields, settings);
        if (later && later !== 'unknown') return done(later.url, ` (${d.name} no lo confirmó, pero sí ha salido)`);
        return await stop(`${d.name} no ha confirmado la publicación: mira en ${d.name} si ha salido antes de reintentar`);
      }
      // Its address: shown right there, or as the account lists it.
      const direct = d.postedUrl ? await d.postedUrl(b).catch(() => null) : null;
      const found = direct ? { url: direct } : await d.findPosted(b, fields, settings).catch(() => null);
      done(found && found !== 'unknown' ? found.url : null, '');
    } catch (e) {
      // Chrome closed after «Publicar» (the person closed it, or it crashed): it may well have gone
      // out. A fresh look at the account before calling it a failure.
      if (clickedAt && b.closed) {
        const again = this.newBrowser();
        this.browser = again;
        try {
          this.stage(a.id, 'Chrome se ha cerrado: mirando si ha salido');
          await again.start(d.homeUrl());
          await pause(3000, 5000);
          const later = await d.findPosted(again, fields, settings!);
          if (later && later !== 'unknown') return done(later.url, ` (Chrome se cerró antes de que ${d.name} lo confirmara, pero sí ha salido)`);
          if (later === null) return fail(`Chrome se cerró después de pulsar «Publicar» y en ${d.name} aún no aparece (puede tardar si lo estaba procesando): míralo antes de reintentar (al reintentar, Foreman mira primero y no lo sube dos veces)`);
          return fail(`Chrome se cerró después de pulsar «Publicar» y no he podido mirar si ha salido: míralo en ${d.name} antes de reintentar (al reintentar, Foreman mira primero y no lo sube dos veces)`);
        } catch {
          return fail(`Chrome se cerró después de pulsar «Publicar» y no he podido mirar si ha salido: míralo en ${d.name} antes de reintentar (al reintentar, Foreman mira primero y no lo sube dos veces)`);
        } finally {
          await again.close();
        }
      }
      const shot = (e as StudioError).shot ?? (await b.screenshot(join(dir, 'pantalla.png')));
      fail(`${(e as Error).message}${shot ? ' (hay una captura de cómo estaba la pantalla)' : ''}`);
    } finally {
      await b.close();
      rmSync(sealedDir, { recursive: true, force: true });
    }
  }

  /**
   * After «Publicar»: the platform confirms, asks to confirm again (it clicks that), or asks for a
   * verification. Then it waits for the person (with a notice and a desktop notification) up to
   * half an hour, with the window open. True if it went out.
   */
  private async confirm(b: StudioBrowser): Promise<boolean> {
    const end = Date.now() + videoLimits.confirmMs;
    while (Date.now() < end) {
      if (await b.eval<boolean>('!!F.postNow()').catch(() => false)) await b.click('F.postNow()');
      if (await b.eval<boolean>('F.done()').catch(() => false)) return true;
      if (await b.eval<boolean>('F.captcha()').catch(() => false)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (await b.eval<boolean>('F.done()').catch(() => false)) return true;
    // A verification, or no confirmation: the person looks, in the window that is open.
    this.activity = { ...this.activity!, stage: `${this.driver.name} pide una verificación: resuélvela en la ventana de Chrome`, captchaSince: new Date().toISOString() };
    this.changed();
    notifyDesktop(`Foreman · ${this.driver.name}`, `${this.driver.name} pide una verificación para publicar: resuélvela en la ventana de Chrome que está abierta.`);
    const deadline = Date.now() + videoLimits.captchaMs;
    while (Date.now() < deadline && !b.closed) {
      if (await b.eval<boolean>('!!F.postNow()').catch(() => false)) await b.click('F.postNow()');
      if (await b.eval<boolean>('F.done()').catch(() => false)) return true;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return false;
  }

  private sessionLost() {
    const c = readVideoSecret(this.config, this.id);
    if (c) writeVideoSecret(this.config, this.id, { ...c, lastError: `La sesión de ${this.driver.name} se ha cerrado: vuelve a iniciarla.` });
  }

  private note(a: Approval, body: string, wake: boolean) {
    // Asked from the Chat: a note in its conversation (it doesn't wake it).
    if (a.ticketId == null) {
      const from = a.payload.chat ? this.bus.chatMessage(Number(a.payload.chat)) : null;
      if (from)
        try {
          this.bus.addChat({ conversationId: from.conversationId, author: FOREMAN, via: 'note', body });
        } catch {}
      return;
    }
    try {
      this.bus.pluginNote(a.ticketId, body, wake);
    } catch {}
  }

  stop() {
    void this.browser?.close();
  }
}

/** A desktop notification (Linux notify-send, macOS osascript), if there is a way; never fails. */
export function notifyDesktop(title: string, body: string) {
  try {
    const child =
      process.platform === 'darwin'
        ? spawn('osascript', ['-e', `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`], { stdio: 'ignore' })
        : spawn('notify-send', ['-u', 'critical', title, body], { stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {}
}
