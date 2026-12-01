import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLUGIN_CATEGORIES, PLUGINS } from '../src/plugins.ts';

test('plugins: cada plugin tiene una categoría conocida', () => {
  const ids = PLUGIN_CATEGORIES.map((c) => c.id);
  assert.deepEqual(ids, ['social', 'ai', 'art']);
  assert.deepEqual(PLUGIN_CATEGORIES.map((c) => c.name), ['Redes sociales', 'Proveedores de IA', 'Arte y efectos']);
  for (const p of PLUGINS) assert.ok(ids.includes(p.category), `${p.id} sin categoría`);
  const cat = (id: string) => PLUGINS.find((p) => p.id === id)?.category;
  for (const id of ['instagram', 'tiktok', 'youtube', 'x']) assert.equal(cat(id), 'social');
  assert.equal(cat('gemini'), 'ai');
});
