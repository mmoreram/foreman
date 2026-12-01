import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { writeVideoSecret } from '../src/video.ts';
import { accountName, compactCount, platformWidgets, tiktokFollowers, widgetNet, Widgets, youtubeSubscribers, type WidgetSource } from '../src/widgets.ts';

function setup(plugins: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-widgets-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }], plugins }));
  const config = loadConfig(path);
  return { config, bus: new Bus(config) };
}

const session = (account: string | null) => ({ account, connectedAt: '2026-11-18T10:00:00Z', checkedAt: '2026-11-18T10:00:00Z', sessionExpires: null, lastError: null });

test('widgets: los números de las plataformas, como los abrevian, y el nombre de una cuenta', () => {
  assert.deepEqual(compactCount('46.7M'), { n: 46_700_000, approx: true });
  assert.deepEqual(compactCount('974K'), { n: 974_000, approx: true });
  assert.deepEqual(compactCount('12,345'), { n: 12_345, approx: false });
  assert.equal(compactCount('muchos'), null);
  assert.equal(tiktokFollowers('{"user":{"id":"1"},"stats":{"followerCount":1234,"followingCount":2}}'), 1234);
  assert.equal(tiktokFollowers('<html>verifica que eres humano</html>'), null);
  // The channel's header first; another channel's card on the page doesn't count.
  const page = '"content":"‎⁨@otro⁩ • ⁨9.08M subscribers⁩" … "pageHeaderRenderer" … "content":"@roomfit" … "content":"1.2K subscribers"';
  assert.deepEqual(youtubeSubscribers(page, '@roomfit'), { n: 1200, approx: true });
  assert.deepEqual(youtubeSubscribers('"content":"‎⁨@otro⁩ • ⁨9.08M subscribers⁩" "content":"‎⁨@roomfit⁩ • ⁨3.4K subscribers⁩"', '@roomfit'), { n: 3400, approx: true });
  assert.equal(youtubeSubscribers('"content":"‎⁨@otro⁩ • ⁨9.08M subscribers⁩"', '@roomfit'), null);
  assert.equal(accountName('@roomfit.app'), 'roomfit.app');
  assert.equal(accountName('https://www.tiktok.com/@roomfit?lang=es'), 'roomfit');
  assert.equal(accountName('dos palabras'), null);
});

test('widgets: cada plugin de plataformas activado ofrece el suyo; sin cuenta sale apagado y lleva a Plugins', () => {
  const { config, bus } = setup({ tiktok: true, x: true });
  const w = new Widgets(bus, platformWidgets(config), () => {});
  assert.deepEqual(w.views().map((v) => v.id), ['tiktok:account', 'x:account'], 'solo los de los plugins activados, instalados solos');
  const tt = w.views()[0];
  assert.deepEqual([tt.status, tt.href, tt.mark.icon], ['off', '#/settings/plugins', 'tiktok']);
  writeVideoSecret(config, 'tiktok', session('@roomfit'));
  writeVideoSecret(config, 'x', session('roomfit_app'));
  const [t, x] = w.views();
  assert.deepEqual([t.status, t.href, t.title], ['ok', 'https://www.tiktok.com/@roomfit', 'TikTok · @roomfit']);
  assert.deepEqual([x.href, x.value], ['https://x.com/roomfit_app', null]);
  assert.match(x.lines.join(' '), /X no los enseña sin iniciar sesión/);
});

test('widgets: se quitan, se vuelven a poner y se ordenan; lo leído se guarda con su cuenta', async () => {
  const { config, bus } = setup({ tiktok: true, youtube: { channel: '@roomfit' }, x: true });
  writeVideoSecret(config, 'tiktok', session('@roomfit'));
  const pages: string[] = [];
  const original = widgetNet.page;
  widgetNet.page = async (url: string) => {
    pages.push(url);
    if (url.includes('tiktok')) return '{"stats":{"followerCount":4321}}';
    if (url.includes('youtube')) return '"pageHeaderRenderer" "content":"2.5K subscribers"';
    throw new Error('no');
  };
  try {
    const w = new Widgets(bus, platformWidgets(config), () => {});
    w.remove('x:account');
    assert.deepEqual(w.views().map((v) => v.id), ['tiktok:account', 'youtube:account']);
    assert.equal(w.catalog().find((c) => c.id === 'x:account')!.installed, false, 'sigue ofrecido, sin instalar');
    w.move('youtube:account', -1);
    assert.deepEqual(w.views().map((v) => v.id), ['youtube:account', 'tiktok:account']);
    w.install('x:account');
    assert.deepEqual(w.views().map((v) => v.id), ['youtube:account', 'tiktok:account', 'x:account']);

    await w.tick();
    assert.deepEqual(pages.sort(), ['https://www.tiktok.com/@roomfit', 'https://www.youtube.com/@roomfit']);
    const tt = w.views().find((v) => v.id === 'tiktok:account')!;
    assert.deepEqual(tt.value, { n: 4321, approx: false, unit: 'seguidores' });
    assert.deepEqual(w.views().find((v) => v.id === 'youtube:account')!.value, { n: 2500, approx: true, unit: 'suscriptores' });
    pages.length = 0;
    await w.tick();
    assert.deepEqual(pages, [], 'no se vuelve a leer hasta que toca');
    await w.tick(Date.now() + 181 * 60_000);
    assert.equal(pages.length, 2, 'pasadas 3 horas, sí');

    // Another account: the old number isn't shown for it.
    writeVideoSecret(config, 'tiktok', session('@otra'));
    assert.equal(w.views().find((v) => v.id === 'tiktok:account')!.value, null);
  } finally {
    widgetNet.page = original;
  }
});

test('widgets: si una lectura falla, enseña el valor de antes y dice por qué; sin valor, error', async () => {
  const { bus } = setup({});
  let fail = false;
  const source: WidgetSource = {
    id: 'demo:value',
    provider: 'demo',
    name: 'Demo',
    description: 'x',
    offered: () => true,
    unit: 'cosas',
    base: () => ({ title: 'Demo', mark: { icon: 'dot', color: '#123456' }, href: 'https://example.com', key: 'k', off: null }),
    read: async () => {
      if (fail) throw new Error('la página cambió');
      return { n: 7 };
    },
  };
  const w = new Widgets(bus, [source], () => {});
  fail = true;
  await w.refresh('demo:value');
  assert.equal(w.views()[0].status, 'error');
  fail = false;
  await w.refresh('demo:value');
  assert.deepEqual([w.views()[0].status, w.views()[0].value], ['ok', { n: 7, approx: false, unit: 'cosas' }]);
  fail = true;
  await w.refresh('demo:value');
  const v = w.views()[0];
  assert.deepEqual([v.status, v.value], ['stale', { n: 7, approx: false, unit: 'cosas' }]);
  assert.match(v.lines.join(' '), /No he podido leerlo.*la página cambió/);
  assert.throws(() => w.remove('nada:aqui'), /no hay ningún widget/);
});
