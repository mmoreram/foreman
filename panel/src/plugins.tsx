import { useEffect, useState } from 'preact/hooks';
import { ago, api, Chip, SidePanel, url, type State } from './shared.tsx';
import './styles/plugins.css';

/**
 * Plugins (src/plugins.ts, specs/plugins.md): Configuración → Plugins turns them on and connects
 * them; an Instagram post waiting for the person opens beside any view (#/instagram/<id>) to be
 * looked at exactly as it will go out, and approved or turned down.
 */

type Approval = {
  id: number;
  item: string;
  title: string;
  slot: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'publishing' | 'published' | 'failed';
  agent: string | null;
  ticketId: number | null;
  requestedAt: string;
  decidedAt: string | null;
  note: string | null;
  result: { permalink?: string; error?: string; mediaId?: string } | null;
};
type InstagramView = {
  on: boolean;
  agents: string[];
  connection: { username: string; connectedAt: string; refreshedAt: string; expiresAt: string | null; error: string | null; kind: 'instagram' | 'facebook' } | null;
  storage: { host: string; expiresAt: string | null; expired: boolean } | null;
  approvals: Approval[];
};
type PluginsData = { list: { id: string; name: string; description: string }[]; instagram: InstagramView; editable: boolean };
type Detail = { approval: Approval; caption: string; images: string[]; from: string[]; connected: boolean; storage: boolean };

const STATUS: Record<Approval['status'], string> = {
  pending: 'Esperando tu aprobación',
  approved: 'Aprobado',
  rejected: 'Rechazado',
  withdrawn: 'Retirado',
  publishing: 'Publicándose',
  published: 'Publicado',
  failed: 'Falló al publicar',
};

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'en cuanto lo apruebes';

/** What the list says of each plugin: whether it is on, and its state in a line. */
function pluginState(id: string, data: PluginsData): { on: boolean; line: string } {
  if (id === 'instagram') {
    const v = data.instagram;
    const waiting = v.approvals.filter((a) => a.status === 'pending').length;
    const failed = v.approvals.filter((a) => a.status === 'failed').length;
    const parts = [v.connection ? `@${v.connection.username}` : 'cuenta sin conectar'];
    if (waiting) parts.push(`${waiting} esperando tu aprobación`);
    if (failed) parts.push(`${failed} ${failed === 1 ? 'fallido' : 'fallidos'}`);
    return { on: v.on, line: v.on ? parts.join(' · ') : 'Sin activar' };
  }
  return { on: false, line: 'Sin activar' };
}

/**
 * Configuración → Plugins: the list of Foreman's plugins with their state; each one opens its
 * configuration in the side panel (one panel per thing, wherever it is opened from).
 */
export function PluginsSettings(props: { state: State; version: number }) {
  const [data, setData] = useState<PluginsData | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api<PluginsData>('/api/plugins').then(setData, (e) => setError((e as Error).message));
  }, [props.version]);
  if (error) return <p class="error">{error}</p>;
  if (!data) return <p class="meta">Cargando…</p>;
  const reload = () => api<PluginsData>('/api/plugins').then(setData);
  const picked = data.list.find((p) => p.id === open);
  return (
    <section class="settings-card">
      <h2>Plugins</h2>
      <p class="meta">Servicios de fuera que Foreman conecta al proyecto. Cada uno da herramientas a los agentes que elijas, guarda sus credenciales fuera del repo y nada sale hacia fuera sin que lo apruebes.</p>
      <ul class="plugin-list">
        {data.list.map((p) => {
          const st = pluginState(p.id, data);
          return (
            <li key={p.id}>
              <button class="plugin-row" onClick={() => setOpen(p.id)}>
                <span class="plugin-row-head">
                  <strong>{p.name}</strong>
                  <span class={`plugin-on ${st.on ? 'yes' : ''}`}>{st.on ? 'Activado' : 'Sin activar'}</span>
                </span>
                <span class="meta">{p.description}</span>
                {st.on && <span class="plugin-row-state">{st.line}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {picked && (
        <SidePanel config title={picked.name} close={() => setOpen(null)}>
          {picked.id === 'instagram' && <InstagramSettings state={props.state} view={data.instagram} editable={data.editable} reload={reload} />}
        </SidePanel>
      )}
    </section>
  );
}

function InstagramSettings(props: { state: State; view: InstagramView; editable: boolean; reload: () => void }) {
  const v = props.view;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<string[]>(v.on ? v.agents : props.state.planners);
  const [token, setToken] = useState('');
  const [storage, setStorage] = useState({ uploadUrl: '', expiresAt: '' });
  const [editStorage, setEditStorage] = useState(false);
  useEffect(() => setAgents(v.on ? v.agents : props.state.planners), [v.on, v.agents.join(',')]);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await f();
      props.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = (on: boolean) => run(() => api('/api/plugins/instagram', { on, agents }));
  const dirty = v.on && agents.join(',') !== v.agents.join(',');
  const crew = props.state.agents.filter((a) => !a.machine);

  return (
    <div class="plugin">
      <div class="plugin-head">
        <span class={`plugin-on ${v.on ? 'yes' : ''}`}>{v.on ? 'Activado' : 'Sin activar'}</span>
      </div>
      <p class="meta">Publica en la cuenta de Instagram del proyecto los posts que preparan los agentes, después de que los apruebes, y trae sus métricas. Cada proyecto guarda sus posts como quiera: para publicar uno, el agente le pasa a Foreman el título, el caption, las imágenes (JPEG de 1080×1350) y la hora.</p>
      {!props.editable && <p class="meta">Este proyecto usa agent-bus.json, de antes de Foreman: el plugin se activa a mano en ese fichero.</p>}

      <div class="plugin-block">
        <fieldset class="plugin-agents" disabled={!props.editable}>
          <legend>Agentes con las herramientas de Instagram</legend>
          {crew.map((a) => (
            <label key={a.id} class="check">
              <input type="checkbox" checked={agents.includes(a.id)} onChange={(e) => setAgents((e.target as HTMLInputElement).checked ? [...agents, a.id] : agents.filter((x) => x !== a.id))} />
              <Chip id={a.id} />
            </label>
          ))}
        </fieldset>
        {props.editable && (
          <div class="plugin-actions">
            {!v.on && (
              <button class="primary" disabled={busy} onClick={() => save(true)}>
                Activar en el proyecto
              </button>
            )}
            {dirty && (
              <button class="primary" disabled={busy} onClick={() => save(true)}>
                Guardar
              </button>
            )}
            {v.on && (
              <button class="link" disabled={busy} onClick={() => confirm('¿Quitar el plugin de Instagram del proyecto? Lo aprobado que no ha salido no se publicará.') && save(false)}>
                Desactivar
              </button>
            )}
          </div>
        )}
      </div>

      <div class="plugin-block">
        <h4>La cuenta</h4>
        {v.connection ? (
          <>
            <p>
              Conectada como <strong>@{v.connection.username}</strong> desde {ago(v.connection.connectedAt)}.{' '}
              {v.connection.kind === 'facebook'
                ? 'Con un token de Unified login (app nueva de Meta): no caduca, salvo que su configuración en Meta diga otra cosa.'
                : `${v.connection.expiresAt ? `La conexión vale hasta el ${new Date(v.connection.expiresAt).toLocaleDateString('es-ES')}; ` : ''}Foreman la renueva sola cada semana.`}
            </p>
            {v.connection.error && <p class="error">{v.connection.error}</p>}
            {v.connection.error && <TokenHelp />}
            <button class="link" disabled={busy} onClick={() => confirm(`¿Desconectar @${v.connection!.username}? Se borra el token de este ordenador.`) && run(() => api('/api/instagram/disconnect', {}))}>
              Desconectar
            </button>
          </>
        ) : (
          <form
            class="plugin-form"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => api('/api/instagram/connect', { token })).then(() => setToken(''));
            }}
          >
            <p class="meta">Pega el token de la cuenta (de una app de Meta con Unified login o, en las apps antiguas, con inicio de sesión de Instagram). Se guarda en los secretos de este proyecto, fuera del repo; ningún agente lo ve.</p>
            <TokenHelp />
            <input type="password" autocomplete="off" placeholder="Token de acceso" value={token} onInput={(e) => setToken((e.target as HTMLInputElement).value)} />
            <button class="primary" disabled={busy || !token.trim()}>
              Conectar
            </button>
          </form>
        )}
      </div>

      <div class="plugin-block">
        <h4>Dónde se suben las imágenes</h4>
        <p class="meta">Instagram solo publica imágenes que estén en una dirección pública. Al publicar, Foreman las sube aquí con un nombre al azar y después las borra. Lo comparten todos los proyectos.</p>
        {v.storage && !editStorage ? (
          <p>
            {v.storage.host}
            {v.storage.expired ? <span class="error"> · caducado</span> : v.storage.expiresAt ? ` · hasta el ${new Date(v.storage.expiresAt).toLocaleDateString('es-ES')}` : ''}{' '}
            <button class="link" onClick={() => setEditStorage(true)}>
              Cambiar
            </button>
          </p>
        ) : (
          <form
            class="plugin-form"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => api('/api/instagram/storage', storage)).then(() => setEditStorage(false));
            }}
          >
            <label>
              Dirección de subida (acepta PUT: el enlace pre-autenticado de un bucket)
              <input type="password" autocomplete="off" placeholder="https://…/o/" value={storage.uploadUrl} onInput={(e) => setStorage({ ...storage, uploadUrl: (e.target as HTMLInputElement).value })} />
            </label>
            <label>
              Caduca (opcional)
              <input type="date" value={storage.expiresAt} onInput={(e) => setStorage({ ...storage, expiresAt: (e.target as HTMLInputElement).value })} />
            </label>
            <div class="plugin-actions">
              <button class="primary" disabled={busy || !storage.uploadUrl.trim()}>
                Guardar
              </button>
              {v.storage && (
                <button type="button" class="link" onClick={() => setEditStorage(false)}>
                  Cancelar
                </button>
              )}
            </div>
          </form>
        )}
      </div>

      {v.approvals.length > 0 && (
        <div class="plugin-block">
          <h4>Últimos posts pedidos</h4>
          <ul class="plugin-posts">
            {v.approvals.map((a) => (
              <li key={a.id}>
                <a href={`#/instagram/${a.id}`}>{a.title}</a>
                <span class={`ig-status ${a.status}`}>{STATUS[a.status]}</span>
                <span class="meta">{a.status === 'published' && a.result?.permalink ? <a href={a.result.permalink} target="_blank" rel="noopener noreferrer">ver en Instagram</a> : ago(a.requestedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

/**
 * How to get the account's token, opened in the same panel. New Meta apps (2026) only get
 * «Unified login», which needs a business portfolio and gives a graph.facebook.com token;
 * older ones still have Instagram Login. Meta shows its dashboard in the person's language:
 * each label goes in Spanish and in English.
 */
function TokenHelp() {
  const ext = (href: string, label: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
  return (
    <details class="plugin-help">
      <summary>¿Cómo consigo el token?</summary>
      <p class="meta">Meta enseña su panel en tu idioma: cada botón va en castellano y, entre paréntesis, en inglés. Desde 2026 las apps nuevas solo tienen «Unified login», que pide un portfolio empresarial; es lo que explica esta guía.</p>
      <h5>1. La cuenta</h5>
      <p>
        Tiene que ser <strong>profesional</strong> (Empresa o Creador) y <strong>pública</strong>. En la app de Instagram: Configuración → <em>Tipo de cuenta y herramientas</em> → <em>Cambiar a cuenta profesional</em>. No hace falta ninguna página de Facebook.
      </p>
      <h5>2. Un portfolio empresarial</h5>
      <p>
        Un portfolio empresarial (business portfolio; antes, «Business Manager») es la ficha de empresa con la que Meta agrupa lo que es de un negocio y no de una persona: páginas, cuentas de Instagram, cuentas de anuncios y apps. Desde 2026, las apps nuevas que publican en Instagram tienen que pertenecer a uno, y el token queda a nombre del portfolio, no de tu usuario de Facebook.
      </p>
      <ul>
        <li>
          <strong>No tiene que ser una empresa de verdad:</strong> no pide CIF, dirección fiscal ni documentos. Se crea gratis en {ext('https://business.facebook.com/', 'business.facebook.com')} con un nombre (el de la cuenta, o el tuyo), tu nombre y tu correo.
        </li>
        <li>
          <strong>No hay que verificarlo</strong> mientras la app solo publique en cuentas tuyas: la verificación solo la pide Meta para gestionar cuentas de otras personas.
        </li>
        <li>
          <strong>Uno sirve para todo:</strong> un mismo portfolio puede tener varias cuentas de Instagram y varias apps, así que basta con crearlo una vez para todos tus proyectos.
        </li>
        <li>
          <strong>Lo administras tú:</strong> puedes añadir a otras personas o borrarlo cuando quieras. Tiene que ser de la misma cuenta de Facebook con la que entras en developers.facebook.com.
        </li>
      </ul>
      <h5>3. La app de Meta</h5>
      <ol>
        <li>
          En {ext('https://developers.facebook.com/apps/', 'developers.facebook.com/apps')}, <em>Crear app</em> (Create app), con el caso de uso <em>Gestionar mensajes y contenido en Instagram</em> (Manage messaging &amp; content on Instagram), y elige tu portfolio cuando te lo pida.
        </li>
        <li>
          Si ya la creaste sin portfolio, Meta te avisará con «Business portfolio selection is mandatory to use the Instagram API setup with Unified login». Elige tu portfolio en el desplegable de esa misma pestaña o, si no lo hay, en <em>Configuración de la app</em> (App settings) → <em>Básica</em> (Basic), y guarda. Si el desplegable sale vacío, no eres administradora del portfolio o lo creaste con otra cuenta de Facebook.
        </li>
        <li>Déjala en modo de desarrollo: para tu propia cuenta no hace falta publicarla ni que Meta la revise.</li>
      </ol>
      <h5>4. La configuración de Unified login</h5>
      <ol>
        <li>
          En el menú de la izquierda, <em>Casos de uso</em> (Use cases) → <em>Personalizar</em> (Customize) en el de Instagram → <em>Configuración de la API con Unified login</em> (API setup with Unified login).
        </li>
        <li>
          Si en <em>Configura tu app</em> (Configure your app) te pide una <em>URL de redireccionamiento</em> (Redirect URL), pon la dirección https de una web tuya con <code>/</code> al final (<code>https://tuweb.com/</code>). Foreman no la usa (el token lo generas aquí mismo), pero Meta no deja seguir sin ella. Tiene que ser https: ni <code>http://</code> ni <code>localhost</code>. Si además pide el dominio de la app (App domains), el mismo dominio sin <code>https://</code>.
        </li>
        <li>
          <em>Crear configuración</em> (Create new configuration). Deja los permisos que vienen y asegúrate de que están <code>instagram_basic</code>, <code>instagram_content_publish</code> e <code>instagram_manage_insights</code> (las métricas). Si te deja elegir la caducidad del token, que no caduque.
        </li>
      </ol>
      <h5>5. El token</h5>
      <ol>
        <li>
          En <em>Generar identificadores de acceso</em> (Generate access tokens), <em>Añadir cuenta</em> (Add account): invita a tu cuenta de Instagram como probadora.
        </li>
        <li>
          Acepta la invitación en {ext('https://www.instagram.com/accounts/manage_access/', 'instagram.com/accounts/manage_access')}, pestaña <em>Invitaciones de probador</em> (Tester invites). En el móvil: Configuración → <em>Permisos de sitios web</em> → <em>Apps y sitios web</em>. Si no sale, espera unos minutos.
        </li>
        <li>
          Vuelve a la app y pulsa <em>Generar identificador</em> (Generate token) al lado de tu cuenta. Entra, acepta y <strong>cópialo entero en ese momento</strong>: Meta solo lo enseña una vez.
        </li>
        <li>Pégalo arriba y pulsa <strong>Conectar</strong>. Foreman reconoce de qué tipo es, lo comprueba con Meta y te dice qué cuenta es.</li>
      </ol>
      <h5>Bueno saber</h5>
      <ul>
        <li>
          <strong>Si al generar el token Meta pide elegir los activos del negocio</strong> («Select the business assets to share…») <strong>y no sale ninguna cuenta de Instagram:</strong> la cuenta no está en tu portfolio. En {ext('https://business.facebook.com/', 'business.facebook.com')}, tu portfolio → <em>Configuración</em> (Settings) → <em>Cuentas</em> (Accounts) → <em>Cuentas de Instagram</em> (Instagram accounts) → <em>Añadir</em> (Add), entra con la cuenta, y comprueba en <em>Personas</em> (People) que tienes control total sobre ella. Después vuelve a generar el token. Si esa pantalla te deja entrar con Instagram en vez de con Facebook, también sirve.
        </li>
        <li>
          <strong>Si Foreman dice que el token no tiene ninguna cuenta asignada:</strong> añade el permiso <code>business_management</code> a la configuración de Unified login, genera el token otra vez y vuelve a conectar.
        </li>
        <li>
          <strong>Apps antiguas</strong> que aún tienen <em>Configuración de la API con inicio de sesión de Instagram</em> (API setup with Instagram login): el token sale del mismo apartado <em>Generar identificadores de acceso</em>, sin portfolio ni configuración. Vale 60 días y Foreman lo renueva solo cada semana, mientras esté en marcha.
        </li>
        <li>
          <strong>Nunca</strong> lo pegues en el Chat ni en un ticket: solo aquí. Si un agente te lo pide, no se lo des.
        </li>
        <li>Instagram deja publicar como mucho 50 posts al día por la API; un carrusel cuenta como uno.</li>
      </ul>
    </details>
  );
}

/** A post waiting for her (or already decided), as it will look on Instagram. */
export function InstagramReview(props: { id: number; version: number; close: () => void; openTicket: (id: number) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [slide, setSlide] = useState(0);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    api<Detail>(`/api/instagram/${props.id}`).then(setD, (e) => setError((e as Error).message));
  }, [props.id, props.version]);
  useEffect(() => setSlide(0), [props.id]);
  const act = async (what: 'approve' | 'reject' | 'retry', body: unknown) => {
    setBusy(true);
    setError('');
    try {
      setD(await api<Detail>(`/api/instagram/${props.id}/${what}`, body));
      setRejecting(false);
    } catch (e) {
      setError((e as Error).message);
      api<Detail>(`/api/instagram/${props.id}`).then(setD, () => null);
    } finally {
      setBusy(false);
    }
  };
  const a = d?.approval;
  const images = d?.images ?? [];
  const src = (name: string) => url(`/api/instagram/${props.id}/images/${name}`);
  return (
    // Over everything (Configuración too, where its list is): approving a post is a decision, like a setting.
    <SidePanel config title={a ? a.title : 'Post de Instagram'} close={props.close}>
      {!d && !error && <p class="meta">Cargando…</p>}
      {a && (
        <div class="ig-review">
          <div class="ig-meta">
            <span class={`ig-status ${a.status}`}>{STATUS[a.status]}</span>
            {a.agent && (
              <span>
                lo pide <Chip id={a.agent} />
              </span>
            )}
            {a.ticketId && (
              <button class="link" onClick={() => props.openTicket(a.ticketId!)}>
                #{a.ticketId}
              </button>
            )}
          </div>
          {(a.status === 'pending' || a.status === 'approved') && (
            <p class="ig-when">
              Sale: <strong>{when(a.slot)}</strong>
            </p>
          )}
          {a.note && a.status !== 'pending' && <p class="ig-note">{a.status === 'rejected' ? `Lo rechazaste: ${a.note}` : a.note}</p>}
          {a.status === 'published' && (
            <p>
              Publicado{a.result?.permalink ? ': ' : '.'}
              {a.result?.permalink && (
                <a href={a.result.permalink} target="_blank" rel="noopener noreferrer">
                  verlo en Instagram ↗
                </a>
              )}
            </p>
          )}
          {a.status === 'failed' && <p class="error">{a.result?.error}</p>}

          <div class="ig-post">
            {images.length > 0 ? (
              <div class="ig-frame">
                <img src={src(images[slide] ?? images[0])} alt={`Imagen ${slide + 1} de ${images.length}`} />
                {images.length > 1 && (
                  <>
                    <button class="ig-prev" disabled={slide === 0} onClick={() => setSlide(slide - 1)} aria-label="Anterior">
                      ‹
                    </button>
                    <button class="ig-next" disabled={slide === images.length - 1} onClick={() => setSlide(slide + 1)} aria-label="Siguiente">
                      ›
                    </button>
                    <div class="ig-dots">
                      {images.map((_, i) => (
                        <button key={i} class={i === slide ? 'on' : ''} onClick={() => setSlide(i)} aria-label={`Imagen ${i + 1}`} />
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <p class="meta">{a.status === 'published' ? 'Las imágenes ya están en Instagram: Foreman no guarda copia.' : 'Sin imágenes.'}</p>
            )}
            <div class="ig-caption">{d.caption}</div>
            <p class="meta">
              {a.item ? `${a.item} · ` : ''}
              {d.from.length} {d.from.length === 1 ? 'imagen' : 'imágenes'} · {d.caption.length} caracteres
            </p>
          </div>

          {a.status === 'pending' && (
            <div class="ig-decide">
              {!d.connected && <p class="error">La cuenta no está conectada: conéctala en Configuración → Plugins antes de aprobar.</p>}
              {!d.storage && <p class="error">Falta dónde subir las imágenes (Configuración → Plugins): sin eso no se puede publicar.</p>}
              {rejecting ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    act('reject', { reason });
                  }}
                >
                  <label>
                    Qué hay que cambiar (le llega al agente)
                    <textarea rows={3} value={reason} onInput={(e) => setReason((e.target as HTMLTextAreaElement).value)} autoFocus />
                  </label>
                  <div class="plugin-actions">
                    <button class="primary" disabled={busy || !reason.trim()}>
                      Rechazar
                    </button>
                    <button type="button" class="link" onClick={() => setRejecting(false)}>
                      Cancelar
                    </button>
                  </div>
                </form>
              ) : (
                <div class="plugin-actions">
                  <button class="primary" disabled={busy || !d.connected} onClick={() => act('approve', {})}>
                    Aprobar y publicar {a.slot && Date.parse(a.slot) > Date.now() ? 'a su hora' : 'ahora'}
                  </button>
                  <button disabled={busy} onClick={() => setRejecting(true)}>
                    Rechazar…
                  </button>
                </div>
              )}
            </div>
          )}
          {a.status === 'failed' && (
            <div class="plugin-actions">
              <button class="primary" disabled={busy} onClick={() => act('retry', {})}>
                Reintentar
              </button>
            </div>
          )}
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </SidePanel>
  );
}
