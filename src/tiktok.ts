import type { Bus } from './bus.ts';
import type { Config } from './config.ts';
import type { PluginSettings } from './plugins.ts';
import { CONTENT_PATH, LOGIN_PATH, pause, StudioBrowser, StudioError, tiktokBase, TIKTOK_FINDERS, UPLOAD_PATH } from './tiktok-browser.ts';
import {
  checkVideoPost,
  norm,
  readVideoSecret,
  videoCopyDir,
  videoHash,
  videoLimits,
  videoNote,
  videoProfile,
  videoStandardText,
  videoTools,
  VideoPublisher,
  writeVideoSecret,
  type PostStats,
  type VideoDriver,
  type VideoSecret,
} from './video.ts';

/**
 * The TikTok plugin (specs/plugins.md): TikTok Studio's pages, as the common video plugin
 * (video.ts) drives them. Like Instagram's, it doesn't keep the project's videos: the agent hands it
 * one to approve, the person approves it, Foreman picks when it goes out (a random time inside the
 * project's window, never the same twice) and publishes it with Chrome and her own session.
 */

export { pickSlot, videoKind, windowOf, notifyDesktop } from './video.ts';

export const TT = { title: 120, ref: 300, caption: 2200, videoBytes: 512 * 1024 * 1024 };

/**
 * Whether a video with this caption is already on the account, from TikTok Studio's list of
 * posts: its address if so, null if not, 'unknown' if the list couldn't be read.
 */
async function findPosted(b: StudioBrowser, fields: Record<string, string>): Promise<{ url: string | null } | null | 'unknown'> {
  try {
    await b.goto(`${tiktokBase()}${CONTENT_PATH}`);
    await pause(2500, 4500);
    // Read when it lists posts (links to /video/) or says there are none; failing those, when the page has filled in.
    if (!(await b.until('F.loggedOut() || F.emptyList() || /\\/video\\//.test(document.body.innerHTML)', 20_000)) && !(await b.until('F.body().length > 400', 10_000))) return 'unknown';
    if (await b.eval<boolean>('F.loggedOut()')) return 'unknown';
    if ((await b.eval<boolean>('F.emptyList()')) && !(await b.eval<boolean>('/\\/video\\//.test(document.body.innerHTML)'))) return null;
    const prefix = norm(fields.caption).slice(0, 40);
    return await b.eval<{ url: string | null } | null>(`(() => {
      const p = ${JSON.stringify(prefix)};
      const n = (s) => (s || '').replace(/[\\u200b-\\u200d\\ufeff]/g, '').replace(/\\s+/g, ' ').trim();
      const els = [...document.querySelectorAll('body *')].filter((el) => el.children.length < 6 && n(el.innerText).includes(p));
      if (!els.length) return null;
      let el = els.sort((x, y) => n(x.innerText).length - n(y.innerText).length)[0];
      for (let i = 0; i < 8 && el; i++, el = el.parentElement) {
        const a = el.querySelector('a[href*="/video/"]');
        if (a) return { url: a.href };
      }
      return { url: null };
    })()`);
  } catch {
    return 'unknown';
  }
}

/**
 * The cover, in TikTok Studio: «Editar portada», «Subir portada», the image, «Confirmar». If the
 * page isn't as expected it closes the dialog and goes on without it (the note says why); if the
 * dialog won't close, it stops: it never publishes with something half done on the screen.
 */
async function setCover(b: StudioBrowser, cover: string, coverNote: (why: string) => void, stop: (m: string) => Promise<never>) {
  // The dialog has to appear with the click: whatever looks like it already, is marked as not it.
  await b.eval("(F.coverDialogs().forEach((d) => d.setAttribute('data-foreman-before', '')), true)").catch(() => null);
  const giveUp = async (why: string) => {
    if (await b.eval<boolean>('!!F.coverDialog()').catch(() => false)) {
      if (!(await b.click('F.coverCancel()'))) await b.key('Escape');
      await pause(800, 1500);
      if (await b.eval<boolean>('!!F.coverDialog()').catch(() => false)) await stop(`${why}, y no consigo cerrar el cuadro de la portada`);
    }
    coverNote(why);
  };
  if (!(await b.click('F.editCover()'))) return giveUp('no he encontrado «Editar portada» en TikTok Studio');
  if (!(await b.until('F.coverDialog()', 15_000))) return giveUp('TikTok no ha abierto el cuadro de la portada');
  await pause(800, 1500);
  if (!(await b.eval<boolean>('!!F.coverInput()'))) {
    if (!(await b.click('F.coverUploadTab()'))) return giveUp('no he encontrado dónde subir una portada');
    await pause(800, 1500);
  }
  if (!(await b.until('F.coverInput()', 10_000))) return giveUp('no he encontrado dónde subir una portada');
  await b.setFile(cover, 'F.coverInput()');
  await b.until('F.coverReady()', 20_000);
  await pause(1000, 2000);
  if (!(await b.click('F.coverConfirm()'))) return giveUp('no he encontrado el botón para confirmar la portada');
  if (!(await b.until('!F.coverDialog()', 20_000))) return giveUp('TikTok no ha aceptado la portada');
}

/** A TikTok video's address (tiktok.com/@cuenta/video/<id>), on the site Foreman uses; null if it isn't one. */
export function tiktokPostUrl(url: string): string | null {
  const m = url.trim().match(/^(?:https?:\/\/)?[^/]*\/@([\w.-]+)\/video\/(\d+)/);
  return m ? `${tiktokBase()}/@${m[1]}/video/${m[2]}` : null;
}

/** A video's numbers, from its page: views, likes, comments, shares and saves. */
async function tiktokStats(b: StudioBrowser, url: string): Promise<PostStats> {
  await b.goto(url);
  await pause(2000, 3500);
  if (!(await b.until('F.videoStats() || F.notFound()', 30_000))) throw new StudioError('su página no ha enseñado las cifras: puede que TikTok haya cambiado la página');
  const stats = await b.eval<PostStats | null>('F.videoStats()');
  if (!stats) throw new StudioError('TikTok dice que ese vídeo no está disponible');
  return stats;
}

export const TIKTOK: VideoDriver = {
  id: 'tiktok',
  name: 'TikTok',
  video: {
    maxBytes: TT.videoBytes,
    kinds: ['mp4', 'mov', 'webm'],
    maxSeconds: 600,
    spec: `MP4 (mejor), MOV o WebM, vertical 9:16 (1080×1920), de menos de 10 minutos y hasta ${TT.videoBytes / 1024 / 1024} MB.`,
  },
  fields: [{ key: 'caption', label: 'Texto', describe: 'El texto exacto que se publica, hashtags incluidos.', max: TT.caption, required: true }],
  matchField: 'caption',
  finders: TIKTOK_FINDERS,
  loginUrl: () => `${tiktokBase()}${LOGIN_PATH}`,
  homeUrl: () => `${tiktokBase()}${CONTENT_PATH}`,
  session: { url: () => tiktokBase(), cookies: ['sessionid'] },
  loginHelp: 'Se abre Chrome con un perfil solo para este proyecto, en la página de TikTok. Inicias sesión tú, una vez; Foreman nunca ve tu contraseña.',
  findPosted,
  async compose(b, { file, cover, coverNote, warn, fields, settings, stage, stop }) {
    const lost = 'la sesión de TikTok se ha cerrado: vuelve a iniciarla en Configuración → Plugins → TikTok';
    stage('Subiendo el vídeo');
    await b.goto(`${tiktokBase()}${UPLOAD_PATH}`);
    await pause(3000, 6500);
    if (await b.eval<boolean>('F.loggedOut()')) return void (await stop(lost));
    if (!(await b.until('F.fileInput()', 30_000))) return void (await stop('no encuentro dónde subir el vídeo en TikTok Studio: puede que hayan cambiado la página'));
    // Through its button, as a person does: the chooser it opens gets the file.
    await b.chooseFile(file, 'F.uploadButton()');
    const uploaded = await b.until('F.uploadFailed() || (F.editor() && F.postButton() && !F.uploading())', videoLimits.uploadMs);
    if (!uploaded) return void (await stop('el vídeo no ha terminado de subirse en 15 minutos'));
    if (await b.eval<boolean>('F.uploadFailed()')) return void (await stop('TikTok dice que no ha podido subir el vídeo'));
    if (!(await b.until('(() => { const p = F.postButton(); return p && !p.disabled && p.getAttribute("aria-disabled") !== "true"; })()', 5 * 60_000)))
      return void (await stop('el botón de publicar no se activa'));

    stage('Escribiendo el texto');
    // TikTok's editor may move the cursor (or lose a letter) while it settles: the cursor is kept at
    // the end as it types, and if the text still isn't the approved one, it is cleared and typed again,
    // as a person would, up to three times.
    for (let attempt = 1; ; attempt++) {
      // The cursor in the description before anything: elsewhere, Ctrl+A would select the whole page.
      if (!(await b.focus('F.editor()'))) return void (await stop('no consigo poner el cursor en la descripción de TikTok Studio, así que no escribo nada'));
      await pause(800, 1600);
      // TikTok puts the file's name in (and a failed try leaves its text): out with it first.
      await b.key('a', process.platform === 'darwin' ? 4 : 2);
      await b.key('Backspace');
      await pause(500, 1200);
      await b.type(fields.caption, { keepAtEnd: 'F.editor()' });
      const typed = await b.eval<string>('(F.editor() && (F.editor().innerText || F.editor().textContent)) || ""');
      if (norm(typed) === norm(fields.caption)) break;
      if (attempt === 3) return void (await stop(`el texto no ha quedado igual que el aprobado tras tres intentos (ha quedado: «${norm(typed).slice(0, 120)}…»), así que no lo publico`));
      await pause(1500, 3000);
    }

    // The cover after the text, so that its dialog can't get in the way of writing.
    if (cover) {
      stage('Poniendo la miniatura');
      await setCover(b, cover, coverNote, stop);
    }

    // Where it is: the place TikTok offers for the project's location. Without it, it still goes out, and says so.
    if (settings.location) {
      stage(`Ubicándolo en ${settings.location}`);
      const want = JSON.stringify(settings.location);
      const placed = async () => {
        if (!(await b.until('F.locationInput()', 8_000)) || !(await b.focus('F.locationInput()'))) return false;
        await pause(500, 1000);
        await b.type(settings.location!);
        if (!(await b.until(`F.locationOption(${want})`, 10_000))) return false;
        await pause(500, 1200);
        await b.click(`F.locationOption(${want})`);
        await pause(800, 1500);
        return true;
      };
      if (!(await placed())) warn(`ha salido sin la ubicación «${settings.location}»: TikTok Studio no la ofrecía`);
    }

    stage('Comprobando que lo pueda ver todo el mundo');
    const everyone = /todos|todo el mundo|everyone|p[uú]blico|public/i;
    // It lives in «Ajustes», below: down there first, and unfolded if it has «Mostrar más».
    await b.eval('(() => { const h = F.settingsHeading(); if (h) h.scrollIntoView({ block: "start" }); else window.scrollTo(0, document.body.scrollHeight); return true; })()').catch(() => null);
    await pause(1200, 2200);
    if (!(await b.until('F.visibility()', 8_000)) && (await b.click('F.showMore()'))) {
      await pause(1000, 2000);
      await b.until('F.visibility()', 8_000);
    }
    let seen = await b.eval<string | null>('(() => { const v = F.visibility(); return v ? v.value : null; })()');
    if (seen === null) {
      const said = await b.eval<string>('F.settingsText()').catch(() => '');
      return void (await stop(`no encuentro dónde se elige quién puede ver el vídeo${said ? `. En «Ajustes» pone: «${said}»` : ''}`));
    }
    if (!everyone.test(seen)) {
      await b.click('F.visibility() && F.visibility().control');
      await pause(800, 1600);
      if (!(await b.click('F.everyone()'))) return void (await stop(`el vídeo está en «${seen}» y no encuentro la opción «Todos»`));
      await pause(800, 1500);
      seen = await b.eval<string | null>('(() => { const v = F.visibility(); return v ? v.value : null; })()');
      if (!seen || !everyone.test(seen)) return void (await stop(`no he podido ponerlo en «Todos» (está en «${seen}»)`));
    }
    // Its videos are made with AI: the label on (unlabelled, TikTok keeps them out of «For You»). Never out without it.
    if (settings.aiLabel) {
      stage('Poniendo la etiqueta de contenido generado por IA');
      if (!(await b.until('F.aiSwitch()', 8_000)) && (await b.click('F.showMore()'))) {
        await pause(1000, 2000);
        await b.until('F.aiSwitch()', 8_000);
      }
      const ai = await b.eval<boolean | null>('(() => { const s = F.aiSwitch(); return s ? s.on : null; })()');
      if (ai === null) return void (await stop('no encuentro la etiqueta «Contenido generado por IA» en TikTok Studio, y sin ella TikTok no enseña el vídeo, así que no lo publico'));
      if (!ai) {
        await b.click('F.aiSwitch() && F.aiSwitch().control');
        await pause(800, 1600);
        if (await b.until('F.aiConfirm()', 3_000)) {
          await b.click('F.aiConfirm()');
          await pause(800, 1500);
        }
        if (!(await b.eval<boolean>('!!(F.aiSwitch() && F.aiSwitch().on)'))) return void (await stop('no he podido activar la etiqueta «Contenido generado por IA», así que no lo publico'));
      }
    }
    // The last look before «Publicar»: the text is still the one she approved.
    const last = await b.eval<string>('(F.editor() && (F.editor().innerText || F.editor().textContent)) || ""');
    if (norm(last) !== norm(fields.caption)) return void (await stop(`el texto ha cambiado antes de publicar (ha quedado: «${norm(last).slice(0, 120)}…»), así que no lo publico`));
  },
  submit: (b) => b.click('F.postButton()'),
  cover: { can: 'yes', note: 'TikTok la pone como portada del vídeo.' },
  stats: { postUrl: tiktokPostUrl, read: tiktokStats },
};

// What the rest of Foreman (and the tests) called these before the common module.
export type TtSecret = VideoSecret;
export const ttLimits = videoLimits;
export const readTtSecret = (config: Config) => readVideoSecret(config, 'tiktok');
export const writeTtSecret = (config: Config, s: TtSecret | null) => writeVideoSecret(config, 'tiktok', s);
export const ttProfile = (config: Config) => videoProfile(config, 'tiktok');
export const ttCopyDir = (config: Config, id: number) => videoCopyDir(config, 'tiktok', id);
export const ttHash = (caption: string, day: string | null, video: Buffer) => videoHash({ caption }, day, video);
export const checkVideo = (config: Config, raw: Record<string, unknown>, nowMs = Date.now()) => checkVideoPost(TIKTOK, config, raw, nowMs);
export const ttStandardText = (s: PluginSettings) => videoStandardText(TIKTOK, s);
export const tiktokTools = (bus: Bus, s: PluginSettings, agent: string, ticketId: number | null, chatMessageId: number | null = null) => videoTools(bus, TIKTOK, s, agent, ticketId, chatMessageId);
export const tiktokNote = (config: Config, agent: string) => videoNote(config, TIKTOK, agent);

export class TikTokPublisher extends VideoPublisher {
  constructor(bus: Bus, settings: () => PluginSettings | null, changed: () => void) {
    super(bus, TIKTOK, settings, changed);
  }

  /** What the server called it before: one of its approvals. */
  detailApproval(id: number) {
    return this.get(id);
  }
}
