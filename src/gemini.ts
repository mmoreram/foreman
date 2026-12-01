import { live } from './kept.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { BusError, type Bus } from './bus.ts';
import { fromEnv, type Config } from './config.ts';
import { secretsDir } from './machines.ts';
import type { PluginSettings } from './plugins.ts';
import { localDate } from './schedule.ts';

/**
 * The Gemini plugin (specs/plugins.md): images made with Google's image models (Nano Banana), for
 * the agents it is given to. Nothing goes out, so nothing waits for the person; but unlike Claude
 * on her plan, every image costs real money (there is no free tier for them), so each project has
 * a cap of images a day and every one is noted (gemini_images), with what it would cost, for
 * Uso de la IA. The key stays in the project's secrets: no agent sees it.
 */

/** The image models Gemini has today (November 2026), the recommended one first. */
export const GEMINI_MODELS = [
  { id: 'gemini-nano-banana-2.1', name: 'Nano Banana 2.1', note: 'el recomendado: buena calidad y barato', usd: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 } },
  { id: 'gemini-3.1-flash-image', name: 'Nano Banana 2', usd: { '1K': 0.067, '2K': 0.101, '4K': 0.151 }, note: 'estable' },
  { id: 'gemini-3.1-flash-lite-image', name: 'Nano Banana 2 Lite', usd: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 }, note: 'el más barato; flojo con varias referencias' },
  { id: 'gemini-3-pro-image', name: 'Nano Banana Pro', usd: { '1K': 0.134, '2K': 0.134, '4K': 0.24 }, note: 'la mejor calidad, la más cara' },
] as const;
export type GeminiModel = (typeof GEMINI_MODELS)[number]['id'];
export const DEFAULT_MODEL: GeminiModel = 'gemini-nano-banana-2.1';
export const SIZES = ['1K', '2K', '4K'] as const;
export type ImageSize = (typeof SIZES)[number];
export const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'] as const;
export const GEMINI_LIMITS = { prompt: 8000, references: 14, referenceBytes: 7 * 1024 * 1024, perDayMax: 500 };

const REF_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const OUT_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

/** What an image would cost through the API, in dollars: an estimate from Google's price list. */
export function imageUsd(model: string, size: string): number {
  const m = GEMINI_MODELS.find((x) => x.id === model);
  return m ? ((m.usd as Record<string, number>)[size] ?? m.usd['1K']) : 0;
}

/** The plugin's settings (checked by parsePlugins when the config loads), with their defaults. */
export function checkGeminiSettings(s: PluginSettings): { model: GeminiModel; size: ImageSize; perDay: number } {
  return { model: (s.model ?? DEFAULT_MODEL) as GeminiModel, size: (s.size ?? '1K') as ImageSize, perDay: s.perDay ?? 30 };
}

// ── The key ─────────────────────────────────────────────────────────────────────────────────────

export type GeminiSecret = { apiKey: string; connectedAt: string; lastError: string | null; off?: string | null };
const secretFile = (config: Config) => join(secretsDir(config), 'plugins', 'gemini.json');

/** The key as Foreman uses it: none while disconnected (see kept.ts). */
export const readGeminiSecret = (config: Config): GeminiSecret | null => live(keptGeminiSecret(config));
/** The key as it is kept, disconnected or not. */
export const keptGeminiSecret = (config: Config): GeminiSecret | null => {
  try {
    return JSON.parse(readFileSync(secretFile(config), 'utf8')) as GeminiSecret;
  } catch {
    return null;
  }
};
export function writeGeminiSecret(config: Config, s: GeminiSecret | null) {
  const file = secretFile(config);
  if (!s) return void rmSync(file, { force: true });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
}

// ── Google's API ────────────────────────────────────────────────────────────────────────────────

const apiBase = () => (fromEnv('GEMINI_API') ?? 'https://generativelanguage.googleapis.com/v1').replace(/\/$/, '');

export class GeminiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Google's error, in words the person can act on. */
function explain(status: number, body: any): string {
  const msg = String(body?.error?.message ?? '').slice(0, 300);
  const reason = String(body?.error?.details?.find?.((d: any) => d?.reason)?.reason ?? body?.error?.status ?? '');
  if (reason === 'API_KEY_INVALID' || /api key not valid/i.test(msg)) return 'Google no acepta la clave: cópiala otra vez de AI Studio';
  if (status === 403) return `Google no deja usar la clave (${msg || 'permiso denegado'}): puede que el proyecto necesite facturación activa o que la clave esté restringida o bloqueada`;
  if (status === 402) return 'se ha acabado el crédito de prepago de Google: añade saldo en AI Studio';
  if (status === 429) return `Google limita las peticiones ahora mismo (${msg || 'demasiadas'}): espera un poco y vuelve a probar`;
  if (status === 400 && /billing|free tier|not available/i.test(msg)) return `${msg}: las imágenes no tienen nivel gratuito, hace falta facturación activa en el proyecto de Google`;
  return `Gemini: ${msg || `HTTP ${status}`}`;
}

async function call(path: string, key: string, init: { method: 'GET' | 'POST'; body?: unknown; timeoutMs?: number }): Promise<any> {
  const res = await fetch(`${apiBase()}${path}`, {
    method: init.method,
    headers: { 'x-goog-api-key': key, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) throw new GeminiError(explain(res.status, body), res.status);
  return body;
}

/** One image from a prompt (and, if given, reference images). Gives back its bytes, type and what the model said. */
export async function generateImage(key: string, input: { model: string; prompt: string; aspect: string | null; size: string; references: { mime: string; data: Buffer }[] }) {
  const parts: unknown[] = [{ text: input.prompt }, ...input.references.map((r) => ({ inline_data: { mime_type: r.mime, data: r.data.toString('base64') } }))];
  const imageConfig: Record<string, string> = { imageSize: input.size };
  if (input.aspect) imageConfig.aspectRatio = input.aspect;
  const body = await call(`/models/${input.model}:generateContent`, key, {
    method: 'POST',
    body: { contents: [{ parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig } },
    timeoutMs: 180_000,
  });
  const out = (body?.candidates?.[0]?.content?.parts ?? []) as { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[];
  const image = out.find((p) => !p.thought && (p.inlineData?.data || p.inline_data?.data));
  const said = out.filter((p) => p.text && !p.thought).map((p) => p.text!.trim()).join('\n').trim();
  if (!image) {
    const why = body?.promptFeedback?.blockReason ?? body?.candidates?.[0]?.finishReason ?? null;
    throw new GeminiError(`Gemini no ha devuelto ninguna imagen${why ? ` (${why})` : ''}${said ? `: ${said.slice(0, 400)}` : ''}`, 200);
  }
  const mime = image.inlineData?.mimeType ?? image.inline_data?.mime_type ?? 'image/png';
  return { mime, data: Buffer.from(image.inlineData?.data ?? image.inline_data?.data ?? '', 'base64'), said };
}

// ── What it made: one row per image ─────────────────────────────────────────────────────────────

export const GEMINI_SCHEMA = `
CREATE TABLE IF NOT EXISTS gemini_images (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  agent TEXT,
  ticket_id INTEGER,
  model TEXT NOT NULL,
  size TEXT NOT NULL,
  aspect TEXT,
  prompt TEXT NOT NULL,
  path TEXT,
  ok INTEGER NOT NULL,
  error TEXT,
  usd REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS gemini_images_at ON gemini_images(at);
`;

export type GeminiImage = { id: number; at: string; agent: string | null; ticketId: number | null; model: string; size: string; aspect: string | null; prompt: string; path: string | null; ok: boolean; error: string | null; usd: number };
const toImage = (r: any): GeminiImage => ({ id: Number(r.id), at: r.at, agent: r.agent ?? null, ticketId: r.ticket_id == null ? null : Number(r.ticket_id), model: r.model, size: r.size, aspect: r.aspect ?? null, prompt: r.prompt, path: r.path ?? null, ok: !!r.ok, error: r.error ?? null, usd: Number(r.usd) });

export class GeminiLog {
  private db: DatabaseSync;
  private tz: string;
  constructor(db: DatabaseSync, tz: string) {
    this.db = db;
    this.tz = tz;
    db.exec(GEMINI_SCHEMA);
  }
  add(row: Omit<GeminiImage, 'id' | 'at'>): GeminiImage {
    const id = Number(
      this.db
        .prepare('INSERT INTO gemini_images (at, agent, ticket_id, model, size, aspect, prompt, path, ok, error, usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(new Date().toISOString(), row.agent, row.ticketId, row.model, row.size, row.aspect, row.prompt.slice(0, 2000), row.path, row.ok ? 1 : 0, row.error, row.usd).lastInsertRowid,
    );
    return toImage(this.db.prepare('SELECT * FROM gemini_images WHERE id = ?').get(id));
  }
  /** The images made today (in the project's zone): what the daily cap counts. */
  today(nowMs = Date.now()): number {
    const day = localDate(nowMs, this.tz);
    return this.db
      .prepare("SELECT at FROM gemini_images WHERE ok = 1 AND at >= ?")
      .all(new Date(nowMs - 2 * 86_400_000).toISOString())
      .filter((r: any) => localDate(Date.parse(r.at), this.tz) === day).length;
  }
  list(limit = 30): GeminiImage[] {
    return this.db.prepare('SELECT * FROM gemini_images ORDER BY id DESC LIMIT ?').all(limit).map(toImage);
  }
  get(id: number): GeminiImage | null {
    const r = this.db.prepare('SELECT * FROM gemini_images WHERE id = ?').get(id);
    return r ? toImage(r) : null;
  }
  /** For Uso de la IA: how many and what they would cost, in the last `days`, by day and by model. */
  summary(days: number, nowMs = Date.now()) {
    const since = new Date(nowMs - days * 86_400_000).toISOString();
    const rows = this.db.prepare('SELECT * FROM gemini_images WHERE ok = 1 AND at >= ?').all(since).map(toImage);
    const byDay: Record<string, number> = {};
    const byModel: Record<string, { images: number; usd: number }> = {};
    for (const r of rows) {
      const d = localDate(Date.parse(r.at), this.tz);
      byDay[d] = (byDay[d] ?? 0) + r.usd;
      byModel[r.model] ??= { images: 0, usd: 0 };
      byModel[r.model].images++;
      byModel[r.model].usd += r.usd;
    }
    return { images: rows.length, usd: rows.reduce((n, r) => n + r.usd, 0), byDay, byModel };
  }
}

// ── The agents' tool ────────────────────────────────────────────────────────────────────────────

/** A path in the project (relative to its root, or absolute inside it), resolved; never outside it. */
export function inProject(config: Config, p: string, what: string): string {
  const root = realpathSync(config.root);
  const abs = resolve(config.root, p);
  // What doesn't exist yet (the image to write): its folder must be inside.
  let probe = abs;
  while (!existsSync(probe)) probe = dirname(probe);
  const rel = relative(root, join(realpathSync(probe), relative(probe, abs)));
  if (!p || rel.startsWith('..') || isAbsolute(rel)) throw new BusError(`${what} ${p || '(vacía)'} no está dentro del proyecto`);
  const dataDir = relative(root, dirname(config.db));
  if (rel === dataDir || rel.startsWith(dataDir + sep) || rel.split(sep).includes('.git')) throw new BusError(`${what} ${p} está en una carpeta de Foreman o de git`);
  return join(root, rel);
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function geminiTools(bus: Bus, s: PluginSettings, agent: string, ticketId: number | null) {
  const config = bus.config;
  const log = new GeminiLog(bus.db, config.timezone);
  const settings = () => checkGeminiSettings(s);
  return [
    {
      name: 'gemini_image',
      description:
        'Crea una imagen con Gemini (Nano Banana) a partir de una descripción y, si quieres, de imágenes de referencia del proyecto (para editarlas, mantener un personaje o un estilo), y la guarda en el proyecto. ' +
        'Cada imagen cuesta dinero de verdad y hay un máximo al día: describe bien lo que quieres a la primera (qué se ve, composición, estilo, luz, colores, texto si lo lleva) y no la pidas varias veces para elegir. ' +
        'Las imágenes llevan una marca de agua invisible (SynthID) y no tienen fondo transparente.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Lo que tiene que salir, bien descrito. En el idioma que quieras; si la imagen lleva texto, escríbelo exacto entre comillas.' },
          out: { type: 'string', description: 'Dónde guardarla, en el proyecto (relativo a la raíz), sin extensión o con .png o .jpg: se guarda con la del formato que devuelve Gemini (normalmente PNG).' },
          aspect: { type: 'string', enum: [...ASPECTS], description: 'La proporción (4:5 para Instagram, 9:16 para TikTok o historias, 1:1 cuadrada…). Sin ella, la de la primera referencia o cuadrada.' },
          size: { type: 'string', enum: [...SIZES], description: 'La resolución (1K por defecto en el proyecto salvo que diga otra; 4K cuesta bastante más).' },
          references: { type: 'array', items: { type: 'string' }, description: `Imágenes del proyecto de referencia (PNG, JPEG o WebP, hasta ${GEMINI_LIMITS.references}, de 7 MB como mucho): la que hay que editar, el personaje o el estilo que hay que mantener.` },
          overwrite: { type: 'boolean', description: 'Si ya existe un fichero en out, sustituirlo (por defecto no).' },
        },
        required: ['prompt', 'out'],
      },
      call: () => {
        throw new BusError('esta herramienta espera a Gemini: llámala de forma normal');
      },
      run: async (a: Record<string, any>) => {
        const { model, size: defaultSize, perDay } = settings();
        const key = readGeminiSecret(config);
        if (!key) throw new BusError('la clave de Gemini no está puesta: pídele a la persona que la ponga en Configuración → Plugins → Gemini');
        const prompt = text(a.prompt);
        if (!prompt) throw new BusError('falta «prompt»: lo que tiene que salir');
        if (prompt.length > GEMINI_LIMITS.prompt) throw new BusError(`«prompt» como mucho ${GEMINI_LIMITS.prompt} caracteres`);
        const aspect = text(a.aspect) || null;
        if (aspect && !ASPECTS.includes(aspect as any)) throw new BusError(`«aspect»: ${ASPECTS.join(', ')}`);
        const size = text(a.size) || defaultSize;
        if (!SIZES.includes(size as any)) throw new BusError(`«size»: ${SIZES.join(', ')} (con K mayúscula)`);
        const outRaw = text(a.out);
        if (!outRaw) throw new BusError('falta «out»: dónde guardarla en el proyecto');
        const outBase = inProject(config, outRaw.replace(/\.(png|jpe?g|webp)$/i, ''), 'La ruta');
        // «.», «posts/..»: the project's root itself, whose «.png» would land beside the project.
        if (outBase === realpathSync(config.root) || outRaw.endsWith('/')) throw new BusError('«out» tiene que acabar en un nombre de fichero (posts/uno/portada), no en una carpeta');
        const refs = (Array.isArray(a.references) ? a.references : []).map(text).filter(Boolean);
        if (refs.length > GEMINI_LIMITS.references) throw new BusError(`como mucho ${GEMINI_LIMITS.references} referencias`);
        const references = refs.map((r: string) => {
          const file = inProject(config, r, 'La referencia');
          if (!existsSync(file) || !statSync(file).isFile()) throw new BusError(`no existe la referencia ${r}`);
          const mime = REF_TYPES[extname(file).toLowerCase()];
          if (!mime) throw new BusError(`${r} no es PNG, JPEG ni WebP`);
          if (statSync(file).size > GEMINI_LIMITS.referenceBytes) throw new BusError(`${r} pesa más de 7 MB`);
          return { mime, data: readFileSync(file) };
        });
        const made = log.today();
        if (made >= perDay) throw new BusError(`hoy ya se han hecho ${made} imágenes con Gemini, el máximo del proyecto (${perDay}): espera a mañana o pídele a la persona que suba el máximo en Configuración → Plugins → Gemini`);
        let image;
        try {
          image = await generateImage(key.apiKey, { model, prompt, aspect, size, references });
        } catch (e) {
          log.add({ agent, ticketId, model, size, aspect, prompt, path: null, ok: false, error: (e as Error).message, usd: 0 });
          throw new BusError((e as Error).message);
        }
        const file = `${outBase}${OUT_EXT[image.mime] ?? '.png'}`;
        if (existsSync(file) && a.overwrite !== true) {
          // Paid for already: kept beside it rather than lost.
          const aside = `${outBase}-${Date.now().toString(36)}${OUT_EXT[image.mime] ?? '.png'}`;
          mkdirSync(dirname(aside), { recursive: true });
          writeFileSync(aside, image.data);
          const rel = relative(realpathSync(config.root), aside).split(sep).join('/');
          log.add({ agent, ticketId, model, size, aspect, prompt, path: rel, ok: true, error: null, usd: imageUsd(model, size) });
          return `Ya había un fichero en ${relative(config.root, file)}: la imagen nueva está en ${rel} (pasa overwrite: true para sustituirlo).`;
        }
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, image.data);
        const rel = relative(realpathSync(config.root), file).split(sep).join('/');
        log.add({ agent, ticketId, model, size, aspect, prompt, path: rel, ok: true, error: null, usd: imageUsd(model, size) });
        return `Imagen guardada en ${rel} (${image.mime}, ${Math.round(image.data.length / 1024)} KB; ${model}, ${size}${aspect ? `, ${aspect}` : ''}). Hoy van ${made + 1} de ${perDay}. Mírala antes de usarla (Read).${image.said ? `\nGemini dice: ${image.said.slice(0, 500)}` : ''}`;
      },
    },
    {
      name: 'gemini_status',
      description: 'Si Gemini está listo en el proyecto: el modelo, el tamaño por defecto y cuántas imágenes quedan hoy.',
      inputSchema: { type: 'object', properties: {} },
      call: () => {
        const { model, size, perDay } = settings();
        const made = log.today();
        const key = readGeminiSecret(config);
        return [
          key ? 'La clave está puesta.' : 'Falta la clave: la persona la pone en Configuración → Plugins → Gemini.',
          `Modelo ${model}, ${size} por defecto. Hoy van ${made} de ${perDay} imágenes (quedan ${Math.max(0, perDay - made)}).`,
        ].join('\n');
      },
    },
  ];
}

/** For an agent with the plugin, in its prompt (tickets and the Chat). */
export function geminiNote(config: Config, agent: string): string {
  const s = config.plugins?.gemini;
  if (!s || !s.agents.includes(agent)) return '';
  const t = (n: string) => `mcp__${config.mcpName}__${n}`;
  return `
## Imágenes con Gemini

Puedes crear imágenes con Gemini (Nano Banana) usando ${t('gemini_image')}: una descripción y, si hace falta, imágenes de referencia del proyecto; la guarda donde le digas. Úsalo cuando el proyecto lo permita (su brief y sus reglas mandan: si piden arte dibujado a mano, no lo uses). Cada imagen cuesta dinero de verdad a la persona y hay un máximo al día: descríbela bien a la primera, no pidas variantes para elegir y mírala (Read) antes de usarla. ${t('gemini_status')} dice cuántas quedan hoy. Nunca crees imágenes que imiten a personas reales, marcas o obras de otros.
`;
}

// ── For the panel and Uso de la IA, in `serve` ─────────────────────────────────────────────────

export class GeminiPlugin {
  readonly log: GeminiLog;
  private bus: Bus;
  private settings: () => PluginSettings | null;
  private changed: () => void;

  constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void) {
    this.bus = bus;
    this.settings = settings;
    this.changed = changed;
    this.log = new GeminiLog(bus.db, bus.config.timezone);
  }

  get config() {
    return this.bus.config;
  }

  /** Checks the key with Google (the list of models: free) and keeps it in the project's secrets. */
  async connect(apiKey: string) {
    const k = String(apiKey ?? '').trim();
    if (!k) throw new BusError('pega la clave de la API de Gemini');
    try {
      await call('/models?pageSize=1', k, { method: 'GET' });
    } catch (e) {
      if (!(e instanceof GeminiError) || e.status !== 404) throw new BusError((e as Error).message);
    }
    writeGeminiSecret(this.config, { apiKey: k, connectedAt: new Date().toISOString(), lastError: null });
    this.changed();
    return this.view();
  }


  /** Disconnected but kept: Foreman stops using it, and it can be connected again as it was. */
  disconnect() {
    const s = keptGeminiSecret(this.config);
    if (s && !s.off) writeGeminiSecret(this.config, { ...s, off: new Date().toISOString() });
    this.changed();
  }

  /** Connects again what was disconnected, without pasting it again. */
  reconnect() {
    const s = keptGeminiSecret(this.config);
    if (!s) throw new BusError('no hay nada guardado que volver a conectar');
    writeGeminiSecret(this.config, { ...s, off: null });
    this.changed();
    return this.view();
  }

  /** Deletes it from this computer. */
  forget() {
    writeGeminiSecret(this.config, null);
    this.changed();
  }

  view() {
    const s = this.settings();
    const c = keptGeminiSecret(this.config);
    const opts = s ? checkGeminiSettings(s) : { model: DEFAULT_MODEL, size: '1K' as ImageSize, perDay: 30 };
    return {
      on: !!s,
      agents: s?.agents ?? [],
      ...opts,
      models: GEMINI_MODELS.map((m) => ({ id: m.id, name: m.name, note: m.note })),
      connection: c ? { connectedAt: c.connectedAt, hint: `…${c.apiKey.slice(-4)}`, error: c.lastError, off: c.off ?? null } : null,
      today: this.log.today(),
      images: this.log.list(24),
    };
  }

  /** One image it made, for the panel's thumbnails: only if it is still where it was written, inside the project. */
  imageFile(id: number): { path: string; type: string } {
    const img = this.log.get(id);
    if (!img?.path) throw new BusError('no existe esa imagen');
    const file = inProject(this.config, img.path, 'La imagen');
    if (!existsSync(file)) throw new BusError('esa imagen ya no está en el proyecto');
    const types: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
    return { path: file, type: types[extname(file).toLowerCase()] ?? 'application/octet-stream' };
  }
}
