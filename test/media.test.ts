import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { advisorProtocol } from '../src/advisors.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { systemPrompt } from '../src/dispatcher.ts';
import { resolveMedia, sendFile, sniffMedia } from '../src/media.ts';
import { ticket } from './helpers.ts';

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(5000, 7)]);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-media-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  mkdirSync(join(dir, 'videos'));
  mkdirSync(join(dir, '.git'));
  mkdirSync(join(dir, '.foreman'));
  writeFileSync(join(dir, 'videos', 'demo.mp4'), MP4);
  writeFileSync(join(dir, 'videos', 'foto.png'), PNG);
  writeFileSync(join(dir, 'videos', 'falso.mp4'), '<html><script>alert(1)</script></html>');
  writeFileSync(join(dir, 'videos', 'dibujo.svg'), '<svg onload="alert(1)"/>');
  writeFileSync(join(dir, '.git', 'x.png'), PNG);
  writeFileSync(join(dir, '.foreman', 'x.png'), PNG);
  const outside = mkdtempSync(join(tmpdir(), 'foreman-fuera-'));
  writeFileSync(join(outside, 'secreto.png'), PNG);
  symlinkSync(join(outside, 'secreto.png'), join(dir, 'videos', 'enlace.png'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: '.foreman/bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }] }));
  return { dir, config: loadConfig(path) };
}

test('media: solo imágenes y vídeos del proyecto, reconocidos por sus bytes', () => {
  const { config } = setup();
  assert.equal(sniffMedia(PNG), 'image/png');
  assert.equal(sniffMedia(MP4), 'video/mp4');
  assert.equal(sniffMedia(Buffer.from('<html>')), null);
  assert.deepEqual(resolveMedia(config, 'videos/demo.mp4').type, 'video/mp4');
  assert.deepEqual(resolveMedia(config, 'videos/foto.png').type, 'image/png');
  assert.throws(() => resolveMedia(config, 'videos/falso.mp4'), /no es una imagen ni un vídeo que se pueda enseñar/);
  assert.throws(() => resolveMedia(config, 'videos/dibujo.svg'), /no es una imagen ni un vídeo/);
  assert.throws(() => resolveMedia(config, '.git/x.png'), /carpeta de Foreman o de git/);
  assert.throws(() => resolveMedia(config, '.foreman/x.png'), /carpeta de Foreman o de git/);
  assert.throws(() => resolveMedia(config, 'videos/enlace.png'), /no está dentro del proyecto/, 'un enlace que sale del proyecto');
  assert.throws(() => resolveMedia(config, '../../etc/passwd'), /no existe|no está dentro/);
  assert.throws(() => resolveMedia(config, 'videos/nada.mp4'), /no existe/);
});

test('media: un vídeo se sirve por trozos, para poder adelantar', async () => {
  const { config } = setup();
  const m = resolveMedia(config, 'videos/demo.mp4');
  const server = createServer((req, res) => sendFile(req, res, m.file, m.type));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const whole = await fetch(base);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.equal((await whole.arrayBuffer()).byteLength, MP4.length);
    const part = await fetch(base, { headers: { range: 'bytes=100-199' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 100-199/${MP4.length}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), MP4.subarray(100, 200));
    assert.equal((await fetch(base, { headers: { range: 'bytes=99999-' } })).status, 416);
  } finally {
    server.close();
  }
});

test('media: el Chat, los agentes y los consejeros saben cómo enseñar una imagen o un vídeo', () => {
  const { config } = setup();
  const bus = new Bus(config);
  const t = ticket(bus, { from: 'human', to: 'lead' });
  assert.match(systemPrompt(config, config.agents[0], t, 'safe', bus), /!\[qué es\]\(ruta\/del\/fichero\)[\s\S]*MP4/);
  assert.match(advisorProtocol(config), /!\[qué es\]\(ruta\/del\/fichero\)/);
});

test('media: con la base de datos fuera del proyecto (en la carpeta que lo contiene), el proyecto se enseña', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-media-'));
  mkdirSync(join(dir, 'root', 'videos'), { recursive: true });
  writeFileSync(join(dir, 'root', 'videos', 'demo.mp4'), MP4);
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: join(dir, 'bus.db'), root: join(dir, 'root'), planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }] }));
  assert.equal(resolveMedia(loadConfig(path), 'videos/demo.mp4').type, 'video/mp4');
});
