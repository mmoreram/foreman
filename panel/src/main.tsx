import './styles/base.css';
import './styles/theme.css';
import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import {
  Activity,
  BASE,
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
  SidePanel,
  LanSign,
  type Notice,
  type NoticeAction,
  type RestartInfo,
} from './shared.tsx';
import { DeployConfirm, DeployDetail, DeployView } from './deploy.tsx';
import { answerNote, FormAnswersView, FormFields, missingText, useForm } from './form.tsx';
import { ChatView } from './chat.tsx';
import { AdvisorEditor, AdvisorView, LanSetting } from './advisors.tsx';
import { AutopilotView } from './autopilot.tsx';
import { SpecsView } from './specs.tsx';
import { GhostsView } from './ghosts.tsx';
import { UsageView } from './usage.tsx';
import { LoopView } from './loop.tsx';
import { CatalogPanel, RecipesView } from './autonomy.tsx';
import { NewProject } from './newproject.tsx';
import { OverviewScreen } from './overview.tsx';
import { SettingsView } from './settings.tsx';
import { TaskLinks, TasksView } from './tasks.tsx';
import { ReportsView } from './reports.tsx';
import { Gallery } from './gallery.tsx';
import { BarButtons } from './buttons.tsx';
import { SideArtifacts } from './artifacts.tsx';
import { BarLinks } from './links.tsx';
import { BarWidgets } from './widgets.tsx';
import { InstagramReview, VideoReview } from './plugins.tsx';
import { MachinesDrawer, ScreenIcon } from './machines.tsx';
import { ActionsButton, openActions } from './actions.tsx';
import { AlertList, ConversationsView, DigestLine, ExplainBox, TicketTree, WhyLine, whyStopped } from './insights.tsx';
import { Dock, Icon, Palette, Pulse, Sidebar, TopBar, TOKENS_TITLE, ViewSwitch, pace, useDockMin, usePaletteKey, useTicketView, type IconName, type NavItem, type PaletteItem, type TicketView, type YouItem } from './shell.tsx';
import { CardsView, ListView, LanesView, MapView, TicketCard, useSeconds } from './views.tsx';

/** Re-renders every few seconds so relative times and run durations stay current. */
function useTicker(ms = 5000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((v) => v + 1), ms);
    return () => clearInterval(t);
  }, []);
}

/** Views with something picked in the hash (`/f/…`): the spec open, by its path; the task or report open, by its id. */
const DOC_VIEWS: View[] = ['specs', 'tasks', 'reports', 'ghosts'];

/** `doc` is the spec open in the Specs tab, by its path from the project root. */
type Route = { view: View; ticket: number | null; doc: string | null; advisor?: string | null; conversation?: number | null; machine?: string | null; section?: string | null; instagram?: number | null; video?: { plugin: string; id: number } | null };

/** The view under the settings window: the last one open before it (the board if it opened first). */
let behindSettings = '#/board';
/** The view under an Instagram post opened from a notice. */
let behindInstagram = '#/board';

function parseRoute(hash: string): Route {
  // Settings float over the view that was open: #/settings/<section>.
  const st = hash.match(/^#\/settings(?:\/([a-z]+))?/);
  if (st) return { view: 'settings', ticket: null, doc: null, machine: null, section: st[1] ?? null };
  // An Instagram post to look at (plugins.tsx): over the view that was open, as settings are.
  const ig = hash.match(/^#\/instagram\/(\d+)/);
  if (ig) return { ...parseRoute(behindInstagram), instagram: Number(ig[1]) };
  // A video for TikTok, YouTube or X, the same way.
  const tt = hash.match(/^#\/(tiktok|youtube|x)\/(\d+)/);
  if (tt) return { ...parseRoute(behindInstagram), video: { plugin: tt[1], id: Number(tt[2]) } };
  // An advisor: #/advisor/<id> opens its latest conversation, /c/<n> one of them, /nueva a new one (0);
  // /d/<path> one of its documents beside it.
  // The machines' drawer opens over any view: /m/<id> at the end.
  const adv = hash.match(/^#\/advisor\/([a-z0-9-]+)(?:\/c\/(\d+)|\/(nueva))?(?:\/d\/([^/]+))?(?:\/m\/([a-z0-9-]+))?/);
  if (adv) return { view: 'advisor', ticket: null, doc: adv[4] ? decodeURIComponent(adv[4]) : null, advisor: adv[1], conversation: adv[3] ? 0 : Number(adv[2]) || null, machine: adv[5] ?? null };
  // The Chat, the same way: #/chat opens its latest conversation; a ticket may open over it.
  // The old Máquinas page (#/machines/<id>): its drawer, over the board.
  const mv = hash.match(/^#\/machines(?:\/([a-z0-9-]+))?/);
  if (mv) return { view: 'board', ticket: null, doc: null, machine: mv[1] ?? '' };
  const ch = hash.match(/^#\/chat(?:\/c\/(\d+)|\/(nueva))?(?:\/t\/(\d+))?(?:\/m\/([a-z0-9-]+))?/);
  if (ch) return { view: 'chat', ticket: Number(ch[3]) || null, doc: null, conversation: ch[2] ? 0 : Number(ch[1]) || null, machine: ch[4] ?? null };
  // A machine's console can open on the right of any of these (/m/<id>), instead of a ticket.
  const [, view, doc, ticket, machine] = hash.match(/^#\/(board|tasks|reports|chat|autopilot|loop|recipes|ghosts|usage|todo|activity|agents|talk|specs|deploy|history|settings)?(?:\/f\/([^/]+))?(?:\/t\/(\d+))?(?:\/m\/([a-z0-9-]+))?/) ?? [];
  return { view: (view as View) || 'board', ticket: Number(ticket) || null, doc: doc && DOC_VIEWS.includes(view as View) ? decodeURIComponent(doc) : null, machine: machine ?? null };
}

function useRoute(): [Route, (next: Partial<Route>) => void] {
  const read = (): Route => {
    const post = /^#\/(instagram|tiktok|youtube|x)\/\d/.test(location.hash);
    if (!location.hash.startsWith('#/settings') && !post) behindSettings = location.hash || '#/board';
    if (!post) behindInstagram = location.hash || '#/board';
    return parseRoute(location.hash);
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const go = (next: Partial<Route>) => {
    const r = { ...read(), ...next };
    // Settings have no ticket panel or machines' drawer: those open over the view behind them.
    if (r.view === 'settings' && (next.ticket || next.machine)) Object.assign(r, parseRoute(behindSettings), next);
    // Opening a ticket from an advisor's view: it has no ticket panel, so the ticket opens on the board.
    if (r.view === 'advisor' && next.ticket && !next.view) r.view = 'board';
    // A ticket and the machines' drawer don't open together: the one asked for last wins.
    if (next.ticket) r.machine = null;
    if (r.view === 'settings') return void (location.hash = `/settings${r.section ? `/${r.section}` : ''}`);
    const m = !r.ticket && r.machine ? `/m/${r.machine}` : '';
    if (r.view === 'chat')
      return void (location.hash = `/chat${r.conversation === 0 ? '/nueva' : r.conversation ? `/c/${r.conversation}` : ''}${r.ticket ? `/t/${r.ticket}` : m}`);
    if (r.view === 'advisor') return void (location.hash = `/advisor/${r.advisor}${r.conversation === 0 ? '/nueva' : r.conversation ? `/c/${r.conversation}` : ''}${r.doc ? `/d/${encodeURIComponent(r.doc)}` : ''}${m}`);
    location.hash = `/${r.view}${DOC_VIEWS.includes(r.view) && r.doc ? `/f/${encodeURIComponent(r.doc)}` : ''}${r.ticket ? `/t/${r.ticket}` : r.machine ? `/m/${r.machine}` : ''}`;
  };
  return [route, go];
}

/** When a window resets: the time if it's today, the weekday and time if not. */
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

/** A desktop notification for each new notice (see Notices): the same ones as under the bar. */
function useNoticeNotifications(state: State | null) {
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!state) return;
    const list = state.notices ?? [];
    const before = known.current;
    known.current = new Set(list.map((n) => n.id));
    if (!before || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    for (const n of list) {
      if (before.has(n.id)) continue;
      const note = new Notification(`${n.who} ${n.text.split('. ')[0]}`, { body: n.tickets.length ? `Para seguir con ${n.tickets.map((t) => `#${t}`).join(', ')}.` : undefined, tag: n.id });
      note.onclick = () => focus();
    }
  }, [state]);
}

/**
 * Notices: what needs you now and can be settled in a click, under the bar on every page. The
 * server says what they are (an operator waiting for the console, a task that holds a ticket…);
 * they all look and work the same. The first three show; the rest, on «y N más».
 */
function Notices(props: { state: State }) {
  const list = props.state.notices ?? [];
  const [busy, setBusy] = useState('');
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  if (!list.length) return null;
  const run = async (n: Notice, a: NoticeAction) => {
    if (a.href) return void (location.hash = a.href.replace(/^#/, ''));
    if (a.confirm && !confirm(a.confirm)) return;
    setBusy(`${n.id}:${a.label}`);
    setError('');
    try {
      await api(a.post!, a.body ?? {});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const shown = all ? list : list.slice(0, 3);
  return (
    <div class="notices" role="status">
      {shown.map((n) => (
        <div class="notice" key={n.id} style={{ '--c': n.color ?? undefined } as any}>
          <span class="notice-text">
            <strong>{n.who}</strong> {n.text}
            {n.tickets.length > 0 && (
              <>
                {' '}
                {n.tickets.map((t, i) => (
                  <span key={t}>
                    {i ? ', ' : ''}
                    <a href={`#/board/t/${t}`}>#{t}</a>
                  </span>
                ))}
              </>
            )}
            <span class="meta"> · {ago(n.since)}</span>
          </span>
          <span class="notice-actions">
            {n.actions.map((a) => (
              <button key={a.label} class={a.primary ? 'primary' : ''} disabled={busy === `${n.id}:${a.label}`} onClick={() => run(n, a)}>
                {a.label}
              </button>
            ))}
          </span>
        </div>
      ))}
      {list.length > 3 && (
        <button class="link notices-more" onClick={() => setAll(!all)}>
          {all ? 'Ver menos' : `y ${list.length - 3} más`}
        </button>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  );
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

/** The project's views in the side bar: where the work is and the person's part of it first. */
const PRIMARY_TABS: [View, string, IconName][] = [
  ['board', 'Tablero', 'board'],
  ['chat', 'Chat', 'chat'],
  ['agents', 'Agentes', 'agents'],
  ['tasks', 'Mis tareas', 'tasks'],
  ['reports', 'Informes', 'reports'],
  ['deploy', 'Deploy', 'deploy'],
  ['autopilot', 'Programados', 'autopilot'],
];
/** The rest, under «Más» in the side bar. */
const MORE_TABS: [View, string, IconName][] = [
  ['todo', 'TODO', 'todo'],
  ['specs', 'Specs', 'specs'],
  ['loop', 'Loop', 'loop'],
  ['recipes', 'Recetas', 'recipes'],
  ['ghosts', 'Fantasmas', 'ghosts'],
  ['talk', 'Conversaciones', 'talk'],
  ['activity', 'Actividad', 'activity'],
  ['history', 'Histórico', 'history'],
  ['usage', 'Uso de la IA', 'usage'],
];
const VIEW_TITLE: Partial<Record<View, string>> = Object.fromEntries([...PRIMARY_TABS, ...MORE_TABS].map(([v, l]) => [v, l]));

/** What a view shows next to its name in the side bar: something waiting on you, or going. */
function navCount(v: View, state: State, waiting: number): Pick<NavItem, 'n' | 'tone' | 'title'> {
  if (v === 'board') {
    const open = state.tickets.filter((t) => t.status !== 'done').length;
    return waiting ? { n: waiting, tone: 'wait', title: waiting === 1 ? 'Uno te espera' : `${waiting} te esperan` } : { n: open || null, title: `${open} abiertos` };
  }
  if (v === 'tasks' && state.tasks?.open) return { n: state.tasks.open, tone: 'wait' };
  if (v === 'reports' && state.reports?.unseen) return { n: state.reports.unseen, tone: 'on', title: 'Sin abrir' };
  // Everything scheduled: active schedules and the posts a plugin will publish.
  if (v === 'autopilot' && state.autopilot.active + (state.autopilot.publications ?? 0) > 0) {
    const pubs = state.autopilot.publications ?? 0;
    return { n: state.autopilot.active + pubs, title: `${state.autopilot.active} ${state.autopilot.active === 1 ? 'programación activa' : 'programaciones activas'}${pubs ? ` y ${pubs} ${pubs === 1 ? 'publicación' : 'publicaciones'}` : ''}` };
  }
  if (v === 'loop' && state.loop?.status === 'active') return { n: '●', tone: 'on', title: 'En marcha' };
  if (v === 'loop' && state.loop?.status === 'paused') return { n: 'pausa', tone: 'wait' };
  if (v === 'ghosts' && state.ghosts?.active) return { n: '●', tone: 'on', title: 'Una tanda en marcha' };
  if (v === 'chat' && state.chat.running) return { n: '●', tone: 'on', title: 'Respondiendo' };
  if (v === 'chat' && state.chat.unread) return { n: state.chat.unread, tone: 'wait', title: 'Conversaciones con respuestas sin leer' };
  if (v === 'deploy' && state.deploy.open) return { n: '●', tone: 'on', title: 'En curso' };
  return {};
}

/** What depends on the person, for the live strip: questions first (oldest first), then failures, then tasks. */
function youItems(state: State, open: (id: number) => void): YouItem[] {
  const asks: YouItem[] = state.tickets
    .filter((t) => t.status === 'waiting')
    .map((t) => {
      const q = state.questions[t.id];
      return { key: `t${t.id}`, kind: 'ask' as const, title: t.title, who: t.owner, detail: q ? plain(q.text) : null, at: q?.at ?? t.updatedAt, go: () => open(t.id) };
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  const day = Date.now() - 24 * 3600_000;
  const fails: YouItem[] = state.tickets
    .filter((t) => t.status === 'done' && t.outcome === 'failed' && Date.parse(t.updatedAt) > day)
    .map((t) => ({ key: `f${t.id}`, kind: 'fail' as const, title: `#${t.id} ${t.title}`, who: t.owner, at: t.updatedAt, go: () => open(t.id) }));
  const tasks: YouItem[] = state.tasks?.open
    ? [{ key: 'tasks', kind: 'task', title: state.tasks.open === 1 ? 'Una tarea para ti' : `${state.tasks.open} tareas para ti`, who: 'human', at: new Date().toISOString(), where: 'Mis tareas', go: () => (location.hash = '#/tasks') }]
    : [];
  return [...asks, ...fails, ...tasks];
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
        <UnblockerSetting state={state} />
        <SupervisorSetting state={state} />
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

/** What the first planner does with what would stop for the person: only explain it to her, or decide it when it can. */
function UnblockerSetting(props: { state: State }) {
  const planner = props.state.agents.find((a) => a.id === props.state.planners[0]);
  const who = props.state.unblocker ?? 'human';
  const [error, setError] = useState('');
  if (!planner) return null;
  const pick = (next: 'human' | 'planner') => next !== who && api('/api/unblocker', { who: next }).then(() => setError(''), (e) => setError((e as Error).message));
  return (
    <>
      <dt>Tickets parados</dt>
      <dd>
        <div class="segmented" role="radiogroup" aria-label="Qué hace el planificador con los tickets parados">
          <button role="radio" aria-checked={who === 'human'} class={who === 'human' ? 'on' : ''} onClick={() => pick('human')}>
            Te los explica
          </button>
          <button role="radio" aria-checked={who === 'planner'} class={who === 'planner' ? 'on' : ''} onClick={() => pick('planner')}>
            Decide lo que pueda
          </button>
        </div>
        <p class="meta">
          {who === 'planner'
            ? `${planner.name} decide lo que pueda. Las preguntas de los agentes y los tickets que fallan o se paran le llegan antes a ${planner.name}: responde lo que puede decidir con el código, las specs y lo que ya dijiste. Lo que solo puedes decidir o hacer tú, o lo irreversible o hacia fuera (desplegar, publicar, borrar, escribir a alguien, gastar), te llega con sus instrucciones arriba del todo. Tras tres respuestas suyas seguidas en un ticket, la siguiente es tuya.`
            : `${planner.name} te los explica. Las preguntas de los agentes y los tickets que fallan o se paran te esperan a ti, pero antes ${planner.name} te escribe unas instrucciones: qué necesita de ti, para qué y cómo. Las ves arriba del todo, en rosa.`}{' '}
          Sus propios tickets, los despliegues y los permisos de las máquinas te llegan directos.
        </p>
        {error && <p class="error">{error}</p>}
      </dd>
    </>
  );
}

/**
 * The supervisor (supervisor.ts): on or off, «Revisar ahora», and what it did lately, each line
 * a way to its ticket.
 */
function SupervisorSetting(props: { state: State }) {
  const sup = props.state.supervisor;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!sup) return null;
  const KIND: Record<string, string> = { release: 'Soltado', wake: 'Despertado', continue: 'Seguir', left: 'Es tuyo', chat: 'Chat' };
  const run = () => {
    setBusy(true);
    api('/api/supervisor/run', {}).then(
      () => (setBusy(false), setError('')),
      (e) => (setBusy(false), setError((e as Error).message)),
    );
  };
  return (
    <>
      <dt>Supervisor</dt>
      <dd class="supervisor-setting">
        <div class="supervisor-row">
          <label class="check">
            <input type="checkbox" checked={sup.on} onChange={(e) => api('/api/supervisor', { on: e.currentTarget.checked }).catch((err) => setError((err as Error).message))} />
            Cada 10 minutos, que nada se quede parado sin motivo
          </label>
          {sup.on && (
            <button onClick={run} disabled={busy}>
              {busy ? 'Revisando…' : 'Revisar ahora'}
            </button>
          )}
        </div>
        <p class="meta">
          Suelta los tickets que esperan a otros ya cerrados, despierta los que nadie iba a despertar y, si lo que te espera solo necesita «seguir», le dice al agente que siga (Haiku lo
          decide, y ante la duda te lo deja). Nunca toca lo que es tuyo de verdad: elegir entre opciones, lo irreversible o hacia fuera, los despliegues, los permisos de las máquinas,
          los formularios ni el límite de ejecuciones por ticket. Como mucho dos veces por ticket.
          {sup.last && ` Última revisión ${ago(sup.last.at)}.`}
        </p>
        {sup.log.length > 0 && (
          <ul class="supervisor-log">
            {sup.log.slice(0, 12).map((a) => (
              <li key={a.id} class={a.kind}>
                <span class="supervisor-kind">{KIND[a.kind] ?? a.kind}</span>
                <a href={`#/board/t/${a.ticketId}`}>#{a.ticketId}</a> {a.summary}
                <span class="meta"> · {ago(a.at)}</span>
              </li>
            ))}
          </ul>
        )}
        {error && <p class="error">{error}</p>}
      </dd>
    </>
  );
}

function App() {
  const version = useVersion();
  useTicker();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState('');
  const [route, go] = useRoute();
  // Settings float over the last view: that one keeps showing under them.
  const under: Route = route.view === 'settings' ? { ...parseRoute(behindSettings), ticket: null, machine: null } : route;
  const [creating, setCreating] = useState<Draft | null>(null);
  const [confirmingDeploy, setConfirmingDeploy] = useState(false);
  const [theme, nextTheme] = useTheme();
  const [sideOpen, setSideOpen] = useState(false);
  // The ⚙ of an advisor in the side bar: its settings, without leaving the view.
  const [advisorSettings, setAdvisorSettings] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [dockMin, toggleDock] = useDockMin();
  const [ticketView, setTicketView] = useTicketView(BASE.replace(/^\/p\//, ''));
  usePaletteKey(() => setPalette(true));
  // What sits above and below the views (the top bar, the notices or the restart strip, the live
  // strip): the views that fill the screen take its height off theirs (--chrome), so nothing scrolls.
  const topBars = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const header = document.querySelector('header.topbar');
    const dock = document.querySelector('.dock');
    const measure = () => {
      const h = (header?.getBoundingClientRect().height ?? 60) + (topBars.current?.getBoundingClientRect().height ?? 0) + (dock?.getBoundingClientRect().height ?? 0);
      document.documentElement.style.setProperty('--chrome', `${Math.round(h)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (header) ro.observe(header);
    if (dock) ro.observe(dock);
    if (topBars.current) ro.observe(topBars.current);
    return () => ro.disconnect();
  }, [!!state, dockMin]);
  // The machines' drawer opens the last one looked at.
  const lastMachine = useRef<string | null>(null);
  if (route.machine) lastMachine.current = route.machine;

  useEffect(() => {
    api<State>('/api/state').then(setState, (e) => setError(e.message));
  }, [version]);
  useEffect(() => setSideOpen(false), [route.view, route.advisor]);
  // A ticket and a machine's console share the right side: opening one closes the other.
  const open = (id: number | null) => go({ ticket: id, machine: null });
  useWaitingNotifications(state, open);
  useChatNotifications(state);
  useReloadOnRestart(state);
  useOtherProjectsWaiting(state);
  useNoticeNotifications(state);
  useReportNotifications(state);
  useSeconds(!!state?.running.length);

  if (!state) return <p class="empty">{error || 'Cargando…'}</p>;
  PEOPLE.clear();
  PEOPLE.set('human', { name: state.human.name, color: state.human.color });
  PEOPLE.set('system', { name: 'Sistema', color: '#888' });
  PEOPLE.set('supervisor', { name: 'Supervisor', color: '#5fd39a' });
  for (const a of state.agents) PEOPLE.set(a.id, { name: a.name, color: a.color, lan: a.lan });
  for (const a of state.advisors ?? []) PEOPLE.set(a.id, { name: a.name, color: a.color, lan: a.lan });
  const waiting = state.tickets.filter((t) => t.status === 'waiting').length;
  const shown = (v: View) =>
    (v !== 'deploy' || !!state.deploy.agent) && (v !== 'autopilot' || state.autopilot.enabled || !!state.plugins?.instagram || !!state.plugins?.tiktok || !!state.plugins?.youtube || !!state.plugins?.x) && (v !== 'loop' || !!state.loop?.agent) && (v !== 'specs' || !!state.specs?.folders.length);
  const navItem = ([v, label, icon]: [View, string, IconName]): NavItem => ({ href: `#/${v}`, label, icon, on: under.view === v, ...navCount(v, state, waiting) });
  const primary = PRIMARY_TABS.filter(([v]) => shown(v)).map(navItem);
  const secondary = MORE_TABS.filter(([v]) => shown(v)).map(navItem);
  const you = youItems(state, open);
  const advisorView = under.view === 'advisor' ? (state.advisors ?? []).find((a) => a.id === under.advisor) : null;
  const title = advisorView ? advisorView.name : (VIEW_TITLE[under.view] ?? 'Tablero');
  const openCount = state.tickets.filter((t) => t.status !== 'done').length;
  const sub =
    under.view === 'board'
      ? `${state.running.length ? `${state.running.length} trabajando` : 'nadie trabajando'} · ${openCount} ${openCount === 1 ? 'abierto' : 'abiertos'}${state.paused ? ' · en pausa' : ''}`
      : advisorView
        ? `${state.project.name} · consejero`
        : state.project.name;
  const pause = () => api('/api/pause', { paused: !state.paused });
  const paletteItems: PaletteItem[] = [
    ...[...PRIMARY_TABS, ...MORE_TABS].filter(([v]) => shown(v)).map(([v, label, icon]) => ({ label, hint: 'vista', icon, run: () => (location.hash = `#/${v}`) })),
    ...(state.advisors ?? []).map((a) => ({ label: a.name, hint: 'consejero', icon: 'advisor' as IconName, run: () => (location.hash = `#/advisor/${a.id}`) })),
    ...(state.links ?? []).map((l) => ({ label: l.label, hint: 'enlace', icon: 'artifact' as IconName, run: () => window.open(l.url, '_blank', 'noopener') })),
    ...(state.artifacts ?? []).map((a) => ({ label: a.title, hint: 'artifact', icon: 'artifact' as IconName, run: () => window.open(a.url, '_blank', 'noopener') })),
    ...(state.machines ?? []).map((m) => ({ label: m.name, hint: 'máquina', icon: 'machine' as IconName, run: () => go({ machine: m.id, ticket: null }) })),
    ...state.projects.filter((p) => p.id !== state.project.id).map((p) => ({ label: p.name, hint: 'proyecto', icon: 'projects' as IconName, run: () => (location.href = `/p/${p.id}/`) })),
    { label: 'Consejo', hint: 'todos los proyectos', icon: 'council', run: () => (location.href = '/#/consejo') },
    { label: 'Nuevo ticket', hint: 'acción', icon: 'plus', run: () => setCreating({}) },
    { label: 'Acciones', hint: 'encargos fijos', icon: 'activity', run: openActions },
    { label: state.paused ? 'Reanudar los agentes' : 'Pausar los agentes', hint: 'acción', icon: state.paused ? 'play' : 'pause', run: pause },
    { label: 'Configuración', hint: 'ajustes', icon: 'settings', run: () => (location.hash = '#/settings') },
    { label: 'Cambiar el tema', hint: 'ajustes', icon: 'theme', run: nextTheme },
    { label: dockMin ? 'Abrir la franja en directo' : 'Plegar la franja en directo', hint: 'panel', icon: dockMin ? 'up' : 'down', run: toggleDock },
    { label: 'Actualizar el uso del plan', hint: 'acción', icon: 'activity', run: () => api('/api/quota', {}) },
    { label: 'Inicio', hint: 'todos los proyectos', icon: 'home', run: () => (location.href = '/') },
    { label: 'Cerebros', hint: 'todos los proyectos', icon: 'brain', run: () => (location.href = '/#/cerebros') },
    { label: 'Nuevo proyecto', hint: 'acción', icon: 'plus', run: () => (location.href = '/new/') },
  ];
  const extra = (
    <>
      <SideArtifacts list={state.artifacts ?? []} close={() => setSideOpen(false)} />
      {!!state.advisors?.length && (
        <>
          <div class="sb-group">
            <span>Consejeros</span>
          </div>
          <div class="sb-sub">
            {state.advisors.map((a) => (
              <div class="sb-advisor" key={a.id}>
              <a class={`sb-item ${advisorView?.id === a.id ? 'on' : ''}`} href={`#/advisor/${a.id}`} title={a.running ? `${a.name}: respondiendo` : a.proposals ? `${a.name}: espera tu permiso` : a.name}>
                {a.lan ? (
                  <span class={`sb-lan ${a.running ? 'live' : a.proposals ? 'wait' : ''}`} style={{ '--c': a.running ? 'var(--acc)' : a.proposals ? 'var(--wait)' : a.color } as any} title="Tiene acceso a la red local">
                    <LanSign />
                  </span>
                ) : (
                  <span class={`sb-dot ${a.running ? 'live' : a.proposals ? 'wait' : ''}`} style={a.running || a.proposals ? undefined : { background: a.color }} />
                )}
                {a.name}
                {a.proposals ? <span class="n wait">!</span> : a.unread ? <span class="n on">{a.unread}</span> : null}
              </a>
              <button class="sb-gear" onClick={() => (setSideOpen(false), setAdvisorSettings(a.id))} title={`Configurar ${a.name}`} aria-label={`Configurar ${a.name}`}>
                ⚙
              </button>
              </div>
            ))}
          </div>
        </>
      )}
      {!!state.machines?.length && (
        <>
          <div class="sb-group">
            <span>Máquinas</span>
          </div>
          <div class="sb-sub">
            {state.machines.map((m) => (
              <button class="sb-item" key={m.id} onClick={() => (setSideOpen(false), go({ machine: route.machine === m.id ? null : m.id, ticket: null }))} title={`${m.name}: ${m.session.state === 'on' ? 'conectada' : m.session.state === 'off' ? 'sin conexión' : 'necesita atención'}`}>
                <Icon name="machine" />
                {m.name}
                <span class={`sb-dot ${m.session.state === 'on' ? '' : 'wait'}`} style={m.session.state === 'on' ? { background: 'var(--ok)', marginLeft: 'auto' } : { marginLeft: 'auto' }} />
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );

  return (
    <div class={`fb-app with-dock ${dockMin ? 'dock-min' : ''} ${sideOpen ? 'side-open' : ''}`}>
      <Sidebar
        root={null}
        project={{ id: state.project.id, name: state.project.name, running: state.running.length, items: primary, more: secondary }}
        projects={state.projects}
        councilWaiting={state.council?.waiting}
        extra={extra}
        quota={state.quota}
        theme={theme}
        nextTheme={nextTheme}
        settings={{ href: route.view === 'settings' ? behindSettings : '#/settings', on: route.view === 'settings' }}
        palette={() => (setSideOpen(false), setPalette(true))}
        close={() => setSideOpen(false)}
      />
      <TopBar title={title} sub={sub} menu={() => setSideOpen(true)} center={under.view === 'board' ? <ViewSwitch value={ticketView} set={setTicketView} /> : null}>
        <Pulse series={pace(state.live)} />
        <Pulse series={state.live?.tokensPerMinute ?? []} unit="tokens/min" title={TOKENS_TITLE} />
        {state.blocked && (
          <span class="badge warn hide-narrow" title={state.blocked}>
            ⚠ {state.blocked.length > 40 ? 'Parado' : state.blocked}
          </span>
        )}
        <span class="hide-narrow">
          <BarWidgets state={state} />
        </span>
        <span class="hide-narrow">
          <BarLinks state={state} />
        </span>
        <span class="hide-narrow">
          <ActionsButton running={state.actions?.running ?? 0} waiting={state.actions?.waiting ?? 0} version={version} />
        </span>
        <span class="hide-narrow">
          <BarButtons state={state} />
        </span>
        <button
          onClick={pause}
          class={`icon-btn ${state.paused ? 'paused' : ''}`}
          title={state.paused ? 'Los agentes están parados: reanudar' : 'Pausar: no lanzar más agentes (lo que está en marcha termina)'}
          aria-label={state.paused ? 'Reanudar los agentes' : 'Pausar los agentes'}
        >
          {state.paused ? (
            <>
              <Icon name="play" /> Reanudar
            </>
          ) : (
            <Icon name="pause" />
          )}
        </button>
        <button class="primary" onClick={() => setCreating({})}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Icon name="plus" size={15} />
            <span class="hide-narrow">Nuevo ticket</span>
          </span>
        </button>
      </TopBar>
      <div class="top-bars" ref={topBars}>
        {state.restart?.pending && <RestartBar info={state.restart} />}
        <Notices state={state} />
      </div>

      {/* A ticket floats over the page: nothing under it moves. */}
      <div>
        {under.view === 'board' && <Board state={state} selected={under.ticket} open={open} view={ticketView} />}
        {under.view === 'activity' && <ActivityView state={state} version={version} open={open} />}
        {under.view === 'agents' && <AgentsView state={state} selected={under.ticket} open={open} />}
        {under.view === 'todo' && <TodoView state={state} version={version} open={open} request={setCreating} />}
        {under.view === 'autopilot' && <AutopilotView state={state} version={version} open={open} />}
        {under.view === 'loop' && <LoopView state={state} version={version} open={open} />}
        {under.view === 'recipes' && <RecipesView state={state} version={version} open={open} />}
        {under.view === 'tasks' && <TasksView state={state} version={version} open={open} selected={under.doc} select={(doc) => go({ doc, ticket: null })} />}
        {under.view === 'reports' && <ReportsView state={state} version={version} open={open} selected={under.doc} select={(doc) => go({ doc, ticket: null })} />}
        {under.view === 'specs' && <SpecsView state={state} version={version} doc={under.doc} select={(doc) => go({ doc })} />}
        {under.view === 'usage' && <UsageView version={version} />}
        {under.view === 'ghosts' && <GhostsView state={state} version={version} doc={under.doc} select={(doc) => go({ doc, ticket: null })} />}
        {under.view === 'chat' && <ChatView state={state} version={version} conversation={under.conversation ?? null} go={(conversation) => go({ conversation, ticket: null })} />}
        {under.view === 'advisor' && under.advisor && (
          <AdvisorView
            state={state}
            version={version}
            advisor={under.advisor}
            conversation={under.conversation ?? null}
            doc={under.doc}
            go={(conversation) => go({ conversation })}
            openDoc={(doc) => go({ doc })}
          />
        )}
        {under.view === 'talk' && <ConversationsView state={state} version={version} open={open} />}
        {under.view === 'history' && <HistoryView state={state} version={version} selected={under.ticket} open={open} />}
        {under.view === 'deploy' && (
          <DeployView state={state} version={version} open={open} start={() => (open(null), setConfirmingDeploy(true))} />
        )}
      </div>

      <Dock
        live={state.live}
        you={you}
        min={dockMin}
        toggle={toggleDock}
        openStep={(s) => (s.href ? (location.hash = s.href.slice(1)) : open(s.ticketId))}
        summary={state.live ? `${state.live.today} pasos hoy` : undefined}
      />

      {route.view === 'settings' && (
        <SettingsView
          state={state}
          version={version}
          section={route.section}
          close={() => (location.hash = behindSettings)}
          panel={<PanelSettings state={state} theme={theme} nextTheme={nextTheme} onNotify={() => setState({ ...state })} />}
        />
      )}
      {confirmingDeploy && !route.ticket && (
        <DeployConfirm
          close={() => setConfirmingDeploy(false)}
          created={(id) => (setConfirmingDeploy(false), go({ view: 'deploy', ticket: id }))}
        />
      )}
      {!route.ticket && route.machine != null && (
        <MachinesDrawer state={state} selected={route.machine || lastMachine.current || state.machines?.[0]?.id || ''} select={(machine) => go({ machine })} close={() => go({ machine: null })} />
      )}
      {route.video && <VideoReview plugin={route.video.plugin} id={route.video.id} version={version} close={() => (location.hash = behindInstagram)} openTicket={(id) => (location.hash = '#/board/t/' + id)} />}
      {route.instagram != null && <InstagramReview id={route.instagram} version={version} close={() => (location.hash = behindInstagram)} openTicket={(id) => (location.hash = '#/board/t/' + id)} />}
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
        <NewTicket agents={state.agents} tickets={state.tickets.filter((t) => t.status !== 'done')} draft={creating} close={() => setCreating(null)} created={(id) => (setCreating(null), open(id))} />
      )}
      {palette && <Palette items={paletteItems} close={() => setPalette(false)} />}
      {advisorSettings && <AdvisorEditor state={state} id={advisorSettings} close={() => setAdvisorSettings(null)} />}
    </div>
  );
}

// ── Tablero ─────────────────────────────────────────────────────────────

function Board(props: { state: State; selected: number | null; open: (id: number) => void; view: TicketView }) {
  const { state } = props;
  const [agent, setAgent] = useState('');
  const [priority, setPriority] = useState('');
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const visible = state.tickets.filter(
    (t) =>
      (!agent || t.owner === agent || t.from === agent) &&
      (!priority || t.priority === priority) &&
      (!query || `#${t.id} ${t.title} ${t.spec?.why ?? ''} ${t.spec?.context ?? ''} ${t.body}`.toLowerCase().includes(query)),
  );
  const ctx = { state, tickets: visible, selected: props.selected, open: props.open };
  return (
    <main class="fb-view">
      {props.view !== 'lanes' && (
        <div class="board-tools">
          <input type="search" placeholder="Buscar en tickets…" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Buscar en tickets" />
          <select value={agent} onChange={(e) => setAgent(e.currentTarget.value)} aria-label="Agente">
            <option value="">Todos los agentes</option>
            {state.agents.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select value={priority} onChange={(e) => setPriority(e.currentTarget.value)} aria-label="Prioridad">
            <option value="">Cualquier prioridad</option>
            <option value="alta">Alta</option>
            <option value="normal">Normal</option>
            <option value="baja">Baja</option>
          </select>
          <AlertList alerts={state.alerts} open={props.open} />
        </div>
      )}
      {props.view === 'cards' && <CardsView {...ctx} />}
      {props.view === 'list' && <ListView {...ctx} />}
      {props.view === 'lanes' && <LanesView {...ctx} />}
      {props.view === 'map' && <MapView {...ctx} />}
    </main>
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

/** Every closed ticket, archived or still on the board, with search. They open like any other ticket. */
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
        <span class="meta">{data ? `${data.total} ${data.total === 1 ? 'ticket cerrado' : 'tickets cerrados'}` : 'Cargando…'}</span>
      </div>
      {data && !data.total && (
        <p class="meta history-empty">
          {q || agent ? 'Nada coincide con la búsqueda.' : 'Todavía no se ha cerrado ningún ticket.'}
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

/** Whether the agent may work on several of its tickets at once. Applies at once: the dispatcher looks again. */
function ParallelPicker(props: { agent: Agent; state: State }) {
  const on = !!props.agent.parallel;
  const total = props.state.limits.maxConcurrentRuns;
  const [error, setError] = useState('');
  const pick = (next: boolean) => next !== on && api('/api/parallel', { agent: props.agent.id, on: next }).then(() => setError(''), (e) => setError((e as Error).message));
  if (props.agent.canParallel === false)
    return <p class="meta">Va de uno en uno: {props.agent.machine ? 'es el operador de una máquina y tiene un solo terminal' : 'es el agente de deploy'}.</p>;
  return (
    <div class="decisions">
      <div class="segmented" role="radiogroup" aria-label={`${props.agent.name} en paralelo`}>
        <button role="radio" aria-checked={!on} class={!on ? 'on' : ''} onClick={() => pick(false)}>
          De uno en uno
        </button>
        <button role="radio" aria-checked={on} class={on ? 'on' : ''} onClick={() => pick(true)}>
          En paralelo
        </button>
      </div>
      <p class="meta">
        {on
          ? `Trabaja en varios tickets suyos a la vez, cada uno en su ejecución y en el mismo repositorio, hasta las tareas a la vez del proyecto. Para tareas que no se pisan, como investigar cada punto de una lista.`
          : 'Trabaja en un ticket suyo cada vez; los demás esperan su turno.'}
        {on && total === 1 && ' Ojo: el proyecto tiene 1 tarea a la vez en total; súbelo en la barra de arriba para que se note.'}
      </p>
      {error && <p class="error">{error}</p>}
    </div>
  );
}

type AgentForm = { id: string; name: string; description: string; prompt: string; color: string | null; owns: string[]; canMessage: string[]; cwd: string | null; browser?: boolean; lan?: boolean; catalog?: string | null };
const AGENT_COLORS = ['#2f5f8a', '#8a5a2b', '#5b6b2f', '#7b3f8c', '#a23b3b', '#3d7a73', '#b0731a', '#4a4f9e', '#8c2f5e', '#2f7a45'];

/**
 * An agent's ⚙: its side panel. Model and how it decides apply at once (they live in the
 * database, any project); name, description, role, colour, paths and whom it may ask are written
 * to the foreman.json, which Foreman reloads by itself. Its id never changes: its tickets keep it.
 */
function AgentSettings(props: { state: State; id: string | null; close: () => void; created: (id: string) => void }) {
  const agent = props.id ? props.state.agents.find((a) => a.id === props.id) : null;
  const [info, setInfo] = useState<{ operator: string | null; editable: boolean; configFile?: string; form: AgentForm | null } | null>(null);
  const [draft, setDraft] = useState<AgentForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  useEffect(() => {
    setError('');
    setSaved('');
    if (!props.id) {
      const color = AGENT_COLORS.find((c) => !props.state.agents.some((a) => a.color.toLowerCase() === c)) ?? AGENT_COLORS[0];
      setInfo({ operator: null, editable: true, form: null });
      return setDraft({ id: '', name: '', description: '', prompt: '', color, owns: [], canMessage: ['*'], cwd: null, browser: false, lan: false });
    }
    api<{ operator: string | null; editable: boolean; configFile?: string; form: AgentForm | null }>(`/api/agents/${props.id}`).then(
      (r) => (setInfo(r), setDraft(r.form)),
      (e) => setError((e as Error).message),
    );
  }, [props.id]);
  const set = (patch: Partial<AgentForm>) => (setDraft((d) => (d ? { ...d, ...patch } : d)), setSaved(''));
  const others = props.state.agents.filter((a) => a.id !== props.id && !a.machine);
  const all = draft?.canMessage.includes('*') ?? true;
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<AgentForm>('/api/agents', { ...draft, id: props.id ?? undefined });
      setDraft(r);
      setSaved(props.id ? 'Guardado. Foreman recarga la configuración solo: vale desde su próxima ejecución.' : '');
      if (!props.id) props.created(r.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!props.id || !confirm(`¿Quitar a ${agent?.name ?? props.id} del ${info?.configFile ?? 'foreman.json'}? Sus tickets cerrados se quedan.`)) return;
    setBusy(true);
    try {
      await api(`/api/agents/${props.id}/remove`, {});
      props.close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const title = props.id ? `Configurar ${agent?.name ?? props.id}` : 'Nuevo agente';
  return (
    <SidePanel config title={title} close={props.close}>
      {agent && (
        <section class="agent-settings-block">
          <h3>Modelo</h3>
          <ModelPicker agent={agent} />
          <h3>Cómo decide</h3>
          <DecisionPicker agent={agent} />
          <h3>En paralelo</h3>
          <ParallelPicker agent={agent} state={props.state} />
          <p class="meta">El modelo y cómo decide se aplican al momento, desde su próxima ejecución.</p>
        </section>
      )}
      {info?.operator && (
        <p class="meta">
          Es el operador de una máquina: su nombre, su papel y su acceso se cambian en <a href="#/settings/maquinas">Configuración → Máquinas</a>.
        </p>
      )}
      {info && !info.operator && !info.editable && (
        <p class="meta">
          Este proyecto usa {info.configFile}, de antes de Foreman: su nombre, su papel y sus rutas se cambian en ese fichero, no desde el panel.
        </p>
      )}
      {error && !draft && <p class="error">{error}</p>}
      {draft && info?.editable && !info.operator && (
        <form class="advisor-form agent-form" onSubmit={(e) => (e.preventDefault(), save())}>
          {props.id && <p class="meta">Se guarda en {info.configFile ?? 'foreman.json'}. Su id, «{props.id}», no cambia: sus tickets siguen siendo suyos.</p>}
          <label>
            Nombre
            <input value={draft.name} maxLength={40} onInput={(e) => set({ name: e.currentTarget.value })} placeholder="Infraestructura" />
          </label>
          <label>
            De qué se encarga
            <textarea rows={3} value={draft.description} onInput={(e) => set({ description: e.currentTarget.value })} />
            <span class="meta">Una o dos frases. Es lo que leen los demás agentes para saber qué pedirle.</span>
          </label>
          <label>
            Su papel
            <textarea rows={12} value={draft.prompt} onInput={(e) => set({ prompt: e.currentTarget.value })} />
            <span class="meta">Quién es, qué hace y qué no, cómo trabaja. Se añade a sus instrucciones en cada ejecución.</span>
          </label>
          <label>
            Rutas que son suyas
            <textarea rows={4} value={draft.owns.join('\n')} onInput={(e) => set({ owns: e.currentTarget.value.split('\n') })} placeholder={'deploy/**\ninfra/**'} />
            <span class="meta">Una por línea, relativas a la raíz del repo (con * y **). Así los demás saben a quién pedir un cambio ahí.</span>
          </label>
          <label class="check agent-browser">
            <input type="checkbox" checked={!!draft.browser} onChange={(e) => set({ browser: e.currentTarget.checked })} /> Navegador de Foreman
            <span class="meta">
              Un Chrome sin ventana para probar la web como una persona: hace clics, rellena formularios y deja capturas en el ticket.
            </span>
          </label>
          <LanSetting on={!!draft.lan} set={(lan) => set({ lan })} who="el agente" />
          {draft.catalog && <p class="meta">Viene del catálogo («{draft.catalog}»): es una copia, y lo que cambies aquí es solo de este proyecto.</p>}
          <fieldset class="agent-can-message">
            <legend>A quién puede pedir cosas</legend>
            <label class="check">
              <input type="checkbox" checked={all} onChange={(e) => set({ canMessage: e.currentTarget.checked ? ['*'] : [] })} /> A cualquiera
            </label>
            {!all &&
              others.map((o) => (
                <label class="check" key={o.id}>
                  <input
                    type="checkbox"
                    checked={draft.canMessage.includes(o.id)}
                    onChange={(e) => set({ canMessage: e.currentTarget.checked ? [...draft.canMessage, o.id] : draft.canMessage.filter((c) => c !== o.id) })}
                  />{' '}
                  {o.name}
                </label>
              ))}
          </fieldset>
          <div class="advisor-colors" role="radiogroup" aria-label="Color">
            <span class="meta">Color</span>
            {AGENT_COLORS.map((c) => (
              <button type="button" key={c} role="radio" aria-checked={draft.color === c} aria-label={c} class={draft.color === c ? 'on' : ''} style={{ background: c }} onClick={() => set({ color: c })} />
            ))}
          </div>
          {error && <p class="error">{error}</p>}
          {saved && <p class="access-done">{saved}</p>}
          <div class="actions">
            <button class="primary" type="submit" disabled={busy || !draft.name.trim() || !draft.description.trim() || !draft.prompt.trim()}>
              {props.id ? 'Guardar' : 'Crear'}
            </button>
            {props.id && (
              <button type="button" disabled={busy} onClick={remove}>
                Quitar el agente
              </button>
            )}
          </div>
        </form>
      )}
    </SidePanel>
  );
}

function AgentsView(props: { state: State; selected: number | null; open: (id: number) => void }) {
  const { state } = props;
  const running = new Set(state.running.map((r) => r.ticketId));
  // The ⚙ of an agent («new» for one to create).
  const [settings, setSettings] = useState<string | null>(null);
  const [catalog, setCatalog] = useState(false);
  return (
    <main class="board agents-board">
      {settings && (
        <AgentSettings state={state} id={settings === 'new' ? null : settings} close={() => setSettings(null)} created={(id) => setSettings(id)} />
      )}
      {catalog && <CatalogPanel close={() => setCatalog(false)} added={(id) => (setCatalog(false), setSettings(id))} />}
      {state.agents.map((a) => {
        const stats = state.agentStats.find((s) => s.id === a.id);
        const runs = state.running.filter((r) => r.agent === a.id);
        const mine = state.tickets
          .filter((t) => t.owner === a.id && t.status !== 'done')
          .sort((x, y) => STATUS_ORDER[x.status] - STATUS_ORDER[y.status] || y.updatedAt.localeCompare(x.updatedAt));
        return (
          <section class="agent-row" style={{ '--c': a.color } as any} key={a.id}>
            <div class="agent-col-head">
              <h2>
                <Chip id={a.id} /> <span class="count">{mine.length}</span>
                <button class="icon-button agent-gear" onClick={() => setSettings(a.id)} title={`Configurar ${a.name}`} aria-label={`Configurar ${a.name}`}>
                  ⚙
                </button>
              </h2>
              {runs.length ? (
                runs.map((run) => (
                  <button class="badge running" onClick={() => props.open(run.ticketId)} key={run.runId}>
                    ● trabajando en <span class="ref">#{run.ticketId}</span> · {duration(run.startedAt, null)}
                  </button>
                ))
              ) : (
                <span class="badge">en espera</span>
              )}
              {a.parallel && <span class="badge" title="Puede trabajar en varios tickets suyos a la vez">en paralelo</span>}
              <p class="meta">{a.description}</p>
              {!!a.mcp?.length && (
                <p class="meta agent-mcp" title="Servidores MCP que tiene además del de Foreman (mcpServers en foreman.json)">
                  MCP: {a.mcp.join(', ')}
                </p>
              )}
              <p class="meta agent-choice">
                {MODELS.find((m) => m.id === (a.model ?? 'opus'))?.label ?? a.model} · {DECISIONS.find((d) => d.mode === (a.decisions ?? 'safe'))!.label}
              </p>
              {stats && (
                <p class="agent-stats meta">
                  <span class={stats.open.waiting ? 'wait' : ''}>{stats.open.waiting} esperando a ti</span> · {stats.open.doing} doing ·{' '}
                  {stats.open.backlog} backlog
                  <br />
                  Hoy: {stats.doneToday} cerrados · {stats.runsToday} ejecuciones
                  {stats.lastRunAt && <> · última {ago(stats.lastRunAt)}</>}
                </p>
              )}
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
            </div>
            <div class="agent-tickets">
            {mine.map((t) => (
              <TicketCard
                key={t.id}
                t={t}
                selected={props.selected === t.id}
                running={state.running.find((r) => r.ticketId === t.id) ?? null}
                open={props.open}
                showStatus
                why={whyStopped(t, state)}
                question={state.questions[t.id]}
                limits={state.limits}
              />
            ))}
            {!mine.length && <p class="meta empty-col">Sin tickets abiertos.</p>}
            </div>
          </section>
        );
      })}
      <section class="agent-row agent-add">
        <button class="primary" onClick={() => setCatalog(true)}>Del catálogo</button>
        <button onClick={() => setSettings('new')}>Escribir uno nuevo</button>
        <p class="meta">Un agente más de la crew: QA, revisor, SEO, redactor… ya escritos en el catálogo, o uno tuyo. Se guarda en el foreman.json del proyecto.</p>
      </section>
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
  // The run going now: «Ir a runtime» takes you down to it, open.
  const running = runs.find((r) => r.status === 'running');
  const toRuntime = () => {
    const el = document.getElementById(`run-${running!.id}`) as HTMLDetailsElement | null;
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // The answer box: under what it needs from the person when it waits for her; otherwise on top of
  // the history, next to what is newest.
  const compose = (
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
        {t.status === 'done' && props.state.chat.agent && (
          <button
            disabled={busy}
            onClick={() => act('review')}
            title={`Se lo pasa a ${PEOPLE.get(props.state.chat.agent)?.name ?? 'el Chat'} en una conversación nueva («Revisa #${t.id}»)${draft.trim() ? ', con lo que has escrito' : ''}`}
          >
            Revisión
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
  );

  // What it needs from the person, first of all: the planner's instructions if it wrote them for this
  // question, or else the question itself.
  const instructions = question ? messages.filter((m) => m.kind === 'instructions' && m.id > question.id).pop() ?? null : null;
  const need = instructions ?? question;
  // One history, newest first: messages and runs as they happened, what is new always on top.
  const history = [
    ...messages.map((m) => ({ at: m.createdAt, key: `m${m.id}`, m, r: null as Run | null })),
    ...runs.map((r) => ({ at: r.startedAt, key: `r${r.id}`, m: null as Message | null, r })),
  ].sort((a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key));
  const lastRun = runs.reduce<Run | null>((a, r) => (!a || r.startedAt > a.startedAt ? r : a), null);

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

      {need && (
        <section class="needs-you">
          <div class="msg-head">
            <span class="needs-k">Te toca</span>
            <Chip id={need.author} />
            <span class="meta">{ago(need.createdAt)}</span>
          </div>
          <Markdown text={need.body} />
          {need === question && question.images.length > 0 && <Gallery images={question.images} src={(i) => url(`/api/messages/${question.id}/images/${i}`)} />}
          {instructions && question && (
            <details class="needs-asked">
              <summary>
                Lo que pregunta <Chip id={question.author} />
              </summary>
              <Markdown text={question.body} />
              {question.images.length > 0 && <Gallery images={question.images} src={(i) => url(`/api/messages/${question.id}/images/${i}`)} />}
            </details>
          )}
          {compose}
        </section>
      )}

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
      {!question && <WhyLine reason={whyStopped(t, props.state)} long />}
      {running && (
        <button class="link runtime-link" onClick={toRuntime}>
          <span class="run-now">en marcha</span> Ir a runtime ↓
        </button>
      )}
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
      <ExplainBox detail={detail} />

      <h3>El encargo</h3>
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
        {t.status !== 'done' && (t.waitFor?.length || t.specWait?.length) ? (
          <Section title="Espera a">
            <ul class="wait-list">
              {[...(t.waitFor ?? []).map((n) => ({ n, mode: 'close' as const })), ...(t.specWait ?? []).map((n) => ({ n, mode: 'spec' as const }))].map(({ n, mode }) => {
                const o = props.state.tickets.find((x) => x.id === n);
                return (
                  <li key={`${mode}${n}`}>
                    <a class="ref" href={`#/board/t/${n}`}>
                      #{n}
                    </a>{' '}
                    {o?.title ?? ''} · <strong>{mode === 'close' ? 'a que se cierre' : 'solo a su especificación'}</strong>{' '}
                    <button
                      class="link"
                      onClick={async () => {
                        try {
                          setDetail(await api<Detail>(`/api/tickets/${t.id}/wait`, { target: n, mode: mode === 'close' ? 'spec' : 'close' }));
                        } catch (e) {
                          setError((e as Error).message);
                        }
                      }}
                      title={mode === 'close' ? 'Empieza en cuanto publique qué va a hacer y cómo, sin esperar a que acabe. Solo si no tocan los mismos ficheros.' : 'Que no empiece hasta que ese ticket se cierre.'}
                    >
                      {mode === 'close' ? 'Basta con su especificación' : 'Esperar a que se cierre'}
                    </button>
                  </li>
                );
              })}
            </ul>
          </Section>
        ) : null}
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
        {t.contract && (
          <Section title="Especificación">
            <p class="meta">
              Versión {t.contract.version}, {ago(t.contract.at)}
              {t.contract.readers.length > 0 && <> · la usan {t.contract.readers.map((n, k) => <span key={n}>{k > 0 && ', '}<a class="ref" href={`#/board/t/${n}`}>#{n}</a></span>)}</>}
            </p>
            <Markdown text={t.contract.text} />
          </Section>
        )}
        {(detail.specQuestions ?? []).length > 0 && (
          <Section title="Preguntas entre tickets">
            <ul class="spec-questions">
              {detail.specQuestions!.map((q) => {
                const mine = q.fromTicket === t.id;
                const other = mine ? q.toTicket : q.fromTicket;
                return (
                  <li key={q.id}>
                    <p class="meta">
                      P{q.id} · {mine ? 'pregunta a' : 'pregunta de'} <a class="ref" href={`#/board/t/${other}`}>#{other}</a> ·{' '}
                      {q.status === 'pending' ? 'sin contestar' : q.status === 'dropped' ? 'sin respuesta (se cerró)' : q.answeredBy === 'fork' ? 'contestada por una copia de su conversación' : 'contestada'}
                    </p>
                    <Markdown text={q.questions} />
                    {q.answer && (
                      <div class="spec-answer">
                        <Markdown text={q.answer} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>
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

      <h3>Historia</h3>
      <p class="meta history-hint">Lo más reciente arriba: mensajes y ejecuciones según pasaron.</p>
      {!need && compose}
      <ol class="thread">
        {history.map(({ key, m, r }) =>
          r ? (
            <li class="thread-run" key={key}>
              <RunTimeline run={r} live={liveRun?.runId === r.id} version={props.version} initiallyOpen={r.status === 'running' || (!running && r === lastRun && t.status !== 'done' && !question)} />
            </li>
          ) : (
            <li class={`msg ${m!.kind} ${m!.author === 'human' ? 'mine' : ''}`} style={{ '--c': PEOPLE.get(m!.author)?.color } as any} key={key}>
              <div class="msg-head">
                <Chip id={m!.author} />
                <span class="meta">
                  {KIND_LABEL[m!.kind] ?? m!.kind} · {clock(m!.createdAt)} ({ago(m!.createdAt)})
                </span>
              </div>
              {m!.answers && formFor(m!.id) ? (
                <>
                  <FormAnswersView form={formFor(m!.id)!} answers={m!.answers} />
                  {answerNote(m!.body) && <Markdown text={answerNote(m!.body)} />}
                </>
              ) : (
                <Markdown text={m!.body} />
              )}
              {m!.form && (
                <p class="meta form-note">
                  📋 Con un formulario de {m!.form.fields.length} {m!.form.fields.length === 1 ? 'campo' : 'campos'}
                  {m!.id === asked?.id ? ': lo tienes arriba del todo.' : '.'}
                </p>
              )}
              {m!.images.length > 0 && <Gallery images={m!.images} src={(i) => url(`/api/messages/${m!.id}/images/${i}`)} />}
            </li>
          ),
        )}
        {!history.length && <li class="meta">Sin mensajes todavía.</li>}
      </ol>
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
    <details id={`run-${r.id}`} class={`run ${props.live ? 'live' : ''} ${r.status === 'running' ? 'running' : ''}`} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {r.status === 'running' && <span class="run-now">en marcha</span>}
        <span class={r.status === 'ok' || r.status === 'running' ? '' : 'warn'}>
          Ejecución {r.id} · <Chip id={r.agent} /> · {r.status}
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

/** How a new ticket waits for another: until it closes, or only for its specification (specs/especificaciones.md). */
type Wait = { id: number; mode: 'close' | 'spec' };

function NewTicket(props: { agents: Agent[]; tickets: Ticket[]; draft: Draft; close: () => void; created: (id: number) => void }) {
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
  const [waits, setWaits] = useState<Wait[]>([]);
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
      const after = waits.filter((w) => w.mode === 'close').map((w) => w.id);
      const needsSpec = waits.filter((w) => w.mode === 'spec').map((w) => w.id);
      const t = await api<Ticket>('/api/tickets', { ...form, doneWhen, todo, images: encoded, after, needsSpec });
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
        <div class="field waits-field">
          <span>
            Espera a <span class="meta">· otros tickets abiertos (opcional): a que se cierren, o solo a su especificación para trabajar en paralelo</span>
          </span>
          {waits.map((w) => {
            const o = props.tickets.find((x) => x.id === w.id);
            return (
              <div class="wait-row" key={w.id}>
                <span class="wait-ticket">
                  <span class="ref">#{w.id}</span> {o?.title}
                </span>
                <select value={w.mode} onChange={(e) => setWaits(waits.map((x) => (x.id === w.id ? { ...x, mode: e.currentTarget.value as Wait['mode'] } : x)))} aria-label={`Cómo espera a #${w.id}`}>
                  <option value="close">a que se cierre</option>
                  <option value="spec">solo a su especificación</option>
                </select>
                <button type="button" class="link" onClick={() => setWaits(waits.filter((x) => x.id !== w.id))} aria-label={`No esperar a #${w.id}`}>
                  Quitar
                </button>
              </div>
            );
          })}
          {props.tickets.some((t) => !waits.some((w) => w.id === t.id)) && waits.length < 10 && (
            <select
              value=""
              onChange={(e) => {
                const id = Number(e.currentTarget.value);
                if (id) setWaits([...waits, { id, mode: 'close' }]);
              }}
              aria-label="Añadir un ticket al que espera"
            >
              <option value="">＋ Esperar a otro ticket…</option>
              {props.tickets
                .filter((t) => !waits.some((w) => w.id === t.id))
                .map((t) => (
                  <option value={t.id} key={t.id}>
                    #{t.id} {t.title.length > 70 ? `${t.title.slice(0, 69)}…` : t.title}
                  </option>
                ))}
            </select>
          )}
          {waits.some((w) => w.mode === 'spec') && (
            <p class="meta">«Solo a su especificación»: empieza en cuanto ese ticket publique qué va a hacer y cómo. Úsalo si lo que necesita son nombres, rutas o decisiones, no su trabajo terminado; nunca si los dos tocan los mismos ficheros.</p>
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
