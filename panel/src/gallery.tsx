import { useEffect, useState } from 'preact/hooks';
import type { Attachment } from './shared.tsx';

/**
 * Images in order and numbered: a message's, a ticket's or a schedule's. `src` gives the URL of
 * each. A click opens them full size: ← and → move, Esc closes.
 */
export function Gallery(props: { images: Attachment[]; src: (i: number) => string }) {
  const [open, setOpen] = useState<number | null>(null);
  const { src } = props;
  const n = props.images.length;
  return (
    <>
      <div class="gallery" role="list">
        {props.images.map((a, i) => (
          <button class="gallery-item" role="listitem" onClick={() => setOpen(i)} title={a.source ?? a.name} key={i}>
            <img src={src(i)} alt={a.source ?? a.name} loading="lazy" />
            {n > 1 && (
              <span class="gallery-n">
                {i + 1}/{n}
              </span>
            )}
          </button>
        ))}
      </div>
      {open !== null && <Viewer images={props.images} src={src} start={open} close={() => setOpen(null)} />}
    </>
  );
}

function Viewer(props: { images: Attachment[]; src: (i: number) => string; start: number; close: () => void }) {
  const [i, setI] = useState(props.start);
  const n = props.images.length;
  const go = (d: number) => setI((x) => (x + d + n) % n);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.close();
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const a = props.images[i];
  return (
    <div class="viewer" role="dialog" aria-modal="true" aria-label="Imagen" onClick={(e) => e.target === e.currentTarget && props.close()}>
      <button class="viewer-close" onClick={props.close} aria-label="Cerrar">
        ×
      </button>
      {n > 1 && (
        <button class="viewer-nav prev" onClick={() => go(-1)} aria-label="Anterior">
          ‹
        </button>
      )}
      <figure>
        <img src={props.src(i)} alt={a.source ?? a.name} />
        <figcaption>
          {n > 1 && `${i + 1}/${n} · `}
          {a.source ?? a.name}
        </figcaption>
      </figure>
      {n > 1 && (
        <button class="viewer-nav next" onClick={() => go(1)} aria-label="Siguiente">
          ›
        </button>
      )}
    </div>
  );
}
