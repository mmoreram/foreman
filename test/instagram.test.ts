import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, before, test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { configFrom, loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { igTesting, InstagramPublisher, jpegSize, metaMessage, readIgSecret, writeStorage } from '../src/instagram.ts';
import { setPlugin } from '../src/settings.ts';
import { ticket } from './helpers.ts';

/** A JPEG as far as its header goes: what the standard reads (the size). */
function jpeg(width = 1080, height = 1350): Buffer {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]), sof, Buffer.from([0xff, 0xd9])]);
}

/** Instagram's API and the storage, both fake, on one local server. */
type Call = { method: string; path: string; params: Record<string, string> };
let server: Server;
let base = '';
const calls: Call[] = [];
const stored = new Map<string, Buffer>();
const fail = { publish: false, publishButOut: false, list: false, listOnceOut: 0, blocked: false };
/** What the fake account has published, and which containers went out. */
const published: { id: string; caption: string; permalink: string; timestamp: string }[] = [];
const outContainers = new Set<string>();
const captions = new Map<string, string>();

before(async () => {
  igTesting.pollMs = 1;
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const json = (v: unknown, status = 200) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(v)));
      if (url.pathname.startsWith('/up/')) {
        if (req.method === 'PUT') return stored.set(url.pathname, body), res.writeHead(200), res.end();
        if (req.method === 'DELETE') return stored.delete(url.pathname), res.writeHead(204), res.end();
        return res.writeHead(stored.has(url.pathname) ? 200 : 404), res.end();
      }
      const params = Object.fromEntries(req.method === 'POST' ? new URLSearchParams(body.toString()) : url.searchParams);
      calls.push({ method: req.method!, path: url.pathname, params });
      // Meta blocking the account behind the app: every call, reads too.
      if (fail.blocked) return json({ error: { message: 'API access blocked.', type: 'OAuthException', code: 200, error_subcode: 5258005 } }, 400);
      // «Facebook» (Unified Login): only its tokens, on its own host; then the same Instagram account endpoints.
      if (url.pathname.startsWith('/v27.0/')) {
        if (params.access_token !== 'unificado') return json({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400);
        if (url.pathname === '/v27.0/me/assigned_instagram_accounts') return json({ data: [{ id: '1784', username: 'cuenta.nueva' }] });
        if (url.pathname === '/v27.0/1784') return json({ followers_count: 7, media_count: 1 });
        url.pathname = url.pathname.replace('/v27.0/', '/v23.0/');
      } else if (params.access_token === 'unificado') return json({ error: { message: 'Cannot parse access token', code: 190 } }, 400);
      if (params.access_token === 'malo') return json({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400);
      if (url.pathname === '/refresh_access_token') return json({ access_token: 'renovado', expires_in: 5184000 });
      if (url.pathname === '/v23.0/me') return params.fields.startsWith('user_id') ? json({ user_id: '1784', username: 'rondalla.app' }) : json({ followers_count: 321, media_count: 12 });
      if (url.pathname === '/v23.0/me/media' || url.pathname === '/v23.0/1784/media' && req.method === 'GET')
        return fail.list || (fail.listOnceOut && published.length >= fail.listOnceOut) ? json({ error: { message: 'Application request limit reached', code: 4 } }, 400) : json({ data: [...published].reverse() });
      if (url.pathname === '/v23.0/1784/media') {
        const id = `c${calls.length}`;
        if (params.caption) captions.set(id, params.caption);
        return json({ id });
      }
      if (url.pathname === '/v23.0/1784/media_publish') {
        if (fail.publish) return json({ error: { message: 'Media not ready', code: 9007 } }, 400);
        if (outContainers.has(params.creation_id)) return json({ error: { message: 'The media has already been published', code: 9004 } }, 400);
        outContainers.add(params.creation_id);
        published.push({ id: 'm42', caption: captions.get(params.creation_id) ?? '', permalink: 'https://www.instagram.com/p/abc/', timestamp: new Date().toISOString() });
        // Meta's way of saying it didn't work when it did.
        if (fail.publishButOut) return json({ error: { message: 'Application request limit reached', code: 4 } }, 400);
        return json({ id: 'm42' });
      }
      if (url.pathname === '/v23.0/m42/insights') return json({ data: [{ name: 'reach', total_value: { value: 900 } }, { name: 'saved', values: [{ value: 7 }] }] });
      if (url.pathname === '/v23.0/m42') return json({ permalink: 'https://www.instagram.com/p/abc/', like_count: 50, comments_count: 4 });
      if (/^\/v23\.0\/c\d+$/.test(url.pathname)) return json({ status_code: outContainers.has(url.pathname.split('/').pop()!) ? 'PUBLISHED' : 'FINISHED' });
      json({ error: { message: `no sé ${url.pathname}` } }, 404);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.FOREMAN_INSTAGRAM_API = `${base}/v23.0`;
  process.env.FOREMAN_FACEBOOK_API = `${base}/v27.0`;
});
after(() => server.close());

function setup(plugins: unknown = { instagram: { agents: ['director'] } }) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ig-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: '.foreman/bus.db', planners: ['director'], plugins, agents: ['director', 'writer'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  const bus = new Bus(loadConfig(path));
  const ig = new InstagramPublisher(bus, () => bus.config.plugins.instagram ?? null, () => {});
  return { dir, path, bus, ig };
}

/** The project keeps its posts its own way: here, one folder per post with its images. */
function images(dir: string, folder: string, list: Buffer[] = [jpeg(), jpeg()]): string[] {
  mkdirSync(join(dir, folder), { recursive: true });
  return list.map((b, i) => {
    const rel = `${folder}/${i + 1}.jpg`;
    writeFileSync(join(dir, rel), b);
    return rel;
  });
}

const post = (imgs: string[], extra: Record<string, unknown> = {}) => ({ title: 'Tres paraules', caption: 'Tres paraules i a dormir. #contes', images: imgs, ...extra });
const tool = (bus: Bus, agent: string, name: string, ticketId?: number) => tools(bus, { agent, ticketId }).find((t) => t.name === name);
const copyOf = (dir: string, id: number) => join(dir, '.foreman/plugins/instagram', String(id));

test('instagram: la configuración del plugin, con sus valores por defecto y sus errores', () => {
  const file = '/p/foreman.json';
  const raw = (plugins: unknown) => ({ planners: ['lead'], plugins, agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) });
  assert.deepEqual(configFrom(raw({ instagram: {} }), file).plugins, { instagram: { agents: ['lead'] } });
  assert.deepEqual(configFrom(raw({ instagram: true }), file).plugins, { instagram: { agents: ['lead'] } });
  assert.deepEqual(configFrom(raw({ instagram: { agents: ['dev'] } }), file).plugins, { instagram: { agents: ['dev'] } });
  assert.deepEqual(configFrom(raw(undefined), file).plugins, {});
  assert.throws(() => configFrom(raw({ mastodon: {} }), file), /no hay ningún plugin «mastodon»/);
  assert.throws(() => configFrom(raw({ instagram: { agents: ['nadie'] } }), file), /no existe el agente «nadie»/);
});

test('instagram: qué es un post, y solo los agentes del plugin tienen sus herramientas', () => {
  const { dir, bus } = setup();
  assert.deepEqual(jpegSize(jpeg(1080, 1350)), { width: 1080, height: 1350 });
  assert.equal(jpegSize(Buffer.from('no')), null);
  assert.ok(!tool(bus, 'writer', 'instagram_submit', 1), 'writer no lo tiene');
  assert.ok(!tools(bus, { advisor: 'x' }).some((t) => t.name.startsWith('instagram_')), 'ni los consejeros');
  assert.match(tool(bus, 'director', 'instagram_standard')!.call({}), /guarda sus posts donde y como quiera[\s\S]*caption[\s\S]*images/);
  const check = tool(bus, 'director', 'instagram_check')!;
  assert.match(check.call(post(images(dir, 'cuentas/x/posts/a'))), /Cumple el estándar: 2 imágenes/);
  const outside = `../${basename(dir)}-fuera.jpg`;
  writeFileSync(join(dir, outside), jpeg());
  const bad = check.call({ title: '', caption: '#a '.repeat(31), slot: 'mañana', images: [...images(dir, 'b', [jpeg(1080, 1080), Buffer.from('x')]), outside, 'no.jpg'] });
  for (const want of [/falta «title»/, /31 hashtags/, /«slot: mañana»/, /b\/1\.jpg mide 1080×1080/, /b\/2\.jpg no es un JPEG/, /-fuera\.jpg no está dentro del proyecto/, /no existe la imagen no\.jpg/]) assert.match(bad, want);
});

test('instagram: pedir, aprobar lo que se vio y publicar a su hora; lo que pasa llega al ticket', async () => {
  const { dir, bus, ig } = setup();
  const t = ticket(bus, { from: 'human', to: 'director' });
  const imgs = images(dir, 'mis-posts/2026-11-20-tres');
  const submit = tool(bus, 'director', 'instagram_submit', t.id)!;
  const p = post(imgs, { slot: '2026-11-20T20:00:00+01:00', ref: 'mis-posts/2026-11-20-tres' });
  assert.throws(() => submit.call(p), /no está conectada/);
  await assert.rejects(ig.connect('malo'), /no acepta ese token: Invalid OAuth/);
  await ig.connect('bueno');
  assert.equal(readIgSecret(bus.config)?.username, 'rondalla.app');
  assert.equal(JSON.stringify(ig.view()).includes('bueno'), false, 'el token nunca sale al panel');
  assert.throws(() => submit.call({ ...p, images: [] }), /faltan las imágenes/);

  assert.match(submit.call(p), /Pedida la aprobación de «Tres paraules»: petición 1\./);
  const [pending] = ig.summary().pending;
  assert.equal(pending.ticketId, t.id);
  // What she approves is the copy made when it was asked for: changing the project's files doesn't touch it.
  const original = readFileSync(join(dir, imgs[0]));
  writeFileSync(join(dir, imgs[0]), Buffer.concat([jpeg(), Buffer.from('otra')]));
  const seen = ig.detail(pending.id);
  assert.deepEqual(seen.images, ['01.jpg', '02.jpg']);
  assert.deepEqual(ig.image(pending.id, '01.jpg'), original);
  assert.equal(seen.caption, 'Tres paraules i a dormir. #contes');
  assert.throws(() => ig.image(pending.id, '../../bus.db'), /no válida/);

  ig.enabled = false;
  // Foreman's copy changed after the request (agents can write by the database): not approved.
  const copied = join(bus.config.db, '..', 'plugins', 'instagram', String(pending.id), '01.jpg');
  writeFileSync(copied, Buffer.concat([original, Buffer.from('cambiado')]));
  assert.throws(() => ig.approve(pending.id), /han cambiado desde que se pidió/);
  writeFileSync(copied, original);
  ig.approve(pending.id);
  assert.match(bus.messages(t.id).at(-1)!.body, /ha aprobado «Tres paraules» \(petición 1, mis-posts\/2026-11-20-tres\)\. Foreman lo publica el 2026-11-20T20:00:00\+01:00/);

  ig.enabled = true;
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  await ig.tick(Date.parse('2026-11-20T18:00:00Z'));
  assert.equal(ig.approvals.get(pending.id)!.status, 'approved', 'antes de su hora, nada');
  await ig.tick(Date.parse('2026-11-20T19:01:00Z'));
  const done = ig.approvals.get(pending.id)!;
  assert.equal(done.status, 'published');
  assert.equal(done.result?.permalink, 'https://www.instagram.com/p/abc/');
  const carousel = calls.find((c) => c.params.media_type === 'CAROUSEL')!;
  assert.equal(carousel.params.caption, 'Tres paraules i a dormir. #contes');
  assert.equal(calls.filter((c) => c.params.is_carousel_item === 'true').length, 2);
  assert.equal(stored.size, 0, 'las imágenes se borran del almacenamiento después');
  assert.equal(existsSync(copyOf(dir, pending.id)), false, 'y la copia de Foreman también');
  assert.match(bus.messages(t.id).at(-1)!.body, /publicado «Tres paraules» \(petición 1, mis-posts\/2026-11-20-tres\) el .*: https:\/\/www\.instagram\.com\/p\/abc\/\. Apúntalo en el post\./);
  assert.equal(bus.ticket(t.id).status, 'backlog', 'una nota del sistema no despierta a nadie');
  assert.match(tool(bus, 'director', 'instagram_posts')!.call({}), /1 «Tres paraules» \(mis-posts\/2026-11-20-tres\) — publicado → https:\/\/www\.instagram\.com\/p\/abc\//);

  const stats = await tool(bus, 'director', 'instagram_stats', t.id)!.run!({ ref: 'mis-posts/2026-11-20-tres' });
  assert.match(stats, /1 «Tres paraules» \(mis-posts\/2026-11-20-tres\): like_count 50, comments_count 4, reach 900, saved 7/);
  // Any post of the account by its address (a reel's too); another account's can't be read.
  assert.match(await tool(bus, 'director', 'instagram_stats', t.id)!.run!({ url: 'https://www.instagram.com/reel/abc/?igsh=x' }), /de https:\/\/www\.instagram\.com\/p\/abc\/: like_count 50, comments_count 4, reach 900, saved 7/);
  await assert.rejects(tool(bus, 'director', 'instagram_stats', t.id)!.run!({ url: 'https://www.instagram.com/p/otro/' }), /no está entre los últimos 100 de @rondalla\.app/);
  await assert.rejects(tool(bus, 'director', 'instagram_stats', t.id)!.run!({ url: 'https://example.com/p/abc' }), /no es la dirección de un post de Instagram/);
  assert.match(await tool(bus, 'director', 'instagram_status')!.run!({}), /@rondalla\.app: 321 seguidores, 12 publicaciones/);
});

test('instagram: rechazar devuelve el motivo al agente; pedir otra vez sustituye; cancelar; un fallo se reintenta', async () => {
  const { dir, bus, ig } = setup();
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  await ig.connect('bueno');
  const t = ticket(bus, { from: 'human', to: 'director' });
  bus.closeTicket({ ticketId: t.id, body: 'Pedido.' });
  const submit = tool(bus, 'director', 'instagram_submit', t.id)!;
  const p = post(images(dir, 'p/uno', [jpeg()]), { ref: 'uno' });
  submit.call(p);
  const id = ig.summary().pending[0].id;
  assert.throws(() => ig.reject(id, ' '), /di por qué/);
  ig.reject(id, 'El caption es demasiado largo');
  const note = bus.messages(t.id).at(-1)!;
  assert.equal(note.author, 'human');
  assert.match(note.body, /rechazado «Tres paraules» \(petición 1, uno\)\. Motivo: El caption es demasiado largo/);
  assert.notEqual(bus.ticket(t.id).status, 'done', 'el ticket cerrado se reabre para que lo arregle');
  assert.equal(existsSync(copyOf(dir, id)), false);

  // Asked again with the same ref: the new request replaces the one waiting.
  submit.call(p);
  const second = ig.summary().pending[0].id;
  assert.match(submit.call({ ...p, caption: 'Más corto.' }), /sustituye a 2/);
  assert.equal(ig.approvals.get(second)!.status, 'withdrawn');
  assert.equal(ig.summary().pending.length, 1);
  const third = ig.summary().pending[0].id;

  // It fails to go out: she sees it and retries.
  fail.publish = true;
  ig.approve(third);
  await ig.tick();
  assert.equal(ig.approvals.get(third)!.status, 'failed');
  assert.match(ig.summary().failed[0].error, /Media not ready/);
  fail.publish = false;
  ig.retry(third);
  await ig.tick();
  assert.equal(ig.approvals.get(third)!.status, 'published');
  assert.equal(ig.summary().failed.length, 0);

  // Cancelled before its time: it doesn't go out.
  submit.call(post(images(dir, 'p/dos', [jpeg()]), { ref: 'dos', slot: '2030-01-01T10:00:00+01:00' }));
  const d = ig.summary().pending[0].id;
  ig.enabled = false;
  ig.approve(d);
  const cancel = tool(bus, 'director', 'instagram_cancel', t.id)!;
  assert.match(cancel.call({ id: d, reason: 'Ya no toca' }), /no se publicará/);
  assert.equal(ig.approvals.get(d)!.status, 'withdrawn');
  assert.throws(() => cancel.call({ id: third, reason: 'x' }), /publicado: no se puede cancelar/);
});

test('instagram: se activa desde el panel en el foreman.json, y no en un proyecto de antes del nombre', () => {
  const { dir, path } = setup(undefined);
  setPlugin(path, 'instagram', { agents: ['writer'] });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).plugins, { instagram: { agents: ['writer'] } });
  assert.throws(() => setPlugin(path, 'instagram', { agents: ['nadie'] }), /no existe el agente «nadie»/);
  setPlugin(path, 'instagram', null);
  assert.equal('plugins' in JSON.parse(readFileSync(path, 'utf8')), false);
  const legacy = join(dir, 'agent-bus.json');
  writeFileSync(legacy, readFileSync(path));
  assert.throws(() => setPlugin(legacy, 'instagram', {}), /de antes de Foreman/);
});

test('instagram: un token de Unified Login (las apps nuevas de Meta) conecta y publica por graph.facebook.com', async () => {
  const { dir, bus, ig } = setup();
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  const view = await ig.connect('unificado');
  assert.equal(view.connection?.username, 'cuenta.nueva');
  assert.equal(view.connection?.kind, 'facebook');
  assert.match(await tool(bus, 'director', 'instagram_status')!.run!({}), /@cuenta\.nueva: 7 seguidores, 1 publicaciones\.\nConexión: Unified Login/);
  const t = ticket(bus, { from: 'human', to: 'director' });
  tool(bus, 'director', 'instagram_submit', t.id)!.call(post(images(dir, 'p/u', [jpeg()]), { caption: 'Por Unified Login. #u' }));
  const id = ig.summary().pending[0].id;
  const before = calls.length;
  ig.approve(id);
  await ig.tick();
  assert.equal(ig.approvals.get(id)!.status, 'published');
  const used = calls.slice(before).filter((c) => c.path !== '/refresh_access_token');
  assert.ok(used.length && used.every((c) => c.path.startsWith('/v27.0/')), 'todo por el host de Facebook');
  assert.ok(used.some((c) => c.path === '/v27.0/1784/media_publish'));
  // Not renewed the Instagram Login way.
  assert.ok(!calls.slice(before).some((c) => c.path === '/refresh_access_token'));
  await assert.rejects(ig.connect('malo'), /no acepta ese token: Invalid OAuth/);
});

test('instagram: nunca publica dos veces, aunque Meta responda con un error a lo que sí ha salido', async () => {
  const { dir, bus, ig } = setup();
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  await ig.connect('bueno');
  const t = ticket(bus, { from: 'human', to: 'director' });
  const submit = tool(bus, 'director', 'instagram_submit', t.id)!;
  const count = () => published.length;

  // 1. Meta publishes it and answers «request limit»: it counts as published, once.
  submit.call(post(images(dir, 'p/a', [jpeg(), jpeg()]), { caption: 'Primero. #a' }));
  let id = ig.summary().pending[0].id;
  fail.publishButOut = true;
  const before = count();
  ig.approve(id);
  await ig.tick();
  fail.publishButOut = false;
  assert.equal(count(), before + 1);
  assert.equal(ig.approvals.get(id)!.status, 'published');
  assert.match(bus.messages(t.id).at(-1)!.body, /Meta respondió con un error, pero sí ha salido; no se ha vuelto a publicar/);

  // 2. It fails for real; the retry publishes the same container, no new post is prepared.
  submit.call(post(images(dir, 'p/b', [jpeg()]), { caption: 'Segundo. #b' }));
  id = ig.summary().pending[0].id;
  fail.publish = true;
  ig.approve(id);
  await ig.tick();
  fail.publish = false;
  assert.equal(ig.approvals.get(id)!.status, 'failed');
  const container = ig.approvals.get(id)!.result!.containerId as string;
  assert.ok(container);
  const creates = calls.filter((c) => c.method === 'POST' && c.path === '/v23.0/1784/media').length;
  ig.retry(id);
  await ig.tick();
  assert.equal(ig.approvals.get(id)!.status, 'published');
  assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/v23.0/1784/media').length, creates, 'no prepara otro post');
  assert.equal(calls.filter((c) => c.path === '/v23.0/1784/media_publish').at(-1)!.params.creation_id, container);

  // 3. Retrying something that is already on the account: found, not published again.
  submit.call(post(images(dir, 'p/c', [jpeg()]), { caption: 'Tercero. #c' }));
  id = ig.summary().pending[0].id;
  fail.publishButOut = true;
  ig.approve(id);
  // As if the check afterwards had failed too (the account stops answering once it is out): it stays «failed» though it went out.
  fail.listOnceOut = count() + 1;
  await ig.tick();
  fail.listOnceOut = 0;
  fail.publishButOut = false;
  assert.equal(ig.approvals.get(id)!.status, 'failed');
  const n = count();
  ig.retry(id);
  await ig.tick();
  assert.equal(count(), n, 'el reintento no lo vuelve a publicar');
  assert.equal(ig.approvals.get(id)!.status, 'published');

  // 4. If it can't look at the account first, it doesn't publish.
  submit.call(post(images(dir, 'p/d', [jpeg()]), { caption: 'Cuarto. #d' }));
  id = ig.summary().pending[0].id;
  fail.list = true;
  const m = count();
  ig.approve(id);
  await ig.tick();
  fail.list = false;
  assert.equal(count(), m);
  assert.equal(ig.approvals.get(id)!.status, 'failed');
  assert.match(String(ig.approvals.get(id)!.result!.error), /no he podido comprobar si ya estaba publicado, así que no lo publico.*espera una hora/);
});

test('instagram: un vídeo sale como reel, desde la copia, por el mismo almacenamiento', async () => {
  const { dir, bus, ig } = setup();
  const t = ticket(bus, { from: 'human', to: 'director' });
  await ig.connect('bueno');
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  mkdirSync(join(dir, 'videos'), { recursive: true });
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(300, 7)]);
  writeFileSync(join(dir, 'videos', 'reel.mp4'), mp4);
  writeFileSync(join(dir, 'videos', 'peli.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]));
  const submit = tool(bus, 'director', 'instagram_submit', t.id)!;
  const check = tool(bus, 'director', 'instagram_check', t.id)!;
  assert.match(check.call({ title: 'Reel', caption: 'Un reel #video', video: 'videos/reel.mp4' }), /Cumple el estándar: reel mp4/);
  assert.match(check.call({ title: 'Reel', caption: 'x', video: 'videos/peli.webm' }), /no es un vídeo MP4 ni MOV/);
  assert.match(check.call({ title: 'Reel', caption: 'x', video: 'videos/reel.mp4', images: images(dir, 'p') }), /o imágenes o «video»/);
  writeFileSync(join(dir, 'videos', 'portada.jpg'), jpeg(1080, 1920));
  writeFileSync(join(dir, 'videos', 'portada.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]));
  assert.match(check.call({ title: 'Reel', caption: 'x', video: 'videos/reel.mp4', cover: 'videos/portada.png' }), /la miniatura videos\/portada\.png tiene que ser un JPEG/);
  assert.match(check.call({ title: 'Post', caption: 'x', images: images(dir, 'q'), cover: 'videos/portada.jpg' }), /«cover» solo vale para un reel/);
  assert.match(submit.call({ title: 'Reel', caption: 'Un reel #video', video: 'videos/reel.mp4', cover: 'videos/portada.jpg' }), /petición 1/);
  const seen = ig.detail(1);
  assert.equal(seen.reel, true);
  assert.equal(seen.video, 'reel.mp4');
  assert.equal(seen.cover, 'cover.jpg');
  assert.deepEqual(ig.image(1, 'cover.jpg'), jpeg(1080, 1920));
  assert.deepEqual(readFileSync(ig.videoFile(1).path), mp4);
  ig.approve(1);
  await ig.tick();
  const done = ig.approvals.get(1)!;
  assert.equal(done.status, 'published', JSON.stringify(done.result));
  const create = calls.filter((c) => c.params.media_type === 'REELS').at(-1)!;
  assert.equal(create.params.caption, 'Un reel #video');
  assert.equal(create.params.share_to_feed, 'true');
  assert.match(create.params.video_url, /\/up\/[0-9a-f]+\/01\.mp4$/);
  assert.match(create.params.cover_url, /\/up\/[0-9a-f]+\/02\.jpg$/, 'con su portada');
  assert.equal(stored.size, 0, 'el vídeo se borra del almacenamiento después');
});

test('instagram: un post que falló se da por publicado o se cancela desde el panel', async () => {
  const { dir, bus, ig } = setup();
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  await ig.connect('bueno');
  const t = ticket(bus, { from: 'human', to: 'director' });
  const submit = tool(bus, 'director', 'instagram_submit', t.id)!;
  submit.call(post(images(dir, 'p/uno', [jpeg()]), { ref: 'uno' }));
  submit.call(post(images(dir, 'p/dos', [jpeg()]), { ref: 'dos' }));
  const [one, two] = ig.summary().pending.map((a) => a.id).sort();
  for (const id of [one, two]) ig.approvals.set(id, 'failed', { result: { error: 'Media not ready' } });
  const a = ig.settle(one, 'published', 'https://www.instagram.com/p/abc/');
  assert.deepEqual([a.status, a.result?.permalink], ['published', 'https://www.instagram.com/p/abc/']);
  assert.match(bus.messages(t.id).at(-1)!.body, /ya está publicado: https:\/\/www\.instagram\.com\/p\/abc\//);
  assert.equal(ig.settle(two, 'cancel').status, 'withdrawn');
  assert.equal(ig.summary().failed.length, 0);
  assert.throws(() => ig.settle(two, 'cancel'), /solo se cierra así/);
});

test('instagram: los errores de Meta, en castellano y con qué hacer', () => {
  const blocked = metaMessage({ message: 'API access blocked.', code: 200, error_subcode: 5258005 });
  assert.match(blocked, /Meta ha bloqueado el acceso[\s\S]*«Ya está desbloqueado»/);
  assert.doesNotMatch(blocked, /\.\./);
  assert.match(metaMessage({ message: 'Your account is restricted', code: 368 }), /Meta ha bloqueado temporalmente/);
  assert.match(metaMessage({ message: 'Invalid OAuth access token', code: 190 }), /ya no vale[\s\S]*vuelve a conectar/i);
  assert.match(metaMessage({ message: 'Application request limit reached', code: 4 }), /Meta limita las peticiones[\s\S]*espera una hora/);
  assert.match(metaMessage({ message: 'Permissions error', code: 10 }), /falta un permiso/);
  assert.equal(metaMessage({ message: 'Media not ready.', code: 9007 }), 'Instagram: Media not ready');
});

test('instagram: si Meta bloquea el acceso, se pone en pausa: no insiste, los posts esperan y vuelve con «Ya está desbloqueado»', async () => {
  const { dir, bus, ig } = setup();
  writeStorage({ uploadUrl: `${base}/up/`, expiresAt: '' });
  await ig.connect('bueno');
  const t = ticket(bus, { from: 'human', to: 'director' });
  const imgs = images(dir, 'mis-posts/bloqueo');
  tool(bus, 'director', 'instagram_submit', t.id)!.call(post(imgs, { title: 'Bloqueo', caption: 'Un post que espera al desbloqueo', slot: '2026-12-01T20:00:00+01:00' }));
  const id = ig.summary().pending[0].id;
  ig.approve(id);
  fail.blocked = true;
  try {
    await ig.tick(Date.parse('2026-12-01T19:01:00Z'));
    assert.equal(ig.approvals.get(id)!.status, 'approved', 'espera; no cuenta como fallo');
    const paused = readIgSecret(bus.config)!.paused!;
    assert.match(paused.reason, /Meta ha bloqueado el acceso/);
    assert.match(String(ig.view().connection!.paused?.reason), /Meta ha bloqueado el acceso/);
    assert.equal(bus.messages(t.id).some((m) => /no se ha podido publicar/.test(m.body)), false, 'ni le dice al agente que falló');
    const before = calls.length;
    await ig.tick(Date.parse('2026-12-01T19:30:00Z'));
    await assert.rejects(tool(bus, 'director', 'instagram_status')!.run!({}), /en pausa[\s\S]*Meta ha bloqueado el acceso/);
    await assert.rejects(tool(bus, 'director', 'instagram_stats', t.id)!.run!({}), /en pausa/);
    assert.equal(calls.length, before, 'en pausa no llama a Meta');
    await assert.rejects(ig.resume(), /sigue bloqueado/);
    assert.equal(calls.length, before + 1, '«Ya está desbloqueado» hace una sola lectura');
    assert.ok(readIgSecret(bus.config)!.paused, 'y sigue en pausa');
  } finally {
    fail.blocked = false;
  }
  await ig.resume();
  assert.equal(readIgSecret(bus.config)!.paused ?? null, null);
  await ig.tick(Date.parse('2026-12-01T19:31:00Z'));
  assert.equal(ig.approvals.get(id)!.status, 'published', 'desbloqueado, sale');
});
