import { BusError, type Bus, type Ticket } from './bus.ts';
import type { Config } from './config.ts';

/**
 * Recipes (specs/recetas.md): a chain of tickets the project does again and again (a release, a
 * client's onboarding, an SEO audit), with parameters. Running one opens its tickets at once, each
 * waiting for the ones before it («after»), so the board shows the whole chain and the dispatcher
 * starts each step when its turn comes. Foreman brings a few; the project saves its own (from the
 * Chat, with save_recipe). They can also go in the autopilot.
 */
export type RecipeParam = { id: string; label: string; hint?: string; required: boolean };
export type RecipeStep = {
  key: string;
  /**
   * Who does it: an agent's id, a role of the catalog («qa»: the project's agent made from it) or
   * «@planner», the first planner. Resolved when it runs; the person can change it then.
   */
  agent: string;
  title: string;
  why: string;
  context?: string;
  doneWhen: string[];
  limits?: string;
  /** Keys of the steps it waits for. Missing: the one before it. [] starts at once. */
  after?: string[];
};
export type Recipe = { id: string; name: string; description: string; params: RecipeParam[]; steps: RecipeStep[]; builtin: boolean; createdBy: string; updatedAt: string | null };
export type RecipeRun = { id: number; recipeId: string; name: string; params: Record<string, string>; tickets: number[]; startedBy: string; startedAt: string };

export const RECIPE_LIMITS = { steps: 12, params: 10, name: 60, description: 600, text: 4000 };
const PLANNER = '@planner';

export const BUILTIN_RECIPES: Omit<Recipe, 'builtin' | 'createdBy' | 'updatedAt'>[] = [
  {
    id: 'revisar-y-probar',
    name: 'Revisar y probar un cambio',
    description: 'El revisor lee el cambio y el QA lo prueba en el navegador, a la vez. Para lo grande o delicado antes de darlo por bueno.',
    params: [
      { id: 'cambio', label: 'Qué cambio', hint: 'El ticket o lo que se ha hecho: «el nuevo checkout (#212)»', required: true },
      { id: 'url', label: 'Dónde probarlo', hint: 'http://localhost:5173/checkout', required: true },
    ],
    steps: [
      {
        key: 'revision',
        agent: 'revisor',
        title: 'Revisar {{cambio}}',
        why: 'Antes de darlo por bueno, alguien que no lo ha hecho tiene que leerlo buscando lo que falla.',
        doneWhen: ['Cada hallazgo tiene su fichero, su línea y un caso que lo demuestra', 'Hay un veredicto: se puede quedar, o qué hay que arreglar'],
        after: [],
      },
      {
        key: 'prueba',
        agent: 'qa',
        title: 'Probar {{cambio}} en el navegador',
        why: 'Comprobar que funciona para una persona, en escritorio y en móvil, no solo que pasan los tests.',
        context: 'Dónde probarlo: {{url}}',
        doneWhen: ['Probado el camino feliz y los casos que rompen, con capturas', 'Lo que falla tiene sus pasos para reproducirlo'],
        after: [],
      },
    ],
  },
  {
    id: 'auditoria-seo',
    name: 'Auditoría SEO',
    description: 'El SEO repasa la web y deja la lista de cambios por impacto; el redactor escribe los textos que hagan falta.',
    params: [{ id: 'url', label: 'Web', hint: 'https://…', required: true }],
    steps: [
      {
        key: 'auditoria',
        agent: 'seo',
        title: 'Auditoría SEO de {{url}}',
        why: 'Saber qué impide que la web se encuentre y qué mejoraría más, por orden de impacto.',
        doneWhen: ['Lista de problemas ordenada por impacto, cada uno con la página y el cambio exacto', 'Lo que es de código, pedido a quien le toca'],
      },
      {
        key: 'textos',
        agent: 'redactor',
        title: 'Textos SEO para {{url}}',
        why: 'La auditoría ha dejado títulos, descripciones o contenidos por escribir.',
        context: 'Parte de la auditoría del paso anterior: su cierre dice qué textos hacen falta.',
        doneWhen: ['Cada texto pedido en la auditoría, escrito en el tono de la marca y puesto donde va'],
      },
    ],
  },
  {
    id: 'sacar-version',
    name: 'Preparar una versión',
    description: 'Revisión de lo que entra, prueba de los flujos principales y notas de la versión, antes de que la persona despliegue.',
    params: [
      { id: 'version', label: 'Versión', hint: '1.4.0', required: true },
      { id: 'url', label: 'Dónde probarla', hint: 'http://localhost:3000', required: false },
    ],
    steps: [
      {
        key: 'revision',
        agent: 'revisor',
        title: 'Revisar lo que entra en la {{version}}',
        why: 'Antes de sacar la versión, revisar los cambios desde la anterior buscando lo que pueda romper.',
        context: 'Los cambios desde la última versión: git log desde su etiqueta, o los tickets cerrados desde el último deploy.',
        doneWhen: ['Revisados los cambios desde la versión anterior', 'Lo grave, pedido a quien le toca antes de seguir'],
        after: [],
      },
      {
        key: 'prueba',
        agent: 'qa',
        title: 'Probar los flujos principales para la {{version}}',
        why: 'Que lo que más se usa sigue funcionando antes de publicar.',
        context: 'Dónde probarla: {{url}}',
        doneWhen: ['Probados los flujos principales en escritorio y móvil, con capturas'],
        after: [],
      },
      {
        key: 'notas',
        agent: 'docs',
        title: 'Notas de la versión {{version}}',
        why: 'Contar qué cambia para quien usa el producto.',
        doneWhen: ['Notas escritas en palabras de quien usa el producto, con lo nuevo, lo cambiado y lo arreglado'],
        after: ['revision', 'prueba'],
      },
    ],
  },
];

/** {{param}} → its value. Unknown names stay as they are. */
export function fill(text: string, params: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z0-9_-]+)\s*\}\}/gi, (m, k) => (k in params ? params[k] : m));
}

/** Who a step's `agent` is in this project, or null. */
export function resolveAgent(config: Config, hint: string): string | null {
  if (hint === PLANNER) return config.planners[0] ?? null;
  const own = config.agents.filter((a) => !a.machine);
  return own.find((a) => a.id === hint)?.id ?? own.find((a) => a.catalog === hint)?.id ?? null;
}

const slug = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** Checks a recipe as an agent or the panel sends it. */
export function checkRecipe(raw: any): Omit<Recipe, 'builtin' | 'createdBy' | 'updatedAt'> {
  if (!raw || typeof raw !== 'object') throw new BusError('la receta tiene que ser un objeto');
  const text = (v: unknown, what: string, max = RECIPE_LIMITS.text, required = true) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (required && !s) throw new BusError(`falta «${what}»`);
    if (s.length > max) throw new BusError(`«${what}»: como mucho ${max} caracteres`);
    return s;
  };
  const name = text(raw.name, 'name', RECIPE_LIMITS.name);
  const id = (typeof raw.id === 'string' && raw.id.trim()) || slug(name);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new BusError('«id»: minúsculas, números y guiones');
  const params: RecipeParam[] = (raw.params ?? []).map((p: any, i: number) => {
    const pid = text(p?.id, `params[${i}].id`, 30);
    if (!/^[a-z0-9_-]+$/i.test(pid)) throw new BusError(`params[${i}].id: letras, números, _ y -`);
    return { id: pid, label: text(p?.label, `params[${i}].label`, 80), ...(p?.hint ? { hint: text(p.hint, `params[${i}].hint`, 200, false) } : {}), required: p?.required !== false };
  });
  if (params.length > RECIPE_LIMITS.params) throw new BusError(`como mucho ${RECIPE_LIMITS.params} parámetros`);
  if (new Set(params.map((p) => p.id)).size !== params.length) throw new BusError('hay dos parámetros con el mismo id');
  if (!Array.isArray(raw.steps) || !raw.steps.length) throw new BusError('falta «steps», con al menos un paso');
  if (raw.steps.length > RECIPE_LIMITS.steps) throw new BusError(`como mucho ${RECIPE_LIMITS.steps} pasos`);
  const keys = new Set<string>();
  const steps: RecipeStep[] = raw.steps.map((s: any, i: number) => {
    const key = (typeof s?.key === 'string' && s.key.trim()) || `paso-${i + 1}`;
    if (keys.has(key)) throw new BusError(`dos pasos con la clave «${key}»`);
    const after = s?.after === undefined ? undefined : Array.isArray(s.after) ? s.after.map(String) : null;
    if (after === null) throw new BusError(`steps[${i}].after: una lista de claves de pasos anteriores`);
    for (const k of after ?? []) if (!keys.has(k)) throw new BusError(`steps[${i}].after: «${k}» no es un paso anterior`);
    keys.add(key);
    const doneWhen = Array.isArray(s?.doneWhen ?? s?.done_when) ? (s.doneWhen ?? s.done_when).map((c: unknown) => String(c).trim()).filter(Boolean) : [];
    return {
      key,
      agent: text(s?.agent, `steps[${i}].agent`, 60),
      title: text(s?.title, `steps[${i}].title`, 200),
      why: text(s?.why, `steps[${i}].why`),
      ...(s?.context ? { context: text(s.context, `steps[${i}].context`, RECIPE_LIMITS.text, false) } : {}),
      doneWhen,
      ...(s?.limits ? { limits: text(s.limits, `steps[${i}].limits`, RECIPE_LIMITS.text, false) } : {}),
      ...(after ? { after } : {}),
    };
  });
  return { id, name, description: text(raw.description, 'description', RECIPE_LIMITS.description, false), params, steps };
}

export class RecipeStore {
  readonly bus: Bus;
  constructor(bus: Bus) {
    this.bus = bus;
  }

  list(): Recipe[] {
    const own = this.bus.db
      .prepare('SELECT * FROM recipes ORDER BY id')
      .all()
      .map((r) => ({ ...JSON.parse(String(r.body)), id: String(r.id), builtin: false, createdBy: String(r.created_by), updatedAt: String(r.updated_at) }) as Recipe);
    const builtin = BUILTIN_RECIPES.filter((b) => !own.some((o) => o.id === b.id)).map((b) => ({ ...b, builtin: true, createdBy: 'foreman', updatedAt: null }));
    return [...own, ...builtin];
  }

  get(id: string): Recipe {
    const r = this.list().find((x) => x.id === id);
    if (!r) throw new BusError(`no hay ninguna receta «${id}»`);
    return r;
  }

  /** Saves the project's own recipe (new, or replacing one with that id, also a built-in one). */
  save(raw: unknown, by: string): Recipe {
    const r = checkRecipe(raw);
    const { id, ...body } = r;
    const at = new Date().toISOString();
    this.bus.db
      .prepare('INSERT INTO recipes (id, body, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at')
      .run(id, JSON.stringify(body), by, at, at);
    return this.get(id);
  }

  /** Deletes a project recipe. A built-in one that was replaced comes back. */
  remove(id: string) {
    if (!Number(this.bus.db.prepare('DELETE FROM recipes WHERE id = ?').run(id).changes))
      throw new BusError(BUILTIN_RECIPES.some((b) => b.id === id) ? 'las recetas de Foreman no se borran' : `no hay ninguna receta «${id}»`);
  }

  /**
   * Who does each step here: the person's choice in `assign`, or the step's own. Missing
   * agents are null: the panel asks, and run refuses.
   */
  plan(recipe: Recipe, assign: Record<string, string> = {}) {
    return recipe.steps.map((s) => {
      const chosen = assign[s.key]?.trim();
      const agent = chosen ? (this.bus.config.agents.some((a) => a.id === chosen && !a.machine) ? chosen : null) : resolveAgent(this.bus.config, s.agent);
      return { key: s.key, title: s.title, hint: s.agent, agent };
    });
  }

  /** Opens the recipe's tickets, each waiting for the ones it needs. All or nothing. */
  run(id: string, params: Record<string, string>, assign: Record<string, string>, by: string): { run: RecipeRun; tickets: Ticket[] } {
    const recipe = this.get(id);
    const values: Record<string, string> = {};
    for (const p of recipe.params) {
      const v = String(params[p.id] ?? '').trim();
      if (!v && p.required) throw new BusError(`falta «${p.label}»`);
      values[p.id] = v || '(sin indicar)';
    }
    const plan = this.plan(recipe, assign);
    const missing = plan.filter((p) => !p.agent);
    if (missing.length)
      throw new BusError(
        `nadie del equipo hace ${missing.map((m) => `«${fill(m.title, values)}» (${m.hint})`).join(', ')}: elige a quién se lo das, o añade ese rol desde el catálogo`,
      );
    return this.bus.transaction(() => {
      const at = new Date().toISOString();
      const runId = Number(
        this.bus.db
          .prepare('INSERT INTO recipe_runs (recipe_id, name, params, tickets, started_by, started_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(recipe.id, recipe.name, JSON.stringify(values), '[]', by, at).lastInsertRowid,
      );
      const ids = new Map<string, number>();
      const tickets: Ticket[] = [];
      recipe.steps.forEach((s, i) => {
        const after = (s.after ?? (i ? [recipe.steps[i - 1].key] : [])).map((k) => ids.get(k)!);
        const t = this.bus.createTicket({
          from: by,
          to: plan[i].agent!,
          title: fill(s.title, values),
          why: fill(s.why, values),
          context: [fill(s.context ?? '', values), `Paso ${i + 1} de ${recipe.steps.length} de la receta «${recipe.name}».`].filter(Boolean).join('\n\n'),
          doneWhen: s.doneWhen.map((c) => fill(c, values)),
          limits: fill(s.limits ?? '', values),
          ...(after.length ? { after } : {}),
        });
        this.bus.db.prepare('UPDATE tickets SET recipe_run = ? WHERE id = ?').run(runId, t.id);
        ids.set(s.key, t.id);
        tickets.push(t);
      });
      this.bus.db.prepare('UPDATE recipe_runs SET tickets = ? WHERE id = ?').run(JSON.stringify(tickets.map((t) => t.id)), runId);
      return { run: this.runs(1)[0], tickets };
    });
  }

  runs(limit = 20): RecipeRun[] {
    return this.bus.db
      .prepare('SELECT * FROM recipe_runs ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r) => ({
        id: Number(r.id),
        recipeId: String(r.recipe_id),
        name: String(r.name),
        params: JSON.parse(String(r.params)),
        tickets: JSON.parse(String(r.tickets)),
        startedBy: String(r.started_by),
        startedAt: String(r.started_at),
      }));
  }
}

/** One recipe in a few lines, for a planner that may run it. */
export function recipeText(store: RecipeStore, r: Recipe): string {
  const plan = store.plan(r);
  return [
    `«${r.id}» ${r.name}${r.builtin ? ' (de Foreman)' : ''}: ${r.description || 'sin descripción'}`,
    r.params.length ? `  parámetros: ${r.params.map((p) => `${p.id}${p.required ? '' : '?'} (${p.label})`).join(', ')}` : '',
    ...plan.map((p, i) => `  ${i + 1}. ${p.title} → ${p.agent ?? `nadie (${p.hint}): pásale «assign»`}`),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Every recipe, for list_recipes. */
export function recipesText(store: RecipeStore): string {
  return store.list().map((r) => recipeText(store, r)).join('\n\n');
}

export { PLANNER as RECIPE_PLANNER };
