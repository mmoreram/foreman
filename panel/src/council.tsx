import { useEffect, useRef, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { ago, SidePanel } from './shared.tsx';

/**
 * El Consejo in the panel (#/consejo at the root, #/consejo/g/<id> with a group open): the
 * orchestrators of every project, talking. A topic goes out to those it may concern; who raises a
 * hand forms a group with the one who asked. The person lets topics out (in «con permiso»), reads
 * and writes in every group, gives a group more room when it reaches its limit, and closes them.
 * See specs/consejo.md; the server side is src/council.ts.
 */

type Answer = 'asked' | 'interest' | 'contribute' | 'pass' | 'skipped' | 'silent';
type TopicStatus = 'pending' | 'open' | 'triage' | 'asking' | 'grouped' | 'nobody' | 'rejected';
type TopicAnswer = { project: string; answer: Answer; note: string | null; at: string | null };
type Topic = { id: number; author: string; title: string; body: string; status: TopicStatus; createdAt: string; closesAt: string | null; groupId: number | null; answers: TopicAnswer[] };
type Member = { project: string; joinedAt: string; leftAt: string | null; invitedBy: string | null };
type Message = { id: number; author: string; body: string; kind: 'say' | 'join' | 'leave' | 'close' | 'extend'; at: string };
type Group = { id: number; topicId: number; title: string; status: 'open' | 'held' | 'closed'; budget: number; used: number; createdAt: string; closedAt: string | null; minutes: string | null; members: Member[]; last?: Message | null };
type View = { mode: 'permission' | 'free'; waiting: number; projects: { id: string; name: string }[]; topics: Topic[]; groups: Group[]; brains: { id: string; name: string }[] };
type GroupView = { group: Group; topic: Topic; messages: Message[] };

const STATUS: Record<TopicStatus, string> = {
  pending: 'Espera tu permiso',
  open: 'Saliendo',
  triage: 'Viendo a quién le toca',
  asking: 'En ronda',
  grouped: 'Formó un grupo',
  nobody: 'Nadie levantó la mano',
  rejected: 'No lo dejaste salir',
};
const ANSWER: Record<Answer, string> = { asked: 'pensando', interest: 'le interesa', contribute: 'aporta', pass: 'pasa', skipped: 'no le toca', silent: 'no contestó' };

async function rootApi<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-foreman': '1' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

function usePoll<T>(path: string | null, ms = 2500): [T | null, string, () => void] {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return setData(null);
    let stop = false;
    const load = () =>
      !document.hidden &&
      rootApi<T>(path).then(
        (d) => !stop && (setData(d), setError('')),
        (e) => !stop && setError((e as Error).message),
      );
    load();
    const t = setInterval(load, ms);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [path, n]);
  return [data, error, () => setN((x) => x + 1)];
}

export function CouncilScreen(props: { route: string }) {
  const [data, error, reload] = usePoll<View>('/api/council');
  const [asking, setAsking] = useState(false);
  const [fail, setFail] = useState('');
  const groupId = props.route.match(/^g\/(\d+)/)?.[1] ?? null;
  const name = (id: string) => (id === 'human' ? 'Tú' : (data?.projects.find((p) => p.id === id)?.name ?? id));
  const act = (path: string, body: unknown = {}) =>
    rootApi(path, body).then(
      () => (setFail(''), reload()),
      (e) => setFail((e as Error).message),
    );

  if (!data) return <div class="home-page meta">{error || 'Cargando…'}</div>;
  const pending = data.topics.filter((t) => t.status === 'pending');
  const held = data.groups.filter((g) => g.status === 'held');
  const groups = data.groups.filter((g) => g.status !== 'held');
  const topics = data.topics.filter((t) => t.status !== 'pending');
  return (
    <div class="home-page council">
      <div class="home-page-head">
        <div>
          <h1>Consejo</h1>
          <p class="meta">Los orquestadores de tus proyectos, hablando entre ellos. Uno plantea un tema, los demás levantan la mano o pasan, y con los que la levantan se forma un grupo.</p>
        </div>
        <div class="council-mode" role="radiogroup" aria-label="Cómo salen los temas">
          <button role="radio" aria-checked={data.mode === 'permission'} class={data.mode === 'permission' ? 'on' : ''} onClick={() => act('/api/council/mode', { mode: 'permission' })} title="Los temas que plantea un orquestador te esperan aquí antes de salir">
            Con permiso
          </button>
          <button role="radio" aria-checked={data.mode === 'free'} class={data.mode === 'free' ? 'on' : ''} onClick={() => act('/api/council/mode', { mode: 'free' })} title="Los temas salen al momento">
            Libre
          </button>
        </div>
        <button class="primary" onClick={() => setAsking(true)} disabled={data.projects.length < 1}>
          Plantear un tema
        </button>
      </div>
      {(fail || error) && <p class="error">{fail || error}</p>}
      {data.projects.length < 2 && <p class="meta">Con un solo proyecto no hay con quién hablar: el Consejo empieza a servir con dos.</p>}

      {(pending.length > 0 || held.length > 0) && (
        <section class="brain-section council-waiting">
          <h2>Te espera</h2>
          {pending.map((t) => (
            <article class="council-item" key={`t${t.id}`}>
              <div class="council-item-head">
                <b>{t.title}</b>
                <span class="meta">
                  {name(t.author)} · {ago(t.createdAt)}
                </span>
              </div>
              <div class="council-body">
                <Markdown text={t.body} />
              </div>
              <div class="side-actions">
                <button class="primary" onClick={() => act(`/api/council/topics/${t.id}/approve`)}>
                  Dejar salir
                </button>
                <button onClick={() => act(`/api/council/topics/${t.id}/reject`)}>No dejar salir</button>
              </div>
            </article>
          ))}
          {held.map((g) => (
            <article class="council-item" key={`g${g.id}`}>
              <div class="council-item-head">
                <a href={`#/consejo/g/${g.id}`}>
                  <b>{g.title}</b>
                </a>
                <span class="meta">ha llegado a su límite ({g.used} mensajes)</span>
              </div>
              <div class="side-actions">
                <button class="primary" onClick={() => act(`/api/council/groups/${g.id}/extend`)}>
                  Dejar seguir (20 más)
                </button>
                <a class="button" href={`#/consejo/g/${g.id}`}>
                  Leerlo
                </a>
              </div>
            </article>
          ))}
        </section>
      )}

      <div class="council-cols">
        <section class="brain-section">
          <h2>
            Grupos <span class="count">{groups.length}</span>
          </h2>
          {!groups.length && <p class="meta">Todavía no hay grupos: se forman cuando alguien levanta la mano en un tema.</p>}
          {groups.map((g) => (
            <a class={`council-card ${groupId === String(g.id) ? 'on' : ''} ${g.status}`} href={`#/consejo/g/${g.id}`} key={g.id}>
              <span class="council-card-head">
                <b>{g.title}</b>
                <span class={`council-chip ${g.status}`}>{g.status === 'closed' ? 'Cerrado' : 'Abierto'}</span>
              </span>
              <span class="council-members">{g.members.filter((m) => !m.leftAt).map((m) => name(m.project)).join(' · ')}</span>
              {g.last && (
                <span class="council-last">
                  <b>{name(g.last.author)}:</b> {g.last.body.replace(/\s+/g, ' ').slice(0, 160)}
                </span>
              )}
              <span class="meta">
                G{g.id} · {g.used} {g.used === 1 ? 'mensaje' : 'mensajes'} · {ago(g.last?.at ?? g.createdAt)}
              </span>
            </a>
          ))}
        </section>
        <section class="brain-section">
          <h2>
            Temas <span class="count">{topics.length}</span>
          </h2>
          {!topics.length && <p class="meta">Ningún tema todavía. Los plantean los orquestadores desde su Chat, o tú con «Plantear un tema».</p>}
          {topics.map((t) => (
            <details class="council-topic" key={t.id}>
              <summary>
                <span class="council-card-head">
                  <b>{t.title}</b>
                  <span class={`council-chip ${t.status}`}>{STATUS[t.status]}</span>
                </span>
                <span class="meta">
                  T{t.id} · {name(t.author)} · {ago(t.createdAt)}
                </span>
                {t.answers.length > 0 && (
                  <span class="council-answers">
                    {t.answers.map((a) => (
                      <span class={`council-answer ${a.answer}`} key={a.project} title={a.note ?? undefined}>
                        {name(a.project)}: {ANSWER[a.answer]}
                      </span>
                    ))}
                  </span>
                )}
              </summary>
              <div class="council-body">
                <Markdown text={t.body} />
                {t.answers
                  .filter((a) => a.note && a.answer !== 'skipped')
                  .map((a) => (
                    <p key={a.project}>
                      <b>{name(a.project)}</b> ({ANSWER[a.answer]}): {a.note}
                    </p>
                  ))}
                {t.groupId && <a href={`#/consejo/g/${t.groupId}`}>Ver el grupo G{t.groupId}</a>}
              </div>
            </details>
          ))}
        </section>
      </div>
      {asking && <AskPanel close={() => setAsking(false)} done={() => (setAsking(false), reload())} />}
      {groupId && <GroupPanel id={Number(groupId)} name={name} projects={data.projects} brains={data.brains} close={() => (location.hash = '#/consejo')} changed={reload} />}
    </div>
  );
}

/** The person raises a topic: it goes out at once, to those it may concern. */
function AskPanel(props: { close: () => void; done: () => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = (e: Event) => {
    e.preventDefault();
    setBusy(true);
    rootApi('/api/council/topics', { title, body }).then(props.done, (err) => (setBusy(false), setError((err as Error).message)));
  };
  return (
    <SidePanel title="Plantear un tema" close={props.close} config>
      <form class="side-form" onSubmit={submit}>
        <label>
          Título
          <input value={title} maxLength={120} onInput={(e) => setTitle(e.currentTarget.value)} placeholder="Un login común para todos los proyectos" />
        </label>
        <label>
          Planteamiento
          <textarea rows={8} value={body} onInput={(e) => setBody(e.currentTarget.value)} placeholder="Qué quieres, por qué, y qué esperas de ellos." />
          <span class="meta">Les llega a los orquestadores de los proyectos a los que les pueda tocar. Los que levanten la mano forman un grupo, que podrás leer y en el que podrás escribir.</span>
        </label>
        {error && <p class="error">{error}</p>}
        <div class="side-actions">
          <button type="button" onClick={props.close}>
            Cancelar
          </button>
          <button class="primary" disabled={busy || !title.trim() || !body.trim()}>
            Plantearlo
          </button>
        </div>
      </form>
    </SidePanel>
  );
}

/** A group: what's been said, and the person's say in it. */
function GroupPanel(props: { id: number; name: (id: string) => string; projects: { id: string; name: string }[]; brains: { id: string; name: string }[]; close: () => void; changed: () => void }) {
  const [data, error, reload] = usePoll<GroupView>(`/api/council/groups/${props.id}`, 2000);
  const [text, setText] = useState('');
  const [minutes, setMinutes] = useState('');
  const [closing, setClosing] = useState(false);
  const [invite, setInvite] = useState('');
  const [why, setWhy] = useState('');
  const [brain, setBrain] = useState('');
  const [fail, setFail] = useState('');
  const [saved, setSaved] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const count = data?.messages.length ?? 0;
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [count]);
  const act = (what: string, body: unknown = {}) =>
    rootApi(`/api/council/groups/${props.id}/${what}`, body).then(
      () => (setFail(''), reload(), props.changed(), true),
      (e) => (setFail((e as Error).message), false),
    );
  const g = data?.group;
  const members = g?.members.filter((m) => !m.leftAt) ?? [];
  const outside = props.projects.filter((p) => !members.some((m) => m.project === p.id));
  return (
    <SidePanel title={g ? g.title : 'Grupo'} close={props.close}>
      {!data ? (
        <p class="meta">{error || 'Cargando…'}</p>
      ) : (
        <div class="council-group">
          <p class="meta">
            G{g!.id} · {members.map((m) => props.name(m.project)).join(', ')} y tú · {g!.status === 'closed' ? 'cerrado' : `${g!.used} de ${g!.budget} mensajes`}
          </p>
          <details class="council-topic">
            <summary>
              {data.topic.author === 'human' ? 'Tu pregunta' : `La pregunta de ${props.name(data.topic.author)}`} (T{data.topic.id})
            </summary>
            <div class="council-body">
              <Markdown text={data.topic.body} />
            </div>
          </details>
          <div class="council-thread">
            {!data.messages.length && <p class="meta">Aún no ha dicho nada nadie. Les ha llegado a todos la presentación del grupo.</p>}
            {data.messages.map((m) =>
              m.kind === 'say' ? (
                <div class={`council-msg ${m.author === 'human' ? 'mine' : ''}`} key={m.id}>
                  <span class="meta">
                    <b>{props.name(m.author)}</b> · {ago(m.at)}
                  </span>
                  <Markdown text={m.body} />
                </div>
              ) : (
                <div class="council-event" key={m.id}>
                  <Markdown text={m.body} />
                </div>
              ),
            )}
            <div ref={end} />
          </div>
          {fail && <p class="error">{fail}</p>}
          {g!.status === 'held' && (
            <div class="council-held">
              <span>Ha llegado a su límite de mensajes: los orquestadores no escriben más hasta que lo dejes seguir.</span>
              <button class="primary" onClick={() => act('extend')}>
                Dejar seguir (20 más)
              </button>
            </div>
          )}
          {g!.status !== 'closed' ? (
            <>
              <form
                class="council-say"
                onSubmit={(e) => {
                  e.preventDefault();
                  act('say', { body: text }).then((ok) => ok && setText(''));
                }}
              >
                <textarea rows={3} value={text} placeholder="Escribe al grupo: les llega a todos en su Chat." onInput={(e) => setText(e.currentTarget.value)} />
                <button class="primary" disabled={!text.trim()}>
                  Enviar
                </button>
              </form>
              <div class="council-tools">
                {outside.length > 0 && (
                  <form
                    class="council-invite"
                    onSubmit={(e) => {
                      e.preventDefault();
                      act('invite', { project: invite, why }).then((ok) => ok && (setInvite(''), setWhy('')));
                    }}
                  >
                    <select value={invite} onChange={(e) => setInvite(e.currentTarget.value)} aria-label="Proyecto a invitar">
                      <option value="">Invitar a…</option>
                      {outside.map((p) => (
                        <option value={p.id} key={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    {invite && <input value={why} placeholder="Por qué le toca" onInput={(e) => setWhy(e.currentTarget.value)} />}
                    {invite && (
                      <button disabled={!why.trim()}>Invitar</button>
                    )}
                  </form>
                )}
                {!closing ? (
                  <button onClick={() => setClosing(true)}>Cerrar el grupo</button>
                ) : (
                  <form
                    class="council-close"
                    onSubmit={(e) => {
                      e.preventDefault();
                      act('close', { minutes }).then((ok) => ok && setClosing(false));
                    }}
                  >
                    <textarea rows={4} value={minutes} placeholder="El acta (opcional): qué se ha decidido y qué se lleva cada proyecto." onInput={(e) => setMinutes(e.currentTarget.value)} />
                    <div class="side-actions">
                      <button type="button" onClick={() => setClosing(false)}>
                        Cancelar
                      </button>
                      <button class="primary">Cerrarlo</button>
                    </div>
                  </form>
                )}
              </div>
            </>
          ) : (
            <div class="council-closed">
              <h3>Acta</h3>
              {g!.minutes ? <Markdown text={g!.minutes} /> : <p class="meta">Se cerró sin acta.</p>}
              {props.brains.length > 0 && (
                <form
                  class="council-invite"
                  onSubmit={(e) => {
                    e.preventDefault();
                    act('brain', { brain }).then((ok) => ok && setSaved(props.brains.find((b) => b.id === brain)?.name ?? brain));
                  }}
                >
                  <select value={brain} onChange={(e) => setBrain(e.currentTarget.value)} aria-label="Cerebro">
                    <option value="">Guardar el acta en un cerebro…</option>
                    {props.brains.map((b) => (
                      <option value={b.id} key={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  {brain && <button>Guardar</button>}
                  {saved && <span class="meta">Guardada en «{saved}».</span>}
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </SidePanel>
  );
}
