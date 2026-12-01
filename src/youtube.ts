import type { Bus } from './bus.ts';
import { fromEnv, type Config } from './config.ts';
import type { PluginSettings } from './plugins.ts';
import { finders, pause, StudioError, type StudioBrowser } from './studio.ts';
import { norm, videoLimits, videoNote, videoTools, VideoPublisher, type PostStats, type VideoDriver } from './video.ts';

/**
 * The YouTube plugin (specs/plugins.md): Shorts, published from YouTube Studio with Chrome and the
 * person's own session, as the common video plugin (video.ts) drives it. YouTube's API would leave
 * every video private until Google audits the app, so, like TikTok, it publishes as she would. A
 * vertical video of up to three minutes is a Short; a longer one goes out as an ordinary video.
 *
 * YouTube Studio is built of its own elements (ytcp-…, tp-yt-paper-…), some of them with their
 * own shadow trees: the finders look through those too (`deep`), by the names YouTube gives its
 * controls and by what a person reads, in Spanish or English.
 */

/** YouTube Studio. FOREMAN_YOUTUBE_URL points it at a test server (which also has its login page). */
export const youtubeBase = () => (fromEnv('YOUTUBE_URL') ?? 'https://studio.youtube.com').replace(/\/$/, '');
const loginUrl = () =>
  fromEnv('YOUTUBE_URL') ? `${youtubeBase()}/login` : 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fstudio.youtube.com%2F';

/** YouTube itself (a channel's public page, by its @handle). FOREMAN_YOUTUBE_WEB_URL points it at a test server. */
export const youtubeWeb = () => (fromEnv('YOUTUBE_WEB_URL') ?? 'https://www.youtube.com').replace(/\/$/, '');

export const YT = { title: 100, description: 5000, videoBytes: 2 * 1024 * 1024 * 1024, seconds: 180 };

const angle = (what: string) => (s: string) => (/[<>]/.test(s) ? `«${what}» no puede llevar < ni >: YouTube no los acepta` : null);

export const YOUTUBE_FINDERS = finders(`
    loggedOut: () => /accounts\\.google\\.com/.test(location.hostname) || location.pathname.startsWith('/login'),
    channel: () => (location.pathname.match(/\\/channel\\/([^/]+)/) || [])[1] || null,
    titleBox: () => deep('#title-textarea #textbox, #title-textarea [contenteditable="true"]').filter(visible)[0]
      || deep('[contenteditable="true"]').filter(visible).find((el) => /t[ií]tulo|^title|add a title/i.test(el.getAttribute('aria-label') || '')) || null,
    descBox: () => deep('#description-textarea #textbox, #description-textarea [contenteditable="true"]').filter(visible)[0]
      || deep('[contenteditable="true"]').filter(visible).find((el) => /descripci[oó]n|description|cu[eé]ntales|tell viewers/i.test(el.getAttribute('aria-label') || '')) || null,
    checked: (el) => !!el && (el.getAttribute('aria-checked') === 'true' || el.hasAttribute('checked') || el.checked === true),
    notForKids: () => deep('[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]').filter(visible)[0]
      || deep('[role=radio], tp-yt-paper-radio-button').filter(visible).find((r) => /no,? (no )?(es|est[aá]) (contenido )?(creado |dirigido |hecho )?para (ni[nñ]os|el p[uú]blico infantil)|not made for kids/i.test(text(r))) || null,
    publicRadio: () => deep('[name="PUBLIC"]').filter(visible)[0]
      || deep('[role=radio], tp-yt-paper-radio-button').filter(visible).find((r) => /^(p[uú]blico|public)\\b/i.test(text(r))) || null,
    next: () => deep('#next-button').filter(visible)[0] || deep('button, ytcp-button').filter(visible).find((b) => /^(siguiente|next)$/i.test(text(b))) || null,
    publishButton: () => deep('#done-button').filter(visible)[0] || deep('button, ytcp-button').filter(visible).find((b) => /^(publicar|publish)$/i.test(text(b))) || null,
    uploading: () => /(subiendo|uploading|cargando)[^\\n]{0,15}\\d{1,3}\\s?%/i.test(F.body()),
    uploadFailed: () => /error al subir|upload failed|no se ha podido subir|procesamiento abandonado|processing abandoned|l[ií]mite (diario )?de subidas|daily upload limit/i.test(F.body()),
    // Out: the dialog with its link, or the one that says it's still processing (it goes public when it finishes), with only «Cerrar».
    done: () => deep('ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog').some(visible) || /v[ií]deo publicado|video published|short publicado|short published/i.test(F.body())
      || deep('ytcp-dialog, tp-yt-paper-dialog, [role=dialog]').filter(visible).some((d) => (d.querySelector('#dialog-title, h1, h2') ? /^\\s*(video processing|procesando (el )?v[ií]deo|v[ií]deo en proceso|se est[aá] procesando|tu v[ií]deo se est[aá] procesando)/i.test(text(d.querySelector('#dialog-title, h1, h2'))) : false)),
    videoLink: () => { const a = deep('a[href]').filter(visible).find((x) => /youtu\\.be\\/|youtube\\.com\\/shorts\\/|watch\\?v=/.test(x.href)); return a ? a.href : null; },
    captcha: () => deep('iframe[src*="recaptcha"], #captcha-form').some(visible),
    suggestions: () => deep('tp-yt-paper-listbox, ytcp-text-menu, [role=listbox]').some(visible),
    // The thumbnail, when Studio offers to upload one (not to every Short): its image input, and what it says if it refuses it.
    thumbInput: () => deep('input[type=file]').find((i) => i.id === 'file-loader' || (/image|png|jpe?g/i.test(i.accept || '') && !/video/i.test(i.accept || ''))) || null,
    thumbRefused: () => /verifica (tu cuenta|tu canal|el n[uú]mero)|verify (your account|your channel|your phone)|no se ha podido subir la miniatura|couldn.t upload (the )?thumbnail|miniatura (es )?demasiado grande|thumbnail is too (large|big)/i.test(F.body()),
    enabledEl: (el) => !!el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.hasAttribute('disabled'),
    // A video's watch page: its views (exact, from the player's data), its likes (the like button's label) and comments (their header, once loaded).
    videoStats: () => {
      const pr = window.ytInitialPlayerResponse;
      const vd = pr && pr.videoDetails;
      if (!vd) return null;
      const lb = deep('like-button-view-model button, #segmented-like-button button, ytd-toggle-button-renderer#like button, #like-button button').filter(visible)[0];
      let likes = null;
      if (lb) { const m = (lb.getAttribute('aria-label') || '').match(/\\d[\\d.,\\s]*\\s*(k|mil|m)?\\b/i); likes = F.count(m ? m[0] : text(lb)); }
      const ch = deep('ytd-comments-header-renderer #count, ytd-comments-header-renderer h2').filter(visible)[0];
      const mf = pr.microformat && pr.microformat.playerMicroformatRenderer;
      return { counts: { views: vd.viewCount != null ? Number(vd.viewCount) : null, likes, comments: ch ? F.count(text(ch)) : null },
        author: vd.author || null, title: vd.title || null, published: (mf && (mf.publishDate || mf.uploadDate)) || null };
    },
    commentsShown: () => deep('ytd-comments-header-renderer #count, ytd-comments-header-renderer h2').some(visible),
    notFound: () => { const pr = window.ytInitialPlayerResponse; const st = pr && pr.playabilityStatus && pr.playabilityStatus.status; return !!st && st !== 'OK' && !(pr.videoDetails); },
`);

const LOST = 'la sesión de YouTube se ha cerrado: vuelve a iniciarla en Configuración → Plugins → YouTube';

/**
 * Opens a page of the project's channel by its address (/channel/<id>/…) and checks that YouTube
 * Studio stayed on it: an account may have several channels, and Studio opens the last one used
 * unless the address says which. If it ends on another, it tries the address once more; then it
 * stops, without touching anything, saying which channel it got.
 */
export async function openChannel(b: StudioBrowser, ch: string, path: string): Promise<void> {
  let got: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    await b.goto(`${youtubeBase()}/channel/${ch}${path}`);
    await pause(2500, 4500);
    await b.until('F.channel() || F.loggedOut()', 30_000);
    if (await b.eval<boolean>('F.loggedOut()').catch(() => false)) throw new StudioError(LOST);
    // Studio may still move to another channel just after loading: what counts is where it stays.
    await pause(1500, 2500);
    got = await b.eval<string | null>('F.channel()').catch(() => null);
    if (got === ch) return;
  }
  throw new StudioError(
    `YouTube Studio ha abierto ${got ? `el canal ${got}` : 'otra página'} y no el del proyecto (${ch}), así que no sigo: comprueba en Configuración → Plugins → YouTube que el canal es el bueno y que la cuenta con la que iniciaste sesión lo gestiona`,
  );
}

/** Handles already turned into their channel id, while Foreman runs (a handle's channel doesn't change). */
const handles = new Map<string, string>();

/**
 * The project's channel id: as it is set (UC…), or from its @handle, read from the channel's page
 * on YouTube (its canonical address, /channel/UC…), in the same Chrome and session.
 */
export async function channelId(b: StudioBrowser, channel: string): Promise<string> {
  if (channel.startsWith('UC')) return channel;
  const known = handles.get(channel);
  if (known) return known;
  await b.goto(`${youtubeWeb()}/${channel}`);
  await pause(2000, 4000);
  await b.until('document.querySelector(\'link[rel="canonical"][href*="/channel/UC"], meta[itemprop="identifier"][content^="UC"]\')', 30_000);
  const id = await b
    .eval<string | null>(
      `(() => {
        const link = document.querySelector('link[rel="canonical"][href*="/channel/UC"]');
        const m = link && link.href.match(/\\/channel\\/(UC[\\w-]{22})/);
        if (m) return m[1];
        const meta = document.querySelector('meta[itemprop="identifier"][content^="UC"]');
        return meta ? meta.getAttribute('content') : null;
      })()`,
    )
    .catch(() => null);
  if (!id || !/^UC[\w-]{22}$/.test(id)) throw new StudioError(`no encuentro el canal ${channel} en YouTube: comprueba el @nombre en Configuración → Plugins → YouTube`);
  handles.set(channel, id);
  return id;
}

/** Whether YouTube Studio is still on the project's channel (checked again before uploading and before publishing). */
const onChannel = async (b: StudioBrowser, ch: string) => (await b.eval<string | null>('F.channel()').catch(() => null)) === ch;

/**
 * Whether a video with this title is already on the project's channel (Shorts, then the rest of
 * the videos), as YouTube Studio lists it: a draft left by an attempt that never published doesn't
 * count. Opening the wrong channel stops it, with why: it never says «not there» about another channel.
 */
async function findPosted(b: StudioBrowser, fields: Record<string, string>, s: PluginSettings): Promise<{ url: string | null } | null | 'unknown'> {
  if (!s.channel) return 'unknown';
  const ch = await channelId(b, s.channel);
  for (const tab of ['short', 'upload']) {
    await openChannel(b, ch, `/videos/${tab}`);
    try {
      if (!(await b.until('F.loggedOut() || F.deep("#video-title").length > 0 || /no hay contenido|no content available|sube un v[ií]deo|upload videos/i.test(F.body())', 30_000))) return 'unknown';
      if (await b.eval<boolean>('F.loggedOut()')) return 'unknown';
      const hit = await b.eval<{ url: string | null } | null>(`(() => {
        const want = ${JSON.stringify(norm(fields.video_title))};
        const n = (s) => (s || '').replace(/[\\u200b-\\u200d\\ufeff]/g, '').replace(/\\s+/g, ' ').trim();
        for (const a of F.deep('#video-title')) {
          if (n(a.innerText || a.textContent) !== want) continue;
          let row = a;
          for (let i = 0; i < 10 && row && !/^ytcp-video-row$/i.test(row.tagName); i++) row = row.parentElement || row.getRootNode().host;
          const what = n((row || a.parentElement).innerText);
          if (/borrador|draft/i.test(what)) continue;
          const id = ((a.getAttribute('href') || '').match(/\\/video\\/([^/]+)/) || [])[1];
          return { url: id ? 'https://youtube.com/shorts/' + id : null };
        }
        return null;
      })()`);
      if (hit) return hit;
    } catch {
      return 'unknown';
    }
  }
  return null;
}

/** Writes in one of YouTube's text boxes, after clearing what it put there (the file's name), and checks it stayed as written. */
async function write(b: StudioBrowser, box: string, value: string): Promise<string | null> {
  // The page moves while the video uploads (the progress grows above): a click may land beside the box.
  if (!(await b.focus(box))) return '';
  await pause(300, 700);
  await b.key('a', process.platform === 'darwin' ? 4 : 2);
  await b.key('Backspace');
  await pause(400, 900);
  await b.type(value);
  const typed = await b.eval<string>(`(${box} && (${box}.innerText || ${box}.textContent)) || ""`);
  return norm(typed) === norm(value) ? null : norm(typed);
}

/** A YouTube video's watch page, from any address of it (a Short, watch?v=, youtu.be, or Studio's /video/<id>/edit); null if it isn't one. */
export function youtubePostUrl(url: string): string | null {
  const u = url.trim();
  if (!/youtu\.?be|youtube|^\/|^https?:\/\/(127\.0\.0\.1|localhost)/i.test(u)) return null;
  const m = u.match(/(?:youtu\.be\/|\/shorts\/|[?&]v=|\/video\/)([\w-]+)/);
  return m ? `${youtubeWeb()}/watch?v=${m[1]}` : null;
}

/** A video's numbers, from its watch page: views, likes and comments. */
async function youtubeStats(b: StudioBrowser, url: string): Promise<PostStats> {
  await b.goto(url);
  await pause(2000, 3500);
  if (!(await b.until('F.videoStats() || F.notFound()', 30_000))) throw new StudioError('su página no ha enseñado las cifras: puede que YouTube haya cambiado la página');
  if (!(await b.eval<PostStats | null>('F.videoStats()'))) throw new StudioError('YouTube dice que ese vídeo no está disponible');
  // The comments load further down, when they come into view.
  for (let i = 0; i < 4 && !(await b.eval<boolean>('F.commentsShown()')); i++) {
    await b.eval('(window.scrollBy(0, 700), true)');
    await b.until('F.commentsShown()', 3_000);
  }
  await pause(500, 1000);
  return (await b.eval<PostStats>('F.videoStats()'))!;
}

export const YOUTUBE: VideoDriver = {
  id: 'youtube',
  name: 'YouTube',
  video: {
    maxBytes: YT.videoBytes,
    kinds: ['mp4', 'mov', 'webm'],
    maxSeconds: YT.seconds,
    spec: 'MP4 (mejor), MOV o WebM, vertical 9:16 (1080×1920) o cuadrado, de hasta 3 minutos (si dura más, no sería un Short) y hasta 2 GB.',
  },
  fields: [
    { key: 'video_title', label: 'Título', describe: 'El título del Short en YouTube, en una línea (se ve debajo del vídeo y en las búsquedas).', max: YT.title, required: true, oneLine: true, check: angle('video_title') },
    { key: 'description', label: 'Descripción', describe: 'La descripción, con los hashtags si quieres (los tres primeros salen sobre el título).', max: YT.description, required: false, check: angle('description') },
  ],
  matchField: 'video_title',
  finders: YOUTUBE_FINDERS,
  loginUrl,
  homeUrl: () => `${youtubeBase()}/`,
  session: { url: () => youtubeBase(), cookies: ['LOGIN_INFO', '__Secure-3PSID', 'SID'] },
  loginHelp:
    'Se abre Chrome con un perfil solo para este proyecto, en la página de Google. Entras con la cuenta que gestiona el canal, una vez; Foreman nunca ve tu contraseña. El canal en el que publica es el que pongas arriba: lo abre siempre por su dirección y comprueba que es ese antes de subir nada.',
  findPosted,
  notReady: (s) =>
    s?.channel ? null : 'falta decir cuál es el canal de YouTube del proyecto (Configuración → Plugins → YouTube): una cuenta puede tener varios, y sin él Foreman no sabe en cuál publicar',
  async compose(b, { file, cover, coverNote, fields, settings, stage, stop }) {
    stage('Abriendo el canal del proyecto');
    let ch = '';
    try {
      ch = await channelId(b, settings.channel!);
      await openChannel(b, ch, '/videos/upload?d=ud');
    } catch (e) {
      return void (await stop((e as Error).message));
    }
    const wrong = `YouTube Studio ha cambiado de canal (ya no está en ${settings.channel}, el del proyecto), así que no lo publico`;
    stage('Subiendo el vídeo');
    await pause(1000, 2500);
    if (await b.eval<boolean>('F.loggedOut()')) return void (await stop(LOST));
    if (!(await b.until('F.fileInput()', 30_000))) return void (await stop('no encuentro dónde subir el vídeo en YouTube Studio: puede que hayan cambiado la página'));
    // The last look before anything goes up to YouTube: it is the project's channel.
    if (!(await onChannel(b, ch))) return void (await stop(wrong));
    await b.setFile(file);
    if (!(await b.until('F.uploadFailed() || F.titleBox()', 5 * 60_000))) return void (await stop('YouTube no abre los detalles del vídeo después de elegirlo'));
    if (await b.eval<boolean>('F.uploadFailed()')) return void (await stop('YouTube dice que no ha podido subir el vídeo (o que se ha llegado al límite de subidas del día)'));
    await pause(1500, 3000);

    stage('Escribiendo el título y la descripción');
    const title = await write(b, 'F.titleBox()', fields.video_title);
    if (title !== null) return void (await stop(`el título no ha quedado igual que el aprobado (ha quedado: «${title.slice(0, 120)}»), así que no lo publico`));
    await pause(800, 1500);
    if (fields.description) {
      if (!(await b.eval<boolean>('!!F.descBox()'))) return void (await stop('no encuentro dónde escribir la descripción'));
      const desc = await write(b, 'F.descBox()', fields.description);
      if (desc !== null) return void (await stop(`la descripción no ha quedado igual que la aprobada (ha quedado: «${desc.slice(0, 120)}…»), así que no lo publico`));
    }

    if (cover) {
      stage('Poniendo la miniatura');
      if (!(await b.eval<boolean>('!!F.thumbInput()'))) coverNote('YouTube Studio no ofrece subir una miniatura a este Short desde el ordenador: sale con el fotograma que elige YouTube');
      else {
        await b.setFile(cover, 'F.thumbInput()');
        await pause(3000, 5000);
        if (await b.eval<boolean>('F.thumbRefused()')) coverNote('YouTube no ha aceptado la miniatura (las personalizadas piden tener el canal verificado con un teléfono)');
      }
    }

    stage('Diciendo que no es contenido para niños');
    if (!(await b.click('F.notForKids()'))) return void (await stop('no encuentro la opción «No, no es contenido creado para niños»'));
    await pause(600, 1200);
    if (!(await b.eval<boolean>('F.checked(F.notForKids())'))) return void (await stop('no he podido marcar que no es contenido para niños'));

    stage('Pasando a la visibilidad');
    for (let i = 0; i < 4 && !(await b.eval<boolean>('!!F.publicRadio()')); i++) {
      if (!(await b.until('F.enabledEl(F.next())', 60_000))) return void (await stop('el botón «Siguiente» no se activa'));
      await b.click('F.next()');
      await pause(1500, 3000);
    }
    stage('Poniéndolo público');
    if (!(await b.click('F.publicRadio()'))) return void (await stop('no encuentro la opción «Público»'));
    await pause(600, 1200);
    if (!(await b.eval<boolean>('F.checked(F.publicRadio())'))) return void (await stop('no he podido ponerlo en «Público»'));

    stage('Esperando a que termine de subirse');
    if (!(await b.until('F.uploadFailed() || !F.uploading()', videoLimits.uploadMs))) return void (await stop('el vídeo no ha terminado de subirse en 15 minutos'));
    if (await b.eval<boolean>('F.uploadFailed()')) return void (await stop('YouTube dice que no ha podido subir el vídeo'));
    if (!(await b.until('F.enabledEl(F.publishButton())', 5 * 60_000))) return void (await stop('el botón «Publicar» no se activa'));
    if (!(await onChannel(b, ch))) return void (await stop(wrong));
  },
  submit: (b) => b.click('F.publishButton()'),
  postedUrl: (b) => b.eval<string | null>('F.videoLink()'),
  cover: {
    can: 'maybe',
    note: 'YouTube la pone si YouTube Studio lo deja: a muchos Shorts, desde el ordenador, no les ofrece miniatura, y entonces sale con el fotograma que elige YouTube',
  },  stats: { postUrl: youtubePostUrl, read: youtubeStats },
};

export const youtubeTools = (bus: Bus, s: PluginSettings, agent: string, ticketId: number | null, chatMessageId: number | null = null) => videoTools(bus, YOUTUBE, s, agent, ticketId, chatMessageId);
export const youtubeNote = (config: Config, agent: string) => videoNote(config, YOUTUBE, agent);

export class YouTubePublisher extends VideoPublisher {
  constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void) {
    super(bus, YOUTUBE, settings, changed);
  }
}
