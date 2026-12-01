import { finders } from './studio.ts';
import { fromEnv } from './config.ts';

/**
 * TikTok's pages, as the plugin's browser reads them (studio.ts, tiktok.ts): where things are in
 * TikTok Studio, found by what a person reads, in Spanish or English, since TikTok shows its pages
 * in the person's language.
 */

export { pause, StudioBrowser, StudioError, studioTesting as tiktokTesting } from './studio.ts';

/** TikTok's pages. FOREMAN_TIKTOK_URL points them at a test server. */
export const tiktokBase = () => (fromEnv('TIKTOK_URL') ?? 'https://www.tiktok.com').replace(/\/$/, '');
export const UPLOAD_PATH = '/tiktokstudio/upload?from=upload';
export const CONTENT_PATH = '/tiktokstudio/content';
export const LOGIN_PATH = '/login';

export const TIKTOK_FINDERS = finders(`
    // The description: TikTok's editor (Draft.js), in the block of the caption; failing that, the first one there is.
    editor: () => { const eds = all('[contenteditable="true"]').filter(visible); return eds.find((e) => e.classList.contains('public-DraftEditor-content') || e.closest('[class*="caption" i], [class*="description" i], [data-e2e*="caption" i]')) || eds[0] || null; },
    // What a person clicks to choose the video: the upload page's button, or failing it the box around its file input.
    uploadButton: () => {
      const byText = all('button, [role=button]').filter(visible).find((b) => /^(seleccionar|selecciona|elegir|select|choose)( (el|un|tu|tus|los))? (v[ií]deos?|archivos?|ficheros?|video|videos|file|files)$/i.test(text(b)));
      if (byText) return byText;
      const input = F.fileInput();
      let box = input && input.parentElement;
      while (box && !visible(box)) box = box.parentElement;
      return box && box !== document.body ? box : null;
    },
    postButton: () => all('button').filter(visible).find((b) => b.getAttribute('data-e2e') === 'post_video_button' || /^(publicar|post|publish)$/i.test(text(b))) || null,
    postNow: () => all('button').filter(visible).find((b) => /^(publicar ahora|post now|seguir publicando|continue posting)$/i.test(text(b))) || null,
    captcha: () => all('#captcha-verify-container, #captcha_container, .captcha_verify_container, [id*="captcha" i], [class*="captcha" i], iframe[src*="captcha"]').some(visible)
      || /verifica para continuar|verify to continue|arrastra el control|drag the slider|completa el puzle|complete the puzzle/i.test(docs().map((d) => d.body ? d.body.innerText : '').join(' ')),
    body: () => docs().map((d) => d.body ? d.body.innerText : '').join('\\n'),
    uploading: () => /(subiendo|uploading|cargando)\\b[^\\n]{0,20}\\d{1,3}\\s?%/i.test(F.body()),
    uploadFailed: () => /no se ha podido subir|no se pudo subir|upload failed|couldn.t upload|error al subir/i.test(F.body()),
    done: () => /(tu v[ií]deo|your video)[^\\n]{0,60}(publicado|se ha publicado|posted|has been posted|is being uploaded|se est[aá] subiendo)|v[ií]deo publicado|video posted|publicado correctamente/i.test(F.body())
      || location.pathname.startsWith('/tiktokstudio/content'),
    // The list of posts of an account that has none yet: TikTok Studio says only that.
    emptyList: () => /a[uú]n no hay publicaciones|todav[ií]a no hay publicaciones|no hay v[ií]deos|cargar (el|tu) primer v[ií]deo|sube tu primer v[ií]deo|no posts yet|no content yet|upload your first video/i.test(F.body()),
    loggedOut: () => /\\/login/.test(location.pathname),
    // Who can watch it: the block around its label, and what it says now.
    // Who can watch it: by its label (TikTok says «vídeo» or «publicación», and may call it visibility
    // or privacy), and the control beside it with what it says now; failing the label, the dropdown that shows one of its values.
    visibility: () => {
      const LABEL = /^(¿?\\s*qui[eé]n puede (ver|mirar) (este|el|esta|la) (v[ií]deo|publicaci[oó]n|post)\\??|¿?\\s*qui[eé]n puede verlo\\??|visibilidad|privacidad( de la publicaci[oó]n)?|who can (watch|view|see) (this|your) (video|post)\\??|visibility|privacy)$/i;
      const VALUES = /^(todo el mundo|todos|everyone|p[uú]blico|public|amigos|amigos mutuos|friends|mutual friends|solo yo|only (me|you)|seguidores|followers)$/i;
      const label = all('*').find((el) => el.children.length < 3 && visible(el) && LABEL.test(text(el)));
      if (label) {
        let box = label.parentElement;
        for (let i = 0; i < 4 && box && !box.querySelector('select, [role=combobox], [aria-haspopup], button, [role=button]'); i++) box = box.parentElement;
        if (box) return { value: text(box).replace(text(label), '').trim(), control: box.querySelector('select, [role=combobox], [aria-haspopup], button, [role=button]') };
      }
      const control = all('select, [role=combobox], [aria-haspopup]').filter(visible).find((c) => VALUES.test(text(c)) || (c.tagName === 'SELECT' && c.selectedIndex >= 0 && VALUES.test(c.options[c.selectedIndex].text)));
      return control ? { value: text(control) || (control.tagName === 'SELECT' ? control.options[control.selectedIndex].text : ''), control } : null;
    },
    // The «Ajustes» block (where the visibility lives), something that unfolds more of it, and what it says (for an error).
    settingsHeading: () => all('h1, h2, h3, h4, div, span').filter(visible).find((el) => el.children.length < 2 && /^(ajustes|settings)$/i.test(text(el))) || null,
    showMore: () => all('button, [role=button], div, span').filter(visible).find((b) => b.children.length < 3 && /^(mostrar m[aá]s|ver m[aá]s|m[aá]s opciones|ajustes avanzados|show more|more options|advanced settings)$/i.test(text(b))) || null,
    settingsText: () => { let box = F.settingsHeading(); for (let i = 0; i < 4 && box && text(box).length < 80; i++) box = box.parentElement; return (box ? text(box) : F.body().slice(-600)).slice(0, 600); },
    // The «AI-generated content» label: its switch beside its name, whether it is on, and the dialog that asks before turning it on.
    aiSwitch: () => {
      const label = all('*').find((el) => el.children.length < 3 && visible(el) && /^(contenido generado (por|con) (la )?ia|ai-generated content|ai generated content)$/i.test(text(el)));
      if (!label) return null;
      let box = label.parentElement;
      for (let i = 0; i < 5 && box && !box.querySelector('[role=switch], input[type=checkbox]'); i++) box = box.parentElement;
      const sw = box && box.querySelector('[role=switch], input[type=checkbox]');
      if (!sw) return null;
      const on = sw.getAttribute('aria-checked') === 'true' || sw.checked === true || /\\b(checked|on|active)\\b/i.test(sw.className || '');
      let target = sw;
      while (target && !visible(target)) target = target.parentElement;
      return { on, control: target || sw };
    },
    aiConfirm: () => all('[role=dialog], [aria-modal="true"], [class*="modal" i]').filter(visible).filter((d) => /\\b(ia|ai)\\b/i.test(text(d)))
      .flatMap((d) => [...d.querySelectorAll('button')]).filter(visible).find((b) => /^(activar|turn on|confirmar|confirm|aceptar|accept|ok)$/i.test(text(b))) || null,
    // The location: its search box (by its label or what it says inside), and the first place TikTok offers for what was typed.
    locationInput: () => {
      const byHint = all('input').filter(visible).find((i) => /ubicaci[oó]n|location|lugar/i.test((i.placeholder || '') + ' ' + (i.getAttribute('aria-label') || '')));
      if (byHint) return byHint;
      const label = all('*').find((el) => el.children.length < 3 && visible(el) && /^(ubicaci[oó]n|location|a[nñ]adir ubicaci[oó]n|add location)$/i.test(text(el)));
      let box = label && label.parentElement;
      for (let i = 0; i < 4 && box && !box.querySelector('input'); i++) box = box.parentElement;
      const input = box && box.querySelector('input');
      return input && visible(input) ? input : null;
    },
    locationOption: (want) => {
      const norm = (s) => s.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim();
      const w = norm(want);
      return all('[role=option], [role=listbox] li, [class*="location" i] li, [class*="poi" i] li, [class*="option" i]').filter(visible)
        .find((o) => o.children.length < 6 && norm(text(o)).startsWith(w)) || null;
    },
    // The option «Everyone» once the visibility list is open.
    everyone: () => all('[role=option], li, option, [role=menuitem]').filter(visible).find((o) => /^(todos|todo el mundo|everyone|p[uú]blico|public)$/i.test(text(o))) || null,
    // The cover: «Editar portada», its dialog, the tab to upload one, its image input and «Confirmar».
    editCover: () => all('button, [role=button], div[class*="cover" i]').filter(visible).find((b) => /^(editar portada|edit cover|cambiar portada|change cover|seleccionar portada|select cover)$/i.test(text(b))) || null,
    // What looks like the cover's dialog; the one that counts is the one that appears with «Editar portada» (what was there before is marked).
    coverDialogs: () => all('[role=dialog], [aria-modal="true"], [class*="modal" i]').filter(visible).filter((d) => !d.querySelector('[contenteditable="true"]')).filter((d) => /portada|cover/i.test(text(d))),
    coverDialog: () => F.coverDialogs().find((d) => !d.hasAttribute('data-foreman-before')) || null,
    coverUploadTab: () => { const d = F.coverDialog(); return d ? [...d.querySelectorAll('button, [role=tab], [role=button], div, span')].filter(visible).find((t) => t.children.length < 3 && /^(subir portada|upload cover|subir imagen|upload image|subir|upload)$/i.test(text(t))) || null : null; },
    coverInput: () => all('input[type=file]').find((i) => /image|png|jpe?g/i.test(i.accept || '')) || null,
    coverReady: () => { const d = F.coverDialog(); return !!d && !!d.querySelector('img, canvas'); },
    coverConfirm: () => { const d = F.coverDialog(); return d ? [...d.querySelectorAll('button')].filter(visible).find((b) => /^(confirmar|confirm|guardar|save|listo|done|aplicar|apply)$/i.test(text(b))) || null : null; },
    coverCancel: () => { const d = F.coverDialog(); return d ? [...d.querySelectorAll('button, [aria-label]')].filter(visible).find((b) => /^(cancelar|cancel|cerrar|close)$/i.test(text(b) || b.getAttribute('aria-label') || '')) || null : null; },
    suggestions: () => all('[role=listbox], [class*="hashtag" i][class*="list" i], [class*="mention" i][class*="list" i], [class*="suggest" i]').some(visible),
    // A video's page: its numbers, from the data the page carries (exact), or failing that from its counters on screen («1,2 K»).
    videoStats: () => {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (el) {
        try {
          const data = JSON.parse(el.textContent || '{}');
          const it = data.__DEFAULT_SCOPE__ && data.__DEFAULT_SCOPE__['webapp.video-detail'] && data.__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo && data.__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo.itemStruct;
          if (it && (it.stats || it.statsV2)) {
            const st = { ...(it.stats || {}), ...(it.statsV2 || {}) };
            const n = (v) => (v == null || v === '' ? null : Number(v));
            return { counts: { views: n(st.playCount), likes: n(st.diggCount), comments: n(st.commentCount), shares: n(st.shareCount), saves: n(st.collectCount), reposts: n(st.repostCount) },
              author: (it.author && it.author.uniqueId) || null, published: it.createTime ? new Date(Number(it.createTime) * 1000).toISOString() : null, title: it.desc || null };
          }
        } catch {}
      }
      const c = (k) => { const e = all('[data-e2e="' + k + '"]').filter(visible)[0]; return e ? F.count(text(e)) : null; };
      const likes = c('like-count');
      if (likes == null) return null;
      return { counts: { views: c('video-views'), likes, comments: c('comment-count'), shares: c('share-count'), saves: c('undefined-count') ?? c('favorite-count') } };
    },
    notFound: () => /(este|this) v[ií]deo (no est[aá] disponible|isn.t available|is unavailable)|video currently unavailable|no se ha encontrado|couldn.t find this (account|video)/i.test(F.body()),
`);
