import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { findChrome } from '../src/browser.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { checkWindow, parsePlugins } from '../src/plugins.ts';
import { localDate } from '../src/schedule.ts';
import { tiktokTesting } from '../src/tiktok-browser.ts';
import { checkVideo, pickSlot, readTtSecret, TikTokPublisher, ttLimits, videoKind, windowOf } from '../src/tiktok.ts';
import { ticket } from './helpers.ts';

const TZ = 'Europe/Madrid';
/** An MP4 as far as its first bytes go: what the standard reads. */
const mp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(200, 1)]);

// ── TikTok Studio, imitated on a local server ───────────────────────────────────────────────────

let server: Server;
const fake = { mode: 'ok' as 'ok' | 'captcha' | 'novis' | 'noai' | 'noloc' | 'jump', posted: [] as string[] };
const FILLER = '<p>' + 'Gestiona tus publicaciones y mira cómo van. '.repeat(15) + '</p>';
const UPLOAD = (mode: string) => `<!doctype html><meta charset=utf-8><title>TikTok Studio</title>
<h1>Subir vídeo</h1>${FILLER}
<input type=file accept="video/*" id=f style="display:none"><button id=pick>Seleccionar vídeo</button>
<div id=progress></div>
<div id=form style="display:none">
  <div style="position:relative">
    <div contenteditable="true" id=ed style="min-height:40px;border:1px solid #ccc">nombre-del-fichero.mp4</div>
    <!-- As on TikTok Studio: something over the description that a first click only takes away (it doesn't focus it). -->
    <div id=tip style="position:absolute;inset:0;background:rgba(255,255,255,0.01)">Añade una descripción</div>
  </div>
  ${mode === 'noloc' ? '' : '<div><span>Ubicación</span> <input id=loc placeholder="Buscar ubicaciones"><ul id=locs role=listbox></ul></div>'}
  <div class="cover-modal-section"><h4>Portada</h4><p>La portada se ve en tu perfil</p></div>
  <h3>Ajustes</h3><div><span>Cuándo publicar</span> <label><input type=radio checked> Ahora</label></div>
  ${mode === 'novis' ? '' : '<button id=more>Mostrar más</button><div id=adv style="display:none"><div><span>Quién puede ver esta publicación</span> <button id=vis aria-haspopup=listbox>Solo yo</button></div><ul id=opts style="display:none"><li role=option>Todo el mundo</li><li role=option>Amigos</li><li role=option>Solo yo</li></ul>' + (mode === 'noai' ? '' : '<div><span>Contenido generado por IA</span> <p>Añade esta etiqueta para indicar que el contenido se ha generado con IA.</p><div role=switch id=ai aria-checked=false style="width:30px;height:16px;background:#ccc"></div></div>') + '</div>'}
  <button id=editcover>Editar portada</button>
  <button id=post disabled>Publicar</button>
</div>
<script>
  // The video through its button and the chooser it opens; the description, key by key.
  let chosen = false, keys = 0, jumped = false;
  pick.onclick = () => { chosen = true; f.click(); };
  ed.addEventListener('keydown', () => keys++);
  // As on 24 November 2026: halfway through, the editor settles, drops the last letter and puts the cursor at the start.
  ed.addEventListener('input', () => {
    if (${JSON.stringify(mode)} !== 'jump' || jumped || ed.innerText.length < 12) return;
    jumped = true;
    ed.textContent = ed.innerText.slice(0, -1);
    const r = document.createRange(); r.setStart(ed.firstChild, 0); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  f.onchange = () => { let p = 0; const t = setInterval(() => { p += 25; progress.textContent = 'Subiendo ' + p + '%'; if (p >= 100) { clearInterval(t); progress.textContent = 'Subido'; form.style.display = ''; post.disabled = false; } }, 80); };
  const vis = document.getElementById('vis'), opts = document.getElementById('opts');
  if (vis) { vis.onclick = () => (opts.style.display = ''); opts.onclick = (e) => { vis.textContent = e.target.textContent; opts.style.display = 'none'; }; document.getElementById('more').onclick = () => (document.getElementById('adv').style.display = ''); }
  // The cover: a dialog with its tabs, the image input, a preview and «Confirmar».
  let coverSet = null;
  document.getElementById('tip').addEventListener('mousedown', (e) => { e.preventDefault(); e.target.remove(); });
  document.getElementById('editcover').onclick = () => {
    document.body.insertAdjacentHTML('beforeend', '<div role=dialog id=cdlg style="width:400px;height:300px"><h3>Editar portada</h3><button id=tsel>Seleccionar portada</button><button id=tup>Subir portada</button><div id=area></div><button id=cancel>Cancelar</button><button id=okc>Confirmar</button></div>');
    document.getElementById('tup').onclick = () => { document.getElementById('area').innerHTML = '<input type=file accept="image/png, image/jpeg" id=cin style="display:none">'; document.getElementById('cin').onchange = (e) => { coverSet = e.target.files[0].name + ':' + e.target.files[0].size; document.getElementById('area').insertAdjacentHTML('beforeend', '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width=50 height=80>'); }; };
    document.getElementById('cancel').onclick = () => document.getElementById('cdlg').remove();
    document.getElementById('okc').onclick = () => document.getElementById('cdlg').remove();
  };
  // The AI label: as on TikTok Studio, turning it on asks first in a dialog.
  const ai = document.getElementById('ai');
  if (ai) ai.onclick = () => {
    if (ai.getAttribute('aria-checked') === 'true') return ai.setAttribute('aria-checked', 'false');
    document.body.insertAdjacentHTML('beforeend', '<div role=dialog id=aidlg style="width:300px;height:150px"><h3>¿Activar la etiqueta de contenido generado por IA?</h3><button id=aino>Cancelar</button><button id=aiok>Activar</button></div>');
    document.getElementById('aino').onclick = () => document.getElementById('aidlg').remove();
    document.getElementById('aiok').onclick = () => { ai.setAttribute('aria-checked', 'true'); document.getElementById('aidlg').remove(); };
  };
  // The location: TikTok offers places for what is typed, and the one picked stays in the box.
  let place = null;
  const loc = document.getElementById('loc');
  if (loc) loc.oninput = () => {
    const q = loc.value.toLowerCase();
    document.getElementById('locs').innerHTML = q.length < 3 ? '' : ['Barcelona|Cataluña, España', 'Barcelonnette|Francia', 'Barcelos|Portugal'].filter((p) => p.toLowerCase().startsWith(q)).map((p) => '<li role=option>' + p.replace('|', '<br>') + '</li>').join('');
  };
  if (loc) document.getElementById('locs').onclick = (e) => { const li = e.target.closest('li'); place = li.innerText.split(String.fromCharCode(10)).join(', '); loc.value = li.firstChild.textContent; document.getElementById('locs').innerHTML = ''; };
  async function finish() { await fetch('/posted', { method: 'POST', body: JSON.stringify({ chosen, keys, caption: ed.innerText, vis: vis ? vis.textContent : null, cover: coverSet, ai: ai ? ai.getAttribute('aria-checked') === 'true' : null, place }) }); document.body.insertAdjacentHTML('beforeend', '<p>Tu vídeo se ha publicado</p>'); }
  post.onclick = () => {
    if (${JSON.stringify(mode)} === 'captcha') { document.body.insertAdjacentHTML('beforeend', '<div id="captcha-verify-container" style="width:300px;height:200px">Verifica para continuar</div>'); setTimeout(() => { document.getElementById('captcha-verify-container').remove(); finish(); }, 1500); return; }
    finish();
  };
</script>`;
// As TikTok Studio shows the list: an account with nothing yet says only that (a short page, as on 18 November 2026).
const CONTENT = () =>
  fake.posted.length
    ? `<!doctype html><meta charset=utf-8><h1>Publicaciones</h1>${FILLER}<ul>${fake.posted.map((c, i) => `<li><a href="/@cuenta/video/${1000 + i}"><span>${c.replace(/</g, '&lt;')}</span></a></li>`).join('')}</ul>`
    : `<!doctype html><meta charset=utf-8><div>Visualizaciones Me gusta Comentarios Política de privacidad</div><h2>Aún no hay publicaciones</h2><p>Tus vídeos publicados y programados se mostrarán aquí.</p><button>Cargar el primer vídeo</button>`;

let base = '';
before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const html = (s: string) => (res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), res.end(s));
      if (url.pathname === '/login') return html(`<!doctype html><h1>Inicia sesión</h1><script>setTimeout(() => { document.cookie = 'sessionid=abc123; path=/; max-age=86400'; }, 300);</script>`);
      if (url.pathname === '/tiktokstudio/upload') return html(UPLOAD(fake.mode));
      if (url.pathname === '/tiktokstudio/content') return html(CONTENT());
      if (url.pathname === '/posted' && req.method === 'POST') {
        const { caption, vis, cover, ai, place, chosen, keys } = JSON.parse(Buffer.concat(chunks).toString());
        (fake as any).lastChosen = chosen;
        (fake as any).lastKeys = keys;
        (fake as any).lastCover = cover;
        (fake as any).lastPlace = place;
        (fake as any).lastAi = ai;
        fake.posted.push(caption);
        (fake as any).lastVis = vis;
        return res.end('ok');
      }
      // A video's page: the data it carries (as tiktok.com), or only the counters on screen; one that isn't there says so.
      const vm = url.pathname.match(/^\/@([\w.]+)\/video\/(\d+)$/);
      if (vm) {
        if (vm[2] === '9') return html(`<!doctype html><meta charset=utf-8><h1>Este vídeo no está disponible</h1>${FILLER}`);
        if (vm[1] === 'cuenta') {
          const data = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { id: vm[2], desc: 'Hola', createTime: 1795378800, author: { uniqueId: 'cuenta' }, stats: { playCount: 5321, diggCount: 410, commentCount: 12, shareCount: 7, collectCount: 30 }, statsV2: { playCount: '5321', diggCount: '410', commentCount: '12', shareCount: '7', collectCount: '30', repostCount: '2' } } } } } };
          return html(`<!doctype html><meta charset=utf-8><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>${FILLER}`);
        }
        return html(`<!doctype html><meta charset=utf-8>${FILLER}<strong data-e2e="like-count">1,2 K</strong><strong data-e2e="comment-count">85</strong><strong data-e2e="share-count">3</strong><strong data-e2e="undefined-count">40</strong>`);
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.FOREMAN_TIKTOK_URL = base;
  tiktokTesting.speed = 0.01;
  tiktokTesting.headless = true;
  ttLimits.captchaMs = 30_000;
});
after(() => server.close());

function setup(window = { from: '19:00', to: '20:00' }) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-tiktok-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  mkdirSync(join(dir, 'videos'));
  writeFileSync(join(dir, 'videos', 'uno.mp4'), mp4());
  writeFileSync(join(dir, 'videos', 'nota.txt'), 'hola');
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', timezone: TZ, planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }], plugins: { tiktok: { agents: ['lead'], window } } }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  const changes: number[] = [];
  const pub = new TikTokPublisher(bus, () => config.plugins.tiktok ?? null, () => changes.push(1));
  return { dir, config, bus, pub };
}

// ── When it goes out ────────────────────────────────────────────────────────────────────────────

test('tiktok: cada vídeo sale a una hora al azar dentro de la franja, uno al día, nunca a la misma hora', () => {
  const w = { from: '19:00', to: '20:00' };
  const now = Date.parse('2026-11-20T09:00:00Z'); // 10:00 in Madrid
  const at = (iso: string) => new Date(iso).toLocaleTimeString('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const first = pickSlot({ window: w, perDay: 1, tz: TZ, taken: [], day: null, nowMs: now, rand: () => 0.5 });
  assert.equal(localDate(Date.parse(first), TZ), '2026-11-20');
  assert.equal(at(first), '19:30');
  // That day is taken: the next one.
  const second = pickSlot({ window: w, perDay: 1, tz: TZ, taken: [first], day: null, nowMs: now, rand: () => 0.25 });
  assert.equal(localDate(Date.parse(second), TZ), '2026-11-21');
  // Never the time of the latest ones: 0.5 again would be 19:30, so it takes the next draw.
  const draws = [0.5, 0.51, 0.9];
  const third = pickSlot({ window: w, perDay: 1, tz: TZ, taken: [first], day: null, nowMs: now, rand: () => draws.shift()! });
  // Always the same draw (taken): it still finds a free minute.
  assert.ok(pickSlot({ window: w, perDay: 1, tz: TZ, taken: [first], day: null, nowMs: now, rand: () => 0.5 }));
  assert.equal(at(third), '19:54');
  // Late in the day: at least 10 minutes from now; past the window, tomorrow.
  const late = Date.parse('2026-11-20T18:45:00Z'); // 19:45 in Madrid
  const soon = pickSlot({ window: w, perDay: 1, tz: TZ, taken: [], day: null, nowMs: late, rand: () => 0 });
  assert.equal(at(soon), '19:55');
  const after8 = pickSlot({ window: w, perDay: 1, tz: TZ, taken: [], day: null, nowMs: Date.parse('2026-11-20T19:30:00Z'), rand: () => 0 });
  assert.equal(localDate(Date.parse(after8), TZ), '2026-11-21');
  // A day asked for, and many in a row: all inside the window, all different.
  assert.equal(localDate(Date.parse(pickSlot({ window: w, perDay: 1, tz: TZ, taken: [], day: '2026-12-01', nowMs: now })), TZ), '2026-12-01');
  const taken: string[] = [];
  for (let i = 0; i < 20; i++) taken.push(pickSlot({ window: w, perDay: 1, tz: TZ, taken, day: null, nowMs: now }));
  // Never near the time of the last week's: at least 4 minutes from each of the 7 before.
  const minute = (t: string) => Number(at(t).slice(0, 2)) * 60 + Number(at(t).slice(3));
  taken.forEach((t, i) => taken.slice(Math.max(0, i - 7), i).forEach((p) => assert.ok(Math.abs(minute(p) - minute(t)) >= 4, `${at(t)} cerca de ${at(p)}`)));
  for (const t of taken) {
    const { start, end } = windowOf(Date.parse(t), w, TZ);
    assert.ok(Date.parse(t) >= start && Date.parse(t) < end, `${t} dentro de la franja`);
  }
  assert.equal(new Set(taken.map((t) => localDate(Date.parse(t), TZ))).size, 20, 'uno al día');
});

test('tiktok: la franja y el vídeo se comprueban', () => {
  assert.deepEqual(parsePlugins({ tiktok: true }, ['lead'], ['lead']).tiktok, { agents: ['lead'], window: { from: '19:00', to: '20:00' }, perDay: 1, aiLabel: true });
  assert.throws(() => checkWindow({ from: '20:00', to: '19:00' }), /al menos un cuarto de hora después/);
  assert.throws(() => checkWindow({ from: '7pm', to: '8pm' }), /HH:MM/);
  assert.throws(() => parsePlugins({ tiktok: { perDay: 0 } }, ['lead'], ['lead']), /de 1 a 10/);
  assert.equal(parsePlugins({ tiktok: { aiLabel: true } }, ['lead'], ['lead']).tiktok!.aiLabel, true, 'sus vídeos llevan contenido hecho con IA');
  assert.equal(parsePlugins({ tiktok: { aiLabel: false } }, ['lead'], ['lead']).tiktok!.aiLabel, false);
  assert.equal(parsePlugins({ tiktok: {} }, ['lead'], ['lead']).tiktok!.aiLabel, true, 'sin decir nada, la etiqueta se pone');
  assert.throws(() => parsePlugins({ tiktok: { aiLabel: 'sí' } }, ['lead'], ['lead']), /aiLabel/);
  assert.equal(parsePlugins({ tiktok: { location: ' Barcelona ' } }, ['lead'], ['lead']).tiktok!.location, 'Barcelona');
  assert.equal(videoKind(mp4()), 'mp4');
  assert.equal(videoKind(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  ')])), 'mov');
  assert.equal(videoKind(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0])), 'webm');
  assert.equal(videoKind(Buffer.from('hola mundo, nada')), null);
  const { config } = setup();
  const ok = checkVideo(config, { title: 'Uno', caption: 'Hola #tiktok', video: 'videos/uno.mp4', day: '2099-01-01' });
  assert.deepEqual(ok.problems, []);
  const bad = checkVideo(config, { title: '', caption: '', video: 'videos/nota.txt', day: '2020-01-01' });
  assert.deepEqual(bad.problems, ['falta «title», un nombre corto para reconocerlo', 'falta «caption», el texto exacto que se publica, hashtags incluidos', '«day: 2020-01-01» ya ha pasado', 'videos/nota.txt no es un vídeo MP4, MOV ni WebM']);
  assert.match(checkVideo(config, { title: 'x', caption: 'x', video: '../../etc/passwd' }).problems.join(), /no existe|no está dentro/);
});

test('tiktok: el agente lo pide, la persona lo aprueba y Foreman elige la hora; si Foreman no estaba en marcha, pasa a la siguiente franja', async () => {
  const { bus, config, pub } = setup();
  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  assert.throws(() => call('tiktok_submit', { title: 'Uno', caption: 'Hola', video: 'videos/uno.mp4' }), /no está conectada/);
  // As if she had signed in.
  const { writeTtSecret } = await import('../src/tiktok.ts');
  writeTtSecret(config, { account: '@cuenta', connectedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), sessionExpires: null, lastError: null });
  assert.match(call('tiktok_submit', { title: 'Uno', caption: 'Hola #fyp', video: 'videos/uno.mp4', ref: 'v1' }), /petición 1[\s\S]*a una hora al azar entre las 19:00 y las 20:00/);
  assert.match(call('tiktok_standard', {}), /La hora no la eliges/);
  // Someone changes Foreman's copy after the request: what she'd approve isn't what was asked for.
  const copy = join(config.db, '..', 'plugins', 'tiktok', '1', 'video.mp4');
  const good = readFileSync(copy);
  writeFileSync(copy, Buffer.concat([good, Buffer.from('cambiado')]));
  assert.throws(() => pub.approve(1), /han cambiado desde que se pidió/);
  writeFileSync(copy, good);
  const a = pub.approve(1);
  assert.ok(a.slot);
  const { start, end } = windowOf(Date.parse(a.slot!), { from: '19:00', to: '20:00' }, TZ);
  assert.ok(Date.parse(a.slot!) >= start && Date.parse(a.slot!) < end);
  assert.match(bus.messages(t.id).at(-1)!.body, /ha aprobado «Uno»[\s\S]*Foreman lo publica el/);
  assert.match(call('tiktok_status', {}), /Cuenta: @cuenta[\s\S]*Próximos:\n- 1 «Uno»/);
  // Foreman wasn't running in its window: to the next one, not at an odd hour.
  pub.enabled = true;
  await pub.tick(end + 3600_000);
  const moved = pub.approvals.get(1)!;
  assert.equal(moved.status, 'approved');
  assert.ok(Date.parse(moved.slot!) > end, 'a otra franja');
  assert.match(bus.messages(t.id).at(-1)!.body, /no salió a su hora porque Foreman no estaba en marcha/);
  // A new request with the same ref replaces it, approved or not, while it hasn't gone out.
  call('tiktok_submit', { title: 'Uno bis', caption: 'Hola otra vez', video: 'videos/uno.mp4', ref: 'v1' });
  assert.equal(pub.approvals.get(1)!.status, 'withdrawn');
  assert.equal(pub.approvals.get(2)!.status, 'pending');
  pub.reject(2, 'Más corto');
  assert.match(bus.messages(t.id).at(-1)!.body, /Motivo: Más corto/);
});

// ── Publishing, with Chrome against the imitation ───────────────────────────────────────────────

test('tiktok: inicia sesión, publica escribiendo el texto y poniéndolo en «Todos», nunca dos veces, espera al CAPTCHA y para con una captura', { skip: !findChrome() && 'sin Chrome' }, async () => {
  const { bus, config, pub } = setup();
  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  const until = async (f: () => boolean, ms = 60_000) => {
    const end = Date.now() + ms;
    while (!f()) {
      if (Date.now() > end) throw new Error('no llega');
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  // Signing in: Chrome on the login page; the session shows up and it closes by itself.
  pub.login('cuenta');
  await until(() => !pub.activity);
  assert.equal(pub.lastLogin?.ok, true, pub.lastLogin?.message);
  assert.equal(readTtSecret(config)?.account, '@cuenta');

  const caption = 'Primer vídeo 🎬 de prueba\ncon dos líneas #foreman #prueba';
  const publishNow = async (id: number) => {
    pub.approve(id);
    // Its time is a random one tonight: brought forward for the test.
    pub.approvals.set(id, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
    await pub.tick(Date.now());
  };
  // The whole day as its window, so «now» is inside it whenever the test runs.
  config.plugins.tiktok!.window = { from: '00:00', to: '23:59' };

  call('tiktok_submit', { title: 'Uno', caption, video: 'videos/uno.mp4' });
  await publishNow(1);
  let a = pub.approvals.get(1)!;
  assert.equal(a.status, 'published', JSON.stringify(a.result));
  assert.deepEqual(fake.posted, [caption]);
  assert.equal((fake as any).lastVis, 'Todo el mundo', 'lo ha puesto en «Todo el mundo»');
  assert.equal((fake as any).lastAi, true, 'sin decir nada, se pone la etiqueta de IA');
  assert.equal((fake as any).lastChosen, true, 'el vídeo, con su botón y el selector que abre');
  assert.ok((fake as any).lastKeys >= 30, `el texto, tecla a tecla (${(fake as any).lastKeys} teclas)`);
  assert.equal((fake as any).lastPlace, null, 'sin «location», sin ubicación');
  assert.match(String(a.result?.url), /\/@cuenta\/video\/1000$/);
  assert.match(bus.messages(t.id).at(-1)!.body, /publicado «Uno»/);
  assert.ok(!existsSync(join(config.db, '..', 'plugins', 'tiktok', '1')), 'la copia se borra');

  // The same caption again: it is already on the account, so nothing is uploaded.
  call('tiktok_submit', { title: 'Uno otra vez', caption, video: 'videos/uno.mp4' });
  await publishNow(2);
  a = pub.approvals.get(2)!;
  assert.equal(a.status, 'published');
  assert.equal(fake.posted.length, 1, 'nunca dos veces');
  assert.match(bus.messages(t.id).at(-1)!.body, /ya estaba en la cuenta/);

  // A verification after «Publicar»: it waits (with a notice) until it's solved, then it's out.
  fake.mode = 'captcha';
  call('tiktok_submit', { title: 'Dos', caption: 'Segundo vídeo', video: 'videos/uno.mp4' });
  let sawCaptcha = false;
  const watch = setInterval(() => (sawCaptcha ||= !!pub.summary().captcha), 50);
  await publishNow(3);
  clearInterval(watch);
  assert.equal(pub.approvals.get(3)!.status, 'published', JSON.stringify(pub.approvals.get(3)!.result));
  assert.ok(sawCaptcha, 'avisa de la verificación mientras espera');

  // A project whose videos are made with AI: the label goes on (TikTok keeps unlabelled AI out of «Para ti»).
  fake.mode = 'ok';
  // And located in Barcelona: the place TikTok offers for it, not one that only starts the same.
  config.plugins.tiktok!.aiLabel = true;
  config.plugins.tiktok!.location = 'Barcelona';
  call('tiktok_submit', { title: 'Con IA', caption: 'Vídeo hecho con IA', video: 'videos/uno.mp4' });
  await publishNow(4);
  assert.equal(pub.approvals.get(4)!.status, 'published', JSON.stringify(pub.approvals.get(4)!.result));
  assert.equal((fake as any).lastAi, true, 'ha activado «Contenido generado por IA» y ha confirmado');
  assert.equal((fake as any).lastPlace, 'Barcelona, Cataluña, España');

  // No location box on the page: it goes out anyway, and says it went without it.
  config.plugins.tiktok!.aiLabel = false;
  fake.mode = 'noloc';
  call('tiktok_submit', { title: 'Sin sitio', caption: 'Vídeo sin ubicación', video: 'videos/uno.mp4' });
  await publishNow(5);
  a = pub.approvals.get(5)!;
  assert.equal(a.status, 'published', JSON.stringify(a.result));
  assert.match(String(a.result?.warnings), /sin la ubicación «Barcelona»/);
  assert.equal((fake as any).lastAi, false, 'con «aiLabel: false», la etiqueta no se toca');
  assert.match(bus.messages(t.id).at(-1)!.body, /sin la ubicación «Barcelona»/);
  config.plugins.tiktok!.location = undefined;

  // The page isn't what it expects: it stops before «Publicar», with a screenshot.
  config.plugins.tiktok!.aiLabel = false;
  fake.mode = 'novis';
  call('tiktok_submit', { title: 'Tres', caption: 'Tercer vídeo', video: 'videos/uno.mp4' });
  await publishNow(6);
  a = pub.approvals.get(6)!;
  assert.equal(a.status, 'failed');
  assert.match(String(a.result?.error), /no encuentro dónde se elige quién puede ver el vídeo\. En «Ajustes» pone: «[^»]*Ajustes Cuándo publicar Ahora[^»]*» \(hay una captura/);
  assert.equal(a.result?.clickedAt, undefined, 'no llegó a pulsar Publicar');
  assert.equal(fake.posted.length, 4);
  assert.ok(existsSync(pub.file(6, 'shot').path));

  // With «aiLabel» and no label on the page: it doesn't go out unlabelled.
  config.plugins.tiktok!.aiLabel = true;
  fake.mode = 'noai';
  call('tiktok_submit', { title: 'Cuatro', caption: 'Cuarto vídeo', video: 'videos/uno.mp4' });
  await publishNow(7);
  a = pub.approvals.get(7)!;
  assert.equal(a.status, 'failed');
  assert.match(String(a.result?.error), /no encuentro la etiqueta «Contenido generado por IA»/);
  assert.equal(fake.posted.length, 4, 'sin la etiqueta no se publica');

  // The editor moves the cursor to the start and drops a letter while it is typed (24 November 2026):
  // the cursor goes back to the end, and the text, typed again, goes out as approved.
  fake.mode = 'jump';
  const long = 'mañana entro a las 7 con una escoba 💀 #broma #ia #humor #trabajo';
  call('tiktok_submit', { title: 'Cinco', caption: long, video: 'videos/uno.mp4' });
  await publishNow(8);
  a = pub.approvals.get(8)!;
  assert.equal(a.status, 'published', JSON.stringify(a.result));
  assert.equal(fake.posted.at(-1), long);
  config.plugins.tiktok!.aiLabel = false;
  fake.mode = 'ok';
});

test('tiktok: lo que se sube es lo que se comprobó, desde una copia que los agentes no tocan', { skip: !findChrome() && 'sin Chrome' }, async () => {
  const { bus, config, pub } = setup();
  const { writeTtSecret, ttProfile } = await import('../src/tiktok.ts');
  writeTtSecret(config, { account: '@cuenta', connectedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), sessionExpires: null, lastError: null });
  const t = ticket(bus, { from: 'human', to: 'lead' });
  tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === 'tiktok_submit')!.call({ title: 'Sellado', caption: 'Vídeo sellado', video: 'videos/uno.mp4' });
  pub.approve(1);
  config.plugins.tiktok!.window = { from: '00:00', to: '23:59' };
  pub.approvals.set(1, 'approved', { slot: new Date(Date.now() - 1000).toISOString() });
  // Changed after she approved it: it doesn't go out, and nothing is uploaded.
  const copy = join(config.db, '..', 'plugins', 'tiktok', '1', 'video.mp4');
  writeFileSync(copy, Buffer.concat([readFileSync(copy), Buffer.from('x')]));
  const before = fake.posted.length;
  await pub.tick(Date.now());
  assert.equal(pub.approvals.get(1)!.status, 'failed');
  assert.match(String(pub.approvals.get(1)!.result?.error), /ha cambiado desde que la aprobaste/);
  assert.equal(fake.posted.length, before);
  void ttProfile;
});

test('tiktok: «publícalo ya» con permiso de la persona sale enseguida aunque esté fuera de la franja', { skip: !findChrome() && 'sin Chrome' }, async () => {
  const { bus, config, pub } = setup();
  const { writeTtSecret } = await import('../src/tiktok.ts');
  const { Permissions } = await import('../src/permissions.ts');
  writeTtSecret(config, { account: '@cuenta', connectedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), sessionExpires: null, lastError: null });
  // A window that has just gone by: a usual video would move to tomorrow's.
  const past = new Date(Date.now() - 2 * 3600_000).toLocaleTimeString('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const pastEnd = new Date(Date.now() - 3600_000).toLocaleTimeString('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  if (past < pastEnd) config.plugins.tiktok!.window = { from: past, to: pastEnd };
  const t = ticket(bus, { from: 'human', to: 'lead' });
  bus.startRun(t.id);
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  // Signed in, as in the test above (the imitation's login sets the cookie).
  pub.login('cuenta');
  while (pub.activity) await new Promise((r) => setTimeout(r, 100));
  const caption = `Ahora mismo ${Date.now()}`;
  // With its cover: a JPEG of the project, which goes up through «Editar portada».
  writeFileSync(join(config.root, 'videos', 'cover.jpg'), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 3)]));
  call('tiktok_submit', { title: 'Ya', caption, video: 'videos/uno.mp4', cover: 'videos/cover.jpg', now: true });
  assert.equal(bus.ticket(t.id).awaiting, 'permission');
  const perms = new Permissions(bus);
  perms.on('tiktok_publish_now', (p) => pub.publishNow(p));
  perms.decide(1, true);
  pub.enabled = true;
  await pub.tick(Date.now());
  const a = pub.approvals.get(1)!;
  assert.equal(a.status, 'published', JSON.stringify(a.result));
  assert.ok(fake.posted.includes(caption));
  assert.equal((fake as any).lastCover, 'cover.jpg:504', 'con su miniatura');
  assert.equal(a.result?.coverNote, undefined);
});

test('tiktok: uno que falló se da por publicado (con su enlace) o se cancela, y no se vuelve a intentar', async () => {
  const { bus, config, pub } = setup();
  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  const { writeTtSecret } = await import('../src/tiktok.ts');
  writeTtSecret(config, { account: '@cuenta', connectedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), sessionExpires: null, lastError: null });
  call('tiktok_submit', { title: 'Uno', caption: 'Hola', video: 'videos/uno.mp4', ref: 'v1' });
  call('tiktok_submit', { title: 'Dos', caption: 'Adiós', video: 'videos/uno.mp4', ref: 'v2' });
  assert.throws(() => pub.settle(1, 'cancel'), /solo se cierra así un vídeo que falló/);
  for (const id of [1, 2]) pub.approvals.set(pub.approve(id).id, 'failed', { result: { error: 'no ha salido el aviso' } });

  const a = pub.settle(1, 'published', 'https://www.tiktok.com/@cuenta/video/123');
  assert.deepEqual([a.status, a.result?.url, a.result?.byHand], ['published', 'https://www.tiktok.com/@cuenta/video/123', true]);
  assert.match(bus.messages(t.id).at(-1)!.body, /ya está publicado: https:\/\/www\.tiktok\.com\/@cuenta\/video\/123[\s\S]*no lo vuelve a intentar/);
  assert.equal(existsSync(join(config.db, '..', 'plugins', 'tiktok', '1')), false, 'la copia se borra');

  assert.equal(pub.settle(2, 'published', 'javascript:alert(1)').result?.url, null, 'solo enlaces http(s)');
  pub.approvals.set(2, 'failed', { result: { error: 'x' } });
  assert.equal(pub.settle(2, 'cancel').status, 'withdrawn');
  assert.match(bus.messages(t.id).at(-1)!.body, /ha cancelado «Dos»/);
  assert.equal(pub.summary().failed.length, 0, 'ya no sale como fallido');
  assert.throws(() => pub.retry(2), /solo se reintenta/);
});

test('tiktok: las estadísticas de un vídeo, de los publicados por Foreman (aunque no guardara su enlace) o de cualquiera por su dirección', { skip: !findChrome() && 'sin Chrome' }, async () => {
  const { bus, config, pub } = setup();
  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === name)!.call(args);
  const { writeTtSecret } = await import('../src/tiktok.ts');
  const stats = (args: Record<string, unknown>) => {
    const run = tools(bus, { agent: 'lead', ticketId: t.id }).find((x) => x.name === 'tiktok_stats')!.run!(args);
    void pub.read();
    return run;
  };
  await assert.rejects(stats({ url: 'https://www.tiktok.com/@otra/video/77' }), /la cuenta de TikTok del proyecto no está conectada/);
  writeTtSecret(config, { account: '@cuenta', connectedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), sessionExpires: null, lastError: null });
  call('tiktok_submit', { title: 'Uno', caption: 'Un vídeo con estadísticas', video: 'videos/uno.mp4', ref: 'v1' });
  await assert.rejects(stats({ id: 1 }), /la petición 1 no está publicada/);
  // Published without its address: the account's list has it (and from then on it is kept).
  fake.posted.length = 0;
  fake.posted.push('Un vídeo con estadísticas');
  pub.approvals.set(1, 'published', { result: { publishedAt: new Date().toISOString(), url: null } });
  const out = await stats({ ref: 'v1' });
  assert.match(out, /1 «Uno» \S+\/@cuenta\/video\/1000 \(de @cuenta, publicado 2026-11-22\): 5321 visualizaciones, 410 me gusta, 12 comentarios, 7 compartidos, 30 guardados, 2 reposts\./);
  assert.match(String(pub.approvals.get(1)!.result?.url), /\/@cuenta\/video\/1000$/);
  // Anyone's, by its address: the counters on screen.
  assert.match(await stats({ url: 'https://www.tiktok.com/@otra/video/77?lang=es' }), /\/@otra\/video\/77: 1200 me gusta, 85 comentarios, 3 compartidos, 40 guardados\./);
  assert.match(await stats({ url: 'https://www.tiktok.com/@otra/video/9' }), /no he podido leerlas: TikTok dice que ese vídeo no está disponible/);
  await assert.rejects(stats({ url: 'https://www.tiktok.com/@otra' }), /no es la dirección de un post de TikTok/);
  assert.equal(pub.activity, null);
});

test('tiktok: la etiqueta de IA y la ubicación se guardan desde el panel, y se quedan al cambiar lo demás', async () => {
  const { setPlugin } = await import('../src/settings.ts');
  const { dir } = setup();
  const path = join(dir, 'foreman.json');
  setPlugin(path, 'tiktok', { agents: ['lead'], aiLabel: true, location: ' Barcelona ' });
  assert.deepEqual([loadConfig(path).plugins.tiktok!.aiLabel, loadConfig(path).plugins.tiktok!.location], [true, 'Barcelona']);
  setPlugin(path, 'tiktok', { agents: ['lead'], perDay: 3 });
  assert.deepEqual([loadConfig(path).plugins.tiktok!.aiLabel, loadConfig(path).plugins.tiktok!.location], [true, 'Barcelona'], 'se quedan');
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).plugins.tiktok.aiLabel, undefined, 'activada es lo de siempre: no se escribe');
  setPlugin(path, 'tiktok', { agents: ['lead'], aiLabel: false, location: '' });
  assert.deepEqual([loadConfig(path).plugins.tiktok!.aiLabel, loadConfig(path).plugins.tiktok!.location], [false, undefined]);
  setPlugin(path, 'tiktok', { agents: ['lead'], perDay: 2 });
  assert.equal(loadConfig(path).plugins.tiktok!.aiLabel, false, 'apagada, se queda apagada');
});
