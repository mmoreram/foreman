import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Steps } from './chat.tsx';
import { DictateButton } from './dictation.tsx';
import { Markdown } from './markdown.tsx';
import { api, clock, duration, Logo, THEME_LABEL, useTheme, useVersion, type ProjectSummary } from './shared.tsx';

type FolderInfo = { folder: string; exists: boolean; empty: boolean; config: string | null; registered: string | null; signals: string[] };
type ProposalAgent = { id: string; name: string; description: string; prompt: string; model?: string; owns?: string[]; canMessage?: string[] };
type Proposal = { name: string; summary: string; planners: string[]; agents: ProposalAgent[]; guide: string };
type SetupMessage = { id: number; author: 'human' | 'assistant'; body: string; at: string; steps: string[]; error?: boolean };
type Setup = {
  folder: FolderInfo;
  messages: SetupMessage[];
  proposal: Proposal | null;
  proposalError: string | null;
  startedAt: string;
  running: { startedAt: string; steps: string[] } | null;
};
type SetupState = { setup: Setup | null; projects: ProjectSummary[] };

const DRAFT_KEY = 'new-project-draft';

/**
 * «Nuevo proyecto» (/new/): pick a folder, talk with an assistant that reads it and proposes the
 * team, and create the project from the proposal. See specs/new-project.md.
 */
export function NewProject() {
  const version = useVersion();
  const [theme, nextTheme] = useTheme();
  const [state, setState] = useState<SetupState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<SetupState>('/api/state').then(setState, (e) => setError((e as Error).message));
  }, [version]);
  useEffect(() => {
    document.title = 'Nuevo proyecto · Foreman Board';
  }, []);

  return (
    <>
      <header>
        <h1>
          <Logo />
          Nuevo proyecto
        </h1>
        <nav class="tabs newp-projects">
          {state?.projects.map((p) => (
            <a href={`/p/${p.id}/`} key={p.id}>
              {p.name}
            </a>
          ))}
        </nav>
        <div class="spacer" />
        <div class="header-actions">
          <button onClick={nextTheme} title="Cambiar tema: auto (el del sistema), oscuro o claro">
            {THEME_LABEL[theme]}
          </button>
        </div>
      </header>
      {!state ? (
        <p class="empty">{error || 'Cargando…'}</p>
      ) : state.setup ? (
        <Conversation setup={state.setup} />
      ) : (
        <PickFolder first={!state.projects.length} />
      )}
    </>
  );
}

/** Step 1: the folder, and what the bus sees in it before anything is written. */
function PickFolder(props: { first: boolean }) {
  const [folder, setFolder] = useState('');
  const [info, setInfo] = useState<FolderInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const call = async <T,>(fn: () => Promise<T>) => {
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const look = (e: Event) => {
    e.preventDefault();
    call(() => api<FolderInfo>('/api/inspect', { folder }).then(setInfo));
  };
  const start = () => call(() => api('/api/start', { folder: info!.folder }));
  const register = () => call(() => api<{ id: string }>('/api/register', { folder: info!.folder }).then((r) => (location.href = `/p/${r.id}/`)));

  return (
    <main class="newp-pick">
      {props.first && <p class="newp-welcome">Todavía no hay ningún proyecto. Empieza por el primero.</p>}
      <form class="newp-folder" onSubmit={look}>
        <label>
          ¿En qué carpeta está o va a estar el proyecto?
          <span class="newp-folder-row">
            <input
              ref={input}
              value={folder}
              placeholder="~/proyectos/mi-app"
              spellcheck={false}
              onInput={(e) => (setFolder(e.currentTarget.value), setInfo(null))}
            />
            <button class="primary" disabled={busy || !folder.trim()}>
              Mirar
            </button>
          </span>
        </label>
        <p class="meta">
          Una ruta absoluta, o empezando por ~. Si no existe, se crea al final. Aquí todavía no se escribe nada.
        </p>
      </form>
      {error && <p class="error">{error}</p>}
      {info && (
        <section class="newp-info">
          <p>
            <code>{info.folder}</code>
          </p>
          {info.registered ? (
            <>
              <p>Esta carpeta ya está en Foreman.</p>
              <a class="button primary" href={`/p/${info.registered}/`}>
                Ir a su panel
              </a>
            </>
          ) : info.config ? (
            <>
              <p>
                Ya tiene su configuración (<code>{info.config.split('/').pop()}</code>): se puede añadir a Foreman tal cual, con los agentes que tenga.
              </p>
              <button class="primary" disabled={busy} onClick={register}>
                Añadirla a Foreman
              </button>
            </>
          ) : (
            <>
              <p>
                {!info.exists
                  ? 'No existe todavía: es un proyecto que empieza de cero. La carpeta se crea al final.'
                  : info.empty
                    ? 'Está vacía: es un proyecto que empieza de cero.'
                    : `Ya tiene cosas${info.signals.length ? ` (${info.signals.join(', ')})` : ''}: el asistente las leerá para entender el proyecto.`}
              </p>
              <p class="meta">
                Hablarás con un asistente de Claude Code, con tu misma suscripción. Solo puede leer la carpeta: te hará unas preguntas y te propondrá
                el equipo de agentes. Nada se escribe hasta que pulses «Crear el proyecto».
              </p>
              <button class="primary" disabled={busy} onClick={start}>
                Empezar la conversación
              </button>
            </>
          )}
        </section>
      )}
    </main>
  );
}

/** Steps 2 and 3: the chat with the assistant, and its proposal beside it. */
function Conversation(props: { setup: Setup }) {
  const { setup } = props;
  const { running } = setup;
  const [draft, setDraft] = useState(() => {
    try {
      return localStorage.getItem(DRAFT_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, draft);
    } catch {}
  }, [draft]);
  useLayoutEffect(() => end.current?.scrollIntoView({ block: 'end' }), [setup.messages.length, running?.steps.length, !!running]);

  const send = async () => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/message', { body });
      setDraft('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };
  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('/api/create', {});
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {}
      location.href = `/p/${id}/#/chat`;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const reset = async () => {
    if (!confirm('¿Empezar de nuevo? Se olvida esta conversación y su propuesta. En la carpeta no se ha escrito nada.')) return;
    await api('/api/reset', {});
  };
  const queued = running ? setup.messages.filter((m) => m.author === 'human' && Date.parse(m.at) > Date.parse(running.startedAt)) : [];

  return (
    <main class="newp">
      <section class="newp-chat">
        <div class="chat-bar">
          <span class="meta">
            <code>{setup.folder.folder}</code> · {setup.folder.empty ? 'proyecto nuevo' : 'proyecto que ya existe'}
          </span>
          <button onClick={reset}>Empezar de nuevo</button>
        </div>
        <div class="chat chat-log" aria-live="polite">
          {setup.messages.map((m) => (
            <div
              class={`bubble ${m.author === 'human' ? 'right' : 'left'} ${m.error ? 'chat-error' : ''} ${queued.includes(m) ? 'queued' : ''}`}
              style={{ '--c': m.author === 'human' ? 'var(--human, #c99a06)' : 'var(--accent)' } as any}
              key={m.id}
            >
              <div class="bubble-head">
                <strong>{m.author === 'human' ? 'Tú' : 'Asistente'}</strong>
                <span class="meta">
                  {clock(m.at)}
                  {queued.includes(m) ? ' · lo leerá al terminar' : ''}
                </span>
              </div>
              {m.error ? <p class="meta">No ha podido responder: {m.body}</p> : <Markdown text={m.body} />}
              {m.steps.length > 0 && <Steps steps={m.steps} />}
            </div>
          ))}
          {running && (
            <div class="bubble left thinking" style={{ '--c': 'var(--accent)' } as any}>
              <div class="bubble-head">
                <strong>Asistente</strong>
                <span class="meta">
                  <span class="dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>{' '}
                  {running.steps.length ? 'mirando la carpeta' : 'pensando'} · {duration(running.startedAt, null)}
                </span>
                <button class="link" onClick={() => api('/api/cancel', {})}>
                  Cancelar
                </button>
              </div>
              {running.steps.length > 0 && (
                <ol class="chat-steps live" start={Math.max(1, running.steps.length - 4)}>
                  {running.steps.slice(-5).map((s, i) => (
                    <li key={running.steps.length - 5 + i}>{s}</li>
                  ))}
                </ol>
              )}
            </div>
          )}
          <div ref={end} />
        </div>
        <form
          class="chat-compose"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          {error && <p class="error">{error}</p>}
          <textarea
            ref={input}
            rows={3}
            value={draft}
            placeholder="Responde al asistente, o dícteselo con 🎤… (Intro envía, Mayús+Intro salta de línea)"
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div class="compose-actions">
            <DictateButton value={draft} onChange={setDraft} onError={setError} disabled={busy} />
            <button class="primary" type="submit" disabled={!draft.trim() || busy}>
              Enviar
            </button>
          </div>
        </form>
      </section>
      <ProposalCard setup={setup} busy={busy} onCreate={create} />
    </main>
  );
}

function ProposalCard(props: { setup: Setup; busy: boolean; onCreate: () => void }) {
  const { proposal, proposalError, running } = props.setup;
  return (
    <aside class="newp-proposal">
      <h2>Propuesta</h2>
      {!proposal ? (
        <p class="meta">Cuando el asistente entienda el proyecto, propondrá aquí el equipo. Lo podrás cambiar hablando con él.</p>
      ) : (
        <>
          <h3>{proposal.name}</h3>
          {proposal.summary && <p>{proposal.summary}</p>}
          <ol class="newp-agents">
            {proposal.agents.map((a) => (
              <li key={a.id}>
                <div class="newp-agent-head">
                  <strong>{a.name}</strong> <code>{a.id}</code>
                  {a.model && (
                    <span class="badge" title="Con qué modelo de Claude trabaja (se puede cambiar en la pestaña Agentes)">
                      {a.model[0].toUpperCase() + a.model.slice(1)}
                    </span>
                  )}
                  {proposal.planners.includes(a.id) && (
                    <span class="badge" title="Puede abrir tickets nuevos">
                      {proposal.planners[0] === a.id ? 'planifica · el del chat' : 'planifica'}
                    </span>
                  )}
                </div>
                <p>{a.description}</p>
                {a.owns?.length ? <p class="meta">Suyo: {a.owns.join(', ')}</p> : null}
                <details>
                  <summary class="meta">Sus instrucciones</summary>
                  <Markdown text={a.prompt} />
                </details>
              </li>
            ))}
          </ol>
          {proposal.guide && (
            <details class="newp-guide">
              <summary class="meta">La guía del proyecto (docs/foreman.md)</summary>
              <Markdown text={proposal.guide} />
            </details>
          )}
        </>
      )}
      {proposalError && <p class="error">La última propuesta no era válida: {proposalError}</p>}
      <button class="primary" disabled={!proposal || !!running || props.busy} onClick={props.onCreate}>
        Crear el proyecto
      </button>
      <p class="meta">
        Escribe <code>foreman.json</code> y <code>docs/foreman.md</code> en la carpeta (sin sobrescribir nada), lo añade a Foreman y abre su
        panel. Nadie despliega ni hace <code>git push</code>.
      </p>
    </aside>
  );
}
