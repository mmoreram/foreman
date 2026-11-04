import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { listSpecs, readSpec } from '../src/specs.ts';

function project(extra: Record<string, unknown> = {}, withDocs = true) {
  const root = mkdtempSync(join(tmpdir(), 'foreman-specs-'));
  if (withDocs) {
    mkdirSync(join(root, 'docs', 'api'), { recursive: true });
    writeFileSync(join(root, 'docs', 'feed.md'), '# Formato del feed\n\nVer [la API](api/search.md).\n');
    writeFileSync(join(root, 'docs', 'api', 'search.md'), '```md\n# no es el título\n```\n\n# Búsqueda\n');
    writeFileSync(join(root, 'docs', 'sin-titulo.md'), 'Solo texto.\n');
    writeFileSync(join(root, 'docs', 'notas.txt'), 'no es markdown');
    mkdirSync(join(root, 'docs', '.oculta'));
    writeFileSync(join(root, 'docs', '.oculta', 'x.md'), '# Oculta\n');
  }
  writeFileSync(join(root, 'SECRETO.md'), '# Fuera\n');
  const path = join(root, 'foreman.json');
  writeFileSync(path, JSON.stringify({ agents: [{ id: 'dev', name: 'Dev', description: 'x', prompt: 'x' }], ...extra }));
  return { root, config: loadConfig(path) };
}

test('specs: por defecto docs/ si existe, una carpeta o una lista, y [] lo apaga', () => {
  const { root, config } = project();
  assert.deepEqual(config.specs, [join(root, 'docs')]);
  assert.deepEqual(project({}, false).config.specs, []);
  assert.deepEqual(project({ specs: 'docs/api' }).config.specs.map((d) => d.slice(-8)), ['docs/api']);
  assert.equal(project({ specs: ['docs', 'otra'] }).config.specs.length, 2);
  assert.deepEqual(project({ specs: [] }).config.specs, []);
  assert.throws(() => project({ specs: [3] }), /specs:/);
});

test('specs: lista los .md con su título y solo deja leer los de sus carpetas', () => {
  const { root, config } = project();
  assert.deepEqual(
    listSpecs(config).map((f) => [f.path, f.title]),
    [
      ['docs/api/search.md', 'Búsqueda'],
      ['docs/feed.md', 'Formato del feed'],
      ['docs/sin-titulo.md', 'sin-titulo'],
    ],
  );
  const spec = readSpec(config, 'docs/feed.md')!;
  assert.equal(spec.title, 'Formato del feed');
  assert.match(spec.content, /la API/);

  assert.equal(readSpec(config, 'SECRETO.md'), null);
  assert.equal(readSpec(config, 'docs/../SECRETO.md'), null);
  assert.equal(readSpec(config, join(root, 'SECRETO.md')), null);
  assert.equal(readSpec(config, 'docs/notas.txt'), null);
  assert.equal(readSpec(config, 'docs/no-existe.md'), null);
  symlinkSync(join(root, 'SECRETO.md'), join(root, 'docs', 'enlace.md'));
  assert.equal(readSpec(config, 'docs/enlace.md'), null);
});
