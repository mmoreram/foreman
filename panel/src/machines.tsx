import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ago, api, duration, PEOPLE, url, type Machine, type MachineCommand, type MachineMode, type MachineView, type State } from './shared.tsx';

/** Operators' machines: the console (live, and to type in), the list, and the card in Configuración. */

/** The terminal's own replies to queries: DA1/DA2/DA3, cursor and status reports, OSC colours, focus in/out. */
const REPLIES = /\x1b\[[?>=]?[\d;]*c|\x1b\[\??\d+;\d+R|\x1b\[\??\d+n|\x1b\][\d;]*[^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[[IO]/g;

const COLS = 140;
const ROWS = 40;

export const MODE_LABEL: Record<MachineMode, string> = { look: 'Solo mirar', ask: 'Pide permiso', free: 'Libre' };
const MODE_HELP: Record<MachineMode, string> = {
  look: 'Solo ejecuta comandos que miran (logs, estado, disco). Lo demás lo rechaza.',
  ask: 'Los comandos que miran, directos. Cualquier otro te llega como pregunta en su ticket, con el comando exacto: «Ejecutar» o «No ejecutar».',
  free: 'Ejecuta lo que necesite sin preguntar. Todo queda grabado y lo ves en directo.',
};
const STATE_LABEL: Record<MachineView['session']['state'], string> = {
  off: 'Desconectada',
  connecting: 'Conectando…',
  on: 'Conectada',
  reconnecting: 'Reconectando…',
  'needs-password': 'Pide contraseña',
  'unknown-host': 'Máquina nueva',
  error: 'Sin conexión',
};

/** A small screen, like the machine's: an icon for the console. */
export function ScreenIcon(props: { size?: number }) {
  const s = props.size ?? 14;
  return (
    <svg class="screen-icon" viewBox="0 0 16 16" width={s} height={s} aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
      <path d="M4.2 5.6l1.8 1.5-1.8 1.5M7.5 8.8h3M5.5 14h5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

/** The terminal: what the session shows, live, and what you type into it. */
function Screen(props: { machine: string; onError: (e: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const term = new Terminal({
      cols: COLS,
      rows: ROWS,
      fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      cursorBlink: true,
      scrollback: 5000,
      theme: { background: '#15171c', foreground: '#d8dbe2', cursor: '#d8dbe2', selectionBackground: '#3a4252' },
    });
    term.open(box.current!);
    // Fixed at 140×40 like the machine's: the font follows the width.
    const fit = () => {
      const w = box.current?.clientWidth ?? 0;
      if (!w) return;
      const size = Math.max(7, Math.min(14, Math.floor((w - 16) / (COLS * 0.6))));
      if (term.options.fontSize !== size) term.options.fontSize = size;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box.current!);
    const events = new EventSource(url(`/api/machines/${props.machine}/stream`));
    events.addEventListener('screen', (e) => {
      term.reset();
      term.write(JSON.parse((e as MessageEvent).data));
    });
    events.onmessage = (e) => term.write(JSON.parse(e.data));
    // Keys go in small batches: one request per keystroke would do too, but this is kinder.
    let pending = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const data = pending;
      pending = '';
      if (data) api(`/api/machines/${props.machine}/input`, { data }).catch((e) => props.onError((e as Error).message));
    };
    const typed = term.onData((d) => {
      // xterm answers what the machine asks the terminal (tmux does on attaching): device attributes,
      // cursor position, colours, focus. Those aren't you typing, and must not take the keyboard.
      const keys = d.replace(REPLIES, '');
      if (!keys) return;
      pending += keys;
      if (!timer) timer = setTimeout(flush, 12);
    });
    return () => {
      typed.dispose();
      events.close();
      ro.disconnect();
      term.dispose();
    };
  }, [props.machine]);
  return <div class="console-screen" ref={box} />;
}

/** The console of one machine: its state, the keyboard, what it needs from you, and the screen. */
export function MachineConsole(props: { machine: MachineView; close?: () => void }) {
  const m = props.machine;
  const s = m.session;
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [login, setLogin] = useState(s.user ?? '');
  useEffect(() => setLogin(s.user ?? ''), [m.id, s.user]);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const act = async (what: string, body: unknown = {}) => {
    setError('');
    setBusy(true);
    try {
      await api(`/api/machines/${m.id}/${what}`, body);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const live = s.state === 'on';
  return (
    <section class="console" style={{ '--c': m.color } as any}>
      <div class="console-head">
        <span class={`console-dot state-${s.state}`} aria-hidden="true" />
        <strong>{m.name}</strong>
        <code class="meta">{s.user ? `${s.user}@${m.host}` : m.host}</code>
        <span class="badge">{STATE_LABEL[s.state]}</span>
        <span class="badge" title={MODE_HELP[m.mode]}>{MODE_LABEL[m.mode]}</span>
        {live && m.tmux && s.tmux && <span class="badge" title="La sesión vive en tmux: sigue aunque se corte la conexión o se reinicie Foreman">tmux</span>}
        <span class="console-actions">
          {(s.state === 'off' || s.state === 'error') && (
            <button class="primary" disabled={busy} onClick={() => act('connect')}>
              Conectar
            </button>
          )}
          {(live || s.state === 'connecting' || s.state === 'reconnecting') && (
            <button disabled={busy} onClick={() => act('disconnect')} title="Cierra la conexión. Con tmux, lo que corre en la máquina sigue">
              Desconectar
            </button>
          )}
          {props.close && (
            <button onClick={props.close} aria-label="Cerrar la consola">
              ×
            </button>
          )}
        </span>
      </div>

      {live && (
        <div class={`console-keyboard ${s.control}`}>
          {s.control === 'human' ? (
            <>
              <span>Tienes el teclado: el operador espera.</span>
              <button onClick={() => act('control', { who: 'agent' })}>Devolver al operador</button>
            </>
          ) : s.busy ? (
            <>
              <span class="spinner" aria-hidden="true" />
              <span>
                El operador ejecuta <code>{s.busy.command.length > 80 ? `${s.busy.command.slice(0, 77)}…` : s.busy.command}</code> · {duration(s.busy.startedAt, null)}
              </span>
              <button onClick={() => act('interrupt')} title="Manda Ctrl+C a la consola">
                Cortar
              </button>
            </>
          ) : (
            <>
              <span>El teclado es del operador. Si escribes en la consola, pasa a ti.</span>
              <button onClick={() => act('control', { who: 'human' })}>Tomar el control</button>
            </>
          )}
          {s.control === 'human' && (
            <button class="link" onClick={() => act('interrupt')}>
              Ctrl+C
            </button>
          )}
        </div>
      )}

      {s.state === 'needs-password' && (
        <form class="console-ask" onSubmit={(e) => (e.preventDefault(), act('password', { user: login, password, remember }).then(() => setPassword('')))}>
          <p>
            <strong>La máquina pide usuario y contraseña.</strong> {s.detail}
          </p>
          <p class="meta">
            Foreman la usa para entrar y la escribe por el operador cuando un comando la pide (sudo). El operador nunca la ve. Guardada, va en un fichero solo
            tuyo, fuera del repo.
          </p>
          <div class="console-ask-row">
            <input class="console-user" value={login} onInput={(e) => setLogin(e.currentTarget.value.trim())} autoComplete="off" spellcheck={false} aria-label="Usuario" placeholder="usuario" />
            <input type="password" autoFocus autoComplete="off" value={password} onInput={(e) => setPassword(e.currentTarget.value)} aria-label="Contraseña" placeholder="contraseña" />
            <label class="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} /> Recordar
            </label>
            <button class="primary" type="submit" disabled={busy || !password || !login}>
              Entrar
            </button>
          </div>
        </form>
      )}

      {s.state === 'unknown-host' && (
        <div class="console-ask">
          <p>
            <strong>Es la primera vez que Foreman entra en esta máquina.</strong> Comprueba que su huella es la que esperas (la da tu proveedor, o{' '}
            <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> en la propia máquina):
          </p>
          {s.hostKeys?.length ? (
            <pre class="console-keys">{s.hostKeys.join('\n')}</pre>
          ) : (
            <p class="meta">No he podido leer su huella: comprueba que la dirección es correcta y vuelve a conectar.</p>
          )}
          <div class="console-ask-row">
            <button class="primary" disabled={busy || !s.hostKeys?.length} onClick={() => act('trust')}>
              Confiar en esta máquina
            </button>
            <button disabled={busy} onClick={() => act('connect')}>
              Volver a intentar
            </button>
          </div>
        </div>
      )}

      {(s.state === 'error' || s.state === 'reconnecting') && s.detail && <p class={`console-note ${s.state === 'error' ? 'bad' : ''}`}>{s.detail}</p>}

      {live && m.tmux && s.tmux === false && (
        <p class="console-note">
          Esta máquina no tiene tmux: si se corta la conexión, se pierde lo que haya en marcha.{' '}
          <button class="link" disabled={busy} onClick={() => confirm('Se escribirá en la consola el comando para instalar tmux (con sudo si hace falta). ¿Seguir?') && act('install-tmux')}>
            Instalar tmux
          </button>{' '}
          y luego desconecta y vuelve a conectar.
        </p>
      )}
      {s.waiting > 0 && (
        <p class="console-note">
          {s.waiting === 1 ? 'Un comando aprobado espera' : `${s.waiting} comandos aprobados esperan`} a que devuelvas el teclado al operador.
        </p>
      )}
      {error && <p class="console-note bad">{error}</p>}

      <Screen machine={m.id} onError={setError} />

      <footer class="console-foot meta">
        {s.hasKey ? 'Entra con su propia clave. ' : s.hasPassword ? 'Contraseña guardada. ' : ''}
        {s.hasPassword && (
          <button class="link" onClick={() => confirm('¿Olvidar la contraseña guardada? La próxima vez la pedirá otra vez.') && act('forget-password')}>
            Olvidar la contraseña
          </button>
        )}
        {live && s.hasPassword && !s.hasKey && (
          <>
            {' · '}
            <button
              class="link"
              onClick={() =>
                confirm('Foreman creará una clave solo para esta máquina y la añadirá a su ~/.ssh/authorized_keys. Desde entonces entrará con ella; la contraseña queda para sudo. ¿Seguir?') &&
                act('install-key')
              }
            >
              Usar una clave en vez de la contraseña
            </button>
          </>
        )}
      </footer>
    </section>
  );
}

/** The console on the right, over any view (#/…/m/<id>). */
/** What the operator ran lately, newest first: the log of its work. */
function RecentCommands(props: { machine: string; version: unknown }) {
  const [list, setList] = useState<MachineCommand[]>([]);
  useEffect(() => {
    api<MachineCommand[]>(`/api/machines/${props.machine}/commands?limit=20`).then(setList, () => {});
  }, [props.machine, props.version]);
  const runs = list.filter((c) => c.kind === 'run' || c.kind === 'upload' || c.kind === 'download' || c.kind === 'query');
  if (!runs.length) return null;
  const STATUS: Record<MachineCommand['status'], string> = {
    queued: 'en cola', pending: 'esperando tu aprobación', approved: 'aprobado', rejected: 'no aprobado', running: 'en marcha', done: 'hecho', failed: 'falló',
  };
  return (
    <details class="console-log">
      <summary>Últimos comandos (del operador y de los consejeros)</summary>
      <ul>
        {runs.map((c) => (
          <li key={c.id}>
            {c.actor && (
              <span class="command-actor" style={{ '--c': PEOPLE.get(c.actor)?.color } as any} title="Una consulta de un consejero, aparte de la consola">
                {PEOPLE.get(c.actor)?.name ?? c.actor}
              </span>
            )}
            <code>{c.kind === 'run' || c.kind === 'query' ? c.input.command : `${c.kind === 'upload' ? '↑' : '↓'} ${c.input.local} ${c.kind === 'upload' ? '→' : '←'} ${c.input.remote}`}</code>
            <span class="meta">
              {' '}
              {c.status === 'done' && c.exitCode !== null ? `código ${c.exitCode}` : STATUS[c.status]}
              {c.error && c.error !== 'running' ? ` · ${c.error}` : ''} · {ago(c.createdAt)}
              {c.ticketId ? (
                <>
                  {' · '}
                  <a href={`#/board/t/${c.ticketId}`}>#{c.ticketId}</a>
                </>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The state that sums up all the machines, for the bar's button: the one that most needs looking at. */
function overall(machines: MachineView[]): string {
  const states = machines.map((m) => m.session.state);
  if (states.some((x) => x === 'needs-password' || x === 'unknown-host' || x === 'error')) return 'attention';
  if (machines.some((m) => m.session.busy)) return 'busy';
  if (states.some((x) => x === 'connecting' || x === 'reconnecting')) return 'connecting';
  if (states.includes('on')) return 'on';
  return 'off';
}

/** The round button on the left of the bar: opens the machines' drawer. */
export function MachinesButton(props: { machines: MachineView[]; open: boolean; toggle: () => void }) {
  const state = overall(props.machines);
  const label: string = ({
    attention: 'Una máquina necesita que hagas algo',
    busy: 'Un operador está ejecutando algo',
    connecting: 'Conectando',
    on: 'Conectadas',
    off: 'Sin conexión',
  } as Record<string, string>)[state];
  return (
    <button
      class={`machines-button state-${state} ${props.open ? 'active' : ''}`}
      onClick={props.toggle}
      aria-expanded={props.open}
      aria-label={`Máquinas: ${label}`}
      title={`Máquinas (${props.machines.length}): ${label.toLowerCase()}`}
    >
      <ScreenIcon />
      <span class="machines-button-dot" aria-hidden="true" />
    </button>
  );
}

/**
 * The machines' drawer: full height on the right, half the width (at least 1000px), over the page.
 * With more than one machine, their list goes down its left side.
 */
export function MachinesDrawer(props: { state: State; selected: string; select: (id: string) => void; close: () => void }) {
  const machines = props.state.machines ?? [];
  const current = machines.find((m) => m.id === props.selected) ?? machines[0];
  useEffect(() => {
    // Esc closes it, but not from the terminal: there it belongs to the machine (vim, less…).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement | null)?.closest?.('.console-screen')) props.close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [props.close]);
  return (
    <aside class={`machines-drawer ${machines.length > 1 ? 'with-list' : ''}`} aria-label="Máquinas">
      {machines.length > 1 && (
        <nav class="machine-list" aria-label="Máquinas">
          {machines.map((m) => (
            <button key={m.id} class={m.id === current?.id ? 'active' : ''} style={{ '--c': m.color } as any} onClick={() => props.select(m.id)} aria-current={m.id === current?.id}>
              <span class={`console-dot state-${m.session.state}`} aria-hidden="true" />
              <span class="machine-list-name">
                <strong>{m.name}</strong>
                <span class="meta">{STATE_LABEL[m.session.state]}</span>
              </span>
              {m.session.busy && <span class="spinner" aria-label="ejecutando" />}
            </button>
          ))}
        </nav>
      )}
      <div class="machines-drawer-main">
        {current ? (
          <>
            <MachineConsole machine={current} close={props.close} />
            <RecentCommands machine={current.id} version={props.state} />
          </>
        ) : (
          <>
            <button class="machines-drawer-close" onClick={props.close} aria-label="Cerrar">
              ×
            </button>
            <p class="empty">
              Aún no hay máquinas. Se añaden en <a href="#/settings">Configuración → Máquinas</a>.
            </p>
          </>
        )}
      </div>
    </aside>
  );
}

type Draft = { id?: string; name: string; host: string; user: string; role: string; model: string; mode: MachineMode; color: string; tmux: boolean; autostart: boolean; advisorsLook: boolean; catalog: { services: string; logs: string; containers: string }; readOnly: string };
const COLORS = ['#3d6b8a', '#6b4f8a', '#8a6b3d', '#3d8a6b', '#8a3d55', '#556b2f'];
const ROLE_HINT = `Por ejemplo:
Es la VPS de producción de la web (Ubuntu 24.04). Corre nginx, la app en Node con pm2 (proceso «web») y PostgreSQL.
- El código está en /var/www/web; los logs, en /var/log/nginx y en «pm2 logs web».
- Nunca toques la base de datos ni el firewall sin preguntar.`;

/** Configuración → Máquinas. */
export function MachinesSettings(props: { state: State }) {
  const machines = props.state.machines ?? [];
  const [editing, setEditing] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = async (id?: string) => {
    setError('');
    if (!id) {
      const color = COLORS.find((c) => !machines.some((m) => m.color === c)) ?? COLORS[0];
      return setEditing({ name: '', host: '', user: '', role: '', model: 'sonnet', mode: 'ask', color, tmux: true, autostart: true, advisorsLook: false, catalog: { services: '', logs: '', containers: '' }, readOnly: '' });
    }
    try {
      const m = (await api<Machine[]>('/api/machines')).find((x) => x.id === id);
      if (m)
        setEditing({
          ...m,
          user: m.user ?? '',
          readOnly: m.readOnly.join('\n'),
          catalog: { services: m.advisorCatalog.services.join('\n'), logs: m.advisorCatalog.logs.join('\n'), containers: m.advisorCatalog.containers.join('\n') },
        });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      const { catalog, ...rest } = editing;
      const m = await api<Machine>('/api/machines', { ...rest, advisorCatalog: catalog });
      const isNew = !editing.id;
      setEditing(null);
      // A new one: straight to its console, connecting, so the first login (password, its key) happens there.
      if (isNew) {
        await api(`/api/machines/${m.id}/connect`, {});
        location.hash = `/settings/m/${m.id}`;
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (m: MachineView) => {
    if (!confirm(`¿Quitar la máquina «${m.name}»? Se cierra su sesión y se borra su contraseña guardada. Sus tickets se quedan.`)) return;
    try {
      await api(`/api/machines/${m.id}/remove`, {});
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const set = (patch: Partial<Draft>) => setEditing((d) => (d ? { ...d, ...patch } : d));
  return (
    <section class="settings-card">
      <h2>
        <ScreenIcon /> Máquinas
      </h2>
      <p class="meta">
        Cada máquina tiene su operador: un agente del equipo que trabaja en ella por SSH y recibe encargos como tickets. Es el único que entra; los demás se
        los piden a él. Foreman mantiene la sesión abierta y la puedes ver y usar en su consola. Como mucho 10.
      </p>
      {machines.map((m) => (
        <div class="advisor-setting" key={m.id} style={{ '--c': m.color } as any}>
          <span class="advisor-mark">
            <ScreenIcon />
          </span>
          <strong>{m.name}</strong>
          <code>{m.user ? `${m.user}@${m.host}` : m.host}</code>
          <span class="meta">
            {MODE_LABEL[m.mode]} · {STATE_LABEL[m.session.state].toLowerCase()}
          </span>
          <a href={`#/settings/m/${m.id}`}>Consola</a>
          <button class="link" onClick={() => open(m.id)}>
            Editar
          </button>
          <button class="link" onClick={() => remove(m)}>
            Quitar
          </button>
        </div>
      ))}
      {!editing && machines.length < 10 && (
        <div class="actions">
          <button onClick={() => open()}>Añadir una máquina</button>
        </div>
      )}
      {editing && (
        <form class="advisor-form" onSubmit={(e) => (e.preventDefault(), save())}>
          <label>
            Nombre
            <input value={editing.name} maxLength={24} onInput={(e) => set({ name: e.currentTarget.value })} placeholder="VPS" />
          </label>
          <div class="machine-login">
            <label>
              Máquina
              <input value={editing.host} onInput={(e) => set({ host: e.currentTarget.value.trim() })} placeholder="1.2.3.4 · vps.ejemplo.com:2222 · un alias de ~/.ssh/config" />
            </label>
            <label>
              Usuario
              <input value={editing.user} onInput={(e) => set({ user: e.currentTarget.value.trim() })} placeholder="root" autoComplete="off" spellcheck={false} />
            </label>
            <span class="meta">
              El usuario con el que entra. Vacío: el de ~/.ssh/config o, si no hay, el tuyo de este ordenador. Si la máquina pide contraseña, la consola te la pide al
              conectar (y ahí también puedes cambiar el usuario).
            </span>
          </div>
          <label>
            Papel
            <textarea rows={6} value={editing.role} onInput={(e) => set({ role: e.currentTarget.value })} placeholder={ROLE_HINT} />
            <span class="meta">Qué es esa máquina, qué corre, dónde está cada cosa y qué no tocar nunca. Es lo que el operador sabe de ella.</span>
          </label>
          <fieldset class="machine-modes">
            <legend>Qué puede hacer solo</legend>
            {(['look', 'ask', 'free'] as MachineMode[]).map((mode) => (
              <label class="check" key={mode}>
                <input type="radio" name="mode" checked={editing.mode === mode} onChange={() => set({ mode })} />
                <span>
                  <strong>{MODE_LABEL[mode]}</strong> <span class="meta">{MODE_HELP[mode]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label>
            Modelo
            <select value={editing.model} onChange={(e) => set({ model: e.currentTarget.value })}>
              <option value="sonnet">Sonnet</option>
              <option value="opus">Opus</option>
              <option value="haiku">Haiku</option>
            </select>
          </label>
          <label class="check">
            <input type="checkbox" checked={editing.tmux} onChange={(e) => set({ tmux: e.currentTarget.checked })} />
            <span>
              Trabajar dentro de tmux <span class="meta">(la sesión sobrevive a cortes y a reinicios de Foreman; si la máquina no lo tiene, la consola ofrece instalarlo)</span>
            </span>
          </label>
          <label class="check">
            <input type="checkbox" checked={editing.autostart} onChange={(e) => set({ autostart: e.currentTarget.checked })} />
            <span>Conectar al arrancar Foreman</span>
          </label>
          <label class="check">
            <input type="checkbox" checked={editing.advisorsLook} onChange={(e) => set({ advisorsLook: e.currentTarget.checked })} />
            <span>
              Los consejeros pueden consultarla{' '}
              <span class="meta">
                (consultas de un catálogo, nunca comandos libres: estado general, procesos, puertos, versiones, contenedores y lo que pongas abajo. Van aparte de la consola del
                operador, sin molestarle, y con los secretos tachados. Sin esto, solo ven su estado y lo que ha hecho el operador)
              </span>
            </span>
          </label>
          {editing.advisorsLook && (
            <div class="machine-catalog">
              <label>
                Servicios
                <textarea rows={3} value={editing.catalog.services} onInput={(e) => set({ catalog: { ...editing.catalog, services: e.currentTarget.value } })} placeholder={'nginx\npostgresql'} />
                <span class="meta">Su estado y sus logs (systemd). Uno por línea.</span>
              </label>
              <label>
                Logs
                <textarea rows={3} value={editing.catalog.logs} onInput={(e) => set({ catalog: { ...editing.catalog, logs: e.currentTarget.value } })} placeholder={'/var/log/nginx/error.log'} />
                <span class="meta">Sus últimas líneas. Rutas absolutas; nada con nombre de secreto (.env, claves…).</span>
              </label>
              <label>
                Contenedores
                <textarea rows={3} value={editing.catalog.containers} onInput={(e) => set({ catalog: { ...editing.catalog, containers: e.currentTarget.value } })} placeholder="web" />
                <span class="meta">Sus logs (Docker). Uno por línea.</span>
              </label>
            </div>
          )}
          <details>
            <summary class="meta">Comandos de consulta propios</summary>
            <label>
              <textarea rows={3} value={editing.readOnly} onInput={(e) => set({ readOnly: e.currentTarget.value })} placeholder={'pm2 list\npm2 logs --nostream'} />
              <span class="meta">Uno por línea: comandos que solo miran y que el operador puede ejecutar sin preguntar, además de los de siempre (ls, cat, tail, journalctl, systemctl status…).</span>
            </label>
          </details>
          <div class="advisor-colors" role="radiogroup" aria-label="Color">
            <span class="meta">Color</span>
            {COLORS.map((c) => (
              <button type="button" key={c} role="radio" aria-checked={editing.color === c} aria-label={c} class={editing.color === c ? 'on' : ''} style={{ background: c }} onClick={() => set({ color: c })} />
            ))}
          </div>
          {error && <p class="error">{error}</p>}
          <div class="actions">
            <button type="button" onClick={() => setEditing(null)} disabled={busy}>
              Cancelar
            </button>
            <button class="primary" type="submit" disabled={busy || !editing.name.trim() || !editing.host.trim() || !editing.role.trim()}>
              {editing.id ? 'Guardar' : 'Añadir y conectar'}
            </button>
          </div>
        </form>
      )}
      {!editing && error && <p class="error">{error}</p>}
    </section>
  );
}
