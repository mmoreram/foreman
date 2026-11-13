import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { bucket } from './advisors.tsx';
import { DictateButton } from './dictation.tsx';
import { Markdown } from './markdown.tsx';
import { FormAnswersView, FormFields, missingText, useForm, withoutJson } from './form.tsx';
import { ago, api, BASE, Chip, clock, duration, PEOPLE, type ChatConversation, type ChatMessage, type ChatRun, type State } from './shared.tsx';

/** A watch the Chat put on tickets (watch_tickets): it wakes it when they close. */
type Watch = { id: number; tickets: number[]; mode: 'all' | 'any'; instruction: string; createdAt: string };
type View = { conversation: ChatConversation; messages: ChatMessage[]; watches: Watch[]; running: ChatRun | null };

const STARTERS = ['¿Cómo va el proyecto? Resúmeme lo que está en marcha y lo que espera algo de mí.', 'Quiero que el equipo haga esto: ', 'Revisa esta idea antes de ponerla en marcha: '];

/**
 * The person's direct chat with the orchestrator, in conversations: saved ones on the left (the
 * pinned ones first), the open one on the right. `conversation`: 0 is a new one, and null (just
 * opening the Chat) opens the latest.
 */
export function ChatView(props: { state: State; version: number; conversation: number | null; go: (conversation: number | null) => void }) {
  const { state } = props;
  const agent = state.chat.agent;
  const current = props.conversation || null;
  const [list, setList] = useState<ChatConversation[] | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const draftKey = `chat-draft${BASE}:${current ?? 'new'}`;
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api<ChatConversation[]>('/api/chat').then(setList, (e) => setError((e as Error).message));
  }, [props.version]);
  // Opening the Chat opens its latest conversation (replacing the history entry, so Back still works).
  useEffect(() => {
    if (props.conversation === null && list?.length) {
      const latest = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      location.replace(location.hash.replace(/^#\/chat/, `#/chat/c/${latest.id}`) || `#/chat/c/${latest.id}`);
    }
  }, [props.conversation, list]);
  useEffect(() => {
    if (current == null) return setView(null);
    api<View>(`/api/chat/c/${current}`).then(setView, (e) => setError((e as Error).message));
  }, [props.version, current]);
  useEffect(() => {
    try {
      setDraft(localStorage.getItem(draftKey) ?? '');
    } catch {
      setDraft('');
    }
    setError(null);
    input.current?.focus();
  }, [draftKey]);
  useEffect(() => {
    try {
      if (draft) localStorage.setItem(draftKey, draft);
      else localStorage.removeItem(draftKey);
    } catch {}
  }, [draft]);
  const shown = view && view.conversation.id === current ? view : null;
  const running = shown?.running ?? null;
  // Looking at a conversation is reading it (not while the tab is in the background).
  const unread = !!shown?.conversation.unread;
  useEffect(() => {
    if (!unread || !shown) return;
    const read = () => !document.hidden && api(`/api/chat/c/${shown.conversation.id}/read`, {}).catch(() => {});
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [unread, shown?.conversation.id]);
  // Stay at the bottom, like any messaging app.
  useLayoutEffect(() => end.current?.scrollIntoView({ block: 'end' }), [shown?.messages.length, running?.steps.length, !!running, current]);

  if (!agent) return <p class="empty">El chat habla con el primer planificador del proyecto, y no hay ninguno.</p>;
  const who = PEOPLE.get(agent)?.name ?? agent;

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      if (current == null) {
        const c = await api<ChatConversation>('/api/chat', { body });
        setDraft('');
        props.go(c.id);
      } else {
        setView(await api<View>(`/api/chat/c/${current}/send`, { body }));
        setDraft('');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };
  const act = async (c: ChatConversation, action: 'rename' | 'pin' | 'remove') => {
    try {
      if (action === 'rename') {
        const title = prompt('Título de la conversación', c.title);
        if (!title?.trim() || title.trim() === c.title) return;
        await api(`/api/chat/c/${c.id}/rename`, { title });
      } else if (action === 'pin') {
        await api(`/api/chat/c/${c.id}/pin`, { pinned: !c.pinned });
      } else {
        if (!confirm(`¿Borrar la conversación «${c.title}»? No se puede deshacer. Los tickets y las tareas que salieron de ella se quedan.`)) return;
        setList(await api<ChatConversation[]>(`/api/chat/c/${c.id}/remove`, {}));
        if (c.id === current) props.go(null);
        return;
      }
      setList(await api<ChatConversation[]>('/api/chat'));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const groups: [string, ChatConversation[]][] = [];
  for (const c of list ?? []) {
    const b = c.pinned ? 'Fijadas' : bucket(c.updatedAt);
    if (groups.at(-1)?.[0] !== b) groups.push([b, []]);
    groups.at(-1)![1].push(c);
  }
  // Messages sent while it is answering wait for the next turn.
  const queued = running && shown ? shown.messages.filter((m) => m.author === 'human' && Date.parse(m.at) > Date.parse(running.startedAt)) : [];

  return (
    <main class="advisor-view chat-convs-view" style={{ '--c': PEOPLE.get(agent)?.color } as any}>
      <aside class="advisor-side">
        <div class="advisor-who">
          <Chip id={agent} />
          <span class="meta">Recuerda cada conversación; lo del tablero lo abre como tickets.</span>
        </div>
        <button class={`advisor-new ${current == null ? 'active' : ''}`} onClick={() => props.go(0)}>
          + Conversación nueva
        </button>
        <nav class="advisor-convs" aria-label="Conversaciones guardadas">
          {list?.length === 0 && <p class="meta">Aún no hay conversaciones. Empieza una a la derecha.</p>}
          {groups.map(([label, items]) => (
            <section key={label}>
              <h3>{label}</h3>
              <ul>
                {items.map((c) => (
                  <li key={c.id} class={`${c.id === current ? 'active' : ''} ${c.pinned ? 'pinned' : ''}`}>
                    <a href={`#/chat/c/${c.id}`} title={`${c.title}\nÚltimo mensaje ${ago(c.updatedAt)}`}>
                      <span class="advisor-conv-title">{c.title}</span>
                      {c.running ? <span class="spinner" aria-label="respondiendo" /> : c.unread ? <span class="advisor-unread" aria-label="respuesta sin leer" /> : null}
                    </a>
                    <span class="advisor-conv-actions">
                      <button class="link" onClick={() => act(c, 'pin')} title={c.pinned ? 'Dejar de fijarla' : 'Fijarla arriba'} aria-label={c.pinned ? 'Dejar de fijarla' : 'Fijarla arriba'} aria-pressed={c.pinned}>
                        <PinIcon on={c.pinned} />
                      </button>
                      <button class="link" onClick={() => act(c, 'rename')} title="Cambiar el título" aria-label="Cambiar el título">
                        ✎
                      </button>
                      <button class="link" onClick={() => act(c, 'remove')} title="Borrar la conversación" aria-label="Borrar la conversación">
                        ×
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </aside>

      <section class="advisor-chat">
        <div class="chat chat-log" aria-live="polite">
          {current == null ? (
            <div class="advisor-start">
              <h2>Habla con {who}</h2>
              <p class="meta">Una conversación nueva empieza de cero: no recuerda las otras. Lo que haya que hacer en el tablero, lo abre como tickets.</p>
              <div class="advisor-starters">
                {STARTERS.map((s) => (
                  <button key={s} onClick={() => (setDraft(s), input.current?.focus())}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : !shown ? (
            <p class="meta">{error ?? 'Cargando…'}</p>
          ) : (
            <>
              <h2 class="advisor-title">{shown.conversation.title}</h2>
              {shown.messages.map((m) =>
                m.author === 'foreman' ? (
                  <BoardNote key={m.id} message={m} />
                ) : (
                <div
                  class={`bubble ${m.author === 'human' ? 'right' : 'left'} ${m.error ? 'chat-error' : ''} ${queued.includes(m) ? 'queued' : ''} ${m.via ? 'via-advisor' : ''}`}
                  style={{ '--c': PEOPLE.get(m.via ?? m.author)?.color } as any}
                  key={m.id}
                >
                  <div class="bubble-head">
                    <Chip id={m.via ?? m.author} />
                    {m.via && <span class="meta">consejero, con tu permiso</span>}
                    <span class="meta">
                      {clock(m.at)} ({ago(m.at)}){queued.includes(m) ? ' · lo leerá al terminar' : ''}
                    </span>
                  </div>
                  {m.error ? <p class="meta">No ha podido responder: {m.body}</p> : <Markdown text={m.via ? m.body.replace(/^Mensaje del consejero[^\n]*\n+/, '') : m.author === 'human' ? withoutJson(m.body) : m.body} />}
                  {m.form && (m.answers ? <FormAnswersView form={m.form} answers={m.answers} /> : <ChatForm message={m} onSent={setView} />)}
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
                    <button class="link" onClick={() => api(`/api/chat/c/${shown.conversation.id}/cancel`, {})}>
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
            </>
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
          {shown && shown.watches.length > 0 && <Watches watches={shown.watches} onChange={setView} />}
          {error && shown && <p class="error">{error}</p>}
          <textarea
            ref={input}
            rows={3}
            value={draft}
            placeholder={`${current == null ? 'Empieza una conversación con' : 'Escribe a'} ${who}… (Intro envía, Mayús+Intro salta de línea)`}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div class="advisor-send">
            <DictateButton value={draft} onChange={setDraft} onError={(m) => setError(m)} disabled={sending} />
            <button class="primary" type="submit" disabled={!draft.trim() || sending}>
              Enviar
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

/** A pushpin: pinned conversations stay at the top. */
function PinIcon(props: { on: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <path
        d="M9.8 1.8 14.2 6.2l-1.4.5-2.6 2.6.3 3.1-1.3 1.3-2.6-2.6L3 14.7l-.7-.7 3.6-3.6-2.6-2.6 1.3-1.3 3.1.3 2.6-2.6z"
        fill={props.on ? 'currentColor' : 'none'}
        stroke="currentColor"
        stroke-width="1.2"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** A form the Chat put on its answer: sent, it reaches the Chat as your message. */
function ChatForm(props: { message: ChatMessage; onSent: (view: View) => void }) {
  const m = props.message;
  const form = useForm(m.form, m.id);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      props.onSent(await api<View>(`/api/chat/form/${m.id}`, { form: form.values, body: note }));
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

/**
 * Foreman's own lines in a conversation: a ticket the Chat opened has closed (a note it reads with
 * the next message), or a watch it put has fired (and woken it).
 */
function BoardNote(props: { message: ChatMessage }) {
  const m = props.message;
  const watch = m.via === 'watch';
  return (
    <div class={`chat-note ${watch ? 'watch' : ''}`}>
      <span class="meta">
        {watch ? 'Aviso que pidió el Chat' : 'Del tablero'} · {clock(m.at)} ({ago(m.at)})
      </span>
      <Markdown text={watch ? m.body.replace(/\n\nDijiste que entonces harías esto: [\s\S]*$/, '') : m.body} />
    </div>
  );
}

/** What the Chat is waiting on in this conversation, each with «Quitar». */
function Watches(props: { watches: Watch[]; onChange: (v: View) => void }) {
  const tickets = (w: Watch) => w.tickets.map((id) => `#${id}`).join(', ');
  return (
    <ul class="chat-watches" aria-label="Avisos que espera">
      {props.watches.map((w) => (
        <li key={w.id} title={w.instruction}>
          <span>
            Esperando a {tickets(w)}
            {w.tickets.length > 1 ? (w.mode === 'any' ? ' (el primero)' : ' (todos)') : ''}: <span class="meta">{w.instruction}</span>
          </span>
          <button class="link" onClick={() => api<View>(`/api/chat/watches/${w.id}/cancel`, {}).then(props.onChange)}>
            Quitar
          </button>
        </li>
      ))}
    </ul>
  );
}
