import { ChecksCard, LessonsCard } from './autonomy.tsx';
import { LinksSettings } from './links.tsx';
import { WidgetsSettings } from './widgets.tsx';
import { PluginsSettings } from './plugins.tsx';
import { AdvisorsSettings } from './advisors.tsx';
import { BrainsCard } from './brains.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, Chip, SidePanel, useScrollLock, type State } from './shared.tsx';
import { ButtonsSettings } from './buttons.tsx';
import { MachinesSettings } from './machines.tsx';

type ServerLine = { name: string; kind: 'stdio' | 'http' | 'sse'; target: string; env: string[] };
type Known = ServerLine & { from: string };
type Settings = {
  /** The project's checks (src/checks.ts), as its config file has them. */
  checks?: { name: string; run: string; timeout: number; agents?: string[]; paths?: string[] }[];
  configPath: string;
  configFile: string;
  editable: boolean;
  project: { name: string; root: string; timezone: string; guide: string | null; todoFile: string | null; specs: (string | null)[]; planners: string[]; mcpName: string };
  mcp: { defaults: ServerLine[]; agents: { id: string; name: string; own: ServerLine[]; effective: string[] }[] };
  known: Known[];
};
type TestResult = { ok: true; tools: string[] } | { ok: false; error: string };

/** The sections of the settings window, grouped as its menu shows them. */
export const SETTINGS_SECTIONS: [string, [string, string][]][] = [
  ['Proyecto', [['proyecto', 'Proyecto'], ['panel', 'Panel y funcionamiento'], ['reiniciar', 'Reiniciar Foreman']]],
  ['Equipo', [['consejeros', 'Consejeros'], ['maquinas', 'Máquinas'], ['mcp', 'Servidores MCP'], ['plugins', 'Plugins'], ['cerebros', 'Cerebros montados']]],
  ['Calidad', [['comprobaciones', 'Comprobaciones'], ['lecciones', 'Lecciones']]],
  ['Atajos', [['comandos', 'Comandos'], ['enlaces', 'Enlaces'], ['widgets', 'Widgets']]],
];
const SECTION_IDS = SETTINGS_SECTIONS.flatMap(([, items]) => items.map(([id]) => id));

/**
 * The project's settings: a window floating over whatever view was open, with the section in the
 * middle and the menu of sections on the right. Like the config side panels, only × or Esc close it.
 */
export function SettingsView(props: { state: State; version: number; section?: string | null; close: () => void; panel?: preact.ComponentChildren }) {
  const [data, setData] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  const section = props.section && SECTION_IDS.includes(props.section) ? props.section : 'proyecto';
  useEffect(() => {
    api<Settings>('/api/settings').then(setData, (e) => setError((e as Error).message));
  }, [props.version]);
  useScrollLock(true);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      // A side panel or a ticket opened from here closes first.
      if (e.key !== 'Escape' || document.querySelector('aside.side-panel, aside.detail')) return;
      props.close();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [props.close]);
  const body = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
    // On a phone the menu is one row that scrolls sideways: the section open stays in sight.
    nav.current?.querySelector('a.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section]);

  return (
    <>
      <div class="settings-backdrop" aria-hidden="true" />
      <div class="settings-window" role="dialog" aria-modal="true" aria-label="Configuración">
        <div class="settings-window-head">
          <h2>
            Configuración <span class="meta">· {props.state.project.name}</span>
          </h2>
          <button onClick={props.close} aria-label="Cerrar">
            ×
          </button>
        </div>
        <div class="settings-window-body">
          <div class="settings-content" ref={body}>
            {!data ? <p class="meta">{error || 'Cargando…'}</p> : <SettingsSection {...props} section={section} data={data} setData={setData} />}
          </div>
          <nav class="settings-nav" aria-label="Secciones" ref={nav}>
            {SETTINGS_SECTIONS.map(([group, items]) => (
              <div class="settings-nav-group" key={group}>
                <span class="settings-nav-title">{group}</span>
                {items.map(([id, label]) => (
                  <a href={`#/settings/${id}`} class={id === section ? 'active' : ''} aria-current={id === section ? 'page' : undefined} key={id}>
                    {label}
                  </a>
                ))}
              </div>
            ))}
          </nav>
        </div>
      </div>
    </>
  );
}

function SettingsSection(props: { section: string; data: Settings; setData: (s: Settings) => void; state: State; version: number; panel?: preact.ComponentChildren }) {
  const { data, state } = props;
  const p = data.project;
  switch (props.section) {
    case 'panel':
      return <>{props.panel}</>;
    case 'reiniciar':
      return <RestartSettings state={state} />;
    case 'consejeros':
      return <AdvisorsSettings state={state} />;
    case 'maquinas':
      return <MachinesSettings state={state} />;
    case 'mcp':
      return <McpSettings data={data} onChange={props.setData} />;
    case 'cerebros':
      return (
        <section class="settings-card">
          <h2>Cerebros montados</h2>
          <BrainsCard project={state.project.id} />
        </section>
      );
    case 'comprobaciones':
      return (
        <section class="settings-card">
          <h2>Comprobaciones</h2>
          <ChecksCard checks={data.checks ?? []} configFile={data.configFile} />
        </section>
      );
    case 'lecciones':
      return (
        <section class="settings-card">
          <h2>Lecciones</h2>
          <LessonsCard version={props.version} />
        </section>
      );
    case 'comandos':
      return <ButtonsSettings state={state} />;
    case 'enlaces':
      return <LinksSettings state={state} />;
    case 'widgets':
      return <WidgetsSettings version={props.version} />;
    case 'plugins':
      return <PluginsSettings state={state} version={props.version} />;
  }
  return (
    <section class="settings-card">
      <h2>Proyecto</h2>
      <dl class="settings-terms">
        <dt>Nombre</dt>
        <dd>
          <ProjectName name={state.project.name} configFile={data.configFile} />
        </dd>
        <dt>Carpeta</dt>
        <dd>
          <code>{p.root}</code>
        </dd>
        <dt>Configuración</dt>
        <dd>
          <code>{data.configFile}</code>
          {!data.editable && <span class="meta"> · de antes de Foreman: aquí solo se puede ver, se cambia a mano</span>}
        </dd>
        <dt>Planificadores</dt>
        <dd>{p.planners.length ? p.planners.map((id) => <Chip id={id} key={id} />) : <span class="meta">ninguno</span>}</dd>
        <dt>Zona horaria</dt>
        <dd>{p.timezone}</dd>
        <dt>Guía</dt>
        <dd>{p.guide ? <code>{p.guide}</code> : <span class="meta">sin guía</span>}</dd>
        <dt>Especificaciones</dt>
        <dd>{p.specs.length ? p.specs.map((s) => <code key={s}>{s} </code>) : <span class="meta">ninguna carpeta</span>}</dd>
        <dt>TODO</dt>
        <dd>
          <code>{p.todoFile}</code>
        </dd>
      </dl>
      <p class="meta">
        La forma de decidir de cada agente está en la pestaña Agentes. Lo demás se cambia en <code>{data.configFile}</code>: Foreman lo relee solo.
      </p>
      <RemoveProject id={state.project.id} name={state.project.name} root={p.root} configFile={data.configFile} />
    </section>
  );
}

/**
 * Taking the project out of Foreman, with two safeties: a button that opens the confirmation, and
 * its name typed by hand (pasting or dropping text doesn't count). Optionally, Foreman's data for it
 * is deleted too (its data folder, its foreman.json and its secrets), never its code.
 */
function RemoveProject(props: { id: string; name: string; root: string; configFile: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [purge, setPurge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  const matches = typed.trim() === props.name.trim();
  const close = () => (setOpen(false), setTyped(''), setPurge(false), setError(''), setBlocked(false));
  const noPaste = (e: Event) => (e.preventDefault(), setBlocked(true));
  const remove = async () => {
    if (!matches || busy) return;
    if (purge && !confirm(`Vas a borrar para siempre los tickets, conversaciones y registros de «${props.name}», su ${props.configFile} y sus secretos. ¿Seguro?`)) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/projects/remove', { id: props.id, confirm: typed, purge });
      location.href = '/';
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  if (!open)
    return (
      <div class="remove-project">
        <h3>Quitar de Foreman</h3>
        <p class="meta">Deja de salir en el panel y de lanzar agentes. Su carpeta no se toca.</p>
        <button class="danger" onClick={() => setOpen(true)}>
          Quitar este proyecto…
        </button>
      </div>
    );
  return (
    <form class="remove-project open" onSubmit={(e) => (e.preventDefault(), remove())}>
      <h3>Quitar «{props.name}» de Foreman</h3>
      <p>
        Dejará de salir en el panel y no lanzará más agentes, ni Chat, ni autopilot. Sale del Consejo y sus máquinas quedan libres para otros proyectos. Lo que esté en marcha tiene que
        haber terminado antes.
      </p>
      <p class="meta">
        La carpeta <code>{props.root}</code> se queda como está, y con ella todo el código. Si no borras sus datos, se puede volver a añadir desde «Nuevo proyecto» y lo recupera todo.
      </p>
      <label class="check remove-purge">
        <input type="checkbox" checked={purge} onChange={(e) => setPurge(e.currentTarget.checked)} />
        <span>
          Borrar también sus datos de Foreman: tickets, conversaciones, registros y adjuntos, su <code>{props.configFile}</code> y sus secretos. <strong>No se puede deshacer.</strong>
        </span>
      </label>
      <label class="remove-confirm">
        <span>
          Para confirmar, escribe <strong class="remove-name">{props.name}</strong>
        </span>
        <input
          value={typed}
          autoComplete="off"
          spellcheck={false}
          autoFocus
          aria-label={`Escribe ${props.name} para confirmar`}
          onInput={(e) => setTyped(e.currentTarget.value)}
          onPaste={noPaste}
          onDrop={noPaste}
          onBeforeInput={(e) => ['insertFromPaste', 'insertFromDrop', 'insertReplacementText', 'insertFromYank'].includes((e as InputEvent).inputType) && noPaste(e)}
          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}
        />
        {blocked && <span class="meta">Hay que escribirlo a mano: pegar no vale.</span>}
      </label>
      <div class="remove-actions">
        <button class="danger" type="submit" disabled={!matches || busy}>
          {busy ? 'Quitando…' : purge ? 'Quitar y borrar sus datos' : 'Quitar de Foreman'}
        </button>
        <button type="button" onClick={close} disabled={busy}>
          Cancelar
        </button>
      </div>
      {error && <p class="error">{error}</p>}
    </form>
  );
}

/** The project's name, as the panel shows it: changed here, it goes on Foreman's list of projects, not in the project. */
function ProjectName(props: { name: string; configFile: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(props.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!editing)
    return (
      <>
        <strong>{props.name}</strong>{' '}
        <button class="link" onClick={() => (setValue(props.name), setError(''), setEditing(true))}>
          Cambiar
        </button>
      </>
    );
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api('/api/project/name', { name: value });
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="project-name-form" onSubmit={(e) => (e.preventDefault(), save())}>
      <input
        value={value}
        maxLength={60}
        autoFocus
        aria-label="Nombre del proyecto"
        onInput={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
      />
      <button class="primary" type="submit" disabled={busy}>
        Guardar
      </button>
      <button type="button" onClick={() => setEditing(false)} disabled={busy}>
        Cancelar
      </button>
      <span class="meta">
        Es el nombre que sale en el panel. La dirección del proyecto no cambia, y su <code>{props.configFile}</code> tampoco. Si lo dejas vacío, vuelve a
        tener el de ese fichero.
      </span>
      {error && <span class="error">{error}</span>}
    </form>
  );
}

function McpSettings(props: { data: Settings; onChange: (s: Settings) => void }) {
  const { data } = props;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, TestResult | 'running'>>({});
  const scopes: [string, string][] = [['defaults', 'Todo el proyecto'], ...data.mcp.agents.map((a) => [a.id, a.name] as [string, string])];
  const scopeName = (scope: string) => scopes.find(([s]) => s === scope)?.[1] ?? scope;

  const save = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    try {
      props.onChange(await api<Settings>('/api/settings/mcp', body));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const test = async (key: string, body: Record<string, unknown>) => {
    setTests((t) => ({ ...t, [key]: 'running' }));
    try {
      const r = await api<TestResult>('/api/settings/mcp/test', body);
      setTests((t) => ({ ...t, [key]: r }));
    } catch (e) {
      setTests((t) => ({ ...t, [key]: { ok: false, error: (e as Error).message } }));
    }
  };
  const remove = (scope: string, name: string) =>
    confirm(`¿Quitar «${name}» de ${scope === 'defaults' ? 'todo el proyecto' : scopeName(scope)}? Se borra de ${data.configFile}.`) &&
    save({ scope, name, remove: true });

  const rows = (scope: string, servers: ServerLine[]) => (
    <ul class="mcp-list">
      {servers.map((s) => {
        const key = `${scope}/${s.name}`;
        return (
          <li key={s.name}>
            <ServerSummary server={s} />
            <div class="mcp-actions">
              <button disabled={tests[key] === 'running'} onClick={() => test(key, { scope, name: s.name })}>
                Probar
              </button>
              {data.editable && (
                <button class="danger" disabled={busy} onClick={() => remove(scope, s.name)}>
                  Quitar
                </button>
              )}
            </div>
            <TestLine result={tests[key]} />
          </li>
        );
      })}
    </ul>
  );

  return (
    <section class="settings-card">
      <h2>Servidores MCP</h2>
      <p class="meta">
        Cada agente tiene el servidor de Foreman (<code>{data.project.mcpName}</code>). Aquí le das otros: los de todo el proyecto los tienen todos, y cada agente puede tener los
        suyos. Sus herramientas (<code>mcp__nombre__*</code>) quedan permitidas en los tickets y en el Chat, salvo las que estén en <code>disallowedTools</code>. Valen desde la
        siguiente ejecución.
      </p>
      {error && <p class="error">{error}</p>}

      {data.editable && data.known.length > 0 && (
        <div class="mcp-known">
          <h3>Los que ya tienes en Claude Code</h3>
          <ul class="mcp-list">
            {data.known.map((k) => (
              <KnownRow key={k.name} known={k} scopes={scopes} busy={busy} test={tests[`known/${k.name}`]} onTest={() => test(`known/${k.name}`, { name: k.name, import: true })} onAdd={(scope) => save({ scope, name: k.name, import: true })} />
            ))}
          </ul>
        </div>
      )}

      <h3>Para todo el proyecto</h3>
      {data.mcp.defaults.length ? rows('defaults', data.mcp.defaults) : <p class="meta">Ninguno.</p>}

      <h3>Por agente</h3>
      <div class="mcp-agents">
        {data.mcp.agents.map((a) => {
          const inherited = a.effective.filter((n) => !a.own.some((s) => s.name === n));
          return (
            <div class="mcp-agent" key={a.id}>
              <div class="mcp-agent-head">
                <Chip id={a.id} />
                {inherited.length > 0 && <span class="meta">del proyecto: {inherited.join(', ')}</span>}
              </div>
              {a.own.length ? rows(a.id, a.own) : <p class="meta">Ninguno propio.</p>}
            </div>
          );
        })}
      </div>

      {data.editable && <AddServer scopes={scopes} busy={busy} onSave={save} onTest={(server, name) => test('form', { server, name })} test={tests.form} />}
    </section>
  );
}

function ServerSummary(props: { server: ServerLine }) {
  const s = props.server;
  return (
    <div class="mcp-summary">
      <strong>{s.name}</strong> <span class="badge">{s.kind}</span> <code>{s.target}</code>
      {s.env.length > 0 && <span class="meta"> · {s.kind === 'stdio' ? 'env' : 'cabeceras'}: {s.env.join(', ')}</span>}
    </div>
  );
}

function TestLine(props: { result?: TestResult | 'running' }) {
  const r = props.result;
  if (!r) return null;
  if (r === 'running') return <p class="meta mcp-test">Probando…</p>;
  if (!r.ok) return <p class="error mcp-test">✗ {r.error}</p>;
  return (
    <details class="mcp-test">
      <summary class="ok">
        ✓ Funciona: {r.tools.length} {r.tools.length === 1 ? 'herramienta' : 'herramientas'}
      </summary>
      <p class="meta">{r.tools.join(', ')}</p>
    </details>
  );
}

function KnownRow(props: { known: Known; scopes: [string, string][]; busy: boolean; test?: TestResult | 'running'; onTest: () => void; onAdd: (scope: string) => void }) {
  const [scope, setScope] = useState(props.scopes[1]?.[0] ?? 'defaults');
  return (
    <li>
      <ServerSummary server={props.known} />
      <span class="meta">{props.known.from}</span>
      <div class="mcp-actions">
        <button disabled={props.test === 'running'} onClick={props.onTest}>
          Probar
        </button>
        <select value={scope} onChange={(e) => setScope(e.currentTarget.value)} aria-label="Para quién">
          {props.scopes.map(([s, label]) => (
            <option value={s} key={s}>
              {s === 'defaults' ? label : `Para ${label}`}
            </option>
          ))}
        </select>
        <button class="primary" disabled={props.busy} onClick={() => props.onAdd(scope)}>
          Añadir
        </button>
      </div>
      {props.known.env.length > 0 && <p class="meta">Ojo: lleva {props.known.env.join(', ')}, que se copiará en el fichero de configuración del proyecto.</p>}
      <TestLine result={props.test} />
    </li>
  );
}

/** A server written by hand: a command (with its arguments and env), or a URL. */
function AddServer(props: {
  scopes: [string, string][];
  busy: boolean;
  test?: TestResult | 'running';
  onSave: (body: Record<string, unknown>) => Promise<boolean>;
  onTest: (server: Record<string, unknown>, name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState('defaults');
  const [name, setName] = useState('');
  const [remote, setRemote] = useState(false);
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [env, setEnv] = useState('');
  const [url, setUrl] = useState('');
  const server = () => (remote ? { url } : { command, args: args.split(/\s+/).filter(Boolean), env });
  const opener = (
    <button class="mcp-add-open" onClick={() => setOpen(true)}>
      ＋ Añadir otro a mano
    </button>
  );
  if (!open) return opener;
  return (
    <>
    {opener}
    <SidePanel config title="Añadir un servidor MCP" close={() => setOpen(false)}>
    <form
      class="mcp-add"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await props.onSave({ scope, name, server: server() })) setOpen(false);
      }}
    >
      <div class="mcp-add-row">
        <label>
          Para
          <select value={scope} onChange={(e) => setScope(e.currentTarget.value)}>
            {props.scopes.map(([s, label]) => (
              <option value={s} key={s}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Nombre
          <input value={name} placeholder="ScraplingServer" onInput={(e) => setName(e.currentTarget.value)} required />
        </label>
        <label class="mcp-remote">
          <input type="checkbox" checked={remote} onChange={(e) => setRemote(e.currentTarget.checked)} /> Remoto (URL)
        </label>
      </div>
      {remote ? (
        <label>
          URL
          <input value={url} placeholder="https://…/mcp" onInput={(e) => setUrl(e.currentTarget.value)} required />
        </label>
      ) : (
        <>
          <label>
            Comando
            <input value={command} placeholder="/home/tú/.local/bin/scrapling" onInput={(e) => setCommand(e.currentTarget.value)} required />
          </label>
          <label>
            <span>
              Argumentos <span class="meta">(separados por espacios)</span>
            </span>
            <input value={args} placeholder="mcp" onInput={(e) => setArgs(e.currentTarget.value)} />
          </label>
          <label>
            <span>
              Variables de entorno <span class="meta">(una por línea, NOMBRE=valor; se guardan en el fichero de configuración)</span>
            </span>
            <textarea rows={2} value={env} onInput={(e) => setEnv(e.currentTarget.value)} />
          </label>
        </>
      )}
      <TestLine result={props.test} />
      <div class="actions">
        <button type="button" disabled={props.test === 'running' || (!remote && !command.trim())} onClick={() => props.onTest(server(), name || 'nuevo')}>
          Probar
        </button>
        <button class="primary" disabled={props.busy || !name.trim()}>
          Añadir
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
    </SidePanel>
    </>
  );
}

/** Restart Foreman without leaving work cut: once what runs finishes, or right now. */
function RestartSettings(props: { state: State }) {
  const info = props.state.restart;
  const [error, setError] = useState('');
  if (!info) return null;
  const go = async (when: 'drain' | 'now') => {
    if (when === 'now' && !confirm('¿Reiniciar ya? Lo que está en marcha se corta y se retoma solo al volver (menos un deploy, que pasaría a ti).')) return;
    setError('');
    try {
      await api('/api/restart', { when });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section class="settings-card">
      <h2>Reiniciar Foreman</h2>
      <p class="meta">
        Para que cargue una versión nueva. Con <strong>Cuando terminen</strong> deja de empezar ejecuciones, espera a las que están en marcha (tickets, Chat y
        consejeros) y se reinicia: no se corta nada. Con <strong>Ya</strong> se reinicia en el momento; lo cortado se retoma solo en su misma sesión, salvo un
        deploy, que pasa a ti. Sirve para todos los proyectos a la vez, y el panel se recarga solo al volver.
      </p>
      {info.supervised ? (
        <div class="actions">
          <button class="primary" disabled={info.pending} onClick={() => go('drain')}>
            {info.pending ? 'Esperando para reiniciar…' : 'Reiniciar cuando terminen'}
          </button>
          <button onClick={() => go('now')}>Reiniciar ya</button>
        </div>
      ) : (
        <p class="meta">
          Este Foreman no puede reiniciarse solo: está arrancado de otra forma o con una versión de antes. Páralo y arráncalo con <code>bin/foreman serve</code>; a partir de
          ahí, podrá.
        </p>
      )}
      {error && <p class="error">{error}</p>}
    </section>
  );
}
