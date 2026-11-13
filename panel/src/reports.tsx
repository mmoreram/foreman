import { useEffect, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { ago, api, Chip, duration, PEOPLE, plain, SidePanel, type Report, type ReportTicket, type State } from './shared.tsx';

const OUTCOME: Record<string, string> = { done: 'hecho', failed: 'fallido', cancelled: 'cancelado' };
const name = (id: string) => PEOPLE.get(id)?.name ?? id;

/**
 * Informes: what the agents did for one request of the person (a Chat message, or a ticket they
 * opened that got split), put together once all of it has closed. A short list; the one picked
 * opens on the right.
 */
export function ReportsView(props: { state: State; version: number; open: (id: number) => void; selected: string | null; select: (id: string | null) => void }) {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Report[]>('/api/reports').then(setReports, (e) => setError((e as Error).message));
  }, [props.version]);
  const current = reports?.find((r) => String(r.id) === props.selected) ?? null;
  // Opening it is reading it.
  useEffect(() => {
    if (current?.status === 'ready' && !current.seenAt) api<Report[]>(`/api/reports/${current.id}/seen`, {}).then(setReports, () => {});
  }, [current?.id, current?.status]);
  if (!reports) return <main class="reports"><p class="meta">{error || 'Cargando…'}</p></main>;

  return (
    <>
      <main class={`reports ${current ? 'has-side' : ''}`}>
        <p class="meta tasks-intro">
          Cuando pides algo al Chat y lo reparte en tickets, o abres tú un ticket que acaba en subtickets, aquí sale el informe de lo que ha hecho cada agente en cuanto se cierra todo.
        </p>
        {reports.length === 0 && <p class="empty">Todavía no hay informes.</p>}
        {reports.length > 0 && (
          <ul class="item-list">
            {reports.map((r) => (
              <ReportRow report={r} key={r.id} active={current?.id === r.id} onClick={() => props.select(current?.id === r.id ? null : String(r.id))} />
            ))}
          </ul>
        )}
      </main>
      {current && (
        <SidePanel title={current.title} close={() => props.select(null)}>
          <ReportHead report={current} />
          <ReportBody report={current} open={props.open} />
        </SidePanel>
      )}
    </>
  );
}

/** In one line: what's done of it and what went wrong. */
function headline(r: Report): string {
  const failed = r.tickets.filter((t) => t.outcome === 'failed').length;
  const pending = r.tickets.filter((t) => t.result && 'pending' in t.result && t.result.pending.trim()).length;
  const parts = [`${r.tickets.length} ${r.tickets.length === 1 ? 'ticket' : 'tickets'}`];
  if (failed) parts.push(`${failed} ${failed === 1 ? 'fallido' : 'fallidos'}`);
  if (pending) parts.push(`${pending} con pendientes`);
  if (r.tasks.length) parts.push(`${r.tasks.length} ${r.tasks.length === 1 ? 'tarea tuya' : 'tareas tuyas'}`);
  const first = r.tickets.find((t) => t.result)?.result;
  const summary = first ? plain('text' in first ? first.text : first.summary) : '';
  return `${parts.join(' · ')}${summary ? ` — ${summary}` : ''}`;
}

function ReportRow(props: { report: Report; active: boolean; onClick: () => void }) {
  const r = props.report;
  const unseen = r.status === 'ready' && !r.seenAt;
  const closed = r.tickets.filter((t) => t.status === 'done').length;
  return (
    <li>
      <button class={`item-row ${props.active ? 'active' : ''} ${unseen ? 'unseen' : ''}`} onClick={props.onClick}>
        <span class="item-title">
          {unseen && <span class="dot" aria-label="nuevo" />}
          {r.title}
        </span>
        <span class="item-summary">{headline(r)}</span>
        <span class="item-meta">
          {r.status === 'ready' ? <span class="badge">listo {ago(r.readyAt!)}</span> : <span class="badge running">en curso · {closed} de {r.tickets.length}</span>}
          {[...new Set(r.tickets.map((t) => t.owner))].map((a) => (
            <Chip id={a} key={a} />
          ))}
          <span class="meta">{r.origin === 'chat' ? 'del Chat' : `tu ticket #${r.tickets[0]?.id}`}</span>
        </span>
      </button>
    </li>
  );
}

function ReportHead(props: { report: Report }) {
  const r = props.report;
  const closed = r.tickets.filter((t) => t.status === 'done').length;
  return (
    <div class="tags">
      {r.status === 'ready' ? <span class="badge">listo {ago(r.readyAt!)}</span> : <span class="badge running">en curso · {closed} de {r.tickets.length} cerrados</span>}
      <span class="meta">
        {r.origin === 'chat' ? 'pedido en el Chat' : `tu ticket #${r.tickets[0]?.id}`} · {r.tickets.length} {r.tickets.length === 1 ? 'ticket' : 'tickets'}
        {r.readyAt && ` · ${duration(r.createdAt, r.readyAt)}`}
      </span>
    </div>
  );
}

function ReportBody(props: { report: Report; open: (id: number) => void }) {
  const r = props.report;
  const link = (t: { id: number; title: string }) => (
    <a
      href={`#/reports/f/${r.id}/t/${t.id}`}
      onClick={(e) => {
        e.preventDefault();
        props.open(t.id);
      }}
    >
      <span class="ref">#{t.id}</span> {t.title}
    </a>
  );
  const failed = r.tickets.filter((t) => t.outcome === 'failed' || t.outcome === 'cancelled');
  const pending = r.tickets.filter((t) => t.result && 'pending' in t.result && t.result.pending.trim());
  const byAgent = new Map<string, ReportTicket[]>();
  for (const t of r.tickets) byAgent.set(t.owner, [...(byAgent.get(t.owner) ?? []), t]);

  return (
    <div class="report-body">
      {r.request.trim() && r.request.trim() !== r.title && (
        <blockquote class="report-request">
          <Markdown text={r.request} />
        </blockquote>
      )}

      <section class={`report-you ${failed.length || pending.length || r.tasks.length ? 'has' : ''}`}>
        <h3>Para ti</h3>
        {!failed.length && !pending.length && !r.tasks.length && <p class="meta">Nada: todo se cerró bien y sin pendientes.</p>}
        {failed.length > 0 && (
          <ul>
            {failed.map((t) => (
              <li key={t.id}>
                <span class="badge warn">{OUTCOME[t.outcome!]}</span> {link(t)} <span class="meta">· {name(t.owner)}</span>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <>
            <h4>Pendiente</h4>
            <ul>
              {pending.map((t) => (
                <li key={t.id}>
                  <Markdown text={(t.result as { pending: string }).pending} />
                  <span class="meta">
                    de {link(t)} · {name(t.owner)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {r.tasks.length > 0 && (
          <>
            <h4>Tareas tuyas abiertas</h4>
            <ul>
              {r.tasks.map((task) => (
                <li key={task.id}>
                  <a href="#/tasks">
                    <span class="ref">T{task.id}</span> {task.title}
                  </a>{' '}
                  <span class="meta">· de {name(task.agent)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <h3>Qué ha hecho cada agente</h3>
      {[...byAgent].map(([agent, list]) => (
        <section class="report-agent" key={agent}>
          <h4>
            <Chip id={agent} /> <span class="meta">{list.length === 1 ? '1 ticket' : `${list.length} tickets`}</span>
          </h4>
          {list.map((t) => (
            <div class="report-ticket" key={t.id}>
              <div class="report-ticket-head">
                {link(t)}{' '}
                {t.status === 'done' ? (
                  <span class={`badge ${t.outcome === 'done' ? 'ok' : 'warn'}`}>{OUTCOME[t.outcome ?? 'done']}</span>
                ) : (
                  <span class="badge running">aún abierto</span>
                )}
                <span class="meta">
                  {' '}
                  · {t.runs} {t.runs === 1 ? 'ejecución' : 'ejecuciones'}
                  {t.parentId && ` · subticket de #${t.parentId}`}
                </span>
              </div>
              <ResultView result={t.result} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function ResultView(props: { result: ReportTicket['result'] }) {
  const res = props.result;
  if (!res) return <p class="meta">Sin cierre todavía.</p>;
  if ('text' in res) return <Markdown text={res.text} />;
  return (
    <>
      <Markdown text={res.summary} />
      {res.verified && (
        <p class="meta report-verified">
          <strong>Comprobado:</strong> {res.verified}
        </p>
      )}
      {res.checks && res.checks.length > 0 && (
        <details class="report-checks">
          <summary>
            <strong>Comprobaciones de Foreman:</strong>{' '}
            {res.checks.map((c) => (
              <span key={c.name} class={`check-pill ${c.ok ? 'ok' : 'bad'}`}>
                {c.ok ? '✓' : '✗'} {c.name} · {Math.max(1, Math.round(c.ms / 1000))} s
              </span>
            ))}
          </summary>
          {res.checks.map((c) => (
            <div key={c.name}>
              <p class="meta">{c.name}</p>
              <pre class="check-output">{c.output || '(sin salida)'}</pre>
            </div>
          ))}
        </details>
      )}
      {res.files.length > 0 && (
        <details class="report-files">
          <summary>
            {res.files.length} {res.files.length === 1 ? 'fichero' : 'ficheros'}
          </summary>
          <ul>
            {res.files.map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
