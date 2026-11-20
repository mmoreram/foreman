import { BusError, type Bus } from './bus.ts';
import type { BrowserOptions, Device, NetworkSpeed } from './ghost-browser.ts';
import type { GhostGoal, GhostModel, GhostType, Persona } from './ghosts.ts';

/**
 * Ghost profiles (specs/fantasmas.md, *Perfiles y limitaciones*): the project's audience, defined
 * once and chosen per study. A profile says who the person is; a study says what is tried. Each
 * profile keeps a pool of made-up people that studies draw from, so studies of the same audience
 * meet the same people. A study keeps its own copy (profileToType), so editing or removing a
 * profile never changes one.
 */

export type LimitationId =
  | 'movil'
  | 'red-lenta'
  | 'movil-viejo'
  | 'baja-vision'
  | 'temblor'
  | 'solo-teclado'
  | 'poca-paciencia'
  | 'lee-mal'
  | 'poca-soltura'
  | 'desconfia'
  | 'se-distrae';

/** `navegador`: the ghost's browser makes it real; `texto`: it only goes in the prompts. */
export type Limitation = { id: LimitationId; name: string; effect: string; where: 'navegador' | 'texto' };

export const GHOST_LIMITATIONS: Limitation[] = [
  { id: 'movil', name: 'Móvil', effect: 'Usa el móvil: pantalla pequeña y táctil.', where: 'navegador' },
  { id: 'red-lenta', name: 'Red lenta', effect: 'Tiene una conexión lenta: las páginas tardan en cargar.', where: 'navegador' },
  { id: 'movil-viejo', name: 'Móvil viejo', effect: 'Su móvil es viejo y lento: todo tarda, también lo que no depende de la red.', where: 'navegador' },
  { id: 'baja-vision', name: 'Baja visión', effect: 'Ve mal: lleva la página al 200 %, así que le cabe la mitad en la pantalla.', where: 'navegador' },
  { id: 'temblor', name: 'Temblor en las manos', effect: 'Le tiemblan las manos: a veces pulsa lo que está al lado.', where: 'navegador' },
  { id: 'solo-teclado', name: 'Solo teclado', effect: 'No usa el ratón ni toca la pantalla: se mueve con el tabulador, Intro y las flechas.', where: 'navegador' },
  { id: 'poca-paciencia', name: 'Poca paciencia', effect: 'Tiene poca paciencia: si no lo encuentra pronto, lo deja.', where: 'navegador' },
  { id: 'lee-mal', name: 'Lee con dificultad', effect: 'Le cuesta leer: se salta los textos largos y se queda con las palabras sueltas.', where: 'texto' },
  { id: 'poca-soltura', name: 'Poca soltura con la tecnología', effect: 'No se maneja bien con la tecnología: no conoce los iconos ni los gestos habituales.', where: 'texto' },
  { id: 'desconfia', name: 'Desconfía', effect: 'Desconfía: no da datos si no ve claro para qué, y se va ante lo que le parece raro.', where: 'texto' },
  { id: 'se-distrae', name: 'Se distrae', effect: 'Se distrae: deja las cosas a medias y vuelve más tarde sin acordarse de dónde estaba.', where: 'texto' },
];

const IDS = new Set(GHOST_LIMITATIONS.map((l) => l.id));
/** Patience when «poca paciencia» is ticked. */
const LOW_PATIENCE = 12;
const MAX_GOALS = 5;
const MAX_PATIENCE = 80;
const MODELS: GhostModel[] = ['haiku', 'sonnet', 'opus'];
/** What changes who the person is: changing it empties the pool of people, who no longer fit. */
export const IDENTITY_FIELDS = ['description', 'limitations', 'limits', 'language'] as const;

export type GhostProfile = {
  id: number;
  name: string;
  description: string;
  limitations: LimitationId[];
  limits: string;
  device: Device;
  network: NetworkSpeed;
  patience: number;
  language: string;
  model: GhostModel;
  /** Its usual goals: a study that doesn't say what it tries uses these. */
  goals: GhostGoal[];
  /** The people studies draw from, made the first time they're needed. */
  people: Persona[];
  /** Proposed by Opus and not yet accepted: no study can use it. */
  proposed: boolean;
  createdAt: string;
  updatedAt: string;
};

const now = () => new Date().toISOString();
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

/** Known ids only, once each; «móvil viejo» brings «móvil» and «red lenta» with it. */
export function normalizeLimitations(raw: unknown): LimitationId[] {
  const ids = new Set((Array.isArray(raw) ? raw : []).filter((id): id is LimitationId => IDS.has(id)));
  if (ids.has('movil-viejo')) (ids.add('movil'), ids.add('red-lenta'));
  return GHOST_LIMITATIONS.map((l) => l.id).filter((id) => ids.has(id));
}

/** The fields the browser limitations decide: the ticks rule over the device and the network. */
export function applyLimitations(p: { limitations: LimitationId[]; patience: number }): { device: Device; network: NetworkSpeed; patience: number } {
  const has = new Set(p.limitations);
  return {
    device: has.has('movil') ? 'mobile' : 'desktop',
    network: has.has('red-lenta') ? 'slow' : 'normal',
    patience: has.has('poca-paciencia') ? Math.min(p.patience, LOW_PATIENCE) : p.patience,
  };
}

/** What the browser does about a ghost's limitations (device, network and patience go apart). */
export function browserLimits(limitations: LimitationId[] | undefined): Pick<BrowserOptions, 'slowCpu' | 'zoom' | 'tremor' | 'keyboardOnly'> {
  const has = new Set(limitations ?? []);
  return {
    ...(has.has('movil-viejo') ? { slowCpu: true } : {}),
    ...(has.has('baja-vision') ? { zoom: 2 } : {}),
    ...(has.has('temblor') ? { tremor: 14 } : {}),
    ...(has.has('solo-teclado') ? { keyboardOnly: true } : {}),
  };
}

function normalizeGoals(raw: unknown): GhostGoal[] {
  return (Array.isArray(raw) ? raw : [])
    .map((g: any) => ({ goal: text(g?.goal, 300), success: text(g?.success, 300) }))
    .filter((g) => g.goal)
    .slice(0, MAX_GOALS);
}

function normalizePeople(raw: unknown): Persona[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((p: any) => p && typeof p === 'object')
    .map((p: any) => ({ name: text(p.name, 60) || 'Sin nombre', age: clampInt(p.age, 5, 110, 40), bio: text(p.bio, 600), quirk: text(p.quirk, 300) }));
}

const toProfile = (r: any): GhostProfile => ({
  id: Number(r.id),
  name: String(r.name),
  description: String(r.description),
  limitations: normalizeLimitations(JSON.parse(String(r.limitations))),
  limits: String(r.limits),
  device: r.device === 'mobile' ? 'mobile' : 'desktop',
  network: r.network === 'slow' ? 'slow' : 'normal',
  patience: Number(r.patience),
  language: String(r.language),
  model: MODELS.includes(r.model) ? r.model : 'haiku',
  goals: normalizeGoals(JSON.parse(String(r.goals))),
  people: normalizePeople(JSON.parse(String(r.people))),
  proposed: !!r.proposed,
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

/** The fields a profile can be given, checked; what's missing comes from `base`. */
function clean(input: Partial<GhostProfile>, base: GhostProfile | null): Omit<GhostProfile, 'id' | 'createdAt' | 'updatedAt'> {
  const pick = <K extends keyof GhostProfile>(k: K) => (input[k] !== undefined ? input[k] : base?.[k]);
  const name = text(pick('name'), 80);
  if (!name) throw new BusError('ponle un nombre al perfil');
  let limitations = normalizeLimitations(pick('limitations'));
  const patience = clampInt(pick('patience'), 5, MAX_PATIENCE, 30);
  // Raising the patience by hand over the low mark unticks «poca paciencia».
  if (input.patience !== undefined && input.limitations === undefined && patience > LOW_PATIENCE) limitations = limitations.filter((id) => id !== 'poca-paciencia');
  const language = String(pick('language') ?? '');
  return {
    name,
    description: text(pick('description'), 3000),
    limitations,
    limits: text(pick('limits'), 1000),
    ...applyLimitations({ limitations, patience }),
    language: /^[a-z]{2}(-[A-Z]{2})?$/.test(language) ? language : 'es-ES',
    model: MODELS.includes(pick('model') as GhostModel) ? (pick('model') as GhostModel) : 'haiku',
    goals: normalizeGoals(pick('goals')),
    people: normalizePeople(pick('people')),
    proposed: !!pick('proposed'),
  };
}

/** The project's profiles, in its database (`ghost_profiles`). */
export class GhostProfiles {
  bus: Bus;
  constructor(bus: Bus) {
    this.bus = bus;
  }
  private get db() {
    return this.bus.db;
  }

  list(opts: { proposed?: boolean } = {}): GhostProfile[] {
    const all = this.db.prepare('SELECT * FROM ghost_profiles ORDER BY id').all().map(toProfile);
    return opts.proposed === undefined ? all : all.filter((p) => p.proposed === opts.proposed);
  }

  get(id: number): GhostProfile {
    const r = this.db.prepare('SELECT * FROM ghost_profiles WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el perfil ${id}`);
    return toProfile(r);
  }

  /** The profile, or null if it was removed. */
  find(id: number): GhostProfile | null {
    const r = this.db.prepare('SELECT * FROM ghost_profiles WHERE id = ?').get(id);
    return r ? toProfile(r) : null;
  }

  create(input: Partial<GhostProfile>): GhostProfile {
    const p = clean(input, null);
    const at = now();
    const id = Number(
      this.db
        .prepare('INSERT INTO ghost_profiles (name, description, limitations, limits, device, network, patience, language, model, goals, people, proposed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(p.name, p.description, JSON.stringify(p.limitations), p.limits, p.device, p.network, p.patience, p.language, p.model, JSON.stringify(p.goals), JSON.stringify(p.people), p.proposed ? 1 : 0, at, at).lastInsertRowid,
    );
    return this.get(id);
  }

  /** Changing who the person is empties the pool (`peopleCleared`); studies keep their copies. */
  update(id: number, patch: Partial<GhostProfile>): { profile: GhostProfile; peopleCleared: boolean } {
    const before = this.get(id);
    const next = clean(patch, before);
    const changed = IDENTITY_FIELDS.some((k) => JSON.stringify(next[k]) !== JSON.stringify(before[k]));
    // Who they are changed: nobody in the pool fits any more, whoever the editor kept.
    const peopleCleared = changed && (before.people.length > 0 || next.people.length > 0);
    if (changed) next.people = [];
    this.db
      .prepare('UPDATE ghost_profiles SET name = ?, description = ?, limitations = ?, limits = ?, device = ?, network = ?, patience = ?, language = ?, model = ?, goals = ?, people = ?, proposed = ?, updated_at = ? WHERE id = ?')
      .run(next.name, next.description, JSON.stringify(next.limitations), next.limits, next.device, next.network, next.patience, next.language, next.model, JSON.stringify(next.goals), JSON.stringify(next.people), next.proposed ? 1 : 0, now(), id);
    return { profile: this.get(id), peopleCleared };
  }

  remove(id: number) {
    this.get(id);
    this.db.prepare('DELETE FROM ghost_profiles WHERE id = ?').run(id);
  }

  /** A proposed profile, accepted: studies can use it now. */
  accept(id: number): GhostProfile {
    this.get(id);
    this.db.prepare('UPDATE ghost_profiles SET proposed = 0, updated_at = ? WHERE id = ?').run(now(), id);
    return this.get(id);
  }

  /** New people for its pool (made for a study that needed more). */
  addPeople(id: number, people: Persona[]) {
    const p = this.find(id);
    if (!p) return;
    this.db.prepare('UPDATE ghost_profiles SET people = ?, updated_at = ? WHERE id = ?').run(JSON.stringify([...p.people, ...normalizePeople(people)]), now(), id);
  }
}

/** Whether a study's copy is still its profile as it is now (who, limitations, language): only then it draws from and adds to its pool. */
export function fitsProfile(t: GhostType, p: GhostProfile): boolean {
  const copy = profileToType(p, t.count, null);
  return t.who === copy.who && t.limits === copy.limits && t.language === copy.language && JSON.stringify(t.limitations ?? []) === JSON.stringify(copy.limitations);
}

/** A profile as one of a study's types: its own copy, with no people yet (they're drawn at launch). */
export function profileToType(p: GhostProfile, count: number, goals: GhostGoal[] | null): GhostType {
  const own = goals?.length ? goals : p.goals;
  const effects = p.limitations.map((id) => GHOST_LIMITATIONS.find((l) => l.id === id)!.effect);
  return {
    name: p.name,
    who: p.description,
    wants: own.map((g) => g.goal).join('; '),
    knows: '',
    limits: [...effects, p.limits].filter(Boolean).join(' '),
    patterns: '',
    goals: own,
    count,
    device: p.device,
    network: p.network,
    patience: p.patience,
    language: p.language,
    model: p.model,
    people: [],
    profileId: p.id,
    limitations: [...p.limitations],
  };
}
