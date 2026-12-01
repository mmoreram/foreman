import { live } from './kept.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { BusError, type Bus } from './bus.ts';
import { fromEnv, type Config } from './config.ts';
import { inProject } from './gemini.ts';
import { secretsDir } from './machines.ts';
import type { PluginSettings } from './plugins.ts';

/**
 * The Jamendo plugin (specs/plugins.md): music from jamendo.com for the agents it is given to,
 * only under licenses that allow it in a video (CC BY, and CC BY-SA when the agent asks for it).
 * Everything on Jamendo asks for credit, so every track comes with its credit line. Jamendo's API
 * is free for non-commercial use only. The client id goes in every request's address (Jamendo
 * asks so), so those addresses are never written anywhere: not in errors, not in logs.
 */

// ── The key (Jamendo's client id) and this month's count ────────────────────────────────────────

export type JamendoSecret = { apiKey: string; connectedAt: string; lastError: string | null; off?: string | null };
const secretFile = (config: Config) => join(secretsDir(config), 'plugins', 'jamendo.json');
const usageFile = (config: Config) => join(secretsDir(config), 'plugins', 'jamendo-usage.json');
export const MONTHLY_LIMIT = 35_000;

/** The key as Foreman uses it: none while disconnected (see kept.ts). */
export const readJamendoSecret = (config: Config): JamendoSecret | null => live(keptJamendoSecret(config));
/** The key as it is kept, disconnected or not. */
export const keptJamendoSecret = (config: Config): JamendoSecret | null => {
  try {
    return JSON.parse(readFileSync(secretFile(config), 'utf8')) as JamendoSecret;
  } catch {
    return null;
  }
};
function writeSecretFile(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}
export function writeJamendoSecret(config: Config, s: JamendoSecret | null) {
  if (!s) return void rmSync(secretFile(config), { force: true });
  writeSecretFile(secretFile(config), s);
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
/** Requests made this month (Jamendo doesn't say: Foreman counts them). */
export function monthUsage(config: Config): number {
  try {
    const u = JSON.parse(readFileSync(usageFile(config), 'utf8'));
    return u.month === thisMonth() ? Number(u.count) || 0 : 0;
  } catch {
    return 0;
  }
}
function countRequest(config: Config) {
  writeSecretFile(usageFile(config), { month: thisMonth(), count: monthUsage(config) + 1 });
}

// ── Jamendo's API ───────────────────────────────────────────────────────────────────────────────

const apiBase = () => (fromEnv('JAMENDO_API') ?? 'https://api.jamendo.com/v3.0').replace(/\/$/, '');

export class JamendoError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

/** Jamendo's error (its headers.code, or the HTTP status), in words; never with the address. */
function explain(code: number, httpStatus: number): string {
  if (code === 5 || httpStatus === 401 || httpStatus === 403) return 'Jamendo no acepta la clave: copia otra vez el client id de devportal.jamendo.com';
  if (code === 6 || httpStatus === 429) return `Jamendo limita las peticiones ahora mismo (la API gratuita permite ${MONTHLY_LIMIT.toLocaleString('es-ES')} al mes): espera un poco`;
  if (code === 11) return 'Jamendo ha suspendido la aplicación de esta clave: mira devportal.jamendo.com';
  return `Jamendo ha devuelto un error (${code ? `código ${code}` : `HTTP ${httpStatus}`})`;
}

/**
 * A GET to the API. `query` is already encoded (tags go joined by a literal «+», as Jamendo asks);
 * the client id is added here and never leaves this function in an error.
 */
export async function call(config: Config, path: string, query: string, key: string): Promise<any[]> {
  countRequest(config);
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}?client_id=${encodeURIComponent(key)}&format=json${query ? `&${query}` : ''}`, { signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new JamendoError(`no he podido hablar con Jamendo (${(e as Error).name === 'TimeoutError' ? 'no responde' : 'sin conexión'})`, 0);
  }
  const body = await res.json().catch(() => ({}));
  const head = body?.headers ?? {};
  const failed = !res.ok || (head.status && head.status !== 'success' && head.status !== 'succeed') || (head.code && Number(head.code) !== 0);
  if (failed) throw new JamendoError(explain(Number(head.code) || 0, res.status), Number(head.code) || 0);
  return Array.isArray(body?.results) ? body.results : [];
}

// ── Licenses ────────────────────────────────────────────────────────────────────────────────────

/** What can go in a video. The NC ones only in a project the person marked as non-commercial; ND, never. */
export const LICENSE_KINDS = ['cc-by', 'cc-by-sa', 'cc-by-nc', 'cc-by-nc-sa'] as const;
type Kind = (typeof LICENSE_KINDS)[number];
const SHORT: Record<Kind, string> = { 'cc-by': 'CC BY', 'cc-by-sa': 'CC BY-SA', 'cc-by-nc': 'CC BY-NC', 'cc-by-nc-sa': 'CC BY-NC-SA' };
const isNc = (k: Kind) => k === 'cc-by-nc' || k === 'cc-by-nc-sa';
const WHERE = 'la persona lo activa en Configuración → Plugins → Jamendo';

/** A track's license (its deed URL) reduced to what can go in a video: CC BY, BY-SA, BY-NC or BY-NC-SA. Anything else (ND), null. */
export function usableJamendoLicense(raw: unknown): { kind: Kind; short: string } | null {
  const m = String(raw ?? '')
    .trim()
    .match(/^https?:\/\/creativecommons\.org\/licenses\/(by|by-sa|by-nc|by-nc-sa)\/(\d+(?:\.\d+)?)(?:\/[a-z]{2})?\/?(?:deed\.[\w-]+)?$/i);
  if (!m) return null;
  const kind = `cc-${m[1].toLowerCase()}` as Kind;
  return { kind, short: `${SHORT[kind]} ${m[2]}` };
}

function askedLicenses(raw: unknown, nonCommercial: boolean): Kind[] {
  const list = raw === undefined || raw === null ? ['cc-by'] : Array.isArray(raw) ? raw.map((x) => String(x).trim().toLowerCase()) : [String(raw).trim().toLowerCase()];
  if (!list.length || list.some((l) => !(LICENSE_KINDS as readonly string[]).includes(l))) throw new BusError('«licenses»: solo cc-by y cc-by-sa (y cc-by-nc, cc-by-nc-sa si el proyecto es no comercial); las sin obras derivadas, nunca');
  if (list.some((l) => isNc(l as Kind)) && !nonCommercial) throw new BusError(`«licenses»: cc-by-nc y cc-by-nc-sa solo si el proyecto es no comercial, y este no lo es (${WHERE} si lo es)`);
  return [...new Set(list)] as Kind[];
}

export const jamendoCredit = (t: { name: string; artist_name: string; shareurl: string }, short: string) => `"${t.name}" de ${t.artist_name} (${t.shareurl}), licencia ${short}, vía Jamendo`;

/** Downloads only from Jamendo (a redirect or a tampered answer must not send us elsewhere). */
function downloadAllowed(url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  const extra = (fromEnv('JAMENDO_DOWNLOAD_HOSTS') ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  return host === 'jamendo.com' || host.endsWith('.jamendo.com') || extra.includes(host);
}

const MAX_BYTES = 300 * 1024 * 1024;

/** The track's bytes, following redirects by hand so every hop stays on jamendo.com. */
async function fetchTrack(url: string): Promise<Buffer> {
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!downloadAllowed(at)) throw new BusError('la descarga no es de jamendo.com: no la sigo');
    const res = await fetch(at, { redirect: 'manual', signal: AbortSignal.timeout(300_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      at = new URL(res.headers.get('location')!, at).toString();
      continue;
    }
    if (!res.ok) throw new BusError(`Jamendo no ha dado la canción (HTTP ${res.status})`);
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new BusError('la canción pesa más de 300 MB');
    const data = Buffer.from(await res.arrayBuffer());
    if (!data.length || data.length > MAX_BYTES) throw new BusError('la canción ha llegado vacía o es demasiado grande');
    return data;
  }
  throw new BusError('Jamendo redirige demasiadas veces');
}

// ── The agents' tools ───────────────────────────────────────────────────────────────────────────

export const ORDERS = ['relevance', 'popularity_total', 'popularity_month', 'downloads_total', 'releasedate_desc', 'duration_asc', 'duration_desc'] as const;
export const SPEEDS = ['verylow', 'low', 'medium', 'high', 'veryhigh'] as const;
const FORMATS: Record<string, string> = { mp3: 'mp32', ogg: 'ogg', flac: 'flac' };
const PAGE = 15;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const words = (v: unknown, what: string): string[] => {
  if (v === undefined || v === null || v === '') return [];
  const list = (Array.isArray(v) ? v : String(v).split(/[\s,+]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (list.some((t) => !/^[\p{L}\p{N}_-]{1,40}$/u.test(t))) throw new BusError(`«${what}»: etiquetas sueltas (lofi, chill, piano), sin espacios`);
  return list;
};
const seconds = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new BusError(`«${what}»: segundos, un número entero`);
  return n;
};
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const keyOf = (config: Config) => {
  const k = readJamendoSecret(config);
  if (!k) throw new BusError('la clave de Jamendo no está puesta: pídele a la persona que la ponga en Configuración → Plugins → Jamendo');
  return k.apiKey;
};
const asBus = async <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    throw e instanceof BusError ? e : new BusError((e as Error).message);
  }
};
const tagsOf = (t: any): string[] => {
  const g = t?.musicinfo?.tags ?? {};
  return [...(g.genres ?? []), ...(g.instruments ?? []), ...(g.vartags ?? [])].map(String);
};
const enc = (list: string[]) => list.map(encodeURIComponent).join('+');

export function jamendoTools(bus: Bus, settings: PluginSettings, _agent: string) {
  const config = bus.config;
  const nc = settings.nonCommercial === true;
  const licensesProp = {
    type: 'array',
    items: { type: 'string', enum: LICENSE_KINDS.filter((k) => nc || !isNc(k)) },
    description: 'Las licencias que aceptas: ["cc-by"] por defecto (hay que citar al artista). Añade "cc-by-sa" solo si el vídeo puede quedar también bajo CC BY-SA. Las no comerciales y las sin obras derivadas no se pueden pedir.',
  };
  const nope = () => {
    throw new BusError('esta herramienta espera a Jamendo: llámala de forma normal');
  };
  return [
    {
      name: 'jamendo_search',
      description: 'Busca música en Jamendo (canciones con licencia Creative Commons) por texto, etiquetas, voz o instrumental, ritmo y duración. Devuelve hasta 15 por página con su id, título, artista, licencia, duración, etiquetas y enlace. Para guardar una, jamendo_download con su id.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Texto libre: título, artista, álbum, etiquetas o artistas parecidos (mejor en inglés: happy ukulele, dark synthwave).' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Etiquetas que tiene que tener todas (lofi, chill, piano, electronic…).' },
          fuzzytags: { type: 'array', items: { type: 'string' }, description: 'Etiquetas de las que basta con una.' },
          vocalinstrumental: { type: 'string', enum: ['instrumental', 'vocal'], description: 'Solo instrumentales o solo con voz.' },
          speed: { type: 'array', items: { type: 'string', enum: [...SPEEDS] }, description: 'El ritmo: verylow, low, medium, high, veryhigh (uno o varios).' },
          min_duration: { type: 'number', description: 'Duración mínima, en segundos.' },
          max_duration: { type: 'number', description: 'Duración máxima, en segundos.' },
          order: { type: 'string', enum: [...ORDERS], description: 'El orden: relevance (por defecto), popularity_total, popularity_month, downloads_total, releasedate_desc, duration_asc, duration_desc.' },
          licenses: licensesProp,
          page: { type: 'number', description: 'La página (1 por defecto).' },
        },
      },
      call: nope,
      run: (a: Record<string, any>) =>
        asBus(async () => {
          const key = keyOf(config);
          const query = text(a.query);
          const tags = words(a.tags, 'tags');
          const fuzzy = words(a.fuzzytags, 'fuzzytags');
          if (!query && !tags.length && !fuzzy.length) throw new BusError('falta algo que buscar: «query», «tags» o «fuzzytags»');
          const kinds = askedLicenses(a.licenses, nc);
          const order = text(a.order) || 'relevance';
          if (!(ORDERS as readonly string[]).includes(order)) throw new BusError(`«order»: ${ORDERS.join(', ')}`);
          const speed = words(a.speed, 'speed');
          if (speed.some((x) => !(SPEEDS as readonly string[]).includes(x))) throw new BusError(`«speed»: ${SPEEDS.join(', ')}`);
          const vi = text(a.vocalinstrumental);
          if (vi && vi !== 'instrumental' && vi !== 'vocal') throw new BusError('«vocalinstrumental»: instrumental o vocal');
          const min = seconds(a.min_duration, 'min_duration');
          const max = seconds(a.max_duration, 'max_duration');
          const page = a.page === undefined ? 1 : Number(a.page);
          if (!Number.isInteger(page) || page < 1) throw new BusError('«page»: 1, 2, 3…');
          const q = new URLSearchParams({ limit: String(PAGE), offset: String((page - 1) * PAGE), order, include: 'licenses musicinfo', audiodlformat: 'mp32' });
          if (query) q.set('search', query);
          if (vi) q.set('vocalinstrumental', vi);
          if (min !== null || max !== null) q.set('durationbetween', `${min ?? 0}_${max ?? 100000}`);
          // Lists go joined by a literal «+» (Jamendo's own form), not URLSearchParams' «%2B».
          const lists = [tags.length ? `tags=${enc(tags)}` : '', fuzzy.length ? `fuzzytags=${enc(fuzzy)}` : '', speed.length ? `speed=${enc(speed)}` : ''].filter(Boolean);
          const results = await call(config, '/tracks/', [q.toString(), ...lists].join('&'), key);
          const ok = results.filter((t) => kinds.includes(usableJamendoLicense(t.license_ccurl)?.kind as Kind));
          const dropped = results.length - ok.length;
          const what = query || [...tags, ...fuzzy].join(', ');
          if (!ok.length) return `Nada para «${what}» con ${kinds.map((k) => SHORT[k]).join(' o ')}${page > 1 ? ` en la página ${page}` : ''}${dropped ? ` (${dropped} descartadas por su licencia)` : ''}.`;
          const lines = ok.map((t) => {
            const lic = usableJamendoLicense(t.license_ccurl)!;
            const extra = [t.musicinfo?.vocalinstrumental, t.musicinfo?.speed].filter(Boolean).join(', ');
            return `#${t.id} · ${t.name} · ${t.artist_name} · ${lic.short} · ${mmss(Number(t.duration) || 0)}${extra ? ` · ${extra}` : ''}${t.audiodownload_allowed === false ? ' · NO SE PUEDE DESCARGAR' : ''}\n  ${tagsOf(t).slice(0, 12).join(', ')}\n  ${t.shareurl}`;
          });
          return `Página ${page}${results.length === PAGE ? ' (puede haber más)' : ''} para «${what}»${dropped ? `, ${dropped} descartadas por su licencia` : ''}:\n\n${lines.join('\n')}`;
        }),
    },
    {
      name: 'jamendo_download',
      description:
        'Guarda en el proyecto una canción de Jamendo (MP3 de buena calidad, OGG o FLAC) y, a su lado, <fichero>.json con su artista, su licencia, su enlace y el crédito. ' +
        'Pasa las mismas licencias que aceptas: si la canción tiene otra, no la descarga. El crédito tiene que ir en el texto del post.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'El id de la canción (lo da jamendo_search).' },
          path: { type: 'string', description: 'Dónde guardarla, en el proyecto (relativo a la raíz), sin extensión: se pone la del formato.' },
          licenses: licensesProp,
          format: { type: 'string', enum: Object.keys(FORMATS), description: 'mp3 (por defecto), ogg o flac (sin pérdida, pesa mucho más).' },
          overwrite: { type: 'boolean', description: 'Si ya existe el fichero, sustituirlo (por defecto no: se guarda al lado).' },
        },
        required: ['id', 'path'],
      },
      call: nope,
      run: (a: Record<string, any>) =>
        asBus(async () => {
          const key = keyOf(config);
          const id = Number(a.id);
          if (!Number.isInteger(id) || id < 1) throw new BusError('«id»: el número de la canción');
          const kinds = askedLicenses(a.licenses, nc);
          const format = text(a.format) || 'mp3';
          if (!FORMATS[format]) throw new BusError('«format»: mp3, ogg o flac');
          const raw = text(a.path);
          if (!raw) throw new BusError('falta «path»: dónde guardarla en el proyecto');
          const outBase = inProject(config, raw.replace(/\.(mp3|ogg|flac|wav)$/i, ''), 'La ruta');
          // «.», «musica/..»: the project's root itself, whose «.mp3» would land beside the project.
          if (outBase === realpathSync(config.root) || raw.endsWith('/')) throw new BusError('«path» tiene que acabar en un nombre de fichero (musica/intro), no en una carpeta');
          const [t] = await call(config, '/tracks/', new URLSearchParams({ id: String(id), include: 'licenses musicinfo', audiodlformat: FORMATS[format] }).toString(), key);
          if (!t) throw new BusError('Jamendo no tiene esa canción');
          const lic = usableJamendoLicense(t.license_ccurl);
          if (!lic) throw new BusError(`la canción #${id} tiene la licencia ${t.license_ccurl || 'desconocida'}: solo se pueden usar CC BY y CC BY-SA (y, en un proyecto no comercial, CC BY-NC y CC BY-NC-SA); nunca las sin obras derivadas`);
          if (isNc(lic.kind) && !nc) throw new BusError(`la canción #${id} es ${lic.short}, no comercial: solo se puede usar si el proyecto es no comercial (${WHERE} si lo es)`);
          if (!kinds.includes(lic.kind))
            throw new BusError(
              lic.kind === 'cc-by-sa'
                ? `la canción #${id} es ${lic.short}: el vídeo tendría que publicarse también bajo CC BY-SA. Si se puede, pásala otra vez con licenses: ["cc-by", "cc-by-sa"]`
                : `la canción #${id} es ${lic.short} (no comercial${lic.kind === 'cc-by-nc-sa' ? ', y el vídeo quedaría bajo esa misma licencia' : ''}): si la vas a usar así, pásala otra vez con «${lic.kind}» en licenses`,
            );
          if (t.audiodownload_allowed === false || !t.audiodownload) throw new BusError(`el artista de la canción #${id} no deja descargarla: busca otra`);
          const data = await fetchTrack(String(t.audiodownload));
          let file = `${outBase}.${format}`;
          const aside = existsSync(file) && a.overwrite !== true;
          if (aside) file = `${outBase}-${Date.now().toString(36)}.${format}`;
          const credit = jamendoCredit(t, lic.short);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, data);
          writeFileSync(`${file}.json`, JSON.stringify({ id: Number(t.id), name: t.name, artist: t.artist_name, license: lic.short, licenseUrl: t.license_ccurl, ...(isNc(lic.kind) ? { nonCommercial: true } : {}), url: t.shareurl, credit }, null, 2) + '\n');
          const rel = relative(realpathSync(config.root), file).split(sep).join('/');
          const head = aside ? `Ya había un fichero en ${relative(config.root, `${outBase}.${format}`)}: esta está en ${rel} (pasa overwrite: true para sustituirlo).` : `Guardada en ${rel}:`;
          return [
            `${head} «${t.name}» de ${t.artist_name}, ${lic.short}, ${mmss(Number(t.duration) || 0)}, ${Math.round(data.length / 1024)} KB. Sus datos, en ${rel}.json.`,
            `Este crédito va en el texto del post donde se use: ${credit}`,
            ...(isNc(lic.kind) ? ['Es no comercial: solo vale mientras el proyecto no gane dinero (su .json lo marca con nonCommercial).'] : []),
          ].join('\n');
        }),
    },
    {
      name: 'jamendo_status',
      description: 'Si Jamendo está listo en el proyecto y cuántas peticiones lleva este mes.',
      inputSchema: { type: 'object', properties: {} },
      call: nope,
      run: () =>
        asBus(async () => {
          keyOf(config);
          return `La clave está puesta.\n${monthUsage(config).toLocaleString('es-ES')} de ${MONTHLY_LIMIT.toLocaleString('es-ES')} peticiones este mes (la API gratuita de Jamendo, solo para uso no comercial).`;
        }),
    },
  ];
}

/** For an agent with the plugin, in its prompt (tickets and the Chat). */
export function jamendoNote(config: Config, agent: string): string {
  const s = config.plugins?.jamendo;
  if (!s || !s.agents.includes(agent)) return '';
  const t = (n: string) => `mcp__${config.mcpName}__${n}`;
  return `
## Música de Jamendo

Puedes buscar música en Jamendo con ${t('jamendo_search')} (texto, etiquetas, instrumental o con voz, ritmo, duración) y guardarla en el proyecto con ${t('jamendo_download')}. Toda pide cita: el crédito que te da la descarga (artista, licencia, enlace y «vía Jamendo») va siempre en el texto del post donde se use. Por defecto solo CC BY; pide también CC BY-SA (\`licenses: ["cc-by", "cc-by-sa"]\`) solo si el vídeo puede publicarse bajo esa misma licencia. ${s.nonCommercial ? 'Como el proyecto es no comercial, también puedes pedir las no comerciales (`"cc-by-nc"`, `"cc-by-nc-sa"`), que solo valen mientras el proyecto no gane dinero; las sin obras derivadas, nunca.' : 'Las no comerciales y las sin obras derivadas no se pueden usar.'} Al lado de cada canción queda un .json con su crédito: si montas o publicas un vídeo con música, míralo y ponlo. La API de Jamendo es gratis solo para uso no comercial: si el proyecto empieza a ganar dinero o a promocionar un negocio, díselo a la persona antes de seguir usándola.
`;
}

// ── For the panel, in `serve` ───────────────────────────────────────────────────────────────────

export type JamendoView = { on: boolean; agents: string[]; nonCommercial: boolean; connection: { connectedAt: string; hint: string; error: string | null; off: string | null } | null; month: number; limit: number };

export class JamendoPlugin {
  private bus: Bus;
  private settings: () => PluginSettings | null;
  private changed: () => void;

  constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void) {
    this.bus = bus;
    this.settings = settings;
    this.changed = changed;
  }

  get config() {
    return this.bus.config;
  }

  /** Checks the client id with one small search and keeps it in the project's secrets. */
  async connect(apiKey: string): Promise<JamendoView> {
    const k = String(apiKey ?? '').trim();
    if (!k) throw new BusError('pega el client id de Jamendo');
    try {
      await call(this.config, '/tracks/', 'limit=1', k);
    } catch (e) {
      throw new BusError((e as Error).message);
    }
    writeJamendoSecret(this.config, { apiKey: k, connectedAt: new Date().toISOString(), lastError: null });
    this.changed();
    return this.view();
  }


  /** Disconnected but kept: Foreman stops using it, and it can be connected again as it was. */
  disconnect() {
    const s = keptJamendoSecret(this.config);
    if (s && !s.off) writeJamendoSecret(this.config, { ...s, off: new Date().toISOString() });
    this.changed();
  }

  /** Connects again what was disconnected, without pasting it again. */
  reconnect() {
    const s = keptJamendoSecret(this.config);
    if (!s) throw new BusError('no hay nada guardado que volver a conectar');
    writeJamendoSecret(this.config, { ...s, off: null });
    this.changed();
    return this.view();
  }

  /** Deletes it from this computer. */
  forget() {
    writeJamendoSecret(this.config, null);
    this.changed();
  }

  view(): JamendoView {
    const s = this.settings();
    const c = keptJamendoSecret(this.config);
    return {
      on: !!s,
      agents: s?.agents ?? [],
      nonCommercial: s?.nonCommercial === true,
      connection: c ? { connectedAt: c.connectedAt, hint: `…${c.apiKey.slice(-4)}`, error: c.lastError, off: c.off ?? null } : null,
      month: monthUsage(this.config),
      limit: MONTHLY_LIMIT,
    };
  }
}
