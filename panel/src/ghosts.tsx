import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ProfileEditor, ProfilesSection, type Profile, type ProfilesPayload } from './ghost-profiles.tsx';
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
type Env = { url: string; start: string; setup: string; allow: string[]; notes: string; perGhost: boolean; data: string; declared: boolean };
type Readiness = { ready: boolean; missing: { text: string; blocking: boolean; source: 'foreman' | 'opus' | 'env' }[] };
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
  doubtful?: number;
  stops?: { where: string; n: number; runs: number[] }[];
  techTop?: { text: string; n: number; runs: number[] }[];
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
  readiness: Readiness | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
type Verdict = { goals: { goal: string; result: Result; how: string; expected?: string; received?: string }[]; feeling: string; opinions: string[] };
type Review = {
  summary: string;
  goals: { goal: string; result: Result; expected: string; received: string; steps: number[] }[];
  issues: { kind: Finding['kind']; text: string; step: number | null }[];
  stoppedAt: string;
  route: string;
  consistent: boolean;
  integrity: string;
  proposals: string[];
};
type Result = 'logrado' | 'a medias' | 'no' | 'rendido';
type Run = {
  id: number;
  typeIdx: number;
  typeName: string;
  n: number;
  persona: Persona;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  verdict: Verdict | null;
  review: Review | null;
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
  const [profiles, setProfiles] = useState<ProfilesPayload | null>(null);
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [studyId, runId] = (props.doc ?? '').split('.').map((n) => Number(n) || null);
  useEffect(() => {
    api<ListItem[]>('/api/ghosts').then(setList, () => setList([]));
    api<ProfilesPayload>('/api/ghosts/profiles').then(setProfiles, () => setProfiles(null));
  }, [props.version]);
  const accepted = profiles?.profiles.filter((p) => !p.proposed) ?? [];
  // Where profiles can be copied from: the latest finished study, made before profiles existed or not.
  const lastStudy = list?.find((s) => s.status === 'done') ?? null;
  const editingProfile = typeof editing === 'number' ? profiles?.profiles.find((p) => p.id === editing) ?? null : null;
  // On arrival with nothing open: the latest.
  useEffect(() => {
    if (!props.doc && list?.length && matchMedia('(min-width: 721px)').matches) props.select(String(list[0].id));
  }, [list, props.doc]);
  const going = list?.some((s) => GOING.includes(s.status));
  return (
    <main class={`ghosts ${studyId ? 'has-doc' : ''}`}>
      <nav class="ghosts-list" aria-label="Tandas de fantasmas">
        <button
          class="primary ghosts-new"
          onClick={() => setCreating(true)}
          disabled={going || !accepted.length}
          title={going ? 'Hay una tanda en marcha' : !accepted.length ? 'Primero define los perfiles' : 'Eliges los perfiles y Opus prepara la tanda'}
        >
          + Nueva tanda
        </button>
        <ProfilesSection data={profiles} lastStudy={lastStudy} changed={setProfiles} open={setEditing} />
        {!!list?.length && <h2 class="ghosts-list-head">Tandas</h2>}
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
          <StudyView key={studyId} id={studyId} runId={runId} version={props.version} select={props.select} />
        ) : (
          <p class="meta ghosts-empty">{list?.length ? 'Elige una tanda.' : 'Empieza con «Nueva tanda».'}</p>
        )}
      </section>
      {creating && <NewStudy profiles={accepted} close={() => setCreating(false)} created={(id) => (setCreating(false), props.select(String(id)))} />}
      {editing !== null && profiles && (editing === 'new' || editingProfile) && (
        <ProfileEditor key={String(editing)} profile={editingProfile} limitations={profiles.limitations} close={() => setEditing(null)} saved={setProfiles} />
      )}
    </main>
  );
}

/** `total` shared among `n` profiles, as evenly as it goes; the rest to the first ones. */
function share(total: number, n: number): number[] {
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => Math.max(1, base + (i < total % n ? 1 : 0)));
}

function NewStudy(props: { profiles: Profile[]; close: () => void; created: (id: number) => void }) {
  const [note, setNote] = useState('');
  const [counts, setCounts] = useState<Record<number, number>>(() => Object.fromEntries(props.profiles.map((p, i) => [p.id, share(Math.max(20, props.profiles.length), props.profiles.length)[i]])));
  const [chosen, setChosen] = useState<number[]>(() => props.profiles.map((p) => p.id));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picked = props.profiles.filter((p) => chosen.includes(p.id));
  const total = picked.reduce((n, p) => n + (counts[p.id] ?? 1), 0);
  const all = picked.length === props.profiles.length;
  const toggle = (id: number, on: boolean) => setChosen(on ? [...chosen, id] : chosen.filter((x) => x !== id));
  const spread = (t: number) => {
    const parts = share(Math.max(t, picked.length), picked.length);
    setCounts({ ...counts, ...Object.fromEntries(picked.map((p, i) => [p.id, parts[i]])) });
  };
  const go = async () => {
    setBusy(true);
    try {
      props.created((await api<Study>('/api/ghosts', { note, profiles: picked.map((p) => ({ id: p.id, count: counts[p.id] ?? 1 })) })).id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <SidePanel title="Nueva tanda de fantasmas" close={props.close} config>
      <div class="ghost-form">
        <p>Eliges quién la prueba de entre tus perfiles y qué quieres probar. Opus lee el proyecto (solo lee), adapta los objetivos de cada perfil y prepara dónde jugarán los fantasmas. Lo revisas antes de lanzar nada.</p>
        <label>
          <span>Qué quieres probar <span class="meta">(opcional)</span></span>
          <textarea rows={4} value={note} placeholder="Por ejemplo: el alta de una familia nueva y la primera semana usando el asistente" onInput={(e) => setNote(e.currentTarget.value)} />
        </label>
        <fieldset class="ghost-pick">
          <legend>Perfiles</legend>
          <label class="check">
            <input type="checkbox" checked={all} onChange={(e) => setChosen(e.currentTarget.checked ? props.profiles.map((p) => p.id) : [])} />
            <span>Todos</span>
          </label>
          {props.profiles.map((p) => (
            <div class="ghost-pick-row" key={p.id}>
              <label class="check">
                <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => toggle(p.id, e.currentTarget.checked)} />
                <span>{p.name}</span>
              </label>
              {chosen.includes(p.id) && (
                <input type="number" min={1} max={100} value={counts[p.id] ?? 1} aria-label={`Fantasmas de «${p.name}»`} onInput={(e) => setCounts({ ...counts, [p.id]: Math.max(1, Number(e.currentTarget.value) || 1) })} />
              )}
            </div>
          ))}
        </fieldset>
        <label>
          Cuántos fantasmas en total
          <input type="number" min={picked.length || 1} max={100} value={total} disabled={!picked.length} onInput={(e) => spread(Number(e.currentTarget.value) || 1)} />
          <span class="meta">Se reparten a partes iguales entre los perfiles elegidos. De 1 a 100: con decenas se ven las frecuencias («31 de 40 se pierden en el pago»).</span>
        </label>
        {error && <p class="error">{error}</p>}
        <div class="actions">
          <button class="primary" onClick={go} disabled={busy || !picked.length || total > 100}>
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
          {s.status === 'failed' && !s.summary && !view.runs.length && <button onClick={() => act('retry')}>Reintentar la preparación</button>}
          {s.status === 'failed' && view.runs.some((r) => r.status === 'done') && <button onClick={() => act('report')}>Rehacer el informe</button>}
        </div>
      )}
      {s.status === 'preparing' && <Working title="Opus está leyendo el proyecto para proponerte la tanda" steps={s.steps} />}
      {s.status === 'draft' && <Draft view={view} onSaved={setView} launch={(force) => act('launch', { force })} recheck={() => act('recheck')} />}
      {['running', 'aggregating', 'done', 'cancelled', 'failed'].includes(s.status) && s.types.length > 0 && view.runs.length > 0 && (
        <Results view={view} send={(action) => act('send', { action })} open={(run) => props.select(`${s.id}.${run}`)} />
      )}
      {['running', 'aggregating'].includes(s.status) && view.busy && <Working title={view.busy} steps={[]} />}
      {props.runId && <GhostPanel studyId={s.id} runId={props.runId} version={props.version} close={() => props.select(String(s.id))} />}
    </div>
  );
}

type Tab<T extends string> = { id: T; label: string; count?: string | number; dot?: 'bad' | 'wait' | null };

/** The study's tabs: one row, sticky over the content; arrows move between them. */
function Tabs<T extends string>(props: { tabs: Tab<T>[]; value: T; set: (t: T) => void; label: string }) {
  const move = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = props.tabs.findIndex((t) => t.id === props.value);
    const next = props.tabs[(i + (e.key === 'ArrowRight' ? 1 : props.tabs.length - 1)) % props.tabs.length];
    props.set(next.id);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
    e.preventDefault();
  };
  return (
    <div class="study-tabs" role="tablist" aria-label={props.label} onKeyDown={move}>
      {props.tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          data-tab={t.id}
          id={`tab-${t.id}`}
          aria-selected={t.id === props.value}
          aria-controls={`pane-${t.id}`}
          tabIndex={t.id === props.value ? 0 : -1}
          class={t.id === props.value ? 'on' : ''}
          onClick={() => props.set(t.id)}
        >
          {t.label}
          {t.count !== undefined && <span class="study-tab-count">{t.count}</span>}
          {t.dot && <span class={`study-tab-dot ${t.dot}`} aria-label={t.dot === 'bad' ? 'algo bloquea' : 'falta algo'} />}
        </button>
      ))}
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

function Draft(props: { view: View; onSaved: (v: View) => void; launch: (force: boolean) => void; recheck: () => void }) {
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
  // What the server says is missing; a study from before it has none, and then only the copy counts.
  const readiness: Readiness = s.readiness ?? { ready: !!s.env.start, missing: s.env.start ? [] : [{ text: 'No hay una copia aislada del producto: los fantasmas usarían la dirección tal cual.', blocking: true, source: 'foreman' }] };
  const blocked = !readiness.ready;
  const [tab, setTab] = useState<'producto' | 'perfiles' | 'entorno'>('producto');
  return (
    <div class="draft">
      <Tabs
        label="Partes de la tanda"
        value={tab}
        set={setTab}
        tabs={[
          { id: 'producto', label: 'Producto' },
          { id: 'perfiles', label: 'Perfiles', count: d.types.length },
          { id: 'entorno', label: 'Entorno', dot: blocked ? 'bad' : readiness.missing.length ? 'wait' : null },
        ]}
      />
      {busy && <Working title={busy === 'comprobando el entorno' ? 'Opus vuelve a mirar el entorno de pruebas' : busy} steps={[]} />}

      {tab === 'producto' && (
      <section class="draft-section study-pane" role="tabpanel" id="pane-producto" aria-labelledby="tab-producto">
        <p class="pane-lead">Lo que Opus ha entendido del producto. Si se equivoca aquí, se equivoca en todo lo demás.</p>
        <label>
          Título de la tanda
          <input value={d.title} onInput={(e) => edit({ title: e.currentTarget.value })} />
        </label>
        <label>
          Lo que entendió Opus del producto
          <textarea rows={8} value={d.summary} onInput={(e) => edit({ summary: e.currentTarget.value })} />
          <span class="meta">Los fantasmas no lo leen: es para preparar y para el informe.</span>
        </label>
        <label>
          Lo que sabe un usuario antes de entrar
          <textarea rows={2} value={d.pitch} onInput={(e) => edit({ pitch: e.currentTarget.value })} />
          <span class="meta">Es lo único del producto que sabe cada fantasma, como si se lo hubiera contado un amigo.</span>
        </label>
      </section>
      )}

      {tab === 'perfiles' && (
      <section class="draft-section study-pane" role="tabpanel" id="pane-perfiles" aria-labelledby="tab-perfiles">
        <p class="pane-lead">Una copia de tus perfiles con los objetivos de esta tanda. Lo que cambies aquí vale solo para ella; para cambiar el perfil, ábrelo en la barra lateral.</p>
        <div class="ghost-types">
          {d.types.map((t, i) => (
            <TypeCard key={i} t={t} onChange={(x) => setType(i, x)} remove={() => edit({ types: d.types.filter((_, k) => k !== i) })} ai={(text) => ai(i, text)} busy={!!busy} />
          ))}
        </div>
        <AddType ai={(text) => ai(null, text)} busy={!!busy} />
      </section>
      )}

      {tab === 'entorno' && (
      <section class="draft-section study-pane" role="tabpanel" id="pane-entorno" aria-labelledby="tab-entorno">
        <p class="pane-lead">
          Dónde juegan los fantasmas:{' '}
          {s.env.declared ? (
            <span class="ghost-env-tag ok" title="El bloque «ghosts» de su foreman.json">el modo simulación del proyecto</span>
          ) : (
            <span class="ghost-env-tag" title="El proyecto no tiene un bloque «ghosts» en su foreman.json">propuesto por Opus</span>
          )}
        </p>
        {readiness.missing.length > 0 && (
          <div class={`ghost-callout ${blocked ? 'bad' : 'wait'} ghost-missing`}>
            <strong>{blocked ? 'Falta algo para lanzar sin riesgo' : 'Lo que le falta al modo simulación'}</strong>
            <ul>
              {readiness.missing.map((m, i) => (
                <li key={i} class={m.blocking ? 'blocking' : ''}>
                  {m.blocking && <span class="ghost-kind fallo">Bloquea</span>} {m.text}
                </li>
              ))}
            </ul>
            <p class="meta">Si el proyecto ya lo ha arreglado (su modo simulación en el foreman.json), vuelve a comprobarlo: se revisa solo el entorno y lo demás se queda como lo tienes.</p>
            <button onClick={props.recheck} disabled={!!busy || dirty} title={dirty ? 'Guarda antes tus cambios' : undefined}>
              Volver a comprobar el entorno
            </button>
          </div>
        )}
        {readiness.missing.length === 0 && (
          <button class="link" onClick={props.recheck} disabled={!!busy || dirty}>
            Volver a comprobar el entorno
          </button>
        )}
        {d.env.notes && <div class="ghost-callout wait"><Markdown text={d.env.notes} /></div>}
        <h3>La copia del producto</h3>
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
        <h3>La entrada de cada fantasma</h3>
        <label>
          <span>Comando por fantasma <span class="meta">(opcional)</span></span>
          <textarea class="mono" rows={2} value={d.env.setup} onInput={(e) => edit({ env: { ...d.env, setup: e.currentTarget.value } })} />
          <span class="meta">Con FOREMAN_GHOST_PROFILE y FOREMAN_GHOST_PROFILE_NAME (su perfil), FOREMAN_GHOST_N y FOREMAN_GHOST_NAME; su última línea es la dirección de entrada de ese fantasma (una invitación, una cuenta de prueba).</span>
        </label>
        <h3>Lo que pueden usar</h3>
        <label>
          <span>Otras webs que pueden visitar <span class="meta">(una por línea; el resto se bloquea)</span></span>
          <textarea class="mono" rows={2} value={d.env.allow.join('\n')} onInput={(e) => edit({ env: { ...d.env, allow: e.currentTarget.value.split('\n').map((x) => x.trim()).filter(Boolean) } })} />
        </label>
        <label>
          <span>Datos de prueba para los fantasmas <span class="meta">(opcional)</span></span>
          <textarea rows={3} value={d.env.data} onInput={(e) => edit({ env: { ...d.env, data: e.currentTarget.value } })} placeholder="Cuenta: demo@example.com / contraseña: prueba1234 · Tarjeta de pruebas: 4242 4242 4242 4242" />
          <span class="meta">Cuentas, contraseñas o una tarjeta de pruebas, que cada fantasma recibe tal cual. Nunca cómo se usa el producto: eso lo tienen que descubrir ellos.</span>
        </label>
        <label>
          Notas para ti
          <textarea rows={3} value={d.env.notes} onInput={(e) => edit({ env: { ...d.env, notes: e.currentTarget.value } })} />
        </label>
      </section>
      )}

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
          {blocked && tab !== 'entorno' && (
            <p class="meta">
              El entorno no está listo:{' '}
              <button class="link" onClick={() => setTab('entorno')}>
                mira lo que falta
              </button>
              .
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
          {blocked ? (
            <button
              class="danger"
              disabled={saving || !!busy || !d.types.length || !props.view.chrome}
              title="El entorno no está listo: mira lo que falta en «Entorno»"
              onClick={async () => {
                if (!confirm('El entorno de pruebas no está listo (mira «Entorno»). Si los fantasmas acaban en producción, crearán datos de verdad. ¿Lanzar igualmente?')) return;
                if (!dirty || (await save())) props.launch(true);
              }}
            >
              Lanzar igualmente
            </button>
          ) : (
            <button class="primary" disabled={saving || !!busy || !d.types.length || !props.view.chrome} onClick={async () => (!dirty || (await save())) && props.launch(false)}>
              Lanzar
            </button>
          )}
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
      <input value={text} placeholder="Añadir alguien solo a esta tanda: descríbelo en una frase («un adolescente que lo usa para sus abuelos»)" onInput={(e) => setText(e.currentTarget.value)} />
      <button disabled={!text.trim() || props.busy}>Añadir</button>
    </form>
  );
}

// ── Going, and the report ─────────────────────────────────────────────────

type ResultTab = 'informe' | 'hallazgos' | 'fantasmas' | 'comparacion' | 'planteamiento';

function Results(props: { view: View; send: (action: number | 'all') => void; open: (run: number) => void }) {
  const { study: s, runs } = props.view;
  const m = s.metrics;
  const unsent = s.actions.filter((a) => !a.sentAt).length;
  const ended = runs.filter((r) => ['done', 'failed', 'cancelled'].includes(r.status)).length;
  const going = ['running', 'aggregating'].includes(s.status);
  // Going, what there is to see is the ghosts; finished, the report.
  const [tab, setTab] = useState<ResultTab>(s.status === 'running' ? 'fantasmas' : 'informe');
  const tabs: Tab<ResultTab>[] = [
    { id: 'informe', label: 'Informe' },
    { id: 'hallazgos', label: 'Hallazgos', count: s.findings.length || undefined },
    { id: 'fantasmas', label: 'Fantasmas', count: going ? `${ended}/${runs.length}` : runs.length },
    ...(m?.compare?.length ? [{ id: 'comparacion' as const, label: 'Comparación' }] : []),
    { id: 'planteamiento', label: 'Planteamiento' },
  ];
  const pane = (id: ResultTab) => ({ role: 'tabpanel' as const, id: `pane-${id}`, 'aria-labelledby': `tab-${id}`, class: 'study-pane' });
  return (
    <div class="results">
      <Tabs label="Resultados de la tanda" value={tab} set={setTab} tabs={tabs} />

      {tab === 'informe' && (
        <div {...pane('informe')}>
          {s.status === 'aggregating' && !props.view.busy && <Working title="Opus está agrupando las fichas de los fantasmas y escribiendo el informe" steps={[]} />}
          {!m && s.status === 'running' && (
            <div class="study-empty">
              <p>El informe sale cuando terminen los fantasmas.</p>
              <p class="meta">
                Han terminado {ended} de {runs.length}.{' '}
                <button class="link" onClick={() => setTab('fantasmas')}>
                  Verlos ahora
                </button>
              </p>
            </div>
          )}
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
              {!!m.doubtful && (
                <div title="Fantasmas cuyo veredicto no cuadra con lo que se ve en sus pasos, según su ficha">
                  <dt>Veredictos que no cuadran</dt>
                  <dd>
                    {m.doubtful} <small>de {m.finished}</small>
                  </dd>
                </div>
              )}
            </dl>
          )}
          {m && <GoalBars metrics={m} />}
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
        </div>
      )}

      {tab === 'hallazgos' && (
        <div {...pane('hallazgos')}>
          {!s.findings.length && !m?.stops?.length && <p class="study-empty meta">{going ? 'Los hallazgos salen con el informe, cuando terminen los fantasmas.' : 'El informe no ha agrupado ningún hallazgo.'}</p>}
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
          {!!m?.stops?.length && (
            <section class="results-section">
              <h2>Dónde se paran</h2>
              <p class="meta">La última pantalla de los que no lograron todos sus objetivos.</p>
              <ul class="ghost-tally">
                {m.stops.map((x, i) => (
                  <li key={i}>
                    <strong>{x.n}</strong> <span class="mono">{x.where}</span> <RunLinks studyId={s.id} runs={runs} ids={x.runs} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!m?.techTop?.some((x) => x.n > 1) && (
            <section class="results-section">
              <h2>Errores técnicos que se repiten</h2>
              <p class="meta">Los fantasmas no los ven; ayudan a explicar un fallo.</p>
              <ul class="ghost-tally">
                {m.techTop.filter((x) => x.n > 1).map((x, i) => (
                  <li key={i}>
                    <strong>{x.n}</strong> <span class="mono">{x.text}</span> <RunLinks studyId={s.id} runs={runs} ids={x.runs} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {tab === 'fantasmas' && (
        <div {...pane('fantasmas')}>
          <div class="ghost-grid">
            {runs.map((r) => (
              <GhostCard key={r.id} run={r} studyId={s.id} patience={s.types[r.typeIdx]?.patience ?? 30} open={() => props.open(r.id)} />
            ))}
          </div>
        </div>
      )}

      {tab === 'comparacion' && m?.compare && (
        <div {...pane('comparacion')}>
          <p class="pane-lead">Los mismos perfiles y las mismas personas que la tanda que repite: cuántos logran cada objetivo, antes y ahora.</p>
          <table class="ghost-compare">
            <thead>
              <tr>
                <th>Perfil</th>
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
        </div>
      )}

      {tab === 'planteamiento' && (
        <div {...pane('planteamiento')}>
          <Plan study={s} />
        </div>
      )}
    </div>
  );
}

/** What the study was launched with, to read: the product, its profiles and where they played. */
function Plan(props: { study: Study }) {
  const s = props.study;
  return (
    <div class="plan">
      <section class="results-section">
        <h2>Producto</h2>
        <p class="plan-pitch">{s.pitch}</p>
        <div class="ghost-report">
          <Markdown text={s.summary} />
        </div>
      </section>
      <section class="results-section">
        <h2>
          Perfiles <span class="count">{s.types.length}</span>
        </h2>
        <ul class="plan-types">
          {s.types.map((t, i) => (
            <li key={i}>
              <div class="plan-type-head">
                <strong>{t.name}</strong>
                <span class="meta">
                  {t.count} {t.count === 1 ? 'fantasma' : 'fantasmas'}
                </span>
              </div>
              <p class="meta">{t.who}</p>
              {t.limits && <p class="plan-limits">{t.limits}</p>}
              <ol class="ghost-goals">
                {t.goals.map((g, k) => (
                  <li key={k}>
                    {g.goal} <span class="meta">— lo logra si {g.success.charAt(0).toLowerCase() + g.success.slice(1)}</span>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      </section>
      <section class="results-section">
        <h2>Entorno</h2>
        <dl class="plan-env">
          <dt>Dirección</dt>
          <dd class="mono">{s.env.url}</dd>
          {s.env.start && (
            <>
              <dt>Copia del producto</dt>
              <dd class="mono">
                {s.env.start}
                {s.env.perGhost ? ' (una por fantasma)' : ''}
              </dd>
            </>
          )}
          {s.env.setup && (
            <>
              <dt>Entrada de cada fantasma</dt>
              <dd class="mono">{s.env.setup}</dd>
            </>
          )}
          {s.env.data && (
            <>
              <dt>Datos de prueba</dt>
              <dd>{s.env.data}</dd>
            </>
          )}
          {s.env.allow.length > 0 && (
            <>
              <dt>Otras webs</dt>
              <dd class="mono">{s.env.allow.join(', ')}</dd>
            </>
          )}
        </dl>
      </section>
    </div>
  );
}

/** Who a count is about: their names, each opening the ghost. */
function RunLinks(props: { studyId: number; runs: Run[]; ids: number[] }) {
  const shown = props.ids.slice(0, 6);
  return (
    <span class="meta ghost-runlinks">
      {shown.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && ', '}
          <a href={href(`${props.studyId}.${id}`)}>{props.runs.find((r) => r.id === id)?.persona.name ?? `#${id}`}</a>
        </Fragment>
      ))}
      {props.ids.length > shown.length && ` y ${props.ids.length - shown.length} más`}
    </span>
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
            {t.type} <span class="meta">{t.n} {t.n === 1 ? "terminado" : "terminados"}</span>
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
                  {(g.expected || g.received) && (
                    <dl class="ghost-expect">
                      <dt>Esperaba</dt>
                      <dd>{g.expected || '—'}</dd>
                      <dt>Se encontró</dt>
                      <dd>{g.received || '—'}</dd>
                    </dl>
                  )}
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
        {r.review ? <ReviewCard review={r.review} studyId={props.studyId} runId={r.id} /> : r.status === 'done' && <p class="meta">Su ficha se escribe al terminar (Haiku lee todos sus pasos).</p>}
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

/** A ghost's report, written by Haiku from its steps: what it expected and got, and whether its word holds. */
function ReviewCard(props: { review: Review; studyId: number; runId: number }) {
  const f = props.review;
  const step = (n: number) => (
    <a key={n} href={href(`${props.studyId}.${props.runId}.${n}`)}>
      paso {n}
    </a>
  );
  return (
    <section class="ghost-review">
      <h3>
        Su ficha <span class="meta">(Haiku, leyendo sus pasos)</span>
      </h3>
      {!f.consistent && (
        <div class="ghost-callout bad">
          <strong>Lo que dice no cuadra con lo que hizo.</strong> {f.integrity}
        </div>
      )}
      {f.summary && <p>{f.summary}</p>}
      <ul class="ghost-review-goals">
        {f.goals.map((g, i) => (
          <li key={i}>
            <span class={`ghost-dot ${g.result.replace(' ', '-')}`} /> <strong>{g.goal}</strong>: {RESULT[g.result]}
            {g.steps.length > 0 && <span class="meta"> · {g.steps.map((n, k) => (k ? [', ', step(n)] : step(n)))}</span>}
            <dl class="ghost-expect">
              <dt>Esperaba</dt>
              <dd>{g.expected || '—'}</dd>
              <dt>Se encontró</dt>
              <dd>{g.received || '—'}</dd>
            </dl>
          </li>
        ))}
      </ul>
      {f.issues.length > 0 && (
        <ul class="ghost-review-issues">
          {f.issues.map((x, i) => (
            <li key={i}>
              <span class={`ghost-kind ${x.kind}`}>{KIND[x.kind] ?? x.kind}</span> {x.text}
              {x.step ? <span class="meta"> · {step(x.step)}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {f.stoppedAt && (
        <p>
          <strong>Se paró:</strong> {f.stoppedAt}
        </p>
      )}
      {f.route && <p class="meta">Recorrido: {f.route}</p>}
      {f.proposals.length > 0 && (
        <>
          <h4>Qué cambiaría</h4>
          <ul>
            {f.proposals.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
