import { createPortal } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { ago, api, clock, duration, useCloseOnOutsideClick } from './shared.tsx';

/** The fixed list (src/actions.ts), without the prompts. */
type ActionDef = {
  id: string;
  collection: string;
  name: string;
  summary: string;
  does: string[];
  writes: boolean;
  board?: boolean;
  inputs?: { id: string; label: string; placeholder?: string; long?: boolean }[];
  shortcut?: boolean;
};
type Collection = { id: string; name: string; summary: string };
type ActionRun = {
  id: number;
  action: string;
  name: string;
  inputs: Record<string, string>;
  status: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
  result: string | null;
  error: string | null;
  steps: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

/** What the right side shows. */
type Pane = { kind: 'collection'; id: string } | { kind: 'action'; id: string } | { kind: 'log' } | { kind: 'run'; id: number } | null;

const STATUS: Record<ActionRun['status'], string> = { waiting: 'esperando a los agentes', running: 'en marcha', done: 'hecha', failed: 'falló', cancelled: 'cancelada' };
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The «foreman:actions» event opens the Acciones panel: the command palette (Ctrl K) sends it. */
export const openActions = () => dispatchEvent(new Event('foreman:actions'));

/** The bar's «Acciones»: how many go, and the panel. The command palette opens it too. */
export function ActionsButton(props: { running: number; waiting: number; version: number }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    addEventListener('foreman:actions', on);
    return () => removeEventListener('foreman:actions', on);
  }, []);
  const busy = props.running + props.waiting;
  return (
    <>
      <button class={`actions-button ${busy ? 'busy' : ''}`} onClick={() => setOpen(!open)} title="Acciones: encargos fijos que hace un agente al momento" aria-expanded={open}>
        <ActionIcon /> <span class="actions-label">Acciones</span>
        {busy > 0 && <span class="pill">{busy}</span>}
      </button>
      {/* Out of the bar: a window in the middle of the screen, over a dimmed page. */}
      {open &&
        createPortal(
          <>
            <div class="fb-modal-back" aria-hidden="true" />
            <ActionsPanel version={props.version} close={() => setOpen(false)} />
          </>,
          document.body,
        )}
    </>
  );
}

function ActionIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <path d="M9 1 3 9h4l-1 6 6-8H8l1-6Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
    </svg>
  );
}

/**
 * The actions' window, in the middle of the screen: search; the shortcuts (and the log); the collections, each
 * opening its actions on the right. An action opens as its proposal: what it will do, what it
 * asks, «Ejecutar». The log, newest first, with the one going outlined in blinking green.
 */
function ActionsPanel(props: { version: number; close: () => void }) {
  const [defs, setDefs] = useState<{ collections: Collection[]; actions: ActionDef[] } | null>(null);
  const [runs, setRuns] = useState<ActionRun[]>([]);
  const [query, setQuery] = useState('');
  const [pane, setPane] = useState<Pane>(null);
  const [error, setError] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useCloseOnOutsideClick(props.close);
  useEffect(() => {
    api<{ collections: Collection[]; actions: ActionDef[] }>('/api/actions').then(setDefs, (e) => setError((e as Error).message));
    search.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && props.close();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, []);
  useEffect(() => {
    api<ActionRun[]>('/api/action-runs').then(setRuns, () => {});
  }, [props.version]);
  if (!defs) return <aside class="actions-panel">{error || 'Cargando…'}</aside>;
  const q = fold(query.trim());
  const found = q ? defs.actions.filter((a) => fold(`${a.name} ${a.summary} ${defs.collections.find((c) => c.id === a.collection)?.name ?? ''}`).includes(q)) : [];
  const active = runs.filter((r) => r.status === 'running' || r.status === 'waiting').length;
  const row = (a: ActionDef) => (
    <button key={a.id} class={`actions-row ${pane?.kind === 'action' && pane.id === a.id ? 'on' : ''}`} onClick={() => setPane({ kind: 'action', id: a.id })}>
      <strong>{a.name}</strong>
      <span class="meta">{a.summary}</span>
    </button>
  );
  return (
    <aside class={`actions-panel ${pane ? 'with-pane' : ''}`} role="dialog" aria-label="Acciones">
      <div class="actions-list">
        <div class="actions-head">
          <h2>
            <ActionIcon /> Acciones
          </h2>
          <button onClick={props.close} aria-label="Cerrar">
            ×
          </button>
        </div>
        <input ref={search} class="actions-search" type="search" value={query} onInput={(e) => setQuery(e.currentTarget.value)} placeholder="Buscar una acción…" aria-label="Buscar una acción" />
        {q ? (
          <section>
            {found.length ? found.map(row) : <p class="meta">Ninguna acción dice eso.</p>}
          </section>
        ) : (
          <>
            <section>
              <h3>Atajos</h3>
              {defs.actions.filter((a) => a.shortcut).map(row)}
              <button class={`actions-row log ${pane?.kind === 'log' || pane?.kind === 'run' ? 'on' : ''}`} onClick={() => setPane({ kind: 'log' })}>
                <strong>Registro de acciones</strong>
                <span class="meta">{active ? `${active} en marcha o esperando` : 'Lo que se ha hecho, lo más nuevo arriba'}</span>
              </button>
            </section>
            <section>
              <h3>Colecciones</h3>
              {defs.collections.map((c) => (
                <button key={c.id} class={`actions-row collection ${pane?.kind === 'collection' && pane.id === c.id ? 'on' : ''}`} onClick={() => setPane({ kind: 'collection', id: c.id })}>
                  <span>
                    <strong>{c.name}</strong>
                    <span class="meta">{c.summary}</span>
                  </span>
                  <span class="actions-arrow" aria-hidden="true">
                    ›
                  </span>
                </button>
              ))}
            </section>
          </>
        )}
      </div>
      {pane && (
        <div class="actions-pane">
          {pane.kind === 'collection' && (
            <>
              <h2>{defs.collections.find((c) => c.id === pane.id)?.name}</h2>
              {defs.actions.filter((a) => a.collection === pane.id).map(row)}
            </>
          )}
          {pane.kind === 'action' && <Proposal def={defs.actions.find((a) => a.id === pane.id)!} started={(r) => (setRuns((list) => [r, ...list]), setPane({ kind: 'run', id: r.id }))} />}
          {pane.kind === 'log' && <Log runs={runs} open={(id) => setPane({ kind: 'run', id })} />}
          {pane.kind === 'run' && <RunDetail id={pane.id} version={props.version} back={() => setPane({ kind: 'log' })} />}
        </div>
      )}
    </aside>
  );
}

/** An action before it runs: what it will do, what it asks, «Ejecutar». */
function Proposal(props: { def: ActionDef; started: (r: ActionRun) => void }) {
  const a = props.def;
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => (setInputs({}), setError('')), [a.id]);
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      props.started(await api<ActionRun>(`/api/actions/${a.id}/run`, { inputs }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="action-proposal">
      <h2>{a.name}</h2>
      <p>{a.summary}</p>
      <h3>Qué hará</h3>
      <ol>
        {a.does.map((d) => (
          <li key={d}>{d}</li>
        ))}
      </ol>
      <p class="meta">
        {a.writes
          ? 'Escribe en el repo: espera a que ningún agente esté trabajando y, mientras dura, el tablero no empieza nada nuevo. '
          : 'Solo mira: no cambia nada. '}
        Con Opus. Lo que haga queda en el registro.
      </p>
      {a.inputs?.map((i) => (
        <label key={i.id} class="action-input">
          {i.label}
          {i.long ? (
            <textarea rows={3} value={inputs[i.id] ?? ''} placeholder={i.placeholder} onInput={(e) => setInputs({ ...inputs, [i.id]: e.currentTarget.value })} />
          ) : (
            <input value={inputs[i.id] ?? ''} placeholder={i.placeholder} onInput={(e) => setInputs({ ...inputs, [i.id]: e.currentTarget.value })} />
          )}
        </label>
      ))}
      {error && <p class="error">{error}</p>}
      <div class="actions">
        <button class="primary" disabled={busy} onClick={run}>
          Ejecutar
        </button>
      </div>
    </div>
  );
}

function Log(props: { runs: ActionRun[]; open: (id: number) => void }) {
  return (
    <>
      <h2>Registro de acciones</h2>
      {!props.runs.length && <p class="meta">Aún no se ha hecho ninguna.</p>}
      {props.runs.map((r) => (
        <button key={r.id} class={`actions-run ${r.status}`} onClick={() => props.open(r.id)}>
          <strong>{r.name}</strong>
          <span class="meta">
            {STATUS[r.status]} · {ago(r.createdAt)}
            {r.startedAt && r.status !== 'waiting' ? ` · ${duration(r.startedAt, r.finishedAt)}` : ''}
          </span>
        </button>
      ))}
    </>
  );
}

function RunDetail(props: { id: number; version: number; back: () => void }) {
  const [r, setR] = useState<ActionRun | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<ActionRun>(`/api/action-runs/${props.id}`).then(setR, (e) => setError((e as Error).message));
  }, [props.id, props.version]);
  if (!r) return <p class="meta">{error || 'Cargando…'}</p>;
  const live = r.status === 'running' || r.status === 'waiting';
  return (
    <div class={`action-run-detail ${r.status}`}>
      <button class="link" onClick={props.back}>
        ‹ Registro
      </button>
      <h2>{r.name}</h2>
      <p class="meta">
        <span class={`badge ${r.status === 'failed' ? 'warn' : ''}`}>{STATUS[r.status]}</span> {clock(r.createdAt)} ({ago(r.createdAt)})
        {r.startedAt && r.status !== 'waiting' ? ` · ${duration(r.startedAt, r.finishedAt)}` : ''}
        {live && (
          <>
            {' · '}
            <button class="link" onClick={() => api<ActionRun>(`/api/action-runs/${r.id}/cancel`, {}).then(setR)}>
              Cancelar
            </button>
          </>
        )}
      </p>
      {Object.keys(r.inputs).length > 0 && (
        <ul class="meta">
          {Object.entries(r.inputs).map(([k, v]) => (
            <li key={k}>{v}</li>
          ))}
        </ul>
      )}
      {r.result && (
        <div class="action-result">
          <Markdown text={r.result} />
        </div>
      )}
      {r.error && <p class="error">{r.error}</p>}
      {r.steps.length > 0 && (
        <details open={live}>
          <summary class="meta">{r.steps.length} pasos</summary>
          <ol class="chat-steps">
            {r.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
