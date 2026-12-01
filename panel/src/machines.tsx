import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ago, api, duration, PEOPLE, SidePanel, url, type Machine, type MachineCommand, type MachineConn, type MachineMode, type MachineView, type State, type WarpView } from './shared.tsx';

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

/** A padlock: a machine nobody can connect to. */
export function LockIcon(props: { size?: number }) {
  const s = props.size ?? 12;
  return (
    <svg class="lock-icon" viewBox="0 0 16 16" width={s} height={s} aria-hidden="true">
      <rect x="3" y="7" width="10" height="7.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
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
export function MachineConsole(props: { machine: MachineView; state: State; close?: () => void }) {
  const m = props.machine;
  const s = m.session;
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [login, setLogin] = useState(s.user ?? '');
  const [configuring, setConfiguring] = useState(false);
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
        {s.locked && (
          <span class="badge machine-locked" title="Bloqueada desde Máquinas: nadie se puede conectar hasta que la desbloquees allí">
            <LockIcon /> Bloqueada
          </span>
        )}
        <span class="badge" title={MODE_HELP[m.mode]}>{MODE_LABEL[m.mode]}</span>
        {live && m.tmux && s.tmux && <span class="badge" title="La sesión vive en tmux: sigue aunque se corte la conexión o se reinicie Foreman">tmux</span>}
        <span class="console-actions">
          {(s.state === 'off' || s.state === 'error') && !s.locked && (
            <button class="primary" disabled={busy} onClick={() => act('connect')}>
              Conectar
            </button>
          )}
          {(live || s.state === 'connecting' || s.state === 'reconnecting') && (
            <button disabled={busy} onClick={() => act('disconnect')} title="Cierra la conexión. Con tmux, lo que corre en la máquina sigue">
              Desconectar
            </button>
          )}
          <button class="icon-button" onClick={() => setConfiguring(true)} title="Configurar la máquina: qué es, qué puede hacer el operador y cómo entra Foreman" aria-label={`Configurar ${m.name}`}>
            ⚙
          </button>
          {props.close && (
            <button onClick={props.close} aria-label="Cerrar la consola">
              ×
            </button>
          )}
        </span>
      </div>

      {live && (
        <div class={`console-keyboard ${s.control} ${s.busy && s.control === 'agent' ? 'busy' : ''}`}>
          {s.control === 'human' ? (
            <>
              <span>
                {s.wanted ? (
                  <strong>
                    Tienes el teclado y el operador lo necesita para seguir con {s.wanted.tickets.map((t) => `#${t}`).join(', ')}.
                  </strong>
                ) : (
                  'Tienes el teclado: el operador espera.'
                )}
              </span>
              <button class={s.wanted ? 'primary' : ''} onClick={() => act('control', { who: 'agent' })}>
                Devolver al operador
              </button>
            </>
          ) : s.busy ? (
            <>
              <span class="console-running" title={s.busy.command}>
                El operador ejecuta <code>{s.busy.command.length > 300 ? `${s.busy.command.slice(0, 297)}…` : s.busy.command}</code> · {duration(s.busy.startedAt, null)}
              </span>
              <button onClick={() => act('interrupt')} title="Manda Ctrl+C a la consola">
                Cortar
              </button>
              <button
                onClick={() =>
                  confirm('El operador está ejecutando un comando. Si tomas el control, el comando sigue en marcha y lo que escribas le llega a él. ¿Tomar el control?') &&
                  act('control', { who: 'human' })
                }
                title="Pasa el teclado a ti. El comando del operador sigue en marcha"
              >
                Tomar el control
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

      {s.locked && (
        <p class="console-note">
          Está bloqueada: nadie se puede conectar, ni tú ni su operador. Se desbloquea en <a href="/#/maquinas">Máquinas</a>.
        </p>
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
        Entra con {s.access}
        {s.hasPassword && s.access !== 'la contraseña' ? ' (y tiene la contraseña para sudo)' : ''}.{' '}
        <button class="link" onClick={() => setConfiguring(true)}>
          Cambiar
        </button>
        {s.hasPassword && (
          <>
            {' · '}
            <button class="link" onClick={() => confirm('¿Olvidar la contraseña guardada? La próxima vez la pedirá otra vez.') && act('forget-password')}>
              Olvidar la contraseña
            </button>
          </>
        )}
      </footer>
      {configuring && <MachineEditor state={props.state} id={m.id} close={() => setConfiguring(false)} />}
    </section>
  );
}

/** The console on the right, over any view (#/…/m/<id>). */
type Access = {
  method: 'default' | 'password' | 'foreman' | 'own';
  key: string | null;
  label: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
  connected: boolean;
  foremanKey: { fingerprint: string; installed: boolean | null } | null;
  keys: { path: string; name: string; type: string; fingerprint: string; comment: string; encrypted: boolean; installed: boolean | null }[];
};

/**
 * Acceso: how Foreman gets into the machine, and changing it. A new way in is tried on a connection
 * of its own before it's kept, so the open one is never lost.
 */
function AccessPanel(props: { machine: MachineView }) {
  const m = props.machine;
  const [access, setAccess] = useState<Access | null>(null);
  const [choice, setChoice] = useState<string>('');
  const [passphrase, setPassphrase] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const load = () =>
    api<Access>(`/api/machines/${m.id}/access`).then(
      (a) => (setAccess(a), setChoice((c) => c || (a.method === 'own' ? `own:${a.key}` : a.method))),
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    load();
  }, [m.id]);
  const run = async (what: string, path: string, body: unknown, ok: string) => {
    setBusy(what);
    setError('');
    setDone('');
    try {
      const r = await api<Access | MachineView>(`/api/machines/${m.id}/${path}`, body);
      if ('keys' in r) setAccess(r);
      else await load();
      setPassphrase('');
      setDone(ok);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  if (!access) return <div class="access-panel meta">{error || 'Cargando…'}</div>;
  const current = access.method === 'own' ? `own:${access.key}` : access.method;
  const own = choice.startsWith('own:') ? access.keys.find((k) => `own:${k.path}` === choice) : null;
  const needsPassphrase = !!own?.encrypted && !(access.method === 'own' && access.key === own.path && access.hasPassphrase);
  const installed = (v: boolean | null) => (v === null ? null : v ? <span class="badge ok">en la máquina</span> : <span class="badge">no está en la máquina</span>);
  const option = (value: string, title: preact.ComponentChildren, detail: preact.ComponentChildren, disabled = false) => (
    <label class={`check access-option ${disabled ? 'disabled' : ''}`} key={value}>
      <input type="radio" name={`access-${m.id}`} checked={choice === value} disabled={disabled} onChange={() => (setChoice(value), setDone(''), setError(''))} />
      <span>
        <strong>{title}</strong>
        {value === current && <span class="badge">ahora</span>} <span class="meta">{detail}</span>
      </span>
    </label>
  );
  return (
    <div class="access-panel">
      <p class="meta">
        Cómo entra Foreman en {m.name}. El operador no lo ve ni lo necesita: trabaja en la sesión que abre Foreman. Un cambio se prueba antes con una conexión aparte, sin cortar la abierta, y vale
        desde la próxima conexión.
      </p>
      <fieldset class="machine-modes">
        {option('default', 'Lo que diga tu ~/.ssh/config', 'Tus claves y tu agente de SSH, como un ssh normal; con la contraseña guardada si la pide.')}
        {option('password', 'Contraseña', access.hasPassword ? 'La guardada.' : 'No hay ninguna guardada: la pide la consola al conectar.', !access.hasPassword)}
        {option(
          'foreman',
          'La clave de Foreman',
          access.foremanKey ? (
            <>
              Una clave solo para esta máquina, guardada por Foreman. <code>{access.foremanKey.fingerprint}</code> {installed(access.foremanKey.installed)}
            </>
          ) : (
            'Aún no existe: créala e instálala abajo.'
          ),
          !access.foremanKey,
        )}
        {access.keys.map((k) =>
          option(
            `own:${k.path}`,
            <>Tu clave {k.name}</>,
            <>
              {k.type} · {k.comment} · <code>{k.fingerprint}</code>
              {k.encrypted ? ' · con frase de paso' : ''} {installed(k.installed)}
            </>,
          ),
        )}
        {!access.keys.length && <p class="meta">No hay claves tuyas en ~/.ssh (un .pub con su clave privada al lado).</p>}
      </fieldset>
      {needsPassphrase && (
        <div class="console-ask-row">
          <input type="password" value={passphrase} onInput={(e) => setPassphrase(e.currentTarget.value)} placeholder={`frase de paso de ${own!.name}`} aria-label="Frase de paso" autoComplete="off" />
          <label class="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} /> Recordar
          </label>
        </div>
      )}
      <div class="actions">
        <button
          class="primary"
          disabled={!!busy || choice === current || (needsPassphrase && !passphrase)}
          onClick={() =>
            run(
              'access',
              'access',
              { method: own ? 'own' : choice, key: own?.path, passphrase: passphrase || undefined, remember },
              'Hecho: ha entrado con el acceso nuevo, que se usará desde la próxima conexión.',
            )
          }
        >
          {busy === 'access' ? 'Probando…' : 'Probar y usar'}
        </button>
        {own && own.installed === false && (
          <button disabled={!!busy || !access.connected} onClick={() => run('install', 'install-key', { key: own.path }, `${own.name} está ya en la máquina. Ahora puedes probarla.`)}>
            Instalar {own.name} en la máquina
          </button>
        )}
        {!access.foremanKey && (
          <button disabled={!!busy || !access.connected} onClick={() => run('install', 'install-key', { key: 'foreman' }, 'Clave de Foreman creada e instalada. Ahora puedes probarla.')}>
            Crear e instalar la clave de Foreman
          </button>
        )}
        {access.foremanKey && access.method !== 'foreman' && (
          <button
            disabled={!!busy || !access.connected}
            onClick={() =>
              confirm('Se quita la clave de Foreman del authorized_keys de la máquina y Foreman la olvida. ¿Seguir?') &&
              run('remove', 'remove-foreman-key', {}, 'Clave de Foreman quitada de la máquina.')
            }
          >
            Retirar la clave de Foreman
          </button>
        )}
      </div>
      {!access.connected && <p class="meta">Para instalar o retirar claves, la máquina tiene que estar conectada.</p>}
      {done && <p class="access-done">{done}</p>}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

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
      // A settings panel open over it takes the Esc for itself.
      if (e.key === 'Escape' && !(e.target as HTMLElement | null)?.closest?.('.console-screen') && !document.querySelector('aside.side-panel.config')) props.close();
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
            <MachineConsole machine={current} state={props.state} close={props.close} />
            <RecentCommands machine={current.id} version={props.state} />
          </>
        ) : (
          <>
            <button class="machines-drawer-close" onClick={props.close} aria-label="Cerrar">
              ×
            </button>
            <p class="empty">
              Aún no hay máquinas. Se añaden en <a href="#/settings/maquinas">Configuración → Máquinas</a>.
            </p>
          </>
        )}
      </div>
    </aside>
  );
}

type Draft = { id?: string; name: string; host: string; user: string; role: string; model: string; mode: MachineMode; color: string; tmux: boolean; warp: boolean; autostart: boolean; advisorsLook: boolean; catalog: { services: string; logs: string; containers: string }; readOnly: string };
const COLORS = ['#3d6b8a', '#6b4f8a', '#8a6b3d', '#3d8a6b', '#8a3d55', '#556b2f'];
const ROLE_HINT = `Por ejemplo:
Es la VPS de producción de la web (Ubuntu 24.04). Corre nginx, la app en Node con pm2 (proceso «web») y PostgreSQL.
- El código está en /var/www/web; los logs, en /var/log/nginx y en «pm2 logs web».
- Nunca toques la base de datos ni el firewall sin preguntar.`;

/**
 * A machine's settings, in their side panel: what it is, what its operator may do, what the
 * advisors may see, and how Foreman gets in (Acceso). The one place where a machine is configured,
 * opened from Configuración and from its console.
 */
/**
 * A machine in this project: a new one (Foreman's, assigned here), one of Foreman's to assign
 * (`assign`: only what is the project's), or one it has (`id`).
 */
export function MachineEditor(props: { state: State; id: string | null; assign?: MachineConn | null; close: () => void }) {
  const machines = props.state.machines ?? [];
  const [editing, setEditing] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    if (!props.id) {
      const a = props.assign;
      const color = a?.color ?? COLORS.find((c) => !machines.some((m) => m.color === c)) ?? COLORS[0];
      return setEditing({ name: a?.name ?? '', host: a?.host ?? '', user: a?.user ?? '', role: '', model: 'sonnet', mode: 'ask', color, tmux: a?.tmux ?? true, warp: !!a?.warp, autostart: true, advisorsLook: false, catalog: { services: '', logs: '', containers: '' }, readOnly: '' });
    }
    api<Machine[]>('/api/machines').then(
      (list) => {
        const m = list.find((x) => x.id === props.id);
        if (!m) return setError('Esa máquina ya no existe.');
        setEditing({
          ...m,
          warp: !!m.warp,
          user: m.user ?? '',
          readOnly: m.readOnly.join('\n'),
          catalog: { services: m.advisorCatalog.services.join('\n'), logs: m.advisorCatalog.logs.join('\n'), containers: m.advisorCatalog.containers.join('\n') },
        });
      },
      (e) => setError((e as Error).message),
    );
  }, [props.id]);
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      const { catalog, ...rest } = editing;
      const m = await api<Machine>('/api/machines', { ...rest, advisorCatalog: catalog, ...(props.assign ? { machine: props.assign.id } : {}) });
      const isNew = !editing.id;
      props.close();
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
  const remove = async () => {
    if (
      !editing?.id ||
      !confirm(
        `¿Quitar «${editing.name}» de este proyecto? Se cierra la sesión de tmux de este proyecto en la máquina (si había algo en marcha en su consola, se corta) y su operador sale del equipo. Sus tickets se quedan. La máquina sigue en Foreman, con su acceso, para otros proyectos.`,
      )
    )
      return;
    try {
      const r = await api<{ tmuxClosed: boolean | null }>(`/api/machines/${editing.id}/remove`, { closeTmux: true });
      if (r.tmuxClosed === false) alert('No estaba conectada: su sesión de tmux de este proyecto sigue en la máquina. Puedes cerrarla a mano con «tmux kill-session».');
      props.close();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const set = (patch: Partial<Draft>) => setEditing((d) => (d ? { ...d, ...patch } : d));
  const view = props.id ? machines.find((x) => x.id === props.id) : null;
  return (
    <SidePanel config title={props.id ? `Configurar ${editing?.name || view?.name || 'la máquina'}` : props.assign ? `Asignar «${props.assign.name}»` : 'Nueva máquina'} close={props.close}>
      {!editing ? (
        <p class={error ? 'error' : 'meta'}>{error || 'Cargando…'}</p>
      ) : (
        <form class="advisor-form machine-form" onSubmit={(e) => (e.preventDefault(), save())}>
          {props.assign ? (
            <p class="machine-shared">
              <strong>{props.assign.name}</strong> <code>{props.assign.user ? `${props.assign.user}@${props.assign.host}` : props.assign.host}</code>
              <span class="meta">
                Es una máquina de Foreman: su conexión y su acceso son los mismos para todos los proyectos. Aquí eliges lo de este proyecto: el papel de su operador, lo que puede hacer solo, su modelo y lo que pueden ver los consejeros. Tendrá su propia conexión y su propia sesión de tmux.
              </span>
            </p>
          ) : (
          <>
          {view?.shared && (
            <p class="meta machine-shared">La conexión (nombre, máquina, usuario, tmux y color) es de Foreman: si la cambias, cambia en todos los proyectos que la tienen. El papel, el modo, el modelo y lo demás son de este proyecto.</p>
          )}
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
          </>
          )}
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
          {!props.assign && (
          <label class="check">
            <input type="checkbox" checked={editing.tmux} onChange={(e) => set({ tmux: e.currentTarget.checked })} />
            <span>
              Trabajar dentro de tmux <span class="meta">(la sesión sobrevive a cortes y a reinicios de Foreman; si la máquina no lo tiene, la consola ofrece instalarlo)</span>
            </span>
          </label>
          )}
          {!props.assign && (
          <label class="check">
            <input type="checkbox" checked={editing.warp} onChange={(e) => set({ warp: e.currentTarget.checked })} />
            <span>
              Necesita Cloudflare WARP <span class="meta">(solo se llega a ella por WARP: Foreman lo conecta al abrirla y lo para cuando ninguna máquina lo necesita)</span>
            </span>
          </label>
          )}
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
          {!props.assign && (
          <div class="advisor-colors" role="radiogroup" aria-label="Color">
            <span class="meta">Color</span>
            {COLORS.map((c) => (
              <button type="button" key={c} role="radio" aria-checked={editing.color === c} aria-label={c} class={editing.color === c ? 'on' : ''} style={{ background: c }} onClick={() => set({ color: c })} />
            ))}
          </div>
          )}
          {error && <p class="error">{error}</p>}
          <div class="actions">
            <button type="button" onClick={props.close} disabled={busy}>
              Cancelar
            </button>
            {editing.id && (
              <button type="button" class="danger-link" onClick={remove} disabled={busy}>
                Quitar del proyecto
              </button>
            )}
            <button class="primary" type="submit" disabled={busy || !editing.name.trim() || !editing.host.trim() || !editing.role.trim()}>
              {editing.id ? 'Guardar' : props.assign ? 'Asignar y conectar' : 'Añadir y conectar'}
            </button>
          </div>
        </form>
      )}
      {view && (
        <section class="machine-form-access">
          <h3>Acceso</h3>
          <AccessPanel machine={view} />
        </section>
      )}
    </SidePanel>
  );
}

/** Configuración → Máquinas: the list; each one's settings open in its side panel. */
export function MachinesSettings(props: { state: State }) {
  const machines = props.state.machines ?? [];
  const [editor, setEditor] = useState<string | null>(null);
  // Foreman's machines this project doesn't have yet (specs/maquinas-globales.md).
  const [available, setAvailable] = useState<MachineConn[]>([]);
  const [assign, setAssign] = useState<MachineConn | null>(null);
  useEffect(() => {
    api<MachineConn[]>('/api/machines/available').then(setAvailable, () => setAvailable([]));
  }, [machines.length, editor, assign]);
  return (
    <section class="settings-card">
      <h2>
        <ScreenIcon /> Máquinas
      </h2>
      <p class="meta">
        Las máquinas son de Foreman y cada proyecto se asigna las que usa (todas, en la página de inicio de Foreman → Máquinas). En cada proyecto, la máquina tiene su
        operador: un agente del equipo que trabaja en ella por SSH y recibe encargos como tickets. Es el único que entra; los demás se los piden a él. Cada proyecto
        tiene su propia conexión y su propia sesión de tmux, y la puedes ver y usar en su consola. Como mucho 10.
      </p>
      {machines.map((m) => (
        <div class="advisor-setting" key={m.id} style={{ '--c': m.color } as any}>
          <span class="advisor-mark">
            <ScreenIcon />
          </span>
          <strong>{m.name}</strong>
          <code>{m.user ? `${m.user}@${m.host}` : m.host}</code>
          <span class="meta">
            {MODE_LABEL[m.mode]} · {STATE_LABEL[m.session.state].toLowerCase()} · entra con {m.session.access}
            {m.shared ? ' · de Foreman' : ''}
          </span>
          <a href={`#/board/m/${m.id}`}>Consola</a>
          <button class="link" onClick={() => setEditor(m.id)}>
            Configurar
          </button>
        </div>
      ))}
      {machines.length < 10 && (
        <div class="actions">
          {available.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const c = available.find((x) => x.id === e.currentTarget.value);
                if (c) setAssign(c);
              }}
              aria-label="Asignar una máquina de Foreman"
            >
              <option value="">Asignar una máquina de Foreman…</option>
              {available.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name} ({c.user ? `${c.user}@${c.host}` : c.host})
                </option>
              ))}
            </select>
          )}
          <button onClick={() => setEditor('new')}>Añadir una máquina nueva</button>
        </div>
      )}
      {editor && <MachineEditor state={props.state} id={editor === 'new' ? null : editor} close={() => setEditor(null)} />}
      {assign && <MachineEditor state={props.state} id={null} assign={assign} close={() => setAssign(null)} />}
    </section>
  );
}

/**
 * Foreman's machines, at the root (specs/maquinas-globales.md): how to reach each and which projects
 * have it, with its mode and its connection there. The connection is changed here (for every
 * project); a machine no project uses can be deleted, with its secrets. Assigning, and Acceso, are
 * done from a project.
 */
/** The projects with a connection to it open (or opening). */
const connected = (c: MachineConn) => (c.projects ?? []).filter((p) => p.state !== 'off' && p.state !== 'error' && p.state !== 'needs-password' && p.state !== 'unknown-host');

export function MachinesScreen(props: { projects: { id: string; name: string }[] }) {
  const [list, setList] = useState<MachineConn[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<MachineConn | null>(null);
  const load = () => api<MachineConn[]>('/api/machines').then(setList, (e) => setError((e as Error).message));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const post = async (c: MachineConn, what: 'disconnect' | 'lock' | 'unlock') => {
    setBusy(c.id);
    setError('');
    try {
      setList(await api<MachineConn[]>(`/api/machines/${c.id}/${what}`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const lock = (c: MachineConn) => {
    const on = connected(c);
    if (on.length && !confirm(`Bloquear «${c.name}» la desconecta antes de ${on.map((p) => p.name).join(', ')}. Con tmux, lo que corre en la máquina sigue; un comando de un operador a medias se corta. Mientras esté bloqueada, nadie se puede conectar.`)) return;
    post(c, 'lock');
  };
  const remove = async (c: MachineConn) => {
    if (!confirm(`¿Borrar «${c.name}» de Foreman? Se borran su acceso y sus secretos (contraseña, clave de Foreman) de este ordenador. No toca la máquina.`)) return;
    try {
      setList(await api<MachineConn[]>(`/api/machines/${c.id}/remove`, {}));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section class="machines-root">
      <p class="meta">
        Las máquinas son de Foreman: su dirección, su usuario y cómo se entra (con su contraseña o su clave) son los mismos para todos los proyectos. Cada proyecto se
        asigna las que usa en Configuración → Máquinas, con su operador y su modo, y abre su propia conexión. Una máquina nueva se crea desde un proyecto, que se la
        asigna a la vez.
      </p>
      {error && <p class="error">{error}</p>}
      {list?.some((c) => c.warp) && <WarpStatus />}
      {list === null ? (
        <p class="meta">Cargando…</p>
      ) : !list.length ? (
        <p class="empty">Todavía no hay máquinas. Añade una desde un proyecto: Configuración → Máquinas.</p>
      ) : (
        <div class="machines-root-list">
          {list.map((c) => (
            <article class="machine-card" key={c.id} style={{ '--c': c.color } as any}>
              <header>
                <span class="advisor-mark">
                  <ScreenIcon />
                </span>
                <strong>{c.name}</strong>
                <code>{c.user ? `${c.user}@${c.host}` : c.host}</code>
                {c.warp && (
                  <span class="badge" title="Solo se llega a ella por Cloudflare WARP: Foreman lo conecta al abrirla">
                    WARP
                  </span>
                )}
                {c.locked && (
                  <span class="badge machine-locked" title="Nadie se puede conectar hasta que la desbloquees">
                    <LockIcon /> Bloqueada
                  </span>
                )}
              </header>
              {c.projects?.length ? (
                <ul>
                  {c.projects.map((p) => (
                    <li key={p.id}>
                      <a href={`/p/${p.id}/#/board/m/${c.id}`}>{p.name}</a> <span class="meta">· {MODE_LABEL[p.mode]} · {(STATE_LABEL as Record<string, string>)[p.state]?.toLowerCase() ?? p.state}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p class="meta">Ningún proyecto la tiene asignada.</p>
              )}
              <div class="actions">
                {connected(c).length > 0 && (
                  <button class="link" disabled={busy === c.id} onClick={() => post(c, 'disconnect')} title="Cierra la conexión de todos los proyectos que la tienen abierta. Con tmux, lo que corre en la máquina sigue">
                    Desconectar de todo
                  </button>
                )}
                {c.locked ? (
                  <button class="link" disabled={busy === c.id} onClick={() => post(c, 'unlock')} title="Los proyectos vuelven a poder conectarse (los que se conectan solos, al reiniciar Foreman o al pulsar Conectar)">
                    Desbloquear
                  </button>
                ) : (
                  <button class="link" disabled={busy === c.id} onClick={() => lock(c)} title="Nadie se puede conectar, ni la persona ni los operadores, hasta que la desbloquees">
                    Bloquear
                  </button>
                )}
                <button class="link" onClick={() => setEditing(c)}>
                  Cambiar la conexión
                </button>
                {!c.projects?.length && (
                  <button class="danger-link" onClick={() => remove(c)}>
                    Borrar de Foreman
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {props.projects.length > 0 && list && list.length > 0 && (
        <p class="meta">Para asignar una a un proyecto: en el proyecto, Configuración → Máquinas → «Asignar una máquina de Foreman».</p>
      )}
      {editing && <ConnEditor conn={editing} close={() => setEditing(null)} saved={(l) => (setList(l), setEditing(null))} />}
    </section>
  );
}

/** How to reach one of Foreman's machines: for every project that has it. */
function ConnEditor(props: { conn: MachineConn; close: () => void; saved: (list: MachineConn[]) => void }) {
  const [d, setD] = useState({ name: props.conn.name, host: props.conn.host, user: props.conn.user ?? '', tmux: props.conn.tmux, warp: !!props.conn.warp, color: props.conn.color });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      props.saved(await api<MachineConn[]>(`/api/machines/${props.conn.id}`, d));
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const n = props.conn.projects?.length ?? 0;
  return (
    <SidePanel config title={`Conexión de ${props.conn.name}`} close={props.close}>
      <form class="advisor-form machine-form" onSubmit={save}>
        {n > 0 && <p class="meta machine-shared">La usa{n === 1 ? '' : 'n'} {props.conn.projects!.map((p) => p.name).join(', ')}: el cambio vale para todos, desde su próxima conexión.</p>}
        <label>
          Nombre
          <input value={d.name} maxLength={24} onInput={(e) => setD({ ...d, name: e.currentTarget.value })} />
        </label>
        <div class="machine-login">
          <label>
            Máquina
            <input value={d.host} onInput={(e) => setD({ ...d, host: e.currentTarget.value.trim() })} />
          </label>
          <label>
            Usuario
            <input value={d.user} onInput={(e) => setD({ ...d, user: e.currentTarget.value.trim() })} autoComplete="off" spellcheck={false} />
          </label>
        </div>
        <label class="check">
          <input type="checkbox" checked={d.tmux} onChange={(e) => setD({ ...d, tmux: e.currentTarget.checked })} />
          <span>Trabajar dentro de tmux</span>
        </label>
        <label class="check">
          <input type="checkbox" checked={d.warp} onChange={(e) => setD({ ...d, warp: e.currentTarget.checked })} />
          <span>
            Necesita Cloudflare WARP <span class="meta">(Foreman lo conecta al abrirla y lo para cuando ninguna lo necesita)</span>
          </span>
        </label>
        <div class="advisor-colors" role="radiogroup" aria-label="Color">
          <span class="meta">Color</span>
          {COLORS.map((c) => (
            <button type="button" key={c} role="radio" aria-checked={d.color === c} aria-label={c} class={d.color === c ? 'on' : ''} style={{ background: c }} onClick={() => setD({ ...d, color: c })} />
          ))}
        </div>
        <p class="meta">El acceso (contraseña, la clave de Foreman o una tuya) se prueba y se guarda desde la consola de cualquier proyecto que la tenga: vale para todos.</p>
        {error && <p class="error">{error}</p>}
        <div class="actions">
          <button type="button" onClick={props.close} disabled={busy}>
            Cancelar
          </button>
          <button class="primary" disabled={busy || !d.name.trim() || !d.host.trim()}>
            Guardar
          </button>
        </div>
      </form>
    </SidePanel>
  );
}

/** Cloudflare WARP on this computer: how it is, and what Foreman needs to manage it (src/warp.ts). */
function WarpStatus() {
  const [w, setW] = useState<WarpView | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api<WarpView>('/api/warp').then((v) => alive && setW(v), () => {});
    load();
    const t = setInterval(load, 15_000);
    return () => ((alive = false), clearInterval(t));
  }, []);
  if (!w) return null;
  if (!w.installed) return <p class="meta warp-status">Cloudflare WARP no está instalado en este ordenador: las máquinas que lo necesitan no se podrán conectar.</p>;
  const state = !w.service ? 'parado (no ocupa memoria)' : w.connected ? (w.ours ? `conectado por Foreman${w.users.length ? ` para ${w.users.join(', ')}` : ''}` : 'conectado por ti (Foreman no lo toca)') : 'en marcha, sin conectar';
  return (
    <div class="warp-status">
      <p class="meta">
        <strong>Cloudflare WARP:</strong> {state}. Foreman lo conecta cuando se abre una máquina que lo necesita, y cuando ya no lo necesita ninguna lo desconecta y para su servicio,
        salvo que lo hayas conectado tú.
      </p>
      {w.canManage === false && (
        <p class="meta">
          Para arrancar y parar el servicio Foreman necesita permiso, solo para esos dos comandos y sin contraseña. Añádelo una vez, en una terminal:
          <code class="warp-setup">{w.setup}</code>
        </p>
      )}
      {w.error && <p class="error">{w.error}</p>}
    </div>
  );
}
