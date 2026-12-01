import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ago, LanSign, PEOPLE, THEME_LABEL, useThemeVersion, type Live, type LiveStep, type Quota, type QuotaWindow, type Theme } from './shared.tsx';

/**
 * The frame of Foreman Board (specs/panel.md): the side bar, the same at the root and in every
 * project; the top bar, with the view's title and the crew's pace (pasos/min); the live strip at
 * the bottom, with the activity, what the agents are doing right now and what depends on you; and
 * the command palette (Ctrl K).
 */

// ── Icons ──────────────────────────────────────────────────────────────────────────────────────

const PATHS = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  projects: 'M4 6h16M4 12h16M4 18h10',
  brain: 'M12 5a3 3 0 0 0-5.5 1.5A3 3 0 0 0 5 12a3 3 0 0 0 2 5 3 3 0 0 0 5 1V5zM12 5a3 3 0 0 1 5.5 1.5A3 3 0 0 1 19 12a3 3 0 0 1-2 5 3 3 0 0 1-5 1',
  board: 'M4 4h5v16H4zM10.5 4h5v10h-5zM17 4h4v13h-4z',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.5M3.5 12h.5M3.5 18h.5',
  lanes: 'M3 6h9M8 12h11M5 18h7',
  map: 'M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM10 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8.4 6.4l7.2 1.2M7 8.3l2.2 7.4M16.3 10l-4.6 6',
  chat: 'M4 5h16v11H9l-5 4z',
  tasks: 'M4 4h16v16H4zM8 12l3 3 5-6',
  reports: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  deploy: 'M12 15V3M7 8l5-5 5 5M5 21h14',
  autopilot: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7v5l3 2',
  loop: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
  recipes: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3',
  todo: 'M4 6l2 2 3-3M4 13l2 2 3-3M12 7h8M12 14h8M12 20h8',
  specs: 'M5 4h14v16H5zM9 8h6M9 12h6M9 16h3',
  ghosts: 'M6 20V10a6 6 0 0 1 12 0v10l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5zM10 10h.01M14 10h.01',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  talk: 'M3 5h12v8H7l-4 3zM9 16v1h8l4 3V9h-3',
  history: 'M4 7h16v13H4zM3 4h18v3H3zM10 11h4',
  agents: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.2a4 4 0 0 1 0 7.6M22 21v-1a6 6 0 0 0-4-5.6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  usage: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  council: 'M4 5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM19 9h1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1v3l-4-3h-4',
  search: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM16 16l4.5 4.5',
  plus: 'M12 5v14M5 12h14',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5l11 7-11 7z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
  menu: 'M4 7h16M4 12h16M4 17h16',
  machines: 'M3 4h18v12H3zM8 20h8M12 16v4M7 9l2 2-2 2M11 13h4',
  advisor: 'M12 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 21l1-8h6l1 8zM7 21h10',
  machine: 'M3 5h18v11H3zM8 20h8M12 16v4',
  theme: 'M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  artifact: 'M14 3h7v7M21 3l-9 9M18 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; size?: number }) {
  const s = props.size ?? 16;
  return (
    <svg viewBox="0 0 24 24" width={s} height={s} aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d={PATHS[props.name]} />
    </svg>
  );
}

// ── Side bar ───────────────────────────────────────────────────────────────────────────────────

export type NavItem = { href: string; label: string; icon: IconName; on?: boolean; n?: number | string | null; tone?: 'wait' | 'on' | ''; title?: string };
/** `machines`: how many machines it has assigned: then its mark is the network sign, as an advisor with the local network. */
export type SideProject = { id: string; name: string; running: number; waiting: number; machines?: number };

/** The side bar. At the root `project` is missing; in a project, its views go under its name. */
export function Sidebar(props: {
  root: 'inicio' | 'proyectos' | 'cerebros' | 'maquinas' | 'consejo' | 'uso' | null;
  rootWaiting?: number;
  /** Council topics and groups waiting on the person. */
  councilWaiting?: number;
  project?: { id: string; name: string; running: number; items: NavItem[]; more: NavItem[] };
  projects: SideProject[];
  /** Advisors, machines…: a group of their own under the project. */
  extra?: ComponentChildren;
  quota: Quota | null;
  theme: Theme;
  nextTheme: () => void;
  settings?: { href: string; on: boolean };
  palette: () => void;
  close: () => void;
}) {
  const p = props.project;
  const [moreOpen, setMoreOpen] = useState(() => {
    try {
      return localStorage.getItem('foreman-side-more') === '1';
    } catch {
      return false;
    }
  });
  const moreOn = !!p?.more.some((i) => i.on);
  const toggleMore = () => {
    setMoreOpen(!moreOpen);
    try {
      localStorage.setItem('foreman-side-more', moreOpen ? '0' : '1');
    } catch {}
  };
  const rootHref = (hash: string) => (p ? `/#/${hash}` : `#/${hash}`);
  const item = (i: NavItem) => (
    <a class={`sb-item ic-${i.icon} ${i.on ? 'on' : ''}`} href={i.href} key={i.href} title={i.title} onClick={props.close} aria-current={i.on ? 'page' : undefined}>
      <Icon name={i.icon} />
      {i.label}
      {i.n != null && i.n !== 0 && <span class={`n ${i.tone ?? ''}`}>{i.n}</span>}
    </a>
  );
  return (
    <>
      <nav class="sb" aria-label="Foreman">
        <a class="sb-brand" href={rootHref('')} onClick={props.close}>
          <i aria-hidden="true" />
          Foreman
        </a>
        <button class="sb-search" onClick={props.palette} aria-label="Buscar o ir a… (Ctrl K)">
          <Icon name="search" size={14} />
          Buscar o ir a…
          <kbd>Ctrl K</kbd>
        </button>
        {item({ href: rootHref(''), label: 'Inicio', icon: 'home', on: props.root === 'inicio', n: props.rootWaiting || null, tone: 'wait' })}
        {!p && item({ href: rootHref('proyectos'), label: 'Proyectos', icon: 'projects', on: props.root === 'proyectos' })}
        {item({ href: rootHref('cerebros'), label: 'Cerebros', icon: 'brain', on: props.root === 'cerebros' })}
        {!p && item({ href: rootHref('maquinas'), label: 'Máquinas', icon: 'machines', on: props.root === 'maquinas', title: 'Las máquinas de Foreman, que cada proyecto se asigna' })}
        {item({ href: rootHref('consejo'), label: 'Consejo', icon: 'council', on: props.root === 'consejo', n: props.councilWaiting || null, tone: 'wait', title: 'Los orquestadores de tus proyectos, hablando entre ellos' })}
        {!p && item({ href: rootHref('uso'), label: 'Uso de la IA', icon: 'usage', on: props.root === 'uso' })}
        {p && (
          <>
            <div class="sb-group">
              <a href="#/board" title={`${p.name}: el tablero`}>
                {p.name}
              </a>
              <span class={`sb-dot ${p.running ? 'live' : ''}`} title={p.running ? `${p.running} trabajando` : 'Nadie trabajando'} />
            </div>
            <div class="sb-sub">
              {p.items.map(item)}
              {!!p.more.length && (
                <>
                  <button class="sb-item" onClick={toggleMore} aria-expanded={moreOpen || moreOn}>
                    <Icon name={moreOpen || moreOn ? 'up' : 'more'} />
                    {moreOpen || moreOn ? 'Menos' : 'Más'}
                  </button>
                  {(moreOpen || moreOn) && p.more.map(item)}
                </>
              )}
            </div>
          </>
        )}
        {props.extra}
        <div class="sb-group">
          <a href={rootHref('proyectos')}>Proyectos</a>
          <a href="/new/" title="Nuevo proyecto" aria-label="Nuevo proyecto">
            ＋
          </a>
        </div>
        <div class="sb-sub">
          {props.projects.map((x) => {
            // Always all of them, in the same order; the one open gets a green light.
            const here = x.id === p?.id;
            return (
              <a class={`sb-item ${here ? 'here' : ''}`} href={`/p/${x.id}/`} key={x.id} aria-current={here ? 'true' : undefined} title={`${x.name}${here ? ' (estás aquí)' : ''}${x.running ? `: ${x.running} trabajando` : ''}${x.machines ? ` · ${x.machines === 1 ? 'una máquina' : `${x.machines} máquinas`}` : ''}`}>
                {x.machines ? (
                  <span class={`sb-lan ${x.running ? 'live' : x.waiting ? 'wait' : ''}`} style={{ '--c': x.running ? 'var(--acc)' : x.waiting ? 'var(--wait)' : here ? 'var(--ok)' : 'var(--faint)' } as any} aria-label="con máquinas">
                    <LanSign />
                  </span>
                ) : (
                  <span class={`sb-dot ${here ? 'here' : ''} ${x.running ? 'live' : x.waiting ? 'wait' : ''}`} />
                )}
                {x.name}
                {x.waiting > 0 && <span class="n wait">{x.waiting}</span>}
              </a>
            );
          })}
        </div>
        <div class="sb-foot">
          {props.quota && <QuotaRows quota={props.quota} />}
          <div class="sb-tools">
            <button onClick={props.nextTheme} title="Tema: oscuro, claro o el del sistema">
              <Icon name="theme" size={14} />
              {THEME_LABEL[props.theme].replace(/^\S+\s/, '')}
            </button>
            {props.settings && (
              <a href={props.settings.href} class={props.settings.on ? 'on' : ''} title="Configuración del proyecto y del panel" onClick={props.close}>
                <Icon name="settings" size={14} />
                Ajustes
              </a>
            )}
          </div>
        </div>
      </nav>
      <div class="sb-backdrop" onClick={props.close} />
    </>
  );
}

function QuotaRows(props: { quota: Quota }) {
  // A click asks for the figure now (the smallest call there is, /api/quota); it shows when it arrives.
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [props.quota.at]);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 60_000);
    return () => clearTimeout(t);
  }, [asking]);
  const refresh = () => {
    if (asking) return;
    setAsking(true);
    // Relative: a project's own API under /p/<id>/, the first project's at the root.
    fetch('api/quota', { method: 'POST', headers: { 'content-type': 'application/json', 'x-foreman': '1' }, body: '{}' }).catch(() => setAsking(false));
  };
  const row = (label: string, w: QuotaWindow | null) => {
    if (!w) return null;
    const pct = Math.round(w.utilization * 100);
    const level = w.status === 'rejected' || pct >= 90 ? 'full' : pct >= 70 ? 'high' : '';
    const resets = w.resetsAt ? `; se renueva ${new Date(w.resetsAt).toLocaleString('es-ES', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : '';
    return (
      <div class={`sb-quota ${level}`} title={`${label}: ${pct} % del plan${resets} (dato ${ago(props.quota.at)}). Pulsa para actualizarlo.`}>
        <span>{label}</span>
        <span class="bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${label}: ${pct} %`}>
          <i style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
        </span>
        <em>{pct}%</em>
      </div>
    );
  };
  return (
    <button class={`sb-quota-box ${asking ? 'asking' : ''}`} onClick={refresh} aria-label="Uso del plan: pulsa para actualizarlo" aria-busy={asking}>
      {row('5 horas', props.quota.fiveHour)}
      {row('Semana', props.quota.sevenDay)}
      {asking && <span class="sb-quota-note">Actualizando…</span>}
    </button>
  );
}

// ── Pace: pasos/min ────────────────────────────────────────────────────────────────────────────

/** Steps per minute of everyone, minute by minute (oldest first). */
export function pace(live: Pick<Live, 'perMinute' | 'minutes'> | null | undefined): number[] {
  const n = live?.minutes ?? 30;
  const out = new Array(n).fill(0);
  for (const arr of Object.values(live?.perMinute ?? {})) arr.forEach((v, i) => (out[i] += v));
  return out;
}

/** The pace right now: the last three whole minutes, averaged (the current one is still filling). */
export const paceNow = (series: number[]) => {
  const whole = series.slice(-4, -1);
  return whole.length ? Math.round(whole.reduce((a, b) => a + b, 0) / whole.length) : 0;
};

function css(el: Element, name: string) {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

/** A token's colour (#rrggbb) with some transparency, for canvas, which reads no color-mix(). */
function alpha(hex: string, a: number) {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return m ? `rgb(${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)} / ${a})` : hex;
}

export const TOKENS_TITLE = 'Tokens por minuto de todo lo que llama a Claude (tickets, Chat, consejeros, acciones, fantasmas): los nuevos de entrada, los de salida y los que se escriben en la caché; no cuenta lo que relee de la caché. Media de los tres últimos minutos.';

/** Big counts, short: 1234 → 1,2 k. */
const short = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')} M` : n >= 10_000 ? `${Math.round(n / 1000)} k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')} k` : String(n));

/** A small line of the pace (or of the tokens), for the top bar. */
export function Pulse(props: { series: number[]; title?: string; unit?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useThemeVersion();
  const now = paceNow(props.series);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 104, h = 28;
    c.width = w * dpr;
    c.height = h * dpr;
    const x = c.getContext('2d')!;
    x.scale(dpr, dpr);
    const col = css(c, '--acc');
    const d = props.series;
    const max = Math.max(8, ...d);
    const px = (i: number) => (i * (w - 5)) / Math.max(1, d.length - 1);
    const py = (v: number) => h - 3 - (v / max) * (h - 7);
    x.beginPath();
    d.forEach((v, i) => (i ? x.lineTo(px(i), py(v)) : x.moveTo(px(i), py(v))));
    x.strokeStyle = col;
    x.lineWidth = 1.6;
    x.lineJoin = 'round';
    x.stroke();
    x.lineTo(px(d.length - 1), h);
    x.lineTo(0, h);
    x.closePath();
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, alpha(col, 0.35));
    g.addColorStop(1, alpha(col, 0));
    x.fillStyle = g;
    x.fill();
    x.beginPath();
    x.arc(px(d.length - 1), py(d[d.length - 1] ?? 0), 2.6, 0, 7);
    x.fillStyle = col;
    x.fill();
  }, [props.series.join(','), theme]);
  return (
    <div class={`pulse ${now ? '' : 'idle'}`} title={props.title ?? 'Pasos por minuto de todos los agentes: herramientas que usan y lo que cuentan mientras trabajan. Media de los tres últimos minutos.'}>
      <canvas ref={ref} aria-hidden="true" />
      <div>
        <div class="v">{short(now)}</div>
        <div class="u">{props.unit ?? 'pasos/min'}</div>
      </div>
    </div>
  );
}

// ── Top bar ────────────────────────────────────────────────────────────────────────────────────

export function TopBar(props: { title: ComponentChildren; sub?: ComponentChildren; menu: () => void; center?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <header class="topbar">
      <button class="icon-btn menu-btn" onClick={props.menu} aria-label="Menú">
        <Icon name="menu" />
      </button>
      <div class="tt">
        <b>{props.title}</b>
        {props.sub && <span>{props.sub}</span>}
      </div>
      {props.center}
      <span class="grow" />
      {props.children}
    </header>
  );
}

/** The ticket views, as a segmented control. */
export type TicketView = 'cards' | 'list' | 'lanes' | 'map';
export const TICKET_VIEWS: [TicketView, IconName, string][] = [
  ['cards', 'board', 'Tarjetas'],
  ['list', 'list', 'Lista'],
  ['lanes', 'lanes', 'Carriles'],
  ['map', 'map', 'Mapa'],
];
export function ViewSwitch(props: { value: TicketView; set: (v: TicketView) => void }) {
  return (
    <div class="seg" role="tablist" aria-label="Cómo ver los tickets">
      {TICKET_VIEWS.map(([v, icon, label]) => (
        <button role="tab" aria-selected={props.value === v} class={props.value === v ? 'on' : ''} onClick={() => props.set(v)} key={v} title={label}>
          <Icon name={icon} size={15} />
          {label}
        </button>
      ))}
    </div>
  );
}

/** The ticket view, remembered for each project in this browser. */
export function useTicketView(project: string): [TicketView, (v: TicketView) => void] {
  const key = `foreman-view-${project}`;
  const [v, setV] = useState<TicketView>(() => {
    try {
      return (localStorage.getItem(key) as TicketView) || 'cards';
    } catch {
      return 'cards';
    }
  });
  return [
    v,
    (next) => {
      setV(next);
      try {
        localStorage.setItem(key, next);
      } catch {}
    },
  ];
}

// ── Live strip ─────────────────────────────────────────────────────────────────────────────────

/** Something that depends on the person: a question or decision, a failure, a task. */
export type YouItem = { key: string; kind: 'ask' | 'fail' | 'task'; title: string; who: string; detail?: string | null; at: string; go: () => void; where?: string };

const color = (agent: string) => PEOPLE.get(agent)?.color ?? '#8c93aa';
const name = (agent: string) => PEOPLE.get(agent)?.name ?? agent;
const hms = (iso: string) => new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function useNarrow() {
  const [narrow, set] = useState(() => matchMedia('(max-width: 900px)').matches);
  useEffect(() => {
    const mq = matchMedia('(max-width: 900px)');
    const on = () => set(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** Folded or not, remembered in this browser. */
export function useDockMin(): [boolean, () => void] {
  const [min, set] = useState(() => {
    try {
      return localStorage.getItem('foreman-dock') === 'min';
    } catch {
      return false;
    }
  });
  return [
    min,
    () => {
      set(!min);
      try {
        localStorage.setItem('foreman-dock', min ? 'open' : 'min');
      } catch {}
    },
  ];
}

export function Dock(props: {
  live: Live | null | undefined;
  you: YouItem[];
  min: boolean;
  toggle: () => void;
  /** Opens the ticket a step comes from. */
  openStep: (s: LiveStep) => void;
  /** Extra for the activity's head, e.g. «12 cerrados hoy». */
  summary?: string;
  /** The live strip of the root shows the project of each step. */
  projectName?: (id: string) => string;
}) {
  const narrow = useNarrow();
  const min = props.min || narrow;
  const steps = props.live?.steps ?? [];
  const working = new Set(Object.values(props.live?.current ?? {}).map((s) => s.agent)).size;
  if (min) {
    const last = steps[0];
    const first = props.you[0];
    return (
      // Folded, the whole strip opens it (except the button that goes to what waits on you).
      <div class={`dock min ${narrow ? '' : 'openable'}`} onClick={narrow ? undefined : props.toggle} title={narrow ? undefined : 'Abrir la franja en directo'}>
        {!narrow && (
          <button class="dock-toggle" onClick={(e) => (e.stopPropagation(), props.toggle())} title="Abrir la franja en directo" aria-label="Abrir la franja en directo">
            ▲
          </button>
        )}
        <section>
          <div class="dock-ticker">
            <span class={`sb-dot ${working ? 'live' : ''}`} />
            {last ? (
              <>
                <b>{name(last.agent)}</b>
                <span>{last.summary}</span>
              </>
            ) : (
              <span>Sin actividad todavía.</span>
            )}
          </div>
        </section>
        <section>
          {first ? (
            <button class="dock-min-you" onClick={(e) => (e.stopPropagation(), first.go())}>
              <span class="sb-dot wait" />
              {props.you.length === 1 ? '1 cosa depende de ti' : `${props.you.length} cosas dependen de ti`}
            </button>
          ) : (
            <span class="lab">Nada depende de ti</span>
          )}
        </section>
      </div>
    );
  }
  return (
    <div class="dock">
      <button class="dock-toggle" onClick={props.toggle} title="Plegar la franja en directo" aria-label="Plegar la franja en directo">
        ▼
      </button>
      <section>
        <div class="lab">
          <span>Actividad · {props.live?.minutes ?? 30} min</span>
          <b>{props.summary ?? `${props.live?.today ?? 0} pasos hoy`}</b>
        </div>
        <ActivityChart live={props.live} />
      </section>
      <section>
        <div class="lab">
          <span>En directo</span>
          <b>{working ? (working === 1 ? '1 agente trabajando' : `${working} agentes trabajando`) : 'nadie trabajando'}</b>
        </div>
        <div class="feed" aria-live="polite">
          {steps.length ? (
            steps.slice(0, 9).map((s) => (
              <button class={`feed-row ${s.kind}`} key={`${s.project ?? ''}${s.id}`} onClick={() => props.openStep(s)} title={`${name(s.agent)} en ${s.ticketId ? `#${s.ticketId}` : s.where}: ${s.summary}`}>
                <time>{hms(s.at)}</time>
                <span class="ln">
                  <span class="who">
                    <i style={{ background: color(s.agent) }} />
                    {name(s.agent)}
                  </span>
                  <span class="x">{s.summary}</span>
                  <span class="tk">
                    {props.projectName && s.project ? `${props.projectName(s.project)} ` : ''}
                    {s.ticketId ? `#${s.ticketId}` : s.where}
                  </span>
                </span>
              </button>
            ))
          ) : (
            <p class="act-empty">Aquí sale cada paso de los agentes en cuanto lo dan.</p>
          )}
        </div>
      </section>
      <section class="you">
        <div class="lab">
          <span>Depende de ti</span>
          <b style={props.you.length ? { color: 'var(--wait)' } : undefined}>{props.you.length || ''}</b>
        </div>
        <YouList items={props.you} />
      </section>
    </div>
  );
}

function YouList(props: { items: YouItem[] }) {
  if (!props.items.length) return <p class="you-none">Nada depende de ti ahora. Cuando un agente te pregunte algo o algo falle, sale aquí.</p>;
  const [first, ...rest] = props.items;
  const shown = rest.slice(0, 2);
  return (
    <div class="you-list">
      {first.kind === 'ask' ? (
        <button class="you-ask" onClick={first.go}>
          <span class="k">
            {name(first.who)} · {ago(first.at)}
            {first.where ? ` · ${first.where}` : ''}
          </span>
          <b>{first.title}</b>
          {first.detail && <span class="q">{first.detail}</span>}
        </button>
      ) : (
        <YouRow item={first} />
      )}
      {shown.map((i) => (
        <YouRow item={i} key={i.key} />
      ))}
      {rest.length > shown.length && <span class="you-more">y {rest.length - shown.length} más</span>}
    </div>
  );
}

function YouRow(props: { item: YouItem }) {
  const i = props.item;
  return (
    <button class={`you-row ${i.kind === 'fail' ? 'bad' : ''}`} onClick={i.go} title={i.title}>
      <span class={`st ${i.kind === 'fail' ? 'bad' : 'wait'}`}>{i.kind === 'fail' ? 'Falló' : i.kind === 'task' ? 'Tarea' : 'Te espera'}</span>
      <span class="t">{i.title}</span>
      <small>{i.where ?? ago(i.at)}</small>
    </button>
  );
}

/** The activity of the last minutes, stacked by agent. */
function ActivityChart(props: { live: Live | null | undefined }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const theme = useThemeVersion();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const per = props.live?.perMinute ?? {};
  // The busiest at the bottom, so the shape reads steadier.
  const agents = useMemo(
    () =>
      Object.keys(per)
        .map((a) => [a, per[a].reduce((x, y) => x + y, 0)] as const)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([a]) => a),
    [JSON.stringify(per)],
  );
  useLayoutEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c || !size.w || !size.h) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const x = c.getContext('2d')!;
    x.scale(dpr, dpr);
    const { w, h } = size;
    const n = props.live?.minutes ?? 30;
    const totals = new Array(n).fill(0);
    for (const a of agents) per[a].forEach((v, i) => (totals[i] += v));
    const max = Math.max(10, ...totals) * 1.1;
    const bottom = h - 14;
    x.strokeStyle = css(c, '--line');
    x.lineWidth = 1;
    for (let g = 1; g < 4; g++) {
      x.beginPath();
      x.moveTo(0, Math.round((g * bottom) / 4) + 0.5);
      x.lineTo(w, Math.round((g * bottom) / 4) + 0.5);
      x.stroke();
    }
    const px = (i: number) => (i * w) / Math.max(1, n - 1);
    const py = (v: number) => bottom - (v / max) * (bottom - 4);
    let acc = new Array(n).fill(0);
    for (const a of agents) {
      const top = per[a].map((v, i) => acc[i] + v);
      x.beginPath();
      top.forEach((v, i) => (i ? x.lineTo(px(i), py(v)) : x.moveTo(px(i), py(v))));
      for (let i = n - 1; i >= 0; i--) x.lineTo(px(i), py(acc[i]));
      x.closePath();
      x.globalAlpha = 0.82;
      x.fillStyle = color(a);
      x.fill();
      x.globalAlpha = 1;
      acc = top;
    }
    x.fillStyle = css(c, '--faint');
    x.font = `10px ${css(c, '--data') || 'monospace'}`;
    x.textBaseline = 'bottom';
    x.textAlign = 'left';
    x.fillText(`−${n} min`, 0, h);
    x.textAlign = 'right';
    x.fillText('ahora', w, h);
  }, [size.w, size.h, JSON.stringify(per), theme]);
  const recent = agents
    .map((a) => [a, per[a].slice(-6, -1).reduce((x, y) => x + y, 0)] as const)
    .filter(([, n]) => n > 0)
    .slice(0, 3);
  return (
    <>
      <div class="act-chart" ref={box}>
        {agents.length ? <canvas ref={ref} aria-label="Pasos por minuto de cada agente en la última media hora" role="img" /> : <p class="act-empty">Sin actividad en la última media hora.</p>}
      </div>
      {!!recent.length && (
        <div class="act-legend" title="Pasos en los últimos cinco minutos">
          {recent.map(([a, n]) => (
            <span key={a}>
              <i style={{ background: color(a) }} />
              <b>{n}</b> {name(a)}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

// ── Command palette ────────────────────────────────────────────────────────────────────────────

export type PaletteItem = { label: string; hint?: string; icon?: IconName; run: () => void };

/** Ctrl K (or ⌘K): go anywhere, or do the main actions, by typing. */
export function usePaletteKey(open: () => void) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function Palette(props: { items: PaletteItem[]; close: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const shown = props.items.filter((it) => words.every((w) => fold(`${it.label} ${it.hint ?? ''}`).includes(w))).slice(0, 40);
  const pick = (it: PaletteItem | undefined) => {
    if (!it) return;
    props.close();
    it.run();
  };
  return (
    <div class="pal-back" onClick={(e) => e.target === e.currentTarget && props.close()}>
      <div class="pal" role="dialog" aria-label="Buscar o ir a…">
        <input
          ref={input}
          value={q}
          placeholder="Ir a una vista, un proyecto o hacer algo…"
          aria-label="Buscar"
          onInput={(e) => (setQ(e.currentTarget.value), setI(0))}
          onKeyDown={(e) => {
            if (e.key === 'Escape') props.close();
            else if (e.key === 'ArrowDown') (e.preventDefault(), setI(Math.min(i + 1, shown.length - 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setI(Math.max(i - 1, 0)));
            else if (e.key === 'Enter') pick(shown[i]);
          }}
        />
        {shown.length ? (
          <ul>
            {shown.map((it, n) => (
              <li key={`${it.label}${it.hint ?? ''}`}>
                <button class={n === i ? 'on' : ''} onMouseEnter={() => setI(n)} onClick={() => pick(it)}>
                  {it.icon && <Icon name={it.icon} />}
                  {it.label}
                  {it.hint && <small>{it.hint}</small>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p class="none">Nada con «{q}».</p>
        )}
      </div>
    </div>
  );
}
