import { useEffect, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import {
  ago,
  api,
  Chip,
  clock,
  duration,
  PEOPLE,
  plain,
  STATUS_LABEL,
  type Alert,
  type ConversationItem,
  type Detail,
  type RunDigest,
  type State,
  type Ticket,
} from './shared.tsx';

// Views that explain what is going on inside the bus, rather than act on it.

const name = (id: string) => PEOPLE.get(id)?.name ?? id;
const PRIORITY_ORDER = { alta: 0, normal: 1, baja: 2 };

// ── Why a ticket isn't moving ───────────────────────────────────────────

export type Reason = { tone: 'run' | 'wait' | 'you' | 'block'; text: string };

/** Mirrors Bus.runnable(): what the dispatcher will pick up, in the order it will. */
function queue(state: State): Ticket[] {
  return state.tickets
    .filter((t) => t.status === 'backlog' || (t.status === 'doing' && t.wake))
    .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.updatedAt.localeCompare(b.updatedAt));
}

/** In one line: what an open ticket is doing or waiting on right now. */
export function whyStopped(t: Ticket, state: State): Reason | null {
  if (t.status === 'done') return null;
  const run = state.running.find((r) => r.ticketId === t.id);
  if (run) return { tone: 'run', text: `${name(run.agent)} trabaja en él desde hace ${duration(run.startedAt, null)}` };
  if (t.status === 'waiting') {
    const q = state.questions[t.id];
    return { tone: 'you', text: `Te espera ${ago(q?.at ?? t.updatedAt)}${q ? `: «${plain(q.text)}»` : ''}` };
  }
  if (t.awaiting === 'children') {
    const open = state.tickets.filter((c) => c.parentId === t.id && c.status !== 'done');
    const list = open.map((c) => `#${c.id} (${name(c.owner)}, ${STATUS_LABEL[c.status].toLowerCase()})`).join(', ');
    return { tone: 'wait', text: `Espera a ${open.length === 1 ? 'su subticket' : `${open.length} subtickets`}: ${list}` };
  }
  if (t.awaiting === 'timer' && t.wakeAt && !t.wake)
    return { tone: 'wait', text: `Vuelve a mirar a las ${new Date(t.wakeAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}${t.checkBack ? `: ${t.checkBack}` : ''}` };
  if (t.awaiting === 'machine' && t.status === 'doing' && !t.wake) return { tone: 'run', text: 'Ejecutando en su máquina el comando que aprobaste: sigue cuando acabe' };
  if (t.awaiting === 'permission' && t.status === 'doing' && !t.wake) return { tone: 'you', text: 'Espera a que le des un permiso: lo tienes en los avisos, con «Conceder» y «Denegar»' };
  if (t.awaiting === 'task' && t.status === 'doing' && !t.wake) return { tone: 'you', text: 'Espera a que hagas una tarea suya: la tienes en Mis tareas' };
  if (t.awaiting === 'requester') return { tone: 'wait', text: `Espera a que ${name(t.from)} responda una pregunta` };
  // Working in parallel: waiting only for another ticket's specification, or its answer.
  if (t.specWait?.length || t.awaiting === 'spec') {
    const of = t.specWait?.length ? t.specWait : (state.specAsked?.[t.id] ?? []);
    return { tone: 'wait', text: of.length ? `Esperando especificación de ${of.map((id) => `#${id}`).join(', ')}` : 'Esperando una especificación' };
  }
  if (t.waitFor?.length) {
    const list = t.waitFor
      .map((id) => {
        const w = state.tickets.find((x) => x.id === id);
        return w ? `#${id} (${name(w.owner)}, ${STATUS_LABEL[w.status].toLowerCase()})` : `#${id}`;
      })
      .join(', ');
    return { tone: 'wait', text: `${t.status === 'backlog' ? 'No empieza hasta que se cierren' : 'Espera a que se cierren'} ${list}` };
  }
  const queued = queue(state);
  const pos = queued.findIndex((q) => q.id === t.id);
  if (pos < 0) return { tone: 'wait', text: 'Nadie lo tiene en marcha ni en cola' };
  if (state.blocked) return { tone: 'block', text: `En cola, pero ahora no empieza nada: ${state.blocked}` };
  const slots = (id: string) => (state.agents.find((a) => a.id === id)?.parallel ? Infinity : 1);
  const mine = state.running.filter((r) => r.agent === t.owner);
  if (mine.length >= slots(t.owner))
    return {
      tone: 'wait',
      text: mine.length === 1 ? `En cola: ${name(t.owner)} está con #${mine[0].ticketId}` : `En cola: ${name(t.owner)} ya está con ${mine.map((r) => `#${r.ticketId}`).join(', ')}`,
    };
  if (state.running.length >= state.limits.maxConcurrentRuns) {
    const r = state.running[0];
    const text =
      state.limits.maxConcurrentRuns === 1
        ? `En cola: hay 1 tarea a la vez y ahora trabaja ${name(r.agent)} en #${r.ticketId}`
        : `En cola: ya hay ${state.limits.maxConcurrentRuns} tareas en marcha`;
    return { tone: 'wait', text };
  }
  const ahead = queued.slice(0, pos).filter((q) => state.running.filter((r) => r.agent === q.owner).length < slots(q.owner)).length;
  return { tone: 'wait', text: ahead ? `En cola: ${ahead} por delante` : 'Empieza en unos segundos' };
}

export function WhyLine(props: { reason: Reason | null; long?: boolean }) {
  if (!props.reason) return null;
  return (
    <div class={`why tone-${props.reason.tone} ${props.long ? 'long' : ''}`} title={props.reason.text}>
      {props.reason.text}
    </div>
  );
}

// ── What a run did ──────────────────────────────────────────────────────

const base = (p: string) => p.split('/').pop() ?? p;

/** One line saying what a run did: files read and edited, commands, what it did on the bus. */
export function DigestLine(props: { digest: RunDigest | null }) {
  const d = props.digest;
  if (!d) return null;
  const parts: any[] = [];
  if (d.read.length) parts.push(<span title={d.read.join('\n')}>leyó {d.read.length} {d.read.length === 1 ? 'fichero' : 'ficheros'}</span>);
  if (d.edited.length)
    parts.push(
      <span title={d.edited.join('\n')}>
        editó {d.edited.slice(0, 3).map((f, k) => (
          <>
            {k ? ', ' : ''}
            <code>{base(f)}</code>
          </>
        ))}
        {d.edited.length > 3 && ` y ${d.edited.length - 3} más`}
      </span>,
    );
  if (d.commands) parts.push(<span>{d.commands} {d.commands === 1 ? 'comando' : 'comandos'}{d.tests ? ` (${d.tests} de tests)` : ''}</span>);
  if (d.searches) parts.push(<span>{d.searches} búsquedas</span>);
  if (d.web) parts.push(<span>{d.web} consultas web</span>);
  if (d.toolErrors) parts.push(<span class="warn">{d.toolErrors} herramientas fallaron</span>);
  if (d.compacted) parts.push(<span>compactó el contexto</span>);
  for (const b of d.bus) parts.push(<strong>{b}</strong>);
  if (!parts.length) return <span class="digest meta">No hizo nada visible.</span>;
  return (
    <span class="digest">
      {parts.map((p, k) => (
        <>
          {k ? ' · ' : ''}
          {p}
        </>
      ))}
    </span>
  );
}

// ── Today and alerts, on top of the board ───────────────────────────────

export function DaySummaryBar(props: { state: State; agent: string; setAgent: (id: string) => void }) {
  const d = props.state.today;
  const runs = Object.entries(d.runs).sort((a, b) => b[1] - a[1]);
  const stat = (n: number, label: string, cls = '') => (
    <span class={`stat ${n && cls ? cls : ''}`}>
      <strong>{n}</strong> {label}
    </span>
  );
  return (
    <div class="today">
      <span class="today-label">Hoy</span>
      {stat(d.opened, d.opened === 1 ? 'abierto' : 'abiertos')}
      {stat(d.closed, d.closed === 1 ? 'cerrado' : 'cerrados')}
      {stat(d.failed, d.failed === 1 ? 'fallido' : 'fallidos', 'warn')}
      {d.cancelled > 0 && stat(d.cancelled, d.cancelled === 1 ? 'cancelado' : 'cancelados')}
      {stat(d.waitingYou, 'esperándote', 'wait')}
      {stat(d.cut, d.cut === 1 ? 'ejecución cortada' : 'ejecuciones cortadas', 'warn')}
      {d.errors > 0 && stat(d.errors, d.errors === 1 ? 'ejecución con error' : 'ejecuciones con error', 'warn')}
      {runs.length > 0 && (
        <span class="today-runs">
          Ejecuciones:{' '}
          {runs.map(([agent, n]) => (
            <button
              class={`link ${props.agent === agent ? 'active' : ''}`}
              onClick={() => props.setAgent(props.agent === agent ? '' : agent)}
              title={props.agent === agent ? 'Quitar el filtro' : `Ver solo los tickets de ${name(agent)}`}
              key={agent}
            >
              <Chip id={agent} /> {n}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

export function AlertList(props: { alerts: Alert[]; open: (id: number) => void }) {
  // Hidden at once on «Descartar»; the server keeps it hidden while it says the same.
  const [gone, setGone] = useState<string[]>([]);
  const alerts = props.alerts.filter((a) => !a.key || !gone.includes(a.key));
  if (!alerts.length) return null;
  const dismiss = (key: string) => (setGone((g) => [...g, key]), api('/api/alerts/dismiss', { key }).catch(() => setGone((g) => g.filter((k) => k !== key))));
  const warn = alerts.filter((a) => a.level === 'warn').length;
  return (
    <details class="alerts" open={warn > 0}>
      <summary>
        ⚠ {alerts.length} {alerts.length === 1 ? 'cosa' : 'cosas'} que revisar
      </summary>
      <ul>
        {alerts.map((a, k) => (
          <li class={a.level} key={k}>
            <Markdown text={a.text} />
            <span class="alert-links">
              {a.ticketIds.slice(0, 6).map((id) => (
                <button class="link" onClick={() => props.open(id)} key={id}>
                  <span class="ref">#{id}</span>
                </button>
              ))}
              {a.key && (
                <button class="link alert-dismiss" onClick={() => dismiss(a.key!)} title="No volver a mostrarlo mientras diga lo mismo de los mismos tickets">
                  Descartar
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ── The chain a ticket belongs to ───────────────────────────────────────

/** The whole tree from the ticket that started it, with the current one marked. */
export function TicketTree(props: { ticket: Ticket; tickets: Ticket[]; link: (id: number) => string }) {
  const byId = new Map(props.tickets.map((t) => [t.id, t]));
  byId.set(props.ticket.id, props.ticket);
  const all = [...byId.values()];
  let root = props.ticket;
  while (root.parentId && byId.has(root.parentId)) root = byId.get(root.parentId)!;
  const kids = (id: number) => all.filter((t) => t.parentId === id).sort((a, b) => a.id - b.id);
  if (root.id === props.ticket.id && !kids(root.id).length) return null;

  const node = (t: Ticket) => (
    <li key={t.id}>
      <div class={`tree-node ${t.id === props.ticket.id ? 'current' : ''}`}>
        <Chip id={t.from} /> <span class="arrow">→</span> <Chip id={t.owner} />{' '}
        <a href={props.link(t.id)}>
          <span class="ref">#{t.id}</span> {t.title}
        </a>{' '}
        <span class={`badge status-${t.status}`}>{t.outcome && t.outcome !== 'done' ? t.outcome : STATUS_LABEL[t.status]}</span>
      </div>
      {kids(t.id).length > 0 && <ul>{kids(t.id).map(node)}</ul>}
    </li>
  );
  return <ul class="tree">{node(root)}</ul>;
}

// ── Explain this ticket ─────────────────────────────────────────────────

export function ExplainBox(props: { detail: Detail }) {
  const { ticket: t, explanation: e, explaining, messages, runs } = props.detail;
  const [error, setError] = useState('');
  const stale = e && (e.messages !== messages.length || e.runs !== runs.length);
  const ask = () => {
    setError('');
    api(`/api/tickets/${t.id}/explain`, {}).catch((err) => setError((err as Error).message));
  };
  return (
    <section class="explain">
      <div class="explain-head">
        <h3>En pocas palabras</h3>
        <button onClick={ask} disabled={explaining} title="Lo resume un modelo pequeño (Haiku) con todo el hilo y las ejecuciones. Gasta un poco de cuota.">
          {explaining ? 'Pensando…' : e ? 'Actualizar' : 'Explícame este ticket'}
        </button>
      </div>
      {e && (
        <>
          <Markdown text={e.text} />
          <p class="meta">
            Escrito {ago(e.at)}
            {stale && <span class="wait"> · hay novedades desde entonces</span>}
          </p>
        </>
      )}
      {!e && !explaining && <p class="meta">Un resumen en lenguaje llano: qué se pidió, qué se ha hecho, qué falta y qué te toca.</p>}
      {error && <p class="error">{error}</p>}
    </section>
  );
}

// ── Conversations between two parties ───────────────────────────────────

type Pair = { a: string; b: string; tickets: number; last: string };

/** Who has opened tickets for whom, as pairs, most recently active first. */
function pairs(tickets: Ticket[]): Pair[] {
  const map = new Map<string, Pair>();
  for (const t of tickets) {
    if (t.from === t.owner) continue;
    // The person always on the left, then alphabetical, so a pair has one key.
    const [a, b] = [t.from, t.owner].sort((x, y) => (x === 'human' ? -1 : y === 'human' ? 1 : x.localeCompare(y)));
    const key = `${a}|${b}`;
    const p = map.get(key) ?? { a, b, tickets: 0, last: '' };
    p.tickets++;
    if (t.updatedAt > p.last) p.last = t.updatedAt;
    map.set(key, p);
  }
  return [...map.values()].sort((x, y) => y.last.localeCompare(x.last));
}

export function ConversationsView(props: { state: State; version: number; open: (id: number) => void }) {
  const list = pairs(props.state.tickets);
  const [key, setKey] = useState('');
  const pair = list.find((p) => `${p.a}|${p.b}` === key) ?? list[0];
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  useEffect(() => {
    if (!pair) return;
    api<ConversationItem[]>(`/api/conversation?a=${encodeURIComponent(pair.a)}&b=${encodeURIComponent(pair.b)}`).then(setItems, () => {});
  }, [pair?.a, pair?.b, props.version]);

  if (!pair) return <p class="empty">Todavía nadie ha abierto tickets a nadie.</p>;
  return (
    <main class="talk">
      <nav class="talk-pairs" aria-label="Conversaciones">
        {list.map((p) => (
          <button class={`talk-pair ${p === pair ? 'active' : ''}`} onClick={() => (setKey(`${p.a}|${p.b}`), setItems(null))} key={`${p.a}|${p.b}`}>
            <span>
              <Chip id={p.a} /> <span class="arrow">↔</span> <Chip id={p.b} />
            </span>
            <span class="meta">
              {p.tickets} {p.tickets === 1 ? 'ticket' : 'tickets'} · {ago(p.last)}
            </span>
          </button>
        ))}
      </nav>
      <section class="chat">
        <h2>
          <Chip id={pair.a} /> <span class="arrow">↔</span> <Chip id={pair.b} />
        </h2>
        {!items && <p class="meta">Cargando…</p>}
        {items?.map((m, k) => {
          const newTicket = k === 0 || items[k - 1].ticketId !== m.ticketId;
          // Like a messaging app: you on the right; between two agents, the second one.
          const right = pair.a === 'human' ? 'human' : pair.b;
          const side = m.author === right ? 'right' : m.author === pair.a || m.author === pair.b ? 'left' : 'middle';
          return (
            <>
              {newTicket && (
                <div class="chat-ticket">
                  <button class="link" onClick={() => props.open(m.ticketId)}>
                    <span class="ref">#{m.ticketId}</span> {m.ticketTitle}
                  </button>
                </div>
              )}
              <div class={`bubble ${side} kind-${m.kind}`} style={{ '--c': PEOPLE.get(m.author)?.color } as any}>
                <div class="bubble-head">
                  <Chip id={m.author} />
                  <span class="meta">
                    {m.kind === 'ticket' ? 'abre el ticket' : m.kind === 'question' ? 'pregunta' : m.kind === 'result' ? 'cierra' : m.kind === 'answer' ? 'responde' : ''}{' '}
                    · {clock(m.at)} ({ago(m.at)})
                  </span>
                </div>
                {side === 'middle' ? <p class="meta">{plain(m.body)}</p> : <Markdown text={m.body} />}
              </div>
            </>
          );
        })}
      </section>
    </main>
  );
}
