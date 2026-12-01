import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { PLUGINS, type PluginId } from '../src/plugins.ts';
import { GeminiPlugin, readGeminiSecret, writeGeminiSecret } from '../src/gemini.ts';
import { FreesoundPlugin, readFreesoundSecret, writeFreesoundSecret } from '../src/freesound.ts';
import { JamendoPlugin, readJamendoSecret, writeJamendoSecret } from '../src/jamendo.ts';
import { InstagramPublisher, readIgSecret, writeIgSecret } from '../src/instagram.ts';
import { readVideoSecret, VideoPublisher, videoProfile, writeVideoSecret } from '../src/video.ts';
import { TIKTOK } from '../src/tiktok.ts';
import { YOUTUBE } from '../src/youtube.ts';
import { X } from '../src/x.ts';

const at = '2026-11-19T10:00:00.000Z';

/** What every plugin's connection has to do (specs/plugins.md, «Desactivar, desconectar y borrar»). */
type Case = {
  plugin: { disconnect(): void; reconnect(): unknown; forget(): void; view(): unknown };
  /** Whether Foreman sees it connected. */
  read: () => unknown;
  /** Connects it, as connecting from the panel would leave it. */
  seed: () => void;
  /** What else it keeps on this computer, deleted only by forget (a Chrome profile). */
  extra?: string;
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-disc-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  const path = join(dir, 'foreman.json');
  const plugins = Object.fromEntries(PLUGINS.map((p) => [p.id, p.id === 'youtube' ? { agents: ['a'], channel: '@canal' } : { agents: ['a'] }]));
  writeFileSync(path, JSON.stringify({ db: '.foreman/bus.db', planners: ['a'], plugins, agents: [{ id: 'a', name: 'a', description: 'a', prompt: 'x' }] }));
  const config = loadConfig(path);
  return { config, bus: new Bus(config) };
}

/** One per plugin in PLUGINS: a new plugin has to be added here, with the same three actions. */
function cases(config: Config, bus: Bus): Record<PluginId, Case> {
  const settings = (id: PluginId) => () => config.plugins[id] ?? null;
  const video = (driver: typeof TIKTOK): Case => {
    const id = driver.id;
    return {
      plugin: new VideoPublisher(bus, driver, settings(id), () => {}),
      read: () => readVideoSecret(config, id),
      seed: () => {
        writeVideoSecret(config, id, { account: '@cuenta', connectedAt: at, checkedAt: at, sessionExpires: null, lastError: null });
        mkdirSync(videoProfile(config, id), { recursive: true });
      },
      extra: videoProfile(config, id),
    };
  };
  return {
    instagram: {
      plugin: new InstagramPublisher(bus, settings('instagram'), () => {}),
      read: () => readIgSecret(config),
      seed: () => writeIgSecret(config, { userId: '1', username: 'cuenta', accessToken: 'tok', connectedAt: at, refreshedAt: at, expiresAt: null, api: 'facebook' }),
    },
    tiktok: video(TIKTOK),
    youtube: video(YOUTUBE),
    x: video(X),
    gemini: {
      plugin: new GeminiPlugin(bus, settings('gemini'), () => {}),
      read: () => readGeminiSecret(config),
      seed: () => writeGeminiSecret(config, { apiKey: 'AIzaClave1234', connectedAt: at, lastError: null }),
    },
    freesound: {
      plugin: new FreesoundPlugin(bus, settings('freesound'), () => {}),
      read: () => readFreesoundSecret(config),
      seed: () => writeFreesoundSecret(config, { apiKey: 'fsclave1234', connectedAt: at, lastError: null }),
    },
    jamendo: {
      plugin: new JamendoPlugin(bus, settings('jamendo'), () => {}),
      read: () => readJamendoSecret(config),
      seed: () => writeJamendoSecret(config, { apiKey: 'jmclave1234', connectedAt: at, lastError: null }),
    },
  };
}

test('plugins: todos están en esta prueba (uno nuevo tiene que desconectar, volver a conectar y borrar como los demás)', () => {
  const { config, bus } = setup();
  assert.deepEqual(Object.keys(cases(config, bus)).sort(), PLUGINS.map((p) => p.id).sort());
});

test('plugins: desconectar guarda la clave, el token o la sesión; volver a conectar sigue con ellos; borrar los quita', () => {
  const { config, bus } = setup();
  for (const [id, k] of Object.entries(cases(config, bus))) {
    k.seed();
    assert.ok(k.read(), `${id}: conectado`);
    k.plugin.disconnect();
    assert.equal(k.read(), null, `${id}: desconectado, para Foreman no hay conexión`);
    const c = (k.plugin.view() as any).connection;
    assert.ok(c?.off, `${id}: el panel sigue viendo lo guardado, desconectado`);
    if (k.extra) assert.ok(existsSync(k.extra), `${id}: la sesión de Chrome se queda en este ordenador`);
    k.plugin.reconnect();
    assert.ok(k.read(), `${id}: vuelve a estar conectado, sin pegar nada`);
    assert.equal((k.plugin.view() as any).connection.off ?? null, null);
    k.plugin.forget();
    assert.equal(k.read(), null);
    assert.equal((k.plugin.view() as any).connection, null, `${id}: borrado de verdad`);
    if (k.extra) assert.equal(existsSync(k.extra), false, `${id}: borrar sí cierra la sesión`);
  }
});
