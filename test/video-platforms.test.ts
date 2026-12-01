import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { findChrome } from '../src/browser.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { parsePlugins } from '../src/plugins.ts';
import { studioTesting } from '../src/studio.ts';
import { checkVideoPost, mp4Seconds, readVideoSecret, VideoPublisher, writeVideoSecret } from '../src/video.ts';
import { X, xLength } from '../src/x.ts';
import { YOUTUBE } from '../src/youtube.ts';
import { ticket } from './helpers.ts';

/** An MP4 as far as Foreman reads it: its type and how long it lasts (the movie header). */
function mp4(seconds: number): Buffer {
  const ftyp = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom'), Buffer.alloc(4)]);
  const mvhd = Buffer.alloc(28);
  mvhd.writeUInt32BE(28, 0);
  mvhd.write('mvhd', 4);
  mvhd.writeUInt32BE(1000, 20);
  mvhd.writeUInt32BE(seconds * 1000, 24);
  const moov = Buffer.concat([Buffer.from([0, 0, 0, 36]), Buffer.from('moov'), mvhd]);
  return Buffer.concat([ftyp, moov, Buffer.alloc(200, 1)]);
}

// ── YouTube Studio and x.com, imitated on a local server ───────────────────────────────────────

const yt = { posted: [] as { id: string; title: string; description: string; vis: string; kids: string; channel: string; thumb?: string }[], drafts: [] as string[], noThumb: false, processing: false };
/** The account has two channels: the project's, and another one that YouTube Studio opens by default. */
const CH = 'UC' + 'p'.repeat(22);
const OTHER = 'UC' + 'o'.repeat(22);
const xs = { posted: [] as string[], ignoreFirst: false };
const FILLER = '<p>' + 'Gestiona tu canal y tus publicaciones. '.repeat(15) + '</p>';

const YT_UPLOAD = `<!doctype html><meta charset=utf-8><title>YouTube Studio</title>${FILLER}
<style>ytcp-video-share-dialog, ytcp-video-row { display: block; }</style>
<input type=file accept="video/*" name=Filedata style="display:none">
<div id=progress></div>
<div id=dlg style="display:none">
  <div id=step1>
    <div id="title-textarea"><div id="textbox" contenteditable="true" aria-label="Añade un título que describa tu vídeo">video</div></div>
    <div id="description-textarea"><div id="textbox" contenteditable="true" aria-label="Cuéntales a los espectadores de qué trata tu vídeo"></div></div>
    <div id=thumbs>Miniatura <input type=file id="file-loader" accept="image/jpeg,image/png" style="display:none"></div>
    <div role=radio name="VIDEO_MADE_FOR_KIDS_MFK" aria-checked=false>Sí, es contenido creado para niños</div>
    <div role=radio name="VIDEO_MADE_FOR_KIDS_NOT_MFK" aria-checked=false>No, no es contenido creado para niños</div>
  </div>
  <div id=step2 style="display:none"><p>Elementos del vídeo</p></div>
  <div id=step3 style="display:none"><p>Comprobaciones: no se han encontrado problemas</p></div>
  <div id=step4 style="display:none">
    <div role=radio name="PRIVATE" aria-checked=true>Privado</div>
    <div role=radio name="UNLISTED" aria-checked=false>Oculto</div>
    <div role=radio name="PUBLIC" aria-checked=false>Público Todo el mundo puede ver tu vídeo</div>
    <button id=done-button disabled>Publicar</button>
  </div>
  <button id=next-button>Siguiente</button>
</div>
<script>
  const f = document.querySelector('input[type=file]');
  let step = 1, uploaded = false, thumb = null;
  // Some Shorts get no thumbnail from Studio on a computer: ?sinminiatura takes it away.
  if (new URLSearchParams(location.search).has('sinminiatura') || document.cookie.includes('sinminiatura')) document.getElementById('thumbs').remove();
  else document.getElementById('file-loader').onchange = (e) => { thumb = e.target.files[0].name; };
  f.onchange = () => {
    dlg.style.display = '';
    let p = 0;
    const t = setInterval(() => { p += 25; progress.textContent = 'Subiendo ' + p + ' %'; if (p >= 100) { clearInterval(t); progress.textContent = 'Subida completada'; uploaded = true; if (step === 4) document.getElementById('done-button').disabled = false; } }, 80);
  };
  for (const r of document.querySelectorAll('[role=radio]')) r.onclick = () => {
    const group = r.getAttribute('name').startsWith('VIDEO_MADE') ? '[name^=VIDEO_MADE]' : '#step4 [role=radio]';
    for (const o of document.querySelectorAll(group)) o.setAttribute('aria-checked', 'false');
    r.setAttribute('aria-checked', 'true');
  };
  document.getElementById('next-button').onclick = () => {
    if (step === 1 && document.querySelector('[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]').getAttribute('aria-checked') !== 'true' && document.querySelector('[name=VIDEO_MADE_FOR_KIDS_MFK]').getAttribute('aria-checked') !== 'true') return;
    // What it says is kept now: a hidden step's innerText loses its line breaks.
    if (step === 1) window.vals = { title: document.querySelector('#title-textarea #textbox').innerText, description: document.querySelector('#description-textarea #textbox').innerText };
    document.getElementById('step' + step).style.display = 'none';
    step = Math.min(4, step + 1);
    document.getElementById('step' + step).style.display = '';
    if (step === 4) { document.getElementById('next-button').style.display = 'none'; if (uploaded) document.getElementById('done-button').disabled = false; }
  };
  document.getElementById('done-button').onclick = async () => {
    const vis = document.querySelector('#step4 [aria-checked=true]').getAttribute('name');
    const kids = document.querySelector('[name^=VIDEO_MADE][aria-checked=true]').getAttribute('name');
    const r = await fetch('/yt/posted', { method: 'POST', body: JSON.stringify({ ...window.vals, vis, kids, channel: location.pathname.split('/')[3], ...(thumb ? { thumb } : {}) }) });
    const id = await r.text();
    dlg.remove();
    document.body.insertAdjacentHTML('beforeend', '<ytcp-video-share-dialog><h2>Vídeo publicado</h2><a href="https://youtube.com/shorts/' + id + '">https://youtube.com/shorts/' + id + '</a></ytcp-video-share-dialog>');
  };
</script>`;
const YT_LIST = () =>
  `<!doctype html><meta charset=utf-8><style>ytcp-video-row { display: block; }</style><h1>Contenido del canal</h1>${FILLER}` +
  (yt.posted.length || yt.drafts.length
    ? [...yt.drafts.map((t) => `<ytcp-video-row><a id="video-title" href="/video/draft1/edit">${t}</a> <span>Borrador</span></ytcp-video-row>`), ...yt.posted.map((p) => `<ytcp-video-row><a id="video-title" href="/video/${p.id}/edit">${p.title}</a> <span>Público</span></ytcp-video-row>`)].join('')
    : '<p>No hay contenido disponible</p>');

const X_COMPOSE = `<!doctype html><meta charset=utf-8><title>X</title>${FILLER}
<div role=dialog>
  <div data-testid="tweetTextarea_0" contenteditable="true" role="textbox" style="min-height:40px;border:1px solid #ccc;white-space:pre-wrap"></div>
  <input type=file data-testid="fileInput" style="display:none">
  <div id=att></div>
  <button data-testid="tweetButton" aria-disabled="true" style="position:relative;width:120px;height:40px">Postear</button>
  <!-- As on X, the suggestions open over what is below the text: «Post» among it. -->
  <div id=dd data-testid="typeaheadDropdown-1" style="display:none;position:absolute;left:0;top:0;width:400px;height:600px;background:#fff;z-index:10">#sugerencia</div>
</div>
<!-- As on x.com: while the suggestions are open, a transparent layer over the whole page; a click on it only closes them. -->
<div id=mask style="display:none;position:fixed;inset:0;z-index:9"></div>
<script>
  const ed = document.querySelector('[data-testid=tweetTextarea_0]'), dd = document.getElementById('dd'), btn = document.querySelector('[data-testid=tweetButton]');
  let ready = false;
  const mask = document.getElementById('mask');
  const show = (on) => { dd.style.display = on ? '' : 'none'; mask.style.display = on ? '' : 'none'; };
  // They open while typing a # word, and stay open when the text loses the cursor (as on x.com).
  const sync = () => { const t = ed.innerText; if (document.activeElement === ed) show(/#[\\p{L}\\d_]+$/u.test(t.split('\\n').pop())); btn.setAttribute('aria-disabled', ready && t.trim() ? 'false' : 'true'); };
  ed.addEventListener('input', sync);
  mask.onclick = () => show(false);
  // Enter with the suggestions open picks one, as on X.
  ed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && dd.style.display === '') { e.preventDefault(); ed.innerText = ed.innerText.replace(/#[\\p{L}\\d_]+$/u, '#sugerencia '); } });
  document.querySelector('[data-testid=fileInput]').onchange = () => {
    att.innerHTML = '<div data-testid="attachments" style="width:200px;height:100px">Subiendo (0%)</div>';
    let p = 0;
    const t = setInterval(() => { p += 25; att.firstChild.textContent = p < 100 ? 'Subiendo (' + p + '%)' : 'Vídeo'; if (p >= 100) { clearInterval(t); ready = true; sync(); } }, 80);
  };
  let ignore = IGNORE_FIRST;
  btn.onclick = async () => {
    if (btn.getAttribute('aria-disabled') === 'true') return;
    // A click X doesn't take (it happens): nothing changes.
    if (ignore) { ignore = false; return; }
    const id = await (await fetch('/x/posted', { method: 'POST', body: JSON.stringify({ text: ed.innerText }) })).text();
    document.querySelector('[role=dialog]').remove();
    history.pushState({}, '', '/x/home');
    document.body.insertAdjacentHTML('beforeend', '<div data-testid="toast">Tu post se ha enviado. <a href="/x/cuenta/status/' + id + '">Ver</a></div>');
  };
</script>`;
// As x.com shows a profile: its header with how many posts, and, for an empty account, «Let’s get you set up» (in the language of the account).
const X_PROFILE = () =>
  `<!doctype html><meta charset=utf-8><h2>Bad Sad Banana</h2><div>${xs.posted.length} posts</div><div data-testid="UserName">Bad Sad Banana @cuenta</div>${FILLER}` +
  (xs.posted.length
    ? xs.posted.map((t, i) => `<article data-testid="tweet"><div data-testid="tweetText">${t.replace(/</g, '&lt;')}</div><a href="/x/cuenta/status/${900 + i}"><time>ahora</time></a></article>`).reverse().join('')
    : '<h2>Let’s get you set up</h2><p>5 left</p>');

let server: Server;
let base = '';
before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const html = (s: string) => (res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), res.end(s));
      const p = url.pathname;
      // YouTube Studio, under /yt.
      if (p === '/yt/login') return html(`<!doctype html><h1>Iniciar sesión</h1><script>setTimeout(() => { document.cookie = 'LOGIN_INFO=abc; path=/; max-age=86400'; }, 300);</script>`);
      // Studio opens the last channel used (the other one) unless the address says which; a channel the account doesn't have, the same.
      if (p === '/yt/') return res.writeHead(302, { location: `/yt/channel/${OTHER}` }), res.end();
      const chm = p.match(/^\/yt\/channel\/([^/]+)(\/.*)?$/);
      if (chm && ![CH, OTHER].includes(chm[1])) return res.writeHead(302, { location: `/yt/channel/${OTHER}${chm[2] ?? ''}${url.search}` }), res.end();
      if (chm && !chm[2]) return html(`<!doctype html><h1>Panel del canal</h1>${FILLER}`);
      if (chm && chm[2] === '/videos/upload' && url.searchParams.get('d') === 'ud') {
        let page = yt.noThumb ? YT_UPLOAD.replace('<script>', '<script>document.cookie = "sinminiatura=1; path=/";') : YT_UPLOAD.replace('<script>', '<script>document.cookie = "sinminiatura=; path=/; max-age=0";');
        // Still processing when it's published: Studio says so in a dialog with only «Close», and no link.
        if (yt.processing) page = page.replace(/'<ytcp-video-share-dialog>.*<\/ytcp-video-share-dialog>'/, `'<div role="dialog"><h2 id="dialog-title">Video processing</h2><p>Your video is still processing. We will let you know when it is done.</p><button>Close</button></div>'`);
        return html(page);
      }
      if (chm && chm[2] === '/videos/upload') return html(`<!doctype html><h1>Vídeos</h1>${FILLER}<p>No hay contenido disponible</p>`);
      if (chm && chm[2] === '/videos/short') return html(chm[1] === CH ? YT_LIST() : `<!doctype html><h1>Contenido</h1>${FILLER}<p>No hay contenido disponible</p>`);
      // youtube.com: the channel's page by its @handle, with its canonical address.
      if (p === '/ytweb/@cocina') return html(`<!doctype html><link rel="canonical" href="${base}/ytweb/channel/${CH}"><h1>Cocina</h1>${FILLER}`);
      if (p === '/yt/posted' && req.method === 'POST') {
        const b = JSON.parse(Buffer.concat(chunks).toString());
        const id = `S${yt.posted.length + 1}`;
        yt.posted.push({ id, ...b });
        return res.end(id);
      }
      // x.com, under /x.
      if (p === '/x/login') return html(`<!doctype html><h1>Iniciar sesión en X</h1><script>setTimeout(() => { document.cookie = 'auth_token=abc; path=/; max-age=86400'; }, 300);</script>`);
      if (p === '/x/home') return html(`<!doctype html><a data-testid="AppTabBar_Profile_Link" href="/cuenta">Perfil</a>${FILLER}`);
      if (p === '/x/compose/post') return html(X_COMPOSE.replace('IGNORE_FIRST', String(xs.ignoreFirst)));
      if (p === '/x/cuenta') return html(X_PROFILE());
      if (p === '/x/posted' && req.method === 'POST') {
        xs.posted.push(JSON.parse(Buffer.concat(chunks).toString()).text);
        return res.end(String(900 + xs.posted.length - 1));
      }
      // A video's watch page on youtube.com: the player's data, the like button, and the comments, which load further down.
      if (p === '/ytweb/watch') {
        const v = url.searchParams.get('v');
        if (v === 'nada') return html(`<!doctype html><script>window.ytInitialPlayerResponse = { playabilityStatus: { status: 'ERROR' } };</script><h1>Este vídeo no está disponible</h1>`);
        return html(`<!doctype html><meta charset=utf-8><script>window.ytInitialPlayerResponse = { videoDetails: { videoId: '${v}', title: 'Mi primer Short', author: 'Cocina', viewCount: '1234' }, microformat: { playerMicroformatRenderer: { publishDate: '2026-11-18T10:00:00-08:00' } } };</script>
<h1>Mi primer Short</h1><like-button-view-model style="display:block"><button aria-label="Me gusta este vídeo junto con 1.256 personas más">1,2 K</button></like-button-view-model>
<div style="height:2500px">${FILLER}</div><div id=c></div>
<script>addEventListener('scroll', () => { if (scrollY > 300 && !c.innerHTML) setTimeout(() => (c.innerHTML = '<ytd-comments-header-renderer style="display:block"><h2 id="count">7 comentarios</h2></ytd-comments-header-renderer>'), 200); });</script>`);
      }
      // A post's page on x.com: its row of buttons says everything in its label; another one, only with the numbers on each button.
      const st = p.match(/^\/x\/(\w+)\/status\/(\d+)$/);
      if (st) {
        const art = (inner: string) => `<article data-testid="tweet"><div data-testid="User-Name"><a href="/${st[1]}">@${st[1]}</a></div><div data-testid="tweetText">Un post</div><a href="/${st[1]}/status/${st[2]}"><time datetime="2026-11-18T18:25:00.000Z">18 nov</time></a>${inner}</article>`;
        if (st[2] === '404') return html(`<!doctype html><h1>Hmm...this page doesn’t exist. Try searching for something else.</h1>${FILLER}`);
        if (st[1] === 'cuenta')
          return html(`<!doctype html><meta charset=utf-8>${FILLER}${art('<div role="group" aria-label="3 respuestas, 2 reposts, 10 Me gusta, 1 elemento guardado, 456 reproducciones"><button data-testid="reply">3</button></div>')}`);
        return html(`<!doctype html><meta charset=utf-8>${FILLER}${art('<div role="group" aria-label=""><button data-testid="reply"></button><button data-testid="retweet">15</button><button data-testid="unlike">1,2 K</button><button data-testid="bookmark"></button><a href="/otra/status/901/analytics" aria-label="12,5 mil reproducciones. Ver estadísticas">12,5 mil</a></div>')}`);
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.FOREMAN_YOUTUBE_URL = `${base}/yt`;
  process.env.FOREMAN_YOUTUBE_WEB_URL = `${base}/ytweb`;
  process.env.FOREMAN_X_URL = `${base}/x`;
  studioTesting.speed = 0.01;
  studioTesting.headless = true;
});
after(() => server.close());

function setup(channel: string | null = '@cocina') {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-videos-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  mkdirSync(join(dir, 'videos'));
  writeFileSync(join(dir, 'videos', 'corto.mp4'), mp4(30));
  writeFileSync(join(dir, 'videos', 'largo.mp4'), mp4(200));
  writeFileSync(join(dir, 'videos', 'cover.jpg'), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 3)]));
  const path = join(dir, 'foreman.json');
  const window = { from: '00:00', to: '23:59' };
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      timezone: 'Europe/Madrid',
      planners: ['lead'],
      agents: [
        { id: 'lead', name: 'Lead', description: 'x', prompt: 'x' },
        { id: 'dev', name: 'Dev', description: 'x', prompt: 'x' },
      ],
      plugins: { youtube: { agents: ['lead'], window, ...(channel ? { channel } : {}) }, x: { agents: ['lead'], window } },
    }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  return { dir, config, bus };
}

test('vídeos: cómo cuenta X, cuánto dura un MP4 y qué no acepta cada plataforma', () => {
  assert.equal(xLength('hola'), 4);
  assert.equal(xLength('mira https://example.com/una/ruta/muy/larga/de/verdad ya'), 5 + 23 + 3);
  assert.equal(xLength('🎬 ok'), 2 + 3);
  assert.equal(xLength('日本'), 4);
  assert.equal(mp4Seconds(mp4(30)), 30);
  assert.equal(mp4Seconds(Buffer.from('nada')), null);
  const { config } = setup();
  const yt = checkVideoPost(YOUTUBE, config, { title: 'Corto', video_title: 'Corto', description: 'Hola', video: 'videos/largo.mp4' });
  assert.match(yt.problems.join('\n'), /dura 200 s \(en YouTube, como mucho 180 s\)/);
  assert.match(checkVideoPost(YOUTUBE, config, { title: 'Corto', video: 'videos/corto.mp4' }).problems.join(), /falta «video_title», el título del Short/);
  assert.match(checkVideoPost(YOUTUBE, config, { title: 'T', video_title: 'Uno <b>', video: 'videos/corto.mp4' }).problems.join(), /no puede llevar < ni >/);
  assert.match(checkVideoPost(YOUTUBE, config, { title: 'T', video_title: 'Una\nlínea', video: 'videos/corto.mp4' }).problems.join(), /una sola línea/);
  assert.deepEqual(checkVideoPost(YOUTUBE, config, { title: 'Bien', video_title: 'Bien', description: 'Con #shorts', video: 'videos/corto.mp4' }).problems, []);
  assert.match(checkVideoPost(X, config, { title: 'Post', text: 'a'.repeat(281), video: 'videos/corto.mp4' }).problems.join(), /tiene 281 caracteres \(como mucho 280, contando como cuenta X\)/);
  assert.match(checkVideoPost(X, config, { title: 'Post', text: 'Hola', video: 'videos/largo.mp4' }).problems.join(), /como mucho 140 s/);
  // The channel: its @handle, its id or an address that carries either.
  const ch = (channel: string) => parsePlugins({ youtube: { channel } }, ['lead'], ['lead']).youtube!.channel;
  assert.equal(ch(`https://studio.youtube.com/channel/${CH}/videos/upload`), CH);
  assert.equal(ch(CH), CH);
  assert.equal(ch('https://www.youtube.com/@cocina'), '@cocina');
  assert.throws(() => ch('cocina'), /el @nombre del canal/);
  assert.deepEqual(parsePlugins({ youtube: { channel: '@cocina' }, x: { perDay: 3 } }, ['lead'], ['lead']), {
    youtube: { agents: ['lead'], window: { from: '19:00', to: '20:00' }, perDay: 1, channel: '@cocina' },
    x: { agents: ['lead'], window: { from: '19:00', to: '20:00' }, perDay: 3 },
  });
});

test('vídeos: las herramientas de YouTube y X, solo para sus agentes; la petición y su aprobación', () => {
  const { bus, config } = setup();
  const names = (agent: string) => tools(bus, { agent, ticketId: ticket(bus, { from: 'human', to: agent }).id }).map((t) => t.name);
  assert.ok(names('lead').includes('youtube_submit') && names('lead').includes('x_publish_now'));
  assert.ok(!names('dev').some((n) => n.startsWith('youtube_') || n.startsWith('x_')));
  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  assert.match(call('youtube_standard', {}), /- title: un nombre corto[\s\S]*No se publica\.\n- video_title: El título del Short[\s\S]*- description \(opcional\)/);
  assert.throws(() => call('youtube_submit', { title: 'Uno', video_title: 'Uno', video: 'videos/corto.mp4' }), /la cuenta de YouTube del proyecto no está conectada/);
  assert.equal(readVideoSecret(config, 'youtube'), null);
});

test('vídeos: YouTube inicia sesión, publica un Short público y no para niños, y nunca dos veces', { skip: !findChrome() && 'sin Chrome' }, async () => {
  const { bus, config } = setup();
  const pub = new VideoPublisher(bus, YOUTUBE, () => config.plugins.youtube ?? null, () => {});
  const until = async (f: () => boolean) => {
    const end = Date.now() + 60_000;
    while (!f()) {
      if (Date.now() > end) throw new Error('no llega');
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  pub.login('Mi canal');
  await until(() => !pub.activity);
  assert.equal(pub.lastLogin?.ok, true, pub.lastLogin?.message);
  assert.equal(readVideoSecret(config, 'youtube')?.account, '@Mi canal');

  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  const description = 'Un Short de prueba\ncon dos líneas #shorts';
  call('youtube_submit', { title: 'Mi primer Short', video_title: 'Mi primer Short', description, video: 'videos/corto.mp4', cover: 'videos/cover.jpg' });
  pub.approve(1);
  pub.approvals.set(1, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  await pub.tick(Date.now());
  const a = pub.approvals.get(1)!;
  assert.equal(a.status, 'published', JSON.stringify(a.result));
  assert.equal(a.result?.url, 'https://youtube.com/shorts/S1');
  // In the project's channel (found from its @handle), not in the one Studio opens by default.
  assert.deepEqual(yt.posted[0], { id: 'S1', title: 'Mi primer Short', description, vis: 'PUBLIC', kids: 'VIDEO_MADE_FOR_KIDS_NOT_MFK', channel: CH, thumb: 'cover.jpg' });
  assert.equal(a.result?.coverNote, undefined, 'con su miniatura');
  assert.match(bus.messages(t.id).at(-1)!.body, /YouTube: publicado «Mi primer Short»[\s\S]*https:\/\/youtube\.com\/shorts\/S1/);

  // A draft with the same title (an attempt that never published) doesn't count; a public one does.
  yt.drafts.push('Otro Short');
  call('youtube_submit', { title: 'Otro', video_title: 'Otro Short', video: 'videos/corto.mp4', cover: 'videos/cover.jpg' });
  pub.approve(2);
  yt.noThumb = true;
  yt.processing = true;
  pub.approvals.set(2, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  await pub.tick(Date.now());
  assert.equal(pub.approvals.get(2)!.status, 'published', JSON.stringify(pub.approvals.get(2)!.result));
  assert.equal(yt.posted.length, 2, 'el borrador no cuenta: se publica');
  yt.noThumb = false;
  yt.processing = false;
  // Studio offered no thumbnail for it: out without it, and the note says so.
  assert.equal(yt.posted[1].thumb, undefined);
  assert.match(String(pub.approvals.get(2)!.result?.coverNote), /no ofrece subir una miniatura a este Short/);
  assert.match(bus.messages(t.id).at(-1)!.body, /Sin tu miniatura: YouTube Studio no ofrece/);
  call('youtube_submit', { title: 'Repetido', video_title: 'Mi primer Short', video: 'videos/corto.mp4' });
  pub.approve(3);
  pub.approvals.set(3, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  await pub.tick(Date.now());
  assert.equal(pub.approvals.get(3)!.status, 'published');
  assert.equal(yt.posted.length, 2, 'nunca dos veces');
  assert.match(bus.messages(t.id).at(-1)!.body, /ya estaba en la cuenta/);

  // Its statistics, from its watch page: asked by the agent, read by serve's publisher with Chrome.
  const stats = (args: Record<string, unknown>) => {
    const run = tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === 'youtube_stats')!.run!(args);
    void pub.read();
    return run;
  };
  const out = await stats({ id: 1 });
  assert.match(out, /1 «Mi primer Short» \S+\/ytweb\/watch\?v=S1 \(de @Cocina, publicado 2026-11-18\): 1234 visualizaciones, 1256 me gusta, 7 comentarios\./);
  // Any video by its address; one that isn't there says so; and an address of another site isn't a video.
  assert.match(await stats({ url: 'https://youtu.be/otro' }), /watch\?v=otro .*1234 visualizaciones/);
  assert.match(await stats({ url: 'https://www.youtube.com/shorts/nada' }), /watch\?v=nada: no he podido leerlas: YouTube dice que ese vídeo no está disponible/);
  await assert.rejects(stats({ url: 'https://example.com/foto' }), /no es la dirección de un post de YouTube/);
  await assert.rejects(stats({ id: 999 }), /no existe la petición 999/);
});

test('vídeos: YouTube no publica sin saber el canal, ni en otro canal que el del proyecto', { skip: !findChrome() && 'sin Chrome' }, async () => {
  // Without a channel: nothing is asked or approved.
  {
    const { bus, config } = setup(null);
    const at = new Date().toISOString();
    writeVideoSecret(config, 'youtube', { account: '@x', connectedAt: at, checkedAt: at, sessionExpires: null, lastError: null });
    const t = ticket(bus, { from: 'human', to: 'lead' });
    const submit = tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === 'youtube_submit')!;
    assert.throws(() => submit.call({ title: 'Uno', video_title: 'Uno', video: 'videos/corto.mp4' }), /falta decir cuál es el canal de YouTube del proyecto/);
  }
  // A channel the account doesn't manage: Studio opens the other one, and it stops before uploading.
  const { bus, config } = setup('UC' + 'z'.repeat(22));
  const pub = new VideoPublisher(bus, YOUTUBE, () => config.plugins.youtube ?? null, () => {});
  pub.login('Mi canal');
  while (pub.activity) await new Promise((r) => setTimeout(r, 100));
  const t = ticket(bus, { from: 'human', to: 'lead' });
  tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === 'youtube_submit')!.call({ title: 'Ajeno', video_title: 'Un Short ajeno', video: 'videos/corto.mp4' });
  pub.approve(1);
  pub.approvals.set(1, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  const before = yt.posted.length;
  await pub.tick(Date.now());
  const a = pub.approvals.get(1)!;
  assert.equal(a.status, 'failed');
  assert.match(String(a.result?.error), new RegExp(`ha abierto el canal ${OTHER} y no el del proyecto \\(UCz+\\), así que no sigo`));
  assert.equal(yt.posted.length, before, 'no ha subido nada');
});

test('vídeos: X inicia sesión y publica el post con su vídeo, sin que las sugerencias de # cambien el texto, y nunca dos veces', { skip: !findChrome() && 'sin Chrome' }, async () => {
  const { bus, config } = setup();
  const pub = new VideoPublisher(bus, X, () => config.plugins.x ?? null, () => {});
  pub.login('cuenta');
  while (pub.activity) await new Promise((r) => setTimeout(r, 100));
  assert.equal(pub.lastLogin?.ok, true, pub.lastLogin?.message);

  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  const text = 'Vídeo nuevo #foreman\ncon otra línea #prueba';
  call('x_submit', { title: 'Post con vídeo', text, video: 'videos/corto.mp4', cover: 'videos/cover.jpg' });
  pub.approve(1);
  pub.approvals.set(1, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  await pub.tick(Date.now());
  const a = pub.approvals.get(1)!;
  assert.equal(a.status, 'published', JSON.stringify(a.result));
  // The space that closed the suggestions of #foreman stays at the end of its line; nothing else changes.
  assert.deepEqual(xs.posted, ['Vídeo nuevo #foreman \ncon otra línea #prueba']);
  assert.match(String(a.result?.url), /\/x\/cuenta\/status\/900$/);
  // X takes no thumbnail: it goes out anyway, and says so.
  assert.match(String(a.result?.coverNote), /X no deja poner miniatura/);

  // The same text again: it is already on the account, so nothing is posted.
  call('x_submit', { title: 'Otra vez', text, video: 'videos/corto.mp4' });
  pub.approve(2);
  pub.approvals.set(2, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  await pub.tick(Date.now());
  assert.equal(pub.approvals.get(2)!.status, 'published');
  assert.equal(xs.posted.length, 1, 'nunca dos veces');

  // A first click on «Post» that X doesn't take: it sees the post still there, and clicks once more.
  xs.ignoreFirst = true;
  call('x_submit', { title: 'Tercero', text: 'Otro vídeo distinto #otro', video: 'videos/corto.mp4' });
  pub.approve(3);
  pub.approvals.set(3, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  const t0 = Date.now();
  await pub.tick(Date.now());
  xs.ignoreFirst = false;
  assert.equal(pub.approvals.get(3)!.status, 'published', JSON.stringify(pub.approvals.get(3)!.result));
  assert.equal(xs.posted.at(-1), 'Otro vídeo distinto #otro', 'sin espacio al final ni sugerencia elegida');
  assert.equal(xs.posted.length, 2, 'una sola vez');
  assert.ok(Date.now() - t0 < 15_000, 'sin quedarse esperando a la persona');

  // Statistics: of one Foreman published (the label of its buttons), and of anyone's post by its address (each button).
  const stats = (args: Record<string, unknown>) => {
    const run = tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === 'x_stats')!.run!(args);
    void pub.read();
    return run;
  };
  assert.match(await stats({ id: 1 }), /1 «Post con vídeo» \S+\/x\/cuenta\/status\/900 \(de @cuenta, publicado 2026-11-18\): 456 visualizaciones, 10 me gusta, 2 reposts, 3 respuestas, 1 guardados\./);
  assert.match(await stats({ url: 'https://x.com/otra/status/901?s=20' }), /\/x\/otra\/status\/901 \(de @otra, publicado 2026-11-18\): 12\.500 visualizaciones, 1200 me gusta, 15 reposts, 0 respuestas, 0 guardados\./);
  assert.match(await stats({ url: 'https://twitter.com/otra/status/404' }), /no he podido leerlas: X dice que ese post no existe/);
  await assert.rejects(stats({ url: 'https://x.com/otra' }), /no es la dirección de un post de X/);
});
