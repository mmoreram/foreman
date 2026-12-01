import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { crosspostNote, groupView } from '../src/crosspost.ts';
import { InstagramPublisher, writeIgSecret } from '../src/instagram.ts';
import { tools } from '../src/mcp.ts';
import { Permissions } from '../src/permissions.ts';
import { Approvals } from '../src/plugins.ts';
import { VideoPublisher, writeVideoSecret } from '../src/video.ts';
import { TIKTOK } from '../src/tiktok.ts';
import { X } from '../src/x.ts';
import { YOUTUBE } from '../src/youtube.ts';
import { ticket } from './helpers.ts';

function mp4(seconds: number): Buffer {
  const ftyp = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom'), Buffer.alloc(4)]);
  const mvhd = Buffer.alloc(28);
  mvhd.writeUInt32BE(28, 0);
  mvhd.write('mvhd', 4);
  mvhd.writeUInt32BE(1000, 20);
  mvhd.writeUInt32BE(seconds * 1000, 24);
  return Buffer.concat([ftyp, Buffer.from([0, 0, 0, 36]), Buffer.from('moov'), mvhd, Buffer.alloc(200, 1)]);
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-cross-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  mkdirSync(join(dir, 'videos'));
  writeFileSync(join(dir, 'videos', 'clip.mp4'), mp4(45));
  const path = join(dir, 'foreman.json');
  const agents = ['lead'];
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
      plugins: { tiktok: { agents }, youtube: { agents, channel: '@cocina' }, x: { agents }, instagram: { agents: ['lead', 'dev'] } },
    }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  return { dir, config, bus };
}

const connectAll = (config: ReturnType<typeof loadConfig>) => {
  const at = new Date().toISOString();
  for (const id of ['tiktok', 'youtube', 'x'] as const) writeVideoSecret(config, id, { account: '@cuenta', connectedAt: at, checkedAt: at, sessionExpires: null, lastError: null });
  writeIgSecret(config, { userId: '1', username: 'cuenta', accessToken: 't', connectedAt: at, refreshedAt: at, expiresAt: null, api: 'instagram' });
};

const video = {
  title: 'Receta de los domingos',
  video: 'videos/clip.mp4',
  ref: 'videos/2026-11-20-receta',
  tiktok: { caption: 'La receta de los domingos 🍳 #receta #cocina' },
  youtube: { video_title: 'La receta de los domingos en 45 segundos', description: 'Paso a paso.\n#receta #shorts' },
  x: { text: 'Nuestra receta de los domingos, en 45 segundos 🍳' },
  instagram: { caption: 'La receta de los domingos 🍳\n\n#receta #cocinacasera' },
};

test('video_submit: comprueba todas las plataformas antes de pedir nada, y lo pide todo junto', () => {
  const { bus, config } = setup();
  const t = ticket(bus, { from: 'human', to: 'lead' });
  const call = (agent: string, name: string, args: Record<string, unknown>) => tools(bus, { agent, ticketId: t.id }).find((x) => x.name === name)!.call(args);
  const approvals = new Approvals(bus.db);
  const all = () => ['tiktok', 'youtube', 'x', 'instagram'].flatMap((p) => approvals.list(p as never));

  // Only the platforms the agent has: dev only has Instagram.
  const devSchema = tools(bus, { agent: 'dev', ticketId: t.id }).find((x) => x.name === 'video_submit')!.inputSchema as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(devSchema.properties).filter((k) => ['tiktok', 'youtube', 'x', 'instagram'].includes(k)), ['instagram']);
  assert.throws(() => call('dev', 'video_submit', video), /TikTok: no tienes el plugin de TikTok/);

  // Nothing connected yet: it says so for each, and asks for nothing.
  assert.throws(() => call('lead', 'video_submit', video), (e: Error) => /TikTok: la cuenta no está conectada[\s\S]*YouTube: la cuenta[\s\S]*X: la cuenta[\s\S]*Instagram: la cuenta[\s\S]*No se ha pedido nada/.test(e.message));
  connectAll(config);
  // One platform wrong: nothing is asked, in any of them.
  assert.throws(() => call('lead', 'video_submit', { ...video, x: { text: 'a'.repeat(300) } }), /X: «text» tiene 300 caracteres/);
  assert.throws(() => call('lead', 'video_submit', { ...video, youtube: { video_title: 'Sin < ni >' } }), /YouTube: «video_title» no puede llevar < ni >/);
  assert.throws(() => call('lead', 'video_submit', { title: 'x', video: 'videos/clip.mp4' }), /di en qué plataformas/);
  assert.equal(all().length, 0, 'no se ha pedido nada');

  assert.match(call('lead', 'video_submit', video), /Pedida la aprobación de «Receta de los domingos» en TikTok \(petición 1\), YouTube \(petición 2\), X \(petición 3\) y Instagram \(petición 4\)\. Ojo: va sin miniatura/);
  const made = all();
  assert.equal(made.length, 4);
  const group = String(made[0].payload.group);
  assert.ok(made.every((a) => a.payload.group === group && a.item === video.ref && a.title === video.title));
  assert.equal(approvals.get(1)!.payload.caption, video.tiktok.caption);
  assert.equal(approvals.get(2)!.payload.video_title, video.youtube.video_title);
  assert.equal(approvals.get(3)!.payload.text, video.x.text);
  assert.equal(approvals.get(4)!.payload.video, 'reel.mp4', 'en Instagram, como reel');
  assert.deepEqual(groupView(bus, group).items.map((x) => `${x.name}:${x.status}`), ['TikTok:pending', 'YouTube:pending', 'X:pending', 'Instagram:pending']);
  assert.match(call('lead', 'video_posts', { ref: video.ref }), /TikTok: 1 «Receta de los domingos»[\s\S]*Instagram: 4/);

  // Each one is its plugin's: approving YouTube's gives it a time in its window, and the rest still wait.
  const yt = new VideoPublisher(bus, YOUTUBE, () => config.plugins.youtube ?? null, () => {});
  yt.approve(2);
  assert.equal(approvals.get(2)!.status, 'approved');
  assert.ok(approvals.get(2)!.slot);
  assert.equal(approvals.get(1)!.status, 'pending');

  // Asking again with the same ref replaces what hasn't gone out, on every platform; now with its cover, for all of them.
  writeFileSync(join(config.root, 'videos', 'cover.jpg'), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 2)]));
  assert.doesNotMatch(call('lead', 'video_submit', { ...video, cover: 'videos/cover.jpg' }), /sin miniatura/);
  assert.deepEqual([1, 2, 3, 4].map((id) => approvals.get(id)!.status), ['withdrawn', 'withdrawn', 'withdrawn', 'withdrawn']);
  assert.deepEqual([5, 6, 7, 8].map((id) => approvals.get(id)!.payload.cover), ['cover.jpg', 'cover.jpg', 'cover.jpg', 'cover.jpg']);
});

test('video_submit con now: un solo permiso para todas; al concederlo salen ya', () => {
  const { bus, config } = setup();
  connectAll(config);
  const c = bus.startChat({ agent: 'lead', body: 'Súbelo ya a todas' });
  const first = bus.chat(c.id)[0];
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', chatMessageId: first.id }).find((x) => x.name === name)!.call(args);
  assert.match(call('video_submit', { ...video, now: true }), /permiso P1 para publicar ya «Receta de los domingos» en TikTok \(petición 1\), YouTube \(petición 2\), X \(petición 3\) y Instagram \(petición 4\)/);
  const perms = new Permissions(bus);
  assert.equal(perms.pending().length, 1);
  assert.equal(perms.get(1)!.action, 'videos_publish_now');
  // Its notice stands for the four: no «Revisar» for each.
  const pubs = [TIKTOK, YOUTUBE, X].map((d) => new VideoPublisher(bus, d, () => config.plugins[d.id] ?? null, () => {}));
  for (const p of pubs) assert.deepEqual(p.summary().pending, []);
  // What serve does with it (server.ts): each one now, in its plugin.
  const ig = new InstagramPublisher(bus, () => config.plugins.instagram ?? null, () => {});
  ig.enabled = false;
  perms.on('videos_publish_now', (p) => {
    for (const a of new Approvals(bus.db).group(String(p.payload.group))) {
      if (a.plugin === 'instagram') ig.publishNow(a.id);
      else pubs.find((x) => x.driver.id === a.plugin)!.publishNow({ ...p, payload: { approval: a.id, plugin: a.plugin } });
    }
    return 'Foreman lo publica ahora en todas.';
  });
  perms.decide(1, true);
  const approvals = new Approvals(bus.db);
  for (const id of [1, 2, 3]) {
    assert.equal(approvals.get(id)!.status, 'approved');
    assert.equal(approvals.get(id)!.payload.now, true);
  }
  assert.equal(approvals.get(4)!.status, 'approved');
  assert.equal(approvals.get(4)!.slot, null, 'Instagram, sin hora: en cuanto puede');
  assert.match(bus.chat(c.id).at(-1)!.body, /ha concedido el permiso P1/);
});

test('video_submit: el prompt lo explica solo a quien tiene más de una plataforma', () => {
  const { config } = setup();
  assert.match(crosspostNote(config, 'lead'), /Un vídeo en varias plataformas[\s\S]*TikTok, YouTube, X y Instagram[\s\S]*video_submit/);
  assert.equal(crosspostNote(config, 'dev'), '');
});
