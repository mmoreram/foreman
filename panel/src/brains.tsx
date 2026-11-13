import { useEffect, useState } from 'preact/hooks';
import { ago, SidePanel } from './shared.tsx';

/**
 * Brains (Cerebros) in the panel: every one at the root (#/cerebros), one with its sources
 * (#/cerebros/<id>), and the card in a project's settings that mounts them. They are global, so
 * this always talks to the root API (/api/brains), whatever page it is on. See specs/cerebros.md.
 */

export type BrainKind = 'url' | 'documento' | 'carpeta';
export type BrainSourceView = {
  id: number;
  brainId: string;
  kind: BrainKind;
  origin: string;
  title: string | null;
  status: 'pending' | 'reading' | 'ready' | 'held' | 'error';
  error: string | null;
  reason: string | null;
  fragment: string | null;
  chars: number;
  refresh: 'never' | 'daily' | 'weekly';
  readAt: string | null;
  createdAt: string;
};
export type BrainView = { id: string; name: string; description: string; createdAt: string; updatedAt: string; sources: number; ready: number; held: number; chars: number; mounts: string[] };
type ProjectRef = { id: string; name: string };

const KIND: Record<BrainKind, string> = { url: 'Web', documento: 'Documento', carpeta: 'Carpeta' };
const STATUS: Record<BrainSourceView['status'], string> = { pending: 'En cola', reading: 'Leyendo…', ready: 'Lista', held: 'Retenida', error: 'Error' };
const REFRESH: Record<BrainSourceView['refresh'], string> = { never: 'No se relee', daily: 'Cada día', weekly: 'Cada semana' };

/** The root API, from any page (a project's lives under /p/<id>/). */
async function rootApi<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-foreman': '1' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

/** Polls while it is shown: readings take a while and nothing pushes them. */
function usePoll<T>(path: string, ms = 2500): [T | null, string, () => void] {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [n, setN] = useState(0);
  useEffect(() => {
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

const size = (chars: number) => (chars >= 1000 ? `${Math.round(chars / 1000)} mil caracteres` : `${chars} caracteres`);

export function BrainIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 4.5a3 3 0 0 0-3 3v.2A3 3 0 0 0 4 10.5a3 3 0 0 0 1 2.2A3 3 0 0 0 6.5 18 3 3 0 0 0 12 19.5V5.6A2.5 2.5 0 0 0 9 4.5Z" />
      <path d="M15 4.5a3 3 0 0 1 3 3v.2a3 3 0 0 1 2 2.8 3 3 0 0 1-1 2.2 3 3 0 0 1-1.5 5.3A3 3 0 0 1 12 19.5" />
    </svg>
  );
}

// ── The list ────────────────────────────────────────────────────────────────────────────────────

export function BrainsScreen() {
  const [data, error, reload] = usePoll<{ brains: BrainView[]; projects: ProjectRef[] }>('/api/brains');
  const [creating, setCreating] = useState(false);
  const projectName = (id: string) => data?.projects.find((p) => p.id === id)?.name ?? id;
  return (
    <div class="home-page">
      <div class="home-page-head">
        <div>
          <h1>Cerebros</h1>
          <p class="meta">Lo que saben tus agentes: webs, documentos y carpetas, leídos una vez y montados en los proyectos que los usan.</p>
        </div>
        <button class="primary" onClick={() => setCreating(true)}>
          Nuevo cerebro
        </button>
      </div>
      {error && <p class="error">{error}</p>}
      {data && !data.brains.length && (
        <div class="brain-empty">
          <BrainIcon />
          <p>
            Todavía no hay cerebros. Crea uno, añádele fuentes (la web de tu marca, un PDF con la guía de estilo, la carpeta de documentación) y móntalo en un proyecto: sus agentes lo
            consultarán cuando lo necesiten.
          </p>
          <button class="primary" onClick={() => setCreating(true)}>
            Crear el primero
          </button>
        </div>
      )}
      <div class="brain-grid">
        {data?.brains.map((b) => (
          <a class="brain-card" href={`#/cerebros/${b.id}`} key={b.id}>
            <span class="brain-card-icon">
              <BrainIcon />
            </span>
            <span class="brain-card-name">{b.name}</span>
            {b.description && <span class="brain-card-desc">{b.description}</span>}
            <span class="brain-card-meta">
              {b.ready} {b.ready === 1 ? 'fuente' : 'fuentes'}
              {b.sources > b.ready && ` · ${b.sources - b.ready} más sin leer`}
              {b.held > 0 && <span class="warn"> · {b.held} retenida{b.held > 1 ? 's' : ''}</span>}
            </span>
            <span class="brain-card-mounts">{b.mounts.length ? b.mounts.map((m) => <span class="brain-mount" key={m}>{projectName(m)}</span>) : <span class="meta">Sin montar</span>}</span>
          </a>
        ))}
      </div>
      {creating && (
        <BrainEditor
          close={() => setCreating(false)}
          saved={(b) => {
            setCreating(false);
            reload();
            location.hash = `#/cerebros/${b.id}`;
          }}
        />
      )}
    </div>
  );
}

/** Its name and what it is about (agents read that to know when to look in it). */
function BrainEditor(props: { brain?: BrainView; close: () => void; saved: (b: BrainView) => void }) {
  const [name, setName] = useState(props.brain?.name ?? '');
  const [description, setDescription] = useState(props.brain?.description ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    try {
      props.saved(await rootApi<BrainView>(props.brain ? `/api/brains/${props.brain.id}` : '/api/brains', { name, description }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SidePanel title={props.brain ? `Editar «${props.brain.name}»` : 'Nuevo cerebro'} close={props.close} config>
      <form class="side-form" onSubmit={save}>
        <label>
          Nombre
          <input value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={60} placeholder="Marca Apisearch" autoFocus />
        </label>
        <label>
          De qué trata
          <textarea rows={4} value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={600} placeholder="Tono, mensajes y clientes de la marca. Para escribir textos y posts." />
          <span class="meta">Los agentes lo leen para saber cuándo consultarlo: una o dos frases.</span>
        </label>
        {error && <p class="error">{error}</p>}
        <div class="side-actions">
          <button type="button" onClick={props.close}>
            Cancelar
          </button>
          <button class="primary" disabled={busy || !name.trim()}>
            {props.brain ? 'Guardar' : 'Crear'}
          </button>
        </div>
      </form>
    </SidePanel>
  );
}

// ── One brain ───────────────────────────────────────────────────────────────────────────────────

export function BrainScreen(props: { id: string }) {
  const [data, error, reload] = usePoll<{ brain: BrainView; sources: BrainSourceView[]; projects: ProjectRef[] }>(`/api/brains/${encodeURIComponent(props.id)}`);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<BrainSourceView | null>(null);
  const [fail, setFail] = useState('');
  const act = async (path: string, body: unknown = {}, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    try {
      await rootApi(`/api/brains/${props.id}${path}`, body);
      setFail('');
      reload();
    } catch (e) {
      setFail((e as Error).message);
    }
  };
  if (error && !data)
    return (
      <div class="home-page">
        <p class="error">{error}</p>
        <a href="#/cerebros">← Cerebros</a>
      </div>
    );
  if (!data) return <div class="home-page meta">Cargando…</div>;
  const { brain, sources, projects } = data;
  const held = sources.filter((s) => s.status === 'held');
  const rest = sources.filter((s) => s.status !== 'held');
  return (
    <div class="home-page">
      <a class="home-back" href="#/cerebros">
        ← Cerebros
      </a>
      <div class="home-page-head">
        <div>
          <h1>{brain.name}</h1>
          <p class="meta">{brain.description || 'Sin descripción: los agentes no sabrán cuándo consultarlo.'}</p>
        </div>
        <button onClick={() => setEditing(true)}>Editar</button>
        <button class="primary" onClick={() => setAdding(true)}>
          Añadir fuente
        </button>
      </div>
      {fail && <p class="error">{fail}</p>}

      <section class="brain-section">
        <h2>Montado en</h2>
        <p class="meta">Los agentes, consejeros y el Chat de cada proyecto marcado pueden consultarlo. Desmontarlo no borra nada.</p>
        <div class="brain-mounts">
          {projects.map((p) => (
            <label class="brain-mount-toggle" key={p.id}>
              <input type="checkbox" checked={brain.mounts.includes(p.id)} onChange={(e) => act('/mount', { project: p.id, on: e.currentTarget.checked })} />
              {p.name}
            </label>
          ))}
          {!projects.length && <span class="meta">No hay proyectos.</span>}
        </div>
      </section>

      {held.length > 0 && (
        <section class="brain-section brain-held">
          <h2>Retenidas</h2>
          <p class="meta">Al leerlas, el revisor ha visto algo que parecen órdenes para una IA. Los agentes no las ven hasta que las aceptes.</p>
          {held.map((s) => (
            <div class="brain-source" key={s.id}>
              <SourceLine source={s} open={() => setOpen(s)} />
              <p class="brain-held-why">
                {s.reason ?? 'Parece traer instrucciones para una IA.'}
                {s.fragment && <q>{s.fragment}</q>}
              </p>
              <div class="brain-source-actions">
                <button onClick={() => act(`/sources/${s.id}/accept`, {}, '¿Aceptar esta fuente? Los agentes podrán leerla tal cual.')}>Aceptar</button>
                <button onClick={() => act(`/sources/${s.id}/delete`)}>Quitar</button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section class="brain-section">
        <h2>
          Fuentes <span class="count">{sources.length}</span>
        </h2>
        {!sources.length && (
          <p class="meta">
            Sin fuentes. <button onClick={() => setAdding(true)}>Añade la primera</button>
          </p>
        )}
        {rest.map((s) => (
          <div class="brain-source" key={s.id}>
            <SourceLine source={s} open={() => setOpen(s)} />
            {s.status === 'error' && <p class="error brain-source-error">{s.error}</p>}
            <div class="brain-source-actions">
              {s.kind !== 'documento' && (
                <select value={s.refresh} onChange={(e) => act(`/sources/${s.id}/refresh`, { refresh: e.currentTarget.value })} aria-label="Releer">
                  {Object.entries(REFRESH).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              )}
              <button onClick={() => act(`/sources/${s.id}/reread`)} disabled={s.status === 'pending' || s.status === 'reading'}>
                Releer
              </button>
              <button onClick={() => act(`/sources/${s.id}/delete`, {}, `¿Quitar «${s.title ?? s.origin}» del cerebro?`)}>Quitar</button>
            </div>
          </div>
        ))}
      </section>

      <section class="brain-section brain-danger">
        <button class="danger" onClick={() => act('/delete', {}, `¿Borrar el cerebro «${brain.name}» con todas sus fuentes? Se desmonta de todos los proyectos.`).then(() => (location.hash = '#/cerebros'))}>
          Borrar cerebro
        </button>
      </section>

      {editing && (
        <BrainEditor
          brain={brain}
          close={() => setEditing(false)}
          saved={() => {
            setEditing(false);
            reload();
          }}
        />
      )}
      {adding && (
        <SourceAdder
          brain={brain}
          close={() => setAdding(false)}
          added={() => {
            setAdding(false);
            reload();
          }}
        />
      )}
      {open && <SourceReader brain={brain} source={open} close={() => setOpen(null)} />}
    </div>
  );
}

function SourceLine(props: { source: BrainSourceView; open: () => void }) {
  const s = props.source;
  return (
    <div class="brain-source-line">
      <span class={`brain-kind ${s.kind}`}>{KIND[s.kind]}</span>
      <button class="link brain-source-title" onClick={props.open} disabled={s.status !== 'ready' && s.status !== 'held'} title={s.origin}>
        {s.title ?? s.origin}
      </button>
      <span class={`brain-status ${s.status}`}>{STATUS[s.status]}</span>
      <span class="meta">
        {s.chars > 0 && `${size(s.chars)} · `}
        {s.readAt ? `leída ${ago(s.readAt)}` : `añadida ${ago(s.createdAt)}`}
      </span>
    </div>
  );
}

function SourceReader(props: { brain: BrainView; source: BrainSourceView; close: () => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    rootApi<{ text: string | null }>(`/api/brains/${props.brain.id}/sources/${props.source.id}`).then((d) => setText(d.text ?? ''), (e) => setText(`Error: ${(e as Error).message}`));
  }, [props.source.id]);
  return (
    <SidePanel title={props.source.title ?? props.source.origin} close={props.close}>
      <p class="meta brain-reader-origin">
        {props.source.kind === 'url' ? (
          <a href={props.source.origin} target="_blank" rel="noreferrer noopener">
            {props.source.origin}
          </a>
        ) : (
          props.source.origin
        )}
      </p>
      <p class="meta">Esto es lo que leen los agentes: el texto limpio, con los secretos tachados.</p>
      <pre class="brain-reader">{text ?? 'Cargando…'}</pre>
    </SidePanel>
  );
}

const toBase64 = (file: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => fail(new Error('no he podido leer el fichero'));
    r.readAsDataURL(file);
  });

function SourceAdder(props: { brain: BrainView; close: () => void; added: () => void }) {
  const [kind, setKind] = useState<BrainKind>('url');
  const [origin, setOrigin] = useState('');
  const [refresh, setRefresh] = useState<BrainSourceView['refresh']>('never');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const path = `/api/brains/${props.brain.id}/sources`;
      if (kind === 'documento') {
        for (const f of files) await rootApi(path, { kind, name: f.name, data: await toBase64(f) });
      } else {
        // Several addresses at once, one per line.
        const lines = kind === 'url' ? origin.split(/\s+/).filter(Boolean) : [origin.trim()];
        for (const o of lines) await rootApi(path, { kind, origin: o, refresh });
      }
      props.added();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ready = kind === 'documento' ? files.length > 0 : !!origin.trim();
  return (
    <SidePanel title={`Añadir a «${props.brain.name}»`} close={props.close} config>
      <form class="side-form" onSubmit={submit}>
        <div class="brain-kinds" role="radiogroup" aria-label="Tipo de fuente">
          {(Object.keys(KIND) as BrainKind[]).map((k) => (
            <button type="button" role="radio" aria-checked={kind === k} class={kind === k ? 'on' : ''} onClick={() => setKind(k)} key={k}>
              {KIND[k]}
            </button>
          ))}
        </div>
        {kind === 'url' && (
          <label>
            Direcciones
            <textarea rows={4} value={origin} onInput={(e) => setOrigin(e.currentTarget.value)} placeholder={'https://ejemplo.com/sobre-nosotros\nhttps://ejemplo.com/precios'} autoFocus />
            <span class="meta">Una por línea. Se lee cada página (no el sitio entero), se limpia y la revisa un modelo sin herramientas antes de que la vean los agentes.</span>
          </label>
        )}
        {kind === 'documento' && (
          <label>
            Ficheros
            <input type="file" multiple accept=".pdf,.docx,.md,.mdx,.txt,.markdown,.html,.htm,.csv,.json,.rst" onChange={(e) => setFiles(Array.from(e.currentTarget.files ?? []))} />
            <span class="meta">PDF, Word, Markdown, texto, HTML, CSV o JSON; hasta 15 MB cada uno.</span>
          </label>
        )}
        {kind === 'carpeta' && (
          <label>
            Carpeta de este ordenador
            <input value={origin} onInput={(e) => setOrigin(e.currentTarget.value)} placeholder="/var/www/proyecto/docs" autoFocus />
            <span class="meta">Se leen sus .md y .txt (sin node_modules, .git ni ficheros ocultos). Los secretos que aparezcan se tachan.</span>
          </label>
        )}
        {kind !== 'documento' && (
          <label>
            Volver a leer
            <select value={refresh} onChange={(e) => setRefresh(e.currentTarget.value as BrainSourceView['refresh'])}>
              {Object.entries(REFRESH).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && <p class="error">{error}</p>}
        <div class="side-actions">
          <button type="button" onClick={props.close}>
            Cancelar
          </button>
          <button class="primary" disabled={busy || !ready}>
            {busy ? 'Añadiendo…' : 'Añadir'}
          </button>
        </div>
      </form>
    </SidePanel>
  );
}

// ── In a project's settings ─────────────────────────────────────────────────────────────────────

/** Which brains are mounted on this project, to mount or unmount them. The brains themselves are edited at the root. */
export function BrainsCard(props: { project: string }) {
  const [data, error, reload] = usePoll<{ brains: BrainView[] }>('/api/brains', 10_000);
  const [fail, setFail] = useState('');
  const toggle = async (b: BrainView, on: boolean) => {
    try {
      await rootApi(`/api/brains/${b.id}/mount`, { project: props.project, on });
      setFail('');
      reload();
    } catch (e) {
      setFail((e as Error).message);
    }
  };
  return (
    <div class="brains-card">
      <p class="meta">
        Conocimiento que leen los agentes, consejeros y el Chat de este proyecto. Los cerebros son de todos los proyectos: se crean y se llenan en{' '}
        <a href="/#/cerebros">Cerebros</a>, y aquí se montan.
      </p>
      {error && <p class="error">{error}</p>}
      {fail && <p class="error">{fail}</p>}
      {data && !data.brains.length && <p class="meta">Todavía no hay cerebros.</p>}
      {data?.brains.map((b) => (
        <label class="brain-mount-toggle" key={b.id}>
          <input type="checkbox" checked={b.mounts.includes(props.project)} onChange={(e) => toggle(b, e.currentTarget.checked)} />
          <span>
            <strong>{b.name}</strong> <span class="meta">· {b.ready} {b.ready === 1 ? 'fuente' : 'fuentes'}</span>
          </span>
        </label>
      ))}
    </div>
  );
}
