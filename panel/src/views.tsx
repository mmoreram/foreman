import { useEffect, useState } from 'preact/hooks';
import { api, Chip, ago, columnOf, PEOPLE, url, type Column, type LiveStep, type State, type Ticket } from './shared.tsx';
import { WhyLine, whyStopped } from './insights.tsx';

/**
 * The four ways to see the tickets of a project (specs/panel.md): Tarjetas (the board's columns),
 * Lista (grouped rows), Carriles (each agent's runs over the last hours) and Mapa (who asked for
 * what, and what waits on what). All read the same state.
 */

const name = (id: string) => PEOPLE.get(id)?.name ?? id;
const color = (id: string) => PEOPLE.get(id)?.color ?? '#8c93aa';

/** mm:ss, or h:mm:ss past the hour. */
export function elapsed(from: string) {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(from)) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Re-renders every second while something runs, for the clocks. */
export function useSeconds(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

type Ctx = { state: State; tickets: Ticket[]; selected: number | null; open: (id: number) => void };

const runningOf = (state: State) => new Map(state.running.map((r) => [r.ticketId, r]));
const stepOf = (state: State, id: number): LiveStep | undefined => state.live?.current?.[id];

// ── Tarjetas ───────────────────────────────────────────────────────────────────────────────────

/** A ticket on the board: what, for whom, and — while it runs — the step it is on. */
export function TicketCard(props: {
  t: Ticket;
  selected: boolean;
  running: { startedAt: string } | null;
  open: (id: number) => void;
  showStatus?: boolean;
  why?: ReturnType<typeof whyStopped>;
  question?: { messageId: number; images: number };
  step?: LiveStep;
  /** The project's context limits: the bar along the card's bottom edge. */
  limits?: State['limits'];
}) {
  const { t, running } = props;
  const col = columnOf(t, !!running);
  const failed = t.status === 'done' && t.outcome === 'failed';
  const cls = running ? 'run' : col === 'waiting' ? 'wait' : col === 'blocked' ? 'blk' : failed ? 'bad' : '';
  const thumb = t.status === 'waiting' && props.question?.images ? url(`/api/messages/${props.question.messageId}/images/0`) : null;
  const status = props.showStatus
    ? running
      ? <span class="st run">En marcha</span>
      : col === 'waiting'
        ? <span class="st wait">Te espera</span>
        : col === 'blocked'
          ? <span class="st">Bloqueado</span>
          : failed
            ? <span class="st bad">Falló</span>
            : t.status === 'done'
              ? <span class="st ok">Hecho</span>
              : <span class="st">Por hacer</span>
    : col === 'waiting'
      ? <span class="st wait">Te espera</span>
      : failed
        ? <span class="st bad">Falló</span>
        : null;
  return (
    <button class={`card ${cls} ${props.selected ? 'selected' : ''} prio-${t.priority}`} onClick={() => props.open(t.id)}>
      <div class="card-top">
        <span class="id">#{t.id}</span>
        {t.from !== t.owner && <span class="from">{t.from === 'human' ? 'tuyo' : `de ${name(t.from)}`}</span>}
        {status}
      </div>
      <div class="card-title">{t.title}</div>
      {thumb && (
        <div class="card-thumb">
          <img src={thumb} alt="" loading="lazy" />
          {props.question!.images > 1 && <span class="gallery-n">{props.question!.images} imágenes</span>}
        </div>
      )}
      <div class="card-foot">
        <Chip id={t.owner} />
        <span class="when">{running ? elapsed(running.startedAt) : ago(t.updatedAt)}</span>
      </div>
      {running && props.step && (
        <div class={`card-step ${props.step.kind}`} title={props.step.summary}>
          <span key={props.step.id}>{props.step.summary}</span>
        </div>
      )}
      {!running && <WhyLine reason={props.why ?? null} />}
      <div class="tags">
        {!running && t.wake && <span class="badge">en cola</span>}
        {([['espera a', t.waitFor ?? []], ['espera especificación de', t.specWait ?? []]] as const).map(([what, ids]) =>
          t.status !== 'done' && ids.length ? (
          <span class="badge" key={what}>
            {what}{' '}
            {ids.map((id, i) => (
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
          </span>
          ) : null,
        )}
        {t.reassigns > 0 && <span class="badge">reasignado ×{t.reassigns}</span>}
        {t.outcome === 'cancelled' && <span class="badge">cancelado</span>}
        {t.parentId && (
          <span class="badge">
            de <span class="ref">#{t.parentId}</span>
          </span>
        )}
        {t.schedule && (
          <span class="badge" title={t.schedule.rule}>
            ⟳ programado
          </span>
        )}
        {(t.loopTurn || t.fromLoop) && <span class="badge by-loop">loop</span>}
      </div>
      {t.status !== 'done' && <ContextEdge tokens={t.context ?? null} limits={props.limits} />}
    </button>
  );
}

/**
 * How full a ticket's conversation is, as a thin bar along the card's bottom edge (out of
 * limits.contextTokens): amber from where its next run starts afresh, red from where it compacts.
 */
function ContextEdge(props: { tokens: number | null; limits?: State['limits'] }) {
  const max = props.limits?.contextTokens;
  if (!max) return null;
  // Never run (or starting afresh): the empty track, so every open card has its bar.
  if (props.tokens == null)
    return (
      <span class="card-ctx" role="meter" aria-label="Contexto del ticket" aria-valuemin={0} aria-valuemax={100} aria-valuenow={0} title="Contexto: todavía ninguno; su próxima ejecución empieza de cero">
        <i />
      </span>
    );
  const pct = Math.min(100, Math.round((props.tokens / max) * 100));
  const fresh = props.limits?.freshAtTokens;
  const compact = props.limits?.compactAtTokens;
  const tone = compact && props.tokens >= compact ? 'over' : fresh && props.tokens >= fresh ? 'near' : '';
  const k = (n: number) => `${Math.round(n / 1000)}k`;
  return (
    <span
      class={`card-ctx ${tone}`}
      role="meter"
      aria-label="Contexto del ticket"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      title={`Contexto: ${k(props.tokens)} de ${k(max)} tokens (${pct} %)${tone === 'over' ? ' · se compacta' : tone === 'near' ? ' · la próxima vez empieza de cero' : ''}`}
    >
      <i />
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

const CARD_COLUMNS: { col: Column; label: string; empty: string }[] = [
  { col: 'backlog', label: 'Por hacer', empty: 'Nada en cola.' },
  { col: 'doing', label: 'En marcha', empty: 'Nadie trabajando.' },
  { col: 'blocked', label: 'Bloqueado', empty: 'Nada bloqueado.' },
  { col: 'waiting', label: 'Te espera', empty: 'Nada te espera.' },
  { col: 'done', label: 'Hecho', empty: 'Nada cerrado todavía.' },
];

export function CardsView(props: Ctx) {
  const { state } = props;
  const running = runningOf(state);
  return (
    <div class="kan">
      {CARD_COLUMNS.map(({ col, label, empty }) => {
        const tickets = props.tickets.filter((t) => columnOf(t, running.has(t.id)) === col);
        return (
          <section class={`kcol kcol-${col}`} key={col}>
            <div class="kcol-head">
              <span class="lab">
                {label} <b>{tickets.length}</b>
              </span>
              {col === 'done' && tickets.length > 0 && (
                <button
                  class="archive-all"
                  title="Saca del tablero todos los tickets cerrados. Siguen en el Histórico."
                  onClick={() => confirm(`¿Archivar los ${tickets.length} tickets cerrados? Salen del tablero y siguen en el Histórico.`) && api('/api/archive', {})}
                >
                  Archivar
                </button>
              )}
            </div>
            {!tickets.length ? (
              <p class="kcol-empty">{empty}</p>
            ) : col === 'done' ? (
              <div class="donel">
                {tickets.slice(0, 12).map((t) => (
                  <button key={t.id} class={t.outcome === 'failed' ? 'failed' : ''} onClick={() => props.open(t.id)} title={t.title}>
                    <span class="id">#{t.id}</span>
                    <span class="t">{t.title}</span>
                  </button>
                ))}
                {tickets.length > 12 && (
                  <p class="more">
                    y {tickets.length - 12} más · <a href="#/history">Histórico</a>
                  </p>
                )}
              </div>
            ) : (
              tickets.map((t) => (
                <TicketCard
                  key={t.id}
                  t={t}
                  selected={props.selected === t.id}
                  running={running.get(t.id) ?? null}
                  open={props.open}
                  why={whyStopped(t, state)}
                  question={state.questions[t.id]}
                  step={stepOf(state, t.id)}
                  limits={state.limits}
                />
              ))
            )}
          </section>
        );
      })}
    </div>
  );
}

// ── Lista ──────────────────────────────────────────────────────────────────────────────────────

export function ListView(props: Ctx) {
  const { state } = props;
  const running = runningOf(state);
  const groups: { key: string; label: string; cls?: string; tickets: Ticket[] }[] = [
    { key: 'waiting', label: 'Te espera', cls: 'waiting', tickets: [] },
    { key: 'doing', label: 'En marcha', tickets: [] },
    { key: 'queue', label: 'En cola', tickets: [] },
    { key: 'done', label: 'Hecho', tickets: [] },
  ];
  for (const t of props.tickets) {
    const col = columnOf(t, running.has(t.id));
    groups[col === 'waiting' ? 0 : col === 'doing' ? 1 : col === 'done' ? 3 : 2].tickets.push(t);
  }
  groups[3].tickets = groups[3].tickets.slice(0, 20);
  if (!props.tickets.length) return <Empty title="No hay tickets" text="Abre uno con «Nuevo ticket» o pídeselo al Chat." />;
  return (
    <table class="tlist">
      <thead>
        <tr>
          <th>Estado</th>
          <th>#</th>
          <th>Ticket</th>
          <th>Agente</th>
          <th>De</th>
          <th style={{ textAlign: 'right' }}>Tiempo</th>
        </tr>
      </thead>
      <tbody>
        {groups
          .filter((g) => g.tickets.length)
          .map((g) => [
            <tr class={`g ${g.cls ?? ''}`} key={g.key}>
              <td colSpan={6}>
                {g.label} · {g.tickets.length}
              </td>
            </tr>,
            ...g.tickets.map((t) => {
              const run = running.get(t.id);
              const col = columnOf(t, !!run);
              const step = run ? stepOf(state, t.id) : undefined;
              const why = !run ? whyStopped(t, state) : null;
              return (
                <tr key={t.id} class={`${run ? 'run' : ''} ${props.selected === t.id ? 'selected' : ''}`} onClick={() => props.open(t.id)}>
                  <td>
                    {run ? (
                      <span class="st run">En marcha</span>
                    ) : col === 'waiting' ? (
                      <span class="st wait">Te espera</span>
                    ) : col === 'blocked' ? (
                      <span class="st">Bloqueado</span>
                    ) : t.status === 'done' ? (
                      <span class={`st ${t.outcome === 'failed' ? 'bad' : 'ok'}`}>{t.outcome === 'failed' ? 'Falló' : t.outcome === 'cancelled' ? 'Cancelado' : 'Hecho'}</span>
                    ) : (
                      <span class="st">Por hacer</span>
                    )}
                  </td>
                  <td class="n">#{t.id}</td>
                  <td class="t">
                    {t.title}
                    {step ? <small>▸ {step.summary}</small> : why && t.status !== 'done' ? <small>{why.text}</small> : null}
                  </td>
                  <td>
                    <Chip id={t.owner} />
                  </td>
                  <td>
                    <Chip id={t.from} />
                  </td>
                  <td class="tm">{run ? elapsed(run.startedAt) : ago(t.updatedAt)}</td>
                </tr>
              );
            }),
          ])}
      </tbody>
    </table>
  );
}

function Empty(props: { title: string; text: string }) {
  return (
    <div class="view-empty">
      <b>{props.title}</b>
      {props.text}
    </div>
  );
}

// ── Carriles ───────────────────────────────────────────────────────────────────────────────────

const HOURS = 6;

export function LanesView(props: Ctx) {
  const { state } = props;
  const runs = state.live?.runs ?? [];
  const now = Date.now();
  const from = now - HOURS * 3600_000;
  const pos = (iso: string) => Math.max(0, Math.min(100, ((Date.parse(iso) - from) / (now - from)) * 100));
  const agents = state.agents.map((a) => a.id).filter((id) => runs.some((r) => r.agent === id));
  if (!state.live) return <Empty title="Carriles" text="Esta vista llega al reiniciar Foreman." />;
  if (!agents.length) return <Empty title="Nadie ha trabajado en las últimas 6 horas" text="Cuando un agente coja un ticket, su ejecución sale aquí, en su carril." />;
  const ticks: number[] = [];
  const firstHour = new Date(from);
  firstHour.setMinutes(0, 0, 0);
  for (let t = firstHour.getTime() + 3600_000; t < now - 20 * 60_000; t += 3600_000) ticks.push(t);
  return (
    <div class="lanes">
      {agents.map((a) => {
        const mine = runs.filter((r) => r.agent === a);
        const live = mine.find((r) => !r.endedAt);
        return [
          <div class="who" key={`w${a}`}>
            <span class={`sb-dot ${live ? 'live' : ''}`} style={live ? undefined : { background: color(a), opacity: 0.7 }} />
            <span>
              <b>{name(a)}</b>
              <small>{live ? `#${live.ticketId} · ${elapsed(live.startedAt)}` : `${mine.length} ${mine.length === 1 ? 'ejecución' : 'ejecuciones'}`}</small>
            </span>
          </div>,
          <div class="trk" key={`t${a}`}>
            {ticks.map((t) => (
              <span class="grid" style={{ left: `${((t - from) / (now - from)) * 100}%` }} key={t} />
            ))}
            {mine.map((r) => {
              const left = pos(r.startedAt);
              const right = r.endedAt ? pos(r.endedAt) : 100;
              const failed = r.status === 'error' || r.status === 'timeout';
              return (
                <button
                  key={r.id}
                  class={`bar ${r.endedAt ? '' : 'run'} ${failed ? 'failed' : ''}`}
                  style={{ left: `${left}%`, width: `${Math.max(0.6, right - left)}%`, '--c': color(a) } as any}
                  title={`#${r.ticketId} ${r.title} · ${new Date(r.startedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}${r.endedAt ? ` → ${new Date(r.endedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}` : ' → ahora'}${failed ? ' · falló' : ''}`}
                  onClick={() => props.open(r.ticketId)}
                >
                  #{r.ticketId} {r.title}
                </button>
              );
            })}
            <span class="now" />
          </div>,
        ];
      })}
      <div class="ax">
        {ticks.map((t) => (
          <span style={{ left: `${((t - from) / (now - from)) * 100}%` }} key={t}>
            {new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}
          </span>
        ))}
        <span style={{ left: '100%' }}>ahora</span>
      </div>
    </div>
  );
}

// ── Mapa ───────────────────────────────────────────────────────────────────────────────────────

const ROW = 64;
const NODE_H = 50;

/**
 * Who asked for what, and what waits on what: those who opened tickets on the left, the open
 * tickets in the middle (subtickets under their parent), and the tickets others wait on linked
 * with a dashed line. Closed tickets stay out.
 */
export function MapView(props: Ctx) {
  const { state } = props;
  const running = runningOf(state);
  const open = props.tickets.filter((t) => t.status !== 'done');
  if (!open.length) return <Empty title="No hay tickets abiertos" text="El mapa enseña quién ha pedido qué a quién, y qué espera a qué, mientras haya trabajo abierto." />;
  // Parents before their children, then by column.
  const order: Column[] = ['waiting', 'doing', 'blocked', 'backlog'];
  const byCol = (t: Ticket) => order.indexOf(columnOf(t, running.has(t.id)));
  const roots = open.filter((t) => !t.parentId || !open.some((p) => p.id === t.parentId)).sort((a, b) => byCol(a) - byCol(b) || a.id - b.id);
  const rows: { t: Ticket; depth: number }[] = [];
  const walk = (t: Ticket, depth: number) => {
    rows.push({ t, depth });
    open.filter((c) => c.parentId === t.id).sort((a, b) => a.id - b.id).forEach((c) => walk(c, depth + 1));
  };
  roots.forEach((t) => walk(t, 0));
  const sources = [...new Set(rows.map((r) => r.t.from))];
  const height = Math.max(rows.length, sources.length) * ROW + 40;
  const W = 1100;
  const SRC_X = 10, SRC_W = 190, T_X = 300, T_W = 420;
  const yOf = (i: number, n: number) => 40 + (i * (height - 40)) / n + ((height - 40) / n - NODE_H) / 2;
  const srcY = new Map(sources.map((s, i) => [s, yOf(i, sources.length)]));
  const rowY = new Map(rows.map((r, i) => [r.t.id, 40 + i * ROW + (ROW - NODE_H) / 2]));
  const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1} C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return (
    <svg class="tmap" viewBox={`0 0 ${W} ${height}`} style={{ maxWidth: `${W}px` }} role="img" aria-label="Quién abrió cada ticket y qué espera a qué">
      <defs>
        <marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path class="ah" d="M0 0L8 4L0 8z" />
        </marker>
        <marker id="ahl" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path class="ah live" d="M0 0L8 4L0 8z" />
        </marker>
      </defs>
      <text class="h" x={SRC_X} y="18">
        LO PIDE
      </text>
      <text class="h" x={T_X} y="18">
        TICKET ABIERTO
      </text>
      <text class="h" x={T_X + T_W + 60} y="18">
        ESPERA A
      </text>
      {rows.map(({ t, depth }) => {
        const y = rowY.get(t.id)! + NODE_H / 2;
        const live = running.has(t.id);
        if (depth > 0 && t.parentId && rowY.has(t.parentId)) {
          const py = rowY.get(t.parentId)! + NODE_H;
          const x = T_X + (depth - 1) * 18 + 10;
          return <path key={`e${t.id}`} class="ed child" d={`M${x} ${py} V${y} H${T_X + depth * 18}`} marker-end="url(#ah)" />;
        }
        return <path key={`e${t.id}`} class={`ed ${live ? 'live' : ''}`} d={curve(SRC_X + SRC_W, srcY.get(t.from)! + NODE_H / 2, T_X, y)} marker-end={`url(#${live ? 'ahl' : 'ah'})`} />;
      })}
      {rows.flatMap(({ t, depth }) =>
        (t.waitFor ?? [])
          .filter((id) => rowY.has(id))
          .map((id, k) => {
            const y1 = rowY.get(t.id)! + NODE_H / 2;
            const y2 = rowY.get(id)! + NODE_H / 2;
            const x = T_X + depth * 18 + T_W + 28 + k * 14;
            return <path key={`d${t.id}-${id}`} class="ed dep" d={`M${T_X + depth * 18 + T_W} ${y1} H${x} V${y2} H${T_X + rows.find((r) => r.t.id === id)!.depth * 18 + T_W + 6}`} marker-end="url(#ah)" />;
          }),
      )}
      {sources.map((s) => (
        <g key={s}>
          <rect class="src" x={SRC_X} y={srcY.get(s)} width={SRC_W} height={NODE_H} rx="12" />
          <circle cx={SRC_X + 18} cy={srcY.get(s)! + NODE_H / 2} r="4" style={{ fill: color(s) }} />
          <text x={SRC_X + 30} y={srcY.get(s)! + 22}>
            {clip(name(s), 20)}
          </text>
          <text class="s" x={SRC_X + 30} y={srcY.get(s)! + 38}>
            pide {rows.filter((r) => r.t.from === s).length}
          </text>
        </g>
      ))}
      {rows.map(({ t, depth }) => {
        const col = columnOf(t, running.has(t.id));
        const run = running.get(t.id);
        const y = rowY.get(t.id)!;
        const x = T_X + depth * 18;
        const w = T_W - depth * 18;
        const label = run ? `en marcha · ${elapsed(run.startedAt)}` : col === 'waiting' ? 'te espera' : col === 'blocked' ? (t.waitFor?.length ? `espera a #${t.waitFor.join(', #')}` : t.specWait?.length ? `espera especificación de #${t.specWait.join(', #')}` : t.awaiting === 'spec' ? 'espera especificación' : 'bloqueado') : 'por hacer';
        return (
          <g class="node" key={t.id} onClick={() => props.open(t.id)} role="link" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && props.open(t.id)}>
            <title>{`#${t.id} ${t.title}`}</title>
            <rect class={`nb ${run ? 'run' : col}`} x={x} y={y} width={w} height={NODE_H} rx="10" />
            <circle cx={x + 16} cy={y + NODE_H / 2} r="4" style={{ fill: color(t.owner) }} />
            <text x={x + 28} y={y + 21}>
              {clip(`#${t.id} ${t.title}`, Math.floor(w / 7.4))}
            </text>
            <text class="s" x={x + 28} y={y + 38}>
              {clip(`${name(t.owner)} · ${label}`, Math.floor(w / 7))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
