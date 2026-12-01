import type { Bus } from './bus.ts';
import { fromEnv, type Config } from './config.ts';
import type { PluginSettings } from './plugins.ts';
import { finders, pause, StudioError, type StudioBrowser } from './studio.ts';
import { norm, videoLimits, videoNote, videoTools, VideoPublisher, type PostStats, type VideoDriver } from './video.ts';

/**
 * The X (Twitter) plugin (specs/plugins.md): a post with a video, published from x.com with Chrome
 * and the person's own session, as the common video plugin (video.ts) drives it. Like TikTok and
 * YouTube, it publishes as she would. The page is found by its data-testid (X's own names for its
 * controls, the steadiest thing about it) and by what a person reads, in Spanish or English.
 */

/** X. FOREMAN_X_URL points it at a test server (which also has its login page). */
export const xBase = () => (fromEnv('X_URL') ?? 'https://x.com').replace(/\/$/, '');
const loginUrl = () => (fromEnv('X_URL') ? `${xBase()}/login` : `${xBase()}/i/flow/login`);

export const XT = { text: 280, videoBytes: 512 * 1024 * 1024, seconds: 140 };

/**
 * How X counts a post's length: a link is 23 whatever it is; an emoji, and anything outside the
 * Latin, Greek, Cyrillic and similar ranges (CJK, for one), 2; the rest, 1.
 */
export function xLength(s: string): number {
  let n = 0;
  const rest = s.replace(/https?:\/\/\S+/g, () => ((n += 23), ''));
  for (const { segment: g } of new Intl.Segmenter('es', { granularity: 'grapheme' }).segment(rest)) {
    if (/\p{Extended_Pictographic}/u.test(g)) {
      n += 2;
      continue;
    }
    for (const ch of g) {
      const cp = ch.codePointAt(0)!;
      n += cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247) ? 1 : 2;
    }
  }
  return n;
}

export const X_FINDERS = finders(`
    loggedOut: () => /^\\/(i\\/flow\\/)?login/.test(location.pathname) || all('[data-testid="loginButton"]').some(visible),
    profile: () => { const a = all('a[data-testid="AppTabBar_Profile_Link"]')[0]; return a ? a.getAttribute('href') : null; },
    // A profile's page: how many posts its header says («0 posts», «12 publicaciones»), and whether it is an empty one.
    postCount: () => { const m = F.body().match(/(?:^|\\n)\\s*([\\d.,]+\\s*[KkMm]?)\\s+(?:posts?|publicaci[oó]n(?:es)?|tweets?)\\s*(?:\\n|$)/i); return m ? m[1].trim() : null; },
    emptyProfile: () => /a[uú]n no has publicado|hasn.t posted|no ha publicado|let.s get you set up|vamos a (configurar|prepararte)|no hay posts|no posts yet/i.test(F.body()),
    posts: () => all('article[data-testid="tweet"]').length,
    editor: () => all('[data-testid="tweetTextarea_0"]').filter(visible)[0] || all('[role="textbox"][contenteditable="true"]').filter(visible)[0] || null,
    fileInput: () => all('input[data-testid="fileInput"]')[0] || all('input[type=file]')[0] || null,
    attached: () => all('[data-testid="attachments"]').some(visible),
    uploading: () => /(subiendo|uploading|procesando|processing)[^\\n]{0,20}(\\d{1,3}\\s?%|\\.\\.\\.|…)/i.test(text(document.querySelector('[role="dialog"]') || document.body)),
    uploadFailed: () => /no se pudo subir|no se ha podido subir|upload failed|el v[ií]deo es demasiado largo|video is too long|formato (de archivo )?no (es )?compatible|unsupported|algo sali[oó] mal|something went wrong/i.test(F.body()),
    postButton: () => all('[data-testid="tweetButton"]').filter(visible)[0] || all('[data-testid="tweetButtonInline"]').filter(visible)[0] || null,
    toast: () => all('[data-testid="toast"]').filter(visible)[0] || null,
    done: () => /(tu (post|tweet)|your (post|tweet))[^\\n]{0,40}(se ha enviado|se envi[oó]|enviado|was sent|sent)|post enviado|post sent/i.test(F.toast() ? text(F.toast()) : '')
      || (!location.pathname.startsWith('/compose') && !F.editor() && !!all('[data-testid="toast"] a[href*="/status/"]').length),
    postedLink: () => { const a = all('[data-testid="toast"] a[href*="/status/"]')[0]; return a ? a.href : null; },
    captcha: () => all('iframe[src*="arkoselabs"], iframe[src*="captcha"], #arkose_iframe').some(visible)
      || /verifica que eres (un )?humano|prove you.?re human|authenticate your account|autentica tu cuenta/i.test(F.body()),
    suggestions: () => all('[data-testid^="typeaheadDropdown"], [role="listbox"]').some(visible),
    enabledEl: (el) => !!el && !el.disabled && el.getAttribute('aria-disabled') !== 'true',
    // A post's page: its numbers, from the label of its row of buttons («3 respuestas, 2 reposts, 10 Me gusta, 1 elemento guardado, 456 reproducciones»), or from each button.
    postStats: (id) => {
      const arts = all('article[data-testid="tweet"]');
      const art = arts.find((a) => a.querySelector('a[href*="/status/' + id + '"]')) || arts[0];
      if (!art) return null;
      const g = art.querySelector('[role="group"][aria-label]');
      const label = g ? g.getAttribute('aria-label') : '';
      const WORDS = {
        replies: /(\\d[\\d.,\\s]*(?:\\s?(?:k|mil|m|mill\\.?))?)\\s+(?:respuestas?|replies|reply)/i,
        reposts: /(\\d[\\d.,\\s]*(?:\\s?(?:k|mil|m|mill\\.?))?)\\s+(?:reposts?|retweets?|republicaciones?|retuits?)/i,
        likes: /(\\d[\\d.,\\s]*(?:\\s?(?:k|mil|m|mill\\.?))?)\\s+(?:me gusta|likes?)/i,
        bookmarks: /(\\d[\\d.,\\s]*(?:\\s?(?:k|mil|m|mill\\.?))?)\\s+(?:elementos? guardados?|guardados?|bookmarks?)/i,
        views: /(\\d[\\d.,\\s]*(?:\\s?(?:k|mil|m|mill\\.?))?)\\s+(?:reproducciones|visualizaciones|vistas|views)/i,
      };
      const BUTTON = { replies: ['reply'], reposts: ['retweet', 'unretweet'], likes: ['like', 'unlike'], bookmarks: ['bookmark', 'removeBookmark'] };
      const counts = {};
      for (const k of Object.keys(WORDS)) {
        const m = label.match(WORDS[k]);
        if (m) { counts[k] = F.count(m[1]); continue; }
        // Not in the label: its button's number (a button without one is a zero).
        const b = (BUTTON[k] || []).map((t) => art.querySelector('[data-testid="' + t + '"]')).find(Boolean);
        if (b) counts[k] = F.count(text(b)) ?? 0;
        else if (k === 'views') { const a = art.querySelector('a[href$="/analytics"]'); counts[k] = a ? F.count(a.getAttribute('aria-label') || text(a)) : null; }
        else counts[k] = null;
      }
      const who = art.querySelector('[data-testid="User-Name"] a[href^="/"]');
      const time = art.querySelector('time');
      const t = art.querySelector('[data-testid="tweetText"]');
      return { counts, author: who ? who.getAttribute('href').slice(1) : null, published: time ? time.getAttribute('datetime') : null, title: t ? text(t) : null };
    },
    notFound: () => /esta publicaci[oó]n no existe|this post (doesn.t exist|is unavailable)|esta p[aá]gina no existe|this page doesn.t exist|esta cuenta no existe|this account doesn.t exist/i.test(F.body()),
    // Whether «Post» can be clicked: 'none' if it isn't there, 'covered' if something is over it (the suggestions, or the layer under them).
    postState: () => {
      const el = F.postButton();
      if (!el) return 'none';
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return [[0.5, 0.5], [0.35, 0.4], [0.65, 0.6]].some(([fx, fy]) => { const h = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return !!h && (h === el || el.contains(h)); }) ? 'clear' : 'covered';
    },
    // Where a click closes the suggestions without picking anything: the transparent layer x.com puts
    // over the page while they are open, or a blank spot of the post. Never a suggestion, the text,
    // a button or a link. «Post»'s own spot first: that's where the person's first click went.
    emptySpot: () => {
      const lists = all('[data-testid^="typeaheadDropdown"], [role="listbox"]').filter(visible);
      const layer = (h) => { const r = h.getBoundingClientRect(); return r.width >= innerWidth * 0.6 && r.height >= innerHeight * 0.6 && !text(h).trim(); };
      const ok = (h) => !!h && !lists.some((l) => l.contains(h)) && (layer(h) || !h.closest('a, button, [role="button"], [role="option"], [role="link"], [role="menuitem"], [role="checkbox"], input, textarea, label, video, [contenteditable="true"], [data-testid="tweetTextarea_0"], [data-testid="attachments"]'));
      const pts = [];
      const btn = F.postButton();
      if (btn) { const r = btn.getBoundingClientRect(); pts.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); }
      const d = all('[role="dialog"]').filter(visible)[0];
      const box = d ? d.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      const ed = F.editor() ? F.editor().getBoundingClientRect() : box;
      const grid = [];
      for (let y = Math.max(box.top, 0) + 8; y < Math.min(box.bottom, innerHeight) - 4; y += 14)
        for (let x = Math.max(box.left, 0) + 8; x < Math.min(box.right, innerWidth) - 4; x += 22) grid.push({ x, y });
      // Nearest to the text first: inside the post, not out on the page behind it.
      grid.sort((a, b) => Math.hypot(a.x - ed.right, a.y - ed.top) - Math.hypot(b.x - ed.right, b.y - ed.top));
      return [...pts, ...grid].find((p) => ok(document.elementFromPoint(p.x, p.y))) || null;
    },
`);

/** Closes the suggestions of # and @ by leaving the text (it picks none and adds nothing): only once the text is written. */
async function closeAtEnd(b: StudioBrowser) {
  if (!(await b.eval<boolean>('F.suggestions()').catch(() => false))) return;
  await b.eval('(document.activeElement && document.activeElement.blur(), true)');
  await pause(400, 800);
}

/**
 * Gets what covers «Post» out of the way: on x.com the suggestions of # and @ stay open when the
 * text loses the cursor, with a transparent layer over the rest of the page that a click only closes
 * them with (so a first click on «Post» does nothing). It clicks where that closes them, picking
 * nothing, and checks the text hasn't changed. It stops if «Post» stays covered or the text changes.
 */
async function clearWay(b: StudioBrowser) {
  await closeAtEnd(b);
  const before = await b.eval<string>('(F.editor() && (F.editor().innerText || F.editor().textContent)) || ""');
  for (let i = 0; i < 4 && (await b.eval<string>('F.postState()')) === 'covered'; i++) {
    const p = await b.eval<{ x: number; y: number } | null>('F.emptySpot()');
    if (!p) break;
    await b.clickAt(p.x, p.y);
    await pause(700, 1200);
  }
  const state = await b.eval<string>('F.postState()');
  if (state === 'covered') throw new StudioError('el botón «Post» está tapado (por las sugerencias de # o @, o por otra cosa) y no consigo quitarlo de en medio');
  if (state === 'none') throw new StudioError('el post se ha cerrado antes de publicarlo');
  const after = await b.eval<string>('(F.editor() && (F.editor().innerText || F.editor().textContent)) || ""');
  if (norm(after) !== norm(before)) throw new StudioError(`el texto ha cambiado al cerrar las sugerencias (ha quedado: «${norm(after).slice(0, 120)}…»), así que no lo publico`);
}

/** The account's handle (its profile path, /handle), from the side bar of the home page. */
async function handle(b: StudioBrowser): Promise<string | null> {
  let h = await b.eval<string | null>('F.profile()').catch(() => null);
  if (h) return h;
  await b.goto(`${xBase()}/home`);
  await b.until('F.profile() || F.loggedOut()', 30_000);
  h = await b.eval<string | null>('F.profile()').catch(() => null);
  return h;
}

/** Whether a post with this text is already on the account (its profile, the latest ones): its address if so. */
async function findPosted(b: StudioBrowser, fields: Record<string, string>): Promise<{ url: string | null } | null | 'unknown'> {
  try {
    const h = await handle(b);
    if (!h) return 'unknown';
    await b.goto(`${xBase()}${h}`);
    await pause(2500, 4500);
    // The list is read when it shows posts, or when the profile says it has none (its header says
    // «0 posts», or X shows what it shows an empty account: «Let's get you set up»…).
    if (!(await b.until('F.loggedOut() || F.posts() > 0 || F.postCount() === "0" || F.emptyProfile()', 30_000))) return 'unknown';
    if (await b.eval<boolean>('F.loggedOut()')) return 'unknown';
    // An account with posts whose list is still loading: it waits for them, never calls it «not there» early.
    if ((await b.eval<number>('F.posts()')) === 0 && (await b.eval<string | null>('F.postCount()')) !== '0') {
      await b.until('F.posts() > 0', 8_000);
      if ((await b.eval<number>('F.posts()')) === 0 && !(await b.eval<boolean>('F.emptyProfile()'))) return 'unknown';
    }
    // X shortens links and may cut long lines: what is compared is the start, without links.
    const prefix = norm(fields.text.replace(/https?:\/\/\S+/g, ' ')).slice(0, 40);
    return await b.eval<{ url: string | null } | null>(`(() => {
      const p = ${JSON.stringify(prefix)};
      const n = (s) => (s || '').replace(/[\\u200b-\\u200d\\ufeff]/g, '').replace(/https?:\\/\\/\\S+/g, ' ').replace(/\\s+/g, ' ').trim();
      for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
        const t = art.querySelector('[data-testid="tweetText"]');
        if (!t || !n(t.innerText).startsWith(p)) continue;
        // A repost of someone else's says so on top: only its own posts count.
        if (art.querySelector('[data-testid="socialContext"]')) continue;
        const a = art.querySelector('a[href*="/status/"] time') ? art.querySelector('a[href*="/status/"] time').closest('a') : art.querySelector('a[href*="/status/"]');
        return { url: a ? a.href : null };
      }
      return null;
    })()`);
  } catch {
    return 'unknown';
  }
}

/** A post's address on X (x.com or twitter.com, /cuenta/status/<id>); null if it isn't one. */
export function xPostUrl(url: string): string | null {
  const u = url.trim();
  if (!/(^|\/\/|\.)(x|twitter)\.com\/|^https?:\/\/(127\.0\.0\.1|localhost)/i.test(u)) return null;
  const m = u.match(/\/(\w+)\/status(?:es)?\/(\d+)/);
  return m ? `${xBase()}/${m[1]}/status/${m[2]}` : null;
}

/** A post's numbers, from its page: replies, reposts, likes, bookmarks and views. */
async function xStats(b: StudioBrowser, url: string): Promise<PostStats> {
  const id = url.match(/\/status\/(\d+)/)![1];
  await b.goto(url);
  await pause(2000, 3500);
  if (await b.eval<boolean>('F.loggedOut()')) throw new StudioError('la sesión de X se ha cerrado: vuelve a iniciarla en Configuración → Plugins → X');
  if (!(await b.until(`F.postStats(${JSON.stringify(id)}) || F.notFound()`, 30_000))) throw new StudioError('su página no ha enseñado las cifras: puede que X haya cambiado la página');
  const stats = await b.eval<PostStats | null>(`F.postStats(${JSON.stringify(id)})`);
  if (!stats) throw new StudioError('X dice que ese post no existe');
  return stats;
}

export const X: VideoDriver = {
  id: 'x',
  name: 'X',
  video: {
    maxBytes: XT.videoBytes,
    kinds: ['mp4', 'mov'],
    maxSeconds: XT.seconds,
    spec: 'MP4 (mejor) o MOV, H.264 con audio AAC, de hasta 2 minutos y 20 segundos (140 s) y hasta 512 MB. Vertical 9:16 vale.',
  },
  fields: [
    {
      key: 'text',
      label: 'Texto',
      describe: 'El texto exacto del post, hashtags incluidos.',
      max: XT.text,
      required: true,
      count: xLength,
    },
  ],
  matchField: 'text',
  finders: X_FINDERS,
  loginUrl,
  homeUrl: () => `${xBase()}/home`,
  session: { url: () => xBase(), cookies: ['auth_token'] },
  loginHelp: 'Se abre Chrome con un perfil solo para este proyecto, en la página de X. Inicias sesión tú, una vez; Foreman nunca ve tu contraseña.',
  findPosted,
  async compose(b, { file, fields, stage, stop }) {
    const lost = 'la sesión de X se ha cerrado: vuelve a iniciarla en Configuración → Plugins → X';
    stage('Abriendo un post nuevo');
    await b.goto(`${xBase()}/compose/post`);
    await pause(3000, 6000);
    if (await b.eval<boolean>('F.loggedOut()')) return void (await stop(lost));
    if (!(await b.until('F.editor() && F.fileInput()', 30_000))) return void (await stop('no encuentro dónde escribir el post en X: puede que hayan cambiado la página'));

    stage('Subiendo el vídeo');
    await b.setFile(file);
    if (!(await b.until('F.uploadFailed() || F.attached()', 2 * 60_000))) return void (await stop('X no enseña el vídeo después de elegirlo'));
    if (await b.eval<boolean>('F.uploadFailed()')) return void (await stop('X dice que no ha podido subir el vídeo (¿dura más de 140 s o tiene un formato que no acepta?)'));
    await pause(1500, 3000);

    stage('Escribiendo el texto');
    if (!(await b.click('F.editor()'))) return void (await stop('no encuentro dónde escribir el texto'));
    await pause(800, 1500);
    // Escape would close the whole post, and Enter or Tab would pick a suggestion: a space ends the
    // # or @ word, which closes them (it leaves a space at the end of that line, which nobody sees).
    const closeSuggestions = async () => {
      await b.typeText(' ');
      await pause(300, 600);
    };
    await b.type(fields.text, { closeSuggestions, closeAtEnd: false });
    // At the end, open suggestions would cover «Post» (and its first click would only close them):
    // leaving the text closes them without picking one or adding anything.
    await closeAtEnd(b);
    const typed = await b.eval<string>('(F.editor() && (F.editor().innerText || F.editor().textContent)) || ""');
    if (norm(typed) !== norm(fields.text)) return void (await stop(`el texto no ha quedado igual que el aprobado (ha quedado: «${norm(typed).slice(0, 120)}…»), así que no lo publico`));

    stage('Esperando a que X procese el vídeo');
    if (!(await b.until('F.uploadFailed() || (!F.uploading() && F.enabledEl(F.postButton()))', videoLimits.uploadMs))) return void (await stop('el vídeo no ha terminado de subirse en 15 minutos'));
    if (await b.eval<boolean>('F.uploadFailed()')) return void (await stop('X dice que no ha podido subir el vídeo'));
  },
  async submit(b) {
    await clearWay(b);
    if (!(await b.click('F.postButton()', { unobstructed: true }))) return false;
    // A click X didn't take: after a while the post is still there, with its text and its button on, and
    // nothing says it was sent. Once more, then. (Taken, X turns the button off and closes the post at once.)
    await pause(3000, 4500);
    const lost = await b.eval<boolean>('!F.done() && !F.toast() && !!F.editor() && !!(F.editor().innerText || "").trim() && F.enabledEl(F.postButton()) && !F.uploading()').catch(() => false);
    if (lost) {
      await clearWay(b);
      return b.click('F.postButton()', { unobstructed: true });
    }
    return true;
  },
  postedUrl: (b) => b.eval<string | null>('F.postedLink()'),
  cover: { can: 'no', note: 'X no deja poner miniatura a un vídeo desde la web: sale con el fotograma que elige X' },  stats: { postUrl: xPostUrl, read: xStats },
};

export const xTools = (bus: Bus, s: PluginSettings, agent: string, ticketId: number | null, chatMessageId: number | null = null) => videoTools(bus, X, s, agent, ticketId, chatMessageId);
export const xNote = (config: Config, agent: string) => videoNote(config, X, agent);

export class XPublisher extends VideoPublisher {
  constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void) {
    super(bus, X, settings, changed);
  }
}
