import { useEffect, useState } from 'preact/hooks';
import { api, Chip, url, type BarLink, type State } from './shared.tsx';

/** Only http(s) addresses become a link (the server already accepts nothing else: this is a second check). */
const safeHref = (u: string) => {
  try {
    const p = new URL(u);
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : undefined;
  } catch {
    return undefined;
  }
};

/** A link's image, by its file name (a new image is a new address). */
const imageSrc = (l: BarLink) => url(`/api/links/${l.id}/image?f=${l.image}`);

/** Reads a picked file as base64, for the API. */
const asBase64 = (f: File) =>
  new Promise<string>((ok, ko) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => ko(r.error);
    r.readAsDataURL(f);
  });

/**
 * The top bar's links (src/links.ts): a title with a coloured border that opens its address in a
 * new tab. The Chat puts them (set_link); the person changes them in Configuración → Enlaces.
 */
export function BarLinks(props: { state: State }) {
  const links = props.state.links ?? [];
  if (!links.length) return null;
  return (
    <span class="bar-links">
      {links.map((l) => (
        <a
          class={`bar-link ${l.image ? 'has-image' : ''} ${l.image && l.imageOnly ? 'only-image' : ''}`}
          key={l.id}
          href={safeHref(l.url)}
          target="_blank"
          rel="noopener noreferrer"
          title={`${l.label}\n${l.url}\n(se abre en otra pestaña)`}
          aria-label={l.label}
          style={l.color ? ({ '--c': l.color } as any) : undefined}
        >
          {l.image && <img src={imageSrc(l)} alt="" />}
          {!(l.image && l.imageOnly) && l.label}
        </a>
      ))}
    </span>
  );
}

const DEFAULT_COLOR = '#3987e5';
type Draft = { id?: string; label: string; url: string; color: string | null; imageOnly: boolean };

/** Configuración → Enlaces: each link with its title, border colour and address, editable. */
export function LinksSettings(props: { state: State }) {
  const links = props.state.links ?? [];
  const [adding, setAdding] = useState(false);
  return (
    <section class="settings-card">
      <h2>Enlaces</h2>
      <p class="meta">Botones de la barra de arriba que abren una dirección en otra pestaña: el entorno de pruebas, producción, un panel de métricas. Pueden llevar una imagen pequeña (un logo, un icono), con el título o sola. Los pone el Chat cuando se lo pides («pon un enlace a producción»), o tú desde aquí.</p>
      {!links.length && !adding && <p class="meta">Ninguno todavía.</p>}
      {links.map((l) => (
        <LinkRow key={l.id} link={l} />
      ))}
      {adding ? (
        <LinkRow link={null} done={() => setAdding(false)} />
      ) : (
        <button onClick={() => setAdding(true)}>＋ Añadir enlace</button>
      )}
    </section>
  );
}

function LinkRow(props: { link: BarLink | null; done?: () => void }) {
  const l = props.link;
  const initial = (): Draft => ({ id: l?.id, label: l?.label ?? '', url: l?.url ?? 'https://', color: l?.color ?? null, imageOnly: !!l?.imageOnly });
  // An image picked for a link not saved yet: it goes up once the link exists.
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setPreview(null);
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  const [d, setD] = useState<Draft>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // What an agent changed meanwhile shows, unless it's being edited.
  useEffect(() => setD(initial()), [l?.label, l?.url, l?.color, l?.imageOnly]);
  const dirty = !l || d.label !== l.label || d.url !== l.url || d.color !== l.color || d.imageOnly !== !!l.imageOnly;
  const hasImage = !!(file || l?.image);
  const upload = async (id: string, f: File) => api(`/api/links/${id}/image`, { data: await asBase64(f) });
  const pick = async (f: File | null) => {
    if (!f) return;
    setError('');
    if (f.size > 512 * 1024) return setError('la imagen pesa más de 512 KB: es para un botón pequeño');
    if (!l) return setFile(f);
    try {
      await upload(l.id, f);
    } catch (x) {
      setError((x as Error).message);
    }
  };
  const dropImage = async () => {
    if (!l) return setFile(null), setD({ ...d, imageOnly: false });
    try {
      await api(`/api/links/${l.id}/image`, { remove: true });
    } catch (x) {
      setError((x as Error).message);
    }
  };
  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const list = await api<BarLink[]>('/api/links', { id: d.id, label: d.label, url: d.url, color: d.color ?? '', imageOnly: d.imageOnly && !file });
      if (!l && file) {
        // The new link is the last one; its image goes up now, and «only the image» after it.
        const added = list[list.length - 1];
        await upload(added.id, file);
        if (d.imageOnly) await api('/api/links', { id: added.id, imageOnly: true });
      }
      props.done?.();
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!l || !confirm(`¿Quitar el enlace «${l.label}»?`)) return;
    try {
      await api(`/api/links/${l.id}/remove`, {});
    } catch (x) {
      setError((x as Error).message);
    }
  };
  return (
    <form class="link-setting" onSubmit={save}>
      <span class={`bar-link preview ${hasImage ? 'has-image' : ''} ${hasImage && d.imageOnly ? 'only-image' : ''}`} style={d.color ? ({ '--c': d.color } as any) : undefined} aria-hidden="true">
        {preview ? <img src={preview} alt="" /> : l?.image ? <img src={imageSrc(l)} alt="" /> : null}
        {!(hasImage && d.imageOnly) && (d.label || 'Título')}
      </span>
      <label>
        Título
        <input value={d.label} maxLength={24} required onInput={(e) => setD({ ...d, label: (e.target as HTMLInputElement).value })} />
      </label>
      <label class="link-color">
        Borde
        <span>
          <input type="color" value={d.color ?? DEFAULT_COLOR} onInput={(e) => setD({ ...d, color: (e.target as HTMLInputElement).value })} aria-label="Color del borde" />
          {d.color && (
            <button type="button" class="link" onClick={() => setD({ ...d, color: null })} title="Sin color: el borde de siempre">
              sin color
            </button>
          )}
        </span>
      </label>
      <div class="link-image">
        <span>Imagen</span>
        <span class="link-image-row">
          <label class="button">
            {hasImage ? 'Cambiar' : 'Subir imagen'}
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => (pick((e.target as HTMLInputElement).files?.[0] ?? null), ((e.target as HTMLInputElement).value = ''))} />
          </label>
          {hasImage && (
            <>
              <button type="button" class="link" onClick={dropImage}>
                Quitar
              </button>
              <label class="check">
                <input type="checkbox" checked={d.imageOnly} onChange={(e) => setD({ ...d, imageOnly: (e.target as HTMLInputElement).checked })} />
                Solo la imagen
              </label>
            </>
          )}
          {!hasImage && <span class="meta">PNG, JPEG, GIF o WebP, hasta 512 KB</span>}
        </span>
      </div>
      <label class="link-url">
        Dirección
        <input type="url" value={d.url} required onInput={(e) => setD({ ...d, url: (e.target as HTMLInputElement).value })} />
      </label>
      <div class="link-actions">
        {l && (
          <span class="meta">
            de <Chip id={l.by} />
          </span>
        )}
        {(dirty || !l) && (
          <button class="primary" disabled={busy}>
            {l ? 'Guardar' : 'Añadir'}
          </button>
        )}
        {l ? (
          <button type="button" class="link" onClick={remove}>
            Quitar
          </button>
        ) : (
          <button type="button" class="link" onClick={props.done}>
            Cancelar
          </button>
        )}
      </div>
      {error && <p class="error">{error}</p>}
    </form>
  );
}
