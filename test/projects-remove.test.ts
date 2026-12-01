import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { addProject, purgeProjectData, readRegistry, removeProject } from '../src/projects.ts';

function project(db?: string) {
  const root = mkdtempSync(join(tmpdir(), 'foreman-remove-'));
  const configPath = join(root, 'foreman.json');
  writeFileSync(configPath, JSON.stringify({ ...(db ? { db } : {}), agents: [{ id: 'a', name: 'A', description: 'x', prompt: 'x' }] }));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'app.ts'), 'código');
  writeFileSync(join(root, 'CLAUDE.md'), 'guía');
  return { root, configPath, config: loadConfig(configPath) };
}

test('quitar un proyecto: sale del registro y lo demás se queda', () => {
  const registry = join(mkdtempSync(join(tmpdir(), 'foreman-reg-')), 'projects.json');
  const { configPath } = project();
  const id = addProject(configPath, 'Prueba', registry);
  assert.equal(removeProject(id, registry), true);
  assert.deepEqual(readRegistry(registry), []);
  assert.equal(removeProject(id, registry), false, 'ya no está');
  assert.ok(existsSync(configPath), 'quitar no borra nada');
});

test('borrar sus datos: la carpeta .foreman, su foreman.json y sus secretos; nunca el código', () => {
  const { root, configPath, config } = project();
  mkdirSync(join(root, '.foreman', 'logs'), { recursive: true });
  writeFileSync(config.db, 'db');
  writeFileSync(join(root, '.foreman', 'logs', 'run.log'), 'log');
  const secrets = mkdtempSync(join(tmpdir(), 'foreman-secrets-'));
  const gone = purgeProjectData(config, configPath, secrets);
  assert.deepEqual(gone, [join(root, '.foreman'), configPath, secrets]);
  assert.ok(!existsSync(join(root, '.foreman')) && !existsSync(configPath) && !existsSync(secrets));
  assert.ok(existsSync(join(root, 'src', 'app.ts')) && existsSync(join(root, 'CLAUDE.md')), 'el código se queda');
});

test('borrar sus datos con la base de datos fuera de .foreman: solo sus ficheros, no la carpeta', () => {
  const { root, configPath, config } = project('bus.db');
  for (const s of ['', '-wal', '-shm']) writeFileSync(`${config.db}${s}`, 'db');
  const gone = purgeProjectData(config, configPath, join(root, 'no-hay-secretos'));
  assert.deepEqual(gone, [config.db, `${config.db}-wal`, `${config.db}-shm`, configPath]);
  assert.ok(existsSync(root) && existsSync(join(root, 'src', 'app.ts')), 'la carpeta del proyecto, intacta');
});
