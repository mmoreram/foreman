import { useEffect, useState } from 'preact/hooks';
import { Gallery } from './gallery.tsx';
import { Markdown } from './markdown.tsx';
import { ago, api, BASE, Chip, PEOPLE, STATUS_LABEL, url, type CalendarOccurrence, type Publication, type Schedule, type ScheduleRun, type State } from './shared.tsx';

/** A post's state, in Programados. */
const PUB_STATUS: Record<Publication['status'], string> = { pending: 'Espera tu aprobación', approved: 'Aprobada', publishing: 'Publicándose', published: 'Publicada', failed: 'Falló' };
const openPost = (p: Pick<Publication, 'id' | 'plugin'>) => (location.hash = `#/${p.plugin}/${p.id}`);
const pubThumb = (p: Publication) => url(`/api/instagram/${p.id}/images/01.jpg`);
const PLUGIN_NAME: Record<Publication['plugin'], string> = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', x: 'X' };

const STATUS: Record<Schedule['status'], string> = { active: 'Activa', paused: 'En pausa', finished: 'Terminada', deleted: 'Borrada' };
const OUTCOME: Record<ScheduleRun['outcome'], string> = {
  opened: 'Abierta',
  manual: 'Lanzada a mano',
  skipped_open: 'Saltada: el ticket anterior seguía abierto',
  skipped_late: 'Saltada: Foreman estaba parado o en pausa',
  skipped_limit: 'Saltada: límite de tickets programados al día',
  failed: 'No se pudo abrir',
};

/** «lun 3 nov, 9:00» in the project's zone. */
const local = (iso: string, timeZone: string) =>
  new Date(iso)
    .toLocaleString('es-ES', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    .replace(/\./g, '');

function until(iso: string): string {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  if (s < 60) return 'ahora';
  if (s < 3600) return `en ${Math.round(s / 60)} min`;
  if (s < 86400) return `en ${Math.round(s / 3600)} h`;
  return `en ${Math.round(s / 86400)} d`;
}

/** A schedule's image. The version in the URL: update_schedule can change what's behind it. */
const imageSrc = (s: Schedule, i: number) => url(`/api/schedules/${s.id}/images/${i}?v=${encodeURIComponent(s.updatedAt)}`);

type Prefs = { view: 'list' | 'calendar'; mode: 'week' | 'month' };
/** List or calendar, remembered per project (and per browser). */
const PREFS_KEY = `autopilot-view${BASE}`;
function readPrefs(): Prefs {
  try {
    return { view: 'list', mode: 'week', ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return { view: 'list', mode: 'week' };
  }
}

/**
 * Programados: everything that happens on its own at its time. The autopilot's schedules (tickets
 * Foreman opens; a planner creates and edits them from the chat or its tickets, the person pauses,
 * resumes, launches or deletes them here) and what a plugin publishes (Instagram posts, opened to
 * look at or approve), as a list or on a calendar.
 */
export function AutopilotView(props: { state: State; version: number; open: (id: number) => void }) {
  const [data, setData] = useState<{ timezone: string; schedules: Schedule[]; publications?: Publication[] } | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [prefs, setPrefsState] = useState(readPrefs);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ timezone: string; schedules: Schedule[]; publications?: Publication[] }>('/api/schedules').then(setData, (e) => setError(e.message));
  }, [props.version]);
  const setPrefs = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p };
    setPrefsState(next);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {}
  };

  const act = async (s: Schedule, action: 'pause' | 'resume' | 'run' | 'delete') => {
    if (action === 'delete' && !confirm(`¿Borrar la programación #${s.id} «${s.template.title}»? Deja de abrir tickets; los que abrió se quedan.`)) return;
    setError('');
    try {
      const out = await api<{ ticket: { id: number } | null }>(`/api/schedules/${s.id}/${action}`, {});
      if (action === 'delete') setSelected(null);
      if (out.ticket) openTicket(out.ticket.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const openTicket = (id: number) => {
    setSelected(null);
    props.open(id);
  };

  if (!data) return <p class="empty">{error || 'Cargando…'}</p>;
  const planners = props.state.planners.map((p) => props.state.agents.find((a) => a.id === p)?.name ?? p).join(', ');
  const detail = selected === null ? null : data.schedules.find((s) => s.id === selected);
  const pubs = data.publications ?? [];
  return (
    <main class={`autopilot ${prefs.view === 'calendar' ? 'calendar-view' : ''} ${detail ? 'has-detail' : ''}`}>
      <p class="meta">
        Lo que pasa solo, a su hora ({data.timezone}). Las <strong>programaciones</strong> son tickets que Foreman abre: se crean y se cambian hablando con{' '}
        {planners || 'un planificador'} en el Chat, y aquí puedes pausarlas, lanzarlas ya o borrarlas. Con el proyecto en pausa no se abre nada, y lo que se
        pierda con Foreman parado se abre una vez al volver si han pasado menos de {props.state.limits.scheduleCatchUpHours ?? 12} h.
        {pubs.length > 0 || props.state.plugins?.instagram || props.state.plugins?.tiktok || props.state.plugins?.youtube || props.state.plugins?.x
          ? ' Las publicaciones (Instagram, TikTok) las publica Foreman a su hora, una vez que las apruebas; las de TikTok, a una hora al azar dentro de su franja. Pulsa una para verla.'
          : ''}
      </p>
      <div class="segmented" role="group" aria-label="Vista">
        <button aria-pressed={prefs.view === 'list'} onClick={() => setPrefs({ view: 'list' })}>
          Lista
        </button>
        <button aria-pressed={prefs.view === 'calendar'} onClick={() => setPrefs({ view: 'calendar' })}>
          Calendario
        </button>
      </div>
      {error && <p class="error">{error}</p>}
      {!data.schedules.length && !pubs.length && <p class="empty">No hay nada programado. Pídele una programación en el Chat: «cada lunes a las 9:00, planifica la semana».</p>}
      {prefs.view === 'calendar' ? (
        (data.schedules.length > 0 || pubs.length > 0 || !!props.state.plugins?.instagram || !!props.state.plugins?.tiktok || !!props.state.plugins?.youtube || !!props.state.plugins?.x) && (
          <CalendarView
            schedules={data.schedules}
            timezone={data.timezone}
            version={props.version}
            mode={prefs.mode}
            setMode={(mode) => setPrefs({ mode })}
            select={setSelected}
            open={openTicket}
          />
        )
      ) : (
        <>
        {pubs.length > 0 && (
          <section class="pubs">
            <h3>Publicaciones</h3>
            <ol class="schedules">
              {pubs.map((p) => (
                <li class={`schedule pub ${p.status}`} key={`p${p.id}`}>
                  <div class="schedule-main">
                    <span class={`badge pub-${p.status}`}>{PUB_STATUS[p.status]}</span>
                    <span class="pub-plugin">{PLUGIN_NAME[p.plugin]}</span>
                    {p.agent && <Chip id={p.agent} />}
                    <button class="link schedule-title" onClick={() => openPost(p)}>
                      <strong>{p.title}</strong>
                    </button>
                    {p.images > 0 && (
                      <button class="schedule-thumb" onClick={() => openPost(p)} title="Ver el post">
                        <img src={pubThumb(p)} alt="" loading="lazy" />
                        {p.images > 1 && <span class="gallery-n">{p.images}</span>}
                      </button>
                    )}
                  </div>
                  <div class="meta schedule-when">
                    {p.status === 'pending'
                      ? p.plugin !== 'instagram'
                        ? `Saldría el ${new Date(p.at).toLocaleDateString('es-ES', { timeZone: data.timezone, weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '')}, a una hora al azar de su franja, si lo apruebas`
                        : `Saldría el ${local(p.at, data.timezone)}, si lo apruebas`
                      : `Sale el ${local(p.at, data.timezone)} (${until(p.at)})`}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}
        {pubs.length > 0 && data.schedules.length > 0 && <h3 class="pubs-after">Programaciones</h3>}
        <ol class="schedules">
          {data.schedules.map((s) => (
            <li class={`schedule ${s.status}`} key={s.id}>
              <div class="schedule-main">
                <span class={`badge schedule-${s.status}`}>
                  {STATUS[s.status]}
                  {s.status === 'paused' && s.pausedBy ? ` · ${s.pausedBy === 'human' ? 'tú' : s.pausedBy}` : ''}
                </span>
                <span class="id">#{s.id}</span>
                <Chip id={s.template.to} />
                <button class="link schedule-title" onClick={() => setSelected(s.id)}>
                  <strong>{s.template.title}</strong>
                </button>
                {s.template.images.length > 0 && (
                  <button class="schedule-thumb" onClick={() => setSelected(s.id)} title="Ver la programación">
                    <img src={imageSrc(s, 0)} alt="" loading="lazy" />
                    {s.template.images.length > 1 && <span class="gallery-n">{s.template.images.length}</span>}
                  </button>
                )}
              </div>
              <div class="schedule-rule">
                ⟳ {s.rule}
                {!s.skipIfOpen && <span class="meta"> · abre aunque el anterior siga abierto</span>}
                {s.catchUp === 'skip' && <span class="meta"> · si se pierde, se salta</span>}
              </div>
              <div class="meta schedule-when">
                {s.nextRunAt && s.status === 'active' && (
                  <span>
                    Próxima: <strong>{local(s.nextRunAt, data.timezone)}</strong> · {until(s.nextRunAt)}
                  </span>
                )}
                {s.lastTicket && (
                  <span>
                    Último:{' '}
                    <button class="link" onClick={() => openTicket(s.lastTicket!.id)}>
                      <span class="ref">#{s.lastTicket.id}</span>
                    </button>{' '}
                    ({STATUS_LABEL[s.lastTicket.status]})
                  </span>
                )}
                <span>
                  creada por <Chip id={s.createdBy} /> {ago(s.createdAt)}
                </span>
              </div>
              <div class="schedule-actions">
                <Actions s={s} act={act} />
                <button class="link" onClick={() => setExpanded(expanded === s.id ? null : s.id)} aria-expanded={expanded === s.id}>
                  {expanded === s.id ? 'Ocultar historial' : 'Historial'}
                </button>
              </div>
              {expanded === s.id && <Runs id={s.id} timezone={data.timezone} version={props.version} open={openTicket} />}
            </li>
          ))}
        </ol>
        </>
      )}
      {detail && <ScheduleDetail s={detail} timezone={data.timezone} version={props.version} act={act} open={openTicket} close={() => setSelected(null)} />}
    </main>
  );
}

function Actions(props: { s: Schedule; act: (s: Schedule, action: 'pause' | 'resume' | 'run' | 'delete') => void }) {
  const { s, act } = props;
  return (
    <>
      {s.status === 'active' && <button onClick={() => act(s, 'pause')}>Pausar</button>}
      {s.status === 'paused' && <button onClick={() => act(s, 'resume')}>Reanudar</button>}
      <button onClick={() => act(s, 'run')} title="Abre su ticket ahora, sin mover la próxima ocurrencia">
        Lanzar ahora
      </button>
      <button onClick={() => act(s, 'delete')}>Borrar</button>
    </>
  );
}

/** Everything about one schedule: what it opens, what it shows, when, and what it did. */
function ScheduleDetail(props: {
  s: Schedule;
  timezone: string;
  version: number;
  act: (s: Schedule, action: 'pause' | 'resume' | 'run' | 'delete') => void;
  open: (id: number) => void;
  close: () => void;
}) {
  const { s } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.viewer') && props.close();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  return (
    <aside class="detail schedule-detail" aria-label={`Programación #${s.id}`}>
      <div class="detail-head">
        <h2>
          <span class="id">#{s.id}</span> {s.template.title}
        </h2>
        <button onClick={props.close} aria-label="Cerrar">
          ×
        </button>
      </div>
      <div class="tags">
        <span class={`badge schedule-${s.status}`}>
          {STATUS[s.status]}
          {s.status === 'paused' && s.pausedBy ? ` · ${s.pausedBy === 'human' ? 'tú' : s.pausedBy}` : ''}
        </span>
        <Chip id={s.template.to} />
        <span class={`badge prio-${s.template.priority}`}>prioridad {s.template.priority}</span>
      </div>
      <p class="schedule-rule">⟳ {s.rule}</p>
      <p class="meta schedule-when">
        {s.nextRunAt && s.status === 'active' && (
          <span>
            Próxima: <strong>{local(s.nextRunAt, props.timezone)}</strong> · {until(s.nextRunAt)}
          </span>
        )}
        <span>
          creada por <Chip id={s.createdBy} /> {ago(s.createdAt)}
        </span>
      </p>
      <div class="schedule-actions">
        <Actions s={s} act={props.act} />
      </div>
      {s.template.images.length > 0 && (
        <section class="spec-section">
          <h3>Imágenes</h3>
          <Gallery images={s.template.images} src={(i) => imageSrc(s, i)} />
        </section>
      )}
      {s.template.preview && (
        <section class="spec-section">
          <h3>Vista previa</h3>
          <Markdown text={s.template.preview} />
        </section>
      )}
      <section class="spec-section">
        <h3>Por qué</h3>
        <Markdown text={s.template.why} />
      </section>
      <section class="spec-section">
        <h3>Historial</h3>
        <Runs id={s.id} timezone={props.timezone} version={props.version} open={props.open} />
      </section>
    </aside>
  );
}

function Runs(props: { id: number; timezone: string; version: number; open: (id: number) => void }) {
  const [runs, setRuns] = useState<ScheduleRun[] | null>(null);
  useEffect(() => {
    api<ScheduleRun[]>(`/api/schedules/${props.id}/runs`).then(setRuns, () => setRuns([]));
  }, [props.id, props.version]);
  if (!runs) return <p class="meta">Cargando…</p>;
  if (!runs.length) return <p class="meta">Todavía no le ha tocado ninguna vez.</p>;
  return (
    <ol class="schedule-runs">
      {runs.map((r) => (
        <li class={r.outcome.startsWith('skipped') || r.outcome === 'failed' ? 'skipped' : ''} key={r.id}>
          <span class="meta">{local(r.dueAt, props.timezone)}</span> {OUTCOME[r.outcome]}
          {r.ticketId && (
            <>
              {' '}
              <button class="link" onClick={() => props.open(r.ticketId!)}>
                <span class="ref">#{r.ticketId}</span>
              </button>
            </>
          )}
          {r.note && r.outcome !== 'skipped_open' && <span class="meta"> · {r.note}</span>}
        </li>
      ))}
    </ol>
  );
}

// ── Calendar ────────────────────────────────────────────────────────────
// Days are "YYYY-MM-DD" in the project's zone; the arithmetic runs on UTC dates so the
// browser's own zone never gets in.

const DAY = 86_400_000;
const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / DAY;
const fromNum = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => fromNum(dayNum(d) + n);
/** Monday of the week of a day. */
const monday = (d: string) => addDays(d, -((new Date(dayNum(d) * DAY).getUTCDay() + 6) % 7));
const addMonths = (d: string, n: number) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 10);
const todayIn = (tz: string) => new Date().toLocaleDateString('sv-SE', { timeZone: tz });
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Date(dayNum(d) * DAY).toLocaleDateString('es-ES', { timeZone: 'UTC', ...o }).replace(/\./g, '');

/** The days a view shows: a week from Monday, or the whole weeks that hold a month. */
function range(mode: 'week' | 'month', cursor: string): { from: string; to: string; month: string | null } {
  if (mode === 'week') return { from: monday(cursor), to: addDays(monday(cursor), 6), month: null };
  const first = cursor.slice(0, 8) + '01';
  const last = addDays(addMonths(first, 1), -1);
  return { from: monday(first), to: addDays(monday(last), 6), month: first.slice(0, 7) };
}

const MONTH_CELL = 3;

function CalendarView(props: {
  schedules: Schedule[];
  timezone: string;
  version: number;
  mode: 'week' | 'month';
  setMode: (m: 'week' | 'month') => void;
  select: (id: number) => void;
  open: (id: number) => void;
}) {
  const today = todayIn(props.timezone);
  const [cursor, setCursor] = useState(today);
  const [agent, setAgent] = useState('');
  const [hideRecurring, setHideRecurring] = useState(false);
  const [items, setItems] = useState<CalendarOccurrence[] | null>(null);
  const [pubs, setPubs] = useState<Publication[]>([]);
  const [error, setError] = useState('');
  const { from, to, month } = range(props.mode, cursor);
  useEffect(() => {
    api<{ occurrences: CalendarOccurrence[]; publications?: Publication[] }>(`/api/schedules/calendar?from=${from}&to=${to}`).then(
      (d) => (setItems(d.occurrences), setPubs(d.publications ?? []), setError('')),
      (e) => setError(e.message),
    );
  }, [from, to, props.version]);

  const byId = new Map(props.schedules.map((s) => [s.id, s]));
  const agents = [...new Set([...props.schedules.map((s) => s.template.to), ...pubs.map((p) => p.agent).filter((a): a is string => !!a)])];
  const shownPubs = pubs.filter((p) => !agent || p.agent === agent);
  const shown = (items ?? []).filter((o) => {
    const s = byId.get(o.scheduleId);
    return s && (!agent || s.template.to === agent) && !(hideRecurring && s.when.repeat);
  });
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const move = (n: number) => setCursor(props.mode === 'week' ? addDays(cursor, 7 * n) : addMonths(cursor, n));
  const title =
    props.mode === 'week'
      ? `${fmt(from, { day: 'numeric', month: from.slice(5, 7) === to.slice(5, 7) ? undefined : 'short' })} – ${fmt(to, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : fmt(cursor.slice(0, 8) + '01', { month: 'long', year: 'numeric' });

  return (
    <section class="calendar" aria-label="Calendario de programaciones">
      <div class="cal-toolbar">
        <div class="segmented" role="group" aria-label="Periodo">
          <button aria-pressed={props.mode === 'week'} onClick={() => props.setMode('week')}>
            Semana
          </button>
          <button aria-pressed={props.mode === 'month'} onClick={() => props.setMode('month')}>
            Mes
          </button>
        </div>
        <div class="cal-nav">
          <button onClick={() => move(-1)} aria-label={props.mode === 'week' ? 'Semana anterior' : 'Mes anterior'}>
            ‹
          </button>
          <button onClick={() => setCursor(today)}>Hoy</button>
          <button onClick={() => move(1)} aria-label={props.mode === 'week' ? 'Semana siguiente' : 'Mes siguiente'}>
            ›
          </button>
          <strong class="cal-title">{title}</strong>
        </div>
        <div class="cal-filters">
          {agents.length > 1 && (
            <select value={agent} onChange={(e) => setAgent(e.currentTarget.value)} aria-label="Agente">
              <option value="">Todos los agentes</option>
              {agents.map((a) => (
                <option value={a} key={a}>
                  {PEOPLE.get(a)?.name ?? a}
                </option>
              ))}
            </select>
          )}
          <label>
            <input type="checkbox" checked={hideRecurring} onChange={(e) => setHideRecurring(e.currentTarget.checked)} /> Ocultar recurrentes
          </label>
        </div>
      </div>
      {error && <p class="error">{error}</p>}
      <div class={`cal-grid ${props.mode} ${items ? '' : 'loading'}`}>
        {props.mode === 'month' &&
          days.slice(0, 7).map((d) => (
            <div class="cal-weekday" key={d} aria-hidden="true">
              {fmt(d, { weekday: 'short' })}
            </div>
          ))}
        {days.map((d) => {
          // Schedules and posts of the day, by time.
          const list = [
            ...shown.filter((o) => o.date === d).map((o) => ({ time: o.time, o, p: null as Publication | null })),
            ...shownPubs.filter((p) => p.date === d).map((p) => ({ time: p.time, o: null as CalendarOccurrence | null, p })),
          ].sort((x, y) => x.time.localeCompare(y.time));
          const outside = month !== null && d.slice(0, 7) !== month;
          const cut = props.mode === 'month' ? MONTH_CELL : Infinity;
          return (
            <div class={`cal-day ${d === today ? 'is-today' : ''} ${d < today ? 'past' : ''} ${outside ? 'outside' : ''} ${list.length ? '' : 'empty'}`} key={d}>
              <div class="cal-date">
                <span class={`cal-short ${props.mode === 'month' ? 'cal-num' : ''}`}>{fmt(d, props.mode === 'week' ? { weekday: 'short', day: 'numeric' } : { day: 'numeric' })}</span>
                <span class="cal-date-long">{fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
              </div>
              {list.slice(0, cut).map(({ o, p }) =>
                p ? (
                  <PubOccurrence p={p} compact={props.mode === 'month'} key={`p${p.id}`} />
                ) : (
                  <Occurrence o={o!} s={byId.get(o!.scheduleId)!} compact={props.mode === 'month'} select={props.select} open={props.open} key={`${o!.scheduleId}-${o!.at}-${o!.state}`} />
                ),
              )}
              {list.length > cut && (
                <button class="link cal-more" onClick={() => (setCursor(d), props.setMode('week'))}>
                  y {list.length - cut} más
                </button>
              )}
            </div>
          );
        })}
      </div>
      {items && !shown.length && !shownPubs.length && <p class="empty cal-none">{items.length || pubs.length ? 'Nada con estos filtros en estas fechas.' : 'Nada programado en estas fechas.'}</p>}
    </section>
  );
}

/** A post (Instagram, TikTok) in the calendar: opens to look at it (and approve it, if it waits). */
function PubOccurrence(props: { p: Publication; compact: boolean }) {
  const { p } = props;
  return (
    <div class={`occ occ-pub pub-${p.status}`} title={`${PLUGIN_NAME[p.plugin]} · ${p.title} · ${PUB_STATUS[p.status]}`}>
      <button class="occ-open" onClick={() => openPost(p)}>
        {p.images > 0 && p.status !== 'published' && <img class="occ-thumb" src={pubThumb(p)} alt="" loading="lazy" />}
        <span class="occ-text">
          <span class="occ-time">{p.time}</span> <span class="occ-ig">{PLUGIN_NAME[p.plugin]}</span>
          <span class="occ-title">{p.title}</span>
          {!props.compact && <span class="occ-meta">{PUB_STATUS[p.status]}</span>}
        </span>
      </button>
    </div>
  );
}

/** What happened, in the month view where there's no room for words. */
const MARK: Record<CalendarOccurrence['state'], string> = {
  upcoming: '', paused: '‖', opened: '✓', manual: '✓', skipped_open: '↷', skipped_late: '↷', skipped_limit: '↷', failed: '✕',
};

function Occurrence(props: { o: CalendarOccurrence; s: Schedule; compact: boolean; select: (id: number) => void; open: (id: number) => void }) {
  const { o, s } = props;
  const skipped = o.state.startsWith('skipped') || o.state === 'failed';
  const result = o.state === 'upcoming' ? null : o.state === 'paused' ? 'En pausa' : OUTCOME[o.state];
  return (
    <div class={`occ state-${o.state} ${skipped ? 'skipped' : ''}`} title={`${s.template.title} · ${s.rule}${o.note ? `\n${o.note}` : ''}`}>
      <button class="occ-open" onClick={() => props.select(s.id)}>
        {s.template.images.length > 0 && <img class="occ-thumb" src={imageSrc(s, 0)} alt="" loading="lazy" />}
        <span class="occ-text">
          <span class="occ-time">{o.time}</span> {props.compact && result && <span class="occ-mark" aria-label={result}>{MARK[o.state]}</span>}
          <span class="occ-title">{s.template.title}</span>
          {!props.compact && (
            <span class="occ-meta">
              <Chip id={s.template.to} />
              {s.when.repeat ? ' ⟳' : ''}
            </span>
          )}
        </span>
      </button>
      {result && !props.compact && (
        <span class="occ-result">
          {result}
          {o.ticketId && (
            <>
              {' '}
              <button class="link" onClick={() => props.open(o.ticketId!)}>
                <span class="ref">#{o.ticketId}</span>
              </button>
            </>
          )}
          {skipped && o.note && o.state !== 'skipped_open' && <span class="meta"> · {o.note}</span>}
        </span>
      )}
    </div>
  );
}
