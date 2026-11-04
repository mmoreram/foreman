import { useEffect, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { WhyLine, whyStopped } from './insights.tsx';
import {
  ago,
  api,
  Chip,
  clock,
  duration,
  type Deploy,
  type DeployPreview,
  type DeployTarget,
  type Detail,
  type Message,
  type RunEvent,
  type State,
  type StepStatus,
  type Ticket,
  useCloseOnOutsideClick,
} from './shared.tsx';

// Deploys: started from the panel after you confirm, followed step by step while they run.

const day = (iso: string) =>
  new Date(iso).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const TARGET_LABEL: Record<DeployTarget, string> = { hosting: 'Hosting', all: 'Hosting y backend' };

/** A deploy's state in words, from its ticket. */
function deployState(t: Pick<Ticket, 'status' | 'outcome'>, running: boolean): { text: string; tone: string } {
  if (t.status === 'done')
    return t.outcome === 'done'
      ? { text: 'Desplegado', tone: 'ok' }
      : t.outcome === 'failed'
        ? { text: 'Falló', tone: 'failed' }
        : { text: 'Cancelado', tone: 'cancelled' };
  if (t.status === 'waiting') return { text: 'Te necesita', tone: 'you' };
  return running ? { text: 'Desplegando', tone: 'run' } : { text: 'En cola', tone: 'queued' };
}

// ── The tab: a button and the log of every deploy ──────────────────────

export function DeployView(props: { state: State; version: number; open: (id: number) => void; start: () => void }) {
  const [deploys, setDeploys] = useState<Deploy[] | null>(null);
  useEffect(() => {
    api<{ deploys: Deploy[] }>('/api/deploys').then((d) => setDeploys(d.deploys), () => {});
  }, [props.version]);
  const { agent, open } = props.state.deploy;
  const running = new Set(props.state.running.map((r) => r.ticketId));

  return (
    <main class="deploys">
      <div class="deploy-bar">
        <div>
          <h2>Deploy</h2>
          <p class="meta">
            {agent ? (
              <>
                Lo hace <Chip id={agent} /> siguiendo DEPLOY.md. Antes de empezar te pide confirmación, y si algo le para, te lo pregunta aquí.
              </>
            ) : (
              'No hay agente de deploy en agents.json («deployAgent»).'
            )}
          </p>
        </div>
        {open ? (
          <button class="primary" onClick={() => props.open(open)}>
            Ver el deploy en marcha (<span class="ref">#{open}</span>)
          </button>
        ) : (
          <button class="primary big" disabled={!agent} onClick={props.start}>
            Desplegar
          </button>
        )}
      </div>

      <h3>Registro</h3>
      {!deploys && <p class="meta">Cargando…</p>}
      {deploys && !deploys.length && <p class="meta">Todavía no se ha lanzado ningún deploy desde el panel.</p>}
      <ol class="deploy-log">
        {deploys?.map((d) => {
          const st = deployState(d, running.has(d.ticketId));
          return (
            <li key={d.ticketId}>
              <button class={`deploy-entry tone-${st.tone}`} onClick={() => props.open(d.ticketId)}>
                <div class="deploy-entry-head">
                  <span class={`deploy-status tone-${st.tone}`}>{st.text}</span>
                  <strong>{TARGET_LABEL[d.target]}</strong>
                  <span class="meta">
                    <span class="ref">#{d.ticketId}</span> · {day(d.createdAt)} · {duration(d.createdAt, d.endedAt)}
                  </span>
                </div>
                {d.changes?.length ? (
                  <ul class="changes">
                    {d.changes.map((c, k) => (
                      <li key={k}>
                        <Markdown text={c} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  d.status === 'done' && <p class="meta">Sin lista de novedades.</p>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </main>
  );
}

// ── Before: what will go out, and yes or no ─────────────────────────────

export function DeployConfirm(props: { close: () => void; created: (id: number) => void }) {
  const [preview, setPreview] = useState<DeployPreview | null>(null);
  const [target, setTarget] = useState<DeployTarget>('hosting');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useCloseOnOutsideClick(props.close);
  useEffect(() => {
    api<{ preview: DeployPreview }>('/api/deploys').then((d) => setPreview(d.preview), (e) => setError(e.message));
  }, []);

  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const t = await api<Ticket>('/api/deploys', { target, note });
      props.created(t.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <aside class="detail deploy-detail">
      <div class="detail-head">
        <h2>¿Desplegar ahora?</h2>
        <button onClick={props.close} aria-label="Cerrar">
          ×
        </button>
      </div>
      {!preview ? (
        <p class="meta">{error || 'Cargando…'}</p>
      ) : preview.open ? (
        <p>Ya hay un deploy en marcha: el <span class="ref">#{preview.open}</span>. Espera a que acabe o ciérralo.</p>
      ) : (
        <>
          <fieldset class="targets">
            <legend>Qué se publica</legend>
            {(Object.keys(preview.targets) as DeployTarget[]).map((k) => (
              <label class="radio" key={k}>
                <input type="radio" name="target" checked={target === k} onChange={() => setTarget(k)} />
                <span>
                  <strong>{TARGET_LABEL[k]}</strong>
                  <span class="meta"> · {preview.targets[k].split(': ')[1]}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <h3>
            Lo nuevo desde {preview.since ? `el último deploy (${day(preview.since)})` : 'siempre (es el primer deploy desde el panel)'}
          </h3>
          {preview.tickets.length ? (
            <ul class="since">
              {preview.tickets.map((t) => (
                <li key={t.id}>
                  <a href={`#/deploy/t/${t.id}`}><span class="ref">#{t.id}</span></a> {t.title} <Chip id={t.owner} />{' '}
                  <span class="meta">{ago(t.closedAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p class="meta">No se ha cerrado ningún ticket desde entonces.</p>
          )}

          <h3>Pasos</h3>
          <p class="meta">{preview.steps.join(' → ')}. Si las comprobaciones fallan, no se publica nada.</p>

          <label>
            Algo que deba saber el agente <span class="meta">(opcional)</span>
            <textarea rows={2} value={note} onInput={(e) => setNote(e.currentTarget.value)} />
          </label>
          {error && <p class="error">{error}</p>}
          <div class="actions confirm">
            <button onClick={props.close} disabled={busy}>
              No
            </button>
            <button class="primary" onClick={go} disabled={busy || !preview.agent}>
              {busy ? 'Lanzando…' : 'Sí, desplegar'}
            </button>
          </div>
        </>
      )}
    </aside>
  );
}

// ── During and after: steps, live log, what it needs from you ──────────

type LogItem = { at: string; key: string; event?: RunEvent; message?: Message };
type StepView = { title: string; status: StepStatus | 'pending'; detail: string; at: string | null; log: LogItem[] };

const STEP_ICON: Record<StepView['status'], string> = { pending: '○', running: '●', done: '✓', failed: '✕', skipped: '–' };
const EVENT_ICON: Record<RunEvent['kind'], string> = { text: '💬', tool: '🔧', tool_error: '⚠', info: 'ℹ' };

/**
 * The steps the agent reported, then the expected ones it hasn't reached. Everything that happened
 * (what the agent did, questions, answers) goes under the step that was current at the time.
 */
function buildSteps(expected: string[], messages: Message[], events: RunEvent[]): { start: LogItem[]; steps: StepView[] } {
  const steps: StepView[] = [];
  const byTitle = new Map<string, StepView>();
  const marks: { at: string; step: StepView }[] = [];
  for (const m of messages) {
    if (!m.step) continue;
    let s = byTitle.get(m.step.title);
    if (!s) {
      s = { title: m.step.title, status: 'pending', detail: '', at: m.createdAt, log: [] };
      byTitle.set(s.title, s);
      steps.push(s);
    }
    s.status = m.step.status;
    if (m.step.detail) s.detail = m.step.detail;
    marks.push({ at: m.createdAt, step: s });
  }
  for (const title of expected)
    if (!byTitle.has(title)) steps.push({ title, status: 'pending', detail: '', at: null, log: [] });

  const items: LogItem[] = [
    // These calls already show as steps, questions and the report.
    ...events.filter((e) => !/^(Foreman|Bus) · (step|ask_human|complete)\b/.test(e.summary)).map((e) => ({ at: e.at, key: `e${e.id}`, event: e })),
    ...messages.filter((m) => !m.step && m.kind !== 'result').map((m) => ({ at: m.createdAt, key: `m${m.id}`, message: m })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const start: LogItem[] = [];
  for (const item of items) {
    let current: StepView | null = null;
    for (const mark of marks) if (mark.at <= item.at) current = mark.step;
    (current ? current.log : start).push(item);
  }
  return { start, steps };
}

function LogLine(props: { item: LogItem }) {
  const { event: e, message: m } = props.item;
  if (m)
    return (
      <li class={`ev msg-line kind-${m.kind}`}>
        <span class="meta">{clock(m.createdAt)}</span> <Chip id={m.author} />
        <div class="md-inline">
          <Markdown text={m.body} />
        </div>
      </li>
    );
  if (!e) return null;
  return (
    <li class={`ev ${e.kind}`}>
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
  );
}

export function DeployDetail(props: { detail: Detail; version: number; state: State; close: () => void }) {
  const { ticket: t, messages } = props.detail;
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Shown inside TicketDetail, which already closes on a click outside.
  useEffect(() => {
    api<RunEvent[]>(`/api/tickets/${t.id}/events`).then(setEvents, () => {});
  }, [t.id, props.version]);

  const live = props.state.running.find((r) => r.ticketId === t.id);
  const st = deployState(t, !!live);
  // Once it's over, the steps it never reached aren't pending any more.
  const { start, steps } = buildSteps(t.status === 'done' ? [] : props.state.deploy.steps, messages, events);
  const lastWithLog = [...steps].reverse().find((x) => x.log.length);
  const current = steps.find((s) => s.status === 'running');
  const question = t.status === 'waiting' ? [...messages].reverse().find((m) => m.kind === 'question') : null;
  const result = [...messages].reverse().find((m) => m.kind === 'result');
  const options = (question?.options?.length ? question.options : ['Puedes seguir']).filter((o) => !/^cancelar/i.test(o));

  const send = async (action: 'answer' | 'close', body: string) => {
    setBusy(true);
    setError('');
    try {
      await api(`/api/tickets/${t.id}/${action}`, { body });
      setDraft('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const cancel = () => confirm('¿Cancelar el deploy? Se corta lo que esté haciendo el agente.') && send('close', 'Deploy cancelado desde el panel.');

  return (
    <aside class="detail deploy-detail">
      <div class="detail-head">
        <h2>
          <span class="id">#{t.id}</span> {t.title}
        </h2>
        <button onClick={props.close} aria-label="Cerrar">
          ×
        </button>
      </div>
      <div class={`deploy-now tone-${st.tone}`}>
        <span class={`deploy-status tone-${st.tone}`}>{st.text}</span>
        <span>
          {current ? <>Paso: <strong>{current.title}</strong></> : null}
          <span class="meta">
            {' '}
            · empezó {day(t.createdAt)} · {duration(t.createdAt, t.status === 'done' ? (t.deploy?.finishedAt ?? t.updatedAt) : null)}
          </span>
        </span>
      </div>
      {t.status !== 'done' && t.status !== 'waiting' && !live && <WhyLine reason={whyStopped(t, props.state)} long />}

      {question && (
        <div class="needs-you">
          <h3>Te necesita</h3>
          <Markdown text={question.body} />
          <div class="options">
            {options.map((o) => (
              <button class="primary" disabled={busy} onClick={() => send('answer', o)} key={o}>
                {o}
              </button>
            ))}
            <button disabled={busy} onClick={cancel}>
              Cancelar el deploy
            </button>
          </div>
          <textarea rows={2} placeholder="O escribe otra respuesta…" value={draft} onInput={(e) => setDraft(e.currentTarget.value)} />
          <div class="actions">
            <button disabled={busy || !draft.trim()} onClick={() => send('answer', draft)}>
              Responder
            </button>
          </div>
        </div>
      )}

      {t.status === 'done' && t.deploy?.changes?.length ? (
        <section class="deploy-changes">
          <h3>Novedades de este deploy</h3>
          <ul class="changes">
            {t.deploy.changes.map((c, k) => (
              <li key={k}>
                <Markdown text={c} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <h3>Pasos</h3>
      <ol class="steps">
        {start.length > 0 && (
          <li class="step done">
            <details open={!steps.some((s) => s.status !== 'pending')}>
              <summary>
                <span class="step-icon">·</span> Arranque <span class="meta">({start.length})</span>
              </summary>
              <ol class="events">{start.map((i) => <LogLine item={i} key={i.key} />)}</ol>
            </details>
          </li>
        )}
        {steps.map((s) => (
          <li class={`step ${s.status}`} key={s.title}>
            <details open={s.status === 'running' || s.status === 'failed' || (s === lastWithLog && t.status !== 'done')}>
              <summary>
                <span class="step-icon">{STEP_ICON[s.status]}</span> <strong>{s.title}</strong>
                {s.at && <span class="meta"> · {clock(s.at)}</span>}
                {s.log.length > 0 && <span class="meta"> · {s.log.length} {s.log.length === 1 ? 'acción' : 'acciones'}</span>}
                {s.detail && (
                  <div class="step-detail">
                    <Markdown text={s.detail} />
                  </div>
                )}
              </summary>
              {s.log.length ? <ol class="events">{s.log.map((i) => <LogLine item={i} key={i.key} />)}</ol> : <p class="meta">Nada todavía.</p>}
            </details>
          </li>
        ))}
      </ol>

      {result && (
        <details class="deploy-report" open={t.outcome !== 'done'}>
          <summary>
            <strong>Informe del agente</strong> <span class="meta">· {clock(result.createdAt)}</span>
          </summary>
          <Markdown text={result.body} />
        </details>
      )}

      {error && <p class="error">{error}</p>}
      {t.status !== 'done' && !question && (
        <div class="actions deploy-actions">
          <button disabled={busy} onClick={cancel}>
            Cancelar el deploy
          </button>
        </div>
      )}
    </aside>
  );
}
