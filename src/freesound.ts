import { live } from './kept.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { BusError, type Bus } from './bus.ts';
import { fromEnv, type Config } from './config.ts';
import { inProject } from './gemini.ts';
import { secretsDir } from './machines.ts';
import type { PluginSettings } from './plugins.ts';

/**
 * The Freesound plugin (specs/plugins.md): sounds from freesound.org for the agents it is given
 * to, only under free licenses (CC0, and CC BY when the agent asks for it knowing the author must
 * be credited). Nothing goes out and it costs nothing, so nothing waits for the person. The key
 * stays in the project's secrets: no agent sees it.
 */

// ── The key ─────────────────────────────────────────────────────────────────────────────────────

export type FreesoundSecret = { apiKey: string; connectedAt: string; lastError: string | null; off?: string | null };
const secretFile = (config: Config) => join(secretsDir(config), 'plugins', 'freesound.json');

/** The key as Foreman uses it: none while disconnected (see kept.ts). */
export const readFreesoundSecret = (config: Config): FreesoundSecret | null => live(keptFreesoundSecret(config));
/** The key as it is kept, disconnected or not. */
export const keptFreesoundSecret = (config: Config): FreesoundSecret | null => {
  try {
    return JSON.parse(readFileSync(secretFile(config), 'utf8')) as FreesoundSecret;
  } catch {
    return null;
  }
};
export function writeFreesoundSecret(config: Config, s: FreesoundSecret | null) {
  const file = secretFile(config);
  if (!s) return void rmSync(file, { force: true });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
}

// ── Freesound's API ─────────────────────────────────────────────────────────────────────────────

const apiBase = () => (fromEnv('FREESOUND_API') ?? 'https://freesound.org/apiv2').replace(/\/$/, '');

export class FreesoundError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Freesound's error, in words the person can act on. */
function explain(status: number, body: any): string {
  const detail = String(body?.detail ?? body?.error ?? '').slice(0, 300);
  if (status === 401) return 'Freesound no acepta la clave: cópiala otra vez de freesound.org/apiv2/apply';
  if (status === 429) return 'Freesound limita las peticiones ahora mismo (unas 60 por minuto y 2.000 al día): espera un poco';
  if (status === 404) return 'Freesound no tiene ese sonido';
  return `Freesound: ${detail || `HTTP ${status}`}`;
}

/** A GET to the API, with the key in its header (never in the address, where logs would keep it). */
export async function call(path: string, key: string): Promise<any> {
  const res = await fetch(`${apiBase()}${path}`, { headers: { authorization: `Token ${key}` }, signal: AbortSignal.timeout(30_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new FreesoundError(explain(res.status, body), res.status);
  return body;
}

// ── Licenses ────────────────────────────────────────────────────────────────────────────────────

/**
 * The only licenses an agent can ask for, by the name Freesound gives them. CC BY-NC only in a
 * project the person marked as non-commercial; nothing else (Sampling+, ND), ever.
 */
export const LICENSES: Record<string, string> = { cc0: 'Creative Commons 0', 'cc-by': 'Attribution', 'cc-by-nc': 'Attribution NonCommercial' };
type Kind = 'cc0' | 'cc-by' | 'cc-by-nc';
const WHERE = 'la persona lo activa en Configuración → Plugins → Freesound';

/**
 * A sound's license as Freesound gives it (its deed URL, as http://creativecommons.org/licenses/by/4.0/,
 * or its name), reduced to what can be used: CC0 or CC BY, with its short name. Anything else, null.
 */
export function usableLicense(raw: unknown): { kind: Kind; short: string; url: string | null } | null {
  const v = String(raw ?? '').trim();
  if (v === 'Creative Commons 0') return { kind: 'cc0', short: 'CC0', url: null };
  if (v === 'Attribution') return { kind: 'cc-by', short: 'CC BY', url: null };
  if (v === 'Attribution NonCommercial') return { kind: 'cc-by-nc', short: 'CC BY-NC', url: null };
  const m = v.match(/^https?:\/\/creativecommons\.org\/(publicdomain\/zero|licenses\/by|licenses\/by-nc)\/(\d+(?:\.\d+)?)\/?$/i);
  if (!m) return null;
  const which = m[1].toLowerCase();
  if (which === 'publicdomain/zero') return { kind: 'cc0', short: 'CC0', url: v };
  return which === 'licenses/by-nc' ? { kind: 'cc-by-nc', short: `CC BY-NC ${m[2]}`, url: v } : { kind: 'cc-by', short: `CC BY ${m[2]}`, url: v };
}
export const SORTS = ['score', 'rating_desc', 'downloads_desc', 'duration_asc', 'duration_desc', 'created_desc'] as const;
const FORMATS: Record<string, string> = { mp3: 'preview-hq-mp3', ogg: 'preview-hq-ogg' };
const MAX_BYTES = 100 * 1024 * 1024;

/** The licenses the agent asked for (cc0 by default), checked against what the project allows. */
function askedLicenses(raw: unknown, nonCommercial: boolean): Kind[] {
  const list = raw === undefined || raw === null ? ['cc0'] : Array.isArray(raw) ? raw.map((x) => String(x).trim().toLowerCase()) : [String(raw).trim().toLowerCase()];
  if (!list.length || list.some((l) => !LICENSES[l])) throw new BusError('«licenses»: solo cc0 y cc-by (y cc-by-nc si el proyecto es no comercial); Sampling+ y las sin obras derivadas, nunca');
  if (list.includes('cc-by-nc') && !nonCommercial) throw new BusError(`«licenses»: cc-by-nc solo si el proyecto es no comercial, y este no lo es (${WHERE} si lo es)`);
  return [...new Set(list)] as Kind[];
}

/** Freesound's search filter for those licenses (it takes their names). */
export const licenseFilter = (kinds: string[]) => `license:(${kinds.map((k) => `"${LICENSES[k]}"`).join(' OR ')})`;

/** The credit line a CC BY or CC BY-NC sound needs wherever it is published; null for CC0. */
export function creditLine(s: { name: string; username: string; url: string; license: unknown }): string | null {
  const l = usableLicense(s.license);
  return l && l.kind !== 'cc0' ? `"${s.name}" por ${s.username} (${s.url}), licencia ${l.short}` : null;
}

/** Only previews from Freesound itself (a tampered answer must not send us elsewhere). */
function previewAllowed(url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  const extra = (fromEnv('FREESOUND_PREVIEW_HOSTS') ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  return host === 'freesound.org' || host.endsWith('.freesound.org') || extra.includes(host);
}

// ── The agents' tools ───────────────────────────────────────────────────────────────────────────

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const keyOf = (config: Config) => {
  const k = readFreesoundSecret(config);
  if (!k) throw new BusError('la clave de Freesound no está puesta: pídele a la persona que la ponga en Configuración → Plugins → Freesound');
  return k.apiKey;
};
const asBus = async <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    throw e instanceof BusError ? e : new BusError((e as Error).message);
  }
};
const seconds = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new BusError(`«${what}»: segundos, un número positivo`);
  return n;
};

const FIELDS = 'id,name,username,license,duration,tags,avg_rating,num_downloads,url,previews';

export function freesoundTools(bus: Bus, settings: PluginSettings, _agent: string) {
  const config = bus.config;
  const nc = settings.nonCommercial === true;
  const licensesProp = {
    type: 'array',
    items: { type: 'string', enum: Object.keys(LICENSES).filter((k) => nc || k !== 'cc-by-nc') },
    description: 'Las licencias que aceptas: ["cc0"] por defecto (dominio público, sin citar a nadie). Añade "cc-by" solo si vas a citar al autor en el texto del post. Las no comerciales no se pueden pedir.',
  };
  return [
    {
      name: 'freesound_search',
      description: 'Busca sonidos en Freesound (ambientes, efectos, texturas), solo con licencias libres. Devuelve hasta 15 por página con su id, nombre, autor, licencia, duración, etiquetas y enlace. Para guardar uno, freesound_download con su id.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Lo que buscas, mejor en inglés (rain on roof, forest birds morning, city traffic night).' },
          licenses: licensesProp,
          min_duration: { type: 'number', description: 'Duración mínima, en segundos.' },
          max_duration: { type: 'number', description: 'Duración máxima, en segundos.' },
          sort: { type: 'string', enum: [...SORTS], description: 'El orden: score (lo más parecido, por defecto), rating_desc, downloads_desc, duration_asc, duration_desc, created_desc.' },
          page: { type: 'number', description: 'La página (1 por defecto).' },
        },
        required: ['query'],
      },
      call: () => {
        throw new BusError('esta herramienta espera a Freesound: llámala de forma normal');
      },
      run: (a: Record<string, any>) =>
        asBus(async () => {
          const key = keyOf(config);
          const query = text(a.query);
          if (!query) throw new BusError('falta «query»: lo que buscas');
          const kinds = askedLicenses(a.licenses, nc);
          const sort = text(a.sort) || 'score';
          if (!(SORTS as readonly string[]).includes(sort)) throw new BusError(`«sort»: ${SORTS.join(', ')}`);
          const min = seconds(a.min_duration, 'min_duration');
          const max = seconds(a.max_duration, 'max_duration');
          const page = a.page === undefined ? 1 : Number(a.page);
          if (!Number.isInteger(page) || page < 1) throw new BusError('«page»: 1, 2, 3…');
          let filter = licenseFilter(kinds);
          if (min !== null || max !== null) filter += ` duration:[${min ?? '*'} TO ${max ?? '*'}]`;
          const q = new URLSearchParams({ query, filter, sort, fields: FIELDS, page: String(page), page_size: '15' });
          const body = await call(`/search/?${q}`, key);
          // Freesound filters; this checks again, so a sound outside the licenses never reaches the agent.
          const results = ((body?.results ?? []) as any[]).filter((r) => kinds.includes(usableLicense(r.license)?.kind as Kind));
          if (!results.length) return `Nada para «${query}» con ${kinds.map((k) => ({ cc0: 'CC0', 'cc-by': 'CC BY', 'cc-by-nc': 'CC BY-NC' })[k]).join(' o ')}${page > 1 ? ` en la página ${page}` : ''}.`;
          const lines = results.map(
            (r) =>
              `#${r.id} · ${r.name} · ${r.username} · ${usableLicense(r.license)!.short} · ${Number(r.duration).toFixed(1).replace(/\.0$/, '')} s` +
              `${r.avg_rating ? ` · ★${Number(r.avg_rating).toFixed(1)}` : ''}${r.num_downloads ? ` · ${r.num_downloads} descargas` : ''}\n  ${(r.tags ?? []).slice(0, 10).join(', ')}\n  ${r.url}`,
          );
          const total = Number(body?.count ?? results.length);
          return `${total} sonidos para «${query}» (página ${page}${body?.next ? ', hay más' : ''}):\n\n${lines.join('\n')}`;
        }),
    },
    {
      name: 'freesound_download',
      description:
        'Guarda en el proyecto la previsualización de un sonido de Freesound (el sonido entero, en MP3 de unos 128 kbps u OGG de unos 192) y, a su lado, <fichero>.json con su autor, su licencia, su enlace y el crédito. ' +
        'Pasa las mismas licencias que aceptas: si el sonido tiene otra, no lo descarga. Con CC BY, el crédito tiene que ir en el texto del post.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'El id del sonido (lo da freesound_search).' },
          path: { type: 'string', description: 'Dónde guardarlo, en el proyecto (relativo a la raíz), sin extensión: se pone la del formato.' },
          licenses: licensesProp,
          format: { type: 'string', enum: Object.keys(FORMATS), description: 'mp3 (por defecto) u ogg (algo más de calidad).' },
          overwrite: { type: 'boolean', description: 'Si ya existe el fichero, sustituirlo (por defecto no: se guarda al lado).' },
        },
        required: ['id', 'path'],
      },
      call: () => {
        throw new BusError('esta herramienta espera a Freesound: llámala de forma normal');
      },
      run: (a: Record<string, any>) =>
        asBus(async () => {
          const key = keyOf(config);
          const id = Number(a.id);
          if (!Number.isInteger(id) || id < 1) throw new BusError('«id»: el número del sonido');
          const kinds = askedLicenses(a.licenses, nc);
          const format = text(a.format) || 'mp3';
          if (!FORMATS[format]) throw new BusError('«format»: mp3 u ogg');
          const raw = text(a.path);
          if (!raw) throw new BusError('falta «path»: dónde guardarlo en el proyecto');
          const outBase = inProject(config, raw.replace(/\.(mp3|ogg|wav|flac)$/i, ''), 'La ruta');
          // «.», «sonidos/..»: the project's root itself, whose «.mp3» would land beside the project.
          if (outBase === realpathSync(config.root) || raw.endsWith('/')) throw new BusError('«path» tiene que acabar en un nombre de fichero (sonidos/lluvia), no en una carpeta');
          const s = await call(`/sounds/${id}/?fields=${FIELDS}`, key);
          const lic = usableLicense(s.license);
          if (!lic) throw new BusError(`el sonido #${id} tiene la licencia ${s.license}: solo se pueden usar CC0, CC BY y, en un proyecto no comercial, CC BY-NC (nunca Sampling+ ni las sin obras derivadas)`);
          if (lic.kind === 'cc-by-nc' && !nc) throw new BusError(`el sonido #${id} es ${lic.short}, no comercial: solo se puede usar si el proyecto es no comercial (${WHERE} si lo es)`);
          if (!kinds.includes(lic.kind))
            throw new BusError(
              lic.kind === 'cc-by-nc'
                ? `el sonido #${id} es ${lic.short} (no comercial, hay que citar a su autor): si lo vas a usar así, pásalo otra vez con «cc-by-nc» en licenses`
                : `el sonido #${id} es ${lic.short}: hay que citar a su autor en el texto del post. Si lo vas a hacer, pásalo otra vez con licenses: ["cc0", "cc-by"]`,
            );
          const url = String(s.previews?.[FORMATS[format]] ?? '');
          if (!previewAllowed(url)) throw new BusError(`la previsualización del sonido #${id} no es de freesound.org: no la descargo`);
          const res = await fetch(url, { signal: AbortSignal.timeout(120_000), redirect: 'error' });
          if (!res.ok) throw new BusError(`Freesound no ha dado la previsualización (HTTP ${res.status})`);
          const data = Buffer.from(await res.arrayBuffer());
          if (!data.length || data.length > MAX_BYTES) throw new BusError('la previsualización ha llegado vacía o es demasiado grande');
          let file = `${outBase}.${format}`;
          const aside = existsSync(file) && a.overwrite !== true;
          if (aside) file = `${outBase}-${Date.now().toString(36)}.${format}`;
          const credit = creditLine(s);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, data);
          writeFileSync(`${file}.json`, JSON.stringify({ id: s.id, name: s.name, author: s.username, license: lic.short, licenseUrl: lic.url ?? s.license, ...(lic.kind === 'cc-by-nc' ? { nonCommercial: true } : {}), url: s.url, credit }, null, 2) + '\n');
          const rel = relative(realpathSync(config.root), file).split(sep).join('/');
          const head = aside ? `Ya había un fichero en ${relative(config.root, `${outBase}.${format}`)}: este está en ${rel} (pasa overwrite: true para sustituirlo).` : `Guardado en ${rel}`;
          return [
            `${head} «${s.name}» de ${s.username}, ${lic.short}, ${Math.round(data.length / 1024)} KB. Sus datos, en ${rel}.json.`,
            credit ? `Es ${lic.short}: este crédito va en el texto del post donde se use: ${credit}` : 'Es CC0: no hace falta citar a nadie.',
            ...(lic.kind === 'cc-by-nc' ? ['Es no comercial: solo vale mientras el proyecto no gane dinero (su .json lo marca con nonCommercial).'] : []),
          ].join('\n');
        }),
    },
    {
      name: 'freesound_status',
      description: 'Si Freesound está listo en el proyecto y cuántas peticiones lleva en el último minuto y en el último día, con sus límites.',
      inputSchema: { type: 'object', properties: {} },
      call: () => {
        throw new BusError('esta herramienta espera a Freesound: llámala de forma normal');
      },
      run: () =>
        asBus(async () => {
          const key = keyOf(config);
          const u = await call('/usage/', key);
          const b = u?.current?.burst ?? {};
          const d = u?.current?.sustained ?? {};
          return `La clave está puesta.\n${b.num ?? '?'} de ${b.limit ?? '?'} en el último minuto, ${d.num ?? '?'} de ${d.limit ?? '?'} en el último día.`;
        }),
    },
  ];
}

/** For an agent with the plugin, in its prompt (tickets and the Chat). */
export function freesoundNote(config: Config, agent: string): string {
  const s = config.plugins?.freesound;
  if (!s || !s.agents.includes(agent)) return '';
  const t = (n: string) => `mcp__${config.mcpName}__${n}`;
  return `
## Sonidos de Freesound

Puedes buscar sonidos (ambientes, efectos) en Freesound con ${t('freesound_search')} y guardarlos en el proyecto con ${t('freesound_download')}. Solo licencias libres: por defecto CC0 (dominio público, no hay que citar a nadie). Pide también CC BY (\`licenses: ["cc0", "cc-by"]\`) solo si quien publique va a citar al autor en el texto del post, con la línea de crédito que te da la descarga; ${s.nonCommercial ? 'como el proyecto es no comercial, también puedes pedir CC BY-NC (`"cc-by-nc"`), que pide cita y solo vale mientras el proyecto no gane dinero' : 'las no comerciales no se pueden usar'}. Al lado de cada sonido queda un .json con su autor, su licencia y su crédito: si montas o publicas un vídeo con sonidos, míralo y pon los créditos que pida. ${t('freesound_status')} dice si la clave está puesta.
`;
}

// ── For the panel, in `serve` ───────────────────────────────────────────────────────────────────

export type FreesoundView = { on: boolean; agents: string[]; nonCommercial: boolean; connection: { connectedAt: string; hint: string; error: string | null; off: string | null } | null };

export class FreesoundPlugin {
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

  /** Checks the key with Freesound (its usage, which doesn't count) and keeps it in the project's secrets. */
  async connect(apiKey: string): Promise<FreesoundView> {
    const k = String(apiKey ?? '').trim();
    if (!k) throw new BusError('pega la clave de la API de Freesound');
    try {
      await call('/usage/', k);
    } catch (e) {
      throw new BusError((e as Error).message);
    }
    writeFreesoundSecret(this.config, { apiKey: k, connectedAt: new Date().toISOString(), lastError: null });
    this.changed();
    return this.view();
  }


  /** Disconnected but kept: Foreman stops using it, and it can be connected again as it was. */
  disconnect() {
    const s = keptFreesoundSecret(this.config);
    if (s && !s.off) writeFreesoundSecret(this.config, { ...s, off: new Date().toISOString() });
    this.changed();
  }

  /** Connects again what was disconnected, without pasting it again. */
  reconnect() {
    const s = keptFreesoundSecret(this.config);
    if (!s) throw new BusError('no hay nada guardado que volver a conectar');
    writeFreesoundSecret(this.config, { ...s, off: null });
    this.changed();
    return this.view();
  }

  /** Deletes it from this computer. */
  forget() {
    writeFreesoundSecret(this.config, null);
    this.changed();
  }

  view(): FreesoundView {
    const s = this.settings();
    const c = keptFreesoundSecret(this.config);
    return { on: !!s, agents: s?.agents ?? [], nonCommercial: s?.nonCommercial === true, connection: c ? { connectedAt: c.connectedAt, hint: `…${c.apiKey.slice(-4)}`, error: c.lastError, off: c.off ?? null } : null };
  }
}
