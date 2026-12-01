import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { GeminiPlugin, imageUsd, readGeminiSecret } from '../src/gemini.ts';
import { tools } from '../src/mcp.ts';
import { parsePlugins } from '../src/plugins.ts';
import { ticket } from './helpers.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

// ── Gemini's API, imitated ──────────────────────────────────────────────────────────────────────
let server: Server;
const calls: { path: string; key: string; body: any }[] = [];
const mode = { value: 'ok' as 'ok' | 'blocked' | 'quota' };
before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const key = String(req.headers['x-goog-api-key'] ?? '');
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      calls.push({ path: req.url!, key, body });
      const json = (status: number, v: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(v)));
      if (key !== 'buena') return json(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
      if (req.url!.startsWith('/models?')) return json(200, { models: [{ name: 'models/gemini-nano-banana-2.1' }] });
      if (mode.value === 'quota') return json(429, { error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED' } });
      if (mode.value === 'blocked') return json(200, { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] });
      return json(200, { candidates: [{ content: { parts: [{ text: 'Aquí está.' }, { inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }] }, finishReason: 'STOP' }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.FOREMAN_GEMINI_API = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

function setup(plugin: Record<string, unknown> = { agents: ['arte'], perDay: 3 }) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-gemini-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  mkdirSync(join(dir, 'refs'));
  writeFileSync(join(dir, 'refs', 'personaje.png'), PNG);
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: '.foreman/bus.db', timezone: 'Europe/Madrid', planners: ['lead'], agents: ['lead', 'arte'].map((id) => ({ id, name: id, description: 'x', prompt: 'x' })), plugins: { gemini: plugin } }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  const plugin_ = new GeminiPlugin(bus, () => config.plugins.gemini ?? null, () => {});
  return { dir, config, bus, plugin: plugin_ };
}

test('gemini: la configuración, con sus valores por defecto y sus errores', () => {
  assert.deepEqual(parsePlugins({ gemini: true }, ['a'], ['a']).gemini, { agents: ['a'], model: 'gemini-nano-banana-2.1', size: '1K', perDay: 30 });
  assert.throws(() => parsePlugins({ gemini: { model: 'imagen-4' } }, ['a'], ['a']), /plugins\.gemini\.model/);
  assert.throws(() => parsePlugins({ gemini: { size: '1k' } }, ['a'], ['a']), /plugins\.gemini\.size/);
  assert.throws(() => parsePlugins({ gemini: { perDay: 0 } }, ['a'], ['a']), /de 1 a 500/);
  assert.equal(imageUsd('gemini-nano-banana-2.1', '2K'), 0.0504);
  assert.equal(imageUsd('gemini-3-pro-image', '4K'), 0.24);
});

test('gemini: la clave se comprueba con Google y no la ve ningún agente', async () => {
  const { config, plugin } = setup();
  await assert.rejects(plugin.connect('mala'), /Google no acepta la clave/);
  assert.equal(readGeminiSecret(config), null);
  const v = await plugin.connect('buena');
  assert.equal(v.connection?.hint, '…uena');
  assert.ok(!JSON.stringify(v).includes('"buena"'), 'el panel no recibe la clave');
  assert.equal(readGeminiSecret(config)?.apiKey, 'buena');
});

test('gemini: crea la imagen donde dice el agente, con sus referencias, y lleva la cuenta del día y de lo que cuesta', async () => {
  const { dir, bus, plugin } = setup();
  const t = ticket(bus, { from: 'human', to: 'arte' });
  const tool = (name: string, agent = 'arte') => tools(bus, { agent, ticketId: t.id }).find((x) => x.name === name);
  assert.ok(!tool('gemini_image', 'lead'), 'solo los agentes elegidos');
  const run = (args: Record<string, unknown>) => (tool('gemini_image') as any).run(args) as Promise<string>;
  await assert.rejects(run({ prompt: 'x', out: 'img/a' }), /la clave de Gemini no está puesta/);
  await plugin.connect('buena');

  const said = await run({ prompt: 'Una abeja bailando, ilustración plana', out: 'posts/uno/abeja.jpg', aspect: '9:16', size: '2K', references: ['refs/personaje.png'] });
  assert.match(said, /Imagen guardada en posts\/uno\/abeja\.png \(image\/png[\s\S]*Hoy van 1 de 3[\s\S]*Gemini dice: Aquí está\./);
  assert.deepEqual(readFileSync(join(dir, 'posts/uno/abeja.png')), PNG);
  const sent = calls.at(-1)!;
  assert.equal(sent.path, '/models/gemini-nano-banana-2.1:generateContent');
  assert.equal(sent.key, 'buena');
  assert.deepEqual(sent.body.generationConfig, { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { imageSize: '2K', aspectRatio: '9:16' } });
  assert.deepEqual(sent.body.contents[0].parts[1], { inline_data: { mime_type: 'image/png', data: PNG.toString('base64') } });

  // Never outside the project, nor in Foreman's or git's folders.
  await assert.rejects(run({ prompt: 'x', out: '../fuera' }), /no está dentro del proyecto/);
  await assert.rejects(run({ prompt: 'x', out: '.foreman/x' }), /carpeta de Foreman o de git/);
  for (const out of ['.', 'posts/..']) await assert.rejects(run({ prompt: 'x', out }), /un nombre de fichero/);
  await assert.rejects(run({ prompt: 'x', out: 'a', references: ['/etc/hostname'] }), /no está dentro del proyecto/);
  await assert.rejects(run({ prompt: 'x', out: 'a', size: '1k' }), /K mayúscula/);
  // A file already there: paid for, so kept beside it.
  assert.match(await run({ prompt: 'otra', out: 'posts/uno/abeja' }), /Ya había un fichero en posts\/uno\/abeja\.png: la imagen nueva está en posts\/uno\/abeja-\w+\.png/);
  // Blocked by Google: nothing written, noted as failed, doesn't count.
  mode.value = 'blocked';
  await assert.rejects(run({ prompt: 'algo prohibido', out: 'b' }), /no ha devuelto ninguna imagen \(SAFETY\)/);
  mode.value = 'quota';
  await assert.rejects(run({ prompt: 'x', out: 'c' }), /limita las peticiones/);
  mode.value = 'ok';
  assert.ok(!existsSync(join(dir, 'b.png')));
  await run({ prompt: 'tercera', out: 'd' });
  // The daily cap.
  await assert.rejects(run({ prompt: 'cuarta', out: 'e' }), /hoy ya se han hecho 3 imágenes con Gemini, el máximo del proyecto \(3\)/);
  assert.match(await (tool('gemini_status') as any).call({}), /Hoy van 3 de 3 imágenes \(quedan 0\)/);

  const sum = plugin.log.summary(30);
  assert.equal(sum.images, 3);
  assert.equal(Math.round(sum.usd * 10000) / 10000, Math.round((0.0504 + 0.0336 * 2) * 10000) / 10000);
  const v = plugin.view();
  assert.equal(v.images.filter((i) => !i.ok).length, 2, 'los fallos también se ven');
  assert.equal(readFileSync(plugin.imageFile(v.images.find((i) => i.ok)!.id).path).length, PNG.length);
});
