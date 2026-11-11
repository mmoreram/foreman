import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import {
  Activity,
  BASE,
  Logo,
  THEME_LABEL,
  type Theme,
  useTheme,
  useVersion,
  Agent,
  DecisionMode,
  AgentStats,
  COLUMNS,
  columnOf,
  Chip,
  Detail,
  Draft,
  KIND_LABEL,
  Message,
  PEOPLE,
  Priority,
  Quota,
  QuotaWindow,
  Run,
  RunEvent,
  RunningRun,
  STATUS_LABEL,
  Spec,
  State,
  Status,
  Ticket,
  TodoData,
  TodoItem,
  TodoLink,
  TodoRef,
  TodoSection,
  View,
  ago,
  api,
  clock,
  url,
  useDropdown,
  duration,
  plain,
  useCloseOnOutsideClick,
  type RestartInfo,
} from './shared.tsx';
import { DeployConfirm, DeployDetail, DeployView } from './deploy.tsx';
import { answerNote, FormAnswersView, FormFields, missingText, useForm } from './form.tsx';
import { ChatView } from './chat.tsx';
import { AdvisorBar, AdvisorView } from './advisors.tsx';
import { AutopilotView } from './autopilot.tsx';
import { SpecsView } from './specs.tsx';
import { LoopView } from './loop.tsx';
import { NewProject } from './newproject.tsx';
import { OverviewScreen } from './overview.tsx';
import { SettingsView } from './settings.tsx';
import { TaskLinks, TasksView } from './tasks.tsx';
import { ReportsView } from './reports.tsx';
import { Gallery } from './gallery.tsx';
import { BarButtons } from './buttons.tsx';
import { MachinesButton, MachinesDrawer, ScreenIcon } from './machines.tsx';
import { AlertList, ConversationsView, DaySummaryBar, DigestLine, ExplainBox, TicketTree, WhyLine, whyStopped } from './insights.tsx';

/** Re-renders every few seconds so relative times and run durations stay current. */
function useTicker(ms = 5000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((v) => v + 1), ms);
    return () => clearInterval(t);
  }, []);
}

/** Views with something picked in the hash (`/f/…`): the spec open, by its path; the task or report open, by its id. */
const DOC_VIEWS: View[] = ['specs', 'tasks', 'reports'];

/** `doc` is the spec open in the Specs tab, by its path from the project root. */
type Route = { view: View; ticket: number | null; doc: string | null; advisor?: string | null; conversation?: number | null; machine?: string | null };

function useRoute(): [Route, (next: Partial<Route>) => void] {
  const read = (): Route => {
    // An advisor: #/advisor/<id> opens its latest conversation, /c/<n> one of them, /nueva a new one (0);
    // /d/<path> one of its documents beside it.
    // The machines' drawer opens over any view: /m/<id> at the end.
    const adv = location.hash.match(/^#\/advisor\/([a-z0-9-]+)(?:\/c\/(\d+)|\/(nueva))?(?:\/d\/([^/]+))?(?:\/m\/([a-z0-9-]+))?/);
    if (adv) return { view: 'advisor', ticket: null, doc: adv[4] ? decodeURIComponent(adv[4]) : null, advisor: adv[1], conversation: adv[3] ? 0 : Number(adv[2]) || null, machine: adv[5] ?? null };
    // The Chat, the same way: #/chat opens its latest conversation; a ticket may open over it.
    // The old Máquinas page (#/machines/<id>): its drawer, over the board.
    const mv = location.hash.match(/^#\/machines(?:\/([a-z0-9-]+))?/);
    if (mv) return { view: 'board', ticket: null, doc: null, machine: mv[1] ?? '' };
    const ch = location.hash.match(/^#\/chat(?:\/c\/(\d+)|\/(nueva))?(?:\/t\/(\d+))?(?:\/m\/([a-z0-9-]+))?/);
    if (ch) return { view: 'chat', ticket: Number(ch[3]) || null, doc: null, conversation: ch[2] ? 0 : Number(ch[1]) || null, machine: ch[4] ?? null };
    // A machine's console can open on the right of any of these (/m/<id>), instead of a ticket.
    const [, view, doc, ticket, machine] = location.hash.match(/^#\/(board|tasks|reports|chat|autopilot|loop|todo|activity|agents|talk|specs|deploy|history|settings)?(?:\/f\/([^/]+))?(?:\/t\/(\d+))?(?:\/m\/([a-z0-9-]+))?/) ?? [];
    return { view: (view as View) || 'board', ticket: Number(ticket) || null, doc: doc && DOC_VIEWS.includes(view as View) ? decodeURIComponent(doc) : null, machine: machine ?? null };
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const go = (next: Partial<Route>) => {
    const r = { ...read(), ...next };
    // Opening a ticket from an advisor's view: it has no ticket panel, so the ticket opens on the board.
    if (r.view === 'advisor' && next.ticket && !next.view) r.view = 'board';
    // A ticket and the machines' drawer don't open together: the one asked for last wins.
    if (next.ticket) r.machine = null;
    const m = !r.ticket && r.machine ? `/m/${r.machine}` : '';
    if (r.view === 'chat')
      return void (location.hash = `/chat${r.conversation === 0 ? '/nueva' : r.conversation ? `/c/${r.conversation}` : ''}${r.ticket ? `/t/${r.ticket}` : m}`);
    if (r.view === 'advisor') return void (location.hash = `/advisor/${r.advisor}${r.conversation === 0 ? '/nueva' : r.conversation ? `/c/${r.conversation}` : ''}${r.doc ? `/d/${encodeURIComponent(r.doc)}` : ''}${m}`);
    location.hash = `/${r.view}${DOC_VIEWS.includes(r.view) && r.doc ? `/f/${encodeURIComponent(r.doc)}` : ''}${r.ticket ? `/t/${r.ticket}` : r.machine ? `/m/${r.machine}` : ''}`;
  };
  return [route, go];
}

/** When a window resets: the time if it's today, the weekday and time if not. */
function resetsAt(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('es-ES', { weekday: 'short' })} ${time}`;
}

/** Plan usage, as Claude Code reports it: the 5-hour window and the week. Small on the bar; the detail opens below. */
function QuotaMeters(props: { quota: Quota | null; refreshing: boolean; usage?: State['usage']; maxPerHour?: number | null }) {
  const { quota } = props;
  const menu = useDropdown('.quota-menu, .quota-button', 300);
  const pct = (w: QuotaWindow | null) => (w ? Math.round(w.utilization * 100) : null);
  const level = (w: QuotaWindow | null) => {
    const p = pct(w);
    return w && p != null ? (w.status === 'rejected' || p >= 90 ? 'full' : p >= 70 ? 'high' : '') : '';
  };
  const line = (label: string, w: QuotaWindow | null) =>
    w && (
      <span class={`quota ${level(w)}`}>
        <span class="quota-label">{label}</span>
        <span class="quota-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct(w)!} aria-label={`${label}: ${pct(w)}%`}>
          <span style={{ width: `${Math.min(100, pct(w)!)}%` }} />
        </span>
        <span class="quota-pct">{pct(w)}%</span>
      </span>
    );
  const row = (label: string, hint: string, w: QuotaWindow | null) =>
    w && (
      <div class="quota-row">
        {line(label, w)}
        <span class="meta">
          {hint}
          {w.resetsAt ? `. Se reinicia ${resetsAt(w.resetsAt)}` : ''}
        </span>
      </div>
    );
  const summary = quota
    ? `Uso del plan de Claude: ${quota.fiveHour ? `${pct(quota.fiveHour)}% de la ventana de 5 horas` : ''}${quota.fiveHour && quota.sevenDay ? ', ' : ''}${quota.sevenDay ? `${pct(quota.sevenDay)}% de la semana` : ''}`
    : 'Uso del plan: sin datos todavía';
  return (
    <>
      <button ref={menu.button} class="quota-button" aria-expanded={menu.open} aria-haspopup="dialog" title={summary} aria-label={summary} onClick={menu.toggle}>
        {quota ? (
          <span class="quota-stack">
            {line('5 h', quota.fiveHour)}
            {line('Sem', quota.sevenDay)}
          </span>
        ) : (
          <span class="usage">Plan: sin datos</span>
        )}
      </button>
      {menu.open && (
        <div class="more-menu quota-menu" role="dialog" aria-label="Uso del plan" style={menu.style}>
          <strong>Uso del plan de Claude</strong>
          {quota ? (
            <>
              {row('5 h', 'Ventana de 5 horas', quota.fiveHour)}
              {row('Semana', 'Límite semanal', quota.sevenDay)}
            </>
          ) : (
            <p class="meta">Sin datos todavía.</p>
          )}
          {props.usage && (
            <p class="meta">
              Ejecuciones en la última hora: {props.usage.lastHour}
              {props.maxPerHour ? ` de ${props.maxPerHour}` : ''}; hoy: {props.usage.today}.
            </p>
          )}
          <div class="quota-foot">
            <span class="meta">{quota ? `Dato de ${ago(quota.at)}` : ''}</span>
            <button disabled={props.refreshing} onClick={() => api('/api/quota', {})} title="Hace una llamada mínima a Haiku.">
              {props.refreshing ? 'Actualizando…' : '↻ Actualizar'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Desktop notification when a ticket starts waiting for you. */
function useWaitingNotifications(state: State | null, open: (id: number) => void) {
  const known = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (!state) return;
    const waiting = state.tickets.filter((t) => t.status === 'waiting');
    const title = `${state.project.name} · Foreman Board`;
    document.title = waiting.length ? `(${waiting.length}) ${title}` : title;
    const before = known.current;
    known.current = new Set(waiting.map((t) => t.id));
    if (!before || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    for (const t of waiting) {
      if (before.has(t.id)) continue;
      const n = new Notification(`#${t.id} te necesita`, { body: `${t.owner}: ${t.title}`, tag: `ticket-${t.id}` });
      n.onclick = () => (focus(), open(t.id));
    }
  }, [state]);
}

/** Desktop notification when another project gets a new ticket waiting for you. */
function useOtherProjectsWaiting(state: State | null) {
  const known = useRef<Record<string, number> | null>(null);
  useEffect(() => {
    if (!state) return;
    const before = known.current;
    known.current = Object.fromEntries(state.projects.map((p) => [p.id, p.waiting]));
    if (!before || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    for (const p of state.projects) {
      if (p.id === state.project.id || p.waiting <= (before[p.id] ?? 0)) continue;
      const n = new Notification(`${p.name}: un ticket te necesita`, { tag: `project-${p.id}` });
      n.onclick = () => (focus(), (location.href = `/p/${p.id}/#/board`));
    }
  }, [state]);
}

/** Desktop notification when a report is ready: everything asked for one request has closed. */
function useReportNotifications(state: State | null) {
  const known = useRef<number | null>(null);
  useEffect(() => {
    if (!state?.reports) return;
    const before = known.current;
    const latest = state.reports.latest;
    known.current = Math.max(before ?? 0, latest?.id ?? 0);
    if (before === null || !latest || latest.id <= before) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const n = new Notification('Informe listo', { body: latest.title, tag: `report-${latest.id}` });
    n.onclick = () => (focus(), (location.hash = `#/reports/f/${latest.id}`));
  }, [state]);
}

/** Foreman came back from a restart: the panel reloads, so it runs the new code too. */
function useReloadOnRestart(state: State | null) {
  const boot = useRef<string | null>(null);
  useEffect(() => {
    const now = state?.restart?.boot;
    if (!now) return;
    if (boot.current && boot.current !== now) location.reload();
    boot.current = now;
  }, [state?.restart?.boot]);
}

/** Restarting Foreman: waiting for what runs to finish. Everywhere, so you know why nothing starts. */
function RestartBar(props: { info: RestartInfo }) {
  const { info } = props;
  return (
    <div class="restart-bar" role="status">
      <span class="spinner" aria-hidden="true" />
      <span>
        {info.waiting
          ? `Foreman se reiniciará cuando termine${info.waiting === 1 ? ' la ejecución' : `n las ${info.waiting} ejecuciones`} en marcha. Mientras, no empieza nada nuevo; lo que escribas espera.`
          : 'Reiniciando Foreman…'}
      </span>
      <button class="link" onClick={() => confirm('¿Reiniciar ya? Lo que está en marcha se corta y se retoma solo al volver (menos un deploy, que pasaría a ti).') && api('/api/restart', { when: 'now' })}>
        Reiniciar ya
      </button>
      <button class="link" onClick={() => api('/api/restart', { when: 'cancel' })}>
        No reiniciar
      </button>
    </div>
  );
}

/** Desktop notification when the chat answers and you aren't looking. */
function useChatNotifications(state: State | null) {
  const wasRunning = useRef(false);
  useEffect(() => {
    if (!state) return;
    const before = wasRunning.current;
    wasRunning.current = !!state.chat.running;
    if (!before || state.chat.running || !document.hidden) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const who = state.agents.find((a) => a.id === state.chat.agent)?.name ?? 'El chat';
    const n = new Notification(`${who} te ha respondido`, { tag: 'chat' });
    n.onclick = () => (focus(), (location.hash = '#/chat'));
  }, [state]);
}

/** Tabs always in sight: where the work and the person's part of it are. */
const PRIMARY_TABS: [View, string][] = [
  ['board', 'Tablero'],
  ['tasks', 'Mis tareas'],
  ['chat', 'Chat'],
  ['reports', 'Informes'],
  ['deploy', 'Deploy'],
];
/** The rest, under «Más»: planning, what happened, and the team. Configuración is the ⚙ on the right. */
const MORE_TABS: [View, string][] = [
  ['todo', 'TODO'],
  ['specs', 'Specs'],
  ['autopilot', 'Autopilot'],
  ['loop', 'Loop'],
  ['activity', 'Actividad'],
  ['talk', 'Conversaciones'],
  ['history', 'Histórico'],
  ['agents', 'Agentes'],
];

/** What a tab shows next to its name: something waiting on you, or running. */
function TabBadge(props: { view: View; state: State; waiting: number }) {
  const { view: v, state } = props;
  if (v === 'board' && props.waiting > 0) return <span class="pill wait">{props.waiting}</span>;
  if (v === 'tasks' && state.tasks?.open) return <span class="pill wait">{state.tasks.open}</span>;
  if (v === 'reports' && state.reports?.unseen) return <span class="pill on">{state.reports.unseen}</span>;
  if (v === 'autopilot' && state.autopilot.active > 0) return <span class="count"> {state.autopilot.active}</span>;
  if (v === 'loop' && state.loop?.status === 'active') return <span class="pill on">en marcha</span>;
  if (v === 'loop' && state.loop?.status === 'paused') return <span class="pill wait">en pausa</span>;
  if (v === 'history' && state.archived > 0) return <span class="count"> {state.archived}</span>;
  if (v === 'chat' && state.chat.running) return <span class="pill on">respondiendo</span>;
  if (v === 'chat' && state.chat.unread) return <span class="pill wait" title={state.chat.unread === 1 ? 'Una conversación con respuestas sin leer' : `${state.chat.unread} conversaciones con respuestas sin leer`}>!</span>;
  if (v === 'deploy' && state.deploy.open) return <span class="pill on">en curso</span>;
  return null;
}

/** The project switcher: a spinner by each project with an agent at work, so you see it without going in. */
function ProjectMenu(props: { state: State; view: View }) {
  const { state } = props;
  const menu = useDropdown('.project-menu, .project-switch', 240);
  const working = (n: number) => {
    const label = n === 1 ? 'Un agente trabajando' : `${n} agentes trabajando`;
    return <span class="spinner" role="img" aria-label={label} title={label} />;
  };
  return (
    <>
      <button ref={menu.button} class="project-switch" aria-expanded={menu.open} aria-haspopup="menu" title="Cambiar de proyecto, o crear uno nuevo" onClick={menu.toggle}>
        {state.project.name}
        <span aria-hidden="true">▾</span>
      </button>
      {menu.open && (
        <div class="more-menu project-menu" role="menu" style={menu.style}>
          {state.projects.map((p) => (
            <a role="menuitem" href={`/p/${p.id}/#/${props.view}`} class={p.id === state.project.id ? 'active' : ''} key={p.id}>
              <span class="project-name">
                {p.name}
                {p.running > 0 && working(p.running)}
              </span>
              {p.id !== state.project.id && p.waiting > 0 && (
                <span class="pill wait" title={`${p.waiting} ${p.waiting === 1 ? 'ticket te espera' : 'tickets te esperan'}`}>
                  {p.waiting}
                </span>
              )}
            </a>
          ))}
          <a role="menuitem" href="/" class="project-new">
            Todos los proyectos
          </a>
          <a role="menuitem" href="/new/" class="project-new">
            ＋ Nuevo proyecto…
          </a>
        </div>
      )}
    </>
  );
}

/** «Más ▾»: the secondary tabs. Shows the current one's name when it is one of them. */
function MoreMenu(props: { items: [View, string][]; active: View; state: State; waiting: number }) {
  const menu = useDropdown('.more-menu, .more-button', 240);
  if (!props.items.length) return null;
  const current = props.items.find(([v]) => v === props.active);
  // Something worth a look in there (the loop paused, say) shows on the button too.
  const busy = props.items.some(([v]) => v !== props.active && (v === 'loop' ? props.state.loop?.status === 'paused' : false));
  return (
    <>
      <button ref={menu.button} class={`more-button ${current ? 'active' : ''}`} aria-expanded={menu.open} aria-haspopup="menu" onClick={menu.toggle}>
        {current ? current[1] : 'Más'}
        {busy && <span class="dot" aria-label="hay algo pendiente" />} ▾
      </button>
      {menu.open && (
        <div class="more-menu" role="menu" style={menu.style}>
          {props.items.map(([v, label]) => (
            <a role="menuitem" href={`#/${v}`} class={props.active === v ? 'active' : ''} key={v} onClick={() => menu.setOpen(false)}>
              {label}
              <TabBadge view={v} state={props.state} waiting={props.waiting} />
            </a>
          ))}
        </div>
      )}
    </>
  );
}

/** Configuración → Panel: what used to crowd the header. */
function PanelSettings(props: { state: State; theme: Theme; nextTheme: () => void; onNotify: () => void }) {
  const { state } = props;
  const notifications = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
  return (
    <section class="settings-card">
      <h2>Panel y funcionamiento</h2>
      <dl class="settings-terms">
        <dt>Tareas a la vez</dt>
        <dd>
          <select
            value={state.limits.maxConcurrentRuns}
            onChange={(e) => api('/api/concurrency', { runs: Number(e.currentTarget.value) })}
            aria-label="Tareas a la vez"
          >
            {Array.from({ length: Math.max(state.maxConcurrency, state.limits.maxConcurrentRuns) }, (_, i) => i + 1).map((n) => (
              <option value={n} key={n}>
                {n === 1 ? '1 tarea a la vez' : `${n} tareas a la vez`}
              </option>
            ))}
          </select>
          <span class="meta"> Comparten el repositorio: con más de una, dos agentes pueden tocar los mismos ficheros a la vez.</span>
        </dd>
        <dt>Uso</dt>
        <dd>
          {state.usage.lastHour}
          {state.limits.maxRunsPerHour ? ` de ${state.limits.maxRunsPerHour}` : ''} ejecuciones en la última hora · {state.usage.today} hoy
          <span class="meta"> (de tu suscripción: cuentan para los límites del plan)</span>
        </dd>
        <dt>Tema</dt>
        <dd>
          <button onClick={props.nextTheme} title="Auto (el del sistema), oscuro o claro">
            {THEME_LABEL[props.theme]}
          </button>
          <span class="meta"> Se recuerda en este navegador.</span>
        </dd>
        <dt>Avisos</dt>
        <dd>
          {notifications === 'granted' && 'Activados: te avisa cuando un ticket te necesita o el Chat te responde.'}
          {notifications === 'denied' && <span class="meta">Bloqueados en este navegador: se activan desde los permisos del sitio.</span>}
          {notifications === 'unsupported' && <span class="meta">Este navegador no tiene avisos.</span>}
          {notifications === 'default' && <button onClick={() => Notification.requestPermission().then(props.onNotify)}>Activar avisos</button>}
        </dd>
      </dl>
    </section>
  );
}

function App() {
  const version = useVersion();
  useTicker();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState('');
  const [route, go] = useRoute();
  const [creating, setCreating] = useState<Draft | null>(null);
  const [confirmingDeploy, setConfirmingDeploy] = useState(false);
  const [theme, nextTheme] = useTheme();
  // The machines' button opens the last one looked at.
  const lastMachine = useRef<string | null>(null);
  if (route.machine) lastMachine.current = route.machine;

  useEffect(() => {
    api<State>('/api/state').then(setState, (e) => setError(e.message));
  }, [version]);
  // A ticket and a machine's console share the right side: opening one closes the other.
  const open = (id: number | null) => go({ ticket: id, machine: null });
  useWaitingNotifications(state, open);
  useChatNotifications(state);
  useReloadOnRestart(state);
  useOtherProjectsWaiting(state);
  useReportNotifications(state);

  if (!state) return <p class="empty">{error || 'Cargando…'}</p>;
  PEOPLE.clear();
  PEOPLE.set('human', { name: state.human.name, color: state.human.color });
  PEOPLE.set('system', { name: 'Sistema', color: '#888' });
  for (const a of state.agents) PEOPLE.set(a.id, { name: a.name, color: a.color });
  for (const a of state.advisors ?? []) PEOPLE.set(a.id, { name: a.name, color: a.color });
  const waiting = state.tickets.filter((t) => t.status === 'waiting').length;
  const shown = (v: View) =>
    (v !== 'deploy' || !!state.deploy.agent) && (v !== 'autopilot' || state.autopilot.enabled) && (v !== 'loop' || !!state.loop?.agent) && (v !== 'specs' || !!state.specs?.folders.length);
  const primary = PRIMARY_TABS.filter(([v]) => shown(v));
  const secondary = MORE_TABS.filter(([v]) => shown(v));

  return (
    <>
      <header>
        <h1>
          <a href="/" class="logo-link" title="Todos los proyectos" aria-label="Todos los proyectos">
            <Logo />
          </a>
          <ProjectMenu state={state} view={route.view} />
          {!!state.machines?.length && (
            <MachinesButton machines={state.machines} open={route.machine !== null && route.machine !== undefined} toggle={() => go({ machine: route.machine != null ? null : (lastMachine.current ?? state.machines![0].id), ticket: null })} />
          )}
        </h1>
        <nav class="tabs">
          {primary.map(([v, label]) => (
            <a href={`#/${v}`} class={route.view === v ? 'active' : ''} key={v}>
              {label}
              <TabBadge view={v} state={state} waiting={waiting} />
            </a>
          ))}
          <MoreMenu items={secondary} active={route.view} state={state} waiting={waiting} />
        </nav>
        <AdvisorBar advisors={state.advisors ?? []} active={route.view === 'advisor' ? (route.advisor ?? null) : null} />
        <div class="header-status">
          {state.running.length === 1 &&
            state.running.map((r) => (
              // An advisor's view has no ticket panel (and «/t/» would read as an advisor id): open it on the board.
              <a
                class="badge running"
                href={`#/${route.view === 'advisor' ? 'board' : route.view}/t/${r.ticketId}`}
                key={r.runId}
                title={`${PEOPLE.get(r.agent)?.name ?? r.agent} trabaja en #${r.ticketId} desde hace ${duration(r.startedAt, null)}`}
              >
                <span class="spinner" aria-hidden="true" style={{ '--c': PEOPLE.get(r.agent)?.color } as any} />
                <span class="running-who">{PEOPLE.get(r.agent)?.name ?? r.agent}</span>
                <span class="running-where">
                  <span class="ref">#{r.ticketId}</span> · {duration(r.startedAt, null)}
                </span>
              </a>
            ))}
          {state.running.length > 1 && (
            <a class="badge running" href="#/board" title={state.running.map((r) => `${r.agent} en #${r.ticketId}`).join(' · ')}>
              <span class="spinner" aria-hidden="true" />
              {state.running.length} trabajando
            </a>
          )}
          {state.blocked && (
            <span class="badge warn" title={state.blocked}>
              ⚠ {state.blocked}
            </span>
          )}
        </div>
        <div class="header-actions">
          <QuotaMeters quota={state.quota} refreshing={state.quotaRefreshing} usage={state.usage} maxPerHour={state.limits.maxRunsPerHour} />
          <BarButtons state={state} />
          <button
            onClick={() => api('/api/pause', { paused: !state.paused })}
            class={state.paused ? 'paused' : 'icon-button'}
            title={state.paused ? 'Los agentes están parados: reanudar' : 'Pausar: no lanzar más agentes (lo que está en marcha termina)'}
            aria-label={state.paused ? 'Reanudar los agentes' : 'Pausar los agentes'}
          >
            {state.paused ? '▶ Reanudar' : '❚❚'}
          </button>
          <button class="primary" onClick={() => setCreating({})}>
            Nuevo ticket
          </button>
          <a href="#/settings" class={`icon-link ${route.view === 'settings' ? 'active' : ''}`} title="Configuración: proyecto, MCP, panel (tema, avisos, tareas a la vez)" aria-label="Configuración">
            ⚙
          </a>
        </div>
      </header>
      {state.restart?.pending && <RestartBar info={state.restart} />}

      <div class={route.ticket || confirmingDeploy ? 'with-detail' : ''}>
        {route.view === 'board' && <Board state={state} selected={route.ticket} open={open} />}
        {route.view === 'activity' && <ActivityView state={state} version={version} open={open} />}
        {route.view === 'agents' && <AgentsView state={state} selected={route.ticket} open={open} />}
        {route.view === 'todo' && <TodoView state={state} version={version} open={open} request={setCreating} />}
        {route.view === 'autopilot' && <AutopilotView state={state} version={version} open={open} />}
        {route.view === 'loop' && <LoopView state={state} version={version} open={open} />}
        {route.view === 'tasks' && <TasksView state={state} version={version} open={open} selected={route.doc} select={(doc) => go({ doc, ticket: null })} />}
        {route.view === 'reports' && <ReportsView state={state} version={version} open={open} selected={route.doc} select={(doc) => go({ doc, ticket: null })} />}
        {route.view === 'settings' && (
          <SettingsView
            state={state}
            version={version}
            panel={<PanelSettings state={state} theme={theme} nextTheme={nextTheme} onNotify={() => setState({ ...state })} />}
          />
        )}
        {route.view === 'specs' && <SpecsView state={state} version={version} doc={route.doc} select={(doc) => go({ doc })} />}
        {route.view === 'chat' && <ChatView state={state} version={version} conversation={route.conversation ?? null} go={(conversation) => go({ conversation, ticket: null })} />}
        {route.view === 'advisor' && route.advisor && (
          <AdvisorView
            state={state}
            version={version}
            advisor={route.advisor}
            conversation={route.conversation ?? null}
            doc={route.doc}
            go={(conversation) => go({ conversation })}
            openDoc={(doc) => go({ doc })}
          />
        )}
        {route.view === 'talk' && <ConversationsView state={state} version={version} open={open} />}
        {route.view === 'history' && <HistoryView state={state} version={version} selected={route.ticket} open={open} />}
        {route.view === 'deploy' && (
          <DeployView state={state} version={version} open={open} start={() => (open(null), setConfirmingDeploy(true))} />
        )}
      </div>

      {confirmingDeploy && !route.ticket && (
        <DeployConfirm
          close={() => setConfirmingDeploy(false)}
          created={(id) => (setConfirmingDeploy(false), go({ view: 'deploy', ticket: id }))}
        />
      )}
      {!route.ticket && route.machine != null && (
        <MachinesDrawer state={state} selected={route.machine} select={(machine) => go({ machine })} close={() => go({ machine: null })} />
      )}
      {route.ticket && (
        <TicketDetail
          id={route.ticket}
          version={version}
          running={state.running}
          state={state}
          close={() => open(null)}
          view={route.view}
        />
      )}
      {creating && (
        <NewTicket agents={state.agents} draft={creating} close={() => setCreating(null)} created={(id) => (setCreating(null), open(id))} />
      )}
    </>
  );
}

// ── Tablero ─────────────────────────────────────────────────────────────

function Board(props: { state: State; selected: number | null; open: (id: number) => void }) {
  const { state } = props;
  const [agent, setAgent] = useState('');
  const [priority, setPriority] = useState('');
  const [q, setQ] = useState('');
  const running = new Set(state.running.map((r) => r.ticketId));
  const query = q.trim().toLowerCase();
  const visible = state.tickets.filter(
    (t) =>
      (!agent || t.owner === agent || t.from === agent) &&
      (!priority || t.priority === priority) &&
      (!query ||
        `#${t.id} ${t.title} ${t.spec?.why ?? ''} ${t.spec?.context ?? ''} ${t.body}`.toLowerCase().includes(query)),
  );

  return (
    <>
      <DaySummaryBar state={state} agent={agent} setAgent={setAgent} />
      <AlertList alerts={state.alerts} open={props.open} />
      <div class="filters">
        <input type="search" placeholder="Buscar en tickets…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <select value={agent} onChange={(e) => setAgent(e.currentTarget.value)}>
          <option value="">Todos los agentes</option>
          {state.agents.map((a) => (
            <option value={a.id} key={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.currentTarget.value)}>
          <option value="">Cualquier prioridad</option>
          <option value="alta">Alta</option>
          <option value="normal">Normal</option>
          <option value="baja">Baja</option>
        </select>
      </div>
      <main class="board">
        {COLUMNS.map((col) => {
          const tickets = visible.filter((t) => columnOf(t, running.has(t.id)) === col.status);
          const shown = col.status === 'done' ? tickets.slice(0, 40) : tickets;
          return (
            <section class={`column ${col.status}`} key={col.status}>
              <h2 class="column-head">
                <span>
                  {col.label} <span class="count">{tickets.length}</span>
                </span>
                {col.status === 'done' && tickets.length > 0 && (
                  <button
                    class="archive-all"
                    title="Saca del tablero todos los tickets cerrados. Siguen en la pestaña Histórico."
                    onClick={() =>
                      confirm(`¿Archivar los ${state.tickets.filter((t) => t.status === 'done').length} tickets cerrados? Pasan al Histórico.`) &&
                      api('/api/archive', {})
                    }
                  >
                    Archivar
                  </button>
                )}
              </h2>
              {shown.map((t) => (
                <TicketCard
                  key={t.id}
                  t={t}
                  selected={props.selected === t.id}
                  running={running.has(t.id)}
                  open={props.open}
                  why={whyStopped(t, state)}
                  question={state.questions[t.id]}
                />
              ))}
            </section>
          );
        })}
      </main>
    </>
  );
}

/** A ticket on a board: who asks whom, what, and its state at a glance. */
function TicketCard(props: {
  t: Ticket;
  selected: boolean;
  running: boolean;
  open: (id: number) => void;
  showStatus?: boolean;
  why?: ReturnType<typeof whyStopped>;
  /** The question it waits on, when it shows images: its first one goes on the card. */
  question?: { messageId: number; images: number };
}) {
  const { t, running } = props;
  const thumb = t.status === 'waiting' && props.question?.images ? url(`/api/messages/${props.question.messageId}/images/0`) : null;
  return (
    <button
      class={`card ${props.selected ? 'selected' : ''} prio-${t.priority}`}
      style={{ '--c': PEOPLE.get(t.owner)?.color } as any}
      onClick={() => props.open(t.id)}
    >
      <div class="route">
        <span class="route-part">
          <span class="route-label">De</span>
          <Chip id={t.from} />
        </span>
        <span class="route-part">
          <span class="arrow">→</span>
          <span class="route-label">Para</span>
          <Chip id={t.owner} />
        </span>
      </div>
      <div class="card-title">
        <span class="id">#{t.id}</span> {t.title}
      </div>
      {thumb && (
        <div class="card-thumb">
          <img src={thumb} alt="" loading="lazy" />
          {props.question!.images > 1 && <span class="gallery-n">{props.question!.images} imágenes</span>}
        </div>
      )}
      <div class="meta">{ago(t.updatedAt)}</div>
      <WhyLine reason={props.why ?? null} />
      <div class="tags">
        {props.showStatus && (columnOf(t, running) === 'blocked' ? <span class="badge">Bloqueado</span> : <span class={`badge status-${t.status}`}>{STATUS_LABEL[t.status]}</span>)}
        {t.priority !== 'normal' && <span class={`badge prio-${t.priority}`}>prioridad {t.priority}</span>}
        {running && <span class="badge running">● trabajando</span>}
        {!running && t.wake && <span class="badge">en cola</span>}
        {t.status === 'doing' && t.awaiting === 'children' && <span class="badge">espera subtickets</span>}
        {t.status === 'doing' && t.awaiting === 'requester' && <span class="badge">pregunta a {t.from}</span>}
        {t.status === 'doing' && t.awaiting === 'task' && !t.wake && <span class="badge you">espera tu tarea</span>}
        {t.status === 'doing' && t.awaiting === 'timer' && !t.wake && t.wakeAt && (
          <span class="badge" title={t.checkBack ?? ''}>⏱ revisa a las {new Date(t.wakeAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}</span>
        )}
        {t.status !== 'done' && !!t.waitFor?.length && <span class="badge">
            espera a{' '}
            {t.waitFor.map((id, i) => (
              <span key={id}>
                {i > 0 && ', '}
                {/* The card is a button: a link can't go inside, so this opens the ticket by hand. */}
                <span
                  class="ref ref-link"
                  role="link"
                  tabIndex={0}
                  title={`Abrir #${id}`}
                  onClick={(e) => (e.stopPropagation(), props.open(id))}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), e.stopPropagation(), props.open(id))}
                >
                  #{id}
                </span>
              </span>
            ))}
          </span>}
        {t.reassigns > 0 && <span class="badge">reasignado ×{t.reassigns}</span>}
        {t.outcome === 'failed' && <span class="badge warn">fallido</span>}
        {t.outcome === 'cancelled' && <span class="badge">cancelado</span>}
        {t.parentId && <span class="badge">de <span class="ref">#{t.parentId}</span></span>}
        {t.schedule && <span class="badge" title={t.schedule.rule}>⟳ programado</span>}
        {t.loopTurn && <span class="badge by-loop">turno del loop</span>}
        {t.fromLoop && <span class="badge by-loop">del loop</span>}
      </div>
    </button>
  );
}

// ── Actividad ───────────────────────────────────────────────────────────

function activityLine(a: Activity): { icon: string; text: any; body?: string } {
  const who = <Chip id={a.actor} />;
  const ticket = <strong><span class="ref">#{a.ticketId}</span></strong>;
  switch (a.kind) {
    case 'ticket':
      return { icon: '＋', text: <>{who} abre {ticket} para <Chip id={a.detail} /></> };
    case 'run_start':
      return { icon: '▶', text: <>{who} empieza a trabajar en {ticket}</> };
    case 'run_end':
      return {
        icon: a.detail === 'ok' ? '■' : '✕',
        text: (
          <>
            {who} termina en {ticket} ({a.detail}){a.digest && <>: <DigestLine digest={a.digest} /></>}
          </>
        ),
        body: a.text || undefined,
      };
    default:
      return {
        icon: a.detail === 'question' ? '?' : a.detail === 'result' ? '✓' : '·',
        text: <>{who} · {KIND_LABEL[a.detail] ?? a.detail} en {ticket}</>,
        body: a.text,
      };
  }
}

const ACTIVITY_PAGE = 50;
type ActivityPage = { items: Activity[]; more: boolean };

/**
 * The newest lines first, a page at a time: the server walks back from a cursor, so it stays
 * fast however long the history gets. New lines arriving while you read are added on top.
 */
function ActivityView(props: { state: State; version: number; open: (id: number) => void }) {
  const [agent, setAgent] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Activity[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const sentinel = useRef<HTMLLIElement>(null);

  const url = (before?: Activity) => {
    const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE) });
    if (agent) params.set('agent', agent);
    const ticket = q.trim().match(/^#(\d+)$/);
    if (ticket) params.set('ticket', ticket[1]);
    else if (q.trim()) params.set('q', q.trim());
    if (before) params.set('before', `${before.at}|${before.key}`);
    return `/api/activity?${params}`;
  };

  // A new search starts over.
  useEffect(() => {
    let live = true;
    const t = setTimeout(
      () => api<ActivityPage>(url()).then((p) => live && (setItems(p.items), setMore(p.more)), () => {}),
      q ? 250 : 0,
    );
    return () => ((live = false), clearTimeout(t));
  }, [agent, q]);

  // Something happened: put the new lines on top and keep the pages already loaded.
  useEffect(() => {
    if (!items) return;
    let live = true;
    api<ActivityPage>(url()).then((p) => {
      if (!live) return;
      setItems((old) => {
        if (!old?.length) return (setMore(p.more), p.items);
        const known = p.items.findIndex((a) => a.key === old[0].key);
        if (known < 0) return (setMore(p.more), p.items); // more than a page arrived: start again from the top
        return known ? [...p.items.slice(0, known), ...old] : old;
      });
    }, () => {});
    return () => void (live = false);
  }, [props.version]);

  const loadMore = () => {
    if (!items?.length || loading) return;
    setLoading(true);
    api<ActivityPage>(url(items[items.length - 1]))
      .then((p) => (setItems([...items, ...p.items]), setMore(p.more)), () => {})
      .finally(() => setLoading(false));
  };

  // Scrolling to the end loads the next page.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && loadMore(), { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  });

  return (
    <main class="activity">
      <div class="filters">
        <input type="search" placeholder="Buscar en la actividad… (o #123)" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <select value={agent} onChange={(e) => setAgent(e.currentTarget.value)}>
          <option value="">Todos los agentes</option>
          <option value="human">Tú</option>
          {props.state.agents.map((a) => (
            <option value={a.id} key={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      <ol class="timeline">
        {items?.map((a) => {
          const line = activityLine(a);
          return (
            <li key={a.key} class={`act ${a.kind} ${a.detail}`}>
              <span class="icon">{line.icon}</span>
              <div class="act-main">
                <div>
                  <span class="act-text">{line.text}</span>{' '}
                  <button class="link" onClick={() => props.open(a.ticketId)}>
                    {a.ticketTitle}
                  </button>
                  <span class="meta"> · {clock(a.at)} ({ago(a.at)})</span>
                </div>
                {line.body && (
                  <details>
                    <summary class="meta">{plain(line.body)}</summary>
                    <Markdown text={line.body} />
                  </details>
                )}
              </div>
            </li>
          );
        })}
        {!items && <li class="meta">Cargando…</li>}
        {items && !items.length && <li class="meta">{q || agent ? 'Nada coincide con la búsqueda.' : 'Todavía no ha pasado nada.'}</li>}
        {more && (
          <li ref={sentinel} class="timeline-more">
            <button class="more" disabled={loading} onClick={loadMore}>
              {loading ? 'Cargando…' : 'Ver más'}
            </button>
          </li>
        )}
      </ol>
    </main>
  );
}

// ── TODO ────────────────────────────────────────────────────────────────

const shortTitle = (text: string) => {
  const flat = text.split('\n')[0].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '');
  return flat.length <= 120 ? flat : flat.slice(0, flat.lastIndexOf(' ', 117)) + '…';
};

/** TODO.md as it is on disk, with the ticket each task was requested in. */
function TodoView(props: { state: State; version: number; open: (id: number) => void; request: (d: Draft) => void }) {
  const [data, setData] = useState<TodoData | null>(null);
  const [show, setShow] = useState<'pending' | 'done' | 'all'>('pending');
  const [q, setQ] = useState('');
  useEffect(() => {
    api<TodoData>('/api/todo').then(setData, () => {});
  }, [props.version]);
  if (!data) return <p class="empty">Cargando TODO.md…</p>;

  const planner = props.state.planners[0] ?? props.state.agents[0]?.id;
  const query = q.trim().toLowerCase();
  const all = data.sections.flatMap((s) => s.items);
  const pending = all.filter((i) => !i.done).length;
  const requested = all.filter((i) => !i.done && data.links[i.key] && data.links[i.key].status !== 'done').length;

  const ask = (section: TodoSection, item: TodoItem) =>
    props.request({
      to: planner,
      title: shortTitle(item.text),
      why: `Tarea de TODO.md, sección «${section.title}»:\n\n${item.text}`,
      doneWhen: 'Está hecho lo que pide la tarea de TODO.md',
      todo: { key: item.key, section: section.title },
    });

  return (
    <main class="todo">
      <div class="filters">
        <input type="search" placeholder="Buscar en TODO.md…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <select value={show} onChange={(e) => setShow(e.currentTarget.value as typeof show)}>
          <option value="pending">Pendientes</option>
          <option value="done">Hechas</option>
          <option value="all">Todas</option>
        </select>
        <span class="meta">
          {pending} pendientes · {requested} pedidas · {all.length - pending} hechas · <code>{data.file}</code>
        </span>
      </div>
      {data.sections.map((section) => {
        const items = section.items.filter(
          (i) => (show === 'all' || (show === 'done') === i.done) && (!query || i.text.toLowerCase().includes(query)),
        );
        if (!items.length) return null;
        const open = section.items.filter((i) => !i.done).length;
        return (
          <details class="todo-section" open={!!query || show !== 'pending' || open > 0} key={section.line}>
            <summary>
              <h2>{section.title}</h2>
              <span class="count">
                {open} pendientes de {section.items.length}
              </span>
            </summary>
            <ul class="todo-items">
              {items.map((item) => {
                const link = data.links[item.key];
                const active = link && link.status !== 'done';
                return (
                  <li class={`todo-item ${item.done ? 'done' : ''}`} key={item.line}>
                    <span class="check" aria-label={item.done ? 'hecha' : 'pendiente'}>
                      {item.done ? '☑' : '☐'}
                    </span>
                    <div class="todo-text">
                      <Markdown text={item.text} />
                    </div>
                    <div class="todo-actions">
                      {link && (
                        <button class={`badge status-${link.status}`} onClick={() => props.open(link.ticketId)}>
                          <span class="ref">#{link.ticketId}</span> · {link.outcome && link.outcome !== 'done' ? link.outcome : STATUS_LABEL[link.status]}
                        </button>
                      )}
                      {link && <Chip id={link.owner} />}
                      {!item.done && !active && planner && (
                        <button onClick={() => ask(section, item)}>
                          Pedir a <Chip id={planner} />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </details>
        );
      })}
    </main>
  );
}

// ── Histórico ───────────────────────────────────────────────────────────

const OUTCOME_LABEL = { done: 'hecho', failed: 'fallido', cancelled: 'cancelado' } as const;
const PAGE = 100;

/** Closed tickets taken off the board, with search. They open like any other ticket. */
function HistoryView(props: { state: State; version: number; selected: number | null; open: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [agent, setAgent] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState<{ tickets: Ticket[]; total: number } | null>(null);
  useEffect(() => {
    const params = new URLSearchParams({ q, agent, limit: String(limit) });
    const t = setTimeout(() => api<{ tickets: Ticket[]; total: number }>(`/api/history?${params}`).then(setData, () => {}), 150);
    return () => clearTimeout(t);
  }, [props.version, q, agent, limit]);

  return (
    <main class="history">
      <div class="filters">
        <input type="search" placeholder="Buscar en el histórico…" value={q} onInput={(e) => (setQ(e.currentTarget.value), setLimit(PAGE))} />
        <select value={agent} onChange={(e) => (setAgent(e.currentTarget.value), setLimit(PAGE))}>
          <option value="">Todos los agentes</option>
          {props.state.agents.map((a) => (
            <option value={a.id} key={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <span class="meta">{data ? `${data.total} tickets archivados` : 'Cargando…'}</span>
      </div>
      {data && !data.total && (
        <p class="meta history-empty">
          {q || agent ? 'Nada coincide con la búsqueda.' : 'Todavía no hay nada archivado. En el tablero, «Archivar» en la columna Done pasa aquí los tickets cerrados.'}
        </p>
      )}
      <ol class="history-list">
        {data?.tickets.map((t) => (
          <li key={t.id}>
            <button
              class={`history-row ${props.selected === t.id ? 'selected' : ''}`}
              style={{ '--c': PEOPLE.get(t.owner)?.color } as any}
              onClick={() => props.open(t.id)}
            >
              <span class={`badge outcome-${t.outcome}`}>{t.outcome ? OUTCOME_LABEL[t.outcome] : 'cerrado'}</span>
              <span class="history-title">
                <span class="id">#{t.id}</span> {t.title}
              </span>
              <span class="route">
                <Chip id={t.from} /> <span class="arrow">→</span> <Chip id={t.owner} />
              </span>
              <span class="meta">
                {new Date(t.updatedAt).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {data && data.tickets.length < data.total && (
        <button class="more" onClick={() => setLimit(limit + PAGE)}>
          Ver más ({data.total - data.tickets.length})
        </button>
      )}
    </main>
  );
}

// ── Agentes ─────────────────────────────────────────────────────────────

const STATUS_ORDER: Record<Status, number> = { waiting: 0, doing: 1, backlog: 2, done: 3 };

/** One column per agent, with the same cards as the board. */
const DECISIONS: { mode: DecisionMode; label: string; help: string }[] = [
  { mode: 'ask', label: 'Pregunta siempre', help: 'Cuando hay opciones, te pregunta con las alternativas y cuál recomienda.' },
  {
    mode: 'safe',
    label: 'Decide, salvo lo irreversible',
    help: 'Elige la opción que recomienda y sigue. Te pregunta antes de algo irreversible o hacia fuera: borrar, publicar, desplegar, escribir a alguien.',
  },
  {
    mode: 'auto',
    label: 'Decide siempre',
    help: 'Elige siempre la opción que recomienda, también en lo irreversible que sus permisos le dejen. Solo pregunta si le falta un dato tuyo.',
  },
];

/** How an agent decides when there are options. Applies from its next run. */
function DecisionPicker(props: { agent: Agent }) {
  const mode = props.agent.decisions ?? 'safe';
  const [error, setError] = useState('');
  const pick = (next: DecisionMode) =>
    next !== mode && api('/api/decisions', { agent: props.agent.id, mode: next }).then(() => setError(''), (e) => setError((e as Error).message));
  return (
    <div class="decisions">
      <div class="segmented" role="radiogroup" aria-label={`Cómo decide ${props.agent.name}`}>
        {DECISIONS.map((d) => (
          <button role="radio" aria-checked={d.mode === mode} class={d.mode === mode ? 'on' : ''} title={d.help} onClick={() => pick(d.mode)} key={d.mode}>
            {d.label}
          </button>
        ))}
      </div>
      <p class="meta">
        {DECISIONS.find((d) => d.mode === mode)!.help} Lo que tiene prohibido (git push, desplegar sin tu confirmación) sigue prohibido.
      </p>
      {error && <p class="error">{error}</p>}
    </div>
  );
}

const MODELS: { id: string; label: string; help: string }[] = [
  { id: 'opus', label: 'Opus', help: 'El que mejor razona: para planificar, revisar y lo difícil. Gasta la cuota del plan más deprisa.' },
  { id: 'sonnet', label: 'Sonnet', help: 'Equilibrado: el de casi todo el trabajo de código.' },
  { id: 'haiku', label: 'Haiku', help: 'Rápido y el que menos cuota gasta: para tareas sencillas y repetitivas.' },
];

/** Which Claude model the agent runs with. Applies from its next run (and the Chat's next turn). */
function ModelPicker(props: { agent: Agent }) {
  const current = props.agent.model ?? 'opus';
  const [error, setError] = useState('');
  const pick = (next: string) => next !== current && api('/api/model', { agent: props.agent.id, model: next }).then(() => setError(''), (e) => setError((e as Error).message));
  const known = MODELS.find((m) => m.id === current);
  return (
    <div class="decisions">
      <div class="segmented" role="radiogroup" aria-label={`Modelo de ${props.agent.name}`}>
        {MODELS.map((m) => (
          <button role="radio" aria-checked={m.id === current} class={m.id === current ? 'on' : ''} title={m.help} onClick={() => pick(m.id)} key={m.id}>
            {m.label}
          </button>
        ))}
      </div>
      <p class="meta">{known ? `Modelo: ${known.help}` : `Modelo: ${current}, el que dice su foreman.json. Elige uno para cambiarlo.`}</p>
      {error && <p class="error">{error}</p>}
    </div>
  );
}

function AgentsView(props: { state: State; selected: number | null; open: (id: number) => void }) {
  const { state } = props;
  const running = new Set(state.running.map((r) => r.ticketId));
  return (
    <main class="board agents-board" style={{ '--cols': state.agents.length } as any}>
      {state.agents.map((a) => {
        const stats = state.agentStats.find((s) => s.id === a.id);
        const run = state.running.find((r) => r.agent === a.id);
        const mine = state.tickets
          .filter((t) => t.owner === a.id && t.status !== 'done')
          .sort((x, y) => STATUS_ORDER[x.status] - STATUS_ORDER[y.status] || y.updatedAt.localeCompare(x.updatedAt));
        return (
          <section class="column agent-column" style={{ '--c': a.color } as any} key={a.id}>
            <div class="agent-col-head">
              <h2>
                <Chip id={a.id} /> <span class="count">{mine.length}</span>
              </h2>
              {run ? (
                <button class="badge running" onClick={() => props.open(run.ticketId)}>
                  ● trabajando en <span class="ref">#{run.ticketId}</span> · {duration(run.startedAt, null)}
                </button>
              ) : (
                <span class="badge">en espera</span>
              )}
              <p class="meta">{a.description}</p>
              {!!a.mcp?.length && (
                <p class="meta agent-mcp" title="Servidores MCP que tiene además del de Foreman (mcpServers en foreman.json)">
                  MCP: {a.mcp.join(', ')}
                </p>
              )}
              <ModelPicker agent={a} />
              <DecisionPicker agent={a} />
              {stats && (
                <p class="agent-stats meta">
                  <span class={stats.open.waiting ? 'wait' : ''}>{stats.open.waiting} esperando a ti</span> · {stats.open.doing} doing ·{' '}
                  {stats.open.backlog} backlog
                  <br />
                  Hoy: {stats.doneToday} cerrados · {stats.runsToday} ejecuciones
                  {stats.lastRunAt && <> · última {ago(stats.lastRunAt)}</>}
                </p>
              )}
            </div>
            {mine.map((t) => (
              <TicketCard
                key={t.id}
                t={t}
                selected={props.selected === t.id}
                running={running.has(t.id)}
                open={props.open}
                showStatus
                why={whyStopped(t, state)}
                question={state.questions[t.id]}
              />
            ))}
            {!mine.length && <p class="meta empty-col">Sin tickets abiertos.</p>}
            {a.owns.length > 0 && (
              <details class="owns-box">
                <summary class="meta">Rutas que son suyas ({a.owns.length})</summary>
                <ul class="owns">
                  {a.owns.map((o) => (
                    <li key={o}>
                      <code>{o}</code>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        );
      })}
    </main>
  );
}

// ── Detalle de un ticket ────────────────────────────────────────────────

function Section(props: { title: string; children: any }) {
  return (
    <section class="spec-section">
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function TicketDetail(props: {
  id: number;
  version: number;
  running: RunningRun[];
  state: State;
  close: () => void;
  view: View;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Detail>(`/api/tickets/${props.id}`).then(setDetail, (e) => setError(e.message));
  }, [props.id, props.version]);
  useEffect(() => setDraft(''), [props.id]);
  useCloseOnOutsideClick(props.close);

  // The question it waits on, if it came with a form: filled in here, sent with «Enviar».
  const asked = detail?.ticket.status === 'waiting' ? [...detail.messages].reverse().find((m) => m.kind === 'question') : null;
  const askedForm = asked?.form ?? null;
  const formState = useForm(askedForm, asked?.id);
  const act = async (action: string, body = draft, form?: unknown) => {
    setBusy(true);
    setError('');
    try {
      setDetail(await api<Detail>(`/api/tickets/${props.id}/${action}`, form === undefined ? { body } : { body, form }));
      setDraft('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!detail)
    return (
      <aside class="detail">
        <p>{error || 'Cargando…'}</p>
      </aside>
    );
  if (detail.ticket.deploy) return <DeployDetail detail={detail} version={props.version} state={props.state} close={props.close} />;
  const { ticket: t, messages, children, runs } = detail;
  const question = t.status === 'waiting' ? [...messages].reverse().find((m) => m.kind === 'question') : null;
  const liveRun = props.running.find((r) => r.ticketId === t.id);
  /** The form an answer answers: the last question with one before it. */
  const formFor = (id: number) => messages.filter((x) => x.id < id && x.kind === 'question').pop()?.form ?? null;
  const link = (id: number) => `#/${props.view}/t/${id}`;

  return (
    <aside class="detail">
      <div class="detail-head">
        <h2>
          <span class="id">#{t.id}</span> {t.title}
        </h2>
        <button onClick={props.close} aria-label="Cerrar">
          ×
        </button>
      </div>
      <div class="tags">
        <span class={`badge status-${t.status}`}>{STATUS_LABEL[t.status]}</span>
        {t.outcome && t.outcome !== 'done' && <span class="badge warn">{t.outcome}</span>}
        <span class={`badge prio-${t.priority}`}>prioridad {t.priority}</span>
        {liveRun && <span class="badge running">● trabajando · {duration(liveRun.startedAt, null)}</span>}
        {t.archivedAt && <span class="badge">en el histórico</span>}
        {t.loopTurn && (
          <a class="badge by-loop" href="#/loop" title="Lo abrió el loop para decidir qué hacer">
            turno del loop
          </a>
        )}
        {t.fromLoop && (
          <a class="badge by-loop" href="#/loop" title="Lo abrió el loop en uno de sus turnos">
            del loop
          </a>
        )}
        {t.fixesDeploy && (
          <a class="badge warn" href={`#/deploy/t/${t.fixesDeploy}`} title="Lo abrió Foreman al fallar ese deploy">
            arregla el deploy <span class="ref">#{t.fixesDeploy}</span>
          </a>
        )}
        {t.schedule && (
          <a class="badge" href="#/autopilot" title={`Programación #${t.schedule.id}`}>
            ⟳ {t.schedule.rule}
          </a>
        )}
        <span class="meta">creado {ago(t.createdAt)}</span>
        {t.parentId && (
          <span class="meta">
            · subticket de <a href={link(t.parentId)}><span class="ref">#{t.parentId}</span></a>
          </span>
        )}
        {t.todo && (
          <a class="badge" href="#/todo" title={t.todo.key}>
            TODO.md · {t.todo.section}
          </a>
        )}
      </div>
      <WhyLine reason={whyStopped(t, props.state)} long />
      {(() => {
        // An operator's ticket: its machine's console, on this same side.
        const machine = props.state.agents.find((a) => a.id === t.owner)?.machine;
        if (!machine) return null;
        const to = `#/${props.view === 'advisor' ? 'board' : props.view}/m/${machine}`;
        return (
          <p class="ticket-console">
            <a href={to}>
              <ScreenIcon /> Ver la consola de {props.state.machines?.find((m) => m.id === machine)?.name ?? machine}
            </a>
            {question?.approval ? <span class="meta"> · el operador pide ejecutar un comando: «Ejecutar» lo ejecuta y lo ves en la consola</span> : null}
          </p>
        );
      })()}
      <TaskLinks tasks={detail.tasks} />
      <h3>Conversación <span class="meta">· lo más nuevo arriba</span></h3>
      <div class="compose" id="compose">
        {askedForm && (
          <div class="form-box">
            <FormFields form={askedForm} values={formState.values} set={formState.set} disabled={busy} />
          </div>
        )}
        {question?.options && !askedForm && (
          <div class="options">
            {question.options.map((o) => (
              <button
                disabled={busy}
                // With something written, the option carries it: «Cambios» and what to change.
                onClick={() => act('answer', draft.trim() ? `${o}\n\n${draft.trim()}` : o)}
                title={draft.trim() ? `Responde «${o}» con lo que has escrito debajo` : `Responde «${o}»`}
                key={o}
              >
                {o}
              </button>
            ))}
          </div>
        )}
        <textarea
          value={draft}
          onInput={(e) => setDraft(e.currentTarget.value)}
          placeholder={
            t.status === 'waiting' ? (askedForm ? 'Una nota con el formulario (opcional), o tu respuesta si prefieres no rellenarlo…' : 'Tu respuesta… (admite Markdown)') : t.status === 'done' ? 'Qué falta (para reabrir)…' : 'Comentario para el agente…'
          }
          rows={4}
        />
        {error && <p class="error">{error}</p>}
        <div class="actions">
          {t.status === 'waiting' && askedForm && (
            <button
              class="primary"
              disabled={busy || formState.missing.length > 0}
              title={missingText(formState.missing) || 'Envía el formulario, con lo que hayas escrito debajo como nota'}
              onClick={() => act('answer', draft, formState.values)}
            >
              {askedForm.submit || 'Enviar'}
            </button>
          )}
          {t.status === 'waiting' && (
            <button class={askedForm ? '' : 'primary'} disabled={busy || !draft.trim()} onClick={() => act('answer')} title={askedForm ? 'Responder solo con el texto, sin el formulario' : undefined}>
              {askedForm ? 'Responder sin formulario' : 'Responder'}
            </button>
          )}
          {/* Foreman handed it back (a failed or cut run, a limit): going on is the usual answer. */}
          {t.status === 'waiting' && question?.author === 'system' && (
            <button
              class={draft.trim() ? '' : 'primary'}
              disabled={busy}
              onClick={() => act('answer', `Sigue donde lo dejaste.${draft.trim() ? `\n\n${draft.trim()}` : ''}`)}
              title={draft.trim() ? 'Que siga donde lo dejó, con lo que has escrito como indicación' : 'Que siga donde lo dejó'}
            >
              Seguir
            </button>
          )}
          {(t.status === 'backlog' || t.status === 'doing') && (
            <button disabled={busy || !draft.trim()} onClick={() => act('comment')}>
              Comentar
            </button>
          )}
          {t.status === 'done' && (
            <button disabled={busy || !draft.trim()} onClick={() => act('reopen')}>
              Reabrir
            </button>
          )}
          {t.status !== 'done' && (
            <button disabled={busy} onClick={() => confirm(`¿Cerrar #${t.id}?`) && act('close')}>
              Cerrar ticket
            </button>
          )}
          {t.status === 'done' && (
            <button disabled={busy} onClick={() => act(t.archivedAt ? 'unarchive' : 'archive', '')}>
              {t.archivedAt ? 'Devolver al tablero' : 'Archivar'}
            </button>
          )}
        </div>
      </div>

      <ol class="thread">
        {[...messages].reverse().map((m) => (
          <li class={`msg ${m.kind} ${m.author === 'human' ? 'mine' : ''}`} style={{ '--c': PEOPLE.get(m.author)?.color } as any} key={m.id}>
            <div class="msg-head">
              <Chip id={m.author} />
              <span class="meta">
                {KIND_LABEL[m.kind] ?? m.kind} · {clock(m.createdAt)} ({ago(m.createdAt)})
              </span>
            </div>
            {m.answers && formFor(m.id) ? (
              <>
                <FormAnswersView form={formFor(m.id)!} answers={m.answers} />
                {answerNote(m.body) && <Markdown text={answerNote(m.body)} />}
              </>
            ) : (
              <Markdown text={m.body} />
            )}
            {m.form && (
              <p class="meta form-note">
                📋 Con un formulario de {m.form.fields.length} {m.form.fields.length === 1 ? 'campo' : 'campos'}
                {m.id === asked?.id ? ': lo tienes arriba.' : '.'}
              </p>
            )}
            {m.images.length > 0 && <Gallery images={m.images} src={(i) => url(`/api/messages/${m.id}/images/${i}`)} />}
          </li>
        ))}
        {!messages.length && <li class="meta">Sin mensajes todavía.</li>}
      </ol>

      <ExplainBox detail={detail} />

      <div class="spec">
        <Section title="De quién y para quién">
          <p class="route">
            <span class="route-part">
              <span class="route-label">De</span>
              <Chip id={t.from} />
            </span>
            <span class="route-part">
              <span class="arrow">→</span>
              <span class="route-label">Para</span>
              <Chip id={t.owner} />
            </span>
          </p>
        </Section>
        {t.spec && (
          <>
            <Section title="Por qué">
              <Markdown text={t.spec.why} />
            </Section>
            {t.spec.context && (
              <Section title="Contexto">
                <Markdown text={t.spec.context} />
              </Section>
            )}
            <Section title="Hecho cuando">
              {t.spec.doneWhen.length ? (
                <ul class="criteria">
                  {t.spec.doneWhen.map((c, k) => (
                    <li key={k}>
                      <Markdown text={c} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p class="meta">Cuando esté hecho lo que pide el ticket.</p>
              )}
            </Section>
            {t.spec.limits && (
              <Section title="Límites">
                <Markdown text={t.spec.limits} />
              </Section>
            )}
            {t.spec.notes && (
              <Section title="Comentarios">
                <Markdown text={t.spec.notes} />
              </Section>
            )}
          </>
        )}
        {t.body && (
          <Section title="Detalle">
            <Markdown text={t.body} />
          </Section>
        )}
        {t.attachments.length > 0 && (
          <Section title="Imágenes">
            <Gallery images={t.attachments} src={(i) => url(`/api/tickets/${t.id}/images/${i}`)} />
          </Section>
        )}
        {t.schedule?.preview && (
          <Section title="Programado">
            <Markdown text={t.schedule.preview} />
          </Section>
        )}
      </div>

      {(t.parentId || children.length > 0) && (
        <Section title="Cadena de tickets">
          <TicketTree ticket={t} tickets={[...props.state.tickets, ...children]} link={link} />
        </Section>
      )}

      {runs.length > 0 && (
        <>
          <h3>Ejecuciones</h3>
          {runs.map((r, k) => (
            <RunTimeline key={r.id} run={r} live={liveRun?.runId === r.id} version={props.version} initiallyOpen={k === 0} />
          ))}
        </>
      )}
    </aside>
  );
}

const EVENT_ICON: Record<RunEvent['kind'], string> = { text: '💬', tool: '🔧', tool_error: '⚠', info: 'ℹ' };

/** What the agent did in one run, step by step. Refreshes live while the run is going. */
function RunTimeline(props: { run: Run; live: boolean; version: number; initiallyOpen: boolean }) {
  const r = props.run;
  const [open, setOpen] = useState(props.initiallyOpen);
  const [events, setEvents] = useState<RunEvent[] | null>(null);
  useEffect(() => {
    if (open) api<RunEvent[]>(`/api/runs/${r.id}/events`).then(setEvents, () => {});
  }, [open, props.version, r.id]);
  const tools = events?.filter((e) => e.kind === 'tool').length ?? 0;

  return (
    <details class={`run ${props.live ? 'live' : ''}`} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span class={r.status === 'ok' || r.status === 'running' ? '' : 'warn'}>
          {props.live ? '● ' : ''}Ejecución {r.id} · <Chip id={r.agent} /> · {r.status}
        </span>
        <span class="meta">
          {' '}
          · {clock(r.startedAt)} · {duration(r.startedAt, r.endedAt)}
          {events ? ` · ${tools} herramientas` : ''}
        </span>
        {r.digest && (
          <div class="run-digest">
            <DigestLine digest={r.digest} />
          </div>
        )}
      </summary>
      {r.error && <pre class="error">{r.error}</pre>}
      <ol class="events">
        {events?.map((e) => (
          <li class={`ev ${e.kind}`} key={e.id}>
            <span class="meta">{clock(e.at)}</span> <span>{EVENT_ICON[e.kind]}</span>{' '}
            {e.detail && e.detail !== e.summary ? (
              <details>
                <summary>{e.summary}</summary>
                {e.kind === 'text' ? <Markdown text={e.detail} /> : <pre class="md-code"><code>{e.detail}</code></pre>}
              </details>
            ) : (
              <span>{e.summary}</span>
            )}
          </li>
        ))}
        {events && !events.length && <li class="meta">Sin pasos registrados.</li>}
      </ol>
    </details>
  );
}

// ── Nuevo ticket ────────────────────────────────────────────────────────

// Same limits as the server (bus.ts); checked here too so you hear about it before uploading.
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 6;
const MAX_IMAGE_MB = 5;
type Picked = { file: File; url: string };

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function NewTicket(props: { agents: Agent[]; draft: Draft; close: () => void; created: (id: number) => void }) {
  const { todo, ...draft } = props.draft;
  const [form, setForm] = useState({
    to: props.agents[0]?.id ?? '',
    title: '',
    why: '',
    context: '',
    doneWhen: '',
    limits: '',
    notes: '',
    priority: 'normal',
    ...draft,
  });
  const [error, setError] = useState('');
  const [images, setImages] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: Event) => setForm({ ...form, [k]: (e.currentTarget as HTMLInputElement).value });
  const addImages = (files: ArrayLike<File>) => {
    const picked: Picked[] = [];
    for (const file of Array.from(files)) {
      if (!IMAGE_TYPES.includes(file.type)) {
        setError(`«${file.name}» no es una imagen PNG, JPEG, GIF o WebP`);
        continue;
      }
      if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
        setError(`«${file.name}» pasa de ${MAX_IMAGE_MB} MB`);
        continue;
      }
      picked.push({ file, url: URL.createObjectURL(file) });
    }
    setImages((now) => {
      const all = [...now, ...picked];
      if (all.length > MAX_IMAGES) setError(`Como mucho ${MAX_IMAGES} imágenes`);
      return all.slice(0, MAX_IMAGES);
    });
  };
  // Pasting a screenshot anywhere in the form attaches it.
  const paste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addImages(files);
  };
  const drop = (e: DragEvent) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    addImages(e.dataTransfer.files);
  };
  const remove = (i: number) => setImages((now) => (URL.revokeObjectURL(now[i].url), now.filter((_, k) => k !== i)));
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    try {
      const doneWhen = form.doneWhen.split('\n').map((l) => l.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean);
      const encoded = await Promise.all(images.map(async ({ file }) => ({ name: file.name, type: file.type, data: await base64(file) })));
      const t = await api<Ticket>('/api/tickets', { ...form, doneWhen, todo, images: encoded });
      images.forEach((p) => URL.revokeObjectURL(p.url));
      props.created(t.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ready = form.title.trim() && form.why.trim();
  return (
    <div class="modal" onClick={(e) => e.target === e.currentTarget && props.close()}>
      <form onSubmit={submit} onPaste={paste} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        <h2>Nuevo ticket</h2>
        {todo && (
          <p class="todo-note">
            Tarea de TODO.md · sección «{todo.section}». Cuando el ticket se cierre como hecho, se marcará sola en TODO.md.
          </p>
        )}
        <div class="row">
          <label>
            Para quién
            <select value={form.to} onChange={set('to')}>
              {props.agents.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Prioridad
            <select value={form.priority} onChange={set('priority')}>
              <option value="alta">Alta</option>
              <option value="normal">Normal</option>
              <option value="baja">Baja</option>
            </select>
          </label>
        </div>
        <p class="meta">
          <Chip id={form.to} /> {props.agents.find((a) => a.id === form.to)?.description}
        </p>
        <label>
          Qué <span class="meta">· la tarea en una línea, empezando por un verbo</span>
          <input value={form.title} onInput={set('title')} required />
        </label>
        <label>
          Por qué <span class="meta">· el problema o el objetivo</span>
          <textarea value={form.why} onInput={set('why')} rows={3} required />
        </label>
        <label>
          Contexto <span class="meta">· lo que ya existe: ficheros, decisiones (opcional)</span>
          <textarea value={form.context} onInput={set('context')} rows={3} />
        </label>
        <label>
          Hecho cuando <span class="meta">· un criterio comprobable por línea (opcional: si lo dejas vacío, cuando esté hecho lo que pides)</span>
          <textarea value={form.doneWhen} onInput={set('doneWhen')} rows={3} />
        </label>
        <label>
          Límites <span class="meta">· lo que no debe tocar (opcional)</span>
          <textarea value={form.limits} onInput={set('limits')} rows={2} />
        </label>
        <label>
          Comentarios <span class="meta">(opcional)</span>
          <textarea value={form.notes} onInput={set('notes')} rows={2} />
        </label>
        <div class="field">
          <span>
            Imágenes <span class="meta">· capturas o referencias (opcional): elígelas, arrástralas o pégalas aquí</span>
          </span>
          {images.length > 0 && (
            <div class="thumbs">
              {images.map((p, i) => (
                <figure key={p.url}>
                  <img src={p.url} alt={p.file.name} title={p.file.name} />
                  <button type="button" class="remove" onClick={() => remove(i)} aria-label={`Quitar ${p.file.name}`}>
                    ×
                  </button>
                </figure>
              ))}
            </div>
          )}
          {images.length < MAX_IMAGES && (
            <label class="pick">
              <input
                type="file"
                accept={IMAGE_TYPES.join(',')}
                multiple
                onChange={(e) => {
                  addImages(e.currentTarget.files ?? []);
                  e.currentTarget.value = '';
                }}
              />
              Añadir imagen
            </label>
          )}
        </div>
        <p class="meta">Todos los campos admiten Markdown.</p>
        {error && <p class="error">{error}</p>}
        <div class="actions">
          <button type="button" onClick={props.close}>
            Cancelar
          </button>
          <button class="primary" disabled={!ready || busy}>
            {busy ? 'Creando…' : 'Crear'}
          </button>
        </div>
      </form>
    </div>
  );
}

render(BASE === '/new' ? <NewProject /> : BASE === '' ? <OverviewScreen /> : <App />, document.getElementById('app')!);
