import { useEffect, useState } from 'preact/hooks';
import { api, type State, type Widget } from './shared.tsx';

/**
 * The top bar's widgets (specs/widgets.md): what a provider gives (a mark, a link, a value), drawn
 * always with these same pieces. None brings its own markup.
 */

/** The platforms' marks, flat, in one colour (currentColor). Anything else: a dot. */
export function WidgetMark(props: { icon: string; size?: number }) {
  const s = props.size ?? 16;
  const svg = (children: preact.ComponentChildren) => (
    <svg class="widget-mark" viewBox="0 0 16 16" width={s} height={s} aria-hidden="true">
      {children}
    </svg>
  );
  switch (props.icon) {
    case 'instagram':
      return svg(
        <>
          <rect x="1.6" y="1.6" width="12.8" height="12.8" rx="3.8" fill="none" stroke="currentColor" stroke-width="1.6" />
          <circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.6" />
          <circle cx="11.9" cy="4.1" r="0.95" fill="currentColor" />
        </>,
      );
    case 'youtube':
      return svg(<path fill="currentColor" fill-rule="evenodd" d="M15.2 4.4c-.2-.7-.7-1.2-1.4-1.4C12.6 2.7 8 2.7 8 2.7s-4.6 0-5.8.3c-.7.2-1.2.7-1.4 1.4C.5 5.6.5 8 .5 8s0 2.4.3 3.6c.2.7.7 1.2 1.4 1.4 1.2.3 5.8.3 5.8.3s4.6 0 5.8-.3c.7-.2 1.2-.7 1.4-1.4.3-1.2.3-3.6.3-3.6s0-2.4-.3-3.6ZM6.5 10.3V5.7L10.4 8l-3.9 2.3Z" />);
    case 'tiktok':
      return svg(<path fill="currentColor" d="M11.3 1h-2.5v9.5a2.1 2.1 0 1 1-2.1-2.1c.2 0 .4 0 .6.1V6a4.6 4.6 0 1 0 4 4.5V5.7a5.6 5.6 0 0 0 3.2 1V4.2c-1.8 0-3.2-1.4-3.2-3.2Z" />);
    case 'x':
      return svg(<path fill="currentColor" d="M12.2 1.5h2.3L9.5 7.2l5.9 7.3h-4.6L7.2 10l-4.1 4.5H.8l5.4-6.1L.6 1.5h4.7l3.2 4.1 3.7-4.1Zm-.8 11.7h1.3L4.7 2.7H3.3l8.1 10.5Z" />);
    default:
      return svg(<circle cx="8" cy="8" r="4" fill="currentColor" />);
  }
}

const compact = new Intl.NumberFormat('es-ES', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('es-ES');

/** A widget's value, short for the bar. */
export const shortValue = (v: Widget['value']) => (!v ? null : 'text' in v ? v.text : `${v.approx ? '≈' : ''}${compact.format(v.n)}`);

/** Its tooltip: the title, the whole value, its lines and when it was read. */
const tooltip = (w: Widget) =>
  [
    w.title,
    w.value && !('text' in w.value) ? `${w.value.approx ? 'Unos ' : ''}${full.format(w.value.n)} ${w.value.unit}`.trim() : w.value && 'text' in w.value ? w.value.text : null,
    ...w.lines,
    w.readAt ? `Leído ${new Date(w.readAt).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : null,
    w.href?.startsWith('http') ? '(se abre en otra pestaña)' : null,
  ]
    .filter(Boolean)
    .join('\n');

/** Only http(s) and the panel's own views (#/…) become a link. */
const safeHref = (u: string | null) => {
  if (!u) return undefined;
  if (u.startsWith('#/')) return u;
  try {
    const p = new URL(u);
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : undefined;
  } catch {
    return undefined;
  }
};

function WidgetChip(props: { w: Widget }) {
  const { w } = props;
  const href = safeHref(w.href);
  const value = shortValue(w.value);
  const out = href?.startsWith('http');
  const body = (
    <>
      <WidgetMark icon={w.mark.icon} />
      {value && <span class="widget-value">{value}</span>}
      {(w.status === 'stale' || w.status === 'error') && <span class="widget-flag" aria-hidden="true" />}
    </>
  );
  const props2 = { class: `bar-widget st-${w.status}`, title: tooltip(w), 'aria-label': `${w.title}${value ? `: ${value}` : ''}`, style: { '--wc': w.mark.color } as any };
  return href ? (
    <a {...props2} href={href} {...(out ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {body}
    </a>
  ) : (
    <span {...props2}>{body}</span>
  );
}

/** The widgets installed in the project's top bar, in their order. */
export function BarWidgets(props: { state: State }) {
  const list = props.state.widgets ?? [];
  if (!list.length) return null;
  return (
    <span class="bar-widgets">
      {list.map((w) => (
        <WidgetChip w={w} key={w.id} />
      ))}
    </span>
  );
}

type CatalogItem = Widget & { name: string; description: string; installed: boolean; reads: boolean; everyMinutes: number | null };

/** Configuración → Widgets: the ones offered (by the plugins that are on), installed or not, in order. */
export function WidgetsSettings(props: { version: number }) {
  const [list, setList] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    api<CatalogItem[]>('/api/widgets').then(setList, (e) => setError((e as Error).message));
  }, [props.version]);
  const act = async (id: string, what: 'install' | 'remove' | 'up' | 'down' | 'refresh') => {
    setBusy(`${id}:${what}`);
    setError('');
    try {
      setList(await api<CatalogItem[]>(`/api/widgets/${id}/${what}`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section class="settings-card">
      <h2>Widgets</h2>
      <p class="meta">
        Piezas pequeñas de la barra de arriba que se ven de un vistazo: la cuenta de cada plataforma con sus seguidores, por ejemplo. Las ofrece cada plugin mientras está activado,
        y salen solas; aquí puedes quitarlas, volver a ponerlas, cambiar el orden y leerlas ya.
      </p>
      {error && <p class="error">{error}</p>}
      {list === null ? (
        <p class="meta">Cargando…</p>
      ) : !list.length ? (
        <p class="meta">Ninguno: activa un plugin de plataformas (Instagram, TikTok, YouTube o X) en Plugins.</p>
      ) : (
        <ul class="widget-list">
          {list.map((w, i) => (
            <li key={w.id} class={w.installed ? '' : 'removed'}>
              <span class="widget-row-mark" style={{ color: w.mark.color }}>
                <WidgetMark icon={w.mark.icon} size={18} />
              </span>
              <div class="widget-row-main">
                <strong>{w.name}</strong>
                <span class="meta">{w.description}</span>
                <span class={`meta widget-row-state st-${w.status}`}>
                  {w.title}
                  {w.value && !('text' in w.value) ? ` · ${w.value.approx ? 'unos ' : ''}${full.format(w.value.n)} ${w.value.unit}` : ''}
                  {w.lines.length ? ` · ${w.lines.join(' · ')}` : ''}
                </span>
              </div>
              <div class="widget-row-actions">
                <button class="icon-button" disabled={i === 0 || !!busy} onClick={() => act(w.id, 'up')} aria-label={`Subir ${w.name}`} title="Más a la izquierda">
                  ↑
                </button>
                <button class="icon-button" disabled={i === list.length - 1 || !!busy} onClick={() => act(w.id, 'down')} aria-label={`Bajar ${w.name}`} title="Más a la derecha">
                  ↓
                </button>
                {w.reads && w.status !== 'off' && (
                  <button class="link" disabled={!!busy} onClick={() => act(w.id, 'refresh')}>
                    {busy === `${w.id}:refresh` ? 'Leyendo…' : 'Actualizar'}
                  </button>
                )}
                {w.installed ? (
                  <button class="link" disabled={!!busy} onClick={() => act(w.id, 'remove')}>
                    Quitar de la barra
                  </button>
                ) : (
                  <button class="link" disabled={!!busy} onClick={() => act(w.id, 'install')}>
                    Poner en la barra
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
