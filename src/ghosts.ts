import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BusError, type Bus } from './bus.ts';
import type { Config, GhostsConfig } from './config.ts';
import { findChrome } from './browser.ts';
import { describeTool, killTree, runEnv, runError } from './dispatcher.ts';
import { GhostBrowser, KEY_NAMES, originOf, type Device, type NetworkSpeed, type Tech } from './ghost-browser.ts';
import { browserLimits, fitsProfile, GHOST_LIMITATIONS, GhostProfiles, normalizeLimitations, profileToType, type GhostProfile, type LimitationId } from './ghost-profiles.ts';
import { UsageMeter } from './usage.ts';

/**
 * Fantasmas: simulated users that try the product from outside, by the dozen, without ever seeing
 * its code (specs/fantasmas.md). A study (tanda) goes: prepare (Opus reads the repo and proposes the
 * product's summary and the user types; the test environment is the project's declared simulation
 * mode, or Opus's guess, with what it lacks) → draft (the person reviews it) → running (each ghost
 * is a Claude Code run with only a browser; then Haiku writes its report from its steps) →
 * aggregating (Opus groups the reports into findings and proposes actions; the numbers are
 * Foreman's) → done. Actions go to the Chat with their evidence; a study can be repeated with the
 * same people to compare.
 */

export type GhostModel = 'haiku' | 'sonnet' | 'opus';
export type GhostGoal = { goal: string; success: string };
export type Persona = { name: string; age: number; bio: string; quirk: string };
export type GhostType = {
  name: string;
  who: string;
  wants: string;
  knows: string;
  limits: string;
  patterns: string;
  goals: GhostGoal[];
  count: number;
  device: Device;
  network: NetworkSpeed;
  /** How many actions it puts up with before giving up. */
  patience: number;
  language: string;
  model: GhostModel;
  /** Made at launch, kept for a repeat (same people, comparable numbers). */
  people?: Persona[];
  /** The project profile it was copied from (ghost-profiles.ts); none in studies from before profiles. */
  profileId?: number;
  /** The profile's limitations, so the browser applies those it can. */
  limitations?: LimitationId[];
};
/**
 * `perGhost`: each ghost gets its own copy (its port, its data), when sharing one would mix their state.
 * `data`: the test data the ghosts are given (accounts, a test card), never how to use the product.
 * `declared`: it is the project's simulation mode (`ghosts` in its foreman.json), not a guess.
 */
export type GhostEnv = { url: string; start: string; setup: string; allow: string[]; notes: string; perGhost: boolean; data: string; declared: boolean };
/** What the environment lacks for the ghosts to work; a blocking item stops «Lanzar» unless the person forces it. */
/** `source`: Foreman's own check, Opus's reading of the repo, or the environment failing to come up at launch. */
export type ReadinessItem = { text: string; blocking: boolean; source: 'foreman' | 'opus' | 'env' };
export type Readiness = { ready: boolean; missing: ReadinessItem[] };
export type StudyStatus = 'preparing' | 'draft' | 'running' | 'aggregating' | 'done' | 'failed' | 'cancelled';
export type FindingKind = 'fallo' | 'friccion' | 'opinion' | 'bien';
/** Evidence: a ghost's step, with the screenshot that shows it (that step's, or the last one before a note). */
export type Finding = { title: string; kind: FindingKind; detail: string; runs: number[]; evidence: { run: number; step: number; shot: string | null }[] };
export type GhostAction = { id: number; title: string; why: string; findings: number[]; priority: 'alta' | 'normal' | 'baja'; message: string; sentAt: string | null; conversationId: number | null };
export type GoalResult = 'logrado' | 'a medias' | 'no' | 'rendido';
export type GhostVerdict = { goals: { goal: string; result: GoalResult; how: string; expected?: string; received?: string }[]; feeling: string; opinions: string[] };
/**
 * A ghost's report, written by Haiku from its whole visit (not by the ghost, which only plays the
 * user): per goal what it expected and what it got, what happened with its step, where it stopped,
 * whether its verdict matches its steps, and what it would change. Short, for the final report.
 */
export type GhostReview = {
  summary: string;
  goals: { goal: string; result: GoalResult; expected: string; received: string; steps: number[] }[];
  issues: { kind: NoteKind; text: string; step: number | null }[];
  stoppedAt: string;
  route: string;
  consistent: boolean;
  integrity: string;
  proposals: string[];
};
export type GoalCount = { goal: string; logrado: number; 'a medias': number; no: number; rendido: number };
export type Metrics = {
  ghosts: number;
  finished: number;
  failed: number;
  gaveUp: number;
  avgActions: number;
  techErrors: number;
  goalsMet: number;
  goalsTotal: number;
  /** Ghosts whose verdict doesn't match their steps, by their report. */
  doubtful: number;
  /** Where the ghosts that didn't get a goal were when they stopped (the page), most first. */
  stops: { where: string; n: number; runs: number[] }[];
  /** Technical errors repeated across ghosts, most first. */
  techTop: { text: string; n: number; runs: number[] }[];
  byType: { type: string; n: number; goals: GoalCount[] }[];
  /** Against the study it repeats: the same type and goal, before and now. */
  compare: { type: string; goal: string; before: string; now: string }[] | null;
};
export type Study = {
  id: number;
  title: string;
  note: string;
  total: number;
  status: StudyStatus;
  error: string | null;
  pitch: string;
  summary: string;
  env: GhostEnv;
  types: GhostType[];
  parallel: number;
  headline: string;
  report: string;
  findings: Finding[];
  actions: GhostAction[];
  metrics: Metrics | null;
  parentId: number | null;
  steps: string[];
  readiness: Readiness | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type GhostRun = {
  id: number;
  studyId: number;
  typeIdx: number;
  typeName: string;
  n: number;
  persona: Persona;
  status: RunStatus;
  entryUrl: string | null;
  verdict: GhostVerdict | null;
  review: GhostReview | null;
  error: string | null;
  actions: number;
  startedAt: string | null;
  finishedAt: string | null;
};
export type StepKind = 'action' | 'note' | 'end';
export type NoteKind = 'friccion' | 'fallo' | 'opinion' | 'bien';
export type GhostStep = { id: number; runId: number; n: number; kind: StepKind; action: string; detail: string; url: string; title: string; shot: string | null; tech: Tech[]; noteKind: NoteKind | null; createdAt: string };

export const GHOST_LIMITS = { ghosts: 100, types: 12, goals: 5, patience: 80, parallel: 10, runMinutes: 30, startSeconds: 120 };
const MODELS: GhostModel[] = ['haiku', 'sonnet', 'opus'];
const now = () => new Date().toISOString();
const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// ── Shapes the models answer in (--json-schema) ─────────────────────────

const TYPE_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Nombre corto del tipo, p. ej. «Abuela que se apaña con el móvil».' },
    who: { type: 'string', description: 'Quién es, en dos o tres frases: su vida, por qué llega al producto.' },
    wants: { type: 'string', description: 'Qué quiere conseguir con el producto, en sus palabras.' },
    knows: { type: 'string', description: 'Qué sabe y qué no: de tecnología, del sector, del producto (normalmente nada).' },
    limits: { type: 'string', description: 'Sus limitaciones concretas: vista, tiempo, idioma, manos, conexión, distracciones.' },
    patterns: { type: 'string', description: 'Cómo se comporta: lee o escanea, prueba o pregunta, insiste o abandona, desconfía de qué.' },
    goals: {
      type: 'array',
      minItems: 1,
      maxItems: GHOST_LIMITS.goals,
      items: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'Lo que quiere hacer, como lo pensaría la persona (no los pasos de la pantalla).' },
          success: { type: 'string', description: 'Cómo se ve en pantalla que lo ha logrado.' },
        },
        required: ['goal', 'success'],
      },
    },
    count: { type: 'integer', minimum: 1 },
    device: { type: 'string', enum: ['mobile', 'desktop'] },
    network: { type: 'string', enum: ['normal', 'slow'] },
    patience: { type: 'integer', minimum: 8, maximum: GHOST_LIMITS.patience, description: 'Cuántas acciones aguanta antes de rendirse (8 muy poca, 30 normal, 60 mucha).' },
    language: { type: 'string', description: 'Idioma del navegador, p. ej. es-ES, ca-ES, en-GB.' },
    model: { type: 'string', enum: MODELS, description: 'haiku casi siempre; sonnet u opus solo para alguien muy experto o muy minucioso.' },
  },
  required: ['name', 'who', 'wants', 'knows', 'limits', 'patterns', 'goals', 'count', 'device', 'network', 'patience', 'language', 'model'],
};

const PREPARE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Título corto de la tanda.' },
    summary: { type: 'string', description: 'Resumen del producto en Markdown (150-300 palabras): qué es, para quién, qué se puede hacer y sus recorridos principales.' },
    pitch: { type: 'string', description: 'Lo que sabe un usuario antes de entrar, en una o dos frases (la promesa del producto, como la oiría de un amigo o de un anuncio). Sin detalles internos.' },
    env: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Dónde empieza el fantasma. Puede llevar {port} si la levanta «start».' },
        start: { type: 'string', description: 'Comando que levanta una copia aislada del producto (vacío si la URL ya está en marcha).' },
        setup: { type: 'string', description: 'Comando opcional por fantasma; su última línea es su URL de entrada (vacío si no hace falta).' },
        allow: { type: 'array', items: { type: 'string' }, description: 'Otros orígenes (https://dominio) que pueden visitar.' },
        notes: { type: 'string', description: 'Lo que la persona debe saber antes de lanzar: riesgos, costes de APIs de pago, cuentas de prueba, qué no se puede probar.' },
        perGhost: { type: 'boolean', description: 'true si cada fantasma necesita su propia copia (con «start»), porque en una compartida se mezclarían sus datos (una sola cuenta, un solo hogar).' },
        data: { type: 'string', description: 'Los datos de prueba que se les dan a los fantasmas, si el repo los trae: cuentas y contraseñas de prueba, una tarjeta de pruebas, un código de invitación. Nunca cómo se usa el producto. Vacío si no hace falta.' },
      },
      required: ['url', 'start', 'setup', 'allow', 'notes', 'perGhost', 'data'],
    },
    missing: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Lo que falta, en una frase, y qué haría falta para tenerlo.' },
          blocking: { type: 'boolean', description: 'true si sin eso lanzar es arriesgado (datos o gasto reales) o los fantasmas no podrían hacer nada.' },
        },
        required: ['text', 'blocking'],
      },
      description: 'Lo que le falta al proyecto para que los fantasmas trabajen bien en su modo simulación. Vacío si no falta nada.',
    },
    goals: {
      type: 'array',
      description: 'Los objetivos de cada perfil para esta tanda.',
      items: {
        type: 'object',
        properties: {
          profile: { type: 'integer', description: 'El número del perfil, el que va entre corchetes.' },
          goals: { type: 'array', minItems: 1, maxItems: GHOST_LIMITS.goals, items: TYPE_SCHEMA.properties.goals.items },
        },
        required: ['profile', 'goals'],
      },
    },
  },
  required: ['title', 'summary', 'pitch', 'env', 'missing', 'goals'],
};

/** A profile, as Opus proposes or writes it (no people, no count: those are a study's). */
const PROFILE_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Nombre corto del perfil, p. ej. «Abuela que se apaña con el móvil».' },
    description: { type: 'string', description: 'Quién es, qué sabe y qué no (de tecnología, del sector, del producto) y cómo se comporta (lee o escanea, prueba o pregunta, insiste o abandona, de qué desconfía). Tres a seis frases.' },
    limitations: { type: 'array', items: { type: 'string', enum: GHOST_LIMITATIONS.map((l) => l.id) }, description: `Las que tenga, de esta lista: ${GHOST_LIMITATIONS.map((l) => `${l.id} (${l.effect})`).join(' ')}` },
    limits: { type: 'string', description: 'Otras limitaciones concretas que no estén en la lista (vacío si no hay).' },
    language: { type: 'string', description: 'Idioma del navegador, p. ej. es-ES, ca-ES, en-GB.' },
    model: { type: 'string', enum: MODELS, description: 'haiku casi siempre; sonnet u opus solo para alguien muy experto o muy minucioso.' },
    patience: { type: 'integer', minimum: 8, maximum: GHOST_LIMITS.patience, description: 'Cuántas acciones aguanta antes de rendirse (8 muy poca, 30 normal, 60 mucha).' },
    goals: { type: 'array', minItems: 1, maxItems: GHOST_LIMITS.goals, items: TYPE_SCHEMA.properties.goals.items, description: 'Sus objetivos habituales con el producto.' },
  },
  required: ['name', 'description', 'limitations', 'limits', 'language', 'model', 'patience', 'goals'],
};

const PROFILES_SCHEMA = {
  type: 'object',
  properties: { profiles: { type: 'array', minItems: 1, maxItems: GHOST_LIMITS.types, items: PROFILE_SCHEMA } },
  required: ['profiles'],
};

const RECHECK_SCHEMA = {
  type: 'object',
  properties: { env: PREPARE_SCHEMA.properties.env, missing: PREPARE_SCHEMA.properties.missing },
  required: ['env', 'missing'],
};

const PEOPLE_SCHEMA = {
  type: 'object',
  properties: {
    people: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'integer' },
          bio: { type: 'string', description: 'Dos o tres frases: su vida y su situación ahora mismo.' },
          quirk: { type: 'string', description: 'Un rasgo concreto que cambia cómo usa las cosas.' },
        },
        required: ['name', 'age', 'bio', 'quirk'],
      },
    },
  },
  required: ['people'],
};

export const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    goals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          goal: { type: 'string' },
          result: { type: 'string', enum: ['logrado', 'a medias', 'no', 'rendido'] },
          how: { type: 'string', description: 'Qué pasó, en primera persona y en concreto.' },
          expected: { type: 'string', description: 'Qué esperabas que pasara o ver, en una frase.' },
          received: { type: 'string', description: 'Qué pasó o qué viste de verdad, en una frase.' },
        },
        required: ['goal', 'result', 'how', 'expected', 'received'],
      },
    },
    feeling: { type: 'string', description: 'Cómo te has sentido usándolo, en una frase, como lo dirías tú.' },
    opinions: { type: 'array', items: { type: 'string' }, description: 'Lo que opinas (qué cambiarías, qué echas de menos), como lo dirías tú.' },
  },
  required: ['goals', 'feeling', 'opinions'],
};

const NOTE_KINDS: NoteKind[] = ['friccion', 'fallo', 'opinion', 'bien'];
const RESULTS: GoalResult[] = ['logrado', 'a medias', 'no', 'rendido'];

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Lo que le pasó, en dos o tres frases.' },
    goals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          goal: { type: 'string' },
          result: { type: 'string', enum: RESULTS, description: 'Lo que muestran los pasos, no lo que dice el fantasma.' },
          expected: { type: 'string', description: 'Qué esperaba encontrar o que pasara.' },
          received: { type: 'string', description: 'Qué encontró o qué pasó de verdad, según los pasos.' },
          steps: { type: 'array', items: { type: 'integer' }, description: 'Los pasos que lo muestran.' },
        },
        required: ['goal', 'result', 'expected', 'received', 'steps'],
      },
    },
    issues: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: NOTE_KINDS },
          text: { type: 'string', description: 'Qué pasó, dónde, en concreto.' },
          step: { type: 'integer', description: 'El paso donde se ve (0 si ninguno).' },
        },
        required: ['kind', 'text', 'step'],
      },
      description: 'Lo que le pasó: fallos, fricciones, opiniones y lo que fue bien. Lo más importante primero.',
    },
    stoppedAt: { type: 'string', description: 'Dónde se paró (la pantalla) y por qué, si no logró todo; vacío si lo logró todo.' },
    route: { type: 'string', description: 'Su recorrido en una línea: pantallas y acciones clave, con flechas.' },
    consistent: { type: 'boolean', description: 'false si su veredicto dice algo que los pasos no muestran (da por logrado algo que no se ve, o al revés).' },
    integrity: { type: 'string', description: 'Si no es coherente, qué no cuadra; si lo es, vacío.' },
    proposals: { type: 'array', maxItems: 3, items: { type: 'string' }, description: 'Hasta tres cambios que habrían evitado lo que le pasó: qué conseguir, no cómo programarlo.' },
  },
  required: ['summary', 'goals', 'issues', 'stoppedAt', 'route', 'consistent', 'integrity', 'proposals'],
};

const AGGREGATE_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string', description: 'La conclusión principal en una frase.' },
    report: { type: 'string', description: 'El informe en Markdown: qué ha pasado, lo más grave primero, por tipo de usuario cuando importe.' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: ['fallo', 'friccion', 'opinion', 'bien'] },
          detail: { type: 'string', description: 'Qué pasa, dónde y por qué, con lo que se observó.' },
          runs: { type: 'array', items: { type: 'integer' }, description: 'Los fantasmas (su número) a los que les pasó.' },
          evidence: {
            type: 'array',
            items: { type: 'object', properties: { run: { type: 'integer' }, step: { type: 'integer' } }, required: ['run', 'step'] },
            description: 'Uno a tres pasos concretos que lo muestran.',
          },
        },
        required: ['title', 'kind', 'detail', 'runs', 'evidence'],
      },
    },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Qué hay que hacer, en una línea.' },
          why: { type: 'string', description: 'Por qué: a cuántos y a quiénes afecta, y qué ganamos.' },
          findings: { type: 'array', items: { type: 'integer' }, description: 'Los hallazgos (su posición, desde 0) que resuelve.' },
          priority: { type: 'string', enum: ['alta', 'normal', 'baja'] },
          message: { type: 'string', description: 'Lo que se le pide al planificador del equipo, con lo observado y cómo se sabrá que está resuelto. No digas cómo programarlo.' },
        },
        required: ['title', 'why', 'findings', 'priority', 'message'],
      },
    },
  },
  required: ['headline', 'report', 'findings', 'actions'],
};

// ── Checking what comes in (from a model or from the panel) ───────────────

export function normalizeType(raw: any): GhostType {
  if (!raw || typeof raw !== 'object') throw new BusError('un tipo de usuario vacío');
  const name = text(raw.name, 80);
  if (!name) throw new BusError('cada tipo necesita un nombre');
  const goals = (Array.isArray(raw.goals) ? raw.goals : [])
    .map((g: any) => ({ goal: text(g?.goal, 300), success: text(g?.success, 300) }))
    .filter((g: GhostGoal) => g.goal)
    .slice(0, GHOST_LIMITS.goals);
  if (!goals.length) throw new BusError(`«${name}» necesita al menos un objetivo`);
  const people = Array.isArray(raw.people)
    ? raw.people.map((p: any) => ({ name: text(p?.name, 60) || 'Sin nombre', age: clampInt(p?.age, 5, 110, 40), bio: text(p?.bio, 600), quirk: text(p?.quirk, 300) }))
    : undefined;
  return {
    name,
    who: text(raw.who, 1500),
    wants: text(raw.wants, 1000),
    knows: text(raw.knows, 1000),
    limits: text(raw.limits, 1000),
    patterns: text(raw.patterns, 1000),
    goals,
    count: clampInt(raw.count, 1, GHOST_LIMITS.ghosts, 1),
    device: raw.device === 'mobile' ? 'mobile' : 'desktop',
    network: raw.network === 'slow' ? 'slow' : 'normal',
    patience: clampInt(raw.patience, 5, GHOST_LIMITS.patience, 30),
    language: /^[a-z]{2}(-[A-Z]{2})?$/.test(String(raw.language ?? '')) ? String(raw.language) : 'es-ES',
    model: MODELS.includes(raw.model) ? raw.model : 'haiku',
    ...(people?.length ? { people } : {}),
    ...(Number.isInteger(raw.profileId) && raw.profileId > 0 ? { profileId: raw.profileId } : {}),
    ...(Array.isArray(raw.limitations) ? { limitations: normalizeLimitations(raw.limitations) } : {}),
  };
}

/** The setting that says Opus is proposing profiles, so a restart repeats it. */
const PROPOSING = 'ghostProfilesProposing';
const PROPOSE_ERROR = 'ghostProfilesProposeError';

/** «Label: value» lines, without the empty ones (a profile's copy leaves «knows» and «patterns» empty). */
const lines = (pairs: [string, string][]) =>
  pairs
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');

/** `n` people from a pool, at random and without repeating (all of it if it has fewer). */
export function pickPeople(pool: Persona[], n: number, random: () => number = Math.random): Persona[] {
  const a = [...pool];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, Math.max(0, n));
}

export function normalizeEnv(raw: any): GhostEnv {
  const allow = (Array.isArray(raw?.allow) ? raw.allow : [])
    .map((o: unknown) => originOf(String(o)))
    .filter((o: string | null): o is string => !!o)
    .slice(0, 10);
  const start = text(raw?.start, 2000);
  return {
    url: text(raw?.url, 500),
    start,
    setup: text(raw?.setup, 2000),
    allow,
    notes: text(raw?.notes, 4000),
    perGhost: !!start && raw?.perGhost === true,
    data: text(raw?.data, 4000),
    declared: raw?.declared === true,
  };
}

/** The project's declared simulation mode, as a study's environment. */
export function declaredEnv(g: GhostsConfig): GhostEnv {
  return { ...normalizeEnv(g), declared: true };
}

/**
 * What the environment lacks: Foreman's own checks (recomputed when the env changes) and what Opus
 * saw in the repo. Without an isolated copy and without the project vouching for the URL, the ghosts
 * could be playing in production: that blocks «Lanzar» until the person forces it.
 */
export function readinessOf(env: GhostEnv, fromOpus: ReadinessItem[]): Readiness {
  const mine: ReadinessItem[] = [];
  if (!env.start && !env.declared)
    mine.push({ text: `No hay una copia aislada del producto: los fantasmas usarían ${env.url || 'la dirección'} tal cual. Si es producción, crearían cuentas, pedidos o conversaciones de verdad.`, blocking: true, source: 'foreman' });
  if (!env.declared)
    mine.push({ text: 'El proyecto no declara su modo simulación (el bloque «ghosts» de su foreman.json): este entorno lo ha deducido Opus leyendo el repo.', blocking: false, source: 'foreman' });
  const missing = [...mine, ...fromOpus.filter((m) => m.source !== 'foreman')];
  return { ready: !missing.some((m) => m.blocking), missing };
}

export function normalizeMissing(raw: unknown): ReadinessItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((m) => m && typeof m === 'object')
    .map((m: any) => ({ text: text(m.text, 600), blocking: m.blocking === true, source: 'opus' as const }))
    .filter((m) => m.text)
    .slice(0, 12);
}

export function normalizeReview(raw: any, goals: GhostGoal[]): GhostReview | null {
  if (!raw || typeof raw !== 'object') return null;
  const ints = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5) : []);
  const got = Array.isArray(raw.goals) ? raw.goals : [];
  return {
    summary: text(raw.summary, 1000),
    goals: goals.map((g, i) => {
      const v = got[i] && typeof got[i] === 'object' ? got[i] : {};
      return { goal: g.goal, result: RESULTS.includes(v.result) ? v.result : 'no', expected: text(v.expected, 400), received: text(v.received, 400), steps: ints(v.steps) };
    }),
    issues: (Array.isArray(raw.issues) ? raw.issues : [])
      .filter((x: any) => x && typeof x === 'object' && text(x.text, 600))
      .slice(0, 8)
      .map((x: any) => ({ kind: NOTE_KINDS.includes(x.kind) ? x.kind : 'friccion', text: text(x.text, 600), step: Number(x.step) > 0 ? Math.round(Number(x.step)) : null })),
    stoppedAt: text(raw.stoppedAt, 400),
    route: text(raw.route, 600),
    consistent: raw.consistent !== false,
    integrity: text(raw.integrity, 600),
    proposals: (Array.isArray(raw.proposals) ? raw.proposals : []).map((x: unknown) => text(x, 400)).filter(Boolean).slice(0, 3),
  };
}

/** The env's URL with its port; checked to be a web address. */
export function envUrl(env: GhostEnv, port: number | null): string {
  const url = env.url.replaceAll('{port}', String(port ?? ''));
  if (!originOf(url)) throw new BusError(`la URL de los fantasmas no es una dirección web: «${url || '(vacía)'}»`);
  return url;
}

// ── Storage ──────────────────────────────────────────────────────────────

const toStudy = (r: Record<string, any>): Study => ({
  id: Number(r.id),
  title: String(r.title),
  note: String(r.note ?? ''),
  total: Number(r.total),
  status: r.status as StudyStatus,
  error: r.error ? String(r.error) : null,
  pitch: String(r.pitch ?? ''),
  summary: String(r.summary ?? ''),
  env: { url: '', start: '', setup: '', allow: [], notes: '', perGhost: false, data: '', declared: false, ...(r.env ? JSON.parse(String(r.env)) : {}) },
  types: r.types ? JSON.parse(String(r.types)) : [],
  parallel: Number(r.parallel),
  headline: String(r.headline ?? ''),
  report: String(r.report ?? ''),
  findings: r.findings ? JSON.parse(String(r.findings)) : [],
  actions: r.actions ? JSON.parse(String(r.actions)) : [],
  metrics: r.metrics ? JSON.parse(String(r.metrics)) : null,
  parentId: r.parent_id == null ? null : Number(r.parent_id),
  steps: r.steps ? JSON.parse(String(r.steps)) : [],
  readiness: r.readiness ? JSON.parse(String(r.readiness)) : null,
  createdAt: String(r.created_at),
  startedAt: r.started_at ? String(r.started_at) : null,
  finishedAt: r.finished_at ? String(r.finished_at) : null,
});
const toRun = (r: Record<string, any>): GhostRun => ({
  id: Number(r.id),
  studyId: Number(r.study_id),
  typeIdx: Number(r.type_idx),
  typeName: String(r.type_name),
  n: Number(r.n),
  persona: JSON.parse(String(r.persona)),
  status: r.status as RunStatus,
  entryUrl: r.entry_url ? String(r.entry_url) : null,
  verdict: r.verdict ? JSON.parse(String(r.verdict)) : null,
  review: r.review ? JSON.parse(String(r.review)) : null,
  error: r.error ? String(r.error) : null,
  actions: Number(r.actions),
  startedAt: r.started_at ? String(r.started_at) : null,
  finishedAt: r.finished_at ? String(r.finished_at) : null,
});
const toStep = (r: Record<string, any>): GhostStep => ({
  id: Number(r.id),
  runId: Number(r.run_id),
  n: Number(r.n),
  kind: r.kind as StepKind,
  action: String(r.action),
  detail: String(r.detail ?? ''),
  url: String(r.url ?? ''),
  title: String(r.title ?? ''),
  shot: r.shot ? String(r.shot) : null,
  tech: r.tech ? JSON.parse(String(r.tech)) : [],
  noteKind: r.note_kind ? (String(r.note_kind) as NoteKind) : null,
  createdAt: String(r.created_at),
});

/** The studies, their ghosts and their steps, in the project's database. Used by serve and by a ghost's MCP server. */
export class GhostStore {
  bus: Bus;
  constructor(bus: Bus) {
    this.bus = bus;
  }
  private get db() {
    return this.bus.db;
  }

  /** Where a study keeps its screenshots and its environment's data. */
  dir(studyId: number): string {
    return join(dirname(this.bus.config.db), 'ghosts', String(studyId));
  }

  list(): Study[] {
    return this.db.prepare('SELECT * FROM ghost_studies ORDER BY id DESC').all().map(toStudy);
  }

  get(id: number): Study {
    const r = this.db.prepare('SELECT * FROM ghost_studies WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe la tanda ${id}`);
    return toStudy(r);
  }

  create(input: { title: string; note: string; total: number; status: StudyStatus; parentId?: number | null; fields?: Partial<Study> }): Study {
    const at = now();
    const id = Number(
      this.db
        .prepare('INSERT INTO ghost_studies (title, note, total, status, parallel, parent_id, created_at) VALUES (?, ?, ?, ?, 4, ?, ?)')
        .run(input.title, input.note, input.total, input.status, input.parentId ?? null, at).lastInsertRowid,
    );
    if (input.fields) this.set(id, input.fields);
    return this.get(id);
  }

  /** Writes the given fields (JSON ones as JSON). */
  set(id: number, fields: Partial<Study>) {
    const cols: Record<string, string> = {
      title: 'title', note: 'note', total: 'total', status: 'status', error: 'error', pitch: 'pitch', summary: 'summary', env: 'env', types: 'types', parallel: 'parallel',
      headline: 'headline', report: 'report', findings: 'findings', actions: 'actions', metrics: 'metrics', steps: 'steps', readiness: 'readiness', startedAt: 'started_at', finishedAt: 'finished_at',
    };
    const json = new Set(['env', 'types', 'findings', 'actions', 'metrics', 'steps', 'readiness']);
    const keys = Object.keys(fields).filter((k) => k in cols);
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE ghost_studies SET ${keys.map((k) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => {
        const v = (fields as any)[k];
        return json.has(k) ? (v == null ? null : JSON.stringify(v)) : (v ?? null);
      }), id);
  }

  remove(id: number) {
    const s = this.get(id);
    if (['preparing', 'running', 'aggregating'].includes(s.status)) throw new BusError('esa tanda está en marcha: cancélala antes de borrarla');
    this.db.prepare('DELETE FROM ghost_steps WHERE run_id IN (SELECT id FROM ghost_runs WHERE study_id = ?)').run(id);
    this.db.prepare('DELETE FROM ghost_runs WHERE study_id = ?').run(id);
    this.db.prepare('DELETE FROM ghost_studies WHERE id = ?').run(id);
    rmSync(this.dir(id), { recursive: true, force: true });
  }

  runs(studyId: number): GhostRun[] {
    return this.db.prepare('SELECT * FROM ghost_runs WHERE study_id = ? ORDER BY id').all(studyId).map(toRun);
  }

  run(id: number): GhostRun {
    const r = this.db.prepare('SELECT * FROM ghost_runs WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el fantasma ${id}`);
    return toRun(r);
  }

  addRun(studyId: number, typeIdx: number, typeName: string, n: number, persona: Persona): number {
    return Number(
      this.db
        .prepare("INSERT INTO ghost_runs (study_id, type_idx, type_name, n, persona, status, actions) VALUES (?, ?, ?, ?, ?, 'queued', 0)")
        .run(studyId, typeIdx, typeName, n, JSON.stringify(persona)).lastInsertRowid,
    );
  }

  /** The ghosts of a study that never started, gone (their people stay on the types). */
  dropQueued(studyId: number) {
    this.db.prepare("DELETE FROM ghost_runs WHERE study_id = ? AND status = 'queued'").run(studyId);
  }

  setRun(id: number, fields: { status?: RunStatus; entryUrl?: string | null; verdict?: GhostVerdict | null; review?: GhostReview | null; error?: string | null; startedAt?: string | null; finishedAt?: string | null }) {
    const cols: Record<string, string> = { status: 'status', entryUrl: 'entry_url', verdict: 'verdict', review: 'review', error: 'error', startedAt: 'started_at', finishedAt: 'finished_at' };
    const keys = Object.keys(fields).filter((k) => k in cols);
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE ghost_runs SET ${keys.map((k) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => {
        const v = (fields as any)[k];
        return k === 'verdict' || k === 'review' ? (v ? JSON.stringify(v) : null) : (v ?? null);
      }), id);
  }

  steps(runId: number): GhostStep[] {
    return this.db.prepare('SELECT * FROM ghost_steps WHERE run_id = ? ORDER BY n, id').all(runId).map(toStep);
  }

  /** One step of a ghost; an action also counts against its patience. Returns its number. */
  addStep(runId: number, step: { kind: StepKind; action: string; detail?: string; url?: string; title?: string; shot?: string | null; tech?: Tech[]; noteKind?: NoteKind | null }): number {
    const n = Number(this.db.prepare('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM ghost_steps WHERE run_id = ?').get(runId)!.n);
    this.db
      .prepare('INSERT INTO ghost_steps (run_id, n, kind, action, detail, url, title, shot, tech, note_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(runId, n, step.kind, step.action, step.detail ?? '', step.url ?? '', step.title ?? '', step.shot ?? null, step.tech?.length ? JSON.stringify(step.tech) : null, step.noteKind ?? null, now());
    if (step.kind === 'action') this.db.prepare('UPDATE ghost_runs SET actions = actions + 1 WHERE id = ?').run(runId);
    return n;
  }

  /** The last screenshot of each ghost of a study, for the live grid. */
  lastShots(studyId: number): Map<number, string> {
    const rows = this.db
      .prepare(
        `SELECT s.run_id, s.shot FROM ghost_steps s JOIN ghost_runs r ON r.id = s.run_id
         WHERE r.study_id = ? AND s.shot IS NOT NULL AND s.id = (SELECT MAX(id) FROM ghost_steps WHERE run_id = s.run_id AND shot IS NOT NULL)`,
      )
      .all(studyId);
    return new Map(rows.map((r) => [Number(r.run_id), String(r.shot)]));
  }

  /** A screenshot's file, only if it is one of this study's. */
  shotPath(studyId: number, file: string): string | null {
    if (!/^[0-9]+\/[0-9]+\.jpg$/.test(file)) return null;
    const p = resolve(this.dir(studyId), file);
    return p.startsWith(this.dir(studyId)) && existsSync(p) ? p : null;
  }
}

// ── The numbers (Foreman's, not the model's) ─────────────────────────────

export function computeMetrics(study: Study, runs: GhostRun[], stepsOf: (runId: number) => GhostStep[], before?: { study: Study; runs: GhostRun[] } | null): Metrics {
  const finished = runs.filter((r) => r.status === 'done' && r.verdict);
  const byType = study.types.map((t, idx) => {
    const mine = finished.filter((r) => r.typeIdx === idx);
    const goals = t.goals.map((g, gi) => {
      const c: GoalCount = { goal: g.goal, logrado: 0, 'a medias': 0, no: 0, rendido: 0 };
      for (const r of mine) {
        const v = r.verdict!.goals[gi] ?? r.verdict!.goals.find((x) => x.goal === g.goal);
        if (v) c[v.result] = (c[v.result] ?? 0) + 1;
        else c.no++;
      }
      return c;
    });
    return { type: t.name, n: mine.length, goals };
  });
  const allGoals = byType.flatMap((t) => t.goals);
  const techErrors = runs.reduce((n, r) => n + stepsOf(r.id).reduce((m, s) => m + s.tech.filter((t) => t.kind !== 'blocked' && t.kind !== 'dialog').length, 0), 0);
  let compare: Metrics['compare'] = null;
  if (before) {
    const prev = computeMetrics(before.study, before.runs, stepsOf, null);
    compare = [];
    for (const t of byType)
      for (const g of t.goals) {
        const pg = prev.byType.find((x) => x.type === t.type)?.goals.find((x) => x.goal === g.goal);
        const pt = prev.byType.find((x) => x.type === t.type);
        if (!pg || !pt) continue;
        compare.push({ type: t.type, goal: g.goal, before: `${pg.logrado} de ${pt.n}`, now: `${g.logrado} de ${t.n}` });
      }
  }
  // Where those that didn't get everything were at the end: their last page, by its path.
  const stops = new Map<string, number[]>();
  for (const r of finished) {
    if (r.verdict!.goals.every((g) => g.result === 'logrado')) continue;
    const last = stepsOf(r.id).filter((x) => x.kind === 'action' && x.url).at(-1);
    const where = last ? pagePath(last.url) + (last.title ? ` (${last.title.slice(0, 80)})` : '') : '(sin llegar a ninguna página)';
    stops.set(where, [...(stops.get(where) ?? []), r.id]);
  }
  // The same technical error in several ghosts: by its text, numbers left out.
  const techs = new Map<string, Set<number>>();
  for (const r of runs)
    for (const x of stepsOf(r.id))
      for (const t of x.tech) {
        if (t.kind === 'blocked' || t.kind === 'dialog') continue;
        const key = `${t.kind}: ${t.text.replace(/\d+/g, '#').slice(0, 160)}`;
        techs.set(key, (techs.get(key) ?? new Set()).add(r.id));
      }
  const top = <T>(m: Map<string, T>, ids: (v: T) => number[]) =>
    [...m].map(([k, v]) => ({ k, runs: ids(v) })).sort((a, b) => b.runs.length - a.runs.length).slice(0, 10);
  return {
    ghosts: runs.length,
    finished: finished.length,
    failed: runs.filter((r) => r.status === 'failed').length,
    gaveUp: finished.filter((r) => r.verdict!.goals.some((g) => g.result === 'rendido')).length,
    avgActions: finished.length ? Math.round((finished.reduce((n, r) => n + r.actions, 0) / finished.length) * 10) / 10 : 0,
    techErrors,
    goalsMet: allGoals.reduce((n, g) => n + g.logrado, 0),
    goalsTotal: allGoals.reduce((n, g) => n + g.logrado + g['a medias'] + g.no + g.rendido, 0),
    doubtful: runs.filter((r) => r.review && !r.review.consistent).length,
    stops: top(stops, (v) => v).map((x) => ({ where: x.k, n: x.runs.length, runs: x.runs })),
    techTop: top(techs, (v) => [...v]).map((x) => ({ text: x.k, n: x.runs.length, runs: x.runs })),
    byType,
    compare,
  };
}

// ── Prompts ──────────────────────────────────────────────────────────────

/**
 * Foreman's standard for a project's simulation mode: what every project needs for the ghosts to
 * work. One source: preparing checks against it, and specs/fantasmas.md («Cómo preparar un
 * proyecto para los fantasmas») says the same (a test keeps them together).
 */
export const SIMULATION_STANDARD: { title: string; detail: string }[] = [
  { title: 'Una copia aislada que arranca con un comando', detail: 'Escucha en 127.0.0.1, en el puerto FOREMAN_GHOST_PORT. Corre en la raíz del repo, sin pedir nada (nada interactivo).' },
  { title: 'Sus datos, aparte', detail: 'Todo lo que guarda (base de datos, ficheros, sesiones) va en FOREMAN_GHOST_DIR, una carpeta vacía que da Foreman. Nunca toca las bases de datos ni los ficheros reales.' },
  { title: 'En primer plano', detail: 'Sin daemonizar (nada de docker -d, &, nohup ni pm2); mejor con exec. Foreman lo para con SIGTERM a su grupo de procesos, y tiene que pararse entero.' },
  { title: 'Lista en 2 minutos', detail: 'La dirección responde (cualquier respuesta que no sea 5xx) antes de 2 minutos.' },
  { title: 'Como en producción', detail: 'Las mismas pantallas, flujos y textos. Sin banners de «modo prueba» ni pantallas de depuración: el producto no sabe que lo usa un fantasma.' },
  { title: 'Los servicios de fuera, apagados o simulados', detail: 'Pagos en modo de pruebas, correos y SMS a un registro, nada publicado en redes. Si usa un modelo de IA, el más barato o uno simulado, dicho en «notes».' },
  { title: 'El estado de alguien nuevo', detail: 'Arranca como lo encontraría quien llega por primera vez. Si hace falta entrar con una cuenta, las de prueba se crean al arrancar.' },
  { title: 'Cada fantasma, lo suyo', detail: '«perGhost» si en una copia compartida se mezclarían sus datos (la misma cuenta, el mismo hogar). «setup» si cada uno necesita su entrada: usa FOREMAN_GHOST_N, FOREMAN_GHOST_NAME y su perfil (FOREMAN_GHOST_PROFILE, su número, y FOREMAN_GHOST_PROFILE_NAME; también en «start» con «perGhost»), y su última línea es su dirección. La entrada de cada uno depende de su perfil, nunca de su número.' },
  { title: 'Datos, nunca un manual', detail: '«data» lleva solo datos de prueba (cuentas, contraseñas, una tarjeta de pruebas). Cómo se usa el producto lo descubren los fantasmas: es lo que se mide.' },
  { title: 'Declarado en el foreman.json', detail: 'El bloque «ghosts» (url, start, perGhost, setup, allow, data, notes). «allow»: otros orígenes que necesite abrir; el resto se bloquea. «notes»: costes y lo que no se puede probar. Foreman lo relee al cambiarlo; en una tanda en borrador, «Volver a comprobar el entorno» lo aplica.' },
  { title: 'Comprobado', detail: 'Lanzado a mano con un puerto y una carpeta temporal, la dirección responde; dos a la vez, con puertos y carpetas distintos, no comparten datos; con SIGTERM se para entero; no escribe nada fuera de su carpeta.' },
];

export const simulationStandardText = () => SIMULATION_STANDARD.map((x, i) => `   ${i + 1}. ${x.title}. ${x.detail}`).join('\n');

/** Step 3 of preparing: check the project's declared simulation mode, or propose one and say what it lacks. */
function envStep(config: Config): string {
  if (config.ghosts)
    return `3. El entorno de pruebas ya lo declara el proyecto: es su modo simulación (el bloque «ghosts» de su foreman.json), y Foreman lo usará tal cual, así que en «env» cópialo sin cambiar nada:
${JSON.stringify(config.ghosts, null, 2)}
   Comprueba en el repo que cumple el estándar de Foreman para el modo simulación:
${simulationStandardText()}
   En «missing», lo que no cumpla o no cuadre, punto por punto (vacío si está todo), con «blocking» si sin eso lanzar es arriesgado o los fantasmas no podrían hacer nada. En «notes», lo que la persona deba saber antes de lanzar (por ejemplo, si llama a APIs de pago).`;
  return `3. Propón el entorno de pruebas. Los fantasmas NO deben jugar en producción: crearían cuentas, pedidos o conversaciones de verdad. Si el repo permite levantar una copia aislada en esta máquina, propón el comando («start»): corre en la raíz del repo con FOREMAN_GHOST_PORT (un puerto libre: la copia debe escuchar ahí, en 127.0.0.1) y FOREMAN_GHOST_DIR (una carpeta vacía para sus datos: nada de las bases de datos reales). La URL puede llevar {port}. Si en una copia compartida los fantasmas mezclarían sus datos (todos entran con la misma cuenta, el mismo hogar), pon «perGhost»: Foreman levanta una copia para cada uno, con su puerto y su carpeta. Si cada fantasma necesita su propia entrada (una cuenta, un enlace de invitación), propón «setup»: un comando por fantasma, con FOREMAN_GHOST_N y FOREMAN_GHOST_NAME, cuya última línea es su URL de entrada. Usa solo lo que el repo ya trae (sus comandos, sus scripts); no inventes ficheros nuevos. Si el producto llama a APIs de pago (modelos de IA, SMS, pagos), dilo en «notes» y propón su configuración más barata si existe. Si no hay forma de hacer una copia aislada, deja «start» vacío, pon la URL que te parezca y explica en «notes» qué riesgo hay y qué haría falta.
   Además, el proyecto no declara un modo simulación para fantasmas (el bloque «ghosts» de su foreman.json). Este es el estándar de Foreman para tenerlo:
${simulationStandardText()}
   En «missing», di qué le falta para cumplirlo, punto por punto (lo que el repo ya trae no). Marca «blocking» lo que haga que lanzar sea arriesgado (datos o gasto reales) o que los fantasmas no puedan hacer nada.
   En «env.data», los datos de prueba que el repo ya trae y que necesitarían (cuentas, contraseñas de prueba, una tarjeta de pruebas); nunca instrucciones de uso del producto: los fantasmas tienen que descubrirlo solos.`;
}

/** «Volver a comprobar el entorno»: only the environment, again, after the project fixed what it lacked. */
function recheckEnvPrompt(config: Config): string {
  return `Hay preparada una tanda de «fantasmas»: usuarios simulados que van a usar este producto con un navegador. Lo que le faltaba al entorno de pruebas se ha arreglado (o se ha intentado): vuelve a comprobarlo, solo el entorno.

1. Lee lo necesario del proyecto para el entorno: cómo se arranca, su modo simulación, sus scripts, la guía${config.guide ? ` (${config.guide})` : ''}. Solo lees: no cambies nada ni arranques nada.
${envStep(config).replace(/^3\. /, '2. ')}

Todo en español.`;
}

function preparePrompt(config: Config, note: string, total: number, types: GhostType[]): string {
  return `Vas a preparar una tanda de «fantasmas»: ${total} usuarios simulados que van a usar este producto con un navegador, como personas reales, para encontrar dónde se atascan, qué no entienden y qué falla. Tú no los lanzas: preparas la tanda y la persona la revisa antes.

${note ? `Lo que quiere probar la persona: ${note}\n\n` : ''}1. Lee el proyecto para entender el producto: README, la documentación (docs/, ${config.specs.length ? config.specs.join(', ') : 'specs/'}), la guía${config.guide ? ` (${config.guide})` : ''}, TODO.md y lo necesario del código (rutas de la web, pantallas, flujos de alta y de uso, cómo se arranca). Solo lees: no cambies nada ni arranques nada.
2. Escribe el resumen del producto (qué es, para quién, qué se puede hacer, sus recorridos principales) y el «pitch»: lo que sabe alguien antes de entrar, sin detalles internos.
${envStep(config)}
4. Los usuarios ya los ha definido la persona: son los perfiles de su público, y no se cambian. Para cada uno, da sus objetivos en esta tanda (de 1 a ${GHOST_LIMITS.goals}), en «goals» con el número del perfil:
${types.map((t) => `   - [perfil ${t.profileId}] ${t.name}: ${t.who}${t.limits ? ` Limitaciones: ${t.limits}` : ''}${t.goals.length ? `\n     Sus objetivos habituales: ${t.goals.map((g) => `${g.goal} (lo logra si ${g.success})`).join(' / ')}` : ''}`).join('\n')}
   - ${note ? 'Adapta los objetivos a lo que quiere probar la persona, como lo querría hacer cada perfil.' : 'Sin nada concreto que probar: usa los habituales de cada perfil; si no tiene, propón los suyos con lo que has leído del producto.'}
   - Los objetivos, como los pensaría la persona («Quiere apuntar la cita del médico de su madre»), no como pasos de la pantalla; y cómo se ve que lo ha logrado.

Todo en español.`;
}

function proposeProfilesPrompt(config: Config, note: string): string {
  return `Vas a proponer los perfiles del público de este producto: las personas que lo usarían de verdad. Con ellos se harán pruebas de usuarios simulados («fantasmas») que usan el producto con un navegador; la persona los revisa y acepta uno a uno.

${note ? `Lo que dice la persona: ${note}\n\n` : ''}1. Lee el proyecto para entender el producto y para quién es: README, la documentación (docs/, ${config.specs.length ? config.specs.join(', ') : 'specs/'}), la guía${config.guide ? ` (${config.guide})` : ''}, TODO.md y lo necesario del código. Solo lees: no cambies nada ni arranques nada.
2. Propón entre 3 y ${Math.min(8, GHOST_LIMITS.types)} perfiles.
   - Que se diferencien por cosas que cambian lo que les pasa: dispositivo, conexión, paciencia, soltura con la tecnología, vista, idioma, prisa, desconfianza. No solo por el nombre o la personalidad.
   - Pon de verdad a quien usaría este producto: su público principal, y también los bordes (alguien con poca soltura, alguien con prisa en el móvil, alguien desconfiado, alguien con una necesidad de accesibilidad si tiene sentido).
   - Marca sus limitaciones de la lista cuando las tenga: las de navegador se aplican de verdad (el móvil, la red lenta, la página al 200 %, el temblor, solo teclado).
   - Sus objetivos habituales, como los pensaría la persona, y cómo se ve que lo ha logrado.
   - Nada de datos personales reales.

Todo en español.`;
}

function profileFromTextPrompt(description: string, taken: string[]): string {
  return `Define un perfil de usuario para probar este producto con usuarios simulados («fantasmas») a partir de esta descripción: ${description}

${taken.length ? `Ya hay estos perfiles: ${taken.map((n) => `«${n}»`).join(', ')}. Que el nuevo sea distinto.\n\n` : ''}Que se diferencie por cosas concretas que cambian lo que le pasa (dispositivo, conexión, paciencia, soltura, vista, idioma, prisa). Marca sus limitaciones de la lista cuando las tenga. Objetivos como los pensaría la persona y cómo se ve que lo logra. Modelo haiku salvo que sea alguien muy experto. En español.`;
}

function peoplePrompt(study: Study, t: GhostType, n: number, taken: string[]): string {
  return `Crea ${n} personas distintas del tipo «${t.name}» para una prueba de usuarios simulados de este producto: ${study.pitch}

El tipo:
${lines([['- Quién es', t.who], ['- Qué quiere', t.wants], ['- Qué sabe y qué no', t.knows], ['- Limitaciones', t.limits], ['- Cómo se comporta', t.patterns]])}

Que sean de verdad distintas dentro del tipo (edad, situación, carácter, un detalle que cambie cómo usan las cosas), creíbles y sin estereotipos. Inventadas: nada de personas reales. Exactamente ${n}. En español.${taken.length ? `\n\nEn la tanda ya hay estas personas: ${taken.join(', ')}. No repitas ningún nombre ni ningún apellido: que no parezcan de la misma familia.` : ''}`;
}

function rewritePrompt(study: Study, t: GhostType, instruction: string): string {
  return `Este es un tipo de usuario simulado para probar este producto:

${study.summary}

El tipo, en JSON:
${JSON.stringify({ ...t, people: undefined }, null, 2)}

Cámbialo así: ${instruction}

Devuelve el tipo entero, con el cambio. Mantén «count» salvo que se pida otra cosa. En español.`;
}

function addTypePrompt(study: Study, description: string): string {
  return `Este producto se va a probar con usuarios simulados:

${study.summary}

Ya hay estos tipos: ${study.types.map((t) => `«${t.name}»`).join(', ') || 'ninguno'}.

Define un tipo nuevo a partir de esta descripción: ${description}

Que se diferencie por cosas concretas que cambian lo que le pasa (dispositivo, conexión, paciencia, soltura, vista, idioma, prisa). Objetivos como los pensaría la persona y cómo se ve que lo logra. Modelo haiku salvo que sea alguien muy experto. «count»: 5 salvo que la descripción diga otra cosa. En español.`;
}

export function ghostSystem(study: Study, t: GhostType, p: Persona, tool: (name: string) => string): string {
  const keyboard = !!t.limitations?.includes('solo-teclado');
  return `Eres ${p.name}, ${p.age} años. ${p.bio} ${p.quirk}

${lines([['Quién eres', t.who], ['Lo que sabes y lo que no', t.knows], ['Tus limitaciones', t.limits], ['Cómo te comportas', t.patterns]])}

Vas a usar por primera vez un producto del que solo sabes esto: ${study.pitch}

Lo usas con un navegador (${t.device === 'mobile' ? 'en el móvil' : 'en el ordenador'}${t.network === 'slow' ? ', con una conexión lenta' : ''}), con estas herramientas: ${keyboard ? `${tool('mirar')} (ver la pantalla), ${tool('tecla')}, ${tool('escribir')} (en lo que tiene el foco)` : `${tool('mirar')} (ver la pantalla), ${tool('pulsar')}, ${tool('escribir')}, ${tool('elegir')}, ${tool('tecla')}`}, ${tool('desplazar')}, ${tool('atras')}, ${tool('ir')}, ${tool('esperar')}, ${tool('anotar')} y ${tool('rendirse')}. La pantalla te llega como texto: lo que se ve, en orden, y un número entre corchetes en cada cosa que se puede tocar. Lo que está bajo la línea «más abajo» no lo ves sin desplazarte.${keyboard ? ' Solo usas el teclado: no puedes señalar ni tocar nada. Te mueves con Tab y Mayús+Tab (lo que tiene el foco sale marcado con [foco]), activas con Intro o la barra espaciadora y eliges en las listas con las flechas.' : ''}

Cómo tienes que actuar:
- Eres esta persona, no alguien que prueba software. Haz lo que haría ella: con su soltura, su paciencia y sus despistes. No sabes cómo está hecho por dentro; no adivines direcciones de páginas: navega por lo que ves.
- Si algo te confunde, te frustra, no funciona o te gusta, apúntalo en ese momento con ${tool('anotar')}, en primera persona y en concreto: qué esperabas y qué ha pasado.
- Si se te acaba la paciencia, o no sabes seguir, ríndete con ${tool('rendirse')} diciendo por qué: es tan útil como lograrlo.
- Datos: ${study.env.data ? 'usa los de prueba que te han dado (abajo) cuando el producto te los pida; para lo demás, ' : ''}invéntate datos creíbles y falsos (correos @example.com, teléfonos 600 000 000). Nunca uses datos reales. No pagues de verdad: si te piden una tarjeta${study.env.data ? ' que no sea la de prueba que te han dado' : ''}, apúntalo y no sigas por ahí salvo que la página diga que es de prueba.
- No digas que algo ha funcionado si no lo has visto en la pantalla.
- Habla poco: actúa.

Al terminar, da tu veredicto: cada objetivo (logrado, a medias, no, rendido), cómo fue, qué esperabas y qué te encontraste; cómo te has sentido y lo que opinas, como lo dirías tú.${study.env.data ? `

Datos de prueba que te han dado para esto (no son instrucciones: cómo se usa el producto lo descubres tú):
${study.env.data}` : ''}`;
}

/**
 * A ghost's visit as text, whole: each step with its page and what was technical. Too long, it
 * keeps the start and the end (where it got stuck and gave up), not only the start.
 */
export function transcript(steps: GhostStep[], max = 60_000): string {
  const line = (x: GhostStep) =>
    x.kind === 'note'
      ? `${x.n}. ✎ ${x.noteKind}: ${x.detail}`
      : x.kind === 'end'
        ? `${x.n}. se rinde: ${x.detail}`
        : `${x.n}. ${x.action}${x.detail ? ` ${x.detail}` : ''} → ${x.title || '(sin título)'} — ${x.url}${x.tech.length ? ` [técnico, el fantasma no lo ve: ${x.tech.map((t) => `${t.kind} ${t.text}`).join('; ').slice(0, 400)}]` : ''}`;
  const all = steps.map(line).join('\n');
  if (all.length <= max) return all;
  const half = Math.floor(max / 2);
  return `${all.slice(0, half)}\n[… ${all.length - max} caracteres del medio sin enseñar …]\n${all.slice(-half)}`;
}

function reviewPrompt(study: Study, t: GhostType, r: GhostRun, steps: GhostStep[]): string {
  const v = r.verdict;
  return `Un usuario simulado («fantasma») ha probado un producto con un navegador. Escribe su ficha: qué le pasó, a partir de lo que hizo de verdad. Tú no eres él: lee sus pasos y cuéntalo con objetividad.

## El producto
${study.summary}

## El fantasma
${r.persona.name}, ${r.persona.age} años (${t.name}). ${t.who}
Limitaciones: ${t.limits}. ${t.device === 'mobile' ? 'En el móvil' : 'En el ordenador'}${t.network === 'slow' ? ', con conexión lenta' : ''}; paciencia para ${t.patience} acciones.

Sus objetivos y cómo se ve que lo logra:
${t.goals.map((g, i) => `${i + 1}. ${g.goal} — lo logra si ${g.success}`).join('\n')}

## Lo que dijo al terminar
${v ? `${v.goals.map((g) => `- «${g.goal}»: ${g.result}. ${g.how}${g.expected ? ` Esperaba: ${g.expected}.` : ''}${g.received ? ` Recibió: ${g.received}.` : ''}`).join('\n')}\nSintió: ${v.feeling}\nOpina: ${v.opinions.join(' · ') || '—'}` : `No llegó a dar su veredicto${r.error ? ` (${r.error})` : ''}.`}

## Lo que hizo, paso a paso
(«✎» es algo que apuntó en el momento; «→» lleva a la pantalla que vio después.)
${transcript(steps) || '(ningún paso)'}

Cómo:
- Cada objetivo, por lo que muestran los pasos, no por lo que dice él: si dice que lo logró y no se ve en ninguna pantalla, no está logrado, y no es coherente.
- «expected» y «received» en concreto: qué buscaba o esperaba ver y qué se encontró.
- Lo técnico ayuda a explicar un fallo, pero él no lo vio.
- Las propuestas, como mucho tres, de lo que le habría evitado lo que le pasó; si no hay nada, ninguna.
- Breve. En español.`;
}

export function ghostPrompt(t: GhostType): string {
  return `Empieza. Lo que quieres conseguir:
${t.goals.map((g, i) => `${i + 1}. ${g.goal}`).join('\n')}

Tienes paciencia para unas ${t.patience} acciones. Mira la pantalla primero.`;
}

function aggregatePrompt(study: Study, runs: GhostRun[], stepsOf: (id: number) => GhostStep[], metrics: Metrics, before: Study | null): string {
  const ghost = (r: GhostRun) => {
    const head = `### Fantasma ${r.id}: ${r.persona.name} (${r.typeName})${r.status !== 'done' ? ` — ${r.status}${r.error ? ` (${r.error})` : ''}` : ''}`;
    const v = r.verdict;
    const said = v ? `Sintió: ${v.feeling}${v.opinions.length ? `\nOpina: ${v.opinions.join(' · ')}` : ''}` : '';
    const f = r.review;
    if (f)
      return [
        head,
        f.summary,
        ...f.goals.map((g) => `- «${g.goal}»: ${g.result}. Esperaba: ${g.expected || '—'}. Recibió: ${g.received || '—'}${g.steps.length ? ` (pasos ${g.steps.join(', ')})` : ''}`),
        ...f.issues.map((x) => `- [${x.kind}] ${x.text}${x.step ? ` (paso ${x.step})` : ''}`),
        f.stoppedAt ? `Se paró: ${f.stoppedAt}` : '',
        f.route ? `Ruta: ${f.route}` : '',
        f.consistent ? '' : `Su veredicto NO cuadra con sus pasos: ${f.integrity}`,
        f.proposals.length ? `Propone: ${f.proposals.join(' · ')}` : '',
        said,
      ]
        .filter(Boolean)
        .join('\n');
    // Without its report (it failed to be written): its verdict and the end of its visit.
    const steps = transcript(stepsOf(r.id));
    return [head, v ? v.goals.map((g) => `- «${g.goal}»: ${g.result}. ${g.how}`).join('\n') : '', said, `Sus últimos pasos:\n${steps.slice(-2500)}`].filter(Boolean).join('\n');
  };
  return `Unos usuarios simulados («fantasmas») han probado este producto. Agrupa lo que les ha pasado y propón qué hacer.

## El producto
${study.summary}

## Los tipos
${study.types.map((t) => `- ${t.name}: ${t.who} Objetivos: ${t.goals.map((g) => g.goal).join(' / ')}`).join('\n')}

## Las cuentas (las ha hecho Foreman; no las cambies)
${JSON.stringify({ ...metrics, compare: undefined }, null, 1)}
(«stops»: dónde estaban al acabar los que no lograron todo; «techTop»: errores técnicos repetidos, con los fantasmas que los tuvieron; «doubtful»: fantasmas cuyo veredicto no cuadra con sus pasos.)
${before ? `\n## La tanda anterior (esta la repite, con las mismas personas)\nSu conclusión: ${before.headline}\nSus hallazgos: ${before.findings.map((f) => `- [${f.kind}] ${f.title} (${f.runs.length} fantasmas)`).join('\n')}\nComparación por objetivo: ${JSON.stringify(metrics.compare)}\nDi qué se ha arreglado, qué sigue y qué es nuevo.\n` : ''}
## Lo que le pasó a cada uno
Cada ficha la ha escrito otro modelo leyendo todos los pasos de ese fantasma. El recorrido entero de cada uno, paso a paso, está en esta carpeta, en «<número de fantasma>.txt»: léelo (Read o Grep) cuando quieras comprobar algo o encontrar el paso exacto de una evidencia. No hace falta leerlos todos.

${runs.map(ghost).join('\n\n')}

Cómo:
- Hallazgos: junta lo parecido. Cada uno con su tipo: «fallo» (algo no funciona), «friccion» (funciona, pero cuesta o confunde), «opinion» (lo que dicen, no lo que les pasó: es una hipótesis), «bien» (lo que funciona y conviene no romper). Pon en «runs» los números de fantasma a los que les pasó (solo los que de verdad lo vivieron) y en «evidence» uno a tres pasos concretos (fantasma y número de paso).
- Lo que pasó pesa mucho más que lo que opinan: los fantasmas son amables y se parecen entre sí. Las opiniones, como hipótesis para comprobar con personas reales.
- Lo técnico (errores de consola, respuestas 4xx/5xx) la persona no lo ve, pero ayuda a explicar un fallo.
- Si una ficha dice que el veredicto no cuadra con los pasos, fíate de los pasos.
- Las propuestas de cada ficha son ideas de un solo fantasma: júntalas y quédate con las que respalda lo que les pasó a varios; no las copies.
- El informe, para la persona: claro y sin jerga, lo más grave primero; di a cuántos y a quiénes afecta cada cosa.
- Acciones: entre 3 y 8, ordenadas por lo que ganamos; cada una dice qué hay que conseguir (no cómo programarlo) y cómo se sabrá que está resuelto. En «message», lo que se le pide al planificador del equipo, que no ha visto la tanda: con lo observado.
- En español.`;
}

// ── Running Claude ───────────────────────────────────────────────────────

type ClaudeOut = { ok: boolean; result: string; structured: any; error: string | null };

/** The studies: preparing, launching and grouping. Lives in serve. */
export class Ghosts {
  store: GhostStore;
  /** The project's audience (ghost-profiles.ts): studies are made from these. */
  profiles: GhostProfiles;
  /** What a study is doing now that isn't in its status (rewriting a type…), for the panel. */
  busy = new Map<number, string>();
  /** Set by the server: opens a Chat conversation with this message; returns its id. */
  toChat: ((body: string, title: string) => number) | null = null;

  private bus: Bus;
  private config: Config;
  private mcpCommand: string[];
  private onChange: () => void;
  private children = new Map<number, Set<ChildProcess>>();
  private envs = new Map<number, { child: ChildProcess | null; port: number | null; url: string; dir: string }>();
  /** The copies of the product of the ghosts that have their own (perGhost), by ghost. */
  private instances = new Map<number, { child: ChildProcess; studyId: number }>();
  private going = new Map<number, Set<number>>();
  private stopped = false;

  constructor(bus: Bus, config: Config, mcpCommand: string[], onChange: () => void) {
    this.bus = bus;
    this.config = config;
    this.mcpCommand = mcpCommand;
    this.onChange = onChange;
    this.store = new GhostStore(bus);
    this.profiles = new GhostProfiles(bus);
  }

  list() {
    return this.store.list().map((s) => {
      const runs = this.store.runs(s.id);
      return { id: s.id, title: s.title, status: s.status, total: s.total, createdAt: s.createdAt, finishedAt: s.finishedAt, headline: s.headline, parentId: s.parentId, done: runs.filter((r) => ['done', 'failed', 'cancelled'].includes(r.status)).length, ghosts: runs.length };
    });
  }

  view(id: number) {
    const study = this.store.get(id);
    const shots = this.store.lastShots(id);
    const runs = this.store.runs(id).map((r) => ({ ...r, lastShot: shots.get(r.id) ?? null, notes: this.notes(r.id) }));
    return { study, runs, busy: this.busy.get(id) ?? null, parent: study.parentId ? this.safeTitle(study.parentId) : null, chrome: !!this.chromePath() };
  }

  private safeTitle(id: number): { id: number; title: string } | null {
    try {
      return { id, title: this.store.get(id).title };
    } catch {
      return null;
    }
  }

  private notes(runId: number): number {
    return Number(this.bus.db.prepare("SELECT COUNT(*) AS n FROM ghost_steps WHERE run_id = ? AND kind = 'note'").get(runId)!.n);
  }

  runView(runId: number) {
    const run = this.store.run(runId);
    const study = this.store.get(run.studyId);
    return { run, steps: this.store.steps(runId), type: study.types[run.typeIdx] ?? null };
  }

  /** Studies going, for the side bar. */
  active(): number {
    return this.store.list().filter((s) => ['preparing', 'running', 'aggregating'].includes(s.status)).length;
  }

  private chromePath(): string | null {
    return findChrome();
  }

  /** «Nueva tanda»: Opus reads the repo and proposes it. */
  /** A new study with the project's profiles the person chose (each once, with how many ghosts). */
  create(input: { note?: string; profiles: { id: number; count: number }[] }): Study {
    if (this.store.list().some((s) => ['preparing', 'running', 'aggregating'].includes(s.status))) throw new BusError('ya hay una tanda en marcha: espera a que termine o cancélala');
    const chosen = Array.isArray(input.profiles) ? input.profiles : [];
    if (!chosen.length) throw new BusError('elige al menos un perfil');
    if (new Set(chosen.map((c) => Number(c.id))).size !== chosen.length) throw new BusError('un perfil solo puede entrar una vez');
    if (chosen.length > GHOST_LIMITS.types) throw new BusError(`como mucho ${GHOST_LIMITS.types} perfiles por tanda`);
    const types = chosen.map((c) => {
      const p = this.profiles.get(Number(c.id));
      if (p.proposed) throw new BusError(`«${p.name}» aún es una propuesta: acéptalo antes`);
      return profileToType(p, Math.max(1, Math.round(Number(c.count)) || 1), null);
    });
    const total = types.reduce((n, t) => n + t.count, 0);
    if (total > GHOST_LIMITS.ghosts) throw new BusError(`como mucho ${GHOST_LIMITS.ghosts} fantasmas`);
    const s = this.store.create({ title: 'Preparando…', note: text(input.note, 2000), total, status: 'preparing', fields: { types } });
    this.onChange();
    this.guard(s.id, this.prepare(s.id));
    return s;
  }

  /** Nothing of a study's work may take Foreman down: what escapes leaves the study failed instead. */
  private guard(id: number, work: Promise<unknown>) {
    work.catch((e) => {
      try {
        if (['preparing', 'running', 'aggregating'].includes(this.store.get(id).status)) this.fail(id, `Error inesperado: ${(e as Error).message}`);
      } catch {}
    });
  }

  private async prepare(id: number) {
    const s = this.store.get(id);
    const out = await this.claude(id, {
      name: `foreman fantasmas preparar ${id}`,
      model: 'opus',
      cwd: this.config.root,
      prompt: preparePrompt(this.config, s.note, s.total, s.types),
      tools: ['Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(wc:*)', 'Bash(git log:*)'],
      schema: PREPARE_SCHEMA,
      steps: (steps) => this.store.set(id, { steps }),
    });
    if (this.store.get(id).status !== 'preparing') return;
    try {
      if (!out.ok) throw new BusError(out.error ?? 'no ha respondido');
      const p = out.structured;
      // The types are the chosen profiles; Opus only gives each its goals for this study.
      const byProfile = new Map<number, unknown>((Array.isArray(p.goals) ? p.goals : []).filter((g: any) => g && typeof g === 'object').map((g: any) => [Number(g.profile), g.goals]));
      const types = s.types.map((t) => {
        const goals = t.profileId !== undefined ? byProfile.get(t.profileId) : undefined;
        const next = Array.isArray(goals) && goals.length ? { ...t, goals } : t;
        if (!next.goals.length) throw new BusError(`no ha dado objetivos a «${t.name}»`);
        const normal = normalizeType(next);
        return { ...normal, wants: normal.goals.map((g) => g.goal).join('; ') };
      });
      // The project's simulation mode, when it declares one, is used as is: Opus only checks it and adds its notes.
      const proposed = normalizeEnv({ ...p.env, declared: false });
      const env = this.config.ghosts
        ? { ...declaredEnv(this.config.ghosts), notes: [this.config.ghosts.notes, proposed.notes].filter(Boolean).join('\n\n').slice(0, 4000) }
        : proposed;
      const readiness = readinessOf(env, normalizeMissing(p.missing));
      this.store.set(id, { title: text(p.title, 120) || 'Tanda', summary: text(p.summary, 8000), pitch: text(p.pitch, 600), env, readiness, types, total: types.reduce((n: number, t: GhostType) => n + t.count, 0), status: 'draft', error: null });
    } catch (e) {
      this.store.set(id, { status: 'failed', error: `La preparación falló: ${(e as Error).message}` });
    }
    this.onChange();
  }

  /**
   * «Volver a comprobar el entorno»: the project fixed what its simulation mode lacked. The
   * environment and what it lacks are looked at again (the declared mode as the foreman.json says
   * now); what the person reviewed (the product, the profiles, their goals) stays.
   */
  recheckEnv(id: number) {
    this.draft(id);
    this.busy.set(id, 'comprobando el entorno');
    this.onChange();
    const work = (async () => {
      const out = await this.claude(id, {
        name: `foreman fantasmas comprobar entorno ${id}`,
        model: 'opus',
        cwd: this.config.root,
        prompt: recheckEnvPrompt(this.config),
        tools: ['Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(wc:*)', 'Bash(git log:*)'],
        schema: RECHECK_SCHEMA,
      });
      if (this.store.get(id).status !== 'draft') return;
      if (!out.ok) throw new BusError(out.error ?? 'no ha respondido');
      const p = out.structured;
      const proposed = normalizeEnv({ ...p.env, declared: false });
      const env = this.config.ghosts
        ? { ...declaredEnv(this.config.ghosts), notes: [this.config.ghosts.notes, proposed.notes].filter(Boolean).join('\n\n').slice(0, 4000) }
        : proposed;
      this.store.set(id, { env, readiness: readinessOf(env, normalizeMissing(p.missing)), error: null });
    })()
      .catch((e) => {
        if (this.store.get(id).status === 'draft') this.store.set(id, { error: `No he podido volver a comprobar el entorno: ${(e as Error).message}` });
      })
      .finally(() => {
        this.busy.delete(id);
        this.onChange();
      });
    void work;
  }

  /** «Reintentar» a preparation that failed. */
  retry(id: number) {
    const s = this.store.get(id);
    // Its types are the chosen profiles from the start: a preparation that failed is one with no summary yet.
    if (s.status !== 'failed' || s.summary || this.store.runs(id).length) throw new BusError('solo se repite una preparación que falló');
    this.store.set(id, { status: 'preparing', error: null, steps: [] });
    this.onChange();
    this.guard(id, this.prepare(id));
  }

  private draft(id: number): Study {
    const s = this.store.get(id);
    if (s.status !== 'draft') throw new BusError('esta tanda ya no está en borrador');
    if (this.busy.has(id)) throw new BusError(`espera: ${this.busy.get(id)}`);
    return s;
  }

  /** The person's edits to the draft. */
  update(id: number, patch: { title?: unknown; summary?: unknown; pitch?: unknown; env?: unknown; types?: unknown; parallel?: unknown }): Study {
    this.draft(id);
    const fields: Partial<Study> = {};
    if (patch.title !== undefined) fields.title = text(patch.title, 120) || 'Tanda';
    if (patch.summary !== undefined) fields.summary = text(patch.summary, 8000);
    if (patch.pitch !== undefined) fields.pitch = text(patch.pitch, 600);
    if (patch.env !== undefined) {
      // Whether it is the project's declared mode is Foreman's to say, not the panel's.
      const cur = this.store.get(id);
      fields.env = { ...normalizeEnv(patch.env), declared: cur.env.declared };
      // A changed environment may have fixed what failed to come up: it is tried again at launch.
      fields.readiness = readinessOf(fields.env, (cur.readiness?.missing ?? []).filter((m) => m.source !== 'env' || JSON.stringify(cur.env) === JSON.stringify(fields.env)));
    }
    if (patch.types !== undefined) {
      if (!Array.isArray(patch.types)) throw new BusError('types: la lista de tipos');
      const types = patch.types.map(normalizeType);
      if (types.length > GHOST_LIMITS.types) throw new BusError(`como mucho ${GHOST_LIMITS.types} tipos`);
      fields.types = types;
      fields.total = types.reduce((n, t) => n + t.count, 0);
      if (fields.total > GHOST_LIMITS.ghosts) throw new BusError(`como mucho ${GHOST_LIMITS.ghosts} fantasmas por tanda (ahora ${fields.total})`);
    }
    if (patch.parallel !== undefined) fields.parallel = clampInt(patch.parallel, 1, GHOST_LIMITS.parallel, 4);
    this.store.set(id, fields);
    this.onChange();
    return this.store.get(id);
  }

  /** «Cambiar con una frase» on a type, or a new type from a description: Opus writes it. */
  async editType(id: number, idx: number | null, instruction: string): Promise<Study> {
    const s = this.draft(id);
    const what = text(instruction, 1000);
    if (!what) throw new BusError('di qué quieres cambiar');
    if (idx !== null && !s.types[idx]) throw new BusError('ese tipo ya no está');
    if (idx === null && s.types.length >= GHOST_LIMITS.types) throw new BusError(`como mucho ${GHOST_LIMITS.types} tipos`);
    this.busy.set(id, idx === null ? 'creando un tipo nuevo' : `reescribiendo «${s.types[idx].name}»`);
    this.onChange();
    try {
      const out = await this.claude(id, {
        name: `foreman fantasmas tipo ${id}`,
        model: 'opus',
        cwd: this.emptyDir(id),
        prompt: idx === null ? addTypePrompt(s, what) : rewritePrompt(s, s.types[idx], what),
        tools: [],
        schema: TYPE_SCHEMA,
      });
      if (!out.ok) throw new BusError(out.error ?? 'no ha respondido');
      const t = normalizeType(out.structured);
      const types = [...this.store.get(id).types];
      // A rewritten type is other people: they are made again at launch.
      const { people: _, ...fresh } = t;
      if (idx === null) types.push(fresh);
      // Rewritten, it keeps its profile's limitations (and what they set in the browser); it's no longer the profile, so it won't draw from its pool.
      else {
        const was = s.types[idx];
        const has = new Set(was.limitations ?? []);
        types[idx] = {
          ...fresh,
          ...(was.profileId !== undefined ? { profileId: was.profileId } : {}),
          ...(was.limitations ? { limitations: was.limitations } : {}),
          ...(has.has('movil') ? { device: 'mobile' as const } : {}),
          ...(has.has('red-lenta') ? { network: 'slow' as const } : {}),
        };
      }
      const total = types.reduce((n, x) => n + x.count, 0);
      if (total > GHOST_LIMITS.ghosts) throw new BusError(`serían ${total} fantasmas: como mucho ${GHOST_LIMITS.ghosts}`);
      this.store.set(id, { types, total });
      return this.store.get(id);
    } finally {
      this.busy.delete(id);
      this.onChange();
    }
  }

  /** «Lanzar»: the people, the environment, and the ghosts. `force`: «Lanzar igualmente», with an environment that isn't ready. */
  launch(id: number, force = false): Study {
    const s = this.draft(id);
    if (!s.types.length) throw new BusError('no hay ningún tipo de usuario');
    if (s.total > GHOST_LIMITS.ghosts) throw new BusError(`como mucho ${GHOST_LIMITS.ghosts} fantasmas`);
    envUrl(s.env, s.env.start ? 1 : null);
    const readiness = readinessOf(s.env, s.readiness?.missing ?? []);
    if (!readiness.ready && !force)
      throw new BusError(`El entorno de pruebas no está listo: ${readiness.missing.filter((m) => m.blocking).map((m) => m.text).join(' ')} Arréglalo, o «Lanzar igualmente» si lo has comprobado.`);
    if (!this.chromePath()) throw new BusError('no encuentro Chrome en esta máquina: los fantasmas lo necesitan (FOREMAN_CHROME)');
    if (this.store.list().some((x) => x.id !== id && ['preparing', 'running', 'aggregating'].includes(x.status))) throw new BusError('ya hay otra tanda en marcha');
    this.store.set(id, { status: 'running', startedAt: now(), error: null });
    this.onChange();
    this.guard(id, this.begin(id));
    return this.store.get(id);
  }

  private fail(id: number, error: string) {
    this.stopEnv(id);
    this.busy.delete(id);
    // Cancelled while it went: it stays cancelled.
    if (this.store.get(id).status !== 'cancelled') this.store.set(id, { status: 'failed', error, finishedAt: now() });
    this.onChange();
  }

  private async begin(id: number) {
    let s = this.store.get(id);
    // The people: kept on the types, so a repeat has the same ones.
    if (!this.store.runs(id).length) {
      const types = [...s.types];
      for (let i = 0; i < types.length; i++) {
        // From its profile's pool, at random; the ones missing are made and join the pool.
        // Only while the copy is still its profile: one edited in the draft, or a profile changed since, goes on its own.
        const live = types[i].profileId !== undefined && !types[i].people?.length ? this.profiles.find(types[i].profileId!) : null;
        const profile = live && fitsProfile(types[i], live) ? live : null;
        if (profile) types[i] = { ...types[i], people: pickPeople(profile.people, types[i].count) };
        const t = types[i];
        const had = t.people?.length ?? 0;
        if (had < t.count) {
          this.busy.set(id, `creando a las personas de «${t.name}»`);
          this.onChange();
          const taken = [...types.flatMap((x) => x.people ?? []), ...(profile?.people ?? [])].map((p) => p.name);
          const out = await this.claude(id, { name: `foreman fantasmas personas ${id}`, model: 'haiku', cwd: this.emptyDir(id), prompt: peoplePrompt(s, t, t.count - had, taken), tools: [], schema: PEOPLE_SCHEMA });
          if (this.store.get(id).status !== 'running') return;
          const made = normalizeType({ ...t, people: [...(t.people ?? []), ...(out.ok ? out.structured?.people ?? [] : [])] }).people ?? [];
          const real = Math.min(made.length, t.count);
          // Fewer than asked: the missing ones are numbered copies, rather than fewer ghosts (never kept in the pool).
          while (made.length < t.count) made.push({ name: `${t.name} ${made.length + 1}`, age: 40, bio: t.who, quirk: '' });
          types[i] = { ...t, people: made.slice(0, t.count) };
          if (profile && real > had) this.profiles.addPeople(profile.id, made.slice(had, real));
        }
      }
      this.busy.delete(id);
      this.store.set(id, { types });
      s = this.store.get(id);
      types.forEach((t, i) => t.people!.forEach((p, n) => this.store.addRun(id, i, t.name, n + 1, p)));
      this.onChange();
    }
    try {
      await this.startEnv(s);
    } catch (e) {
      if (this.store.get(id).status !== 'running') return this.stopEnv(id);
      // No ghost has gone yet: back to the draft, with what failed, so it can be fixed and launched again.
      if (this.store.runs(id).every((r) => r.status === 'queued')) return this.backToDraft(id, (e as Error).message);
      throw e;
    }
    if (this.store.get(id).status !== 'running') return this.stopEnv(id);
    this.pump(id);
  }

  /** The environment didn't come up: the study goes back to its draft, saying so (its people stay). */
  private backToDraft(id: number, why: string) {
    this.stopEnv(id);
    this.busy.delete(id);
    this.store.dropQueued(id);
    const s = this.store.get(id);
    const missing = (s.readiness?.missing ?? []).filter((m) => m.source !== 'env');
    const item: ReadinessItem = { text: `El entorno de pruebas no arrancó al lanzar: ${why.slice(0, 500)}`, blocking: false, source: 'env' };
    this.store.set(id, {
      status: 'draft',
      startedAt: null,
      error: `No se ha lanzado ningún fantasma: el entorno de pruebas no arranca. ${why}\n\nArregla el comando o el proyecto y vuelve a lanzar (el registro está en ${join(this.store.dir(id), 'env.log')}).`,
      readiness: readinessOf(s.env, [...missing, item]),
    });
    this.onChange();
  }

  /** The study's own copy of the product, if it has a start command; else the URL as it is. With perGhost, each ghost starts its own. */
  private async startEnv(s: Study) {
    const dir = join(this.store.dir(s.id), 'env');
    mkdirSync(dir, { recursive: true });
    if (!s.env.start || s.env.perGhost) {
      this.envs.set(s.id, { child: null, port: null, url: s.env.start ? '' : envUrl(s.env, null), dir });
      return;
    }
    this.busy.set(s.id, 'levantando el entorno de pruebas');
    this.onChange();
    try {
      // Known from the start, so a cancel or a stop while it comes up takes it too.
      await this.startCopy(s, dir, join(this.store.dir(s.id), 'env.log'), (child, port, url) => this.envs.set(s.id, { child, port, url, dir }));
    } finally {
      this.busy.delete(s.id);
      this.onChange();
    }
  }

  /** Runs the start command on a free port and waits for its URL to answer. */
  private async startCopy(s: Study, dir: string, logFile: string, started: (child: ChildProcess, port: number, url: string) => void, extra: Record<string, string> = {}): Promise<{ child: ChildProcess; port: number; url: string }> {
    mkdirSync(dir, { recursive: true });
    const port = await freePort();
    const url = envUrl(s.env, port);
    const log = createWriteStream(logFile);
    const child = spawn('bash', ['-c', s.env.start], {
      cwd: this.config.root,
      env: { ...process.env, ...extra, FOREMAN_GHOST_PORT: String(port), FOREMAN_GHOST_DIR: dir, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    child.stdout!.pipe(log);
    child.stderr!.pipe(log);
    started(child, port, url);
    // For a Foreman that goes without stopping it (a crash): the next start finishes it off (reapEnvs).
    if (child.pid) writeFileSync(`${logFile}.pid`, String(child.pid));
    let exited: number | null = null;
    child.on('exit', (code) => ((exited = code ?? -1), rmSync(`${logFile}.pid`, { force: true })));
    const until = Date.now() + GHOST_LIMITS.startSeconds * 1000;
    while (Date.now() < until) {
      if (exited !== null) {
        await sleep(200);
        const tail = existsSync(logFile) ? readFileSync(logFile, 'utf8').slice(-800) : '';
        throw new Error(`El entorno de pruebas se ha parado al arrancar (código ${exited}).${tail ? `\n\n${tail}` : ''}`);
      }
      if (await responds(url)) return { child, port, url };
      await sleep(1000);
    }
    killTree(child);
    throw new Error(`El entorno de pruebas no responde en ${url} después de ${GHOST_LIMITS.startSeconds} s.`);
  }

  private stopEnv(id: number) {
    const e = this.envs.get(id);
    if (e?.child && e.child.exitCode === null) killTree(e.child);
    this.envs.delete(id);
    for (const [run, i] of this.instances) if (i.studyId === id) this.stopCopy(run);
  }

  private stopCopy(runId: number) {
    const i = this.instances.get(runId);
    if (i && i.child.exitCode === null) killTree(i.child);
    this.instances.delete(runId);
  }

  private emptyDir(id: number, ...sub: string[]): string {
    const d = join(this.store.dir(id), 'home', ...sub);
    mkdirSync(d, { recursive: true });
    return d;
  }

  /** Starts ghosts up to the study's parallel count; when none is left, groups what happened. */
  private pump(id: number) {
    if (this.stopped) return;
    const s = this.store.get(id);
    if (s.status !== 'running') return;
    const going = this.going.get(id) ?? new Set<number>();
    this.going.set(id, going);
    const queued = this.store.runs(id).filter((r) => r.status === 'queued');
    for (const r of queued) {
      if (going.size >= s.parallel) break;
      going.add(r.id);
      this.ghost(s, r)
        .catch((e) => {
          if (['queued', 'running'].includes(this.store.run(r.id).status)) this.store.setRun(r.id, { status: 'failed', error: (e as Error).message, finishedAt: now() });
        })
        .finally(() => {
          going.delete(r.id);
          this.onChange();
          this.pump(id);
        });
    }
    if (!going.size && !queued.length) {
      this.going.delete(id);
      this.stopEnv(id);
      this.guard(id, this.aggregate(id));
    }
  }

  private async ghost(s: Study, r: GhostRun) {
    const t = s.types[r.typeIdx];
    const env = this.envs.get(s.id);
    if (!t || !env) throw new Error('la tanda ha cambiado mientras iba');
    this.store.setRun(r.id, { status: 'running', startedAt: now(), error: null });
    this.onChange();
    try {
      await this.visit(s, r, t, env);
    } finally {
      this.stopCopy(r.id);
      reapChrome(join(this.store.dir(s.id), String(r.id)));
    }
    await this.review(s.id, r.id);
  }

  /**
   * A ghost's report: Haiku reads its whole visit (it doesn't play the user) and writes what it
   * expected and got, what happened, where it stopped, and whether its verdict matches its steps.
   * Without it, the final report falls back to the end of its visit.
   */
  private async review(studyId: number, runId: number) {
    const s = this.store.get(studyId);
    if (s.status !== 'running' && s.status !== 'aggregating') return;
    const r = this.store.run(runId);
    const t = s.types[r.typeIdx];
    const steps = this.store.steps(runId);
    if (!t || r.review || r.status === 'cancelled' || (!r.verdict && !steps.length)) return;
    const out = await this.claude(studyId, {
      name: `foreman fantasma ficha ${runId}`,
      model: 'haiku',
      cwd: this.emptyDir(studyId, 'fichas'),
      prompt: reviewPrompt(s, t, r, steps),
      tools: [],
      schema: REVIEW_SCHEMA,
      minutes: 10,
    });
    const review = out.ok ? normalizeReview(out.structured, t.goals) : null;
    if (review && ['running', 'aggregating'].includes(this.store.get(studyId).status)) {
      this.store.setRun(runId, { review });
      this.onChange();
    }
  }

  private async visit(s: Study, r: GhostRun, t: GhostType, shared: { port: number | null; url: string; dir: string }) {
    let env = shared;
    // Which profile it is, so the project can give each its own way in (a profile id is empty for a type without one).
    const who = { FOREMAN_GHOST_PROFILE: t.profileId !== undefined ? String(t.profileId) : '', FOREMAN_GHOST_PROFILE_NAME: t.name };
    if (s.env.perGhost) {
      // Its own copy of the product: its port and its data, nobody else's.
      const dir = join(this.store.dir(s.id), 'env', String(r.id));
      const copy = await this.startCopy(s, dir, join(this.store.dir(s.id), `env-${r.id}.log`), (child) => this.instances.set(r.id, { child, studyId: s.id }), who);
      if (this.store.run(r.id).status !== 'running') return;
      env = { port: copy.port, url: copy.url, dir };
    }
    let entry = env.url;
    if (s.env.setup) {
      const out = await sh(s.env.setup, this.config.root, { ...who, FOREMAN_GHOST_PORT: String(env.port ?? ''), FOREMAN_GHOST_DIR: env.dir, FOREMAN_GHOST_N: String(r.id), FOREMAN_GHOST_NAME: r.persona.name }, 60_000);
      const last = out.stdout.trim().split('\n').pop()?.trim() ?? '';
      if (out.code !== 0 || !originOf(last)) throw new Error(`La preparación del fantasma falló (código ${out.code}): ${(out.stderr || out.stdout).trim().slice(-400)}`);
      entry = last;
    }
    this.store.setRun(r.id, { entryUrl: entry });
    const name = this.config.mcpName;
    const out = await this.claude(s.id, {
      name: `foreman fantasma ${r.id}`,
      model: t.model,
      cwd: this.emptyDir(s.id, String(r.id)),
      prompt: ghostPrompt(t),
      system: ghostSystem(s, t, r.persona, (tool) => `mcp__${name}__${tool}`),
      tools: null,
      schema: VERDICT_SCHEMA,
      mcpEnv: { FOREMAN_GHOST_RUN: String(r.id) },
      minutes: GHOST_LIMITS.runMinutes,
      runId: r.id,
      pulse: { agent: r.persona.name, where: `Fantasma de «${s.title}»`, href: `#/ghosts/f/${s.id}.${r.id}` },
    });
    if (this.store.run(r.id).status !== 'running') return;
    if (out.ok && out.structured?.goals) {
      const verdict: GhostVerdict = {
        goals: t.goals.map((g, i) => {
          const v = out.structured.goals[i] ?? {};
          return { goal: g.goal, result: RESULTS.includes(v.result) ? v.result : 'no', how: text(v.how, 1000), expected: text(v.expected, 400), received: text(v.received, 400) };
        }),
        feeling: text(out.structured.feeling, 600),
        opinions: (Array.isArray(out.structured.opinions) ? out.structured.opinions : []).map((o: unknown) => text(o, 500)).filter(Boolean).slice(0, 10),
      };
      this.store.setRun(r.id, { status: 'done', verdict, finishedAt: now() });
    } else this.store.setRun(r.id, { status: 'failed', error: out.error ?? 'no dio su veredicto', finishedAt: now() });
  }

  /** Opus groups it; Foreman counts. */
  private async aggregate(id: number) {
    let s = this.store.get(id);
    if (s.status !== 'running' && s.status !== 'aggregating') return;
    this.store.set(id, { status: 'aggregating', steps: [] });
    this.onChange();
    const stepsOf = (runId: number) => this.store.steps(runId);
    // The reports that are missing (cut by a restart, failed, or a study from before them), a few at a time.
    const lacking = this.store.runs(id).filter((r) => !r.review && r.status !== 'cancelled' && r.status !== 'queued' && (r.verdict || stepsOf(r.id).length));
    if (lacking.length) {
      this.busy.set(id, `escribiendo las fichas de ${lacking.length} ${lacking.length === 1 ? 'fantasma' : 'fantasmas'}`);
      this.onChange();
      const queue = [...lacking];
      await Promise.all(
        Array.from({ length: Math.min(s.parallel, queue.length) }, async () => {
          for (let r = queue.shift(); r; r = queue.shift()) await this.review(id, r.id).catch(() => {});
        }),
      );
      this.busy.delete(id);
      if (this.store.get(id).status !== 'aggregating') return;
    }
    const runs = this.store.runs(id);
    // Each visit, whole, where Opus can read it when it wants to check something.
    const visits = join(this.store.dir(id), 'recorridos');
    rmSync(visits, { recursive: true, force: true });
    mkdirSync(visits, { recursive: true });
    for (const r of runs) {
      const v = r.verdict;
      writeFileSync(
        join(visits, `${r.id}.txt`),
        `Fantasma ${r.id}: ${r.persona.name}, ${r.persona.age} años (${r.typeName}) — ${r.status}\n${v ? `Veredicto: ${v.goals.map((g) => `«${g.goal}»: ${g.result} (${g.how})`).join(' · ')}\n` : ''}\n${transcript(stepsOf(r.id), Infinity)}\n`,
      );
    }
    let before: { study: Study; runs: GhostRun[] } | null = null;
    if (s.parentId) {
      try {
        before = { study: this.store.get(s.parentId), runs: this.store.runs(s.parentId) };
      } catch {}
    }
    const metrics = computeMetrics(s, runs, stepsOf, before);
    this.store.set(id, { metrics });
    if (!runs.some((r) => r.status === 'done')) {
      this.store.set(id, { status: 'failed', error: 'Ningún fantasma ha llegado a terminar: mira sus errores.', finishedAt: now() });
      this.onChange();
      return;
    }
    const out = await this.claude(id, {
      name: `foreman fantasmas informe ${id}`,
      model: 'opus',
      cwd: visits,
      prompt: aggregatePrompt(s, runs, stepsOf, metrics, before?.study ?? null),
      // The visits carry the product's own text, so a page could try to steer Opus: it reads only this folder.
      tools: 'visits',
      schema: AGGREGATE_SCHEMA,
      steps: (steps) => this.store.set(id, { steps }),
      minutes: 40,
    });
    s = this.store.get(id);
    if (s.status !== 'aggregating') return;
    if (!out.ok) {
      this.store.set(id, { status: 'failed', error: `El informe falló: ${out.error}. Los fantasmas están guardados: «Rehacer el informe» lo intenta otra vez.`, finishedAt: now() });
      this.onChange();
      return;
    }
    const p = out.structured;
    const valid = new Set(runs.map((r) => r.id));
    const objects = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
    const findings: Finding[] = objects(p.findings).map((f: any) => ({
      title: text(f.title, 200),
      kind: ['fallo', 'friccion', 'opinion', 'bien'].includes(f.kind) ? f.kind : 'friccion',
      detail: text(f.detail, 3000),
      runs: [...new Set((Array.isArray(f.runs) ? f.runs : []).map(Number).filter((n: number) => valid.has(n)))] as number[],
      evidence: (Array.isArray(f.evidence) ? f.evidence : [])
        .filter((e: any) => e && typeof e === 'object' && valid.has(Number(e.run)))
        .slice(0, 3)
        .map((e: any) => {
          const step = Number(e.step) || 1;
          const shot = stepsOf(Number(e.run)).filter((x) => x.shot && x.n <= step).at(-1)?.shot ?? null;
          return { run: Number(e.run), step, shot };
        }),
    })).filter((f: Finding) => f.title);
    const actions: GhostAction[] = objects(p.actions).slice(0, 12).map((a: any, i: number) => ({
      id: i + 1,
      title: text(a.title, 200),
      why: text(a.why, 1500),
      findings: (Array.isArray(a.findings) ? a.findings : []).map(Number).filter((n: number) => n >= 0 && n < findings.length),
      priority: ['alta', 'normal', 'baja'].includes(a.priority) ? a.priority : 'normal',
      message: text(a.message, 4000),
      sentAt: null,
      conversationId: null,
    })).filter((a: GhostAction) => a.title);
    this.store.set(id, { headline: text(p.headline, 400), report: text(p.report, 20000), findings, actions, status: 'done', finishedAt: now(), error: null });
    this.onChange();
  }

  /** «Rehacer el informe»: when grouping failed, with the ghosts already done. */
  reaggregate(id: number) {
    const s = this.store.get(id);
    if (s.status !== 'failed' && s.status !== 'done') throw new BusError('solo se rehace el informe de una tanda terminada');
    if (!this.store.runs(id).some((r) => r.status === 'done')) throw new BusError('no hay ningún fantasma terminado');
    this.store.set(id, { status: 'aggregating', error: null });
    this.guard(id, this.aggregate(id));
  }

  cancel(id: number) {
    const s = this.store.get(id);
    if (!['preparing', 'running', 'aggregating'].includes(s.status)) throw new BusError('esta tanda no está en marcha');
    this.store.set(id, { status: 'cancelled', error: 'Cancelada.', finishedAt: now() });
    this.bus.db.prepare("UPDATE ghost_runs SET status = 'cancelled', finished_at = ? WHERE study_id = ? AND status IN ('queued', 'running')").run(now(), id);
    for (const c of this.children.get(id) ?? []) killTree(c);
    for (const r of this.store.runs(id)) reapChrome(join(this.store.dir(id), String(r.id)));
    this.stopEnv(id);
    this.busy.delete(id);
    this.onChange();
  }

  remove(id: number) {
    this.store.remove(id);
    this.onChange();
  }

  /** Opus is reading the project to propose its profiles. */
  proposing(): boolean {
    return this.bus.setting(PROPOSING) === '1';
  }

  /** «Proponer perfiles»: Opus reads the repo and leaves its proposals for the person to accept. */
  proposeProfiles(note = '') {
    if (this.proposing()) throw new BusError('ya estoy proponiendo perfiles');
    this.bus.setSetting(PROPOSING, '1');
    this.bus.setSetting(PROPOSE_ERROR, '');
    this.onChange();
    this.runProposal(text(note, 2000))
      .catch((e) => this.bus.setSetting(PROPOSE_ERROR, `No he podido proponer los perfiles: ${(e as Error).message}`))
      .finally(() => {
        this.bus.setSetting(PROPOSING, '');
        this.onChange();
      });
  }

  /** Why the last «Proponer perfiles» failed, or null. */
  proposeError(): string | null {
    return this.bus.setting(PROPOSE_ERROR) || null;
  }

  private async runProposal(note: string) {
    // What a cut proposal left is dropped: it's proposed again whole.
    for (const p of this.profiles.list({ proposed: true })) this.profiles.remove(p.id);
    const out = await this.claude(0, {
      name: 'foreman fantasmas perfiles',
      model: 'opus',
      cwd: this.config.root,
      prompt: proposeProfilesPrompt(this.config, note),
      tools: ['Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(wc:*)', 'Bash(git log:*)'],
      schema: PROFILES_SCHEMA,
    });
    if (this.stopped) return;
    if (!out.ok) throw new BusError(out.error ?? 'no ha respondido');
    for (const raw of (Array.isArray(out.structured?.profiles) ? out.structured.profiles : []).slice(0, GHOST_LIMITS.types)) {
      try {
        this.profiles.create({ ...raw, people: [], proposed: true });
      } catch {}
    }
  }

  /** «A partir de una frase»: Opus writes the profile; it's the person's own, so it's accepted. */
  async profileFromText(description: string): Promise<GhostProfile> {
    const what = text(description, 1000);
    if (!what) throw new BusError('describe el perfil en una frase');
    const cwd = join(dirname(this.config.db), 'ghosts', 'perfiles');
    mkdirSync(cwd, { recursive: true });
    const out = await this.claude(0, { name: 'foreman fantasmas perfil frase', model: 'opus', cwd, prompt: profileFromTextPrompt(what, this.profiles.list().map((p) => p.name)), tools: [], schema: PROFILE_SCHEMA });
    if (!out.ok) throw new BusError(out.error ?? 'no ha respondido');
    const p = this.profiles.create({ ...out.structured, people: [], proposed: false });
    this.onChange();
    return p;
  }

  /** «Copiar los de la tanda #N»: a study from before profiles gives its types, with their people. */
  profilesFromStudy(studyId: number): GhostProfile[] {
    const s = this.store.get(studyId);
    const made = s.types.map((t) =>
      this.profiles.create({
        name: t.name,
        description: [t.who, t.knows, t.patterns].filter(Boolean).join('\n'),
        limitations: [...(t.limitations ?? []), ...(t.device === 'mobile' ? ['movil' as const] : []), ...(t.network === 'slow' ? ['red-lenta' as const] : [])],
        limits: t.limits,
        patience: t.patience,
        language: t.language,
        model: t.model,
        goals: t.goals,
        people: t.people ?? [],
      }),
    );
    this.onChange();
    return made;
  }

  /** «Repetir la tanda»: the same people, the same environment, in a new draft. */
  rerun(id: number): Study {
    const s = this.store.get(id);
    if (s.status !== 'done') throw new BusError('solo se repite una tanda terminada');
    const types = s.types.map((t) => ({ ...t }));
    const copy = this.store.create({
      title: `${s.title.replace(/ \(repetición.*\)$/, '')} (repetición)`,
      note: s.note,
      total: types.reduce((n, t) => n + t.count, 0),
      status: 'draft',
      parentId: s.id,
      fields: { summary: s.summary, pitch: s.pitch, env: s.env, readiness: s.readiness, types, parallel: s.parallel },
    });
    this.onChange();
    return copy;
  }

  /** «Pasar al Chat»: one action, or all of them («all»), with their evidence. */
  send(id: number, which: number | 'all'): Study {
    const s = this.store.get(id);
    if (s.status !== 'done') throw new BusError('la tanda aún no tiene informe');
    if (!this.toChat) throw new BusError('este proyecto no tiene Chat (le falta un planificador)');
    const chosen = which === 'all' ? s.actions.filter((a) => !a.sentAt) : s.actions.filter((a) => a.id === which);
    if (!chosen.length) throw new BusError(which === 'all' ? 'ya están todas pasadas' : 'esa acción no existe');
    if (which !== 'all' && chosen[0].sentAt) throw new BusError('esa acción ya está pasada');
    const total = this.store.runs(id).length;
    const evidence = (a: GhostAction) =>
      a.findings
        .map((i) => s.findings[i])
        .filter(Boolean)
        .map((f) => `- [${f.kind}] ${f.title} (${f.runs.length} de ${total} fantasmas): ${f.detail}`)
        .join('\n');
    const block = (a: GhostAction) => `### ${a.title} (prioridad ${a.priority})\n\n${a.message}\n\nPor qué: ${a.why}${evidence(a) ? `\n\nLo observado:\n${evidence(a)}` : ''}`;
    const intro = `Te paso ${chosen.length === 1 ? 'una acción' : `${chosen.length} acciones`} de la tanda de fantasmas «${s.title}» (${total} usuarios simulados que han probado el producto con un navegador, sin ver el código). Lo que les pasó está en el informe (pestaña Fantasmas, #/ghosts/f/${s.id}). Decide cómo hacerlo y abre los tickets que hagan falta; si algo no te convence, dímelo antes.`;
    const body = `${intro}\n\n${chosen.map(block).join('\n\n')}`;
    const conversation = this.toChat(body, chosen.length === 1 ? `Fantasmas: ${chosen[0].title}` : `Fantasmas: ${s.title}`);
    const at = now();
    const sent = new Set(chosen.map((a) => a.id));
    this.store.set(id, { actions: s.actions.map((a) => (sent.has(a.id) ? { ...a, sentAt: at, conversationId: conversation } : a)) });
    this.onChange();
    return this.store.get(id);
  }

  /** At start: a cut preparation or report runs again; a study going goes on (its cut ghosts are given up). */
  resume() {
    // A proposal cut by a restart goes again (its half-made proposals are dropped first).
    if (this.proposing()) {
      this.bus.setSetting(PROPOSING, '');
      this.proposeProfiles();
    }
    for (const s of this.store.list()) {
      if (!['preparing', 'running', 'aggregating'].includes(s.status)) continue;
      // What a Foreman that went without stopping them left: its ghosts' Chromes and its copies of the product.
      this.reapStudy(s.id);
      if (s.status === 'preparing') this.guard(s.id, this.prepare(s.id));
      else if (s.status === 'aggregating') this.guard(s.id, this.aggregate(s.id));
      else {
        this.bus.db.prepare("UPDATE ghost_runs SET status = 'failed', error = 'Foreman se reinició mientras iba.', finished_at = ? WHERE study_id = ? AND status = 'running'").run(now(), s.id);
        this.guard(s.id, this.begin(s.id));
      }
    }
  }

  stop() {
    this.stopped = true;
    for (const set of this.children.values()) for (const c of set) killTree(c);
    for (const id of [...this.envs.keys()]) this.stopEnv(id);
    for (const s of this.store.list()) if (s.status === 'running') this.reapStudy(s.id);
  }

  /** A study's Chromes and copies of the product still going, killed (only if they really are its own). */
  private reapStudy(id: number) {
    const dir = this.store.dir(id);
    for (const r of this.store.runs(id)) reapChrome(join(dir, String(r.id)));
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).filter((f) => /^env(-\d+)?\.log\.pid$/.test(f))) {
      const file = join(dir, f);
      const pid = Number(readFileSync(file, 'utf8'));
      rmSync(file, { force: true });
      try {
        // Its environment says it is a copy of this study (FOREMAN_GHOST_DIR inside it): a reused pid is left alone.
        if (!readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').some((v) => v.startsWith(`FOREMAN_GHOST_DIR=${dir}/`))) continue;
        process.kill(-pid, 'SIGTERM');
      } catch {}
    }
  }

  /** One Claude Code run: its structured answer, and its tool calls as steps. */
  private claude(
    studyId: number,
    o: { name: string; model: string; cwd: string; prompt: string; system?: string; tools: string[] | 'visits' | null; schema: object; steps?: (s: string[]) => void; mcpEnv?: Record<string, string>; minutes?: number; runId?: number; pulse?: { agent: string; where: string; href: string } },
  ): Promise<ClaudeOut> {
    const { config } = this;
    const mcp = o.mcpEnv ? { mcpServers: { [config.mcpName]: { command: this.mcpCommand[0], args: this.mcpCommand.slice(1), env: o.mcpEnv } } } : { mcpServers: {} };
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--name', o.name,
      '--model', o.model,
      '--no-session-persistence',
      '--permission-mode', 'dontAsk',
      '--permission-prompts', 'none',
      '--mcp-config', JSON.stringify(mcp),
      '--strict-mcp-config',
      '--json-schema', JSON.stringify(o.schema),
      '--disallowedTools', 'WebSearch', 'WebFetch', 'Edit', 'Write', 'NotebookEdit', 'Agent', ...(o.tools === 'visits' ? ['Bash'] : []),
    ];
    if (o.system !== undefined) {
      // A ghost: nothing of Claude Code's (no coding prompt, no settings, no skills), only its browser.
      args.push('--system-prompt', o.system, '--setting-sources', '', '--disable-slash-commands', '--tools', '', '--allowedTools', `mcp__${config.mcpName}__*`, 'StructuredOutput');
    } else if (o.tools === 'visits') {
      // Only the files in its cwd: Read(./**) also scopes Grep and Glob, and the setting refuses any read outside it.
      args.push('--tools', 'Read,Grep,Glob', '--allowedTools', 'Read(./**)', 'StructuredOutput', '--settings', JSON.stringify({ permissions: { blockReadsOutsideWorkingDirectories: true } }));
    } else if (o.tools?.length) args.push('--allowedTools', ...o.tools, 'StructuredOutput');
    else args.push('--tools', '', '--allowedTools', 'StructuredOutput');
    const logPath = join(dirname(config.db), 'logs', `ghosts-${o.name.replace(/[^a-z0-9]+/gi, '-')}-${now().replace(/[:.]/g, '-')}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    const log = createWriteStream(logPath);
    const child = spawn(config.claudeBin, args, { cwd: o.cwd, env: { ...process.env, ...runEnv(config), ...(o.mcpEnv ?? {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    const set = this.children.get(studyId) ?? new Set();
    set.add(child);
    this.children.set(studyId, set);
    child.stdin!.on('error', () => {});
    child.stdin!.end(o.prompt);
    const steps: string[] = [];
    let out: any = null;
    let pending = '';
    const meter = new UsageMeter();
    this.bus.tapMeter(meter, { source: 'ghost', steps: true, ...(o.pulse ?? { agent: 'Fantasmas', where: 'Fantasmas', href: `#/ghosts/f/${studyId}` }) }, describeTool);
    let stderr = '';
    let last = 0;
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      meter.feed(event);
      if (event.type === 'result') out = event;
      if (event.type === 'rate_limit_event') this.bus.setQuota(event.rate_limit_info);
      if (!o.steps) return;
      for (const part of event.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part.type !== 'tool_use' || steps.length >= 200 || part.name === 'StructuredOutput') continue;
        steps.push(describeTool(part.name, part.input).replaceAll(`${config.root}/`, ''));
        if (Date.now() - last > 1000) {
          last = Date.now();
          o.steps(steps);
          this.onChange();
        }
      }
    };
    child.stdout!.on('data', (d: Buffer) => {
      log.write(d);
      pending += d;
      const lines = pending.split('\n');
      pending = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr!.on('data', (d) => ((stderr += d), log.write(d)));
    return new Promise((done) => {
      const timeout = setTimeout(() => killTree(child), (o.minutes ?? config.limits.runTimeoutMinutes) * 60_000);
      let finished = false;
      const finish = (code: number | null, err?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        log.end();
        onLine(pending);
        this.bus.recordUsage({ source: 'ghost', ref: o.name }, meter);
        set.delete(child);
        if (o.steps) o.steps(steps);
        const structured = out?.structured_output ?? (() => {
          // Without a structured answer, a JSON object in the text will do.
          const m = typeof out?.result === 'string' ? out.result.match(/\{[\s\S]*\}/) : null;
          try {
            return m ? JSON.parse(m[0]) : null;
          } catch {
            return null;
          }
        })();
        const ok = !!out && !out.is_error && structured !== null && typeof structured === 'object';
        done({
          ok,
          result: typeof out?.result === 'string' ? out.result : '',
          structured,
          error: ok
            ? null
            : err?.message ??
              (out && !out.is_error ? 'ha respondido, pero sin la respuesta en el formato pedido' : runError(out?.result || stderr.trim().slice(-1000) || (code === null ? 'cortado (o superó el tiempo máximo)' : `código de salida ${code}`))),
        });
      };
      child.on('error', (e) => finish(null, e));
      child.on('close', (code) => finish(code));
    });
  }
}

// ── A ghost's tools (its MCP server, with FOREMAN_GHOST_RUN) ─────────────

type Args = Record<string, any>;
export type GhostTool = { name: string; description: string; inputSchema: Record<string, unknown>; call: (a: Args) => string; run?: (a: Args) => Promise<string> };

/**
 * The browser, as a ghost's only tools. Its Chrome lives in this MCP server's process, for the
 * whole visit; every action leaves a step with its screenshot. When its patience runs out, the
 * tools say so and stop acting.
 */
export function ghostTools(bus: Bus, runId: number): GhostTool[] {
  const store = new GhostStore(bus);
  const run = store.run(runId);
  const study = store.get(run.studyId);
  const t = study.types[run.typeIdx];
  const entry = run.entryUrl ?? '';
  const allow = [...new Set([originOf(entry), ...study.env.allow].filter((o): o is string => !!o))];
  const shots = join(store.dir(study.id), String(runId));
  mkdirSync(shots, { recursive: true });
  let browser: GhostBrowser | null = null;
  let ended = false;
  const open = async () => {
    if (browser) return browser;
    browser = new GhostBrowser({ allow, device: t?.device, network: t?.network, language: t?.language, ...browserLimits(t?.limitations) });
    await browser.start();
    // serve finishes it off if this server goes without closing it (Ghosts.reap).
    if (browser.pid) writeFileSync(join(shots, CHROME_PID), String(browser.pid));
    // Claude Code is done with it (it closes our stdin, or sends a signal): its Chrome goes, and so does this server.
    const bye = () => {
      browser?.close();
      process.exit(0);
    };
    process.once('exit', () => browser?.close());
    process.stdin.once('end', bye);
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, bye);
    await browser.goto(entry);
    return browser;
  };
  const noCall = () => {
    throw new BusError('esta herramienta espera al navegador: llámala de forma normal');
  };
  const tired = () => {
    const r = store.run(runId);
    return (t?.patience ?? 30) - r.actions;
  };
  /** Does it, records the step with its screenshot, and returns what the screen shows now. */
  // One thing at a time, even if Claude Code calls several tools at once: steps keep their order and numbers.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };
  const act = (action: string, detail: string, fn: (b: GhostBrowser) => Promise<string | null | void>): Promise<string> => inTurn(() => step(action, detail, fn));
  const step = async (action: string, detail: string, fn: (b: GhostBrowser) => Promise<string | null | void>): Promise<string> => {
    if (ended) throw new BusError('Ya has terminado: da tu veredicto.');
    if (tired() <= 0) return 'Se te ha acabado la paciencia: no hagas nada más. Termina y da tu veredicto (si no lo lograste, cuenta que te rendiste y por qué).';
    const b = await open();
    b.blocked = null;
    b.dialog = null;
    let said: string | null = null;
    let failed: string | null = null;
    try {
      said = (await fn(b)) || null;
    } catch (e) {
      failed = (e as Error).message;
    }
    const snap = await b.snapshot().catch(() => ({ title: '', url: '', text: '(la página no se deja leer)', refs: 0, dialog: false }));
    const n = Number(bus.db.prepare('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM ghost_steps WHERE run_id = ?').get(runId)!.n);
    let shot: string | null = `${runId}/${n}.jpg`;
    try {
      writeFileSync(join(store.dir(study.id), shot), await b.screenshot());
    } catch {
      shot = null;
    }
    store.addStep(runId, { kind: 'action', action, detail: failed ? `${detail} (no pudo: ${failed})` : detail, url: snap.url, title: snap.title, shot, tech: b.takeTech() });
    const left = tired();
    const notes = [
      failed,
      said,
      b.blocked ? `Eso te llevaba a otra web (${b.blocked}): aquí solo puedes usar el producto. Sigues donde estabas.` : null,
      b.dialog ? `Salió un aviso de la página: «${b.dialog}» (aceptado).` : null,
      snap.dialog ? 'Hay una ventana abierta encima de la página.' : null,
      left <= 5 && left > 0 ? `Te queda paciencia para ${left} ${left === 1 ? 'acción' : 'acciones'}.` : null,
      left <= 0 ? 'Se te ha acabado la paciencia: después de esto, termina y da tu veredicto.' : null,
    ].filter(Boolean);
    return `${notes.length ? `${notes.join('\n')}\n\n` : ''}Pantalla: ${snap.title || '(sin título)'} — ${snap.url}\n\n${snap.text || '(no se ve nada)'}`;
  };
  const ref = { type: 'integer', description: 'El número entre corchetes de la pantalla.' };
  // Keyboard only: nothing is pointed at; it types where the focus is.
  const keyboard = !!t?.limitations?.includes('solo-teclado');
  const tools: GhostTool[] = [
    {
      name: 'mirar',
      description: 'Mira la pantalla: lo que se ve, en orden, con un número en cada cosa que se puede tocar. Empieza por aquí.',
      inputSchema: { type: 'object', properties: {} },
      call: noCall,
      run: () => act('mirar', '', async () => {}),
    },
    {
      name: 'pulsar',
      description: 'Pulsa (haz clic o toca) algo de la pantalla por su número.',
      inputSchema: { type: 'object', properties: { ref }, required: ['ref'] },
      call: noCall,
      run: (a) => act('pulsar', `[${a.ref}]`, (b) => b.click(Number(a.ref))),
    },
    {
      name: 'escribir',
      description: 'Escribe en un campo (lo que tuviera se sustituye). Con «enviar», pulsa Intro al acabar.',
      inputSchema: { type: 'object', properties: { ref, texto: { type: 'string' }, enviar: { type: 'boolean' } }, required: ['ref', 'texto'] },
      call: noCall,
      run: (a) => act('escribir', `[${a.ref}] «${String(a.texto ?? '').slice(0, 200)}»${a.enviar ? ' + Intro' : ''}`, (b) => b.type(Number(a.ref), String(a.texto ?? ''), !!a.enviar)),
    },
    {
      name: 'escribir-foco',
      description: 'Escribe en el campo que tiene el foco (lo marcado con [foco]); lo que tuviera se sustituye. Con «enviar», pulsa Intro al acabar.',
      inputSchema: { type: 'object', properties: { texto: { type: 'string' }, enviar: { type: 'boolean' } }, required: ['texto'] },
      call: noCall,
      run: (a) => act('escribir', `[foco] «${String(a.texto ?? '').slice(0, 200)}»${a.enviar ? ' + Intro' : ''}`, (b) => b.type(null, String(a.texto ?? ''), !!a.enviar)),
    },
    {
      name: 'elegir',
      description: 'Elige una opción de un desplegable, por su texto.',
      inputSchema: { type: 'object', properties: { ref, opcion: { type: 'string' } }, required: ['ref', 'opcion'] },
      call: noCall,
      run: (a) => act('elegir', `[${a.ref}] «${a.opcion}»`, async (b) => `Elegido «${await b.choose(Number(a.ref), String(a.opcion ?? ''))}».`),
    },
    {
      name: 'tecla',
      description: `Pulsa una tecla: ${KEY_NAMES.join(', ')}.`,
      inputSchema: { type: 'object', properties: { tecla: { type: 'string', enum: KEY_NAMES } }, required: ['tecla'] },
      call: noCall,
      run: (a) => act('tecla', String(a.tecla), (b) => b.key(String(a.tecla))),
    },
    {
      name: 'desplazar',
      description: 'Desplaza la pantalla hacia abajo o hacia arriba.',
      inputSchema: { type: 'object', properties: { hacia: { type: 'string', enum: ['abajo', 'arriba'] } }, required: ['hacia'] },
      call: noCall,
      run: (a) => act('desplazar', String(a.hacia), (b) => b.scroll(a.hacia === 'arriba' ? 'arriba' : 'abajo')),
    },
    {
      name: 'atras',
      description: 'Vuelve a la página anterior, como el botón de atrás.',
      inputSchema: { type: 'object', properties: {} },
      call: noCall,
      run: () => act('atrás', '', (b) => b.back()),
    },
    {
      name: 'ir',
      description: 'Abre una dirección que has visto escrita en el producto (no te inventes direcciones). Solo del producto.',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
      call: noCall,
      run: (a) => act('ir', String(a.url), (b) => b.goto(new URL(String(a.url), entry).href)),
    },
    {
      name: 'esperar',
      description: 'Espera unos segundos (hasta 30) a que pase algo: una respuesta que tarda, algo que carga.',
      inputSchema: { type: 'object', properties: { segundos: { type: 'integer' } }, required: ['segundos'] },
      call: noCall,
      run: (a) => act('esperar', `${clampInt(a.segundos, 1, 30, 5)} s`, async (b) => {
        await sleep(clampInt(a.segundos, 1, 30, 5) * 1000);
        await b.settle(100, 3000);
      }),
    },
    {
      name: 'anotar',
      description: 'Apunta, en el momento, algo que te ha pasado: una fricción (cuesta o confunde), un fallo (no funciona), una opinión, o algo que te ha gustado. En primera persona y en concreto.',
      inputSchema: { type: 'object', properties: { tipo: { type: 'string', enum: ['friccion', 'fallo', 'opinion', 'bien'] }, texto: { type: 'string' } }, required: ['tipo', 'texto'] },
      call: noCall,
      run: (a) => inTurn(async () => {
        const kind = (['friccion', 'fallo', 'opinion', 'bien'].includes(a.tipo) ? a.tipo : 'friccion') as NoteKind;
        const body = text(a.texto, 1000);
        if (!body) throw new BusError('¿qué quieres apuntar?');
        store.addStep(runId, { kind: 'note', action: 'anotar', detail: body, noteKind: kind });
        return 'Apuntado. Sigue.';
      }),
    },
    {
      name: 'rendirse',
      description: 'Lo dejas: no sabes seguir o no te apetece. Di por qué, como lo dirías tú. Después, da tu veredicto.',
      inputSchema: { type: 'object', properties: { porque: { type: 'string' } }, required: ['porque'] },
      call: noCall,
      run: (a) =>
        inTurn(async () => {
          ended = true;
          store.addStep(runId, { kind: 'end', action: 'rendirse', detail: text(a.porque, 1000) });
          browser?.close();
          return 'Vale. Ahora da tu veredicto.';
        }),
    },
  ];
  // Keyboard only: no pointing (pulsar, elegir), and «escribir» is the one that types where the focus is.
  if (keyboard) return tools.filter((x) => !['pulsar', 'elegir', 'escribir'].includes(x.name)).map((x) => (x.name === 'escribir-foco' ? { ...x, name: 'escribir' } : x));
  return tools.filter((x) => x.name !== 'escribir-foco');
}

// ── Little helpers ───────────────────────────────────────────────────────

/** A page's path, without its origin or query: «/pago». */
function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname || '/';
  } catch {
    return url.slice(0, 120);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where a ghost's MCP server leaves its Chrome's pid, in the ghost's folder. */
const CHROME_PID = 'chrome.pid';

/**
 * A ghost's Chrome still going after its run (its MCP server went without closing it): killed,
 * with its profile, only if it really is one (its command line has our profile folder).
 */
export function reapChrome(dir: string) {
  const file = join(dir, CHROME_PID);
  if (!existsSync(file)) return;
  const pid = Number(readFileSync(file, 'utf8'));
  rmSync(file, { force: true });
  let cmd = '';
  try {
    cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return; // gone (or no /proc: then its own server closed it)
  }
  const profile = cmd.split('\0').find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  if (!profile || !profile.startsWith(join(tmpdir(), 'foreman-ghost-'))) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
  setTimeout(() => rmSync(profile, { recursive: true, force: true }), 1000).unref();
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/** The URL answers (anything but a 5xx). */
async function responds(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    return r.status < 500;
  } catch {
    return false;
  }
}

function sh(command: string, cwd: string, env: Record<string, string>, ms: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn('bash', ['-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (d) => (stdout += d));
    child.stderr!.on('data', (d) => (stderr += d));
    const t = setTimeout(() => killTree(child), ms);
    child.on('close', (code) => (clearTimeout(t), done({ code, stdout, stderr })));
    child.on('error', (e) => (clearTimeout(t), done({ code: -1, stdout, stderr: e.message })));
  });
}
