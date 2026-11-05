import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';
import { runError } from '../src/dispatcher.ts';
import { readRegistry } from '../src/projects.ts';
import { checkProposal, extractProposal, folderPath, inspectFolder, Setup } from '../src/setup.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function until(check: () => boolean, ms = 10_000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (check()) return resolve();
      if (Date.now() - start > ms) return reject(new Error('timeout'));
      setTimeout(poll, 30);
    };
    poll();
  });
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-setup-'));
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const registry = join(dir, 'config', 'projects.json');
  const s = new Setup({ dir: join(dir, 'config'), claudeBin: fake, timeoutMs: 10_000, registry, onChange: () => {} });
  return { dir, registry, s };
}

const proposal = (over: Record<string, unknown> = {}) => ({
  name: 'Mi app',
  summary: 'Prueba',
  planners: ['dev'],
  agents: [{ id: 'dev', name: 'Desarrollo', description: 'Código', prompt: 'Eres dev.', model: 'sonnet' }],
  guide: '# Guía',
  ...over,
});

test('nuevo proyecto: la carpeta se mira sin tocarla', () => {
  const { dir, registry } = setup();
  assert.equal(folderPath('~/x'), join(homedir(), 'x'));
  assert.equal(folderPath('/tmp/../tmp/y'), '/tmp/y');
  assert.throws(() => folderPath('  '), /ruta/);

  const nueva = inspectFolder(join(dir, 'nueva'), registry);
  assert.deepEqual([nueva.exists, nueva.empty, nueva.config], [false, true, null]);
  assert.ok(!existsSync(join(dir, 'nueva')));

  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  writeFileSync(join(repo, 'README.md'), '# Repo');
  writeFileSync(join(repo, 'package.json'), '{}');
  const info = inspectFolder(repo, registry);
  assert.deepEqual([info.exists, info.empty], [true, false]);
  assert.deepEqual(info.signals, ['git', 'README.md', 'package.json']);

  writeFileSync(join(dir, 'fichero'), 'x');
  assert.throws(() => inspectFolder(join(dir, 'fichero'), registry), /no una carpeta/);
});

test('nuevo proyecto: la propuesta sale del bloque y se valida como un foreman.json', () => {
  const text = 'Antes\n\n```foreman-propuesta\n{"a":1}\n```\n\nEntre\n\n```foreman-propuesta\n{"b":2}\n```\nDespués';
  assert.deepEqual(extractProposal(text), { body: 'Antes\n\nEntre\n\nDespués', block: '{"b":2}' });
  assert.deepEqual(extractProposal('Sin bloque'), { body: 'Sin bloque', block: null });

  assert.equal(checkProposal(proposal(), '/tmp/x').agents[0].id, 'dev');
  assert.throws(() => checkProposal(proposal({ planners: ['nadie'] }), '/tmp/x'), /planners: no existe el agente «nadie»/);
  assert.throws(() => checkProposal(proposal({ agents: [{ id: 'Dev Mal', name: 'x', description: 'x', prompt: 'x', model: 'sonnet' }], planners: ['Dev Mal'] }), '/tmp/x'), /agent id inválido/);
  assert.throws(() => checkProposal(proposal({ agents: [{ id: 'dev', name: 'x', description: '', prompt: 'x', model: 'sonnet' }] }), '/tmp/x'), /le falta «description»/);
  assert.throws(() => checkProposal(proposal({ planners: [] }), '/tmp/x'), /planners/);
  assert.throws(() => checkProposal(null, '/tmp/x'), /objeto/);
});

test('nuevo proyecto: conversación, propuesta corregida y creación sin sobrescribir', async () => {
  const { dir, registry, s } = setup();
  const folder = join(dir, 'mi-app');
  s.start(folder);
  assert.throws(() => s.start(folder), /a medias/);
  await until(() => s.view()!.messages.length === 1 && !s.view()!.running);
  // The folder doesn't exist yet: the assistant runs from the home folder and nothing is created.
  assert.match(s.view()!.messages[0].body, new RegExp(`Cwd ${homedir()}\\.`));
  assert.ok(!existsSync(folder));
  assert.throws(() => s.create(), /propuesta válida/);

  // A wrong proposal goes back to the assistant once, and the fixed one is what's kept.
  s.send('Hazla mal');
  await until(() => s.view()!.messages.length === 4 && !s.view()!.running);
  const v = s.view()!;
  assert.deepEqual(v.messages.map((m) => m.body), [v.messages[0].body, 'Hazla mal', 'Te propongo esto.', 'Corregida.']);
  assert.equal(v.proposalError, null);
  assert.deepEqual(v.proposal!.planners, ['dev']);

  const { configPath, id } = s.create();
  assert.equal(id, 'mi-app');
  assert.equal(configPath, join(folder, 'foreman.json'));
  const config = loadConfig(configPath);
  assert.deepEqual(config.agents.map((a) => a.id), ['dev', 'qa']);
  assert.deepEqual(config.planners, ['dev']);
  assert.equal(config.guide, join(folder, 'docs/foreman.md'));
  assert.match(readFileSync(config.guide!, 'utf8'), /Quién es quién/);
  assert.deepEqual(config.defaults.disallowedTools, ['Bash(git push*)', 'Bash(npm publish*)']);
  assert.equal(readFileSync(join(folder, '.foreman/.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(readRegistry(registry).map((e) => e.id), ['mi-app']);
  assert.equal(s.view(), null, 'la conversación se acaba al crear');

  // Same folder again: it is registered, and creating would overwrite.
  const again = inspectFolder(folder, registry);
  assert.deepEqual([again.config, again.registered], [configPath, 'mi-app']);
  assert.throws(() => s.start(folder), /ya tiene foreman.json/);
  assert.throws(() => s.register(folder), /ya está registrada/);
});

test('nuevo proyecto: una carpeta con foreman.json se añade tal cual, y se puede empezar de nuevo', async () => {
  const { dir, registry, s } = setup();
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  assert.throws(() => s.register(repo), /no tiene foreman.json/);
  writeFileSync(join(repo, 'foreman.json'), JSON.stringify({ name: 'Otro', planners: ['x'], agents: [] }));
  assert.throws(() => s.register(repo), /no carga: planners/);
  writeFileSync(join(repo, 'foreman.json'), JSON.stringify({ name: 'Otro', agents: [{ id: 'a', name: 'A', description: 'a', prompt: 'a' }] }));
  assert.equal(s.register(repo).id, 'otro');
  assert.deepEqual(readRegistry(registry).map((e) => e.id), ['otro']);

  const empty = join(dir, 'vacia');
  mkdirSync(empty);
  s.start(empty);
  await until(() => !!s.view()?.messages.length);
  assert.match(s.view()!.messages[0].body, new RegExp(`Cwd ${empty}\\.`));
  s.reset();
  assert.equal(s.view(), null);
  s.start(empty);
  await until(() => !!s.view()?.messages.length && !s.view()!.running);
});

test('nuevo proyecto: sin sesión en Claude Code lo dice antes de empezar, y en palabras que se entienden', () => {
  const { dir, s } = setup();
  process.env.FAKE_CLAUDE_LOGGED_OUT = '1';
  try {
    assert.throws(() => s.start(join(dir, 'app')), /no tiene la sesión iniciada.*claude auth login/);
    assert.equal(s.view(), null, 'no se empieza nada');
  } finally {
    delete process.env.FAKE_CLAUDE_LOGGED_OUT;
  }
  assert.match(runError('Not logged in · Please run /login'), /^Claude Code no tiene la sesión iniciada.*\(Not logged in · Please run \/login\)$/);
  assert.equal(runError('otro fallo'), 'otro fallo');
});
