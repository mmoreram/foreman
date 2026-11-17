import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-links-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  return new Bus(loadConfig(path));
}

test('enlaces: los pone y los quita un planificador (el Chat), sin aprobar; los demás no', () => {
  const bus = setup();
  assert.ok(!tools(bus, { agent: 'dev', ticketId: 1 }).some((t) => t.name === 'set_link'), 'solo planificadores');
  assert.ok(!tools(bus, { advisor: 'x' }).some((t) => t.name === 'set_link'), 'ni consejeros');
  const chat = tools(bus, { agent: 'lead', chatMessageId: 3 });
  const call = (n: string, a: Record<string, unknown>) => chat.find((t) => t.name === n)!.call(a);
  assert.match(call('set_link', { label: 'Producción', url: 'https://nestor.example', color: '#D95926' }), /Enlace puesto: «produccion» Producción → https:\/\/nestor\.example\/ · borde #d95926/);
  call('set_link', { label: 'Local', url: 'http://localhost:5173' });
  // Changing one keeps what isn't passed.
  call('set_link', { id: 'produccion', label: 'Prod' });
  assert.deepEqual(bus.links().map((l) => [l.id, l.label, l.url, l.color]), [
    ['produccion', 'Prod', 'https://nestor.example/', '#d95926'],
    ['local', 'Local', 'http://localhost:5173/', null],
  ]);
  assert.throws(() => call('set_link', { label: 'X', url: 'ftp://x' }), /http o https/);
  assert.throws(() => call('set_link', { label: 'X', url: 'https://x.test', color: 'rojo' }), /#rrggbb/);
  assert.throws(() => call('set_link', { label: 'Un título demasiado largo para un botón', url: 'https://x.test' }), /24/);
  call('remove_link', { id: 'local' });
  assert.deepEqual(bus.links().map((l) => l.id), ['produccion']);
  // The person, from Configuración: title, colour and address; an empty colour clears it.
  bus.setLink({ id: 'produccion', label: 'Producción', url: 'https://nestor.example/app', color: '' }, 'human');
  assert.deepEqual([bus.links()[0].label, bus.links()[0].url, bus.links()[0].color], ['Producción', 'https://nestor.example/app', null]);
});

test('enlaces: llevan una imagen pequeña, del repo (el Chat) o subida (la persona), y pueden enseñar solo la imagen', () => {
  const bus = setup();
  const root = bus.config.root;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  writeFileSync(join(root, 'logo.png'), png);
  writeFileSync(join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const chat = tools(bus, { agent: 'lead', chatMessageId: 3 });
  const call = (n: string, a: Record<string, unknown>) => chat.find((t) => t.name === n)!.call(a);
  assert.throws(() => call('set_link', { label: 'Web', url: 'https://x.test', image_only: true }), /necesita una imagen/);
  assert.match(call('set_link', { label: 'Web', url: 'https://x.test', image: 'logo.png', image_only: true }), /con imagen \(solo la imagen\)/);
  const l = bus.links()[0];
  assert.match(l.image!, /^web-[0-9a-f]{10}\.png$/);
  assert.deepEqual(bus.linkImage('web'), { data: png, type: 'image/png' });
  assert.throws(() => call('set_link', { id: 'web', image: 'logo.svg' }), /no es una imagen PNG/);
  assert.throws(() => call('set_link', { id: 'web', image: '../fuera.png' }), /no existe|fuera del repo/);
  // The person uploads another: a new name, and the old file goes.
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
  const old = join(root, 'links', l.image!);
  bus.setLinkImage('web', jpg);
  const now = bus.links()[0].image!;
  assert.match(now, /\.jpg$/);
  assert.notEqual(now, l.image);
  assert.equal(existsSync(old), false);
  assert.throws(() => bus.setLinkImage('web', Buffer.from('<svg/>')), /PNG, JPEG, GIF o WebP/);
  assert.throws(() => bus.setLinkImage('web', Buffer.concat([jpg, Buffer.alloc(600 * 1024)])), /512 KB/);
  // Taking it off also turns «only the image» off.
  bus.setLinkImage('web', null);
  assert.deepEqual([bus.links()[0].image, bus.links()[0].imageOnly], [null, false]);
  assert.equal(bus.linkImage('web'), null);
  bus.setLinkImage('web', png);
  const file = join(root, 'links', bus.links()[0].image!);
  assert.ok(existsSync(file));
  call('remove_link', { id: 'web' });
  assert.equal(existsSync(file), false, 'al quitar el enlace se va su imagen');
});
