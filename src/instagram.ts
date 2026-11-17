import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BusError, type Bus } from './bus.ts';
import { fromEnv, type Config } from './config.ts';
import { secretsDir, secretsRoot } from './machines.ts';
import { Approvals, type Approval, type PluginSettings } from './plugins.ts';

/**
 * The Instagram plugin (specs/plugins.md). It doesn't keep the project's posts: each project keeps
 * them where and how it likes. The plugin says what a post is (a title, a caption, the images and
 * when), the agent hands it one to approve, and from there the plugin manages it: the person's
 * approval, publishing it at its time (only `serve` does), cancelling it and its metrics. What
 * happens comes back to the agent's ticket, for the project to note where it keeps its posts.
 *
 * What she approves can't change: the images are copied when the agent asks (Foreman's copy, by
 * the project's database) and that copy is what goes out. It is deleted once it is out or dropped.
 */

// ── What a post is ──────────────────────────────────────────────────────────────────────────────

export const IG = { title: 120, ref: 300, caption: 2200, hashtags: 30, images: 10, width: 1080, height: 1350, imageBytes: 8 * 1024 * 1024 };

/** A post as an agent hands it over, checked. */
export type PostInput = { title: string; caption: string; slot: string | null; ref: string; images: { path: string; bytes: number; width: number; height: number }[] };

/** Width and height of a JPEG, from its frame header; null if it isn't one. */
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Checks a post against the standard. Images are paths in the project (relative to its root, or
 * absolute inside it). Gives back the post and everything that is wrong, in words.
 */
export function checkPost(config: Config, raw: Record<string, unknown>): { post: PostInput; problems: string[] } {
  const problems: string[] = [];
  const title = text(raw.title);
  if (!title) problems.push('falta «title», un nombre corto para reconocerlo');
  else if (title.length > IG.title) problems.push(`«title» como mucho ${IG.title} caracteres`);
  const ref = text(raw.ref);
  if (ref.length > IG.ref) problems.push(`«ref» como mucho ${IG.ref} caracteres`);
  const caption = typeof raw.caption === 'string' ? raw.caption.replace(/\r\n/g, '\n').trim() : '';
  if (!caption) problems.push('falta «caption», el texto exacto que se publica');
  else {
    if (caption.length > IG.caption) problems.push(`el caption tiene ${caption.length} caracteres (como mucho ${IG.caption})`);
    const tags = caption.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0;
    if (tags > IG.hashtags) problems.push(`el caption tiene ${tags} hashtags (como mucho ${IG.hashtags})`);
  }
  const slot = text(raw.slot) || null;
  if (slot && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(slot) || Number.isNaN(Date.parse(slot))))
    problems.push(`«slot: ${slot}» tiene que ser una fecha ISO 8601 con desfase (2026-11-20T20:00:00+01:00)`);
  const list = Array.isArray(raw.images) ? raw.images.map(text) : [];
  if (!list.length) problems.push('faltan las imágenes: «images», las rutas de los JPEG en orden');
  if (list.length > IG.images) problems.push(`hay ${list.length} imágenes (como mucho ${IG.images})`);
  const images: PostInput['images'] = [];
  const root = realpathSync(config.root);
  for (const p of list.slice(0, IG.images)) {
    const shown = p || '(vacía)';
    const abs = resolve(config.root, p);
    let real: string;
    try {
      real = realpathSync(abs);
    } catch {
      problems.push(`no existe la imagen ${shown}`);
      continue;
    }
    const rel = relative(root, real);
    if (!p || rel.startsWith('..') || isAbsolute(rel)) {
      problems.push(`${shown} no está dentro del proyecto`);
      continue;
    }
    if (!statSync(real).isFile()) {
      problems.push(`${shown} no es un fichero`);
      continue;
    }
    const buf = readFileSync(real);
    const size = jpegSize(buf);
    if (!size) problems.push(`${shown} no es un JPEG`);
    else if (size.width !== IG.width || size.height !== IG.height) problems.push(`${shown} mide ${size.width}×${size.height} (tiene que ser ${IG.width}×${IG.height})`);
    if (buf.length > IG.imageBytes) problems.push(`${shown} pesa más de 8 MB`);
    images.push({ path: rel.split(sep).join('/'), bytes: buf.length, width: size?.width ?? 0, height: size?.height ?? 0 });
  }
  return { post: { title, caption, slot, ref, images }, problems };
}

/** Foreman's copy of what an approval goes out with, by the project's database. */
const copyDir = (config: Config, id: number) => join(dirname(config.db), 'plugins', 'instagram', String(id));

// ── The connection and the storage ──────────────────────────────────────────────────────────────

/**
 * The connection. `api` is which of Meta's two ways the token is from: «instagram» (Instagram
 * Login, graph.instagram.com, renewed every week) or «facebook» (Unified Login, the only one new
 * apps get since 2026: graph.facebook.com, a token that doesn't expire unless its configuration says so).
 */
export type IgSecret = { userId: string; username: string; accessToken: string; connectedAt: string; refreshedAt: string; expiresAt: string | null; lastError?: string | null; api?: 'instagram' | 'facebook' };
/** Where the images go up so Instagram can read them: a prefix that takes PUT (a bucket's pre-authenticated link). */
export type IgStorage = { uploadUrl: string; expiresAt: string | null };

const secretFile = (config: Config) => join(secretsDir(config), 'plugins', 'instagram.json');
const storageFile = () => join(secretsRoot(), 'plugins', 'storage.json');

function writePrivate(file: string, value: unknown | null) {
  if (value === null) return void rmSync(file, { force: true });
  const dir = join(file, '..');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
}

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

export const readIgSecret = (config: Config) => readJson<IgSecret>(secretFile(config));
export const writeIgSecret = (config: Config, s: IgSecret | null) => writePrivate(secretFile(config), s);
export const readStorage = () => readJson<IgStorage>(storageFile());

export function writeStorage(input: { uploadUrl?: unknown; expiresAt?: unknown } | null) {
  if (!input) return writePrivate(storageFile(), null);
  const url = String(input.uploadUrl ?? '').trim();
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BusError('la dirección de subida tiene que ser completa (https://…)');
  }
  if (u.protocol !== 'https:' && !(fromEnv('INSTAGRAM_API') && u.protocol === 'http:')) throw new BusError('la dirección de subida tiene que ser https');
  const expires = String(input.expiresAt ?? '').trim();
  if (expires && Number.isNaN(Date.parse(expires))) throw new BusError('la caducidad tiene que ser una fecha (2027-05-01)');
  writePrivate(storageFile(), { uploadUrl: url.endsWith('/') ? url : `${url}/`, expiresAt: expires ? new Date(expires).toISOString() : null } satisfies IgStorage);
}

/** Storage as the panel sees it: never the link itself, only where it goes. */
export function storageView() {
  const s = readStorage();
  if (!s) return null;
  const u = new URL(s.uploadUrl);
  return { host: u.host, expiresAt: s.expiresAt, expired: !!s.expiresAt && Date.parse(s.expiresAt) <= Date.now() };
}

// ── Instagram's API (Instagram Login, graph.instagram.com) ───────────────────────────────────────

/** For the tests: how long to wait between looks at a container. */
export const igTesting = { pollMs: 3000 };

const apiBase = () => (fromEnv('INSTAGRAM_API') ?? 'https://graph.instagram.com/v23.0').replace(/\/$/, '');
const facebookBase = () => (fromEnv('FACEBOOK_API') ?? 'https://graph.facebook.com/v27.0').replace(/\/$/, '');
/** Where a connection's calls go. */
const baseOf = (c: Pick<IgSecret, 'api'>) => (c.api === 'facebook' ? facebookBase() : apiBase());

export class InstagramError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

async function call<T>(method: 'GET' | 'POST', url: string, params: Record<string, string>): Promise<T> {
  const target = new URL(url);
  const init: RequestInit = { method, signal: AbortSignal.timeout(60_000) };
  if (method === 'GET') for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
  else init.body = new URLSearchParams(params);
  const res = await fetch(target, init);
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } };
  if (!res.ok || body.error) throw new InstagramError(`Instagram: ${body.error?.message ?? `HTTP ${res.status}`}`, body.error?.code);
  return body as T;
}

export const igProfile = (token: string) => call<{ user_id: string; username: string; account_type?: string }>('GET', `${apiBase()}/me`, { fields: 'user_id,username,account_type', access_token: token });
/** A Unified Login token: the Instagram accounts it was given (/me is its system user, not the account). */
export const fbAccounts = (token: string) => call<{ data?: { id: string; username?: string }[] }>('GET', `${facebookBase()}/me/assigned_instagram_accounts`, { fields: 'id,username', access_token: token });
export const igCounts = (c: IgSecret) =>
  call<{ followers_count?: number; follows_count?: number; media_count?: number }>('GET', c.api === 'facebook' ? `${facebookBase()}/${c.userId}` : `${apiBase()}/me`, { fields: 'followers_count,follows_count,media_count', access_token: c.accessToken });
const igRefresh = (token: string) => call<{ access_token: string; expires_in: number }>('GET', `${new URL(apiBase()).origin}/refresh_access_token`, { grant_type: 'ig_refresh_token', access_token: token });

/**
 * Waits for a container to be ready, asking less and less often (Meta suggests about once a minute;
 * asking every few seconds is how an app reaches its request limit). PUBLISHED: it already went out.
 */
async function ready(base: string, container: string, token: string, timeoutMs = 300_000): Promise<'FINISHED' | 'PUBLISHED'> {
  const end = Date.now() + timeoutMs;
  let wait = igTesting.pollMs;
  while (Date.now() < end) {
    const r = await call<{ status_code: string; status?: string }>('GET', `${base}/${container}`, { fields: 'status_code,status', access_token: token });
    if (r.status_code === 'FINISHED' || r.status_code === 'PUBLISHED') return r.status_code;
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') throw new InstagramError(`Instagram no ha podido preparar el post (${r.status_code}: ${r.status ?? 'sin detalles'})`);
    await new Promise((ok) => setTimeout(ok, wait));
    wait = Math.min(wait * 2, igTesting.pollMs * 10);
  }
  throw new InstagramError('Instagram tarda demasiado en preparar el post');
}

/** A container's state, or null if it can't be used again (gone, expired, failed). */
async function containerState(base: string, container: string, token: string): Promise<string | null> {
  try {
    const r = await call<{ status_code: string }>('GET', `${base}/${container}`, { fields: 'status_code', access_token: token });
    return ['FINISHED', 'PUBLISHED', 'IN_PROGRESS'].includes(r.status_code) ? r.status_code : null;
  } catch {
    return null;
  }
}

/**
 * Publishes one image or a carousel and gives back the media id. The container (what Instagram
 * prepared) is handed to `keep` before publishing it: a retry publishes that same one, which Meta
 * won't publish twice, instead of making a new post.
 */
async function igPublish(c: IgSecret, caption: string, urls: string[], keep: (container: string) => void): Promise<string> {
  const base = baseOf(c);
  const { userId, accessToken: token } = c;
  const create = async (params: Record<string, string>) => (await call<{ id: string }>('POST', `${base}/${userId}/media`, { ...params, access_token: token })).id;
  let container: string;
  if (urls.length === 1) container = await create({ image_url: urls[0], caption });
  else {
    const children: string[] = [];
    for (const url of urls) children.push(await create({ image_url: url, is_carousel_item: 'true' }));
    for (const child of children) await ready(base, child, token);
    container = await create({ media_type: 'CAROUSEL', children: children.join(','), caption });
  }
  keep(container);
  await ready(base, container, token);
  return publishContainer(c, container);
}

const publishContainer = async (c: IgSecret, container: string) =>
  (await call<{ id: string }>('POST', `${baseOf(c)}/${c.userId}/media_publish`, { creation_id: container, access_token: c.accessToken })).id;

/** The account's latest posts, to see whether one already went out. */
async function recentMedia(c: IgSecret): Promise<{ id: string; caption?: string; permalink?: string; timestamp?: string }[]> {
  const path = c.api === 'facebook' ? `${facebookBase()}/${c.userId}/media` : `${apiBase()}/me/media`;
  return (await call<{ data?: { id: string; caption?: string; permalink?: string; timestamp?: string }[] }>('GET', path, { fields: 'id,caption,permalink,timestamp', limit: '15', access_token: c.accessToken })).data ?? [];
}

const sameCaption = (x: string | undefined, y: string) => (x ?? '').replace(/\s+/g, ' ').trim() === y.replace(/\s+/g, ' ').trim();

/**
 * The post, if it is already on the account: same caption, published after it was asked for. Meta
 * sometimes answers an error (its request limit) to a publication that did go out.
 */
async function alreadyOut(c: IgSecret, caption: string, sinceIso: string): Promise<{ id: string; permalink: string | null } | null> {
  // A couple of minutes of slack, for clocks that don't agree.
  const since = Date.parse(sinceIso) - 2 * 60_000;
  const hit = (await recentMedia(c)).find((m) => sameCaption(m.caption, caption) && (!m.timestamp || Date.parse(m.timestamp) >= since));
  return hit ? { id: hit.id, permalink: hit.permalink ?? null } : null;
}

/** Meta's request limits (codes 4, 17, 32, 613): waiting is the only way out. */
const isRateLimit = (e: unknown) => e instanceof InstagramError && [4, 17, 32, 613].includes(e.code ?? 0);

const INSIGHTS = ['views', 'reach', 'likes', 'comments', 'saved', 'shares', 'total_interactions', 'follows', 'profile_visits'];
const CORE_INSIGHTS = ['views', 'reach', 'likes', 'comments', 'saved', 'shares', 'total_interactions'];

async function igMetrics(c: IgSecret, mediaId: string): Promise<{ metrics: Record<string, number | string>; insights: boolean }> {
  const token = c.accessToken;
  const base = baseOf(c);
  const counts = await call<Record<string, any>>('GET', `${base}/${mediaId}`, { fields: 'like_count,comments_count,permalink', access_token: token });
  const metrics: Record<string, number | string> = {};
  for (const k of ['like_count', 'comments_count']) if (typeof counts[k] === 'number') metrics[k] = counts[k];
  const get = (list: string[]) => call<{ data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }>('GET', `${base}/${mediaId}/insights`, { metric: list.join(','), period: 'lifetime', access_token: token });
  let body;
  try {
    body = await get(INSIGHTS);
  } catch (e) {
    // Without the insights permission (10, 200), only the counters; a metric a post doesn't have (100), the core ones.
    if (e instanceof InstagramError && [10, 200].includes(e.code ?? 0)) return { metrics, insights: false };
    if (!(e instanceof InstagramError) || e.code !== 100) throw e;
    body = await get(CORE_INSIGHTS);
  }
  for (const d of body.data ?? []) {
    const v = d.total_value?.value ?? d.values?.[0]?.value;
    if (typeof v === 'number') metrics[d.name] = v;
  }
  return { metrics, insights: true };
}

/** Puts the images where Instagram can read them; gives back their addresses, in order. */
async function upload(files: string[]): Promise<string[]> {
  const s = readStorage();
  if (!s) throw new BusError('falta el almacenamiento de las imágenes (Configuración → Plugins → Instagram)');
  if (s.expiresAt && Date.parse(s.expiresAt) <= Date.now()) throw new BusError(`el enlace del almacenamiento caducó el ${s.expiresAt.slice(0, 10)}: pon uno nuevo en Configuración → Plugins`);
  const folder = randomBytes(16).toString('hex');
  const urls: string[] = [];
  for (const [i, f] of files.entries()) {
    const url = `${s.uploadUrl}${folder}/${String(i + 1).padStart(2, '0')}.jpg`;
    const put = await fetch(url, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: readFileSync(f), signal: AbortSignal.timeout(120_000) });
    if (!put.ok) throw new BusError(`no he podido subir la imagen ${i + 1} al almacenamiento (HTTP ${put.status})`);
    const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(30_000) });
    if (!head.ok) throw new BusError(`la imagen ${i + 1} se ha subido pero no se puede leer (HTTP ${head.status})`);
    urls.push(url);
  }
  return urls;
}

/** Once published, the images aren't needed there: deleted if the storage lets (if not, its own rule clears them). */
async function removeUploads(urls: string[]) {
  for (const url of urls) await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(30_000) }).catch(() => null);
}

const REFRESH_AFTER_MS = 7 * 86_400_000;

/** The project's connection, renewed if it is more than a week old (only `serve` renews: one writer). */
async function connection(config: Config, renew: boolean): Promise<IgSecret> {
  const s = readIgSecret(config);
  if (!s) throw new BusError('la cuenta de Instagram del proyecto no está conectada (Configuración → Plugins → Instagram)');
  // Only Instagram Login tokens are renewed this way; a Unified Login one doesn't expire by default.
  if (renew && s.api !== 'facebook' && Date.now() - Date.parse(s.refreshedAt) > REFRESH_AFTER_MS) {
    try {
      const fresh = await igRefresh(s.accessToken);
      Object.assign(s, { accessToken: fresh.access_token, refreshedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + fresh.expires_in * 1000).toISOString(), lastError: null });
    } catch (e) {
      s.lastError = `No he podido renovar la conexión: ${(e as Error).message}`;
    }
    writeIgSecret(config, s);
  }
  return s;
}

// ── The agents' tools ───────────────────────────────────────────────────────────────────────────

const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';

export const approvalLabel: Record<string, string> = {
  pending: 'esperando la aprobación de la persona',
  approved: 'aprobado',
  rejected: 'rechazado',
  withdrawn: 'cancelado',
  publishing: 'publicándose',
  published: 'publicado',
  failed: 'falló al publicar',
};

export function approvalLine(a: Approval): string {
  const r = a.result as { permalink?: string; error?: string; mediaId?: string } | null;
  const when = (a.status === 'pending' || a.status === 'approved') && a.slot ? ` para el ${a.slot}` : '';
  const extra =
    a.status === 'published' ? ` → ${r?.permalink ?? `media ${r?.mediaId}`}` : a.status === 'failed' && r?.error ? `: ${r.error}` : (a.status === 'rejected' || a.status === 'withdrawn') && a.note ? `: «${a.note}»` : '';
  return `${a.id} «${a.title}»${a.item ? ` (${a.item})` : ''} — ${approvalLabel[a.status] ?? a.status}${when}${extra}`;
}

export function standardText(): string {
  return `Qué es un post de Instagram para Foreman. Tu proyecto guarda sus posts donde y como quiera; para publicar uno se lo pasas a Foreman con instagram_submit, con estos datos:

- title: un nombre corto para reconocerlo (como mucho ${IG.title} caracteres).
- caption: el texto exacto que se publica, hashtags incluidos. Como mucho ${IG.caption} caracteres y ${IG.hashtags} hashtags.
- images: las rutas de las imágenes en el proyecto, en el orden en que salen. JPEG de ${IG.width}×${IG.height} (4:5), entre 1 y ${IG.images}, hasta 8 MB cada una. Una sola es un post suelto; varias, un carrusel. Cómo se hacen no importa.
- slot (opcional): cuándo sale, en ISO 8601 con desfase (2026-11-20T20:00:00+01:00). Sin él, sale en cuanto la persona lo aprueba.
- ref (opcional): cómo lo llama tu proyecto (su carpeta, su id). Sirve para reconocerlo en instagram_posts y en lo que te llegue; si pides otra vez un post con la misma ref, la nueva petición sustituye a la anterior.

Foreman copia las imágenes al pedirlo: lo que la persona aprueba es esa copia, y es lo que sale. Si cambias algo después, vuelve a pedirlo con la misma ref.
Lo que pase (aprobado, rechazado con su motivo, publicado con su enlace, fallido) te llega como nota en el ticket desde el que lo pediste. Apúntalo donde tu proyecto guarde sus posts.
Comprueba un post con instagram_check antes de pedirlo. Publica Foreman, nunca tú.`;
}

const postSchema = {
  title: { type: 'string', description: `Un nombre corto para reconocerlo (como mucho ${IG.title} caracteres).` },
  caption: { type: 'string', description: `El texto exacto que se publica, hashtags incluidos (como mucho ${IG.caption} caracteres y ${IG.hashtags} hashtags).` },
  images: { type: 'array', items: { type: 'string' }, description: `Las rutas de las imágenes en el proyecto (relativas a la raíz), en orden. JPEG de ${IG.width}×${IG.height}, de 1 a ${IG.images}.` },
  slot: { type: 'string', description: 'Cuándo sale, en ISO 8601 con desfase (2026-11-20T20:00:00+01:00). Opcional: sin él, en cuanto se aprueba.' },
  ref: { type: 'string', description: 'Cómo lo llama tu proyecto (su carpeta, su id). Opcional; una petición nueva con la misma ref sustituye a la anterior.' },
};

const problemsText = (p: string[]) => `No cumple el estándar:\n${p.map((x) => `- ${x}`).join('\n')}`;

export function instagramTools(bus: Bus, s: PluginSettings, agent: string, ticketId: number | null) {
  const config = bus.config;
  const approvals = new Approvals(bus.db);
  const noCall = () => {
    throw new BusError('esta herramienta espera a Instagram: llámala de forma normal');
  };
  const id = { type: 'integer', description: 'El número de la petición (de instagram_submit o instagram_posts).' };
  const own = (n: unknown): Approval => {
    const a = approvals.get(Number(n));
    if (!a || a.plugin !== 'instagram') throw new BusError(`no existe la petición ${n}`);
    return a;
  };
  return [
    {
      name: 'instagram_standard',
      description: 'Qué es un post de Instagram para Foreman: los datos que le pasas para publicarlo y lo que tiene que cumplir. Léelo antes de preparar uno.',
      inputSchema: { type: 'object', properties: {} },
      call: () => standardText(),
    },
    {
      name: 'instagram_check',
      description: 'Comprueba si un post cumple el estándar, con los mismos datos que instagram_submit, sin pedir nada. Dice qué falla.',
      inputSchema: { type: 'object', properties: postSchema, required: ['title', 'caption', 'images'] },
      call: (a: Record<string, any>) => {
        const { post, problems } = checkPost(config, a);
        return problems.length ? problemsText(problems) : `Cumple el estándar: ${post.images.length} ${post.images.length === 1 ? 'imagen' : 'imágenes'}, caption de ${post.caption.length} caracteres.`;
      },
    },
    {
      name: 'instagram_submit',
      description:
        'Pide a la persona que apruebe un post para publicarlo en la cuenta del proyecto. Foreman copia las imágenes: lo que ella ve y aprueba es exactamente lo que sale. ' +
        'Si lo aprueba, Foreman lo publica a la hora de su slot (o enseguida, si no tiene). Lo que decida y lo que pase al publicarlo te llega en este ticket. ' +
        'No hace falta preguntarle con ask_human: esto ya es la pregunta. Tú no publicas nunca.',
      inputSchema: { type: 'object', properties: postSchema, required: ['title', 'caption', 'images'] },
      call: (a: Record<string, any>) => {
        const { post, problems } = checkPost(config, a);
        if (problems.length) throw new BusError(problemsText(problems));
        if (!readIgSecret(config)) throw new BusError('la cuenta de Instagram del proyecto no está conectada: pídele a la persona que la conecte en Configuración → Plugins');
        const files = post.images.map((i) => readFileSync(resolve(config.root, i.path)));
        const h = createHash('sha256').update(JSON.stringify({ caption: post.caption, slot: post.slot }));
        for (const f of files) h.update(f);
        const replaced = approvals.live('instagram', post.ref);
        const req = approvals.request({
          plugin: 'instagram',
          item: post.ref,
          title: post.title,
          slot: post.slot,
          hash: h.digest('hex').slice(0, 32),
          payload: { caption: post.caption, images: post.images.map((_, i) => `${String(i + 1).padStart(2, '0')}.jpg`), from: post.images.map((i) => i.path) },
          agent,
          ticketId,
        });
        const dir = copyDir(config, req.id);
        mkdirSync(dir, { recursive: true });
        files.forEach((f, i) => writeFileSync(join(dir, `${String(i + 1).padStart(2, '0')}.jpg`), f));
        for (const old of replaced) {
          approvals.set(old.id, 'withdrawn', { note: `Sustituida por la petición ${req.id}.` });
          rmSync(copyDir(config, old.id), { recursive: true, force: true });
        }
        return `Pedida la aprobación de «${post.title}»: petición ${req.id}${replaced.length ? ` (sustituye a ${replaced.map((x) => x.id).join(', ')})` : ''}. La persona lo verá en el panel; si lo aprueba, sale ${post.slot ? `el ${post.slot}` : 'enseguida'}. Te llegará lo que pase${ticketId ? ' en este ticket' : ''}. No lo publiques tú.`;
      },
    },
    {
      name: 'instagram_posts',
      description: 'Los posts que se han pedido a Foreman, los más recientes primero: en qué están (esperando, aprobado, publicado con su enlace, rechazado con el motivo, fallido con el error, cancelado).',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'withdrawn', 'publishing', 'published', 'failed'], description: 'Solo los que están en este estado (opcional).' },
          ref: { type: 'string', description: 'Solo los de esta ref (opcional).' },
        },
      },
      call: (a: Record<string, any>) => {
        const list = approvals.list('instagram', { status: has(a.status) ? [a.status] : undefined, limit: 50 }).filter((x) => !has(a.ref) || x.item === text(a.ref));
        return list.map(approvalLine).join('\n') || 'No hay ninguno.';
      },
    },
    {
      name: 'instagram_cancel',
      description: 'Cancela un post que espera la aprobación, aprobado que aún no ha salido o que falló: no se publicará. Lo publicado no se puede quitar desde aquí.',
      inputSchema: { type: 'object', properties: { id, reason: { type: 'string', description: 'Por qué, en una frase.' } }, required: ['id', 'reason'] },
      call: (a: Record<string, any>) => {
        const x = own(a.id);
        if (!['pending', 'approved', 'failed'].includes(x.status)) throw new BusError(`la petición ${x.id} está ${approvalLabel[x.status]}: no se puede cancelar`);
        approvals.set(x.id, 'withdrawn', { note: text(a.reason) || 'Cancelado.' });
        rmSync(copyDir(config, x.id), { recursive: true, force: true });
        return `Cancelado: «${x.title}» no se publicará.`;
      },
    },
    {
      name: 'instagram_status',
      description: 'La cuenta de Instagram conectada al proyecto: usuario, seguidores, publicaciones y hasta cuándo vale la conexión.',
      inputSchema: { type: 'object', properties: {} },
      call: noCall,
      run: async () => {
        const c = await connection(config, false);
        const n = await igCounts(c);
        const st = storageView();
        return [
          `@${c.username}: ${n.followers_count ?? '?'} seguidores, ${n.media_count ?? '?'} publicaciones.`,
          c.api === 'facebook'
            ? 'Conexión: Unified Login (app nueva de Meta); su token no caduca salvo que su configuración diga otra cosa.'
            : `Conexión: ${c.expiresAt ? `vale hasta el ${c.expiresAt.slice(0, 10)}` : 'sin fecha de caducidad conocida'}; Foreman la renueva sola.${c.lastError ? ` Ojo: ${c.lastError}` : ''}`,
          st ? `Almacenamiento de imágenes: ${st.host}${st.expired ? ' (caducado)' : st.expiresAt ? `, hasta el ${st.expiresAt.slice(0, 10)}` : ''}.` : 'Falta el almacenamiento de imágenes: sin él no se puede publicar.',
        ].join('\n');
      },
    },
    {
      name: 'instagram_stats',
      description: 'Las métricas de lo que ha publicado Foreman (likes, comentarios, alcance, guardados…), de uno o de todos. Te las devuelve: guárdalas donde tu proyecto guarde sus posts. Instagram tarda hasta 48 h en tenerlas completas.',
      inputSchema: { type: 'object', properties: { id: { ...id, description: 'El número de la petición. Sin él, todos los publicados.' }, ref: { type: 'string', description: 'O su ref.' } } },
      call: noCall,
      run: async (a: Record<string, any>) => {
        const c = await connection(config, false);
        const list = approvals.list('instagram', { status: ['published'] }).filter((x) => (has(a.id) ? x.id === Number(a.id) : has(a.ref) ? x.item === text(a.ref) : true));
        if (!list.length) return has(a.id) || has(a.ref) ? 'Foreman no ha publicado ese post.' : 'Foreman no ha publicado ningún post todavía.';
        const out: string[] = [];
        let insights = true;
        for (const x of list) {
          const mediaId = String(x.result?.mediaId ?? '');
          if (!mediaId) continue;
          const m = await igMetrics(c, mediaId);
          insights &&= m.insights;
          out.push(`- ${x.id} «${x.title}»${x.item ? ` (${x.item})` : ''}: ${Object.entries(m.metrics).map(([k, v]) => `${k} ${v}`).join(', ') || 'sin datos todavía'}`);
        }
        return `Métricas a ${new Date().toISOString()}:\n${out.join('\n')}${insights ? '' : '\nLa conexión no tiene el permiso de estadísticas (instagram_business_manage_insights): solo likes y comentarios.'}`;
      },
    },
  ];
}

/** For an agent with the plugin, in its prompt (tickets and the Chat). */
export function instagramNote(config: Config, agent: string): string {
  const s = config.plugins?.instagram;
  if (!s || !s.agents.includes(agent)) return '';
  const t = (n: string) => `mcp__${config.mcpName}__${n}`;
  return `
## Instagram

El proyecto publica en su cuenta de Instagram con el plugin de Foreman. Tus posts los guardas donde diga el proyecto; para publicar uno se lo pasas a Foreman: lee qué datos lleva con ${t('instagram_standard')}, compruébalo con ${t('instagram_check')} y pide la aprobación con ${t('instagram_submit')}. La persona lo aprueba en el panel y Foreman lo publica a su hora; lo que pase te llega al ticket, y lo apuntas en el post. Tú no publicas nunca, ni con otras herramientas ni con scripts. ${t('instagram_posts')} dice en qué está cada uno, ${t('instagram_cancel')} cancela uno que no ha salido y ${t('instagram_stats')} trae las métricas de lo publicado.
`;
}

// ── Publishing, in `serve` ──────────────────────────────────────────────────────────────────────

/**
 * What `serve` does for a project with the plugin: connecting the account, the person's approvals,
 * publishing what is due and renewing the connection.
 */
export class InstagramPublisher {
  readonly approvals: Approvals;
  /** False (serve with --no-dispatch): nothing goes out. */
  enabled = true;
  private round: Promise<void> | null = null;
  private bus: Bus;
  private settings: () => PluginSettings | null;
  private changed: () => void;

  constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void) {
    this.bus = bus;
    this.settings = settings;
    this.changed = changed;
    this.approvals = new Approvals(bus.db);
  }

  get config() {
    return this.bus.config;
  }

  /**
   * Checks the token with Instagram and keeps it in the project's secrets. It can be either kind:
   * from Instagram Login (older apps) or from Unified Login (new apps), tried in that order.
   */
  async connect(token: string) {
    const t = String(token ?? '').trim();
    if (!t) throw new BusError('pega el token de la cuenta');
    const at = new Date().toISOString();
    let secret: IgSecret;
    try {
      const p = await igProfile(t);
      // Its age is unknown: renewed the first time it is a day old (a new one can't be renewed sooner).
      secret = { userId: p.user_id, username: p.username, accessToken: t, connectedAt: at, refreshedAt: new Date(Date.now() - REFRESH_AFTER_MS + 86_400_000).toISOString(), expiresAt: null, lastError: null, api: 'instagram' };
    } catch (first) {
      let accounts: { id: string; username?: string }[];
      try {
        accounts = (await fbAccounts(t)).data ?? [];
      } catch {
        throw new BusError(`Instagram no acepta ese token: ${(first as Error).message.replace(/^Instagram: /, '')}`);
      }
      if (!accounts.length)
        throw new BusError('el token es bueno, pero no tiene ninguna cuenta de Instagram asignada: en la configuración de «Unified login» de la app, añade el permiso business_management, genera el token otra vez y vuelve a probar');
      const a = accounts[0];
      secret = { userId: a.id, username: a.username ?? a.id, accessToken: t, connectedAt: at, refreshedAt: at, expiresAt: null, lastError: null, api: 'facebook' };
    }
    writeIgSecret(this.config, secret);
    this.changed();
    return this.view();
  }

  disconnect() {
    writeIgSecret(this.config, null);
    this.changed();
  }

  /** For the panel: the connection (never the token), the storage and the recent posts. */
  view() {
    const s = this.settings();
    const c = readIgSecret(this.config);
    return {
      on: !!s,
      agents: s?.agents ?? [],
      connection: c ? { username: c.username, connectedAt: c.connectedAt, refreshedAt: c.refreshedAt, expiresAt: c.expiresAt, error: c.lastError ?? null, kind: c.api ?? 'instagram' } : null,
      storage: storageView(),
      approvals: this.approvals.list('instagram', { limit: 30 }).filter((a) => !(a.status === 'withdrawn' && /^Sustituida/.test(a.note ?? ''))),
    };
  }

  /** For the state the panel reads every time: what waits for her, and what failed. */
  summary() {
    return {
      pending: this.approvals.list('instagram', { status: ['pending'] }).map((a) => ({ id: a.id, title: a.title, item: a.item, agent: a.agent, ticketId: a.ticketId, slot: a.slot, at: a.requestedAt })),
      failed: this.approvals.list('instagram', { status: ['failed'] }).map((a) => ({ id: a.id, title: a.title, item: a.item, ticketId: a.ticketId, error: String(a.result?.error ?? ''), at: a.updatedAt })),
    };
  }

  /** One post, as it was handed over, for the person to look at. */
  detail(id: number) {
    const a = this.approvals.get(id);
    if (!a || a.plugin !== 'instagram') throw new BusError(`no existe la petición ${id}`);
    const images: string[] = (a.payload.images ?? []).filter((n: string) => existsSync(join(copyDir(this.config, id), n)));
    return { approval: { ...a, payload: undefined }, caption: String(a.payload.caption ?? ''), images, from: a.payload.from ?? [], connected: !!readIgSecret(this.config), storage: !!storageView() };
  }

  /** One of the images of its copy, for the panel. */
  image(id: number, name: string): Buffer {
    if (!/^\d\d\.jpg$/.test(name)) throw new BusError('imagen no válida');
    const file = join(copyDir(this.config, id), name);
    if (!existsSync(file)) throw new BusError('no existe esa imagen');
    return readFileSync(file);
  }

  approve(id: number) {
    const a = this.approvals.get(id);
    if (!a || a.status !== 'pending') throw new BusError('esta petición ya no espera: recarga');
    if (!readIgSecret(this.config)) throw new BusError('conecta antes la cuenta de Instagram (Configuración → Plugins)');
    const done = this.approvals.set(id, 'approved', { decided: true, note: null });
    this.note(done, `Instagram: la persona ha aprobado «${done.title}» (petición ${done.id}${done.item ? `, ${done.item}` : ''}). ${done.slot && Date.parse(done.slot) > Date.now() ? `Foreman lo publica el ${done.slot}.` : 'Foreman lo publica ahora.'}`, false);
    this.changed();
    void this.tick();
    return done;
  }

  reject(id: number, reason: string) {
    const a = this.approvals.get(id);
    if (!a || a.status !== 'pending') throw new BusError('esta petición ya no espera: recarga');
    const why = String(reason ?? '').trim();
    if (!why) throw new BusError('di por qué lo rechazas: le llega al agente para que lo arregle');
    const done = this.approvals.set(id, 'rejected', { note: why, decided: true });
    rmSync(copyDir(this.config, id), { recursive: true, force: true });
    this.note(done, `Instagram: la persona ha rechazado «${done.title}» (petición ${done.id}${done.item ? `, ${done.item}` : ''}). Motivo: ${why}\nArréglalo y vuelve a pedir la aprobación con instagram_submit${done.item ? ` (con la misma ref)` : ''}.`, true);
    this.changed();
    return done;
  }

  /** A post that failed goes out again, as it was approved. */
  retry(id: number) {
    const a = this.approvals.get(id);
    if (!a || a.status !== 'failed') throw new BusError('solo se reintenta un post que falló');
    // What it prepared stays: the retry publishes that same container, never a new post.
    this.approvals.set(id, 'approved', { result: a.result?.containerId ? { containerId: a.result.containerId } : null });
    this.changed();
    void this.tick();
  }

  /** What is due goes out; the connection renews when it is old. Every 30 s from `serve`. */
  tick(nowMs = Date.now()): Promise<void> {
    // One round at a time: a call while one goes waits for it, then makes its own.
    const run = (this.round ?? Promise.resolve()).then(() => this.publishDue(nowMs));
    this.round = run.catch(() => {});
    return run;
  }

  private async publishDue(nowMs: number) {
    if (!this.enabled || !this.settings()) return;
    if (readIgSecret(this.config)) await connection(this.config, true).catch(() => null);
    for (const a of this.approvals.list('instagram', { status: ['approved'] }).reverse()) {
      if (a.slot && Date.parse(a.slot) > nowMs) continue;
      try {
        await this.publish(a);
      } finally {
        this.changed();
      }
    }
  }

  /**
   * Publishes an approved post, never twice: before anything it looks whether it is already on the
   * account (and if it can't look, it doesn't publish); a retry reuses the container it prepared;
   * and an error from Meta is checked against the account before it counts as a failure.
   */
  private async publish(a: Approval) {
    const dir = copyDir(this.config, a.id);
    const files = (a.payload.images ?? []).map((n: string) => join(dir, n));
    const caption = String(a.payload.caption ?? '');
    const since = a.requestedAt;
    let container = (a.result?.containerId as string | undefined) ?? null;
    const done = (c: IgSecret, mediaId: string, permalink: string | null, how: string) => {
      const at = new Date().toISOString();
      this.approvals.set(a.id, 'published', { result: { mediaId, permalink, publishedAt: at, ...(container ? { containerId: container } : {}) } });
      rmSync(dir, { recursive: true, force: true });
      this.note(a, `Instagram: publicado «${a.title}» (petición ${a.id}${a.item ? `, ${a.item}` : ''})${how}: ${permalink ?? `media ${mediaId}`}. Apúntalo en el post.`, false);
    };
    const fail = (error: string) => {
      this.approvals.set(a.id, 'failed', { result: { error, ...(container ? { containerId: container } : {}) } });
      this.note(a, `Instagram: no se ha podido publicar «${a.title}» (petición ${a.id}): ${error}. La persona puede reintentarlo desde el panel.`, false);
    };
    this.approvals.set(a.id, 'publishing', { result: container ? { containerId: container } : null });
    this.changed();
    let c: IgSecret;
    try {
      c = await connection(this.config, false);
      // Already out (an earlier attempt Meta answered with an error)? Then it is done.
      const out = await alreadyOut(c, caption, since);
      if (out) return done(c, out.id, out.permalink, ', que ya estaba en la cuenta (no se ha vuelto a publicar)');
    } catch (e) {
      return fail(`no he podido comprobar si ya estaba publicado, así que no lo publico: ${(e as Error).message}${isRateLimit(e) ? '. Meta limita las peticiones: espera una hora antes de reintentar' : ''}`);
    }
    // The container of an earlier attempt, if it is still good.
    if (container) {
      const state = await containerState(baseOf(c), container, c.accessToken);
      if (state === 'PUBLISHED') {
        const out = await alreadyOut(c, caption, since).catch(() => null);
        return out ? done(c, out.id, out.permalink, ', que ya estaba en la cuenta') : fail('Instagram dice que ya está publicado, pero no lo encuentro en la cuenta: míralo en Instagram antes de reintentar');
      }
      if (state !== 'FINISHED') container = null;
    }
    if (!container && (!files.length || !files.every(existsSync))) return fail('falta la copia de las imágenes: vuelve a pedirlo');
    let urls: string[] = [];
    try {
      const mediaId = container
        ? await publishContainer(c, container)
        : await (async () => {
            urls = await upload(files);
            return igPublish(c, caption, urls, (id) => {
              container = id;
              this.approvals.set(a.id, 'publishing', { result: { containerId: id } });
            });
          })();
      const permalink = await call<{ permalink?: string }>('GET', `${baseOf(c)}/${mediaId}`, { fields: 'permalink', access_token: c.accessToken })
        .then((r) => r.permalink ?? null)
        .catch(() => null);
      done(c, mediaId, permalink, ` el ${new Date().toISOString()}`);
    } catch (e) {
      // Meta may have published it anyway: look before calling it a failure.
      const out = await alreadyOut(c, caption, since).catch(() => null);
      if (out) return done(c, out.id, out.permalink, ' (Meta respondió con un error, pero sí ha salido; no se ha vuelto a publicar)');
      fail(`${(e as Error).message}${isRateLimit(e) ? '. Meta limita las peticiones: espera una hora antes de reintentar' : ''}`);
    } finally {
      if (urls.length) await removeUploads(urls);
    }
  }

  private note(a: Approval, body: string, wake: boolean) {
    if (a.ticketId == null) return;
    try {
      this.bus.pluginNote(a.ticketId, body, wake);
    } catch {}
  }
}
