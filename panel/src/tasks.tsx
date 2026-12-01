import { useEffect, useState } from 'preact/hooks';
import { answerNote, FormAnswersView, FormFields, missingText, useForm } from './form.tsx';
import { Markdown } from './markdown.tsx';
import { ago, api, Chip, PEOPLE, plain, SidePanel, type HumanTask, type State } from './shared.tsx';

const STATUS: Record<HumanTask['status'], string> = { open: 'Abierta', done: 'Hecha', cant: 'No pude hacerla', cancelled: 'Retirada', dismissed: 'Descartada' };
const name = (id: string) => PEOPLE.get(id)?.name ?? id;

/**
 * Mis tareas: what the agents (or the Chat) need the person to do themselves, apart from the
 * tickets' talk. A short list; the one picked opens on the right with its whole spec.
 */
export function TasksView(props: { state: State; version: number; open: (id: number) => void; selected: string | null; select: (id: string | null) => void }) {
  const [tasks, setTasks] = useState<HumanTask[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<HumanTask[]>('/api/tasks').then(setTasks, (e) => setError((e as Error).message));
  }, [props.version]);
  if (!tasks) return <main class="tasks"><p class="meta">{error || 'Cargando…'}</p></main>;
  const open = tasks.filter((t) => t.status === 'open');
  const closed = tasks.filter((t) => t.status !== 'open');
  const current = tasks.find((t) => String(t.id) === props.selected) ?? null;
  const row = (t: HumanTask) => <TaskRow task={t} key={t.id} active={current?.id === t.id} onClick={() => props.select(current?.id === t.id ? null : String(t.id))} />;

  return (
    <>
      <main class={`tasks ${current ? 'has-side' : ''}`}>
        <p class="meta tasks-intro">
          Lo que los agentes necesitan que hagas tú: iniciar sesión, ejecutar algo en tu máquina, pagar… Las decisiones siguen en el tablero, en «Te espera».
        </p>
        {open.length === 0 && <p class="empty">No tienes tareas pendientes. Cuando un agente necesite que hagas algo, te aparecerá aquí.</p>}
        {open.length > 0 && <ul class="item-list">{open.map(row)}</ul>}
        {closed.length > 0 && (
          <details class="tasks-closed" open={!!current && current.status !== 'open'}>
            <summary>Cerradas ({closed.length})</summary>
            <ul class="item-list">{closed.map(row)}</ul>
          </details>
        )}
      </main>
      {current && (
        <SidePanel title={`T${current.id} ${current.title}`} close={() => props.select(null)}>
          <TaskDetail task={current} chatAgent={props.state.chat.agent} onChange={setTasks} open={props.open} />
        </SidePanel>
      )}
    </>
  );
}

/** Where a task came from: a ticket, or the Chat. */
function Origin(props: { task: HumanTask; open?: (id: number) => void }) {
  const t = props.task;
  if (t.ticketId === null) return <>del Chat</>;
  if (!props.open) return <><span class="ref">#{t.ticketId}</span></>;
  return (
    <a
      href={`#/tasks/f/${t.id}/t/${t.ticketId}`}
      onClick={(e) => {
        e.preventDefault();
        props.open!(t.ticketId!);
      }}
    >
      <span class="ref">#{t.ticketId}</span> {t.ticketTitle}
    </a>
  );
}

function TaskRow(props: { task: HumanTask; active: boolean; onClick: () => void }) {
  const t = props.task;
  return (
    <li>
      <button class={`item-row ${props.active ? 'active' : ''} ${t.status === 'open' && t.blocking ? 'urgent' : ''}`} onClick={props.onClick}>
        <span class="item-title">
          <span class="id">T{t.id}</span> {t.title}
        </span>
        <span class="item-summary">{plain(t.why)}</span>
        <span class="item-meta">
          {t.status === 'open' ? (
            t.blocking ? <span class="badge you">Para a {name(t.agent)}</span> : <span class="badge">Sin prisa</span>
          ) : (
            <span class={`badge ${t.status === 'cant' ? 'warn' : ''}`}>{STATUS[t.status]}</span>
          )}
          {t.asking && <span class="badge running">Te va a responder</span>}
          {t.status === 'open' && t.orphan && (
            <span class="badge warn" title="Lo que hagas con ella se lo cuenta Foreman al Chat">
              {t.orphan === 'closed' ? `Su ticket #${t.ticketId} está cerrado` : 'Su agente ya no existe'}
            </span>
          )}
          <Chip id={t.agent} />
          <span class="meta">
            <Origin task={t} /> · {ago(t.createdAt)}
          </span>
        </span>
      </button>
    </li>
  );
}

function TaskDetail(props: { task: HumanTask; chatAgent: string | null; onChange: (tasks: HumanTask[]) => void; open: (id: number) => void }) {
  const t = props.task;
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => (setDraft(''), setError('')), [t.id]);
  const isOpen = t.status === 'open';
  /** One of the options an agent gave in the task's chat: it goes back as the person's answer. */
  const choose = async (messageId: number, option: string) => {
    setBusy(true);
    setError('');
    try {
      props.onChange(await api<HumanTask[]>(`/api/tasks/${t.id}/choose`, { messageId, option }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const form = useForm(t.form, t.id);
  const act = async (action: 'done' | 'cant' | 'ask' | 'dismiss' | 'handover') => {
    setBusy(true);
    setError('');
    try {
      const out = await api<HumanTask[] | { tasks: HumanTask[]; conversation: number }>(`/api/tasks/${t.id}/${action}`, action === 'done' && t.form ? { body: draft, form: form.values } : { body: draft });
      setDraft('');
      // Handed over: the answer comes in a conversation of its own in the Chat.
      if (!Array.isArray(out)) {
        props.onChange(out.tasks);
        location.hash = `#/chat/c/${out.conversation}`;
      } else props.onChange(out);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const text = draft.trim();
  const messages = [...(t.messages ?? [])].reverse();

  return (
    <div class="task-detail">
      {isOpen && t.orphan && (
        <p class="task-orphan">
          {t.orphan === 'closed' ? `Su ticket #${t.ticketId} ya está cerrado` : `Su agente, «${t.ticketOwner}», ya no existe`}: lo que hagas con ella (hacerla, decir que no
          puedes o preguntar) se lo cuenta Foreman a {props.chatAgent ? name(props.chatAgent) : 'el Chat'}, en una conversación nueva. Si ya no hace falta, descártala.
        </p>
      )}
      <div class="tags">
        {isOpen ? (
          t.ticketId === null ? (
            <span class="badge" title="El Chat recibe tu respuesta como un mensaje tuyo">Para el Chat</span>
          ) : t.blocking ? (
            <span class="badge you" title="Su ticket no sigue hasta que la cierres">Para a {name(t.agent)}</span>
          ) : (
            <span class="badge" title="El agente sigue trabajando mientras tanto">Sin prisa: no le para</span>
          )
        ) : (
          <span class={`badge ${t.status === 'cant' ? 'warn' : ''}`}>{STATUS[t.status]}</span>
        )}
        {t.asking && <span class="badge running">Esperando a que {name(t.agent)} te responda</span>}
        <span class="meta">
          de <Chip id={t.agent} /> · <Origin task={t} open={props.open} /> · {ago(t.createdAt)}
        </span>
      </div>

      <section class="task-spec">
        <h3>Por qué</h3>
        <Markdown text={t.why} />
        <h3>Pasos</h3>
        <ol class="task-steps">
          {t.steps.map((s, i) => (
            <li key={i}>
              <Markdown text={s} />
            </li>
          ))}
        </ol>
        {t.commands.length > 0 && (
          <>
            <h3>{t.commands.length === 1 ? 'Comando' : 'Comandos'}</h3>
            {t.commands.map((c, i) => (
              <Command command={c} key={i} />
            ))}
          </>
        )}
        <h3>Está hecha cuando</h3>
        <Markdown text={t.doneWhen} />
        {t.giveBack && (
          <>
            <h3>Al terminar, devuélvele</h3>
            <Markdown text={t.giveBack} />
          </>
        )}
        {t.form && isOpen && (
          <>
            <h3>Rellena para cerrarla</h3>
            <div class="form-box">
              <FormFields form={t.form} values={form.values} set={form.set} disabled={busy} />
            </div>
          </>
        )}
        {t.form && t.answers && (
          <>
            <h3>Lo que rellenaste</h3>
            <FormAnswersView form={t.form} answers={t.answers} />
          </>
        )}
        {!isOpen && t.resolution && (t.answers ? answerNote(t.resolution) : true) && (
          <p class="meta">
            {t.status === 'cancelled' ? 'Motivo' : t.status === 'dismissed' ? 'Tu nota' : t.answers ? 'Tu nota' : 'Tu respuesta'}: {t.answers ? answerNote(t.resolution) : t.resolution}
          </p>
        )}
      </section>

      {isOpen && (
        <div class="compose">
          <textarea
            value={draft}
            rows={3}
            onInput={(e) => setDraft(e.currentTarget.value)}
            placeholder={
              t.form
                ? 'Una nota opcional para «Hecho», tu pregunta para «Necesito más información» o el motivo para «No puedo hacerla».'
                : t.giveBack
                ? `Para «Hecho»: ${t.giveBack}. Para «Necesito más información», tu pregunta; para «No puedo», el motivo.`
                : 'Una nota opcional para «Hecho», tu pregunta para «Necesito más información» o el motivo para «No puedo hacerla».'
            }
          />
          {error && <p class="error">{error}</p>}
          <div class="actions">
            <button
              class="primary"
              disabled={busy || (!!t.form && form.missing.length > 0)}
              // What it asked back is a reminder, not a lock: often there's nothing to say but «hecho».
              onClick={() => (!t.form && t.giveBack && !text && !confirm(`Te pedía que le devolvieras: ${t.giveBack}\n\n¿La marcas como hecha sin escribir nada?`) ? undefined : act('done'))}
              title={t.form ? missingText(form.missing) || 'La has hecho: envía el formulario' : t.giveBack && !text ? `La has hecho. Si puedes, escribe antes: ${t.giveBack}` : 'La has hecho'}
            >
              Hecho
            </button>
            <button disabled={busy || !text} onClick={() => act('ask')} title={text ? `Se lo pregunta a ${name(t.agent)}, que te responde aquí` : 'Escribe qué necesitas saber'}>
              Necesito más información
            </button>
            <button class="danger" disabled={busy || !text} onClick={() => act('cant')} title={text ? `${name(t.agent)} buscará otro camino` : 'Escribe por qué no puedes'}>
              No puedo hacerla
            </button>
            <button
              disabled={busy}
              onClick={() => act('dismiss')}
              title={
                t.ticketId === null
                  ? 'No la vas a hacer: se cierra sin más'
                  : `No la vas a hacer: ${name(t.agent)} se entera${t.blocking ? ' y su ticket sigue sin ella' : ''}. Lo que escribas va como nota`
              }
            >
              Descartar
            </button>
            {/* Not on the Chat's own tasks: «Necesito más información» already goes to it. */}
            {props.chatAgent && props.chatAgent !== t.agent && (
              <button
                disabled={busy}
                onClick={() => act('handover')}
                title={`No sabes qué hacer con ella: ${name(props.chatAgent)} mira en qué está el ticket y te dice si sigue haciendo falta, si la puede hacer un agente o qué tienes que hacer exactamente. La tarea sigue abierta. Lo que escribas va con ella`}
              >
                Trasladar a {name(props.chatAgent)}
              </button>
            )}
          </div>
        </div>
      )}

      {messages.length > 0 && (
        <ul class="thread task-thread">
          {messages.map((m) => (
            <li class={`msg ${m.kind} ${m.author === 'human' ? 'mine' : ''}`} key={m.id} style={{ '--c': PEOPLE.get(m.author)?.color }}>
              <div class="msg-head">
                <Chip id={m.author} />
                <span class="meta">{ago(m.createdAt)}</span>
              </div>
              <Markdown text={m.body} />
              {!!m.options?.length && (
                <div class="msg-options" role="group" aria-label="Opciones">
                  {m.options.map((o) =>
                    m.chosen ? (
                      <span key={o} class={`badge ${o === m.chosen ? 'chosen' : 'faded'}`}>
                        {o === m.chosen ? `✓ ${o}` : o}
                      </span>
                    ) : (
                      <button key={o} disabled={!isOpen || busy} onClick={() => choose(m.id, o)}>
                        {o}
                      </button>
                    ),
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Command(props: { command: HumanTask['commands'][number] }) {
  const c = props.command;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(c.run);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };
  return (
    <div class="task-command">
      {c.where && <div class="meta">Dónde: {c.where}</div>}
      <div class="task-code">
        <pre>
          <code>{c.run}</code>
        </pre>
        <button onClick={copy} title="Copiar el comando">
          {copied ? '✓ Copiado' : 'Copiar'}
        </button>
      </div>
      {c.expect && <div class="meta">Debería salir: {c.expect}</div>}
    </div>
  );
}

/** In a ticket's detail: the tasks its agent gave the person. */
export function TaskLinks(props: { tasks?: HumanTask[] }) {
  const tasks = props.tasks ?? [];
  if (!tasks.length) return null;
  return (
    <ul class="task-links">
      {tasks.map((t) => (
        <li key={t.id}>
          <a href={`#/tasks/f/${t.id}`}>
            Tarea <span class="ref">T{t.id}</span> «{t.title}»
          </a>{' '}
          <span class={`badge ${t.status === 'open' ? 'you' : t.status === 'cant' ? 'warn' : ''}`}>
            {t.status === 'open' ? (t.blocking ? 'te espera' : 'abierta, sin prisa') : STATUS[t.status].toLowerCase()}
          </span>
        </li>
      ))}
    </ul>
  );
}
