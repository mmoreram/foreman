import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { FormAnswersView, FormFields, missingText, useForm, withoutJson } from './form.tsx';
import { ago, api, BASE, Chip, clock, duration, PEOPLE, type ChatMessage, type State } from './shared.tsx';

/** The person's direct chat with the orchestrator, outside the tickets. */
export function ChatView(props: { state: State; version: number }) {
  const { state } = props;
  const agent = state.chat.agent;
  const running = state.chat.running;
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [draft, setDraft] = useState(() => {
    try {
      return localStorage.getItem(`chat-draft${BASE}`) ?? '';
    } catch {
      return '';
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api<ChatMessage[]>('/api/chat').then(setMessages, (e) => setError(e.message));
  }, [props.version]);
  useEffect(() => {
    try {
      localStorage.setItem(`chat-draft${BASE}`, draft);
    } catch {}
  }, [draft]);
  useEffect(() => input.current?.focus(), []);
  // Looking at the chat is reading it (not while the tab is in the background).
  const unread = state.chat.unread ?? 0;
  useEffect(() => {
    const read = () => !document.hidden && unread > 0 && api('/api/chat/read', {}).catch(() => {});
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [unread]);
  // Stay at the bottom, like any messaging app.
  useLayoutEffect(() => end.current?.scrollIntoView({ block: 'end' }), [messages?.length, running?.steps.length, !!running]);

  if (!agent) return <p class="empty">El chat habla con el primer planificador de agents.json, y no hay ninguno.</p>;

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      setMessages(await api<ChatMessage[]>('/api/chat', { body }));
      setDraft('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };
  const reset = async () => {
    if (!confirm(`¿Empezar una conversación nueva? ${PEOPLE.get(agent)?.name ?? agent} olvidará lo hablado hasta ahora (el historial se queda aquí).`)) return;
    setMessages(await api<ChatMessage[]>('/api/chat/reset', {}));
  };
  // Everything before the last «conversación nueva» belongs to old conversations.
  const lastMark = messages ? messages.map((m) => m.author).lastIndexOf('system') : -1;
  const clearOld = async () => {
    if (!confirm(`¿Borrar las conversaciones antiguas? Se queda solo la conversación actual. No se puede deshacer.`)) return;
    try {
      setMessages(await api<ChatMessage[]>('/api/chat/clear', {}));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // Messages sent while it is answering wait for the next turn.
  const queued = running && messages ? messages.filter((m) => m.author === 'human' && Date.parse(m.at) > Date.parse(running.startedAt)) : [];

  return (
    <main class="chat-view">
      <div class="chat-bar">
        <span>
          Hablas con <Chip id={agent} />
        </span>
        <span class="meta">Recuerda la conversación. Lo que haya que hacer en el tablero, lo abre como tickets.</span>
        {lastMark > 0 && (
          <button onClick={clearOld} title="Borra los mensajes de antes de la última «Conversación nueva»">
            Limpiar conversaciones antiguas
          </button>
        )}
        <button onClick={reset} disabled={!messages?.length}>
          Conversación nueva
        </button>
      </div>

      <section class="chat chat-log" aria-live="polite">
        {!messages && !error && <p class="meta">Cargando…</p>}
        {messages?.length === 0 && (
          <p class="empty">Escríbele lo que quieras: preguntarle cómo va algo, pedirle que reparta un trabajo entre los agentes o que revise una idea.</p>
        )}
        {messages?.map((m) =>
          m.author === 'system' ? (
            <div class="chat-divider" key={m.id}>
              <span>
                {m.body} · {clock(m.at)}
              </span>
            </div>
          ) : (
            <div
              class={`bubble ${m.author === 'human' ? 'right' : 'left'} ${m.error ? 'chat-error' : ''} ${queued.includes(m) ? 'queued' : ''}`}
              style={{ '--c': PEOPLE.get(m.author)?.color } as any}
              key={m.id}
            >
              <div class="bubble-head">
                <Chip id={m.author} />
                <span class="meta">
                  {clock(m.at)} ({ago(m.at)}){queued.includes(m) ? ' · lo leerá al terminar' : ''}
                </span>
              </div>
              {m.error ? <p class="meta">No ha podido responder: {m.body}</p> : <Markdown text={m.author === 'human' ? withoutJson(m.body) : m.body} />}
              {m.form && (m.answers ? <FormAnswersView form={m.form} answers={m.answers} /> : <ChatForm message={m} onSent={setMessages} />)}
              {m.steps.length > 0 && <Steps steps={m.steps} />}
            </div>
          ),
        )}
        {running && (
          <div class="bubble left thinking" style={{ '--c': PEOPLE.get(agent)?.color } as any}>
            <div class="bubble-head">
              <Chip id={agent} />
              <span class="meta">
                <span class="dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>{' '}
                {running.steps.length ? 'trabajando' : 'pensando'} · {duration(running.startedAt, null)}
              </span>
              <button class="link" onClick={() => api('/api/chat/cancel', {})}>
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
      </section>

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
          placeholder={`Escribe a ${PEOPLE.get(agent)?.name ?? agent}… (Intro envía, Mayús+Intro salta de línea)`}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button class="primary" type="submit" disabled={!draft.trim() || sending}>
          Enviar
        </button>
      </form>
    </main>
  );
}

/** A form the Chat put on its answer: sent, it reaches the Chat as your message. */
function ChatForm(props: { message: ChatMessage; onSent: (messages: ChatMessage[]) => void }) {
  const m = props.message;
  const form = useForm(m.form, m.id);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      props.onSent(await api<ChatMessage[]>(`/api/chat/${m.id}/form`, { form: form.values, body: note }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="form-box chat-form">
      <FormFields form={m.form!} values={form.values} set={form.set} disabled={busy} />
      <textarea rows={2} value={note} placeholder="Una nota (opcional)" disabled={busy} onInput={(e) => setNote(e.currentTarget.value)} />
      {error && <p class="error">{error}</p>}
      <div class="actions">
        <button class="primary" disabled={busy || form.missing.length > 0} title={missingText(form.missing) || undefined} onClick={submit}>
          {m.form!.submit || 'Enviar'}
        </button>
      </div>
    </div>
  );
}

export function Steps({ steps }: { steps: string[] }) {
  return (
    <details class="chat-steps-box">
      <summary class="meta">
        {steps.length} {steps.length === 1 ? 'acción' : 'acciones'}
      </summary>
      <ol class="chat-steps">
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </details>
  );
}
