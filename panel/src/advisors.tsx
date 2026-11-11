import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Steps } from './chat.tsx';
import { DictateButton } from './dictation.tsx';
import { Markdown } from './markdown.tsx';
import {
  ago,
  api,
  BASE,
  clock,
  duration,
  PEOPLE,
  type Advisor,
  type AdvisorDocument,
  type AdvisorMessage,
  type AdvisorRun,
  type AdvisorSummary,
  type ChatMode,
  type Conversation,
  type Proposal,
  type WebBlock,
  type SpecDoc,
  type State,
  useDropdown,
} from './shared.tsx';

/** A chess pawn: the mark of an advisor, someone who thinks with you rather than works the board. */
export function Pawn(props: { size?: number }) {
  const s = props.size ?? 14;
  return (
    <svg class="pawn" viewBox="0 0 16 16" width={s} height={s} aria-hidden="true">
      <circle cx="8" cy="3.4" r="2.4" fill="currentColor" />
      <rect x="4.9" y="6.1" width="6.2" height="1.4" rx="0.7" fill="currentColor" />
      <path d="M6.4 7.5h3.2c.1 1.9.8 3.4 2.2 4.6H4.2c1.4-1.2 2.1-2.7 2.2-4.6z" fill="currentColor" />
      <rect x="2.8" y="12.4" width="10.4" height="2.4" rx="1" fill="currentColor" />
    </svg>
  );
}

/** Its tab on the top bar: its pawn in its colour, with its name only while you're in it (the rest say it on hover). */
export function AdvisorTab(props: { advisor: AdvisorSummary; active: boolean; wide?: boolean }) {
  const a = props.advisor;
  const title = a.running
    ? `${a.name} está respondiendo`
    : a.proposals
      ? `${a.name} propone pedirle algo al Chat: espera tu permiso`
      : a.unread
        ? `${a.name}: ${a.unread === 1 ? 'una respuesta sin leer' : `${a.unread} conversaciones con respuestas sin leer`}`
        : `Habla con ${a.name}`;
  return (
    <a href={`#/advisor/${a.id}`} class={`advisor-tab ${props.active ? 'active' : ''} ${props.wide ? 'wide-only' : ''}`} style={{ '--c': a.color } as any} title={title} aria-label={title} aria-current={props.active ? 'page' : undefined}>
      <Pawn size={15} />
      {props.active && <span class="advisor-tab-name">{a.name}</span>}
      {a.running > 0 ? <span class="spinner" aria-hidden="true" /> : a.proposals > 0 ? <span class="advisor-asks" aria-hidden="true">!</span> : a.unread > 0 ? <span class="advisor-unread" aria-hidden="true" /> : null}
    </a>
  );
}

/**
 * The advisors on the top bar. Up to four, all as pawns; with more, three pawns (the first ones,
 * with the one you're in always among them) and the rest under «+N ▾», with their names. On a
 * narrower screen the third pawn goes into the menu too.
 */
export function AdvisorBar(props: { advisors: AdvisorSummary[]; active: string | null }) {
  const menu = useDropdown('.advisor-more-menu, .advisor-more', 260);
  const all = props.advisors;
  if (!all.length) return null;
  const SHOWN = 3;
  let shown = all.length <= SHOWN + 1 ? all : all.slice(0, SHOWN);
  const current = all.find((a) => a.id === props.active);
  if (current && !shown.includes(current)) shown = [...shown.slice(0, SHOWN - 1), current];
  const rest = all.filter((a) => !shown.includes(a));
  // The one that goes into the menu on a narrower screen: the last pawn, unless it's the one you're in.
  const third = rest.length ? shown.filter((a) => a !== current)[SHOWN - 1] ?? shown.filter((a) => a !== current).at(-1) : undefined;
  const running = rest.some((a) => a.running > 0);
  const unread = rest.some((a) => a.unread > 0);
  const asks = rest.some((a) => a.proposals > 0);
  return (
    <nav class="advisor-tabs" aria-label="Consejeros">
      {shown.map((a) => (
        <AdvisorTab advisor={a} active={a.id === props.active} key={a.id} wide={a === third} />
      ))}
      {rest.length > 0 && (
        <>
          <button
            ref={menu.button}
            class="advisor-more"
            aria-expanded={menu.open}
            aria-haspopup="menu"
            title={`${rest.length} consejeros más${running ? ': alguno está respondiendo' : asks ? ': alguno espera tu permiso' : unread ? ': alguno tiene respuestas sin leer' : ''}`}
            onClick={menu.toggle}
          >
            <span class="advisor-more-count">+{rest.length}</span>
            {third && <span class="advisor-more-count narrow">+{rest.length + 1}</span>}
            {running ? <span class="spinner" aria-hidden="true" /> : asks ? <span class="advisor-asks" aria-hidden="true">!</span> : unread ? <span class="advisor-unread" aria-hidden="true" /> : null}
            <span aria-hidden="true">▾</span>
          </button>
          {menu.open && (
            <div class="more-menu advisor-more-menu" role="menu" style={menu.style}>
              {(third ? [third, ...rest] : rest).map((a) => (
                <a
                  role="menuitem"
                  href={`#/advisor/${a.id}`}
                  key={a.id}
                  class={a === third ? 'narrow-only' : ''}
                  style={{ '--c': a.color } as any}
                  onClick={() => menu.setOpen(false)}
                >
                  <span class="advisor-more-name">
                    <Pawn size={15} />
                    {a.name}
                  </span>
                  {a.running > 0 ? (
                    <span class="spinner" aria-label="respondiendo" />
                  ) : a.proposals > 0 ? (
                    <span class="advisor-asks" aria-label="espera tu permiso">
                      !
                    </span>
                  ) : a.unread > 0 ? (
                    <span class="advisor-unread" aria-label="sin leer" />
                  ) : null}
                </a>
              ))}
            </div>
          )}
        </>
      )}
    </nav>
  );
}

/** A page with a folded corner: one of the advisor's documents. */
function DocIcon() {
  return (
    <svg class="doc-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4 1.5h5.2L12.5 4.8V14a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
      <path d="M9 1.7V5h3.3M5.5 8h5M5.5 10.5h5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </svg>
  );
}

const STARTERS = [
  'Lee el proyecto y cuéntame qué ves: qué es, para quién, qué le sobra y qué le falta.',
  '¿Qué deberíamos construir en el próximo mes, y por qué eso y no otra cosa?',
  'Quiero decidir una cosa contigo: ',
];

/** «Hoy», «Ayer», «Esta semana», «Este mes», «Antes»: how the list of conversations is split. */
export function bucket(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.floor((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days <= 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  if (days < 7) return 'Esta semana';
  if (days < 31) return 'Este mes';
  return 'Antes';
}

type View = { conversation: Conversation; messages: AdvisorMessage[]; proposals: Proposal[]; webBlocks?: WebBlock[]; tainted?: string[]; running: AdvisorRun | null };

/** A page Foreman kept from the advisor: why, and «Cargarla igualmente». */
function WebBlockCard(props: { block: WebBlock; onView: (v: View) => void }) {
  const b = props.block;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const allow = async () => {
    if (!confirm(`¿Dejar pasar ${b.url}? El consejero la leerá entera, con lo que parecía sospechoso.`)) return;
    setBusy(true);
    setError('');
    try {
      props.onView(await api<View>(`/api/web-blocks/${b.id}/allow`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class={`web-block ${b.status}`}>
      <div class="proposal-head">
        <strong>{b.status === 'blocked' ? 'Foreman ha retenido una página' : 'Página que dejaste pasar'}</strong>
        <span class="meta">
          {clock(b.createdAt)} ({ago(b.createdAt)})
        </span>
      </div>
      <p class="web-block-url">
        <a href={b.url} target="_blank" rel="noopener noreferrer">
          {b.url}
        </a>
      </p>
      {b.reason && <p>{b.reason}</p>}
      {b.fragment && <blockquote class="web-block-fragment">{b.fragment}</blockquote>}
      {b.status === 'blocked' && (
        <div class="actions">
          <button disabled={busy} onClick={allow}>
            Cargarla igualmente
          </button>
          <span class="meta">Parecía traer instrucciones para una IA. Si es un error, déjala pasar y díselo al consejero.</span>
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

/**
 * A proposal of the advisor to ask the Chat for something, in its conversation. Pending: the
 * person sends it (as it is, or after changing it) or discards it. Then: where it went.
 */
function ProposalCard(props: { proposal: Proposal; advisor: AdvisorSummary; onView: (v: View) => void }) {
  const p = props.proposal;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.message);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (what: 'approve' | 'discard') => {
    setBusy(true);
    setError('');
    try {
      props.onView(await api<View>(`/api/proposals/${p.id}/${what}`, what === 'approve' && editing ? { message: text } : {}));
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const status = {
    pending: 'Espera tu permiso',
    approved: 'Enviando al Chat…',
    sent: p.auto ? 'Enviada al Chat por su cuenta' : p.edited ? 'Enviada al Chat con tus cambios' : 'Enviada al Chat',
    discarded: 'Descartada',
    failed: 'No se pudo enviar',
  }[p.status];
  return (
    <div class={`proposal proposal-${p.status}`} style={{ '--c': props.advisor.color } as any}>
      <div class="proposal-head">
        <Pawn size={14} />
        <strong>{props.advisor.name} propone pedirle al Chat:</strong>
        <span class="badge">{status}</span>
        <span class="meta">
          {clock(p.createdAt)} ({ago(p.createdAt)})
        </span>
      </div>
      {editing ? (
        <textarea rows={Math.min(14, Math.max(4, text.split('\n').length + 1))} value={text} onInput={(e) => setText(e.currentTarget.value)} aria-label="Mensaje para el Chat" />
      ) : (
        <div class="proposal-message">
          <Markdown text={p.message} />
        </div>
      )}
      <p class="meta">
        <strong>Por qué:</strong> {p.why}
      </p>
      {p.status === 'pending' && (
        <div class="actions">
          <button class="primary" disabled={busy || (editing && !text.trim())} onClick={() => act('approve')}>
            {editing ? 'Enviar con mis cambios' : 'Enviar al Chat'}
          </button>
          {!editing && (
            <button disabled={busy} onClick={() => setEditing(true)}>
              Editar
            </button>
          )}
          {editing && (
            <button disabled={busy} onClick={() => (setEditing(false), setText(p.message))}>
              Deshacer cambios
            </button>
          )}
          <button disabled={busy} onClick={() => act('discard')}>
            Descartar
          </button>
          <span class="meta">Se abre una conversación nueva en el Chat con este mensaje.</span>
        </div>
      )}
      {p.status === 'sent' && p.chatConversationId && (
        <p class="proposal-where">
          <a href={`#/chat/c/${p.chatConversationId}`}>Ver en el Chat: «{p.chatTitle ?? `conversación ${p.chatConversationId}`}»</a>
        </p>
      )}
      {p.status === 'failed' && p.error && <p class="error">{p.error}</p>}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

/** Talking to an advisor: saved conversations on the left, the open one on the right. */
/**
 * `conversation`: the one open; 0 is a new one, and null (just opening the advisor) opens the
 * latest, or a new one if there are none.
 */
export function AdvisorView(props: {
  state: State;
  version: number;
  advisor: string;
  conversation: number | null;
  /** One of its documents, open between the list and the conversation. */
  doc: string | null;
  go: (conversation: number | null) => void;
  openDoc: (path: string | null) => void;
}) {
  const a = props.state.advisors?.find((x) => x.id === props.advisor);
  // Keyed by advisor, so switching tabs never shows (or opens) another advisor's list.
  const [loaded, setLoaded] = useState<{ advisor: string; items: Conversation[] } | null>(null);
  const list = loaded?.advisor === props.advisor ? loaded.items : null;
  const setList = (items: Conversation[]) => setLoaded({ advisor: props.advisor, items });
  const current = props.conversation || null;
  const [docsLoaded, setDocsLoaded] = useState<{ advisor: string; items: AdvisorDocument[] } | null>(null);
  const docs = docsLoaded?.advisor === props.advisor ? docsLoaded.items : null;
  const [doc, setDoc] = useState<SpecDoc | null>(null);
  const [docError, setDocError] = useState('');
  // Narrow screens show the document or the conversation, with tabs to switch.
  const [pane, setPane] = useState<'doc' | 'chat'>('doc');
  const suffix = props.doc ? `/d/${encodeURIComponent(props.doc)}` : '';
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const draftKey = `advisor-draft${BASE}:${props.advisor}:${current ?? 'new'}`;
  const [draft, setDraft] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!a) return;
    const advisor = a.id;
    api<Conversation[]>(`/api/advisors/${advisor}/conversations`).then((items) => setLoaded({ advisor, items }), (e) => setError((e as Error).message));
  }, [props.version, props.advisor, !!a]);
  // Opening an advisor opens its latest conversation (replacing the history entry, so Back still works).
  useEffect(() => {
    if (props.conversation === null && list?.length) location.replace(`#/advisor/${props.advisor}/c/${list[0].id}${suffix}`);
  }, [props.conversation, list?.[0]?.id, props.advisor]);
  useEffect(() => {
    const advisor = props.advisor;
    api<AdvisorDocument[]>(`/api/advisors/${advisor}/documents`).then((items) => setDocsLoaded({ advisor, items }), () => {});
  }, [props.version, props.advisor]);
  // The document open follows what the advisor writes in it: it reloads with every change.
  useEffect(() => {
    if (!props.doc) return setDoc(null);
    let live = true;
    api<SpecDoc>(`/api/advisors/${props.advisor}/document?path=${encodeURIComponent(props.doc)}`).then(
      (d) => live && (setDoc(d), setDocError('')),
      (e) => live && (setDoc(null), setDocError((e as Error).message)),
    );
    return () => void (live = false);
  }, [props.advisor, props.doc, props.version]);
  useEffect(() => setPane('doc'), [props.doc]);
  useEffect(() => {
    if (current == null) return setView(null);
    api<View>(`/api/conversations/${current}`).then(setView, (e) => setError((e as Error).message));
  }, [props.version, current]);
  useEffect(() => {
    try {
      setDraft(localStorage.getItem(draftKey) ?? '');
    } catch {
      setDraft('');
    }
    setError('');
    input.current?.focus();
  }, [draftKey]);
  useEffect(() => {
    try {
      if (draft) localStorage.setItem(draftKey, draft);
      else localStorage.removeItem(draftKey);
    } catch {}
  }, [draft]);
  // Looking at a conversation is reading it (not while the tab is in the background).
  const unread = !!view?.conversation.unread;
  useEffect(() => {
    if (!unread || !view) return;
    const read = () => !document.hidden && api(`/api/conversations/${view.conversation.id}/read`, {}).catch(() => {});
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [unread, view?.conversation.id]);
  const running = view?.running ?? null;
  useLayoutEffect(() => end.current?.scrollIntoView({ block: 'end' }), [view?.messages.length, running?.steps.length, !!running, current]);

  if (!a) return <p class="empty">Ese consejero ya no existe. Los consejeros se crean en Configuración.</p>;
  const shown = view && view.conversation.id === current ? view : null;

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      if (current == null) {
        const c = await api<Conversation>(`/api/advisors/${a.id}/conversations`, { body });
        setDraft('');
        props.go(c.id);
      } else {
        setView(await api<View>(`/api/conversations/${current}/send`, { body }));
        setDraft('');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };
  const rename = async (c: Conversation) => {
    const title = prompt('Título de la conversación', c.title);
    if (!title?.trim() || title.trim() === c.title) return;
    try {
      await api(`/api/conversations/${c.id}/rename`, { title });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async (c: Conversation) => {
    if (!confirm(`¿Borrar la conversación «${c.title}»? No se puede deshacer. Los documentos que escribió se quedan.`)) return;
    try {
      setList(await api<Conversation[]>(`/api/conversations/${c.id}/remove`, {}));
      if (c.id === current) props.go(null); // the latest left, or a new one
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const groups: [string, Conversation[]][] = [];
  for (const c of list ?? []) {
    const b = bucket(c.updatedAt);
    if (groups.at(-1)?.[0] !== b) groups.push([b, []]);
    groups.at(-1)![1].push(c);
  }
  // Messages sent while it is answering wait for the next turn.
  const queued = running && shown ? shown.messages.filter((m) => m.author === 'human' && Date.parse(m.at) > Date.parse(running.startedAt)) : [];

  return (
    <main class={`advisor-view ${props.doc ? `with-doc pane-${pane}` : ''}`} style={{ '--c': a.color } as any}>
      <aside class="advisor-side">
        <div class="advisor-who">
          <span class="advisor-mark">
            <Pawn size={18} />
          </span>
          <div>
            <strong>{a.name}</strong>
            <span class="meta">Consejero · {a.model[0].toUpperCase() + a.model.slice(1)}</span>
          </div>
        </div>
        {docs && docs.length > 0 && (
          <nav class="advisor-docs" aria-label="Documentos que ha escrito">
            <h3>Documentos</h3>
            <ul>
              {docs.map((d) => (
                <li key={d.path} class={d.path === props.doc ? 'active' : ''}>
                  <a
                    href={`#/advisor/${a.id}${current ? `/c/${current}` : props.conversation === 0 ? '/nueva' : ''}/d/${encodeURIComponent(d.path)}`}
                    title={`${d.path}\nCambiado ${ago(d.modifiedAt)}`}
                  >
                    <DocIcon />
                    <span class="advisor-conv-title">{d.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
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
                  <li key={c.id} class={c.id === current ? 'active' : ''}>
                    <a href={`#/advisor/${a.id}/c/${c.id}${suffix}`} title={`${c.title}\nÚltimo mensaje ${ago(c.updatedAt)}`}>
                      <span class="advisor-conv-title">{c.title}</span>
                      {c.running ? <span class="spinner" aria-label="respondiendo" /> : c.unread ? <span class="advisor-unread" aria-label="respuesta sin leer" /> : null}
                    </a>
                    <span class="advisor-conv-actions">
                      <button class="link" onClick={() => rename(c)} title="Cambiar el título" aria-label="Cambiar el título">
                        ✎
                      </button>
                      <button class="link" onClick={() => remove(c)} title="Borrar la conversación" aria-label="Borrar la conversación">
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

      {props.doc && (
        <>
          <div class="advisor-panes" role="tablist">
            <button role="tab" aria-selected={pane === 'doc'} class={pane === 'doc' ? 'on' : ''} onClick={() => setPane('doc')}>
              Documento
            </button>
            <button role="tab" aria-selected={pane === 'chat'} class={pane === 'chat' ? 'on' : ''} onClick={() => setPane('chat')}>
              Conversación{running ? ' ·' : ''}
            </button>
          </div>
          <article class="advisor-doc specs-reader">
            <div class="advisor-doc-head">
              <p class="specs-path meta">
                {doc ? (
                  <>
                    <code>{doc.path}</code> · cambiado {ago(doc.modifiedAt)}
                  </>
                ) : (
                  <code>{props.doc}</code>
                )}
              </p>
              {docs?.find((d) => d.path === props.doc)?.inSpecs && (
                <a class="button" href={`#/specs/f/${encodeURIComponent(props.doc)}`}>
                  Abrir en Specs
                </a>
              )}
              <button class="link advisor-doc-close" onClick={() => props.openDoc(null)} title="Cerrar el documento" aria-label="Cerrar el documento">
                ×
              </button>
            </div>
            {doc ? <Markdown text={doc.content} /> : <p class="meta">{docError || 'Cargando…'}</p>}
          </article>
        </>
      )}

      <section class="advisor-chat">
        <div class="chat chat-log" aria-live="polite">
          {current == null ? (
            <div class="advisor-start">
              <span class="advisor-mark big">
                <Pawn size={30} />
              </span>
              <h2>{a.name}</h2>
              <p class="meta">Piensa contigo sobre el producto y escribe specs y documentos en las carpetas de specs. No toca el código ni el tablero: lo que haya que construir te propone pedírselo al Chat, y tú decides.</p>
              <div class="advisor-starters">
                {STARTERS.map((s) => (
                  <button key={s} onClick={() => (setDraft(s), input.current?.focus())}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : !shown ? (
            <p class="meta">Cargando…</p>
          ) : (
            <>
              <h2 class="advisor-title">{shown.conversation.title}</h2>
              {!!shown.tainted?.length && (
                <p class="advisor-tainted" title="Para que nada de la máquina pueda salir fuera: sin búsquedas ni páginas web, y las propuestas al Chat piden tu permiso">
                  Ha mirado {shown.tainted.join(', ')}: esta conversación ya no tiene web.
                </p>
              )}
              {[
                ...shown.messages.map((m) => ({ at: m.at, m, p: null as Proposal | null, w: null as WebBlock | null })),
                ...(shown.proposals ?? []).map((p) => ({ at: p.createdAt, m: null as AdvisorMessage | null, p, w: null as WebBlock | null })),
                ...(shown.webBlocks ?? []).map((w) => ({ at: w.createdAt, m: null as AdvisorMessage | null, p: null as Proposal | null, w })),
              ]
                .sort((x, y) => x.at.localeCompare(y.at))
                .map(({ m, p, w }) => (w ? <WebBlockCard key={`w${w.id}`} block={w} onView={setView} /> : p ? <ProposalCard key={`p${p.id}`} proposal={p} advisor={a} onView={setView} /> : m && (
                <div
                  class={`bubble ${m.author === 'human' ? 'right' : 'left advisor-bubble'} ${m.error ? 'chat-error' : ''} ${queued.includes(m) ? 'queued' : ''}`}
                  style={m.author === 'human' ? ({ '--c': PEOPLE.get('human')?.color } as any) : undefined}
                  key={m.id}
                >
                  <div class="bubble-head">
                    <strong>{m.author === 'human' ? 'Tú' : a.name}</strong>
                    <span class="meta">
                      {clock(m.at)} ({ago(m.at)}){queued.includes(m) ? ' · lo leerá al terminar' : ''}
                    </span>
                  </div>
                  {m.error ? <p class="meta">No ha podido responder: {m.body}</p> : <Markdown text={m.body} />}
                  {m.steps.length > 0 && <Steps steps={m.steps} />}
                </div>
              )))}
              {running && (
                <div class="bubble left advisor-bubble thinking">
                  <div class="bubble-head">
                    <strong>{a.name}</strong>
                    <span class="meta">
                      <span class="dots" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>{' '}
                      {running.steps.length ? 'leyendo y escribiendo' : 'pensando'} · {duration(running.startedAt, null)}
                    </span>
                    <button class="link" onClick={() => api(`/api/conversations/${shown.conversation.id}/cancel`, {})}>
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
          {error && <p class="error">{error}</p>}
          <textarea
            ref={input}
            rows={3}
            value={draft}
            placeholder={`${current == null ? 'Empieza una conversación con' : 'Escribe a'} ${a.name}… (Intro envía, Mayús+Intro salta de línea)`}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div class="advisor-send">
            <DictateButton value={draft} onChange={setDraft} onError={setError} disabled={sending} />
            <button class="primary" type="submit" disabled={!draft.trim() || sending}>
              Enviar
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

const MODELS: [string, string][] = [
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
];
/** As many as advisors there can be (ADVISOR_LIMITS.advisors in src/advisors.ts), so none has to repeat one. */
const MAX_ADVISORS = 10;
/** ADVISOR_LIMITS.freePerDay, in src/advisors.ts. */
const FREE_PER_DAY = 10;
const COLORS = ['#8a5a2b', '#5b6b2f', '#2f5f8a', '#7b3f8c', '#a23b3b', '#3d7a73', '#b0731a', '#4a4f9e', '#8c2f5e', '#2f7a45'];

/** A ready-made role, so the first advisor doesn't start from a blank page. */
const TEMPLATES: { label: string; name: string; role: string }[] = [
  {
    label: 'Negocio',
    name: 'Negocio',
    role: `Eres el responsable de negocio y producto del proyecto. Tu trabajo es entender a fondo qué es el producto, para quién es y por qué lo usarían (o no), y ayudar a la persona a decidir qué construir y en qué orden.

- Piensa como alguien de negocio: usuarios, problema, propuesta de valor, competencia, precio, canales y métricas.
- Cuestiona las ideas con respeto: si algo no tiene sentido para el negocio, dilo y explica por qué, y propón la alternativa.
- Prefiere decisiones pequeñas y comprobables a planes enormes.
- Cuando algo quede decidido, escríbelo como spec: el problema, para quién, qué se quiere y qué no, cómo se medirá que funciona, y lo que queda abierto.`,
  },
  {
    label: 'Producto y UX',
    name: 'Producto',
    role: `Eres el responsable de producto y experiencia de usuario. Conoces el producto como lo usa la gente: recorres sus pantallas y flujos en el código, ves dónde se atasca alguien y qué sobra.

- Antes de proponer, describe el flujo actual tal como es.
- Propón cambios concretos, con el porqué y lo que se gana.
- Escribe las specs desde el punto de vista de quien usa el producto: qué ve, qué hace, qué pasa si se equivoca.`,
  },
];

type Draft = { id?: string; name: string; role: string; model: string; color: string; chatMode: ChatMode };

/** For Configuración: the project's advisors, to add, change and take out. */
export function AdvisorsSettings(props: { state: State }) {
  const advisors = props.state.advisors ?? [];
  const [editing, setEditing] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = async (id?: string) => {
    setError('');
    if (!id) {
      // The first colour no other advisor has.
      const color = COLORS.find((c) => !advisors.some((a) => a.color.toLowerCase() === c)) ?? COLORS[advisors.length % COLORS.length];
      return setEditing({ name: '', role: '', model: 'opus', color, chatMode: 'ask' });
    }
    try {
      const a = (await api<Advisor[]>('/api/advisors')).find((x) => x.id === id);
      if (a) setEditing({ id: a.id, name: a.name, role: a.role, model: a.model, color: a.color, chatMode: a.chatMode });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      const a = await api<Advisor>('/api/advisors', editing);
      setEditing(null);
      if (!editing.id) location.hash = `/advisor/${a.id}`;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (a: AdvisorSummary) => {
    if (!confirm(`¿Quitar a ${a.name}? Se borran también todas sus conversaciones. Los documentos que escribió se quedan.`)) return;
    try {
      await api(`/api/advisors/${a.id}/remove`, {});
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const set = (patch: Partial<Draft>) => setEditing((d) => (d ? { ...d, ...patch } : d));

  return (
    <section class="settings-card">
      <h2>
        <Pawn /> Consejeros
      </h2>
      <p class="meta">
        Agentes que no trabajan en el tablero: hablas con ellos en conversaciones guardadas para pensar el producto y decidir. Leen el código, las specs, el TODO y los tickets, buscan en la web y solo escriben documentos en las carpetas de specs. Cada uno sale arriba, en la barra. Como mucho {MAX_ADVISORS}.
      </p>
      {advisors.map((a) => (
        <div class="advisor-setting" key={a.id} style={{ '--c': a.color } as any}>
          <span class="advisor-mark">
            <Pawn />
          </span>
          <strong>{a.name}</strong>
          <span class="meta">
            {a.model} · {a.chatMode === 'free' ? 'pide al Chat sin preguntar' : 'pide permiso para el Chat'}
          </span>
          <a href={`#/advisor/${a.id}`}>Abrir</a>
          <button class="link" onClick={() => open(a.id)}>
            Editar
          </button>
          <button class="link" onClick={() => remove(a)}>
            Quitar
          </button>
        </div>
      ))}
      {!editing && advisors.length < MAX_ADVISORS && (
        <div class="actions">
          <button onClick={() => open()}>Añadir un consejero</button>
        </div>
      )}
      {editing && (
        <form
          class="advisor-form"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {!editing.id && (
            <div class="advisor-templates">
              <span class="meta">Empieza desde:</span>
              {TEMPLATES.map((t) => (
                <button type="button" key={t.label} onClick={() => set({ name: t.name, role: t.role })}>
                  {t.label}
                </button>
              ))}
            </div>
          )}
          <label>
            <span>
              Nombre <span class="meta">(sale en la barra)</span>
            </span>
            <input value={editing.name} maxLength={24} onInput={(e) => set({ name: e.currentTarget.value })} placeholder="Negocio" required />
          </label>
          <label>
            <span>
              Su papel <span class="meta">(quién es, qué sabe y qué quieres de él)</span>
            </span>
            <textarea rows={8} value={editing.role} onInput={(e) => set({ role: e.currentTarget.value })} required />
          </label>
          <div class="advisor-form-row">
            <label>
              Modelo
              <select value={editing.model} onChange={(e) => set({ model: e.currentTarget.value })}>
                {MODELS.map(([v, l]) => (
                  <option value={v} key={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <div class="advisor-colors" role="radiogroup" aria-label="Color">
              <span class="meta">Color</span>
              {COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  role="radio"
                  aria-checked={editing.color === c}
                  aria-label={c}
                  class={editing.color === c ? 'on' : ''}
                  style={{ background: c }}
                  onClick={() => set({ color: c })}
                />
              ))}
            </div>
          </div>
          <fieldset class="machine-modes">
            <legend>Pedirle cosas al Chat</legend>
            <label class="check">
              <input type="radio" name="chat-mode" checked={editing.chatMode === 'ask'} onChange={() => set({ chatMode: 'ask' })} />
              <span>
                <strong>Pide permiso</strong>{' '}
                <span class="meta">Te propone el mensaje en su conversación y solo sale si pulsas «Enviar al Chat». Puedes retocarlo antes.</span>
              </span>
            </label>
            <label class="check">
              <input type="radio" name="chat-mode" checked={editing.chatMode === 'free'} onChange={() => set({ chatMode: 'free' })} />
              <span>
                <strong>Libre</strong>{' '}
                <span class="meta">
                  Lo envía sin preguntar, mientras habla contigo (no trabaja solo). Cada envío abre una conversación del Chat con su marca. Como mucho {FREE_PER_DAY} al día; pasado eso, vuelve a pedir permiso.
                </span>
              </span>
            </label>
          </fieldset>
          {error && <p class="error">{error}</p>}
          <div class="actions">
            <button type="button" onClick={() => setEditing(null)} disabled={busy}>
              Cancelar
            </button>
            <button class="primary" type="submit" disabled={busy || !editing.name.trim() || !editing.role.trim()}>
              {editing.id ? 'Guardar' : 'Crear'}
            </button>
          </div>
        </form>
      )}
      {error && !editing && <p class="error">{error}</p>}
    </section>
  );
}
