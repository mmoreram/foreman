import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { bucket } from './advisors.tsx';
import { DictateButton } from './dictation.tsx';
import { Markdown } from './markdown.tsx';
import { FormAnswersView, FormFields, missingText, useForm, withoutJson } from './form.tsx';
import { ago, api, BASE, Chip, clock, duration, PEOPLE, type ChatConversation, type ChatMessage, type ChatRun, type State } from './shared.tsx';

/** A watch the Chat put on tickets (watch_tickets): it wakes it when they close. */
type Watch = { id: number; tickets: number[]; mode: 'all' | 'any'; instruction: string; createdAt: string };
type View = { conversation: ChatConversation; messages: ChatMessage[]; watches: Watch[]; running: ChatRun | null; compacting?: boolean; compactAt?: number | null };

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

      <section class={`advisor-chat ${current != null && shown ? 'with-head' : ''}`}>
        {/* Out of the scroll: the title and how full the context is stay in sight. */}
        {current != null && shown && (
          <div class="chat-head">
            <h2 class="advisor-title">{shown.conversation.title}</h2>
            <ContextMeter
              conversation={shown.conversation}
              compacting={shown.compacting}
              compactAt={shown.compactAt}
              running={!!running}
              endpoint={`/api/chat/c/${shown.conversation.id}`}
              onChange={setView}
            />
          </div>
        )}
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
              {withCompactions(shown.messages, shown.conversation.compactions).map((m) =>
                'trigger' in m ? (
                  <CompactedLine key={`c${m.at}`} c={m} />
                ) : m.author === 'foreman' ? (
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
  // From the Council (council.ts): a topic, or what is said in a group, with a way to it.
  const council = !!m.via?.startsWith('council');
  const group = council ? m.body.match(/grupo G(\d+)/i)?.[1] : undefined;
  return (
    <div class={`chat-note ${watch ? 'watch' : ''} ${council ? 'council' : ''}`}>
      <span class="meta">
        {council ? 'Del Consejo' : watch ? 'Aviso que pidió el Chat' : 'Del tablero'} · {clock(m.at)} ({ago(m.at)})
        {council && (
          <>
            {' · '}
            <a href={group ? `/#/consejo/g/${group}` : '/#/consejo'}>{group ? `Ver el grupo G${group}` : 'Ver el Consejo'}</a>
          </>
        )}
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

const tokens = (n: number) => n.toLocaleString('es-ES');

export type Compaction = { trigger: 'manual' | 'auto'; before: number; after: number; at: string };

/** A conversation's messages with its compactions in between, at their time (the Chat's and an advisor's). */
export function withCompactions<M extends { at: string }>(messages: M[], compactions: Compaction[] | undefined): (M | Compaction)[] {
  const list: (M | Compaction)[] = [...messages];
  for (const c of compactions ?? []) {
    const i = list.findIndex((m) => m.at > c.at);
    list.splice(i < 0 ? list.length : i, 0, c);
  }
  return list;
}

/** Where a conversation was compacted, in its timeline. */
export function CompactedLine({ c }: { c: Compaction }) {
  return (
    <p class="chat-compacted">
      Conversación compactada {c.trigger === 'manual' ? 'a mano' : 'sola'}: de {tokens(c.before)} a {tokens(c.after)} tokens · {clock(c.at)}
    </p>
  );
}

/**
 * How full the conversation's context is, beside its title: quiet most of the time, amber near
 * the point where it compacts, red past it. It opens to compact now and to choose whether it
 * compacts by itself.
 */
export function ContextMeter(props: {
  conversation: { id: number; context?: { tokens: number; window: number; at: string } | null; autoCompact?: boolean };
  compacting?: boolean;
  compactAt?: number | null;
  running: boolean;
  /** The conversation's API: it posts `compact` and `autocompact` under it, and gets its view back. */
  endpoint: string;
  onChange: (v: any) => void;
}) {
  const c = props.conversation;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  // Fixed to the pill: the conversation scrolls and would cut it.
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const toggle = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
    setOpen(!open);
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => (document.removeEventListener('mousedown', away), document.removeEventListener('keydown', esc));
  }, [open]);
  const at = props.compactAt ?? null;
  const ctx = c.context;
  const pct = ctx ? Math.min(100, Math.round((ctx.tokens / ctx.window) * 100)) : null;
  // Where it compacts: the project's threshold when it does it by itself; otherwise close to the model's limit.
  const limit = c.autoCompact !== false && at ? at : 90;
  const tone = pct == null ? '' : pct >= limit ? 'over' : pct >= limit * 0.8 ? 'near' : '';
  const act = async (path: string, body: unknown) => {
    setError('');
    try {
      props.onChange(await api(`${props.endpoint}/${path}`, body));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div class="ctx-meter" ref={box}>
      <button
        class={`ctx-pill ${tone}`}
        onClick={toggle}
        aria-expanded={open}
        title={ctx ? `${tokens(ctx.tokens)} de ${tokens(ctx.window)} tokens de contexto` : 'Todavía no ha respondido: no hay contexto que medir'}
      >
        {props.compacting ? (
          <>
            <span class="spinner" aria-hidden="true" /> Compactando…
          </>
        ) : (
          <>
            <span class="ctx-bar" aria-hidden="true">
              <span style={{ width: `${pct ?? 0}%` }} />
            </span>
            Contexto {pct == null ? '—' : `${pct} %`}
          </>
        )}
      </button>
      {open && (
        <div class="ctx-pop" role="dialog" aria-label="Contexto de la conversación" style={pos ? { top: `${pos.top}px`, right: `${pos.right}px` } : undefined}>
          {/* How full it is, big: the bar in its colour, with where it compacts by itself. */}
          <div class={`ctx-big ${tone}`}>
            <div class="ctx-big-head">
              <strong>{pct == null ? '—' : `${pct} %`}</strong>
              <span class="meta">del contexto</span>
            </div>
            <div class="ctx-big-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0} aria-label="Contexto ocupado">
              <span style={{ width: `${pct ?? 0}%` }} />
              {c.autoCompact !== false && at ? <i style={{ left: `${at}%` }} title={`Aquí compacta sola: ${at} %`} /> : null}
            </div>
            {c.autoCompact !== false && at ? <span class="meta ctx-big-mark">Compacta sola al {at} %</span> : null}
          </div>
          <p>
            {ctx ? (
              <>
                <strong>{tokens(ctx.tokens)}</strong> de {tokens(ctx.window)} tokens ({pct} %), tras su última respuesta.
              </>
            ) : (
              'Aún no ha respondido nada en esta conversación.'
            )}
          </p>
          <button class="primary" disabled={!ctx || props.running || !!props.compacting} onClick={() => act('compact', {})}>
            {props.compacting ? 'Compactando…' : 'Compactar ahora'}
          </button>
          {props.running && <p class="meta">Se puede compactar cuando termine de responder.</p>}
          <label class="check">
            <input type="checkbox" checked={c.autoCompact !== false} onChange={(e) => act('autocompact', { on: (e.target as HTMLInputElement).checked })} />
            Compactar sola{at ? ` al ${at} %` : ''}
          </label>
          <p class="meta">
            Compactar resume la conversación para dejar sitio: sigue sabiendo de qué hablabais, pero pierde detalles. Sin marcar, solo se compacta cuando lo pidas o al llegar al límite del modelo, cuando no queda otra.
          </p>
          {error && <p class="error">{error}</p>}
        </div>
      )}
    </div>
  );
}
