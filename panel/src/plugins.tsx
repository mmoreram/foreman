import type { ComponentChildren } from 'preact';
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
  updatedAt?: string;
};
type InstagramView = {
  on: boolean;
  agents: string[];
  connection: {
    username: string;
    connectedAt: string;
    refreshedAt: string;
    expiresAt: string | null;
    error: string | null;
    kind: 'instagram' | 'facebook';
    /** Meta blocked it: Foreman doesn't call it until she says it is solved (src/instagram.ts). */
    paused?: { at: string; reason: string; code: number | null } | null;
    /** Disconnected but kept: when (src/kept.ts). */
    off?: string | null;
  } | null;
  storage: { host: string; expiresAt: string | null; expired: boolean } | null;
  approvals: Approval[];
};
type TtActivity = { kind: 'login' | 'publish' | 'stats'; id: number | null; stage: string; since: string; captchaSince: string | null };
type VideoView = {
  on: boolean;
  name: string;
  loginHelp: string;
  /** YouTube: the project's channel (UC… or @handle), and what is still missing to publish. */
  channel: string | null;
  aiLabel?: boolean;
  location?: string | null;
  missing: string | null;
  agents: string[];
  window: { from: string; to: string };
  perDay: number;
  timezone: string;
  connection: { account: string | null; connectedAt: string; checkedAt: string; sessionExpires: string | null; error: string | null; off?: string | null } | null;
  activity: TtActivity | null;
  lastLogin: { ok: boolean; at: string; message: string } | null;
  approvals: (Approval & { result: { url?: string | null; error?: string; clickedAt?: string } | null })[];
};
type GeminiView = {
  on: boolean;
  agents: string[];
  model: string;
  size: string;
  perDay: number;
  models: { id: string; name: string; note: string }[];
  connection: { connectedAt: string; hint: string; error: string | null; off?: string | null } | null;
  today: number;
  images: { id: number; at: string; agent: string | null; model: string; size: string; aspect: string | null; prompt: string; path: string | null; ok: boolean; error: string | null }[];
};
type KeyView = { on: boolean; agents: string[]; nonCommercial: boolean; connection: { connectedAt: string; hint: string; error: string | null; off?: string | null } | null; month?: number; limit?: number };
type PluginsData = { list: { id: string; name: string; category: string; description: string }[]; categories: { id: string; name: string }[]; instagram: InstagramView; tiktok?: VideoView; youtube?: VideoView; x?: VideoView; gemini?: GeminiView; freesound?: KeyView; jamendo?: KeyView; editable: boolean };
const VIDEO_IDS = ['tiktok', 'youtube', 'x'] as const;
const videoView = (id: string, data: PluginsData): VideoView | undefined => ((VIDEO_IDS as readonly string[]).includes(id) ? data[id as (typeof VIDEO_IDS)[number]] : undefined);
type Detail = { approval: Approval; caption: string; images: string[]; video: string | null; cover: string | null; reel: boolean; group: string | null; from: string[]; connected: boolean; storage: boolean };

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

/**
 * A connection the person disconnected but kept (src/kept.ts): what that means, «Volver a
 * conectar» (as it was, without pasting anything) and deleting it for good.
 */
function Disconnected(props: { text: ComponentChildren; busy: boolean; reconnect: () => void; forget: () => void; forgetLabel: string }) {
  return (
    <div class="plugin-off">
      <p>{props.text}</p>
      <div class="plugin-actions">
        <button class="primary" disabled={props.busy} onClick={props.reconnect}>
          Volver a conectar
        </button>
        <button class="link" disabled={props.busy} onClick={props.forget}>
          {props.forgetLabel}
        </button>
      </div>
    </div>
  );
}

/** What the list says of each plugin: whether it is on, and its state in a line. */
function pluginState(id: string, data: PluginsData): { on: boolean; line: string } {
  if (id === 'instagram') {
    const v = data.instagram;
    const waiting = v.approvals.filter((a) => a.status === 'pending').length;
    const failed = v.approvals.filter((a) => a.status === 'failed').length;
    const parts = [v.connection?.off ? `@${v.connection.username} desconectada` : v.connection ? `@${v.connection.username}` : 'cuenta sin conectar'];
    if (v.connection?.paused) parts.push('en pausa: Meta ha bloqueado el acceso');
    if (waiting) parts.push(`${waiting} esperando tu aprobación`);
    if (failed) parts.push(`${failed} ${failed === 1 ? 'fallido' : 'fallidos'}`);
    return { on: v.on, line: v.on ? parts.join(' · ') : 'Sin activar' };
  }
  const vv = videoView(id, data);
  if (vv) {
    const v = vv;
    const waiting = v.approvals.filter((a) => a.status === 'pending').length;
    const failed = v.approvals.filter((a) => a.status === 'failed').length;
    const parts = [v.connection?.off ? 'desconectada' : v.connection ? v.connection.account ?? 'sesión iniciada' : 'sin iniciar sesión', `de ${v.window.from} a ${v.window.to}`];
    if (waiting) parts.push(`${waiting} esperando tu aprobación`);
    if (failed) parts.push(`${failed} ${failed === 1 ? 'fallido' : 'fallidos'}`);
    return { on: v.on, line: v.on ? parts.join(' · ') : 'Sin activar' };
  }
  if (id === 'gemini' && data.gemini) {
    const v = data.gemini;
    const name = v.models.find((m) => m.id === v.model)?.name ?? v.model;
    return { on: v.on, line: v.on ? [v.connection?.off ? 'desconectada' : v.connection ? 'clave puesta' : 'sin clave', name, `hoy ${v.today} de ${v.perDay}`].join(' · ') : 'Sin activar' };
  }
  if ((id === 'freesound' || id === 'jamendo') && data[id]) {
    const v = data[id]!;
    const month = v.month !== undefined && v.limit ? ` · ${v.month} de ${v.limit} peticiones este mes` : '';
    return { on: v.on, line: v.on ? [v.connection?.off ? 'desconectada' : v.connection ? `clave puesta${month}` : 'sin clave', v.nonCommercial ? 'no comercial: también NC' : ''].filter(Boolean).join(' · ') : 'Sin activar' };
  }
  return { on: false, line: 'Sin activar' };
}

/** Lower case and without accents, so «música» finds «musica». */
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Whether a plugin matches the search: every word in its name, id, description or category. */
function matches(p: PluginsData['list'][number], categories: PluginsData['categories'], q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold([p.name, p.id, p.description, categories.find((c) => c.id === p.category)?.name ?? ''].join(' '));
  return words.every((w) => hay.includes(w));
}

/**
 * Configuración → Plugins: the list of Foreman's plugins with their state; each one opens its
 * configuration in the side panel (one panel per thing, wherever it is opened from).
 */
export function PluginsSettings(props: { state: State; version: number }) {
  const [data, setData] = useState<PluginsData | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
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
      <input class="plugin-search" type="search" placeholder="Buscar un plugin…" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Buscar un plugin" />
      {q.trim() && !data.list.some((p) => matches(p, data.categories, q)) && <p class="meta">Ningún plugin con «{q.trim()}».</p>}
      {data.categories.map((c) => {
        const group = data.list.filter((p) => p.category === c.id && matches(p, data.categories, q));
        if (!group.length) return null;
        return (
          <div key={c.id}>
            <h3 class="plugin-group">{c.name}</h3>
            <ul class="plugin-list">
              {group.map((p) => {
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
          </div>
        );
      })}
      {picked && (
        <SidePanel config title={picked.name} close={() => setOpen(null)}>
          {picked.id === 'instagram' && <InstagramSettings state={props.state} view={data.instagram} editable={data.editable} reload={reload} />}
          {videoView(picked.id, data) && <VideoSettings plugin={picked.id} state={props.state} view={videoView(picked.id, data)!} editable={data.editable} reload={reload} />}
          {picked.id === 'gemini' && data.gemini && <GeminiSettings state={props.state} view={data.gemini} editable={data.editable} reload={reload} />}
          {(picked.id === 'freesound' || picked.id === 'jamendo') && data[picked.id] && <KeyPluginSettings plugin={picked.id} state={props.state} view={data[picked.id]!} editable={data.editable} reload={reload} />}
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
      {!props.editable && (
        <p class="meta">
          Este proyecto usa agent-bus.json, de antes de Foreman: el plugin se activa y se desactiva a mano en ese fichero. Para que deje de publicar sin tocarlo, desconecta la cuenta (abajo): el token se queda guardado y la vuelves a conectar cuando quieras.
        </p>
      )}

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
              <button disabled={busy} onClick={() => confirm('¿Quitar el plugin de Instagram del proyecto? Lo aprobado que no ha salido no se publicará.') && save(false)}>
                Desactivar
              </button>
            )}
          </div>
        )}
      </div>

      <div class="plugin-block">
        <h4>La cuenta</h4>
        {v.connection?.off ? (
          <Disconnected
            text={<>@{v.connection.username} está desconectada desde {ago(v.connection.off)}. Su token sigue guardado en este ordenador, pero Foreman no lo usa: ni publica, ni lee la cuenta. Lo aprobado espera.</>}
            busy={busy}
            reconnect={() => run(() => api('/api/instagram/reconnect', {}))}
            forget={() => confirm(`¿Borrar el token de @${v.connection!.username} de este ordenador? Para volver a conectarla tendrás que pegar uno.`) && run(() => api('/api/instagram/forget', {}))}
            forgetLabel="Borrar el token"
          />
        ) : v.connection ? (
          <>
            <p>
              Conectada como <strong>@{v.connection.username}</strong> desde {ago(v.connection.connectedAt)}.{' '}
              {v.connection.kind === 'facebook'
                ? 'Con un token de Unified login (app nueva de Meta): no caduca, salvo que su configuración en Meta diga otra cosa.'
                : `${v.connection.expiresAt ? `La conexión vale hasta el ${new Date(v.connection.expiresAt).toLocaleDateString('es-ES')}; ` : ''}Foreman la renueva sola cada semana.`}
            </p>
            {v.connection.paused && (
              <div class="plugin-paused">
                <p class="error">
                  En pausa desde {ago(v.connection.paused.at)}: {v.connection.paused.reason}.
                </p>
                <p class="meta">Mientras tanto, Foreman no le hace ninguna llamada a Meta (ni publica, ni lee seguidores ni estadísticas) y los posts aprobados esperan.</p>
                <button class="primary" disabled={busy} onClick={() => run(() => api('/api/instagram/resume', {}))}>
                  Ya está desbloqueado
                </button>
              </div>
            )}
            {v.connection.error && <p class="error">{v.connection.error}</p>}
            {v.connection.error && <TokenHelp />}
            <button class="link" disabled={busy} onClick={() => confirm(`¿Desconectar @${v.connection!.username}? Foreman deja de publicar y de leer la cuenta. El token se queda guardado: la vuelves a conectar con un clic.`) && run(() => api('/api/instagram/disconnect', {}))}>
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

/**
 * One that failed: try again, or settle it without trying (it already went out, by hand or because
 * the attempt did publish after all; or it shouldn't). Settled, Foreman never tries it again.
 */
function FailedActions(props: { busy: boolean; retry: string; act: (what: 'retry' | 'published' | 'cancel', body: unknown) => void }) {
  const [marking, setMarking] = useState(false);
  const [link, setLink] = useState('');
  if (marking)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          props.act('published', { url: link.trim() });
        }}
      >
        <label>
          Enlace a la publicación (opcional; le llega al agente para que lo apunte)
          <input type="url" value={link} placeholder="https://…" onInput={(e) => setLink((e.target as HTMLInputElement).value)} autoFocus />
        </label>
        <div class="plugin-actions">
          <button class="primary" type="submit" disabled={props.busy}>
            Dar por publicado
          </button>
          <button type="button" class="link" onClick={() => setMarking(false)}>
            Volver
          </button>
        </div>
      </form>
    );
  return (
    <div class="plugin-actions">
      <button class="primary" disabled={props.busy} onClick={() => props.act('retry', {})}>
        {props.retry}
      </button>
      <button disabled={props.busy} onClick={() => setMarking(true)}>
        Ya se publicó…
      </button>
      <button class="link" disabled={props.busy} onClick={() => confirm('¿Cancelarlo? No se publicará.') && props.act('cancel', {})}>
        Cancelar
      </button>
    </div>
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
  const act = async (what: 'approve' | 'reject' | 'retry' | 'published' | 'cancel', body: unknown) => {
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
          {d.group && <GroupStrip group={d.group} current={{ plugin: 'instagram', id: props.id }} version={props.version} changed={() => api<Detail>(`/api/instagram/${props.id}`).then(setD, () => null)} />}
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
            {d.reel ? (
              d.video ? (
                <video class="tt-video" src={url(`/api/instagram/${props.id}/video`)} poster={d.cover ? src(d.cover) : undefined} controls playsInline preload="metadata" />
              ) : (
                <p class="meta">{a.status === 'published' ? 'El reel ya está en Instagram: Foreman no guarda copia.' : 'Sin vídeo.'}</p>
              )
            ) : images.length > 0 ? (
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
              {d.reel ? 'reel' : `${d.from.length} ${d.from.length === 1 ? 'imagen' : 'imágenes'}`} · {d.caption.length} caracteres
            </p>
          </div>

          {a.status === 'pending' && (
            <div class="ig-decide">
              {!d.connected && <p class="error">La cuenta no está conectada: conéctala en Configuración → Plugins antes de aprobar.</p>}
              {!d.storage && <p class="error">Falta dónde subir {d.reel ? 'el vídeo' : 'las imágenes'} (Configuración → Plugins): sin eso no se puede publicar.</p>}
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
          {a.status === 'failed' && <FailedActions busy={busy} retry="Reintentar" act={act} />}
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </SidePanel>
  );
}

// ── TikTok, YouTube and X (video.ts) ────────────────────────────────────────────────────────────

/**
 * The settings of a plugin that publishes videos with Chrome (TikTok, YouTube, X): the agents, the
 * window its videos go out in (a random time inside it, never twice the same), and the session:
 * «Iniciar sesión» opens Chrome on its login, the person signs in herself, and Foreman keeps that
 * Chrome profile (with the project's secrets).
 */
function VideoSettings(props: { plugin: string; state: State; view: VideoView; editable: boolean; reload: () => void }) {
  const v = props.view;
  const name = v.name;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<string[]>(v.on ? v.agents : props.state.planners);
  const [from, setFrom] = useState(v.window.from);
  const [to, setTo] = useState(v.window.to);
  const [perDay, setPerDay] = useState(v.perDay);
  const [channel, setChannel] = useState(v.channel ?? '');
  const [account, setAccount] = useState(v.connection?.account ?? '');
  const [aiLabel, setAiLabel] = useState(!!v.aiLabel);
  const [location, setLocation] = useState(v.location ?? '');
  const youtube = props.plugin === 'youtube';
  const tiktok = props.plugin === 'tiktok';
  useEffect(() => setChannel(v.channel ?? ''), [v.channel]);
  useEffect(() => (setAiLabel(!!v.aiLabel), setLocation(v.location ?? '')), [v.aiLabel, v.location]);
  useEffect(() => setAgents(v.on ? v.agents : props.state.planners), [v.on, v.agents.join(',')]);
  useEffect(() => (setFrom(v.window.from), setTo(v.window.to), setPerDay(v.perDay)), [v.window.from, v.window.to, v.perDay]);
  // While Chrome is open for it, the panel follows what it does.
  useEffect(() => {
    if (!v.activity) return;
    const t = setInterval(props.reload, 2000);
    return () => clearInterval(t);
  }, [!!v.activity]);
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
  const save = (on: boolean) => run(() => api(`/api/plugins/${props.plugin}`, { on, agents, window: { from, to }, perDay, ...(youtube ? { channel } : {}), ...(tiktok ? { aiLabel, location } : {}) }));
  const dirty =
    v.on &&
    (agents.join(',') !== v.agents.join(',') || from !== v.window.from || to !== v.window.to || perDay !== v.perDay || (youtube && channel.trim() !== (v.channel ?? '')) || (tiktok && (aiLabel !== !!v.aiLabel || location.trim() !== (v.location ?? ''))));
  const crew = props.state.agents.filter((a) => !a.machine);
  const login = v.activity?.kind === 'login' ? v.activity : null;
  return (
    <div class="plugin">
      <div class="plugin-head">
        <span class={`plugin-on ${v.on ? 'yes' : ''}`}>{v.on ? 'Activado' : 'Sin activar'}</span>
      </div>
      <p class="meta">
        Publica en la cuenta de {name} del proyecto los vídeos que preparan los agentes, después de que los apruebes. Cada uno sale a una hora al azar dentro de la franja, distinta cada vez. Lo publica Chrome, en una ventana de este ordenador, con la sesión que inicias tú: la API de {name} no deja publicarlos en público sin una auditoría, y hacerlo así va contra sus condiciones, con el riesgo para la cuenta que eso tiene.
      </p>
      {!props.editable && <p class="meta">Este proyecto usa agent-bus.json, de antes de Foreman: el plugin se activa a mano en ese fichero.</p>}

      <div class="plugin-block">
        <fieldset class="plugin-agents" disabled={!props.editable}>
          <legend>Agentes con las herramientas de {name}</legend>
          {crew.map((a) => (
            <label key={a.id} class="check">
              <input type="checkbox" checked={agents.includes(a.id)} onChange={(e) => setAgents((e.target as HTMLInputElement).checked ? [...agents, a.id] : agents.filter((x) => x !== a.id))} />
              <Chip id={a.id} />
            </label>
          ))}
        </fieldset>
        {youtube && (
          <fieldset class="plugin-channel" disabled={!props.editable}>
            <legend>El canal del proyecto</legend>
            <label>
              Su @nombre, o su dirección en YouTube Studio
              <input placeholder="@micanal" value={channel} onInput={(e) => setChannel((e.target as HTMLInputElement).value)} />
            </label>
            <p class="meta">
              Una cuenta de Google puede tener varios canales: Foreman abre siempre este por su dirección y comprueba que YouTube Studio se ha quedado en él antes de subir nada. Si abre otro, no publica.
            </p>
          </fieldset>
        )}
        {tiktok && (
          <fieldset class="plugin-channel" disabled={!props.editable}>
            <legend>Cómo sale cada vídeo</legend>
            <label class="check">
              <input type="checkbox" checked={aiLabel} onChange={(e) => setAiLabel((e.target as HTMLInputElement).checked)} />
              Llevan contenido hecho con IA: ponerles la etiqueta «Contenido generado por IA»
            </label>
            <p class="meta">TikTok no enseña en «Para ti» el contenido hecho con IA que va sin su etiqueta. Viene marcado: Foreman la activa en cada vídeo y, si no la encuentra, no lo publica. Desmárcalo solo si los vídeos no llevan nada hecho con IA.</p>
            <label>
              Ubicación
              <input placeholder="Barcelona" value={location} onInput={(e) => setLocation((e.target as HTMLInputElement).value)} />
            </label>
            <p class="meta">Foreman la busca en TikTok Studio y elige el lugar que empieza así. Si no la encuentra, el vídeo sale igual y te lo dice.</p>
          </fieldset>
        )}
        {v.on && v.missing && <p class="error">{v.missing}</p>}
        <fieldset class="plugin-window" disabled={!props.editable}>
          <legend>Cuándo sale cada vídeo ({v.timezone})</legend>
          <label>
            Entre las <input type="time" value={from} onInput={(e) => setFrom((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            y las <input type="time" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            como mucho{' '}
            <select value={perDay} onChange={(e) => setPerDay(Number((e.target as HTMLSelectElement).value))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option value={n} key={n}>
                  {n}
                </option>
              ))}
            </select>{' '}
            al día
          </label>
          <p class="meta">La hora exacta la elige Foreman al azar al aprobarlo, lejos de la de los anteriores. Si Foreman no está en marcha en la franja, pasa a la siguiente.</p>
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
              <button disabled={busy} onClick={() => confirm(`¿Quitar el plugin de ${name} del proyecto? Lo aprobado que no ha salido no se publicará.`) && save(false)}>
                Desactivar
              </button>
            )}
          </div>
        )}
      </div>

      <div class="plugin-block">
        <h4>La sesión</h4>
        {login ? (
          <p class="plugin-live">
            <span class="spinner" /> {login.stage}. Inicia sesión en la ventana de Chrome que se ha abierto (con tu usuario, Google o como entres siempre); Foreman la cierra sola en cuanto ve la sesión.
          </p>
        ) : v.connection?.off ? (
          <Disconnected
            text={<>Desconectada desde {ago(v.connection.off)}. La sesión{v.connection.account ? <> de <strong>{v.connection.account}</strong></> : ''} sigue en su perfil de Chrome, en este ordenador, pero Foreman no la usa: ni publica ni lee estadísticas. Lo aprobado espera.</>}
            busy={busy || !!v.activity}
            reconnect={() => run(() => api(`/api/${props.plugin}/reconnect`, {}))}
            forget={() => confirm(`¿Cerrar la sesión de ${name} en este ordenador? Se borra el perfil de Chrome que la guarda y tendrás que volver a iniciarla.`) && run(() => api(`/api/${props.plugin}/forget`, {}))}
            forgetLabel="Cerrar la sesión"
          />
        ) : v.connection ? (
          <>
            <p>
              Sesión iniciada{v.connection.account ? <> como <strong>{v.connection.account}</strong></> : ''} {ago(v.connection.connectedAt)}
              {v.connection.sessionExpires ? `; ${name} la da por buena hasta el ${new Date(v.connection.sessionExpires).toLocaleDateString('es-ES')}` : ''}.
            </p>
            {v.connection.error && <p class="error">{v.connection.error}</p>}
            <div class="plugin-actions">
              <button disabled={busy || !!v.activity} onClick={() => run(() => api(`/api/${props.plugin}/login`, { account }))}>
                Volver a iniciar sesión
              </button>
              <button class="link" disabled={busy || !!v.activity} onClick={() => confirm(`¿Desconectar ${name}? Foreman deja de publicar y de leer estadísticas. La sesión se queda en este ordenador: la vuelves a conectar con un clic.`) && run(() => api(`/api/${props.plugin}/disconnect`, {}))}>
                Desconectar
              </button>
            </div>
          </>
        ) : (
          <form
            class="plugin-form"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => api(`/api/${props.plugin}/login`, { account }));
            }}
          >
            <p class="meta">
              {v.loginHelp} La sesión se queda en ese perfil, con los secretos del proyecto, fuera del repo. Mientras publica, no abras tú ese perfil.
            </p>
            <label>
              La cuenta (para reconocerla; opcional)
              <input placeholder="@tucuenta" value={account} onInput={(e) => setAccount((e.target as HTMLInputElement).value)} />
            </label>
            <button class="primary" disabled={busy || !!v.activity}>
              Iniciar sesión en {name}
            </button>
          </form>
        )}
        {v.lastLogin && !v.lastLogin.ok && !login && <p class="error">{v.lastLogin.message}</p>}
        {v.activity?.kind === 'publish' && (
          <p class="plugin-live">
            <span class="spinner" /> Publicando: {v.activity.stage}.
          </p>
        )}
        {v.activity?.kind === 'stats' && (
          <p class="plugin-live">
            <span class="spinner" /> Leyendo las estadísticas de un post que ha pedido un agente.
          </p>
        )}
      </div>

      {v.approvals.length > 0 && (
        <div class="plugin-block">
          <h4>Últimos vídeos pedidos</h4>
          <ul class="plugin-posts">
            {v.approvals.map((a) => (
              <li key={a.id}>
                <a href={`#/${props.plugin}/${a.id}`}>{a.title}</a>
                <span class={`ig-status ${a.status}`}>{STATUS[a.status]}</span>
                <span class="meta">
                  {a.status === 'published' && a.result?.url ? (
                    <a href={a.result.url} target="_blank" rel="noopener noreferrer">
                      ver en {name}
                    </a>
                  ) : a.status === 'approved' && a.slot ? (
                    when(a.slot)
                  ) : (
                    ago(a.requestedAt)
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

type TtDetail = {
  plugin: string;
  name: string;
  approval: Approval & { result: { url?: string | null; error?: string; clickedAt?: string; coverNote?: string; warnings?: string[] } | null };
  fields: { key: string; label: string; value: string }[];
  caption: string;
  seconds: number | null;
  group: string | null;
  /** The cover (thumbnail), if the post has one, and what the platform does with it. */
  cover: string | null;
  coverNote: string | null;
  day: string | null;
  video: string | null;
  bytes: number;
  from: string;
  shot: boolean;
  connected: boolean;
  window: { from: string; to: string };
  timezone: string;
  when: string | null;
  /** Published now by her express order, outside the window (permissions.ts). */
  now: boolean;
  /** The permission to publish it now that waits for her, if any: approving it grants it. */
  permission: number | null;
  activity: TtActivity | null;
};

/** A video waiting for her (or already decided) on TikTok, YouTube or X: the video, its texts and when it goes out. */
export function VideoReview(props: { plugin: string; id: number; version: number; close: () => void; openTicket: (id: number) => void }) {
  const base = `/api/${props.plugin}/${props.id}`;
  const [d, setD] = useState<TtDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    api<TtDetail>(base).then(setD, (e) => setError((e as Error).message));
  }, [props.plugin, props.id, props.version]);
  const act = async (what: 'approve' | 'reject' | 'retry' | 'published' | 'cancel', body: unknown) => {
    setBusy(true);
    setError('');
    try {
      setD(await api<TtDetail>(`${base}/${what}`, body));
      setRejecting(false);
    } catch (e) {
      setError((e as Error).message);
      api<TtDetail>(base).then(setD, () => null);
    } finally {
      setBusy(false);
    }
  };
  const a = d?.approval;
  const mb = d ? `${(d.bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : '';
  return (
    <SidePanel config title={a ? a.title : 'Vídeo'} close={props.close}>
      {!d && !error && <p class="meta">Cargando…</p>}
      {a && d && (
        <div class="ig-review tt-review">
          <div class="ig-meta">
            <span class="video-platform">{d.name}</span>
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
          {d.group && <GroupStrip group={d.group} current={{ plugin: props.plugin, id: props.id }} version={props.version} changed={() => api<TtDetail>(base).then(setD, () => null)} />}
          {a.status === 'pending' && d.permission != null && (
            <p class="ig-when">
              Te piden publicarlo <strong>ya</strong> (permiso P{d.permission}): si lo apruebas, Foreman lo publica en menos de un minuto, fuera de la franja y del máximo al día.
            </p>
          )}
          {a.status === 'pending' && d.permission == null && (
            <p class="ig-when">
              Sale: <strong>{d.day ? `el ${new Date(`${d.day}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })}` : 'el primer día en que quepa'}</strong>, a una hora al azar entre las {d.window.from} y las {d.window.to}. La elige Foreman al aprobarlo.
            </p>
          )}
          {(a.status === 'approved' || a.status === 'publishing') && d.when && (
            <p class="ig-when">
              {d.now ? (
                <>
                  Sale: <strong>ahora</strong>, porque lo pediste expresamente
                </>
              ) : (
                <>
                  Sale: <strong>{d.when}</strong> (elegida al azar entre las {d.window.from} y las {d.window.to})
                </>
              )}
            </p>
          )}
          {(a.status === 'approved' || a.status === 'failed') && d.permission != null && <p class="meta">Te han pedido publicarlo ya (permiso P{d.permission}): lo tienes en los avisos.</p>}
          {d.activity && (
            <p class={`plugin-live ${d.activity.captchaSince ? 'tt-captcha' : ''}`}>
              <span class="spinner" /> {d.activity.stage}
            </p>
          )}
          {a.note && a.status !== 'pending' && <p class="ig-note">{a.status === 'rejected' ? `Lo rechazaste: ${a.note}` : a.note}</p>}
          {a.status === 'published' && (
            <p>
              Publicado{a.result?.url ? ': ' : '.'}
              {a.result?.url && (
                <a href={a.result.url} target="_blank" rel="noopener noreferrer">
                  verlo en {d.name} ↗
                </a>
              )}
            </p>
          )}
          {a.status === 'failed' && (
            <>
              <p class="error">{a.result?.error}</p>
              {a.result?.clickedAt && <p class="meta">Llegó a pulsar «Publicar»: antes de volver a intentarlo, Foreman mira en {d.name} si ya salió.</p>}
              {d.shot && (
                <a class="tt-shot" href={url(`${base}/shot.png`)} target="_blank" rel="noopener">
                  <img src={url(`${base}/shot.png?v=${a.updatedAt}`)} alt="Cómo estaba la pantalla cuando se paró" />
                </a>
              )}
            </>
          )}

          <div class="ig-post tt-post">
            {d.video ? (
              <video class="tt-video" src={url(`${base}/video`)} poster={d.cover ? url(`${base}/cover?v=${a.updatedAt}`) : undefined} controls playsInline preload="metadata" />
            ) : (
              <p class="meta">{a.status === 'published' ? `El vídeo ya está en ${d.name}: Foreman no guarda copia.` : 'Sin vídeo.'}</p>
            )}
            {d.fields.map((f) =>
              d.fields.length > 1 ? (
                <div class="video-field" key={f.key}>
                  <span class="meta">{f.label}</span>
                  <div class="ig-caption">{f.value || <span class="meta">(sin {f.label.toLowerCase()})</span>}</div>
                </div>
              ) : (
                <div class="ig-caption" key={f.key}>
                  {f.value}
                </div>
              ),
            )}
            {d.cover && (
              <div class="video-cover">
                <img src={url(`${base}/cover?v=${a.updatedAt}`)} alt="La miniatura" />
                <p class="meta">Miniatura. {d.coverNote}</p>
              </div>
            )}
            {a.status === 'published' && a.result?.coverNote && <p class="meta">Salió sin tu miniatura: {a.result.coverNote}.</p>}
            {a.status === 'published' && a.result?.warnings?.map((w) => <p class="meta" key={w}>Ojo: {w}.</p>)}
            <p class="meta">
              {a.item ? `${a.item} · ` : ''}
              {d.from} · {mb}
              {d.seconds != null ? ` · ${Math.round(d.seconds)} s` : ''}
            </p>
          </div>

          {a.status === 'pending' && (
            <div class="ig-decide">
              {!d.connected && <p class="error">No hay sesión de {d.name}: iníciala en Configuración → Plugins → {d.name} antes de aprobar.</p>}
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
                    Aprobar
                  </button>
                  <button disabled={busy} onClick={() => setRejecting(true)}>
                    Rechazar…
                  </button>
                </div>
              )}
            </div>
          )}
          {a.status === 'failed' && <FailedActions busy={busy} retry="Reintentar en la franja" act={act} />}
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </SidePanel>
  );
}

// ── One video, several platforms (crosspost.ts) ─────────────────────────────────────────────────

type GroupData = { group: string; title: string; items: { plugin: string; name: string; id: number; status: Approval['status']; slot: string | null; url: string | null }[] };

/**
 * In the review of a video asked for several platforms at once: where else it goes, how each one
 * is, and «Aprobar en todas» (or «Rechazar todas»), so it is decided once.
 */
function GroupStrip(props: { group: string; current: { plugin: string; id: number }; version: number; changed: () => void }) {
  const [g, setG] = useState<GroupData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    api<GroupData>(`/api/videos/${props.group}`).then(setG, (e) => setError((e as Error).message));
  }, [props.group, props.version]);
  if (!g) return error ? <p class="error">{error}</p> : null;
  const pending = g.items.filter((x) => x.status === 'pending');
  const act = async (what: 'approve' | 'reject') => {
    setBusy(true);
    setError('');
    try {
      setG(await api<GroupData>(`/api/videos/${props.group}/${what}`, what === 'reject' ? { reason } : {}));
      setRejecting(false);
    } catch (e) {
      setError((e as Error).message);
      api<GroupData>(`/api/videos/${props.group}`).then(setG, () => null);
    } finally {
      setBusy(false);
      props.changed();
    }
  };
  return (
    <div class="video-group">
      <p class="meta">El mismo vídeo va a {g.items.length} plataformas, cada una con su texto:</p>
      <ul>
        {g.items.map((x) => (
          <li key={x.plugin} class={x.plugin === props.current.plugin && x.id === props.current.id ? 'here' : ''}>
            <a href={`#/${x.plugin}/${x.id}`}>{x.name}</a>
            <span class={`ig-status ${x.status}`}>{STATUS[x.status]}</span>
            {x.url && (
              <a class="meta" href={x.url} target="_blank" rel="noopener noreferrer">
                verlo ↗
              </a>
            )}
          </li>
        ))}
      </ul>
      {pending.length > 1 &&
        (rejecting ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              act('reject');
            }}
          >
            <label>
              Qué hay que cambiar (le llega al agente)
              <textarea rows={3} value={reason} onInput={(e) => setReason((e.target as HTMLTextAreaElement).value)} autoFocus />
            </label>
            <div class="plugin-actions">
              <button class="primary" disabled={busy || !reason.trim()}>
                Rechazar en todas
              </button>
              <button type="button" class="link" onClick={() => setRejecting(false)}>
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <div class="plugin-actions">
            <button class="primary" disabled={busy} onClick={() => act('approve')}>
              Aprobar en todas ({pending.length})
            </button>
            <button disabled={busy} onClick={() => setRejecting(true)}>
              Rechazar todas…
            </button>
          </div>
        ))}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

// ── Gemini (images) ─────────────────────────────────────────────────────────────────────────────

/**
 * Gemini's settings: who gets the image tool, which model and size, the daily cap (every image is
 * real money), the key, and the latest images it made, each with its prompt.
 */
function GeminiSettings(props: { state: State; view: GeminiView; editable: boolean; reload: () => void }) {
  const v = props.view;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<string[]>(v.on ? v.agents : props.state.planners);
  const [model, setModel] = useState(v.model);
  const [size, setSize] = useState(v.size);
  const [perDay, setPerDay] = useState(v.perDay);
  const [key, setKey] = useState('');
  useEffect(() => setAgents(v.on ? v.agents : props.state.planners), [v.on, v.agents.join(',')]);
  useEffect(() => (setModel(v.model), setSize(v.size), setPerDay(v.perDay)), [v.model, v.size, v.perDay]);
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
  const save = (on: boolean) => run(() => api('/api/plugins/gemini', { on, agents, model, size, perDay }));
  const dirty = v.on && (agents.join(',') !== v.agents.join(',') || model !== v.model || size !== v.size || perDay !== v.perDay);
  const crew = props.state.agents.filter((a) => !a.machine);
  return (
    <div class="plugin">
      <div class="plugin-head">
        <span class={`plugin-on ${v.on ? 'yes' : ''}`}>{v.on ? 'Activado' : 'Sin activar'}</span>
      </div>
      <p class="meta">
        Los agentes que elijas pueden crear imágenes con los modelos de Google (Nano Banana): describen lo que quieren, con imágenes de referencia del proyecto si hace falta, y la guardan donde digan. Cada imagen la cobra Google a tu clave (no hay nivel gratuito para imágenes): por eso hay un máximo al día, y lo que se gasta sale en Uso de la IA.
      </p>
      {!props.editable && <p class="meta">Este proyecto usa agent-bus.json, de antes de Foreman: el plugin se activa a mano en ese fichero.</p>}

      <div class="plugin-block">
        <fieldset class="plugin-agents" disabled={!props.editable}>
          <legend>Agentes que pueden crear imágenes</legend>
          {crew.map((a) => (
            <label key={a.id} class="check">
              <input type="checkbox" checked={agents.includes(a.id)} onChange={(e) => setAgents((e.target as HTMLInputElement).checked ? [...agents, a.id] : agents.filter((x) => x !== a.id))} />
              <Chip id={a.id} />
            </label>
          ))}
        </fieldset>
        <fieldset class="plugin-window" disabled={!props.editable}>
          <legend>Cómo</legend>
          <label>
            Modelo{' '}
            <select value={model} onChange={(e) => setModel((e.target as HTMLSelectElement).value)}>
              {v.models.map((m) => (
                <option value={m.id} key={m.id}>
                  {m.name} ({m.note})
                </option>
              ))}
            </select>
          </label>
          <label>
            Tamaño{' '}
            <select value={size} onChange={(e) => setSize((e.target as HTMLSelectElement).value)}>
              {['1K', '2K', '4K'].map((x) => (
                <option value={x} key={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
          <label>
            Como mucho <input type="number" min={1} max={500} value={perDay} onInput={(e) => setPerDay(Number((e.target as HTMLInputElement).value) || 1)} style={{ width: '5em' }} /> al día
          </label>
          <p class="meta">El tamaño es el de por defecto: un agente puede pedir otro para una imagen concreta. 4K cuesta unas tres veces más que 1K.</p>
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
              <button disabled={busy} onClick={() => confirm('¿Quitar Gemini del proyecto? Los agentes dejarán de poder crear imágenes.') && save(false)}>
                Desactivar
              </button>
            )}
          </div>
        )}
      </div>

      <div class="plugin-block">
        <h4>La clave</h4>
        {v.connection?.off ? (
          <Disconnected
            text={<>Desconectada desde {ago(v.connection.off)}. La clave (termina en <code>{v.connection.hint}</code>) sigue guardada en este ordenador, pero los agentes no pueden crear imágenes.</>}
            busy={busy}
            reconnect={() => run(() => api('/api/gemini/reconnect', {}))}
            forget={() => confirm('¿Borrar la clave de Gemini de este ordenador? Para volver a conectarla tendrás que pegarla.') && run(() => api('/api/gemini/forget', {}))}
            forgetLabel="Borrar la clave"
          />
        ) : v.connection ? (
          <>
            <p>
              Puesta {ago(v.connection.connectedAt)} (termina en <code>{v.connection.hint}</code>). Hoy van {v.today} de {v.perDay} imágenes.
            </p>
            {v.connection.error && <p class="error">{v.connection.error}</p>}
            <button class="link" disabled={busy} onClick={() => confirm('¿Desconectar Gemini? Los agentes dejan de poder crear imágenes. La clave se queda guardada: la vuelves a conectar con un clic.') && run(() => api('/api/gemini/disconnect', {}))}>
              Desconectar
            </button>
          </>
        ) : (
          <form
            class="plugin-form"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => api('/api/gemini/connect', { apiKey: key })).then(() => setKey(''));
            }}
          >
            <p class="meta">Se guarda en los secretos de este proyecto, fuera del repo; ningún agente la ve.</p>
            <details class="plugin-help">
              <summary>¿Cómo consigo la clave?</summary>
              <ol>
                <li>
                  Entra en{' '}
                  <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">
                    aistudio.google.com/apikey
                  </a>{' '}
                  con tu cuenta de Google y pulsa <em>Crear clave de API</em> (Create API key), en un proyecto nuevo o en uno tuyo.
                </li>
                <li>
                  Activa la facturación de ese proyecto (<em>Configurar facturación</em>, Set up billing): las imágenes no tienen nivel gratuito, y sin facturación Google las rechaza. Pon un límite de gasto en Google si quieres un tope además del de aquí.
                </li>
                <li>Copia la clave, pégala aquí y pulsa Conectar. Foreman la comprueba con Google.</li>
                <li>
                  <strong>Nunca</strong> la pegues en el Chat ni en un ticket: solo aquí.
                </li>
              </ol>
            </details>
            <input type="password" autocomplete="off" placeholder="Clave de la API de Gemini" value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
            <button class="primary" disabled={busy || !key.trim()}>
              Conectar
            </button>
          </form>
        )}
      </div>

      {v.images.length > 0 && (
        <div class="plugin-block">
          <h4>Últimas imágenes</h4>
          <ul class="gemini-images">
            {v.images.map((img) => (
              <li key={img.id} title={img.prompt}>
                {img.ok && img.path ? (
                  <a href={url(`/api/gemini/images/${img.id}`)} target="_blank" rel="noopener">
                    <img src={url(`/api/gemini/images/${img.id}`)} alt={img.prompt.slice(0, 80)} loading="lazy" />
                  </a>
                ) : (
                  <span class="gemini-failed">✕</span>
                )}
                <span class="meta">
                  {img.ok ? img.path : img.error} · {img.agent ? <Chip id={img.agent} /> : null} {ago(img.at)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  );
}

/** What changes between the plugins that only need a key (Freesound, Jamendo). */
const KEY_PLUGINS = {
  freesound: {
    name: 'Freesound',
    about:
      'Los agentes que elijas pueden buscar sonidos en Freesound (ambientes, efectos) y guardarlos en el proyecto, solo con licencias libres: CC0 por defecto, y CC BY cuando el agente lo pide sabiendo que hay que citar al autor en el post. Al lado de cada sonido queda un .json con su autor, su licencia y el crédito. Guarda la previsualización (MP3 u OGG), no el original.',
    who: 'Agentes que pueden buscar sonidos',
    nc: 'sonidos CC BY-NC',
    off: '¿Quitar Freesound del proyecto? Los agentes dejarán de poder buscar sonidos.',
    placeholder: 'Clave de la API de Freesound',
    note: 'Se guarda en los secretos de este proyecto, fuera del repo; ningún agente la ve. Es gratis.',
    help: (
      <ol>
        <li>Crea una cuenta en freesound.org (o entra con la tuya).</li>
        <li>
          Ve a{' '}
          <a href="https://freesound.org/apiv2/apply" target="_blank" rel="noopener noreferrer">
            freesound.org/apiv2/apply
          </a>
          , rellena el nombre y la descripción (por ejemplo, «Foreman, sonidos para vídeos») y pulsa <em>Request new access credentials</em>.
        </li>
        <li>
          En la lista que sale, copia la columna <em>Client secret/Api key</em> (no el <em>Client id</em>), pégala aquí y pulsa Conectar. Foreman la comprueba con Freesound.
        </li>
        <li>
          <strong>Nunca</strong> la pegues en el Chat ni en un ticket: solo aquí.
        </li>
      </ol>
    ),
  },
  jamendo: {
    name: 'Jamendo',
    about:
      'Los agentes que elijas pueden buscar música en Jamendo (por texto, etiquetas, ritmo, instrumental o con voz) y guardarla en el proyecto, solo con licencias que se pueden usar en un vídeo: CC BY por defecto, y CC BY-SA cuando el agente lo pide. Toda pide cita: al lado de cada canción queda un .json con su crédito, que va en el texto del post. La API de Jamendo es gratis solo para uso no comercial (sin anuncios, sin cobrar, sin promocionar un negocio).',
    who: 'Agentes que pueden buscar música',
    nc: 'canciones CC BY-NC y CC BY-NC-SA',
    off: '¿Quitar Jamendo del proyecto? Los agentes dejarán de poder buscar música.',
    placeholder: 'Client id de Jamendo',
    note: 'Se guarda en los secretos de este proyecto, fuera del repo; ningún agente lo ve. Es gratis para uso no comercial.',
    help: (
      <ol>
        <li>
          Entra en{' '}
          <a href="https://devportal.jamendo.com" target="_blank" rel="noopener noreferrer">
            devportal.jamendo.com
          </a>{' '}
          con tu cuenta de Jamendo (o crea una).
        </li>
        <li>Crea una aplicación (por ejemplo, «Foreman, música para vídeos»), sin fines comerciales.</li>
        <li>Copia su <em>Client ID</em> (no el <em>Client secret</em>), pégalo aquí y pulsa Conectar. Foreman lo comprueba con Jamendo.</li>
        <li>
          <strong>Nunca</strong> lo pegues en el Chat ni en un ticket: solo aquí.
        </li>
      </ol>
    ),
  },
} as const;

function KeyPluginSettings(props: { plugin: keyof typeof KEY_PLUGINS; state: State; view: KeyView; editable: boolean; reload: () => void }) {
  const v = props.view;
  const k = KEY_PLUGINS[props.plugin];
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<string[]>(v.on ? v.agents : props.state.planners);
  const [key, setKey] = useState('');
  const [nc, setNc] = useState(v.nonCommercial);
  useEffect(() => setAgents(v.on ? v.agents : props.state.planners), [v.on, v.agents.join(',')]);
  useEffect(() => setNc(v.nonCommercial), [v.nonCommercial]);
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
  const save = (on: boolean) => run(() => api(`/api/plugins/${props.plugin}`, { on, agents, nonCommercial: nc }));
  const dirty = v.on && (agents.join(',') !== v.agents.join(',') || nc !== v.nonCommercial);
  const crew = props.state.agents.filter((a) => !a.machine);
  return (
    <div class="plugin">
      <div class="plugin-head">
        <span class={`plugin-on ${v.on ? 'yes' : ''}`}>{v.on ? 'Activado' : 'Sin activar'}</span>
      </div>
      <p class="meta">{k.about}</p>
      {!props.editable && <p class="meta">Este proyecto usa agent-bus.json, de antes de Foreman: el plugin se activa a mano en ese fichero.</p>}

      <div class="plugin-block">
        <fieldset class="plugin-agents" disabled={!props.editable}>
          <legend>{k.who}</legend>
          {crew.map((a) => (
            <label key={a.id} class="check">
              <input type="checkbox" checked={agents.includes(a.id)} onChange={(e) => setAgents((e.target as HTMLInputElement).checked ? [...agents, a.id] : agents.filter((x) => x !== a.id))} />
              <Chip id={a.id} />
            </label>
          ))}
        </fieldset>
        <fieldset class="plugin-agents plugin-nc" disabled={!props.editable}>
          <legend>Licencias no comerciales</legend>
          <label class="check">
            <input type="checkbox" checked={nc} onChange={(e) => setNc((e.target as HTMLInputElement).checked)} />
            Este proyecto es no comercial: los agentes pueden pedir {k.nc}
          </label>
          <p class="meta">
            Solo si el proyecto no gana dinero ni promociona un negocio. Aun así, el agente tiene que pedirlas en cada búsqueda. Lo que se descargue así queda marcado en su .json (nonCommercial): si algún día el proyecto gana dinero, esos vídeos tendrían que quitarse o cambiar de música. Las sin obras derivadas no se pueden usar nunca.
          </p>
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
              <button disabled={busy} onClick={() => confirm(k.off) && save(false)}>
                Desactivar
              </button>
            )}
          </div>
        )}
      </div>

      <div class="plugin-block">
        <h4>La clave</h4>
        {v.connection?.off ? (
          <Disconnected
            text={<>Desconectada desde {ago(v.connection.off)}. La clave (termina en <code>{v.connection.hint}</code>) sigue guardada en este ordenador, pero los agentes no pueden usar {k.name}.</>}
            busy={busy}
            reconnect={() => run(() => api(`/api/${props.plugin}/reconnect`, {}))}
            forget={() => confirm(`¿Borrar la clave de ${k.name} de este ordenador? Para volver a conectarla tendrás que pegarla.`) && run(() => api(`/api/${props.plugin}/forget`, {}))}
            forgetLabel="Borrar la clave"
          />
        ) : v.connection ? (
          <>
            <p>
              Puesta {ago(v.connection.connectedAt)} (termina en <code>{v.connection.hint}</code>).{v.month !== undefined && v.limit ? ` Este mes van ${v.month} de ${v.limit} peticiones.` : ''}
            </p>
            {v.connection.error && <p class="error">{v.connection.error}</p>}
            <button class="link" disabled={busy} onClick={() => confirm(`¿Desconectar ${k.name}? Los agentes dejan de poder usarlo. La clave se queda guardada: la vuelves a conectar con un clic.`) && run(() => api(`/api/${props.plugin}/disconnect`, {}))}>
              Desconectar
            </button>
          </>
        ) : (
          <form
            class="plugin-form"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => api(`/api/${props.plugin}/connect`, { apiKey: key })).then(() => setKey(''));
            }}
          >
            <p class="meta">{k.note}</p>
            <details class="plugin-help">
              <summary>¿Cómo consigo la clave?</summary>
              {k.help}
            </details>
            <input type="password" autocomplete="off" placeholder={k.placeholder} value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
            <button class="primary" disabled={busy || !key.trim()}>
              Conectar
            </button>
          </form>
        )}
      </div>
      {error && <p class="error">{error}</p>}
    </div>
  );
}
