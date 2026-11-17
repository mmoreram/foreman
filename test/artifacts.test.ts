import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-artifacts-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  return new Bus(loadConfig(path));
}

const call = (bus: Bus, env: Parameters<typeof tools>[1], name: string, args: Record<string, unknown>) => {
  const t = tools(bus, env).find((x) => x.name === name);
  assert.ok(t, `${name} para ${JSON.stringify(env)}`);
  return t.call(args);
};

test('artifacts: un agente los apunta con descripción, el mismo url no se apunta dos veces', () => {
  const bus = setup();
  const dev = { agent: 'dev', ticketId: 1 };
  assert.match(call(bus, dev, 'add_artifact', { url: 'https://claude.ai/artifact/aaa', title: 'Informe de rendimiento', description: 'Tiempos de carga por página, noviembre.' }), /Apuntado: «informe-de-rendimiento»/);
  call(bus, { agent: 'lead' }, 'add_artifact', { url: 'https://claude.ai/artifact/bbb', title: 'Diseño del onboarding', description: 'Tres pantallas, la versión aprobada.' });
  // Republished at the same address: it changes, it isn't added again.
  assert.match(call(bus, dev, 'add_artifact', { url: 'https://claude.ai/artifact/aaa', title: 'Informe de rendimiento', description: 'Con diciembre.' }), /^Cambiado/);
  const list = bus.artifacts();
  assert.deepEqual(list.map((a) => [a.id, a.by, a.description]), [
    ['diseno-del-onboarding', 'lead', 'Tres pantallas, la versión aprobada.'],
    ['informe-de-rendimiento', 'dev', 'Con diciembre.'],
  ]);
  assert.match(call(bus, dev, 'list_artifacts', {}), /Diseño del onboarding — https:\/\/claude\.ai\/artifact\/bbb/);
});

test('artifacts: sin descripción o sin https no se apuntan', () => {
  const bus = setup();
  const dev = { agent: 'dev', ticketId: 1 };
  assert.throws(() => call(bus, dev, 'add_artifact', { url: 'https://claude.ai/artifact/aaa', title: 'X', description: ' ' }), /description/);
  assert.throws(() => call(bus, dev, 'add_artifact', { url: 'http://x.test/a', title: 'X', description: 'Y' }), /https/);
  assert.throws(() => call(bus, dev, 'add_artifact', { url: 'no es una url', title: 'X', description: 'Y' }), /no es una dirección/);
  assert.equal(bus.artifacts().length, 0);
});

test('artifacts: se quitan por id o por url; los consejeros también los llevan; una acción no', () => {
  const bus = setup();
  call(bus, { agent: 'dev', ticketId: 1 }, 'add_artifact', { url: 'https://claude.ai/artifact/aaa', title: 'Uno', description: 'El primero.' });
  call(bus, { agent: 'dev', ticketId: 1 }, 'add_artifact', { url: 'https://claude.ai/artifact/bbb', title: 'Uno', description: 'Otro con el mismo nombre.' });
  assert.deepEqual(bus.artifacts().map((a) => a.id), ['uno-2', 'uno']);
  call(bus, { agent: 'dev', ticketId: 1 }, 'remove_artifact', { artifact: 'https://claude.ai/artifact/aaa', reason: 'Lo sustituye el otro.' });
  assert.deepEqual(bus.artifacts().map((a) => a.id), ['uno-2']);
  assert.ok(!tools(bus, { action: 'revisar' }).some((t) => t.name === 'add_artifact'));
  const advisor = tools(bus, { advisor: 'estratega' });
  assert.ok(['list_artifacts', 'add_artifact', 'remove_artifact'].every((n) => advisor.some((t) => t.name === n)));
  advisor.find((t) => t.name === 'add_artifact')!.call({ url: 'https://claude.ai/artifact/ccc', title: 'Mercado', description: 'Competidores y precios.' });
  assert.equal(bus.artifacts()[0].by, 'estratega');
  bus.removeArtifact('uno-2');
  assert.throws(() => bus.removeArtifact('uno-2'), /no hay ningún artifact/);
});
