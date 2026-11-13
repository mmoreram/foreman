import { useEffect, useState } from 'preact/hooks';
import { api, Chip, SidePanel, STATUS_LABEL, type State, type Status } from './shared.tsx';

/**
 * What lets the crew work on its own and be trusted: the project's checks and lessons (in
 * Configuración), the catalog of agents (from the Agentes tab) and the recipes (their own tab).
 * See specs/comprobaciones.md, lecciones.md, catalogo.md and recetas.md.
 */

// ── Lessons and checks ──────────────────────────────────────────────

type Lesson = { id: number; ticketId: number | null; agent: string; cause: 'checks' | 'reopened' | 'failed' | 'own'; text: string; status: 'proposed' | 'approved' | 'discarded'; createdAt: string };
type Check = { name: string; run: string; timeout: number; agents?: string[]; paths?: string[]; cwd?: string };

const CAUSE: Record<Lesson['cause'], string> = {
  checks: 'fallaron las comprobaciones',
  reopened: 'lo reabriste',
  failed: 'se cerró como fallido',
  own: 'la propuso el agente',
};

/** The lessons the crew proposed, to approve or discard, and the approved ones every prompt carries. */
export function LessonsCard(props: { version: number; open?: (id: number) => void }) {
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState('');
  const load = () => api<{ lessons: Lesson[] }>('/api/lessons').then((r) => setLessons(r.lessons), (e) => setError((e as Error).message));
  useEffect(() => void load(), [props.version]);
  const decide = async (id: number, decision: 'approve' | 'discard', text?: string) => {
    setError('');
    try {
      setLessons((await api<{ lessons: Lesson[] }>(`/api/lessons/${id}`, { decision, text })).lessons);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const add = async (e: Event) => {
    e.preventDefault();
    try {
      setLessons((await api<{ lessons: Lesson[] }>('/api/lessons', { text: adding })).lessons);
      setAdding('');
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!lessons) return <p class="meta">{error || 'Cargando…'}</p>;
  const proposed = lessons.filter((l) => l.status === 'proposed');
  const approved = lessons.filter((l) => l.status === 'approved');
  return (
    <div class="lessons">
      <p class="meta">
        Cuando un ticket se complica (fallan las comprobaciones o lo reabres), el agente propone lo que ha aprendido. Las que apruebas las leen todos los agentes del
        proyecto y el Chat en cada ejecución.
      </p>
      {proposed.length > 0 && (
        <>
          <h3>Por revisar</h3>
          <ul class="lesson-list">
            {proposed.map((l) => (
              <ProposedLesson key={l.id} lesson={l} decide={decide} open={props.open} />
            ))}
          </ul>
        </>
      )}
      <h3>Aprobadas {approved.length > 0 && <span class="count">{approved.length}</span>}</h3>
      {approved.length ? (
        <ul class="lesson-list">
          {approved.map((l) => (
            <li key={l.id} class="lesson">
              <p>{l.text}</p>
              <div class="lesson-foot">
                <span class="meta">
                  {l.agent === 'human' ? 'Escrita por ti' : <Chip id={l.agent} />}
                  {l.ticketId && (
                    <>
                      {' '}
                      · <a href={`#/board/t/${l.ticketId}`}>#{l.ticketId}</a>
                    </>
                  )}
                </span>
                <button class="link" onClick={() => decide(l.id, 'discard')}>
                  Quitar
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p class="meta">Todavía ninguna.</p>
      )}
      <form class="lesson-add" onSubmit={add}>
        <input value={adding} maxLength={500} placeholder="Añadir una tú: «Los textos del panel, siempre en español»" onInput={(e) => setAdding(e.currentTarget.value)} />
        <button disabled={!adding.trim()}>Añadir</button>
      </form>
      {error && <p class="error">{error}</p>}
    </div>
  );
}

function ProposedLesson(props: { lesson: Lesson; decide: (id: number, d: 'approve' | 'discard', text?: string) => void; open?: (id: number) => void }) {
  const l = props.lesson;
  const [text, setText] = useState(l.text);
  return (
    <li class="lesson is-proposed">
      <textarea rows={2} value={text} maxLength={500} onInput={(e) => setText(e.currentTarget.value)} aria-label="Lección" />
      <div class="lesson-foot">
        <span class="meta">
          <Chip id={l.agent} /> · {CAUSE[l.cause]}
          {l.ticketId && (
            <>
              {' '}
              en <a href={`#/board/t/${l.ticketId}`}>#{l.ticketId}</a>
            </>
          )}
        </span>
        <span class="lesson-actions">
          <button class="primary" disabled={!text.trim()} onClick={() => props.decide(l.id, 'approve', text)}>
            Aprobar
          </button>
          <button onClick={() => props.decide(l.id, 'discard')}>Descartar</button>
        </span>
      </div>
    </li>
  );
}

/** The project's checks, as written in its foreman.json. */
export function ChecksCard(props: { checks: Check[]; configFile: string }) {
  if (!props.checks.length)
    return (
      <div class="checks-card">
        <p class="meta">
          Ninguna. Con comprobaciones, Foreman pasa los tests (o lo que digas) antes de dejar cerrar como hecho un ticket que ha cambiado ficheros, y su salida
          queda en el cierre. Se ponen en <code>{props.configFile}</code>:
        </p>
        <pre class="check-output">{`"checks": [
  { "name": "tests", "run": "npm test" },
  { "name": "tipos", "run": "npx tsc --noEmit", "paths": ["src/"] }
]`}</pre>
      </div>
    );
  return (
    <div class="checks-card">
      <ul class="check-list">
        {props.checks.map((c) => (
          <li key={c.name}>
            <strong>{c.name}</strong> <code>{c.run}</code>
            <span class="meta">
              {' '}
              · hasta {c.timeout} s{c.paths && <> · si se toca {c.paths.join(', ')}</>}
              {c.agents && <> · solo {c.agents.join(', ')}</>}
            </span>
          </li>
        ))}
      </ul>
      <p class="meta">
        Antes de que un ticket que ha cambiado ficheros se cierre como hecho. Si fallan, el agente ve la salida y sigue con él. Se cambian en{' '}
        <code>{props.configFile}</code>.
      </p>
    </div>
  );
}

// ── Catalog ─────────────────────────────────────────────────────────

type CatalogItem = { id: string; name: string; pitch: string; fits: string; description: string; model: string; browser: boolean; added: string | null };

/** Roles ready to add, from the Agentes tab. */
export function CatalogPanel(props: { close: () => void; added: (id: string) => void }) {
  const [data, setData] = useState<{ catalog: CatalogItem[]; editable: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ catalog: CatalogItem[]; editable: boolean }>('/api/catalog').then(setData, (e) => setError((e as Error).message));
  }, []);
  const add = async (id: string) => {
    setBusy(id);
    setError('');
    try {
      const r = await api<{ id: string }>('/api/agents/catalog', { id });
      props.added(r.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };
  return (
    <SidePanel config title="Catálogo de agentes" close={props.close}>
      <p class="meta">
        Roles ya escritos. Al añadir uno se copia al proyecto con su papel, y lo puedes cambiar como cualquier otro agente. Los que llevan 🧭 tienen el navegador de
        Foreman para probar la web.
      </p>
      {data && !data.editable && <p class="meta">Este proyecto es de antes de Foreman: su configuración se cambia a mano, no desde el panel.</p>}
      {error && <p class="error">{error}</p>}
      {!data && !error && <p class="meta">Cargando…</p>}
      <ul class="catalog-list">
        {data?.catalog.map((c) => (
          <li key={c.id} class="catalog-item">
            <div class="catalog-head">
              <strong>
                {c.name}
                {c.browser && (
                  <span title="Con el navegador de Foreman" aria-label="Con navegador">
                    {' '}
                    🧭
                  </span>
                )}
              </strong>
              <span class="meta">{c.fits}</span>
            </div>
            <p>{c.pitch}</p>
            <details>
              <summary class="meta">Lo que leen los demás</summary>
              <p class="meta">{c.description}</p>
            </details>
            <div class="catalog-foot">
              <span class="meta">{c.model === 'opus' ? 'Opus' : c.model === 'haiku' ? 'Haiku' : 'Sonnet'}</span>
              {c.added ? (
                <span class="meta">
                  Ya está: <Chip id={c.added} />
                </span>
              ) : null}
              <button class={c.added ? '' : 'primary'} disabled={!data.editable || busy !== null} onClick={() => add(c.id)}>
                {busy === c.id ? 'Añadiendo…' : c.added ? 'Añadir otro' : 'Añadir'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </SidePanel>
  );
}

// ── Recipes ─────────────────────────────────────────────────────────

type RecipeParam = { id: string; label: string; hint?: string; required: boolean };
type RecipeStep = { key: string; agent: string; title: string; why: string; context?: string; doneWhen: string[]; after?: string[] };
type Recipe = {
  id: string;
  name: string;
  description: string;
  params: RecipeParam[];
  steps: RecipeStep[];
  builtin: boolean;
  plan: { key: string; title: string; hint: string; agent: string | null }[];
};
type RunTicket = { id: number; title: string; status: Status; outcome: string | null; owner: string };
type Run = { id: number; recipeId: string; name: string; params: Record<string, string>; tickets: RunTicket[]; startedBy: string; startedAt: string };
type RecipesData = { recipes: Recipe[]; runs: Run[] };

const when = (iso: string) => new Date(iso).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A step's text with its blanks: what the person typed, or ‹the blank's name›. */
function filled(text: string, r: Recipe, values: Record<string, string> = {}): string {
  return text.replace(/\{\{\s*([a-z0-9_-]+)\s*\}\}/gi, (m, k) => values[k]?.trim() || `‹${r.params.find((p) => p.id === k)?.label ?? k}›`);
}

/** The order a recipe's steps run in, in words: «a la vez que…», «después de…». */
function stepOrder(r: Recipe, i: number): string {
  const s = r.steps[i];
  const after = s.after ?? (i ? [r.steps[i - 1].key] : []);
  if (!after.length) return i ? 'a la vez' : 'empieza';
  const names = after.map((k) => r.steps.findIndex((x) => x.key === k) + 1).map((n) => `${n}`);
  return `después del ${names.join(' y del ')}`;
}

/** Chains of tickets with parameters: run one now, see what they did. */
export function RecipesView(props: { state: State; version: number; open: (id: number) => void }) {
  const [data, setData] = useState<RecipesData | null>(null);
  const [error, setError] = useState('');
  const [running, setRunning] = useState<Recipe | null>(null);
  useEffect(() => {
    api<RecipesData>('/api/recipes').then(setData, (e) => setError((e as Error).message));
  }, [props.version]);
  const remove = async (r: Recipe) => {
    if (!confirm(`¿Borrar la receta «${r.name}»? Lo que ya lanzó se queda.`)) return;
    try {
      await api(`/api/recipes/${r.id}/delete`, {});
      setData(await api<RecipesData>('/api/recipes'));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (!data) return <main class="recipes"><p class="meta">{error || 'Cargando…'}</p></main>;
  return (
    <main class="recipes">
      {running && (
        <RunRecipe
          recipe={running}
          state={props.state}
          close={() => setRunning(null)}
          done={async (first) => {
            setRunning(null);
            setData(await api<RecipesData>('/api/recipes'));
            props.open(first);
          }}
        />
      )}
      <p class="meta recipes-intro">
        Una receta es una cadena de tickets que se repite, con sus huecos para rellenar. Al lanzarla se abren todos a la vez, y cada uno empieza cuando acaban los que
        necesita. Para guardar una nueva, pídesela al Chat («guarda esto como receta»); para que se lance sola, prográmala desde el Chat en el autopilot.
      </p>
      {error && <p class="error">{error}</p>}
      <div class="recipe-grid">
        {data.recipes.map((r) => {
          const missing = r.plan.filter((p) => !p.agent);
          return (
            <section class="recipe-card" key={r.id}>
              <div class="recipe-head">
                <h2>{r.name}</h2>
                <span class="meta">{r.builtin ? 'De Foreman' : 'Del proyecto'}</span>
              </div>
              {r.description && <p class="meta">{r.description}</p>}
              <ol class="recipe-steps">
                {r.plan.map((p, i) => (
                  <li key={p.key}>
                    <span class="recipe-step-title">{filled(p.title, r)}</span>
                    <span class="meta">
                      {p.agent ? <Chip id={p.agent} /> : <span class="pill wait">falta {p.hint}</span>} · {stepOrder(r, i)}
                    </span>
                  </li>
                ))}
              </ol>
              {missing.length > 0 && (
                <p class="meta">
                  Nadie del equipo es {missing.map((m) => `«${m.hint}»`).join(' ni ')}: al lanzarla eliges a quién se lo das, o añádelo desde el{' '}
                  <a href="#/agents">catálogo</a>.
                </p>
              )}
              <div class="actions">
                <button class="primary" onClick={() => setRunning(r)}>
                  Lanzar
                </button>
                {!r.builtin && (
                  <button class="link" onClick={() => remove(r)}>
                    Borrar
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
      {data.runs.length > 0 && (
        <>
          <h2 class="recipes-runs-title">Lanzadas</h2>
          <ul class="recipe-runs">
            {data.runs.map((run) => (
              <li key={run.id}>
                <div class="meta">
                  <strong>{run.name}</strong> · {when(run.startedAt)}
                  {Object.values(run.params).some((v) => v && v !== '(sin indicar)') && <> · {Object.values(run.params).filter((v) => v !== '(sin indicar)').join(' · ')}</>}
                </div>
                <ul class="loop-tickets">
                  {run.tickets.map((t) => (
                    <li key={t.id}>
                      <span class={`badge status-${t.status}`}>{t.status === 'done' ? (t.outcome === 'done' ? 'hecho' : t.outcome) : STATUS_LABEL[t.status]}</span>{' '}
                      <button class="link" onClick={() => props.open(t.id)}>
                        <span class="ref">#{t.id}</span> {t.title}
                      </button>{' '}
                      <Chip id={t.owner} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

function RunRecipe(props: { recipe: Recipe; state: State; close: () => void; done: (firstTicket: number) => void }) {
  const r = props.recipe;
  const [params, setParams] = useState<Record<string, string>>({});
  const [assign, setAssign] = useState<Record<string, string>>(() => Object.fromEntries(r.plan.map((p) => [p.key, p.agent ?? ''])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const agents = props.state.agents.filter((a) => !a.machine);
  const ready = r.params.every((p) => !p.required || params[p.id]?.trim()) && r.plan.every((p) => assign[p.key]);
  const run = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const out = await api<{ tickets: number[] }>('/api/recipes/run', { id: r.id, params, assign });
      props.done(out.tickets[0]);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <SidePanel title={`Lanzar «${r.name}»`} close={props.close}>
      <form class="side-form" onSubmit={run}>
        {r.description && <p class="meta">{r.description}</p>}
        {r.params.map((p) => (
          <label key={p.id}>
            {p.label}
            {!p.required && <span class="meta"> (opcional)</span>}
            <input value={params[p.id] ?? ''} placeholder={p.hint ?? ''} required={p.required} onInput={(e) => setParams({ ...params, [p.id]: e.currentTarget.value })} />
          </label>
        ))}
        <fieldset class="recipe-assign">
          <legend>Quién hace cada paso</legend>
          {r.plan.map((p, i) => (
            <label key={p.key}>
              <span>
                {i + 1}. {filled(p.title, r, params)}
              </span>
              <select value={assign[p.key]} onChange={(e) => setAssign({ ...assign, [p.key]: e.currentTarget.value })}>
                <option value="">Elige…</option>
                {agents.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
        {error && <p class="error">{error}</p>}
        <div class="side-actions">
          <button class="primary" disabled={busy || !ready}>
            {busy ? 'Abriendo…' : `Abrir ${r.steps.length} ${r.steps.length === 1 ? 'ticket' : 'tickets'}`}
          </button>
          <button type="button" onClick={props.close}>
            Cancelar
          </button>
        </div>
      </form>
    </SidePanel>
  );
}
