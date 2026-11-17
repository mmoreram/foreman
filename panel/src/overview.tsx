import { Fragment } from 'preact';
import { MachinesScreen } from './machines.tsx';
import { useEffect, useState } from 'preact/hooks';
import { BrainIcon, BrainScreen, BrainsScreen } from './brains.tsx';
import { CouncilScreen } from './council.tsx';
import { ago, duration, PEOPLE, useTheme, type Live, type LiveStep, type Quota, type QuotaWindow } from './shared.tsx';
import { UsageView, tok, type UsageData } from './usage.tsx';
import { Dock, Palette, Pulse, Sidebar, TopBar, TOKENS_TITLE, pace, useDockMin, usePaletteKey, type IconName, type PaletteItem, type YouItem } from './shell.tsx';

/**
 * The root of the panel (/): what spans every project. A side bar with the sections and the
 * projects; Inicio (#/), with a door to each section and what needs the person; Proyectos
 * (#/proyectos), every project at once with its lanes; and Cerebros (#/cerebros), which are
 * global (brains.tsx).
 */

type Counts = { backlog: number; doing: number; blocked: number; waiting: number; done: number };
type RunSpan = { agent: string; ticketId: number; status: string; startedAt: string; endedAt: string | null };
type ProjectOverview = {
  /** Lessons proposed by the crew, waiting for the person. Missing from a server before them. */
  lessons?: { id: number; text: string; agent: string; at: string }[];
  id: string;
  name: string;
  agents: { id: string; name: string; color: string }[];
  paused: boolean;
  blocked: string | null;
  running: { runId: number; ticketId: number; agent: string; startedAt: string; title: string }[];
  chat: { agent: string; startedAt: string } | null;
  counts: Counts;
  waiting: { id: number; title: string; owner: string; question: string | null; at: string }[];
  tasks: { id: number; title: string; agent: string; blocking: boolean; at: string }[];
  today: { opened: number; closed: number; failed: number; runs: Record<string, number> };
  runs: RunSpan[];
  recent: { id: number; title: string; owner: string; outcome: string | null; at: string }[];
  reports: number;
  loop: string | null;
  nextSchedule: { id: number; title: string; at: string } | null;
  week?: { date: string; time: string; title: string; agent: string }[];
  advisors?: { id: string; name: string; color: string; running: boolean }[];
  machines?: { id: string; name: string; color: string; state: string }[];
  /** Steps and pace (no runs). Missing from a server not yet restarted. */
  live?: Omit<Live, 'runs'>;
};
type BrainSummary = { id: string; name: string; sources: number; ready: number; held: number; mounts: string[] };
type Overview = { projects: ProjectOverview[]; brains?: BrainSummary[]; quota: Quota | null; council?: { waiting: number } };
type Pending = { project: ProjectOverview; at: string; href: string; ref: string; title: string; detail: string | null; kind: string; who: string };

const DAY = 24 * 3600_000;
const MAX_PENDING = 8;
const link = (p: { id: string }, hash: string) => `/p/${p.id}/#/${hash}`;
/** Root views; any other hash is an old link to the plain panel (/#/board), which was the first project's. */
const ROOT_VIEW = /^#\/(proyectos|cerebros|maquinas|consejo|uso)(\/|$)|^#\/?$/;

function useRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#\/?/, '');
}

export function OverviewScreen() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [, tick] = useState(0);
  const [theme, nextTheme] = useTheme();
  const route = useRoute();
  useEffect(() => {
    let stop = false;
    const load = () =>
      !document.hidden &&
      fetch('/api/overview')
        .then((r) => r.json())
        .then((d: Overview) => {
          if (stop) return;
          if (location.hash && !ROOT_VIEW.test(location.hash) && d.projects[0]) return location.replace(`/p/${d.projects[0].id}/${location.hash}`);
          setData(d);
          setError('');
        }, () => !stop && setError('No llego al servidor de Foreman. ¿Está en marcha?'));
    load();
    const poll = setInterval(load, 3000);
    // Durations and the «now» edge of the lanes move even when nothing changes.
    const clock = setInterval(() => tick((n) => n + 1), 30_000);
    document.addEventListener('visibilitychange', load);
    return () => {
      stop = true;
      clearInterval(poll);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);

  const section = route.split('/')[0] || 'inicio';
  useEffect(() => {
    document.title = `Foreman · ${section === 'proyectos' ? 'Proyectos' : section === 'cerebros' ? 'Cerebros' : section === 'maquinas' ? 'Máquinas' : section === 'consejo' ? 'Consejo' : section === 'uso' ? 'Uso de la IA' : 'Inicio'}`;
  }, [section]);

  const projects = data?.projects ?? [];
  const pending: Pending[] = projects.flatMap((p) => [
    ...p.waiting.map((w) => ({ project: p, at: w.at, href: link(p, `board/t/${w.id}`), ref: `#${w.id}`, title: w.title, detail: w.question, kind: 'pregunta', who: w.owner })),
    ...p.tasks.map((t) => ({ project: p, at: t.at, href: link(p, `tasks/f/${t.id}`), ref: `T${t.id}`, title: t.title, detail: null, kind: t.blocking ? 'tarea que bloquea' : 'tarea', who: t.agent })),
    ...(p.lessons ?? []).map((l) => ({ project: p, at: l.at, href: link(p, 'settings'), ref: `L${l.id}`, title: l.text, detail: null, kind: 'lección por revisar', who: l.agent })),
  ]);
  pending.sort((a, b) => a.at.localeCompare(b.at));

  const brainId = section === 'cerebros' ? route.split('/')[1] : '';
  const [sideOpen, setSideOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [dockMin, toggleDock] = useDockMin();
  usePaletteKey(() => setPalette(true));
  const live = mergeLive(projects);
  const you: YouItem[] = pending.map((x) => ({
    key: `${x.project.id}${x.ref}`,
    kind: x.kind === 'pregunta' ? 'ask' : 'task',
    title: x.title,
    who: `${x.project.id}/${x.who}`,
    detail: x.detail,
    at: x.at,
    where: x.project.name,
    go: () => (location.href = x.href),
  }));
  const working = projects.reduce((n, p) => n + p.running.length, 0);
  const title = section === 'proyectos' ? 'Proyectos' : section === 'cerebros' ? 'Cerebros' : section === 'maquinas' ? 'Máquinas' : section === 'consejo' ? 'Consejo' : section === 'uso' ? 'Uso de la IA' : 'Inicio';
  const sub = data ? `${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'} · ${working ? `${working} ${working === 1 ? 'agente trabajando' : 'agentes trabajando'}` : 'nadie trabajando'}` : '';
  const items: PaletteItem[] = [
    { label: 'Inicio', hint: 'vista', icon: 'home', run: () => (location.hash = '#/') },
    { label: 'Proyectos', hint: 'vista', icon: 'projects', run: () => (location.hash = '#/proyectos') },
    { label: 'Cerebros', hint: 'vista', icon: 'brain', run: () => (location.hash = '#/cerebros') },
    { label: 'Máquinas', hint: 'vista', icon: 'machines', run: () => (location.hash = '#/maquinas') },
    { label: 'Consejo', hint: 'vista', icon: 'council', run: () => (location.hash = '#/consejo') },
    { label: 'Uso de la IA', hint: 'vista', icon: 'usage', run: () => (location.hash = '#/uso') },
    ...projects.map((p) => ({ label: p.name, hint: 'proyecto', icon: 'board' as IconName, run: () => (location.href = `/p/${p.id}/`) })),
    { label: 'Nuevo proyecto', hint: 'acción', icon: 'plus', run: () => (location.href = '/new/') },
    { label: 'Cambiar el tema', hint: 'ajustes', icon: 'theme', run: nextTheme },
    { label: dockMin ? 'Abrir la franja en directo' : 'Plegar la franja en directo', hint: 'panel', icon: dockMin ? 'up' : 'down', run: toggleDock },
  ];
  return (
    <div class={`fb-app with-dock ${dockMin ? 'dock-min' : ''} ${sideOpen ? 'side-open' : ''}`}>
      <Sidebar
        root={section === 'proyectos' ? 'proyectos' : section === 'cerebros' ? 'cerebros' : section === 'maquinas' ? 'maquinas' : section === 'consejo' ? 'consejo' : section === 'uso' ? 'uso' : 'inicio'}
        rootWaiting={pending.length}
        councilWaiting={data?.council?.waiting}
        projects={projects.map((p) => ({ id: p.id, name: p.name, running: p.running.length + (p.chat ? 1 : 0), waiting: p.waiting.length + p.tasks.length, machines: p.machines?.length ?? 0 }))}
        quota={data?.quota ?? null}
        theme={theme}
        nextTheme={nextTheme}
        palette={() => (setSideOpen(false), setPalette(true))}
        close={() => setSideOpen(false)}
      />
      <TopBar title={title} sub={sub} menu={() => setSideOpen(true)}>
        <Pulse series={pace(live)} />
        <Pulse series={live?.tokensPerMinute ?? []} unit="tokens/min" title={TOKENS_TITLE} />
        <a class="ov-new hide-narrow" href="/new/">
          + Nuevo proyecto
        </a>
      </TopBar>
      <main class="home-main">
        {error && <p class="error">{error}</p>}
        {section === 'uso' ? (
          <UsageView root />
        ) : section === 'consejo' ? (
          <CouncilScreen route={route.split('/').slice(1).join('/')} />
        ) : section === 'maquinas' ? (
          <MachinesScreen projects={projects.map((p) => ({ id: p.id, name: p.name }))} />
        ) : section === 'cerebros' ? (
          brainId ? (
            <BrainScreen id={decodeURIComponent(brainId)} key={brainId} />
          ) : (
            <BrainsScreen />
          )
        ) : section === 'proyectos' ? (
          <ProjectsView data={data} pending={pending} />
        ) : (
          <HomeView data={data} pending={pending} />
        )}
      </main>
      <Dock
        live={live}
        you={you}
        min={dockMin}
        toggle={toggleDock}
        openStep={(st) => st.project && (location.href = st.href ? `/p/${st.project}/${st.href}` : `/p/${st.project}/#/board/t/${st.ticketId}`)}
        projectName={(id) => projects.find((p) => p.id === id)?.name ?? id}
      />
      {palette && <Palette items={items} close={() => setPalette(false)} />}
    </div>
  );
}

/**
 * Every project's live strip as one: steps merged by time, and the pace by «project/agent», so two
 * projects with an agent of the same id don't add up. Registers those keys for the names and colours.
 */
function mergeLive(projects: ProjectOverview[]): Live | null {
  const withLive = projects.filter((p) => p.live);
  if (!withLive.length) return null;
  const minutes = withLive[0].live!.minutes;
  const perMinute: Record<string, number[]> = {};
  const tokensPerMinute = new Array(minutes).fill(0);
  const steps: LiveStep[] = [];
  const current: Record<number, LiveStep> = {};
  let today = 0;
  for (const p of withLive) {
    for (const a of p.agents) PEOPLE.set(`${p.id}/${a.id}`, { name: a.name, color: a.color });
    PEOPLE.set(`${p.id}/human`, { name: 'Tú', color: '#888' });
    for (const [a, arr] of Object.entries(p.live!.perMinute)) perMinute[`${p.id}/${a}`] = arr;
    (p.live!.tokensPerMinute ?? []).forEach((v, i) => (tokensPerMinute[i] += v));
    for (const st of p.live!.steps) steps.push({ ...st, agent: `${p.id}/${st.agent}`, project: p.id });
    // The live strip only counts who is working: across projects, any distinct key will do.
    for (const st of Object.values(p.live!.current)) current[Object.keys(current).length] = { ...st, agent: `${p.id}/${st.agent}` };
    today += p.live!.today;
  }
  steps.sort((a, b) => b.at.localeCompare(a.at));
  return { at: new Date().toISOString(), minutes, steps: steps.slice(0, 14), perMinute, tokensPerMinute, today, current, runs: [] };
}

function NavIcon(props: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d={props.d} />
    </svg>
  );
}


// ── Inicio ──────────────────────────────────────────────────────────────────────────────────────

const SUGGESTIONS = ['¿Qué quedó pendiente hoy?', '¿Qué necesita mi atención?', 'Resúmeme lo que se ha hecho esta semana'];

function HomeView(props: { data: Overview | null; pending: Pending[] }) {
  const { data, pending } = props;
  if (!data) return <p class="meta">Cargando…</p>;
  const projects = data.projects;
  if (!projects.length)
    return (
      <div class="home-hero">
        <h1>Foreman</h1>
        <p>
          Todavía no hay proyectos. <a href="/new/">Crea el primero</a>.
        </p>
      </div>
    );
  const brains = data.brains ?? [];
  const running = projects.flatMap((p) => p.running.map((r) => ({ ...r, project: p })));
  const agents = projects.reduce((n, p) => n + p.agents.length, 0);
  const working = projects.reduce((n, p) => n + p.running.length + (p.chat ? 1 : 0), 0);
  const open = projects.reduce((n, p) => n + p.counts.backlog + p.counts.doing + p.counts.blocked + p.counts.waiting, 0);
  const advisors = projects.flatMap((p) => (p.advisors ?? []).map((a) => ({ ...a, project: p })));
  const machines = projects.flatMap((p) => (p.machines ?? []).map((m) => ({ ...m, project: p })));
  const color = (p: ProjectOverview, id: string) => p.agents.find((a) => a.id === id)?.color ?? '#888';
  const name = (p: ProjectOverview, id: string) => p.agents.find((a) => a.id === id)?.name ?? id;
  const byActivity = [...projects].sort((a, b) => activity(b) - activity(a));

  return (
    <div class="home-inicio">
      <div class="home-hero">
        <h1>¿Qué quieres hacer?</h1>
        <Ask projects={projects} />
      </div>

      <div class="doors">
        <Door href="#/proyectos" icon={<NavIcon d="M4 6h16M4 12h16M4 18h10" />} title="Proyectos" sub="El tablero de cada uno, con su equipo" tone="a">
          <Stats items={[[projects.length, projects.length === 1 ? 'proyecto' : 'proyectos'], [open, 'tickets abiertos']]} />
          <ul class="door-list">
            {byActivity.slice(0, 3).map((p) => (
              <li key={p.id}>
                <a href={`/p/${p.id}/`}>{p.name}</a>
                <span class="meta">{p.paused ? 'en pausa' : p.running.length || p.chat ? 'trabajando' : p.counts.waiting ? `${p.counts.waiting} esperan` : 'quieto'}</span>
              </li>
            ))}
          </ul>
        </Door>
        <Door href="#/cerebros" icon={<BrainIcon />} title="Cerebros" sub="Lo que saben tus agentes: webs, documentos y carpetas" tone="b">
          <Stats items={[[brains.length, brains.length === 1 ? 'cerebro' : 'cerebros'], [brains.reduce((n, b) => n + b.ready, 0), 'fuentes']]} />
          <ul class="door-list">
            {brains.slice(0, 3).map((b) => (
              <li key={b.id}>
                <a href={`#/cerebros/${b.id}`}>{b.name}</a>
                <span class={b.held ? 'warn' : 'meta'}>{b.held ? `${b.held} retenida${b.held > 1 ? 's' : ''}` : `${b.ready} fuentes`}</span>
              </li>
            ))}
            {!brains.length && <li class="meta">Crea uno y móntalo en un proyecto.</li>}
          </ul>
        </Door>
        <Door href="#/proyectos" icon={<NavIcon d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0" />} title="Equipo" sub="Los agentes, por tickets" tone="c">
          <Stats items={[[agents, 'agentes'], [working, 'trabajando']]} />
          <ul class="door-list">
            {running.slice(0, 3).map((r) => (
              <li key={`${r.project.id}-${r.runId}`}>
                <span class="ov-agent" style={{ '--c': color(r.project, r.agent) } as any}>
                  {name(r.project, r.agent)}
                </span>
                <a href={link(r.project, `board/t/${r.ticketId}`)} class="door-ellipsis">
                  {r.title}
                </a>
                <span class="meta">{duration(r.startedAt, null)}</span>
              </li>
            ))}
            {!running.length && <li class="meta">Nadie trabajando ahora.</li>}
          </ul>
        </Door>
        <Door href="#/proyectos" icon={<NavIcon d="M4 5h16v10H4zM8 19h8M12 15v4" />} title="Consejeros y máquinas" sub="Quien piensa contigo y lo que hay en tus servidores" tone="d">
          <Stats items={[[advisors.length, 'consejeros'], [machines.length, 'máquinas']]} />
          <ul class="door-list">
            {machines.slice(0, 2).map((m) => (
              <li key={`${m.project.id}-${m.id}`}>
                <span class={`home-state ${m.state}`} aria-hidden="true" />
                <a href={`/p/${m.project.id}/#/board/m/${m.id}`}>{m.name}</a>
                <span class="meta">{m.state === 'on' ? 'conectada' : m.state === 'off' ? 'desconectada' : m.state}</span>
              </li>
            ))}
            {advisors.slice(0, 3 - Math.min(2, machines.length)).map((a) => (
              <li key={`${a.project.id}-${a.id}`}>
                <span class="ov-agent" style={{ '--c': a.color } as any}>
                  {a.name}
                </span>
                <span class="meta">
                  {a.project.name}
                  {a.running ? ' · pensando' : ''}
                </span>
              </li>
            ))}
            {!advisors.length && !machines.length && <li class="meta">Ninguno todavía: se añaden en la Configuración de cada proyecto.</li>}
          </ul>
        </Door>
        <UsageDoor />
      </div>

      <div class="home-row">
        <Week projects={projects} />
        <section class="home-box">
          <h2>Necesitan tu atención</h2>
          {pending.length ? (
            <ul class="home-pending">
              {pending.slice(0, 6).map((x) => (
                <li key={`${x.project.id}${x.ref}`}>
                  <a href={x.href}>
                    <span class="ref">{x.ref}</span>
                    <span class="home-pending-title">{x.title}</span>
                  </a>
                  <span class="meta">
                    {x.project.name} · {x.kind} · {ago(x.at)}
                  </span>
                </li>
              ))}
              {pending.length > 6 && (
                <li class="meta">
                  Y {pending.length - 6} más en <a href="#/proyectos">Proyectos</a>.
                </li>
              )}
            </ul>
          ) : (
            <p class="meta">Todo al día: nada espera tu decisión.</p>
          )}
        </section>
        <Today projects={projects} pending={pending.length} />
      </div>
    </div>
  );
}

/** Tokens of every project together: today, the last 7 days, the last two weeks day by day, and who used most. */
function UsageDoor() {
  const [data, setData] = useState<UsageData | null>(null);
  useEffect(() => {
    // Heavier than /api/overview, and it moves slowly: once a minute is plenty.
    const load = () => fetch('/api/usage?days=14').then((r) => r.json()).then((d) => !d.error && setData(d), () => {});
    load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, []);
  const days = data?.days ?? [];
  const today = days.at(-1)?.tokens ?? 0;
  const week = days.slice(-7).reduce((n, d) => n + d.tokens, 0);
  const max = Math.max(1, ...days.map((d) => d.tokens));
  const lastWeek = new Set(days.slice(-7).map((d) => d.date));
  const projects = (data?.projects ?? [])
    .map((p) => ({ ...p, week: Object.entries(p.dayTokens ?? {}).reduce((n, [d, t]) => n + (lastWeek.has(d) ? t : 0), 0) }))
    .filter((p) => p.week > 0)
    .sort((a, b) => b.week - a.week);
  return (
    <Door href="#/uso" icon={<NavIcon d="M4 20V10M10 20V4M16 20v-7M22 20H2" />} title="Uso de la IA" sub="Los tokens de todos los proyectos juntos" tone="e">
      <div class="door-stats">
        <span>
          <strong>{data ? tok(today) : '…'}</strong>tokens hoy
        </span>
        <span>
          <strong>{data ? tok(week) : '…'}</strong>en 7 días
        </span>
      </div>
      {days.length > 0 && (
        <div class="door-bars" role="img" aria-label={`Tokens por día, últimos ${days.length} días`}>
          {days.map((d) => (
            <span key={d.date} style={{ height: `${Math.max(2, (d.tokens / max) * 100)}%` }} title={`${new Date(`${d.date}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}: ${tok(d.tokens)} tokens`} />
          ))}
        </div>
      )}
      <ul class="door-list">
        {projects.slice(0, 3).map((p) => (
          <li key={p.id || 'foreman'}>
            {p.id ? <a href={`/p/${p.id}/#/usage`}>{p.name}</a> : <span>{p.name}</span>}
            <span class="meta">{tok(p.week)} en 7 días</span>
          </li>
        ))}
        {data && !projects.length && <li class="meta">Nada en los últimos 7 días.</li>}
      </ul>
    </Door>
  );
}

const activity = (p: ProjectOverview) => p.running.length * 100 + (p.chat ? 50 : 0) + p.counts.waiting * 10 + Object.values(p.today.runs).reduce((a, b) => a + b, 0);

function Door(props: { href: string; icon: preact.ComponentChildren; title: string; sub: string; tone: string; children: preact.ComponentChildren }) {
  return (
    <section class={`door tone-${props.tone}`}>
      <a class="door-head" href={props.href}>
        <span class="door-icon">{props.icon}</span>
        <span>
          <span class="door-title">{props.title}</span>
          <span class="door-sub">{props.sub}</span>
        </span>
        <span class="door-go" aria-hidden="true">
          ›
        </span>
      </a>
      {props.children}
    </section>
  );
}

function Stats(props: { items: [number, string][] }) {
  return (
    <div class="door-stats">
      {props.items.map(([n, label]) => (
        <span key={label}>
          <strong>{n}</strong>
          {label}
        </span>
      ))}
    </div>
  );
}

/** A question for a project's Chat, which opens there with the answer coming. */
function Ask(props: { projects: ProjectOverview[] }) {
  const [project, setProject] = useState(() => {
    try {
      return localStorage.getItem('foreman-home-project') ?? '';
    } catch {
      return '';
    }
  });
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const target = props.projects.find((p) => p.id === project) ?? props.projects[0];
  const send = async (text: string) => {
    if (!text.trim() || !target) return;
    setBusy(true);
    try {
      const res = await fetch(`/p/${target.id}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-foreman': '1' }, body: JSON.stringify({ body: text }) });
      const c = await res.json();
      if (!res.ok) throw new Error(c.error ?? res.statusText);
      location.href = `/p/${target.id}/#/chat/c/${c.id}`;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const pick = (id: string) => {
    setProject(id);
    try {
      localStorage.setItem('foreman-home-project', id);
    } catch {}
  };
  return (
    <div class="ask">
      <form
        class="ask-box"
        onSubmit={(e) => {
          e.preventDefault();
          send(body);
        }}
      >
        <textarea
          rows={2}
          value={body}
          placeholder={`Pídele algo al Chat de ${target?.name ?? 'un proyecto'}…`}
          onInput={(e) => setBody(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(body);
            }
          }}
          aria-label="Mensaje para el Chat"
        />
        <div class="ask-bar">
          {props.projects.length > 1 && (
            <select value={target?.id} onChange={(e) => pick(e.currentTarget.value)} aria-label="Proyecto">
              {props.projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button class="primary ask-send" disabled={busy || !body.trim()} aria-label="Enviar">
            ↑
          </button>
        </div>
      </form>
      <div class="ask-suggestions">
        {SUGGESTIONS.map((s) => (
          <button key={s} onClick={() => send(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>
      {error && <p class="error">{error}</p>}
    </div>
  );
}

const WEEKDAY = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The autopilot's next seven days, every project together. */
function Week(props: { projects: ProjectOverview[] }) {
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.now() + i * DAY));
  const items = props.projects.flatMap((p) => (p.week ?? []).map((w) => ({ ...w, project: p }))).sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
  const [day, setDay] = useState<string | null>(null);
  const shown = day ? items.filter((x) => x.date === day) : items;
  return (
    <section class="home-box">
      <h2>Esta semana</h2>
      <div class="week">
        {days.map((d, i) => {
          const key = isoDay(d);
          const n = items.filter((x) => x.date === key).length;
          return (
            <button key={key} class={`week-day ${i === 0 ? 'today' : ''} ${day === key ? 'on' : ''}`} onClick={() => setDay(day === key ? null : key)} aria-pressed={day === key}>
              <span class="week-name">{WEEKDAY[d.getDay()]}</span>
              <span class="week-num">{d.getDate()}</span>
              <span class="week-dots" aria-label={`${n} programados`}>
                {Array.from({ length: Math.min(n, 3) }, (_, j) => (
                  <i key={j} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      {shown.length ? (
        <ul class="week-list">
          {shown.slice(0, 4).map((x, i) => (
            <li key={i}>
              <span class="week-when">
                {day ? '' : `${WEEKDAY[new Date(`${x.date}T12:00`).getDay()]} `}
                {x.time}
              </span>
              <a href={link(x.project, 'autopilot')} class="door-ellipsis">
                {x.title}
              </a>
              <span class="meta">{x.project.name}</span>
            </li>
          ))}
          {shown.length > 4 && <li class="meta">Y {shown.length - 4} más.</li>}
        </ul>
      ) : (
        <p class="meta">{day ? 'Nada programado ese día.' : 'Nada programado. El autopilot de cada proyecto abre tickets solo, a su hora.'}</p>
      )}
    </section>
  );
}

function Today(props: { projects: ProjectOverview[]; pending: number }) {
  const sum = (f: (p: ProjectOverview) => number) => props.projects.reduce((n, p) => n + f(p), 0);
  const runs = (p: ProjectOverview) => Object.values(p.today.runs).reduce((a, b) => a + b, 0);
  const top = [...props.projects].sort((a, b) => runs(b) - runs(a))[0];
  const rows: [string, preact.ComponentChildren, string?][] = [
    ['Tickets abiertos', sum((p) => p.today.opened)],
    ['Tickets cerrados', sum((p) => p.today.closed)],
    ['Ejecuciones de agentes', sum(runs)],
    ['Fallaron', sum((p) => p.today.failed), sum((p) => p.today.failed) ? 'warn' : ''],
    ['Esperan tu respuesta', props.pending, props.pending ? 'wait' : ''],
    ['Proyecto más activo', top && runs(top) ? <a href={`/p/${top.id}/`}>{top.name}</a> : '—'],
  ];
  return (
    <section class="home-box">
      <h2>Hoy</h2>
      <dl class="today-list">
        {rows.map(([label, value, cls]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd class={cls}>{value}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

// ── Proyectos: every project at once ────────────────────────────────────────────────────────────

function ProjectsView(props: { data: Overview | null; pending: Pending[] }) {
  const { data, pending } = props;
  const projects = data?.projects ?? [];
  const working = projects.reduce((n, p) => n + p.running.length + (p.chat ? 1 : 0), 0);
  // A wall screen shows the oldest few; the rest, counted by project.
  const shown = pending.slice(0, MAX_PENDING);
  const rest = new Map<ProjectOverview, number>();
  for (const x of pending.slice(MAX_PENDING)) rest.set(x.project, (rest.get(x.project) ?? 0) + 1);

  return (
    <div class="ov">
      <div class="home-page-head">
        <div>
          <h1>Proyectos</h1>
          <p class="meta">
            {data ? (
              <>
                {projects.length} {projects.length === 1 ? 'proyecto' : 'proyectos'} · {working ? `${working} ${working === 1 ? 'agente trabajando' : 'agentes trabajando'}` : 'nadie trabajando ahora'}
                {pending.length > 0 && ` · ${pending.length} ${pending.length === 1 ? 'cosa te espera' : 'cosas te esperan'}`}
              </>
            ) : (
              'Cargando…'
            )}
          </p>
        </div>
        {data?.quota && <Quotas quota={data.quota} />}
      </div>

      <div class="ov-main">
        {pending.length > 0 && (
          <section class="ov-pending" aria-labelledby="ov-pending-title">
            <h2 id="ov-pending-title">Te esperan</h2>
            <ul>
              {shown.map((x) => (
                <li key={`${x.project.id}${x.ref}`}>
                  <a href={x.href}>
                    <span class="ov-pending-project">{x.project.name}</span>
                    <span class="ref">{x.ref}</span>
                    <span class="ov-pending-title">
                      {x.title}
                      {x.detail && <span class="ov-pending-detail">{firstLine(x.detail)}</span>}
                    </span>
                    <span class="ov-pending-when">
                      {x.kind} · {ago(x.at)}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            {rest.size > 0 && (
              <p class="ov-pending-more">
                Y {pending.length - shown.length} más:{' '}
                {[...rest].map(([p, n], i) => (
                  <Fragment key={p.id}>
                    {i > 0 && ', '}
                    <a href={link(p, 'board')}>
                      {n} en {p.name}
                    </a>
                  </Fragment>
                ))}
              </p>
            )}
          </section>
        )}

        {data && !projects.length && (
          <p class="empty">
            Todavía no hay proyectos. <a href="/new/">Crea el primero</a>.
          </p>
        )}
        <div class="ov-grid">
          {projects.map((p) => (
            <ProjectBlock project={p} key={p.id} />
          ))}
        </div>
      </div>
    </div>
  );
}

const firstLine = (s: string) => {
  const line = s.replace(/[*_`#>]/g, '').split('\n').find((l) => l.trim()) ?? '';
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

function Quotas(props: { quota: Quota }) {
  const meter = (label: string, w: QuotaWindow | null) => {
    if (!w) return null;
    const pct = Math.round(w.utilization * 100);
    const level = w.status === 'rejected' || pct >= 90 ? 'full' : pct >= 70 ? 'high' : '';
    return (
      <span class={`quota ${level}`} title={`${label}: ${pct}% del plan usado (dato de ${ago(props.quota.at)})`}>
        <span class="quota-label">{label}</span>
        <span class="quota-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${label}: ${pct}%`}>
          <span style={{ width: `${Math.min(100, pct)}%` }} />
        </span>
        <span class="quota-pct">{pct}%</span>
      </span>
    );
  };
  return (
    <span class="quotas ov-quotas">
      {meter('5 h', props.quota.fiveHour)}
      {meter('Semana', props.quota.sevenDay)}
    </span>
  );
}

function ProjectBlock(props: { project: ProjectOverview }) {
  const p = props.project;
  const color = (id: string) => p.agents.find((a) => a.id === id)?.color ?? '#888';
  const name = (id: string) => p.agents.find((a) => a.id === id)?.name ?? id;
  const busy = p.running.length > 0 || !!p.chat;
  const waitingYou = p.waiting.length + p.tasks.length;
  const ranToday = Object.values(p.today.runs).reduce((a, b) => a + b, 0);
  return (
    <section class={`ov-project ${busy ? 'busy' : ''}`} aria-labelledby={`ov-${p.id}`}>
      <div class="ov-project-head">
        <h2 id={`ov-${p.id}`}>
          <a href={`/p/${p.id}/`}>{p.name}</a>
        </h2>
        {waitingYou > 0 && (
          <a class="pill wait" href={link(p, p.waiting.length ? 'board' : 'tasks')} title={`${waitingYou} ${waitingYou === 1 ? 'cosa te espera' : 'cosas te esperan'} aquí`}>
            {waitingYou}
          </a>
        )}
        {p.paused && <span class="badge warn">En pausa</span>}
        {p.blocked && !p.paused && (
          <span class="badge warn ov-blocked" title={p.blocked}>
            {p.blocked}
          </span>
        )}
        <a class="ov-open" href={`/p/${p.id}/`}>
          Abrir el tablero
        </a>
      </div>

      <ul class="ov-now">
        {p.running.map((r) => (
          <li key={r.runId}>
            <span class="spinner" aria-hidden="true" />
            <span class="ov-agent" style={{ '--c': color(r.agent) } as any}>
              {name(r.agent)}
            </span>
            <a href={link(p, `board/t/${r.ticketId}`)} class="ov-now-ticket">
              <span class="ref">#{r.ticketId}</span> {r.title}
            </a>
            <span class="ov-now-time">{duration(r.startedAt, null)}</span>
          </li>
        ))}
        {p.chat && (
          <li>
            <span class="spinner" aria-hidden="true" />
            <span class="ov-agent" style={{ '--c': color(p.chat.agent) } as any}>
              {name(p.chat.agent)}
            </span>
            <a href={link(p, 'chat')} class="ov-now-ticket">
              respondiéndote en el Chat
            </a>
            <span class="ov-now-time">{duration(p.chat.startedAt, null)}</span>
          </li>
        )}
        {!busy && <li class="ov-idle">Nadie trabajando ahora.</li>}
      </ul>

      <Lanes project={p} color={color} name={name} />

      <p class="ov-counts">
        <Count n={p.counts.backlog} label="en backlog" />
        <Count n={p.counts.doing} label="en marcha" />
        <Count n={p.counts.blocked} label="bloqueados" />
        <Count n={p.counts.waiting} label="te esperan" cls="wait" />
        <span class="ov-today">
          Hoy: {p.today.closed} {p.today.closed === 1 ? 'cerrado' : 'cerrados'}
          {p.today.failed > 0 && <span class="ov-failed">, {p.today.failed} {p.today.failed === 1 ? 'fallido' : 'fallidos'}</span>}, {ranToday}{' '}
          {ranToday === 1 ? 'ejecución' : 'ejecuciones'}
        </span>
      </p>

      {p.recent.length > 0 && (
        <ul class="ov-recent">
          {p.recent.map((t) => (
            <li key={t.id}>
              <span class={`ov-outcome ${t.outcome ?? ''}`} aria-label={t.outcome === 'done' ? 'hecho' : t.outcome === 'failed' ? 'fallido' : 'cerrado'}>
                {t.outcome === 'done' ? '✓' : t.outcome === 'failed' ? '✗' : '–'}
              </span>
              <a href={link(p, `board/t/${t.id}`)}>
                <span class="ref">#{t.id}</span> {t.title}
              </a>
              <span class="ov-recent-meta">
                {name(t.owner)}, {ago(t.at)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {(p.nextSchedule || p.loop || p.reports > 0) && (
        <p class="ov-foot">
          {p.reports > 0 && (
            <a href={link(p, 'reports')}>
              {p.reports} {p.reports === 1 ? 'informe nuevo' : 'informes nuevos'}
            </a>
          )}
          {p.loop && <a href={link(p, 'loop')}>Loop {p.loop === 'active' ? 'en marcha' : p.loop === 'paused' ? 'en pausa' : p.loop === 'stopped' ? 'parado' : p.loop}</a>}
          {p.nextSchedule && (
            <a href={link(p, 'autopilot')} title={p.nextSchedule.title}>
              Programado: {p.nextSchedule.title.length > 48 ? `${p.nextSchedule.title.slice(0, 47)}…` : p.nextSchedule.title}, {when(p.nextSchedule.at)}
            </a>
          )}
        </p>
      )}
    </section>
  );
}

function Count(props: { n: number; label: string; cls?: string }) {
  return (
    <span class={`ov-count ${props.n ? props.cls ?? '' : 'zero'}`}>
      <strong>{props.n}</strong> {props.label}
    </span>
  );
}

const time = (ms: number) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const when = (iso: string) => {
  const d = new Date(iso);
  const t = time(d.getTime());
  if (d.toDateString() === new Date().toDateString()) return `hoy a las ${t}`;
  if (d.toDateString() === new Date(Date.now() + DAY).toDateString()) return `mañana a las ${t}`;
  return `${d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric' })} a las ${t}`;
};

/**
 * The last 24 hours, one lane per agent: each run a stretch of the agent's colour, a failed or
 * cut one outlined in red, the one still running reaching the right edge (now).
 */
function Lanes(props: { project: ProjectOverview; color: (id: string) => string; name: (id: string) => string }) {
  const p = props.project;
  const now = Date.now();
  const from = now - DAY;
  const x = (ms: number) => (Math.max(0, Math.min(DAY, ms - from)) / DAY) * 100;
  // Agents that ran in the day go first, busiest on top; the rest stay as empty lanes.
  const busy = new Map<string, number>();
  for (const r of p.runs) busy.set(r.agent, (busy.get(r.agent) ?? 0) + (Date.parse(r.endedAt ?? new Date(now).toISOString()) - Date.parse(r.startedAt)));
  const agents = [...p.agents].sort((a, b) => (busy.get(b.id) ?? -1) - (busy.get(a.id) ?? -1));
  // Hour marks every 6 hours, on the clock.
  const marks: number[] = [];
  const first = new Date(from);
  first.setMinutes(0, 0, 0);
  for (let t = first.getTime(); t <= now; t += 3600_000) if (t >= from && t <= now - DAY / 12 && new Date(t).getHours() % 6 === 0) marks.push(t);
  return (
    <div class="ov-lanes" role="img" aria-label={`Ejecuciones de las últimas 24 horas en ${p.name}: ${p.runs.length}`}>
      {agents.map((a) => (
        <div class="ov-lane" key={a.id} style={{ '--c': a.color } as any}>
          <span class="ov-lane-name" title={a.name}>
            {a.name}
          </span>
          <span class="ov-lane-track">
            {p.runs
              .filter((r) => r.agent === a.id)
              .map((r, i) => {
                const start = Date.parse(r.startedAt);
                const end = r.endedAt ? Date.parse(r.endedAt) : now;
                const bad = r.status === 'error' || r.status === 'timeout';
                return (
                  <a
                    key={i}
                    href={link(p, `board/t/${r.ticketId}`)}
                    class={`ov-run ${bad ? 'bad' : ''} ${r.endedAt ? '' : 'live'}`}
                    style={{ left: `${x(start)}%`, width: `${Math.max(0.35, x(end) - x(start))}%` }}
                    title={`${a.name} en #${r.ticketId} · ${time(start)}–${r.endedAt ? time(end) : 'ahora'} (${duration(r.startedAt, r.endedAt)})${bad ? ` · ${r.status === 'timeout' ? 'cortada' : 'falló'}` : ''}`}
                    tabIndex={-1}
                  />
                );
              })}
          </span>
        </div>
      ))}
      <div class="ov-lane ov-axis" aria-hidden="true">
        <span class="ov-lane-name" />
        <span class="ov-lane-track">
          {marks.map((t) => (
            <span class="ov-mark" style={{ left: `${x(t)}%` }} key={t}>
              {time(t)}
            </span>
          ))}
          <span class="ov-mark now" style={{ left: '100%' }}>
            ahora
          </span>
        </span>
      </div>
    </div>
  );
}
