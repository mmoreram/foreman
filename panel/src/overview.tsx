import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ago, duration, Logo, useTheme, type Quota, type QuotaWindow } from './shared.tsx';

/**
 * The screen at /: every project at once, for when several are running. What needs the person
 * first, across all of them; then each project: who is working on what, the board in numbers,
 * and the last 24 hours of runs, one lane per agent.
 */

type Counts = { backlog: number; doing: number; blocked: number; waiting: number; done: number };
type RunSpan = { agent: string; ticketId: number; status: string; startedAt: string; endedAt: string | null };
type ProjectOverview = {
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
};
type Overview = { projects: ProjectOverview[]; quota: Quota | null };

const DAY = 24 * 3600_000;
const MAX_PENDING = 8;
const link = (p: { id: string }, hash: string) => `/p/${p.id}/#/${hash}`;

export function OverviewScreen() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [, tick] = useState(0);
  // The theme picked in a project's panel (same origin, same choice).
  useTheme();
  useEffect(() => {
    document.title = 'Foreman · Todos los proyectos';
    let stop = false;
    const load = () =>
      !document.hidden &&
      fetch('/api/overview')
        .then((r) => r.json())
        .then((d: Overview) => {
          if (stop) return;
          // An old link to the plain panel (/#/board) was the first project's: it still is.
          if (/^#\/./.test(location.hash) && d.projects[0]) return location.replace(`/p/${d.projects[0].id}/${location.hash}`);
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

  const projects = data?.projects ?? [];
  const working = projects.reduce((n, p) => n + p.running.length + (p.chat ? 1 : 0), 0);
  const pending = projects.flatMap((p) => [
    ...p.waiting.map((w) => ({ project: p, at: w.at, href: link(p, `board/t/${w.id}`), ref: `#${w.id}`, title: w.title, detail: w.question, kind: 'pregunta' as const, who: w.owner })),
    ...p.tasks.map((t) => ({ project: p, at: t.at, href: link(p, `tasks/f/${t.id}`), ref: `T${t.id}`, title: t.title, detail: null, kind: t.blocking ? ('tarea que bloquea' as const) : ('tarea' as const), who: t.agent })),
  ]);
  pending.sort((a, b) => a.at.localeCompare(b.at));
  // A wall screen shows the oldest few; the rest, counted by project.
  const shown = pending.slice(0, MAX_PENDING);
  const rest = new Map<ProjectOverview, number>();
  for (const x of pending.slice(MAX_PENDING)) rest.set(x.project, (rest.get(x.project) ?? 0) + 1);

  return (
    <div class="ov">
      <header class="ov-head">
        <h1>
          <Logo />
          Foreman
        </h1>
        <p class="ov-summary">
          {data ? (
            <>
              {projects.length} {projects.length === 1 ? 'proyecto' : 'proyectos'} · {working ? `${working} ${working === 1 ? 'agente trabajando' : 'agentes trabajando'}` : 'nadie trabajando ahora'}
              {pending.length > 0 && ` · ${pending.length} ${pending.length === 1 ? 'cosa te espera' : 'cosas te esperan'}`}
            </>
          ) : (
            'Cargando…'
          )}
        </p>
        {data?.quota && <Quotas quota={data.quota} />}
        <a class="ov-new" href="/new/">
          Nuevo proyecto
        </a>
      </header>
      {error && <p class="error ov-error">{error}</p>}

      <main class="ov-main">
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
      </main>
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
              Autopilot: {p.nextSchedule.title.length > 48 ? `${p.nextSchedule.title.slice(0, 47)}…` : p.nextSchedule.title}, {when(p.nextSchedule.at)}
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
