import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { ago, api, BASE, type SpecDoc, type SpecFile, type State } from './shared.tsx';

const LAST_KEY = `specs-last${BASE}`;
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const href = (path: string) => `#/specs/f/${encodeURIComponent(path)}`;

/** The project's specs: the list on the left, the open one rendered on the right. */
export function SpecsView(props: { state: State; version: number; doc: string | null; select: (doc: string | null) => void }) {
  const [files, setFiles] = useState<SpecFile[] | null>(null);
  const [spec, setSpec] = useState<SpecDoc | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const reader = useRef<HTMLElement>(null);
  const opened = useRef(false);

  useEffect(() => {
    api<SpecFile[]>('/api/specs').then(setFiles, () => setFiles([]));
  }, [props.version]);

  // On arrival with nothing open: the last one read, or on a wide screen the first one.
  useEffect(() => {
    if (opened.current || !files?.length) return;
    opened.current = true;
    if (props.doc) return;
    let last: string | null = null;
    try {
      last = localStorage.getItem(LAST_KEY);
    } catch {}
    const known = files.find((f) => f.path === last);
    if (known) props.select(known.path);
    else if (matchMedia('(min-width: 721px)').matches) props.select(files[0].path);
  }, [files, props.doc]);

  useEffect(() => {
    if (!props.doc) return setSpec(null);
    let live = true;
    api<SpecDoc>(`/api/specs/file?path=${encodeURIComponent(props.doc)}`).then(
      (s) => live && (setSpec(s), setError('')),
      (e) => live && (setSpec(null), setError((e as Error).message)),
    );
    try {
      localStorage.setItem(LAST_KEY, props.doc);
    } catch {}
    return () => void (live = false);
  }, [props.doc, props.version]);

  useEffect(() => reader.current?.scrollTo(0, 0), [props.doc]);

  const groups = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const out = new Map<string, SpecFile[]>();
    for (const f of files ?? []) {
      const hay = fold(`${f.title} ${f.path}`);
      if (!words.every((w) => hay.includes(w))) continue;
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      out.set(dir, [...(out.get(dir) ?? []), f]);
    }
    return [...out];
  }, [files, q]);

  // Relative links to another spec open here; anything else keeps its usual behaviour.
  const link = (target: string) => {
    if (!props.doc || /^([a-z]+:|#|\/)/i.test(target)) return null;
    const dir = props.doc.slice(0, props.doc.lastIndexOf('/') + 1);
    const path = decodeURIComponent(new URL(target.split('#')[0], `http://x/${dir}`).pathname.slice(1));
    return files?.some((f) => f.path === path) ? href(path) : null;
  };

  const folders = (props.state.specs?.folders ?? []).map((f) => `${f}/`).join(', ');
  return (
    <main class={`specs ${props.doc ? 'has-doc' : ''}`}>
      <nav class="specs-list" aria-label="Especificaciones">
        <input type="search" placeholder="Buscar especificación…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        {!files && <p class="meta">Cargando…</p>}
        {files && !files.length && <p class="meta">No hay ningún .md en {folders}.</p>}
        {files && files.length > 0 && !groups.length && <p class="meta">Nada coincide con la búsqueda.</p>}
        {groups.map(([dir, list]) => (
          <section key={dir}>
            <h3 class="specs-dir">{dir || '.'}/</h3>
            <ul>
              {list.map((f) => (
                <li key={f.path}>
                  <a href={href(f.path)} class={f.path === props.doc ? 'active' : ''} aria-current={f.path === props.doc ? 'page' : undefined}>
                    <span class="specs-title">{f.title}</span>
                    <span class="meta">{f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <article class="specs-reader" ref={reader}>
        {props.doc && (
          <a class="specs-back" href="#/specs" onClick={(e) => (e.preventDefault(), props.select(null))}>
            ← Todas las especificaciones
          </a>
        )}
        {spec ? (
          <>
            <p class="specs-path meta">
              <code>{spec.path}</code> · cambiado {ago(spec.modifiedAt)}
            </p>
            <Markdown text={spec.content} link={link} />
          </>
        ) : (
          <p class="meta">{error || (props.doc ? 'Cargando…' : files?.length ? 'Elige una especificación de la lista.' : '')}</p>
        )}
      </article>
    </main>
  );
}
