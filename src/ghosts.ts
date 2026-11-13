import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BusError, type Bus } from './bus.ts';
import type { Config } from './config.ts';
import { findChrome } from './browser.ts';
import { describeTool, killTree, runEnv, runError } from './dispatcher.ts';
import { GhostBrowser, KEY_NAMES, originOf, type Device, type NetworkSpeed, type Tech } from './ghost-browser.ts';
import { UsageMeter } from './usage.ts';

/**
 * Fantasmas: simulated users that try the product from outside, by the dozen, without ever seeing
 * its code (specs/fantasmas.md). A study (tanda) goes: prepare (Opus reads the repo and proposes the
 * product's summary, the test environment and the user types) → draft (the person reviews it) →
 * running (each ghost is a Claude Code run with only a browser) → aggregating (Opus groups what
 * happened into findings and proposes actions; the numbers are Foreman's) → done. Actions go to
 * the Chat with their evidence; a study can be repeated with the same people to compare.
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
};
/** `perGhost`: each ghost gets its own copy (its port, its data), when sharing one would mix their state. */
export type GhostEnv = { url: string; start: string; setup: string; allow: string[]; notes: string; perGhost: boolean };
export type StudyStatus = 'preparing' | 'draft' | 'running' | 'aggregating' | 'done' | 'failed' | 'cancelled';
export type FindingKind = 'fallo' | 'friccion' | 'opinion' | 'bien';
/** Evidence: a ghost's step, with the screenshot that shows it (that step's, or the last one before a note). */
export type Finding = { title: string; kind: FindingKind; detail: string; runs: number[]; evidence: { run: number; step: number; shot: string | null }[] };
export type GhostAction = { id: number; title: string; why: string; findings: number[]; priority: 'alta' | 'normal' | 'baja'; message: string; sentAt: string | null; conversationId: number | null };
export type GoalResult = 'logrado' | 'a medias' | 'no' | 'rendido';
export type GhostVerdict = { goals: { goal: string; result: GoalResult; how: string }[]; feeling: string; opinions: string[] };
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
      },
      required: ['url', 'start', 'setup', 'allow', 'notes', 'perGhost'],
    },
    types: { type: 'array', minItems: 1, maxItems: GHOST_LIMITS.types, items: TYPE_SCHEMA },
  },
  required: ['title', 'summary', 'pitch', 'env', 'types'],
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
        },
        required: ['goal', 'result', 'how'],
      },
    },
    feeling: { type: 'string', description: 'Cómo te has sentido usándolo, en una frase, como lo dirías tú.' },
    opinions: { type: 'array', items: { type: 'string' }, description: 'Lo que opinas (qué cambiarías, qué echas de menos), como lo dirías tú.' },
  },
  required: ['goals', 'feeling', 'opinions'],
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
  };
}

export function normalizeEnv(raw: any): GhostEnv {
  const allow = (Array.isArray(raw?.allow) ? raw.allow : [])
    .map((o: unknown) => originOf(String(o)))
    .filter((o: string | null): o is string => !!o)
    .slice(0, 10);
  const start = text(raw?.start, 2000);
  return { url: text(raw?.url, 500), start, setup: text(raw?.setup, 2000), allow, notes: text(raw?.notes, 4000), perGhost: !!start && raw?.perGhost === true };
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
  env: { url: '', start: '', setup: '', allow: [], notes: '', perGhost: false, ...(r.env ? JSON.parse(String(r.env)) : {}) },
  types: r.types ? JSON.parse(String(r.types)) : [],
  parallel: Number(r.parallel),
  headline: String(r.headline ?? ''),
  report: String(r.report ?? ''),
  findings: r.findings ? JSON.parse(String(r.findings)) : [],
  actions: r.actions ? JSON.parse(String(r.actions)) : [],
  metrics: r.metrics ? JSON.parse(String(r.metrics)) : null,
  parentId: r.parent_id == null ? null : Number(r.parent_id),
  steps: r.steps ? JSON.parse(String(r.steps)) : [],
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
      headline: 'headline', report: 'report', findings: 'findings', actions: 'actions', metrics: 'metrics', steps: 'steps', startedAt: 'started_at', finishedAt: 'finished_at',
    };
    const json = new Set(['env', 'types', 'findings', 'actions', 'metrics', 'steps']);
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

  setRun(id: number, fields: { status?: RunStatus; entryUrl?: string | null; verdict?: GhostVerdict | null; error?: string | null; startedAt?: string | null; finishedAt?: string | null }) {
    const cols: Record<string, string> = { status: 'status', entryUrl: 'entry_url', verdict: 'verdict', error: 'error', startedAt: 'started_at', finishedAt: 'finished_at' };
    const keys = Object.keys(fields).filter((k) => k in cols);
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE ghost_runs SET ${keys.map((k) => `${cols[k]} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => {
        const v = (fields as any)[k];
        return k === 'verdict' ? (v ? JSON.stringify(v) : null) : (v ?? null);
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
  return {
    ghosts: runs.length,
    finished: finished.length,
    failed: runs.filter((r) => r.status === 'failed').length,
    gaveUp: finished.filter((r) => r.verdict!.goals.some((g) => g.result === 'rendido')).length,
    avgActions: finished.length ? Math.round((finished.reduce((n, r) => n + r.actions, 0) / finished.length) * 10) / 10 : 0,
    techErrors,
    goalsMet: allGoals.reduce((n, g) => n + g.logrado, 0),
    goalsTotal: allGoals.reduce((n, g) => n + g.logrado + g['a medias'] + g.no + g.rendido, 0),
    byType,
    compare,
  };
}

// ── Prompts ──────────────────────────────────────────────────────────────

function preparePrompt(config: Config, note: string, total: number): string {
  return `Vas a preparar una tanda de «fantasmas»: ${total} usuarios simulados que van a usar este producto con un navegador, como personas reales, para encontrar dónde se atascan, qué no entienden y qué falla. Tú no los lanzas: preparas la tanda y la persona la revisa antes.

${note ? `Lo que quiere probar la persona: ${note}\n\n` : ''}1. Lee el proyecto para entender el producto: README, la documentación (docs/, ${config.specs.length ? config.specs.join(', ') : 'specs/'}), la guía${config.guide ? ` (${config.guide})` : ''}, TODO.md y lo necesario del código (rutas de la web, pantallas, flujos de alta y de uso, cómo se arranca). Solo lees: no cambies nada ni arranques nada.
2. Escribe el resumen del producto (qué es, para quién, qué se puede hacer, sus recorridos principales) y el «pitch»: lo que sabe alguien antes de entrar, sin detalles internos.
3. Propón el entorno de pruebas. Los fantasmas NO deben jugar en producción: crearían cuentas, pedidos o conversaciones de verdad. Si el repo permite levantar una copia aislada en esta máquina, propón el comando («start»): corre en la raíz del repo con FOREMAN_GHOST_PORT (un puerto libre: la copia debe escuchar ahí, en 127.0.0.1) y FOREMAN_GHOST_DIR (una carpeta vacía para sus datos: nada de las bases de datos reales). La URL puede llevar {port}. Si en una copia compartida los fantasmas mezclarían sus datos (todos entran con la misma cuenta, el mismo hogar), pon «perGhost»: Foreman levanta una copia para cada uno, con su puerto y su carpeta. Si cada fantasma necesita su propia entrada (una cuenta, un enlace de invitación), propón «setup»: un comando por fantasma, con FOREMAN_GHOST_N y FOREMAN_GHOST_NAME, cuya última línea es su URL de entrada. Usa solo lo que el repo ya trae (sus comandos, sus scripts); no inventes ficheros nuevos. Si el producto llama a APIs de pago (modelos de IA, SMS, pagos), dilo en «notes» y propón su configuración más barata si existe. Si no hay forma de hacer una copia aislada, deja «start» vacío, pon la URL que te parezca y explica en «notes» qué riesgo hay y qué haría falta.
4. Propón los tipos de usuario (entre 3 y ${Math.min(8, GHOST_LIMITS.types)} normalmente) para ${total} fantasmas en total: la suma de «count» debe ser ${total}.
   - Que se diferencien por cosas que cambian lo que les pasa: dispositivo, conexión, paciencia, soltura con la tecnología, vista, idioma, prisa, desconfianza. No solo por el nombre o la personalidad.
   - Los objetivos, como los pensaría la persona («Quiere apuntar la cita del médico de su madre»), no como pasos de la pantalla; y cómo se ve que lo ha logrado.
   - Pon de verdad a quien usaría este producto: su público principal con más peso, y también los bordes (alguien con poca soltura, alguien con prisa en el móvil, alguien desconfiado, alguien con una necesidad de accesibilidad si tiene sentido).
   - Modelo: haiku casi siempre (hace mejor de usuario normal que un modelo grande fingiéndolo); sonnet u opus solo para un perfil muy experto.
   - Nada de datos personales reales.

Todo en español.`;
}

function peoplePrompt(study: Study, t: GhostType, n: number, taken: string[]): string {
  return `Crea ${n} personas distintas del tipo «${t.name}» para una prueba de usuarios simulados de este producto: ${study.pitch}

El tipo:
- Quién es: ${t.who}
- Qué quiere: ${t.wants}
- Qué sabe y qué no: ${t.knows}
- Limitaciones: ${t.limits}
- Cómo se comporta: ${t.patterns}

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
  return `Eres ${p.name}, ${p.age} años. ${p.bio} ${p.quirk}

Quién eres: ${t.who}
Lo que sabes y lo que no: ${t.knows}
Tus limitaciones: ${t.limits}
Cómo te comportas: ${t.patterns}

Vas a usar por primera vez un producto del que solo sabes esto: ${study.pitch}

Lo usas con un navegador (${t.device === 'mobile' ? 'en el móvil' : 'en el ordenador'}${t.network === 'slow' ? ', con una conexión lenta' : ''}), con estas herramientas: ${tool('mirar')} (ver la pantalla), ${tool('pulsar')}, ${tool('escribir')}, ${tool('elegir')}, ${tool('tecla')}, ${tool('desplazar')}, ${tool('atras')}, ${tool('ir')}, ${tool('esperar')}, ${tool('anotar')} y ${tool('rendirse')}. La pantalla te llega como texto: lo que se ve, en orden, y un número entre corchetes en cada cosa que se puede tocar. Lo que está bajo la línea «más abajo» no lo ves sin desplazarte.

Cómo tienes que actuar:
- Eres esta persona, no alguien que prueba software. Haz lo que haría ella: con su soltura, su paciencia y sus despistes. No sabes cómo está hecho por dentro; no adivines direcciones de páginas: navega por lo que ves.
- Si algo te confunde, te frustra, no funciona o te gusta, apúntalo en ese momento con ${tool('anotar')}, en primera persona y en concreto: qué esperabas y qué ha pasado.
- Si se te acaba la paciencia, o no sabes seguir, ríndete con ${tool('rendirse')} diciendo por qué: es tan útil como lograrlo.
- Datos: invéntate datos creíbles y falsos (correos @example.com, teléfonos 600 000 000). Nunca uses datos reales. No pagues de verdad: si te piden una tarjeta, apúntalo y no sigas por ahí salvo que la página diga que es de prueba.
- No digas que algo ha funcionado si no lo has visto en la pantalla.
- Habla poco: actúa.

Al terminar, da tu veredicto: cada objetivo (logrado, a medias, no, rendido) y cómo fue, cómo te has sentido y lo que opinas, como lo dirías tú.`;
}

export function ghostPrompt(t: GhostType): string {
  return `Empieza. Lo que quieres conseguir:
${t.goals.map((g, i) => `${i + 1}. ${g.goal}`).join('\n')}

Tienes paciencia para unas ${t.patience} acciones. Mira la pantalla primero.`;
}

function aggregatePrompt(study: Study, runs: GhostRun[], stepsOf: (id: number) => GhostStep[], metrics: Metrics, before: Study | null): string {
  const ghost = (r: GhostRun) => {
    const steps = stepsOf(r.id);
    const line = (s: GhostStep) =>
      s.kind === 'note'
        ? `  ${s.n}. ✎ ${s.noteKind}: ${s.detail}`
        : `  ${s.n}. ${s.action}${s.detail ? ` ${s.detail}` : ''} → ${s.title || s.url}${s.tech.length ? ` [técnico: ${s.tech.map((t) => `${t.kind} ${t.text}`).join('; ').slice(0, 300)}]` : ''}`;
    const v = r.verdict;
    return `### Fantasma ${r.id}: ${r.persona.name} (${r.typeName})
${r.status !== 'done' ? `Estado: ${r.status}${r.error ? ` (${r.error})` : ''}\n` : ''}${v ? `Objetivos: ${v.goals.map((g) => `«${g.goal}»: ${g.result} (${g.how})`).join(' · ')}\nSintió: ${v.feeling}\nOpina: ${v.opinions.join(' · ') || '—'}\n` : ''}Pasos:
${steps.map(line).join('\n').slice(0, 6000)}`;
  };
  return `Unos usuarios simulados («fantasmas») han probado este producto. Agrupa lo que les ha pasado y propón qué hacer.

## El producto
${study.summary}

## Los tipos
${study.types.map((t) => `- ${t.name}: ${t.who} Objetivos: ${t.goals.map((g) => g.goal).join(' / ')}`).join('\n')}

## Las cuentas (las ha hecho Foreman; no las cambies)
${JSON.stringify({ ...metrics, compare: undefined }, null, 1)}
${before ? `\n## La tanda anterior (esta la repite, con las mismas personas)\nSu conclusión: ${before.headline}\nSus hallazgos: ${before.findings.map((f) => `- [${f.kind}] ${f.title} (${f.runs.length} fantasmas)`).join('\n')}\nComparación por objetivo: ${JSON.stringify(metrics.compare)}\nDi qué se ha arreglado, qué sigue y qué es nuevo.\n` : ''}
## Lo que hizo cada uno
${runs.map(ghost).join('\n\n')}

Cómo:
- Hallazgos: junta lo parecido. Cada uno con su tipo: «fallo» (algo no funciona), «friccion» (funciona, pero cuesta o confunde), «opinion» (lo que dicen, no lo que les pasó: es una hipótesis), «bien» (lo que funciona y conviene no romper). Pon en «runs» los números de fantasma a los que les pasó (solo los que de verdad lo vivieron) y en «evidence» uno a tres pasos concretos (fantasma y número de paso).
- Lo que pasó pesa mucho más que lo que opinan: los fantasmas son amables y se parecen entre sí. Las opiniones, como hipótesis para comprobar con personas reales.
- Lo técnico (errores de consola, respuestas 4xx/5xx) la persona no lo ve, pero ayuda a explicar un fallo.
- El informe, para la persona: claro y sin jerga, lo más grave primero; di a cuántos y a quiénes afecta cada cosa.
- Acciones: entre 3 y 8, ordenadas por lo que ganamos; cada una dice qué hay que conseguir (no cómo programarlo) y cómo se sabrá que está resuelto. En «message», lo que se le pide al planificador del equipo, que no ha visto la tanda: con lo observado.
- En español.`;
}

// ── Running Claude ───────────────────────────────────────────────────────

type ClaudeOut = { ok: boolean; result: string; structured: any; error: string | null };

/** The studies: preparing, launching and grouping. Lives in serve. */
export class Ghosts {
  store: GhostStore;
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
  create(input: { note?: string; total?: number }): Study {
    if (this.store.list().some((s) => ['preparing', 'running', 'aggregating'].includes(s.status))) throw new BusError('ya hay una tanda en marcha: espera a que termine o cancélala');
    const total = clampInt(input.total, 1, GHOST_LIMITS.ghosts, 20);
    const s = this.store.create({ title: 'Preparando…', note: text(input.note, 2000), total, status: 'preparing' });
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
      prompt: preparePrompt(this.config, s.note, s.total),
      tools: ['Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(wc:*)', 'Bash(git log:*)'],
      schema: PREPARE_SCHEMA,
      steps: (steps) => this.store.set(id, { steps }),
    });
    if (this.store.get(id).status !== 'preparing') return;
    try {
      if (!out.ok) throw new BusError(out.error ?? 'no ha respondido');
      const p = out.structured;
      const types = (p.types ?? []).slice(0, GHOST_LIMITS.types).map(normalizeType);
      if (!types.length) throw new BusError('no ha propuesto ningún tipo de usuario');
      this.store.set(id, { title: text(p.title, 120) || 'Tanda', summary: text(p.summary, 8000), pitch: text(p.pitch, 600), env: normalizeEnv(p.env), types, total: types.reduce((n: number, t: GhostType) => n + t.count, 0), status: 'draft', error: null });
    } catch (e) {
      this.store.set(id, { status: 'failed', error: `La preparación falló: ${(e as Error).message}` });
    }
    this.onChange();
  }

  /** «Reintentar» a preparation that failed. */
  retry(id: number) {
    const s = this.store.get(id);
    if (s.status !== 'failed' || s.types.length) throw new BusError('solo se repite una preparación que falló');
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
    if (patch.env !== undefined) fields.env = normalizeEnv(patch.env);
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
      else types[idx] = fresh;
      const total = types.reduce((n, x) => n + x.count, 0);
      if (total > GHOST_LIMITS.ghosts) throw new BusError(`serían ${total} fantasmas: como mucho ${GHOST_LIMITS.ghosts}`);
      this.store.set(id, { types, total });
      return this.store.get(id);
    } finally {
      this.busy.delete(id);
      this.onChange();
    }
  }

  /** «Lanzar»: the people, the environment, and the ghosts. */
  launch(id: number): Study {
    const s = this.draft(id);
    if (!s.types.length) throw new BusError('no hay ningún tipo de usuario');
    if (s.total > GHOST_LIMITS.ghosts) throw new BusError(`como mucho ${GHOST_LIMITS.ghosts} fantasmas`);
    envUrl(s.env, s.env.start ? 1 : null);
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
        const t = types[i];
        if ((t.people?.length ?? 0) < t.count) {
          this.busy.set(id, `creando a las personas de «${t.name}»`);
          this.onChange();
          const want = t.count - (t.people?.length ?? 0);
          const taken = types.flatMap((x) => x.people ?? []).map((p) => p.name);
          const out = await this.claude(id, { name: `foreman fantasmas personas ${id}`, model: 'sonnet', cwd: this.emptyDir(id), prompt: peoplePrompt(s, t, want, taken), tools: [], schema: PEOPLE_SCHEMA });
          if (this.store.get(id).status !== 'running') return;
          const made = normalizeType({ ...t, people: [...(t.people ?? []), ...(out.ok ? out.structured?.people ?? [] : [])] }).people ?? [];
          // Fewer than asked: the missing ones are numbered copies, rather than fewer ghosts.
          while (made.length < t.count) made.push({ name: `${t.name} ${made.length + 1}`, age: 40, bio: t.who, quirk: '' });
          types[i] = { ...t, people: made.slice(0, t.count) };
        }
      }
      this.busy.delete(id);
      this.store.set(id, { types });
      s = this.store.get(id);
      types.forEach((t, i) => t.people!.forEach((p, n) => this.store.addRun(id, i, t.name, n + 1, p)));
      this.onChange();
    }
    await this.startEnv(s);
    if (this.store.get(id).status !== 'running') return this.stopEnv(id);
    this.pump(id);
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
  private async startCopy(s: Study, dir: string, logFile: string, started: (child: ChildProcess, port: number, url: string) => void): Promise<{ child: ChildProcess; port: number; url: string }> {
    mkdirSync(dir, { recursive: true });
    const port = await freePort();
    const url = envUrl(s.env, port);
    const log = createWriteStream(logFile);
    const child = spawn('bash', ['-c', s.env.start], {
      cwd: this.config.root,
      env: { ...process.env, FOREMAN_GHOST_PORT: String(port), FOREMAN_GHOST_DIR: dir, PORT: String(port) },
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
  }

  private async visit(s: Study, r: GhostRun, t: GhostType, shared: { port: number | null; url: string; dir: string }) {
    let env = shared;
    if (s.env.perGhost) {
      // Its own copy of the product: its port and its data, nobody else's.
      const dir = join(this.store.dir(s.id), 'env', String(r.id));
      const copy = await this.startCopy(s, dir, join(this.store.dir(s.id), `env-${r.id}.log`), (child) => this.instances.set(r.id, { child, studyId: s.id }));
      if (this.store.run(r.id).status !== 'running') return;
      env = { port: copy.port, url: copy.url, dir };
    }
    let entry = env.url;
    if (s.env.setup) {
      const out = await sh(s.env.setup, this.config.root, { FOREMAN_GHOST_PORT: String(env.port ?? ''), FOREMAN_GHOST_DIR: env.dir, FOREMAN_GHOST_N: String(r.id), FOREMAN_GHOST_NAME: r.persona.name }, 60_000);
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
          return { goal: g.goal, result: ['logrado', 'a medias', 'no', 'rendido'].includes(v.result) ? v.result : 'no', how: text(v.how, 1000) };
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
    const runs = this.store.runs(id);
    const stepsOf = (runId: number) => this.store.steps(runId);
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
      cwd: this.emptyDir(id),
      prompt: aggregatePrompt(s, runs, stepsOf, metrics, before?.study ?? null),
      tools: [],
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
      fields: { summary: s.summary, pitch: s.pitch, env: s.env, types, parallel: s.parallel },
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
    o: { name: string; model: string; cwd: string; prompt: string; system?: string; tools: string[] | null; schema: object; steps?: (s: string[]) => void; mcpEnv?: Record<string, string>; minutes?: number; runId?: number; pulse?: { agent: string; where: string; href: string } },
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
      '--disallowedTools', 'WebSearch', 'WebFetch', 'Edit', 'Write', 'NotebookEdit', 'Agent',
    ];
    if (o.system !== undefined) {
      // A ghost: nothing of Claude Code's (no coding prompt, no settings, no skills), only its browser.
      args.push('--system-prompt', o.system, '--setting-sources', '', '--disable-slash-commands', '--tools', '', '--allowedTools', `mcp__${config.mcpName}__*`, 'StructuredOutput');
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
    browser = new GhostBrowser({ allow, device: t?.device, network: t?.network, language: t?.language });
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
  return [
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
}

// ── Little helpers ───────────────────────────────────────────────────────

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
