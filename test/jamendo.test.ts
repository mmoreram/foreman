import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { JamendoPlugin, readJamendoSecret, usableJamendoLicense, writeJamendoSecret } from '../src/jamendo.ts';
import { tools } from '../src/mcp.ts';
import { parsePlugins, PLUGINS } from '../src/plugins.ts';

// ── Jamendo's API, imitated ─────────────────────────────────────────────────────────────────────
let server: Server;
let base = '';
const calls: string[] = [];
const mode = { value: 'ok' as 'ok' | 'limit' };
const MP3 = Buffer.from('494433030000000000ff', 'hex');
const FLAC = Buffer.from('664c614300000022', 'hex');

function track(id: number, license: string, opts: { allowed?: boolean; host?: string } = {}) {
  return {
    id: String(id),
    name: `Canción ${id}`,
    duration: 154,
    artist_name: `Artista ${id}`,
    album_name: 'Álbum',
    license_ccurl: license,
    shareurl: `https://www.jamendo.com/track/${id}`,
    audiodownload_allowed: opts.allowed ?? true,
    audiodownload: opts.allowed === false ? '' : `${opts.host ?? base}/download/${id}`,
    musicinfo: { vocalinstrumental: 'instrumental', speed: 'medium', tags: { genres: ['lounge'], instruments: ['piano'], vartags: ['chill'] } },
  };
}
const TRACKS: Record<number, () => object> = {
  1: () => track(1, 'http://creativecommons.org/licenses/by/3.0/'),
  2: () => track(2, 'http://creativecommons.org/licenses/by-sa/3.0/es/'),
  3: () => track(3, 'http://creativecommons.org/licenses/by-nc-sa/3.0/'),
  4: () => track(4, 'http://creativecommons.org/licenses/by/3.0/', { allowed: false }),
  5: () => track(5, 'http://creativecommons.org/licenses/by/3.0/', { host: 'http://evil.example' }),
  6: () => track(6, 'http://creativecommons.org/licenses/by/3.0/'),
  7: () => track(7, 'http://creativecommons.org/licenses/by-nd/3.0/'),
};

before(async () => {
  server = createServer((req, res) => {
    calls.push(req.url!);
    const url = new URL(req.url!, 'http://x');
    const json = (v: unknown) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(v)));
    const head = (status: string, code: number, error_message = '') => ({ status, code, error_message, warnings: '', results_count: 0 });
    if (url.pathname.startsWith('/download/')) {
      const id = Number(url.pathname.split('/')[2]);
      // Track 6 is sent elsewhere: a redirect must not take the download out of Jamendo.
      if (id === 6) return res.writeHead(302, { location: 'http://evil.example/x.mp3' }), res.end();
      const flac = url.searchParams.get('format') === 'flac';
      res.writeHead(200, { 'content-type': flac ? 'audio/flac' : 'audio/mpeg' });
      return res.end(flac ? FLAC : MP3);
    }
    if (url.searchParams.get('client_id') !== 'buena') return json({ headers: head('failed', 5, 'Invalid Client Id'), results: [] });
    if (mode.value === 'limit') return json({ headers: head('failed', 6, 'Rate Limit Exceeded'), results: [] });
    if (url.pathname === '/tracks/') {
      const id = url.searchParams.get('id');
      if (id) return json({ headers: head('success', 0), results: TRACKS[Number(id)] ? [TRACKS[Number(id)]()] : [] });
      return json({ headers: head('success', 0), results: [TRACKS[1](), TRACKS[2](), TRACKS[3]()] });
    }
    return json({ headers: head('failed', 3, 'Unknown method'), results: [] });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.FOREMAN_JAMENDO_API = base;
  process.env.FOREMAN_JAMENDO_DOWNLOAD_HOSTS = '127.0.0.1';
});
after(() => server.close());

function setup(plugin: unknown = { agents: ['musica'] }) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-jamendo-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: '.foreman/bus.db', timezone: 'Europe/Madrid', planners: ['lead'], agents: ['lead', 'musica'].map((id) => ({ id, name: id, description: 'x', prompt: 'x' })), plugins: { jamendo: plugin } }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  const tool = (name: string, agent = 'musica') => tools(bus, { agent, ticketId: undefined }).find((x) => x.name === name) as any;
  const search = (a: Record<string, unknown>) => tool('jamendo_search').run(a) as Promise<string>;
  const download = (a: Record<string, unknown>) => tool('jamendo_download').run(a) as Promise<string>;
  return { dir, path, config, bus, tool, search, download };
}
const key = (config: Parameters<typeof writeJamendoSecret>[0], apiKey = 'buena') => writeJamendoSecret(config, { apiKey, connectedAt: '2026-11-19T10:00:00Z', lastError: null });
const lastSearch = () => calls.filter((c) => c.startsWith('/tracks/') && !/[?&]id=/.test(c)).at(-1)!;

test('jamendo: la configuración y su categoría', () => {
  assert.deepEqual(parsePlugins({ jamendo: true }, ['a'], ['a']).jamendo, { agents: ['a'] });
  assert.deepEqual(parsePlugins({ jamendo: { nonCommercial: true } }, ['a'], ['a']).jamendo, { agents: ['a'], nonCommercial: true });
  assert.equal(PLUGINS.find((p) => p.id === 'jamendo')?.category, 'art');
});

test('jamendo: qué licencias se pueden usar', () => {
  assert.deepEqual(usableJamendoLicense('http://creativecommons.org/licenses/by/3.0/'), { kind: 'cc-by', short: 'CC BY 3.0' });
  assert.deepEqual(usableJamendoLicense('https://creativecommons.org/licenses/by-sa/4.0/deed.es'), { kind: 'cc-by-sa', short: 'CC BY-SA 4.0' });
  assert.deepEqual(usableJamendoLicense('http://creativecommons.org/licenses/by-sa/3.0/es/'), { kind: 'cc-by-sa', short: 'CC BY-SA 3.0' });
  assert.deepEqual(usableJamendoLicense('http://creativecommons.org/licenses/by-nc/3.0/'), { kind: 'cc-by-nc', short: 'CC BY-NC 3.0' });
  assert.deepEqual(usableJamendoLicense('http://creativecommons.org/licenses/by-nc-sa/3.0/de/'), { kind: 'cc-by-nc-sa', short: 'CC BY-NC-SA 3.0' });
  for (const nope of ['http://creativecommons.org/licenses/by-nd/3.0/', 'http://creativecommons.org/licenses/by-nc-nd/3.0/', 'http://evil.example/licenses/by/3.0/', ''])
    assert.equal(usableJamendoLicense(nope), null, nope);
});

test('jamendo: solo los agentes elegidos y con clave', async () => {
  const { tool, search } = setup();
  assert.ok(!tool('jamendo_search', 'lead'));
  assert.ok(tool('jamendo_download') && tool('jamendo_status'));
  await assert.rejects(search({ query: 'chill' }), /la clave de Jamendo no está puesta/);
});

test('jamendo: busca por texto y etiquetas, solo con licencias libres', async () => {
  const { config, search } = setup();
  key(config);
  const said = await search({ query: 'sunny day', tags: ['lofi', 'chill'], fuzzytags: ['piano', 'guitar'], vocalinstrumental: 'instrumental', speed: ['low', 'medium'], min_duration: 60, max_duration: 180, order: 'popularity_total', page: 2 });
  const raw = lastSearch();
  assert.match(raw, /[?&]tags=lofi\+chill(&|$)/);
  assert.match(raw, /[?&]fuzzytags=piano\+guitar(&|$)/);
  assert.match(raw, /[?&]speed=low\+medium(&|$)/);
  const q = new URL(raw, 'http://x').searchParams;
  assert.equal(q.get('search'), 'sunny day');
  assert.equal(q.get('vocalinstrumental'), 'instrumental');
  assert.equal(q.get('durationbetween'), '60_180');
  assert.equal(q.get('order'), 'popularity_total');
  assert.equal(q.get('offset'), '15');
  assert.equal(q.get('limit'), '15');
  assert.match(q.get('include') ?? '', /licenses/);
  // CC BY only by default: the BY-SA and the NC ones never reach the agent.
  assert.match(said, /#1 · Canción 1 · Artista 1 · CC BY 3\.0 · 2:34/);
  assert.match(said, /lounge, piano, chill/);
  assert.doesNotMatch(said, /#2 ·|#3 ·/);
  assert.match(said, /2 descartadas por su licencia/);
  const both = await search({ query: 'x', licenses: ['cc-by', 'cc-by-sa'] });
  assert.match(both, /#2 · Canción 2 · Artista 2 · CC BY-SA 3\.0/);
  assert.doesNotMatch(both, /#3 ·/);
  await assert.rejects(search({ query: 'x', licenses: ['cc-by-nc'] }), /solo si el proyecto es no comercial[\s\S]*Configuración → Plugins → Jamendo/);
  await assert.rejects(search({ query: 'x', licenses: ['cc-by-nd'] }), /solo cc-by y cc-by-sa/);
  await assert.rejects(search({ query: 'x', order: 'rating' }), /relevance, popularity_total/);
  await assert.rejects(search({ query: 'x', speed: ['fast'] }), /«speed»/);
  await assert.rejects(search({}), /algo que buscar/);
});

test('jamendo: descarga la canción con su crédito', async () => {
  const { dir, config, download, tool } = setup();
  key(config);
  const said = await download({ id: 1, path: 'musica/sol' });
  assert.deepEqual(readFileSync(join(dir, 'musica/sol.mp3')), MP3);
  const side = JSON.parse(readFileSync(join(dir, 'musica/sol.mp3.json'), 'utf8'));
  assert.equal(side.license, 'CC BY 3.0');
  assert.equal(side.licenseUrl, 'http://creativecommons.org/licenses/by/3.0/');
  assert.equal(side.credit, '"Canción 1" de Artista 1 (https://www.jamendo.com/track/1), licencia CC BY 3.0, vía Jamendo');
  assert.ok(said.includes(side.credit));
  assert.match(said, /va en el texto del post/);
  const dl = new URL(calls.filter((c) => c.startsWith('/tracks/?') && /[?&]id=1(&|$)/.test(c)).at(-1)!, 'http://x').searchParams;
  assert.equal(dl.get('audiodlformat'), 'mp32');
  assert.ok(!calls.filter((c) => c.startsWith('/download/')).some((c) => c.includes('buena')), 'la clave no va a la descarga');

  // BY-SA only when asked; NC and ND never.
  await assert.rejects(download({ id: 2, path: 'musica/sa' }), /es CC BY-SA 3\.0[\s\S]*licenses/);
  await download({ id: 2, path: 'musica/sa', licenses: ['cc-by', 'cc-by-sa'] });
  assert.match(JSON.parse(readFileSync(join(dir, 'musica/sa.mp3.json'), 'utf8')).credit, /licencia CC BY-SA 3\.0, vía Jamendo$/);
  await assert.rejects(download({ id: 3, path: 'musica/no3', licenses: ['cc-by', 'cc-by-sa'] }), /no comercial[\s\S]*Configuración → Plugins → Jamendo/);
  await assert.rejects(download({ id: 7, path: 'musica/no7', licenses: ['cc-by', 'cc-by-sa'] }), /solo se pueden usar CC BY y CC BY-SA/);
  for (const id of [3, 7]) assert.ok(!existsSync(join(dir, `musica/no${id}.mp3`)));
  await assert.rejects(download({ id: 4, path: 'musica/cerrada' }), /no deja descargarla/);
  await assert.rejects(download({ id: 5, path: 'musica/fuera' }), /no es de jamendo\.com/);
  await assert.rejects(download({ id: 6, path: 'musica/redir' }), /no es de jamendo\.com/);
  assert.ok(!existsSync(join(dir, 'musica/redir.mp3')));
  await assert.rejects(download({ id: 99, path: 'musica/nada' }), /Jamendo no tiene esa canción/);

  await download({ id: 1, path: 'musica/sol-flac', format: 'flac' });
  assert.ok(existsSync(join(dir, 'musica/sol-flac.flac')));
  assert.match(await download({ id: 1, path: 'musica/sol' }), /Ya había un fichero/);
  await assert.rejects(download({ id: 1, path: '../fuera' }), /no está dentro del proyecto/);
  for (const path of ['.', 'musica/..', 'musica/']) await assert.rejects(download({ id: 1, path }), /un nombre de fichero/);

  assert.match(await tool('jamendo_status').run({}), /La clave está puesta[\s\S]*\d+ de 35\.000 peticiones este mes/);
  mode.value = 'limit';
  await assert.rejects(download({ id: 1, path: 'musica/otra' }), /limita las peticiones/);
  mode.value = 'ok';
  key(config, 'mala');
  await assert.rejects(download({ id: 1, path: 'musica/otra' }), /no acepta la clave/);
  // The key never shows up in what the agent reads, even in an error.
  await assert.rejects(download({ id: 1, path: 'musica/otra' }), (e: Error) => !e.message.includes('mala'));
});

test('jamendo: la clave se comprueba y no la ve ningún agente', async () => {
  const { config, bus } = setup();
  const plugin = new JamendoPlugin(bus, () => config.plugins.jamendo ?? null, () => {});
  await assert.rejects(plugin.connect('mala'), /no acepta la clave/);
  assert.equal(readJamendoSecret(config), null);
  const v = await plugin.connect('buena');
  assert.equal(v.connection?.hint, '…uena');
  assert.ok(!JSON.stringify(v).includes('"buena"'));
  plugin.disconnect();
  assert.equal(readJamendoSecret(config), null);
});

test('jamendo: las licencias no comerciales, solo en un proyecto no comercial', async () => {
  const { dir, config, search, download } = setup({ agents: ['musica'], nonCommercial: true });
  key(config);
  const said = await search({ query: 'x', licenses: ['cc-by', 'cc-by-sa', 'cc-by-nc', 'cc-by-nc-sa'] });
  assert.match(said, /#3 · Canción 3 · Artista 3 · CC BY-NC-SA 3\.0/);
  assert.doesNotMatch(await search({ query: 'x' }), /#3 ·/, 'por defecto, solo CC BY');
  await assert.rejects(download({ id: 3, path: 'musica/nc', licenses: ['cc-by-nc'] }), /es CC BY-NC-SA 3\.0[\s\S]*cc-by-nc-sa/);
  await download({ id: 3, path: 'musica/nc', licenses: ['cc-by-nc-sa'] });
  const side = JSON.parse(readFileSync(join(dir, 'musica/nc.mp3.json'), 'utf8'));
  assert.equal(side.nonCommercial, true);
  assert.match(side.credit, /licencia CC BY-NC-SA 3\.0, vía Jamendo$/);
  // Never ND, not even here.
  await assert.rejects(download({ id: 7, path: 'musica/nd', licenses: ['cc-by-nc'] }), /nunca/);
});
