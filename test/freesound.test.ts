import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { FreesoundPlugin, readFreesoundSecret, writeFreesoundSecret } from '../src/freesound.ts';
import { tools } from '../src/mcp.ts';
import { parsePlugins } from '../src/plugins.ts';
import { setPlugin } from '../src/settings.ts';

// ── Freesound's API, imitated ───────────────────────────────────────────────────────────────────
let server: Server;
let base = '';
const calls: { url: string; auth: string }[] = [];
const mode = { value: 'ok' as 'ok' | 'quota' };
const MP3 = Buffer.from('4944330300000000000a', 'hex');
const OGG = Buffer.from('4f67675300020000', 'hex');

function sound(id: number, license: string, previewHost?: string) {
  const host = previewHost ?? base;
  return {
    id,
    name: `Sonido ${id}`,
    username: `autor${id}`,
    license,
    url: `https://freesound.org/people/autor${id}/sounds/${id}/`,
    duration: 12.5,
    tags: ['lluvia', 'ambiente'],
    avg_rating: 4.2,
    num_downloads: 300,
    previews: { 'preview-hq-mp3': `${host}/previews/${id}.mp3`, 'preview-hq-ogg': `${host}/previews/${id}.ogg` },
  };
}
const SOUNDS: Record<number, () => object> = {
  // Freesound answers with the license's deed URL, not its name.
  1: () => sound(1, 'http://creativecommons.org/publicdomain/zero/1.0/'),
  2: () => sound(2, 'https://creativecommons.org/licenses/by/4.0/'),
  3: () => sound(3, 'http://creativecommons.org/licenses/by-nc/3.0/'),
  4: () => sound(4, 'http://creativecommons.org/publicdomain/zero/1.0/', 'http://evil.example'),
  5: () => sound(5, 'http://creativecommons.org/licenses/sampling+/1.0/'),
};

before(async () => {
  server = createServer((req, res) => {
    const auth = String(req.headers.authorization ?? '');
    calls.push({ url: req.url!, auth });
    const json = (status: number, v: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(v)));
    if (req.url!.startsWith('/previews/')) {
      const ogg = req.url!.endsWith('.ogg');
      res.writeHead(200, { 'content-type': ogg ? 'audio/ogg' : 'audio/mpeg' });
      return res.end(ogg ? OGG : MP3);
    }
    if (auth !== 'Token buena') return json(401, { detail: 'Invalid token.' });
    if (mode.value === 'quota') return json(429, { detail: 'Request was throttled.' });
    if (req.url!.startsWith('/usage/')) return json(200, { current: { burst: { num: 3, limit: 60 }, sustained: { num: 40, limit: 2000 } } });
    if (req.url!.startsWith('/search/')) return json(200, { count: 2, next: null, previous: null, results: [SOUNDS[1](), SOUNDS[2]()] });
    const m = req.url!.match(/^\/sounds\/(\d+)\//);
    if (m && SOUNDS[Number(m[1])]) return json(200, SOUNDS[Number(m[1])]());
    return json(404, { detail: 'Not found.' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.FOREMAN_FREESOUND_API = base;
  process.env.FOREMAN_FREESOUND_PREVIEW_HOSTS = '127.0.0.1';
});
after(() => server.close());

function setup(plugin: unknown = { agents: ['sonido'] }) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-freesound-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: '.foreman/bus.db', timezone: 'Europe/Madrid', planners: ['lead'], agents: ['lead', 'sonido'].map((id) => ({ id, name: id, description: 'x', prompt: 'x' })), plugins: { freesound: plugin } }),
  );
  return { dir, path, config: loadConfig(path) };
}

test('freesound: la configuración', () => {
  assert.deepEqual(parsePlugins({ freesound: true }, ['a'], ['a']).freesound, { agents: ['a'] });
  assert.deepEqual(parsePlugins({ freesound: { nonCommercial: true } }, ['a'], ['a']).freesound, { agents: ['a'], nonCommercial: true });
  assert.throws(() => parsePlugins({ freesound: { nonCommercial: 'si' } }, ['a'], ['a']), /plugins\.freesound\.nonCommercial/);
  const { path, config } = setup();
  assert.deepEqual(config.plugins.freesound, { agents: ['sonido'] });
  setPlugin(path, 'freesound', { agents: ['lead', 'sonido'] });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).plugins.freesound, { agents: ['lead', 'sonido'] });
  setPlugin(path, 'freesound', { agents: ['sonido'], nonCommercial: true });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).plugins.freesound, { agents: ['sonido'], nonCommercial: true });
  setPlugin(path, 'freesound', { agents: ['sonido'] });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).plugins.freesound, { agents: ['sonido'], nonCommercial: true }, 'se queda como estaba si no se dice');
  setPlugin(path, 'freesound', { agents: ['sonido'], nonCommercial: false });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).plugins.freesound, { agents: ['sonido'] });
  setPlugin(path, 'freesound', null);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).plugins, undefined);
});

test('freesound: la clave se guarda en los secretos del proyecto', () => {
  const { config } = setup();
  assert.equal(readFreesoundSecret(config), null);
  writeFreesoundSecret(config, { apiKey: 'buena', connectedAt: '2026-11-19T10:00:00Z', lastError: null });
  assert.equal(readFreesoundSecret(config)?.apiKey, 'buena');
  writeFreesoundSecret(config, null);
  assert.equal(readFreesoundSecret(config), null);
});


// ── The agents' tools ───────────────────────────────────────────────────────────────────────────

function withTools(plugin?: unknown) {
  const s = setup(plugin);
  const bus = new Bus(s.config);
  const tool = (name: string, agent = 'sonido') => tools(bus, { agent, ticketId: undefined }).find((x) => x.name === name) as any;
  const search = (a: Record<string, unknown>) => tool('freesound_search').run(a) as Promise<string>;
  const download = (a: Record<string, unknown>) => tool('freesound_download').run(a) as Promise<string>;
  return { ...s, bus, tool, search, download };
}
const lastSearch = () => new URL(calls.filter((c) => c.url.startsWith('/search/')).at(-1)!.url, 'http://x');

test('freesound: solo los agentes elegidos y con clave', async () => {
  const { tool, search } = withTools();
  assert.ok(!tool('freesound_search', 'lead'), 'solo los agentes elegidos');
  assert.ok(tool('freesound_download') && tool('freesound_status'));
  await assert.rejects(search({ query: 'lluvia' }), /la clave de Freesound no está puesta/);
});

test('freesound: busca solo con licencias libres', async () => {
  const { config, search } = withTools();
  writeFreesoundSecret(config, { apiKey: 'buena', connectedAt: '2026-11-19T10:00:00Z', lastError: null });
  const said = await search({ query: 'lluvia' });
  const q = lastSearch();
  assert.equal(q.searchParams.get('query'), 'lluvia');
  assert.equal(q.searchParams.get('filter'), 'license:("Creative Commons 0")');
  assert.equal(q.searchParams.get('token'), null, 'la clave nunca va en la dirección');
  assert.equal(calls.at(-1)!.auth, 'Token buena');
  assert.match(said, /#1 · Sonido 1 · autor1 · CC0 · 12\.5 s/);
  await search({ query: 'viento', licenses: ['cc0', 'cc-by'], min_duration: 10, max_duration: 60, sort: 'rating_desc', page: 2 });
  const q2 = lastSearch();
  assert.equal(q2.searchParams.get('filter'), 'license:("Creative Commons 0" OR "Attribution") duration:[10 TO 60]');
  assert.equal(q2.searchParams.get('sort'), 'rating_desc');
  assert.equal(q2.searchParams.get('page'), '2');
  await assert.rejects(search({ query: 'x', licenses: ['cc-by-nc'] }), /solo si el proyecto es no comercial[\s\S]*Configuración → Plugins → Freesound/);
  await assert.rejects(search({ query: 'x', licenses: ['cc-by-nd'] }), /solo cc0 y cc-by/);
  await assert.rejects(search({ query: 'x', licenses: ['sampling+'] }), /solo cc0 y cc-by/);
  await assert.rejects(search({ query: 'x', sort: 'rating' }), /score, rating_desc, downloads_desc, duration_asc, duration_desc, created_desc/);
});

test('freesound: descarga la previsualización con su crédito', async () => {
  const { dir, config, download, tool } = withTools();
  writeFreesoundSecret(config, { apiKey: 'buena', connectedAt: '2026-11-19T10:00:00Z', lastError: null });
  assert.match(await download({ id: 1, path: 'sonidos/lluvia' }), /sonidos\/lluvia\.mp3/);
  assert.deepEqual(readFileSync(join(dir, 'sonidos/lluvia.mp3')), MP3);
  const side = JSON.parse(readFileSync(join(dir, 'sonidos/lluvia.mp3.json'), 'utf8'));
  assert.equal(side.license, 'CC0');
  assert.equal(side.licenseUrl, 'http://creativecommons.org/publicdomain/zero/1.0/');
  assert.equal(side.credit, null);
  assert.equal(side.author, 'autor1');
  assert.equal(side.id, 1);
  assert.ok(!calls.filter((c) => c.url.startsWith('/previews/')).some((c) => c.auth), 'la clave no va a la previsualización');

  // CC BY only when the agent asks for it.
  await assert.rejects(download({ id: 2, path: 'sonidos/viento' }), /es CC BY[\s\S]*licenses/);
  const said = await download({ id: 2, path: 'sonidos/viento', licenses: ['cc0', 'cc-by'] });
  const credit = JSON.parse(readFileSync(join(dir, 'sonidos/viento.mp3.json'), 'utf8')).credit;
  assert.match(credit, /^"[^"]+" por \w+ \(https?:\/\/[^)]+\), licencia CC BY 4\.0$/);
  assert.ok(said.includes(credit));
  assert.match(said, /va en el texto del post/);
  await download({ id: 1, path: 'sonidos/lluvia-ogg', format: 'ogg' });
  assert.deepEqual(readFileSync(join(dir, 'sonidos/lluvia-ogg.ogg')), OGG);

  // Never a non-free license, never another host.
  await assert.rejects(download({ id: 3, path: 'sonidos/nc', licenses: ['cc0', 'cc-by'] }), /no comercial|NonCommercial/);
  assert.ok(!existsSync(join(dir, 'sonidos/nc.mp3')));
  await assert.rejects(download({ id: 5, path: 'sonidos/sampling', licenses: ['cc0', 'cc-by'] }), /solo se pueden usar CC0, CC BY/);
  assert.ok(!existsSync(join(dir, 'sonidos/sampling.mp3')));
  await assert.rejects(download({ id: 4, path: 'sonidos/fuera' }), /no es de freesound\.org/);
  assert.ok(!existsSync(join(dir, 'sonidos/fuera.mp3')));

  // A file already there: beside it, with its own record.
  const again = await download({ id: 1, path: 'sonidos/lluvia' });
  const aside = again.match(/sonidos\/lluvia-\w+\.mp3/)?.[0];
  assert.match(again, /Ya había un fichero/);
  assert.ok(aside && existsSync(join(dir, aside)) && existsSync(join(dir, `${aside}.json`)));
  await download({ id: 1, path: 'sonidos/lluvia', overwrite: true });
  await assert.rejects(download({ id: 1, path: '../fuera' }), /no está dentro del proyecto/);
  for (const path of ['.', './', 'sonidos/..']) await assert.rejects(download({ id: 1, path }), /un nombre de fichero/);
  await assert.rejects(download({ id: 1, path: '.foreman/x' }), /carpeta de Foreman o de git/);
  await assert.rejects(download({ id: 99, path: 'sonidos/nada' }), /no tiene ese sonido/);

  assert.match(await tool('freesound_status').run({}), /La clave está puesta[\s\S]*3 de 60 en el último minuto[\s\S]*40 de 2000 en el último día/);
  mode.value = 'quota';
  await assert.rejects(download({ id: 1, path: 'sonidos/otra' }), /limita las peticiones/);
  mode.value = 'ok';
  writeFreesoundSecret(config, { apiKey: 'mala', connectedAt: '2026-11-19T10:00:00Z', lastError: null });
  await assert.rejects(download({ id: 1, path: 'sonidos/otra' }), /no acepta la clave/);
});

test('freesound: la clave se comprueba y no la ve ningún agente', async () => {
  const { config } = setup();
  const bus = new Bus(config);
  const plugin = new FreesoundPlugin(bus, () => config.plugins.freesound ?? null, () => {});
  assert.equal(plugin.view().connection, null);
  await assert.rejects(plugin.connect('mala'), /no acepta la clave/);
  assert.equal(readFreesoundSecret(config), null);
  const v = await plugin.connect('buena');
  assert.equal(v.connection?.hint, '…uena');
  assert.deepEqual(v.agents, ['sonido']);
  assert.ok(v.on);
  assert.ok(!JSON.stringify(v).includes('"buena"'), 'el panel no recibe la clave');
  plugin.disconnect();
  assert.equal(readFreesoundSecret(config), null);
});

test('freesound: las licencias no comerciales, solo en un proyecto no comercial', async () => {
  const { dir, config, search, download } = withTools({ agents: ['sonido'], nonCommercial: true });
  writeFreesoundSecret(config, { apiKey: 'buena', connectedAt: '2026-11-19T10:00:00Z', lastError: null });
  await search({ query: 'lluvia', licenses: ['cc0', 'cc-by', 'cc-by-nc'] });
  assert.equal(lastSearch().searchParams.get('filter'), 'license:("Creative Commons 0" OR "Attribution" OR "Attribution NonCommercial")');
  // Still only when the agent asks for it.
  await assert.rejects(download({ id: 3, path: 'sonidos/nc', licenses: ['cc0', 'cc-by'] }), /es CC BY-NC 3\.0[\s\S]*cc-by-nc/);
  const said = await download({ id: 3, path: 'sonidos/nc', licenses: ['cc-by-nc'] });
  const side = JSON.parse(readFileSync(join(dir, 'sonidos/nc.mp3.json'), 'utf8'));
  assert.equal(side.license, 'CC BY-NC 3.0');
  assert.equal(side.nonCommercial, true);
  assert.match(side.credit, /licencia CC BY-NC 3\.0$/);
  assert.match(said, /no comercial/);
  await assert.rejects(download({ id: 5, path: 'sonidos/sampling', licenses: ['cc-by-nc'] }), /nunca/);
});
