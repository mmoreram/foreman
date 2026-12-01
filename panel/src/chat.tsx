import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { bucket } from './advisors.tsx';
import { Markdown } from './markdown.tsx';
import { FormAnswersView, FormFields, missingText, useForm, withoutJson } from './form.tsx';
import { ago, api, BASE, Chip, clock, duration, PEOPLE, url, type ChatConversation, type ChatFile, type ChatMessage, type ChatRun, type State } from './shared.tsx';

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
  // Files to send with the next message: picked with the clip, pasted, or dropped on the chat.
  const [files, setFiles] = useState<File[]>([]);
  const [dropping, setDropping] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const addFiles = (list: FileList | File[] | null | undefined) => {
    const add = Array.from(list ?? []);
    if (!add.length) return;
    const next = [...files, ...add];
    const big = add.find((f) => f.size > CHAT_FILES.bytes);
    if (big) return setError(`«${big.name}» pasa de ${CHAT_FILES.bytes / 1024 / 1024} MB`);
    if (next.length > CHAT_FILES.perMessage) return setError(`Como mucho ${CHAT_FILES.perMessage} adjuntos por mensaje.`);
    if (next.reduce((n, f) => n + f.size, 0) > CHAT_FILES.total) return setError(`Los adjuntos de un mensaje no pueden pasar de ${CHAT_FILES.total / 1024 / 1024} MB en total.`);
    setError(null);
    setFiles(next);
  };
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
    if ((!body && !files.length) || sending) return;
    setSending(true);
    setError(null);
    try {
      const payload = { body, files: await Promise.all(files.map(encodeFile)) };
      if (current == null) {
        const c = await api<ChatConversation>('/api/chat', payload);
        setDraft('');
        setFiles([]);
        props.go(c.id);
      } else {
        setView(await api<View>(`/api/chat/c/${current}/send`, payload));
        setDraft('');
        setFiles([]);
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
  // Messages sent while it is answering reach it in the same turn; only those that came after it finished wait for the next one.
  const queued = running && shown ? shown.messages.filter((m) => m.author === 'human' && Date.parse(m.at) > Date.parse(running.startedAt) && !running.took?.includes(m.id)) : [];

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

      <section
        class={`advisor-chat ${current != null && shown ? 'with-head' : ''} ${dropping ? 'dropping' : ''}`}
        onDragOver={(e) => {
          if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
        onDrop={(e) => {
          if (!e.dataTransfer?.files.length) return;
          e.preventDefault();
          setDropping(false);
          addFiles(e.dataTransfer.files);
          input.current?.focus();
        }}
      >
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
                  {!!m.files?.length && <MessageFiles message={m} />}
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
          {error && <p class="error">{error}</p>}
          {files.length > 0 && (
            <ul class="chat-attach-list" aria-label="Adjuntos del mensaje">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`}>
                  <span class="chat-attach-name" title={f.name}>
                    {f.name}
                  </span>
                  <span class="meta">{fileSize(f.size)}</span>
                  <button type="button" class="link" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Quitar ${f.name}`}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={input}
            rows={3}
            value={draft}
            placeholder={`${current == null ? 'Empieza una conversación con' : 'Escribe a'} ${who}… (Intro envía, Mayús+Intro salta de línea)`}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onPaste={(e) => {
              // A screenshot or a file copied: it goes as an attachment, not as text.
              const pasted = Array.from(e.clipboardData?.files ?? []);
              if (!pasted.length) return;
              e.preventDefault();
              addFiles(pasted.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `pegado-${Date.now()}-${i + 1}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }))));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div class="advisor-send">
            <input ref={picker} type="file" multiple hidden onChange={(e) => (addFiles(e.currentTarget.files), (e.currentTarget.value = ''))} />
            <button type="button" class="chat-attach" onClick={() => picker.current?.click()} disabled={sending} title="Adjuntar ficheros (también puedes pegarlos o arrastrarlos aquí)" aria-label="Adjuntar ficheros">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" />
              </svg>
              Adjuntar
            </button>
            <button class="primary" type="submit" disabled={(!draft.trim() && !files.length) || sending}>
              Enviar
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

/** What the person can attach to a message: the same limits as the server (CHAT_FILES in src/bus.ts). */
const CHAT_FILES = { perMessage: 10, bytes: 25 * 1024 * 1024, total: 50 * 1024 * 1024 };

const fileSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A picked file, as the API takes it: its name, its type and its bytes in base64. */
function encodeFile(f: File): Promise<{ name: string; type: string; data: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: f.name, type: f.type || 'application/octet-stream', data: String(r.result).replace(/^data:[^,]*,/, '') });
    r.onerror = () => reject(new Error(`No he podido leer «${f.name}».`));
    r.readAsDataURL(f);
  });
}

/** A message's attachments: images as thumbnails (open them full size), the rest to download. */
function MessageFiles(props: { message: ChatMessage }) {
  const files = props.message.files ?? [];
  const href = (i: number) => url(`/api/chat/files/${props.message.id}/${i}`);
  const image = (f: ChatFile) => /^image\/(png|jpeg|gif|webp)$/.test(f.type);
  const video = (f: ChatFile) => /^video\/(mp4|quicktime|webm)$/.test(f.type) || /\.(mp4|m4v|mov|webm)$/i.test(f.name);
  return (
    <div class="chat-files">
      {files.map((f, i) =>
        video(f) ? (
          <video class="chat-file-video" src={href(i)} controls playsInline preload="metadata" key={i} title={`${f.name} · ${fileSize(f.size)}`} />
        ) : image(f) ? (
          <a class="chat-file-image" href={href(i)} target="_blank" rel="noopener" key={i} title={`${f.name} · ${fileSize(f.size)}`}>
            <img src={href(i)} alt={f.name} loading="lazy" />
          </a>
        ) : (
          <a class="chat-file" href={href(i)} download={f.name} key={i} title="Descargar">
            <span class="chat-attach-name">{f.name}</span>
            <span class="meta">{fileSize(f.size)}</span>
          </a>
        ),
      )}
    </div>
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
  // A permission she granted or denied (permissions.ts): it wakes the Chat, like a watch.
  const permission = m.via === 'permission';
  // The last ticket the conversation had open has closed: it wakes the Chat without a watch.
  const closed = m.via === 'closed';
  // From the Council (council.ts): a topic, or what is said in a group, with a way to it.
  const council = !!m.via?.startsWith('council');
  const group = council ? m.body.match(/grupo G(\d+)/i)?.[1] : undefined;
  return (
    <div class={`chat-note ${watch || permission || closed ? 'watch' : ''} ${council ? 'council' : ''}`}>
      <span class="meta">
        {council ? 'Del Consejo' : watch ? 'Aviso que pidió el Chat' : permission ? 'Tu permiso' : closed ? 'Del tablero · era el último abierto' : 'Del tablero'} · {clock(m.at)} ({ago(m.at)})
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
