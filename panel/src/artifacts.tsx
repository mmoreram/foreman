import { useState } from 'preact/hooks';
import { ago, api, type Artifact } from './shared.tsx';
import { Icon } from './shell.tsx';

/** How many show before «N más». */
const FIRST = 3;

/**
 * The project's artifacts in the side bar (src/artifacts.ts): the newest three, and the rest behind
 * «N más». Each opens in a new tab: claude.ai doesn't let its pages be framed, and they need its
 * sign-in. The description is the second line and the tooltip.
 */
export function SideArtifacts(props: { list: Artifact[]; close: () => void }) {
  const [open, setOpen] = useState(false);
  if (!props.list.length) return null;
  const shown = open ? props.list : props.list.slice(0, FIRST);
  const rest = props.list.length - FIRST;
  const remove = (a: Artifact) => {
    if (!confirm(`¿Quitar «${a.title}» de la lista? La página publicada no se borra.`)) return;
    api(`/api/artifacts/${a.id}/remove`, {}).catch((e) => alert(e.message));
  };
  return (
    <>
      <div class="sb-group">
        <span title="Páginas que han publicado los agentes para este proyecto">Artifacts</span>
        <span class="sb-count">{props.list.length}</span>
      </div>
      <div class="sb-sub">
        {shown.map((a) => (
          <div class="sb-artifact" key={a.id}>
            <a class="sb-item" href={a.url} target="_blank" rel="noopener noreferrer" onClick={props.close} title={`${a.title}\n\n${a.description}\n\nDe ${a.by}, ${ago(a.updatedAt)} · se abre en otra pestaña`}>
              <Icon name="artifact" />
              <span class="sb-artifact-text">
                <span class="t">{a.title}</span>
                <span class="d">{a.description}</span>
              </span>
            </a>
            <button class="sb-gear" onClick={() => remove(a)} title={`Quitar «${a.title}» de la lista`} aria-label={`Quitar ${a.title}`}>
              ×
            </button>
          </div>
        ))}
        {rest > 0 && (
          <button class="sb-item" onClick={() => setOpen(!open)} aria-expanded={open}>
            <Icon name={open ? 'up' : 'down'} />
            {open ? 'Menos' : `${rest} más`}
          </button>
        )}
      </div>
    </>
  );
}
