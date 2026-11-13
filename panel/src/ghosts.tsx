import { useEffect, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { ago, api, duration, SidePanel, url, type State } from './shared.tsx';
import './styles/ghosts.css';

/**
 * Fantasmas (specs/fantasmas.md): simulated users that try the product with a browser, without
 * the code. The studies on the left; on the right, the open one as its status asks: being
 * prepared, a draft to review (the product, the user types, the environment), going (each ghost
 * with its last screen), or its report with the actions to pass to the Chat.
 */

type Goal = { goal: string; success: string };
type Persona = { name: string; age: number; bio: string; quirk: string };
type GType = {
  name: string;
  who: string;
  wants: string;
  knows: string;
  limits: string;
  patterns: string;
  goals: Goal[];
  count: number;
  device: 'mobile' | 'desktop';
  network: 'normal' | 'slow';
  patience: number;
  language: string;
  model: 'haiku' | 'sonnet' | 'opus';
  people?: Persona[];
};
type Env = { url: string; start: string; setup: string; allow: string[]; notes: string; perGhost: boolean };
type Status = 'preparing' | 'draft' | 'running' | 'aggregating' | 'done' | 'failed' | 'cancelled';
type Finding = { title: string; kind: 'fallo' | 'friccion' | 'opinion' | 'bien'; detail: string; runs: number[]; evidence: { run: number; step: number; shot?: string | null }[] };
type Action = { id: number; title: string; why: string; findings: number[]; priority: 'alta' | 'normal' | 'baja'; message: string; sentAt: string | null; conversationId: number | null };
type GoalCount = { goal: string; logrado: number; 'a medias': number; no: number; rendido: number };
type Metrics = {
  ghosts: number;
  finished: number;
  failed: number;
  gaveUp: number;
  avgActions: number;
  techErrors: number;
  goalsMet: number;
  goalsTotal: number;
  byType: { type: string; n: number; goals: GoalCount[] }[];
  compare: { type: string; goal: string; before: string; now: string }[] | null;
};
type Study = {
  id: number;
  title: string;
  note: string;
  total: number;
  status: Status;
  error: string | null;
  pitch: string;
  summary: string;
  env: Env;
  types: GType[];
  parallel: number;
  headline: string;
  report: string;
  findings: Finding[];
  actions: Action[];
  metrics: Metrics | null;
  parentId: number | null;
  steps: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
type Verdict = { goals: { goal: string; result: Result; how: string }[]; feeling: string; opinions: string[] };
type Result = 'logrado' | 'a medias' | 'no' | 'rendido';
type Run = {
  id: number;
  typeIdx: number;
  typeName: string;
  n: number;
  persona: Persona;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  verdict: Verdict | null;
  error: string | null;
  actions: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastShot: string | null;
  notes: number;
};
type Tech = { kind: string; text: string };
type Step = { id: number; n: number; kind: 'action' | 'note' | 'end'; action: string; detail: string; url: string; title: string; shot: string | null; tech: Tech[]; noteKind: string | null; createdAt: string };
type ListItem = { id: number; title: string; status: Status; total: number; createdAt: string; finishedAt: string | null; headline: string; parentId: number | null; done: number; ghosts: number };
type View = { study: Study; runs: Run[]; busy: string | null; parent: { id: number; title: string } | null; chrome: boolean };

const STATUS: Record<Status, string> = { preparing: 'preparando', draft: 'para revisar', running: 'en marcha', aggregating: 'escribiendo el informe', done: 'terminada', failed: 'falló', cancelled: 'cancelada' };
const RESULT: Record<Result, string> = { logrado: 'lo logra', 'a medias': 'a medias', no: 'no lo logra', rendido: 'se rinde' };
const KIND: Record<Finding['kind'], string> = { fallo: 'Fallo', friccion: 'Fricción', opinion: 'Opinión (hipótesis)', bien: 'Funciona bien' };
const GOING: Status[] = ['preparing', 'running', 'aggregating'];
const shot = (studyId: number, file: string) => url(`/api/ghosts/${studyId}/shots/${file}`);
const href = (doc: string) => `#/ghosts/f/${encodeURIComponent(doc)}`;

/** `doc`: the study open («12»), and maybe one of its ghosts («12.34»). */
export function GhostsView(props: { state: State; version: number; doc: string | null; select: (doc: string | null) => void }) {
  const [list, setList] = useState<ListItem[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [studyId, runId] = (props.doc ?? '').split('.').map((n) => Number(n) || null);
  useEffect(() => {
    api<ListItem[]>('/api/ghosts').then(setList, () => setList([]));
  }, [props.version]);
  // On arrival with nothing open: the latest.
  useEffect(() => {
    if (!props.doc && list?.length && matchMedia('(min-width: 721px)').matches) props.select(String(list[0].id));
  }, [list, props.doc]);
  const going = list?.some((s) => GOING.includes(s.status));
  return (
    <main class={`ghosts ${studyId ? 'has-doc' : ''}`}>
      <nav class="ghosts-list" aria-label="Tandas de fantasmas">
        <button class="primary ghosts-new" onClick={() => setCreating(true)} disabled={going} title={going ? 'Hay una tanda en marcha' : 'Opus lee el proyecto y te propone la tanda'}>
          + Nueva tanda
        </button>
        {!list && <p class="meta">Cargando…</p>}
        {list && !list.length && (
          <p class="meta ghosts-intro">
            Usuarios simulados que prueban el producto con un navegador, como personas reales y sin ver el código. Te dicen dónde se atascan, qué no entienden y qué falla; el informe propone qué hacer y se lo pasas al Chat.
          </p>
        )}
        <ul>
          {list?.map((s) => (
            <li key={s.id}>
              <a href={href(String(s.id))} class={s.id === studyId ? 'active' : ''} aria-current={s.id === studyId ? 'page' : undefined}>
                <span class="ghosts-list-title">{s.title}</span>
                <span class="meta">
                  <span class={`ghost-status is-${s.status}`}>{STATUS[s.status]}</span> · {s.ghosts ? `${s.done}/${s.ghosts}` : `${s.total}`} fantasmas · {ago(s.createdAt)}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <section class="ghosts-main">
        {studyId ? (
          <StudyView id={studyId} runId={runId} version={props.version} select={props.select} />
        ) : (
          <p class="meta ghosts-empty">{list?.length ? 'Elige una tanda.' : 'Empieza con «Nueva tanda».'}</p>
        )}
      </section>
      {creating && <NewStudy close={() => setCreating(false)} created={(id) => (setCreating(false), props.select(String(id)))} />}
    </main>
  );
}

function NewStudy(props: { close: () => void; created: (id: number) => void }) {
  const [note, setNote] = useState('');
  const [total, setTotal] = useState(20);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      props.created((await api<Study>('/api/ghosts', { note, total })).id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <SidePanel title="Nueva tanda de fantasmas" close={props.close} config>
      <div class="ghost-form">
        <p>
          Opus lee el proyecto (solo lee) y te propone: un resumen del producto, los tipos de usuario con sus objetivos y cómo se comportan, y dónde jugarán los fantasmas. Lo revisas y lo cambias antes de lanzar nada.
        </p>
        <label>
          <span>Qué quieres probar <span class="meta">(opcional)</span></span>
          <textarea rows={4} value={note} placeholder="Por ejemplo: el alta de una familia nueva y la primera semana usando el asistente" onInput={(e) => setNote(e.currentTarget.value)} />
        </label>
        <label>
          Cuántos fantasmas en total
          <input type="number" min={1} max={100} value={total} onInput={(e) => setTotal(Number(e.currentTarget.value) || 1)} />
          <span class="meta">De 1 a 100. Con decenas se ven las frecuencias: «31 de 40 se pierden en el pago».</span>
        </label>
        {error && <p class="error">{error}</p>}
        <div class="actions">
          <button class="primary" onClick={go} disabled={busy}>
            Preparar la tanda
          </button>
        </div>
      </div>
    </SidePanel>
  );
}

function StudyView(props: { id: number; runId: number | null; version: number; select: (doc: string | null) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<View>(`/api/ghosts/${props.id}`).then((v) => (setView(v), setError('')), (e) => setError((e as Error).message));
  }, [props.id, props.version]);
  if (!view || view.study.id !== props.id) return <p class="meta">{error || 'Cargando…'}</p>;
  const s = view.study;
  const act = async (what: string, body: unknown = {}, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    try {
      const r = await api<any>(`/api/ghosts/${s.id}/${what}`, body);
      if (what === 'repeat') props.select(String(r.id));
      else if (what === 'remove') props.select(null);
      else if (r?.study) setView(r);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div class="study">
      <a class="specs-back" href="#/ghosts" onClick={(e) => (e.preventDefault(), props.select(null))}>
        ← Todas las tandas
      </a>
      <div class="study-head">
        <div>
          <h1>{s.title}</h1>
          <p class="meta">
            <span class={`ghost-status is-${s.status}`}>{STATUS[s.status]}</span> · {s.total} fantasmas · creada {ago(s.createdAt)}
            {s.startedAt && s.status !== 'draft' ? ` · ${duration(s.startedAt, s.finishedAt)}` : ''}
            {view.parent && (
              <>
                {' · repite '}
                <a href={href(String(view.parent.id))}>«{view.parent.title}»</a>
              </>
            )}
          </p>
        </div>
        <div class="study-tools">
          {GOING.includes(s.status) && (
            <button onClick={() => act('cancel', {}, '¿Cancelar la tanda? Lo que esté haciendo cada fantasma se corta.')}>Cancelar</button>
          )}
          {s.status === 'done' && (
            <button onClick={() => act('repeat')} title="Una tanda nueva con los mismos tipos, las mismas personas y el mismo entorno, para comparar">
              Repetir la tanda
            </button>
          )}
          {!GOING.includes(s.status) && (
            <button class="link danger" onClick={() => act('remove', {}, `¿Borrar «${s.title}» con sus fantasmas y capturas?`)}>
              Borrar
            </button>
          )}
        </div>
      </div>
      {error && <p class="error">{error}</p>}
      {s.error && s.status !== 'cancelled' && (
        <div class="ghost-callout bad">
          <p>{s.error}</p>
          {s.status === 'failed' && !s.types.length && <button onClick={() => act('retry')}>Reintentar la preparación</button>}
          {s.status === 'failed' && view.runs.some((r) => r.status === 'done') && <button onClick={() => act('report')}>Rehacer el informe</button>}
        </div>
      )}
      {s.status === 'preparing' && <Working title="Opus está leyendo el proyecto para proponerte la tanda" steps={s.steps} />}
      {s.status === 'draft' && <Draft view={view} onSaved={setView} launch={() => act('launch')} />}
      {['running', 'aggregating', 'done', 'cancelled', 'failed'].includes(s.status) && s.types.length > 0 && view.runs.length > 0 && (
        <Results view={view} send={(action) => act('send', { action })} open={(run) => props.select(`${s.id}.${run}`)} />
      )}
      {s.status === 'running' && view.busy && <Working title={view.busy} steps={[]} />}
      {props.runId && <GhostPanel studyId={s.id} runId={props.runId} version={props.version} close={() => props.select(String(s.id))} />}
    </div>
  );
}

function Working(props: { title: string; steps: string[] }) {
  return (
    <div class="ghost-working">
      <p>
        <span class="ghost-pulse" aria-hidden="true" /> {props.title}…
      </p>
      {props.steps.length > 0 && (
        <ol class="chat-steps live" start={Math.max(1, props.steps.length - 5)}>
          {props.steps.slice(-6).map((x, i) => (
            <li key={props.steps.length - 6 + i}>{x}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ── The draft ─────────────────────────────────────────────────────────────

function Draft(props: { view: View; onSaved: (v: View) => void; launch: () => void }) {
  const s = props.view.study;
  const [d, setD] = useState({ title: s.title, summary: s.summary, pitch: s.pitch, env: s.env, types: s.types, parallel: s.parallel });
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // What the server changed (a type rewritten by Opus) comes in, unless the person is editing.
  useEffect(() => {
    if (!dirty) setD({ title: s.title, summary: s.summary, pitch: s.pitch, env: s.env, types: s.types, parallel: s.parallel });
  }, [s]);
  const edit = (patch: Partial<typeof d>) => (setD({ ...d, ...patch }), setDirty(true));
  const setType = (i: number, t: GType) => edit({ types: d.types.map((x, k) => (k === i ? t : x)) });
  const save = async (): Promise<boolean> => {
    setSaving(true);
    try {
      await api(`/api/ghosts/${s.id}/update`, d);
      setDirty(false);
      setError('');
      props.onSaved(await api<View>(`/api/ghosts/${s.id}`));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const ai = async (index: number | null, instruction: string) => {
    if (dirty && !(await save())) return;
    try {
      await api(`/api/ghosts/${s.id}/type`, { index, instruction });
      props.onSaved(await api<View>(`/api/ghosts/${s.id}`));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const total = d.types.reduce((n, t) => n + t.count, 0);
  const rounds = Math.ceil(total / Math.max(1, d.parallel));
  const busy = props.view.busy;
  return (
    <div class="draft">
      <p class="meta draft-lead">Revísalo antes de lanzar: es lo que van a ser y a hacer los fantasmas. Puedes cambiarlo todo a mano, o pedirle a Opus que cambie un tipo con una frase.</p>

      <section class="draft-section">
        <h2>El producto</h2>
        <label>
          Título de la tanda
          <input value={d.title} onInput={(e) => edit({ title: e.currentTarget.value })} />
        </label>
        <label>
          Lo que entendió Opus del producto
          <textarea rows={8} value={d.summary} onInput={(e) => edit({ summary: e.currentTarget.value })} />
          <span class="meta">Si se equivoca aquí, se equivoca en todo lo demás. Los fantasmas no lo leen: es para preparar y para el informe.</span>
        </label>
        <label>
          Lo que sabe un usuario antes de entrar
          <textarea rows={2} value={d.pitch} onInput={(e) => edit({ pitch: e.currentTarget.value })} />
          <span class="meta">Es lo único del producto que sabe cada fantasma, como si se lo hubiera contado un amigo.</span>
        </label>
      </section>

      <section class="draft-section">
        <h2>
          Tipos de usuario <span class="count">{d.types.length}</span>
        </h2>
        <div class="ghost-types">
          {d.types.map((t, i) => (
            <TypeCard key={i} t={t} onChange={(x) => setType(i, x)} remove={() => edit({ types: d.types.filter((_, k) => k !== i) })} ai={(text) => ai(i, text)} busy={!!busy} />
          ))}
        </div>
        <AddType ai={(text) => ai(null, text)} busy={!!busy} />
        {busy && <Working title={busy} steps={[]} />}
      </section>

      <section class="draft-section">
        <h2>Dónde juegan</h2>
        {d.env.notes && <div class="ghost-callout wait"><Markdown text={d.env.notes} /></div>}
        <label>
          Dirección donde empiezan
          <input class="mono" value={d.env.url} onInput={(e) => edit({ env: { ...d.env, url: e.currentTarget.value } })} placeholder="http://127.0.0.1:{port}/" />
          <span class="meta">Puede llevar {'{port}'}: el puerto libre que Foreman le da a la copia que levanta el comando de abajo.</span>
        </label>
        <label>
          <span>Comando que levanta una copia aislada <span class="meta">(vacío si la dirección ya está en marcha)</span></span>
          <textarea class="mono" rows={3} value={d.env.start} onInput={(e) => edit({ env: { ...d.env, start: e.currentTarget.value } })} />
          <span class="meta">Corre en la raíz del repo con FOREMAN_GHOST_PORT y FOREMAN_GHOST_DIR (una carpeta vacía de la tanda, para sus datos). Foreman lo para al terminar.</span>
        </label>
        {d.env.start && (
          <label class="check">
            <input type="checkbox" checked={d.env.perGhost} onChange={(e) => edit({ env: { ...d.env, perGhost: e.currentTarget.checked } })} />
            <span>
              Una copia para cada fantasma
              <span class="meta"> — cuando en una compartida se mezclarían sus datos (todos con la misma cuenta, el mismo hogar). Cada uno tiene su puerto y su carpeta; tarda más en arrancar.</span>
            </span>
          </label>
        )}
        <label>
          <span>Comando por fantasma <span class="meta">(opcional)</span></span>
          <textarea class="mono" rows={2} value={d.env.setup} onInput={(e) => edit({ env: { ...d.env, setup: e.currentTarget.value } })} />
          <span class="meta">Con FOREMAN_GHOST_N y FOREMAN_GHOST_NAME; su última línea es la dirección de entrada de ese fantasma (una invitación, una cuenta de prueba).</span>
        </label>
        <label>
          <span>Otras webs que pueden visitar <span class="meta">(una por línea; el resto se bloquea)</span></span>
          <textarea class="mono" rows={2} value={d.env.allow.join('\n')} onInput={(e) => edit({ env: { ...d.env, allow: e.currentTarget.value.split('\n').map((x) => x.trim()).filter(Boolean) } })} />
        </label>
        <label>
          Notas para ti
          <textarea rows={3} value={d.env.notes} onInput={(e) => edit({ env: { ...d.env, notes: e.currentTarget.value } })} />
        </label>
      </section>

      <div class="draft-launch">
        <div>
          <strong>{total} fantasmas</strong>
          <span class="meta">
            {' '}· de{' '}
            <select value={d.parallel} onChange={(e) => edit({ parallel: Number(e.currentTarget.value) })} aria-label="Cuántos a la vez">
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n} en {n}
                </option>
              ))}
            </select>{' '}
            · unos {rounds * 3} min · gastan cuota del plan
          </span>
          {d.env.start && (
            <p class="meta">
              Al lanzar, Foreman ejecuta en la raíz del repo{d.env.perGhost ? ', una vez por fantasma' : ''}: <code>{d.env.start}</code>
            </p>
          )}
          {!props.view.chrome && <p class="error">No encuentro Chrome en esta máquina: los fantasmas lo necesitan.</p>}
        </div>
        <div class="actions">
          {dirty && (
            <button onClick={save} disabled={saving}>
              Guardar cambios
            </button>
          )}
          <button class="primary" disabled={saving || !!busy || !d.types.length || !props.view.chrome} onClick={async () => (!dirty || (await save())) && props.launch()}>
            Lanzar
          </button>
        </div>
      </div>
      {error && <p class="error">{error}</p>}
    </div>
  );
}

function TypeCard(props: { t: GType; onChange: (t: GType) => void; remove: () => void; ai: (text: string) => void; busy: boolean }) {
  const { t } = props;
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [phrase, setPhrase] = useState('');
  const set = (patch: Partial<GType>) => props.onChange({ ...t, ...patch });
  const field = (key: 'who' | 'wants' | 'knows' | 'limits' | 'patterns', label: string) => (
    <label>
      {label}
      <textarea rows={2} value={t[key]} onInput={(e) => set({ [key]: e.currentTarget.value } as Partial<GType>)} />
    </label>
  );
  return (
    <article class="ghost-type">
      <div class="ghost-type-top">
        <div class="ghost-type-name">
          {open ? <input value={t.name} onInput={(e) => set({ name: e.currentTarget.value })} aria-label="Nombre del tipo" /> : <h3>{t.name}</h3>}
          <p class="meta">{t.who}</p>
        </div>
        <div class="ghost-count" aria-label="Cuántos fantasmas de este tipo">
          <button onClick={() => set({ count: Math.max(1, t.count - 1) })} aria-label="Uno menos">
            −
          </button>
          <strong>{t.count}</strong>
          <button onClick={() => set({ count: Math.min(100, t.count + 1) })} aria-label="Uno más">
            +
          </button>
        </div>
      </div>
      <ul class="ghost-traits">
        <li>{t.device === 'mobile' ? 'Móvil' : 'Ordenador'}</li>
        {t.network === 'slow' && <li>Conexión lenta</li>}
        <li>Paciencia: {t.patience} acciones</li>
        <li>{t.language}</li>
        <li>{t.model === 'haiku' ? 'Haiku' : t.model === 'sonnet' ? 'Sonnet' : 'Opus'}</li>
        {t.people?.length ? <li>{t.people.length} personas ya creadas</li> : null}
      </ul>
      <ol class="ghost-goals">
        {t.goals.map((g, i) => (
          <li key={i}>
            {g.goal} <span class="meta">— lo logra si {g.success.charAt(0).toLowerCase() + g.success.slice(1)}</span>
          </li>
        ))}
      </ol>
      {open && (
        <div class="ghost-type-edit">
          {field('who', 'Quién es')}
          {field('wants', 'Qué quiere')}
          {field('knows', 'Qué sabe y qué no')}
          {field('limits', 'Sus limitaciones')}
          {field('patterns', 'Cómo se comporta')}
          <fieldset>
            <legend>Objetivos</legend>
            {t.goals.map((g, i) => (
              <div class="ghost-goal-edit" key={i}>
                <input value={g.goal} placeholder="Lo que quiere hacer" onInput={(e) => set({ goals: t.goals.map((x, k) => (k === i ? { ...x, goal: e.currentTarget.value } : x)) })} />
                <input value={g.success} placeholder="Cómo se ve que lo logra" onInput={(e) => set({ goals: t.goals.map((x, k) => (k === i ? { ...x, success: e.currentTarget.value } : x)) })} />
                <button class="link" onClick={() => set({ goals: t.goals.filter((_, k) => k !== i) })} disabled={t.goals.length === 1} aria-label="Quitar el objetivo">
                  ×
                </button>
              </div>
            ))}
            {t.goals.length < 5 && (
              <button class="link" onClick={() => set({ goals: [...t.goals, { goal: '', success: '' }] })}>
                + Otro objetivo
              </button>
            )}
          </fieldset>
          <div class="ghost-type-grid">
            <label>
              Dispositivo
              <select value={t.device} onChange={(e) => set({ device: e.currentTarget.value as GType['device'] })}>
                <option value="mobile">Móvil</option>
                <option value="desktop">Ordenador</option>
              </select>
            </label>
            <label>
              Conexión
              <select value={t.network} onChange={(e) => set({ network: e.currentTarget.value as GType['network'] })}>
                <option value="normal">Normal</option>
                <option value="slow">Lenta</option>
              </select>
            </label>
            <label>
              Paciencia (acciones)
              <input type="number" min={5} max={80} value={t.patience} onInput={(e) => set({ patience: Number(e.currentTarget.value) || 30 })} />
            </label>
            <label>
              Idioma
              <input value={t.language} onInput={(e) => set({ language: e.currentTarget.value })} />
            </label>
            <label>
              Modelo
              <select value={t.model} onChange={(e) => set({ model: e.currentTarget.value as GType['model'] })}>
                <option value="haiku">Haiku</option>
                <option value="sonnet">Sonnet</option>
                <option value="opus">Opus</option>
              </select>
            </label>
          </div>
        </div>
      )}
      {asking && (
        <form
          class="ghost-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (!phrase.trim()) return;
            props.ai(phrase);
            setPhrase('');
            setAsking(false);
          }}
        >
          <input value={phrase} autoFocus placeholder="Por ejemplo: más desconfiado, que no quiera dar su email" onInput={(e) => setPhrase(e.currentTarget.value)} />
          <button class="primary" disabled={!phrase.trim() || props.busy}>
            Cambiar
          </button>
        </form>
      )}
      <div class="ghost-type-foot">
        <button class="link" onClick={() => setOpen(!open)}>
          {open ? 'Cerrar' : 'Editar'}
        </button>
        <button class="link" onClick={() => setAsking(!asking)} disabled={props.busy}>
          Cambiar con una frase
        </button>
        <button class="link danger" onClick={props.remove}>
          Quitar
        </button>
      </div>
    </article>
  );
}

function AddType(props: { ai: (text: string) => void; busy: boolean }) {
  const [text, setText] = useState('');
  return (
    <form
      class="ghost-ask add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        props.ai(text);
        setText('');
      }}
    >
      <input value={text} placeholder="Añadir un tipo: descríbelo en una frase («un adolescente que lo usa para sus abuelos»)" onInput={(e) => setText(e.currentTarget.value)} />
      <button disabled={!text.trim() || props.busy}>Añadir</button>
    </form>
  );
}

// ── Going, and the report ─────────────────────────────────────────────────

function Results(props: { view: View; send: (action: number | 'all') => void; open: (run: number) => void }) {
  const { study: s, runs } = props.view;
  const m = s.metrics;
  const unsent = s.actions.filter((a) => !a.sentAt).length;
  const ended = runs.filter((r) => ['done', 'failed', 'cancelled'].includes(r.status)).length;
  return (
    <div class="results">
      {s.status === 'aggregating' && <Working title="Opus está agrupando lo que les ha pasado y escribiendo el informe" steps={[]} />}
      {s.headline && <p class="ghost-headline">{s.headline}</p>}
      {m && (
        <dl class="ghost-numbers">
          <div>
            <dt>Objetivos logrados</dt>
            <dd>
              {m.goalsMet} <small>de {m.goalsTotal}</small>
            </dd>
          </div>
          <div>
            <dt>Se rindieron</dt>
            <dd>
              {m.gaveUp} <small>de {m.finished}</small>
            </dd>
          </div>
          <div>
            <dt>Acciones de media</dt>
            <dd>{m.avgActions}</dd>
          </div>
          <div>
            <dt>Errores técnicos</dt>
            <dd>{m.techErrors}</dd>
          </div>
        </dl>
      )}
      {m && <GoalBars metrics={m} />}
      {m?.compare && m.compare.length > 0 && (
        <section class="results-section">
          <h2>Frente a la tanda anterior</h2>
          <table class="ghost-compare">
            <thead>
              <tr>
                <th>Tipo</th>
                <th>Objetivo</th>
                <th>Antes</th>
                <th>Ahora</th>
              </tr>
            </thead>
            <tbody>
              {m.compare.map((c, i) => (
                <tr key={i}>
                  <td>{c.type}</td>
                  <td>{c.goal}</td>
                  <td>{c.before}</td>
                  <td>
                    <strong>{c.now}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {s.actions.length > 0 && (
        <section class="results-section">
          <div class="results-section-head">
            <h2>Qué proponen</h2>
            {unsent > 1 && (
              <button class="primary" onClick={() => props.send('all')}>
                Pasar todas al Chat
              </button>
            )}
          </div>
          <ol class="ghost-actions">
            {s.actions.map((a) => (
              <li key={a.id} class={`prio-${a.priority}`}>
                <div>
                  <strong>{a.title}</strong> <span class={`ghost-prio ${a.priority}`}>{a.priority}</span>
                  <p class="meta">{a.why}</p>
                </div>
                {a.sentAt ? (
                  <a href={`#/chat/c/${a.conversationId}`} class="ghost-sent">
                    Pasada al Chat ›
                  </a>
                ) : (
                  <button onClick={() => props.send(a.id)}>Pasar al Chat</button>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {s.findings.length > 0 && (
        <section class="results-section">
          <h2>Lo que les ha pasado</h2>
          <ul class="ghost-findings">
            {s.findings.map((f, i) => (
              <li key={i} class={`kind-${f.kind}`}>
                <div class="finding-head">
                  <span class={`ghost-kind ${f.kind}`}>{KIND[f.kind]}</span>
                  <strong>{f.title}</strong>
                  <span class="meta">
                    {f.runs.length} de {runs.length}
                  </span>
                </div>
                <p>{f.detail}</p>
                {f.evidence.length > 0 && (
                  <div class="finding-evidence">
                    {f.evidence.map((e, k) => {
                      const r = runs.find((x) => x.id === e.run);
                      return (
                        <a key={k} href={href(`${s.id}.${e.run}.${e.step}`)} title={`Paso ${e.step} de ${r?.persona.name ?? `fantasma ${e.run}`}`}>
                          {e.shot ? <img src={shot(s.id, e.shot)} alt="" loading="lazy" /> : <span class="finding-noshot meta">sin pantalla</span>}
                          <span class="meta">
                            {r?.persona.name ?? `#${e.run}`} · paso {e.step}
                          </span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {s.report && (
        <section class="results-section">
          <details open={!s.findings.length}>
            <summary>
              <h2>El informe completo</h2>
            </summary>
            <div class="ghost-report">
              <Markdown text={s.report} />
            </div>
          </details>
        </section>
      )}
      <section class="results-section">
        <h2>
          Los fantasmas <span class="count">{ended}/{runs.length}</span>
        </h2>
        <div class="ghost-grid">
          {runs.map((r) => (
            <GhostCard key={r.id} run={r} studyId={s.id} patience={s.types[r.typeIdx]?.patience ?? 30} open={() => props.open(r.id)} />
          ))}
        </div>
      </section>
    </div>
  );
}

/** Per type, each goal as a bar: how many got it, half, not, gave up. */
function GoalBars(props: { metrics: Metrics }) {
  const parts: [Result, string][] = [
    ['logrado', 'ok'],
    ['a medias', 'half'],
    ['no', 'no'],
    ['rendido', 'quit'],
  ];
  return (
    <div class="goal-bars">
      {props.metrics.byType.map((t) => (
        <div key={t.type} class="goal-type">
          <h3>
            {t.type} <span class="meta">{t.n} terminados</span>
          </h3>
          {t.goals.map((g) => {
            const total = g.logrado + g['a medias'] + g.no + g.rendido;
            return (
              <div key={g.goal} class="goal-row">
                <span class="goal-name">{g.goal}</span>
                <span class="goal-bar" role="img" aria-label={parts.map(([k]) => `${g[k]} ${RESULT[k]}`).join(', ')}>
                  {total ? parts.map(([k, cls]) => (g[k] ? <i key={k} class={cls} style={{ flexGrow: g[k] }} title={`${g[k]} ${RESULT[k]}`} /> : null)) : <i class="none" />}
                </span>
                <span class="goal-score">
                  {g.logrado}/{total}
                </span>
              </div>
            );
          })}
        </div>
      ))}
      <p class="goal-legend meta">
        <i class="ok" /> lo logra <i class="half" /> a medias <i class="no" /> no lo logra <i class="quit" /> se rinde
      </p>
    </div>
  );
}

function GhostCard(props: { run: Run; studyId: number; patience: number; open: () => void }) {
  const r = props.run;
  const used = Math.min(1, r.actions / Math.max(1, props.patience));
  return (
    <button class={`ghost-card is-${r.status}`} onClick={props.open}>
      <div class="ghost-shot">
        {r.lastShot ? <img src={shot(props.studyId, r.lastShot)} alt="" loading="lazy" /> : <span class="meta">{r.status === 'queued' ? 'esperando turno' : '…'}</span>}
      </div>
      <div class="ghost-card-body">
        <strong>
          {r.persona.name}, {r.persona.age}
        </strong>
        <span class="meta">{r.typeName}</span>
        <span class="ghost-patience" title={`${r.actions} de ${props.patience} acciones de paciencia`}>
          <i style={{ width: `${used * 100}%` }} />
        </span>
        <span class="ghost-card-foot">
          {r.verdict ? (
            r.verdict.goals.map((g, i) => (
              <span key={i} class={`ghost-dot ${g.result.replace(' ', '-')}`} title={`${g.goal}: ${RESULT[g.result]}`} />
            ))
          ) : (
            <span class="meta">{r.status === 'running' ? `${r.actions} acciones` : r.status === 'failed' ? 'falló' : r.status === 'cancelled' ? 'cancelado' : ''}</span>
          )}
          {r.notes > 0 && <span class="meta">✎ {r.notes}</span>}
        </span>
      </div>
    </button>
  );
}

/** One ghost: who it is, how it went, and each step with what it saw. */
function GhostPanel(props: { studyId: number; runId: number; version: number; close: () => void }) {
  const [data, setData] = useState<{ run: Run; steps: Step[]; type: GType | null } | null>(null);
  const [error, setError] = useState('');
  const [big, setBig] = useState<string | null>(null);
  const step = Number((location.hash.match(/\.(\d+)\.(\d+)$/) ?? [])[2]) || null;
  useEffect(() => {
    api<{ run: Run; steps: Step[]; type: GType | null }>(`/api/ghost-runs/${props.runId}`).then(setData, (e) => setError((e as Error).message));
  }, [props.runId, props.version]);
  useEffect(() => {
    if (step && data) document.getElementById(`ghost-step-${step}`)?.scrollIntoView({ block: 'center' });
  }, [step, !!data]);
  if (!data) return <SidePanel title="Fantasma" close={props.close}>{error || 'Cargando…'}</SidePanel>;
  const { run: r, steps, type: t } = data;
  return (
    <SidePanel title={`${r.persona.name}, ${r.persona.age}`} close={props.close}>
      <div class="ghost-panel">
        <p class="meta">
          {r.typeName} · {r.status === 'done' ? 'terminó' : r.status === 'running' ? 'en marcha' : r.status === 'queued' ? 'esperando turno' : r.status === 'failed' ? 'falló' : 'cancelado'}
          {r.startedAt ? ` · ${duration(r.startedAt, r.finishedAt)}` : ''} · {r.actions} acciones
        </p>
        <p>
          {r.persona.bio} <em>{r.persona.quirk}</em>
        </p>
        {r.error && <p class="error">{r.error}</p>}
        {r.verdict ? (
          <div class="ghost-verdict">
            <ul>
              {r.verdict.goals.map((g, i) => (
                <li key={i}>
                  <span class={`ghost-dot ${g.result.replace(' ', '-')}`} /> <strong>{g.goal}</strong>: {RESULT[g.result]}
                  <p class="meta">{g.how}</p>
                </li>
              ))}
            </ul>
            {r.verdict.feeling && <blockquote>{r.verdict.feeling}</blockquote>}
            {r.verdict.opinions.length > 0 && (
              <>
                <h3>Lo que opina <span class="meta">(hipótesis, no hechos)</span></h3>
                <ul>
                  {r.verdict.opinions.map((o, i) => (
                    <li key={i}>{o}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : (
          t && (
            <ol class="ghost-goals">
              {t.goals.map((g, i) => (
                <li key={i}>{g.goal}</li>
              ))}
            </ol>
          )
        )}
        <h3>Paso a paso</h3>
        <ol class="ghost-steps">
          {steps.map((x) => (
            <li key={x.id} id={`ghost-step-${x.n}`} class={`step-${x.kind} ${x.noteKind ? `note-${x.noteKind}` : ''} ${x.n === step ? 'is-target' : ''}`}>
              <span class="step-n">{x.n}</span>
              <div>
                {x.kind === 'action' ? (
                  <>
                    <p>
                      <strong>{x.action}</strong> {x.detail}
                    </p>
                    <p class="meta">{x.title || x.url}</p>
                    {x.tech.length > 0 && (
                      <ul class="step-tech" title="Lo técnico: el fantasma no lo ve">
                        {x.tech.map((tt, i) => (
                          <li key={i}>
                            {tt.kind}: {tt.text}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <p>
                    <span class="ghost-kind">{x.kind === 'end' ? 'Se rinde' : KIND[(x.noteKind ?? 'friccion') as Finding['kind']] ?? x.noteKind}</span> {x.detail}
                  </p>
                )}
              </div>
              {x.shot && (
                <button class="step-shot" onClick={() => setBig(x.shot)} aria-label={`Ver la pantalla del paso ${x.n}`}>
                  <img src={shot(props.studyId, x.shot)} alt="" loading="lazy" />
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
      {big && (
        <div class="ghost-lightbox" role="dialog" aria-label="Pantalla" onClick={() => setBig(null)}>
          <img src={shot(props.studyId, big)} alt="" />
        </div>
      )}
    </SidePanel>
  );
}
