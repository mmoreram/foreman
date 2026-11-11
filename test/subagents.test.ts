import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { subagentArgs, subagentsFor } from '../src/subagents.ts';

function config(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-subagents-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }], ...extra }));
  return loadConfig(path);
}

test('subagentes: cada papel recibe los suyos', () => {
  const c = config();
  assert.deepEqual(Object.keys(subagentsFor(c, 'crew')).sort(), ['explorador', 'revisor-de-tareas', 'verificador']);
  assert.deepEqual(Object.keys(subagentsFor(c, 'chat')).sort(), ['explorador', 'investigador', 'revisor-de-tareas']);
  assert.deepEqual(Object.keys(subagentsFor(c, 'advisor')).sort(), ['explorador', 'investigador']);
  const [flag, json] = subagentArgs(c, 'crew');
  assert.equal(flag, '--agents');
  const parsed = JSON.parse(json);
  assert.equal(parsed.verificador.model, 'sonnet');
  assert.ok(!('roles' in parsed.verificador), 'Claude Code no ve los papeles');
  assert.match(parsed['revisor-de-tareas'].prompt, /^Eres la persona que va a recibir esta tarea/);
});

test('subagentes: un proyecto añade los suyos, cambia uno o quita uno', () => {
  const c = config({
    subagents: {
      verificador: false,
      'revisor-legal': { description: 'Revisa textos legales', prompt: 'Eres abogado.', tools: ['Read'], model: 'opus', roles: ['advisor'] },
      explorador: { description: 'Otro', prompt: 'Otro explorador', model: 'inherit' },
    },
  });
  assert.ok(!subagentsFor(c, 'crew').verificador);
  assert.deepEqual(subagentsFor(c, 'advisor')['revisor-legal'], { description: 'Revisa textos legales', prompt: 'Eres abogado.', tools: ['Read'], model: 'opus' });
  assert.ok(!subagentsFor(c, 'crew')['revisor-legal'], 'solo para sus papeles');
  assert.equal(subagentsFor(c, 'crew').explorador.prompt, 'Otro explorador');
  assert.deepEqual(subagentArgs(config({ subagents: { 'revisor-de-tareas': false, verificador: false, explorador: false } }), 'crew'), []);
  assert.throws(() => config({ subagents: { 'Mal Nombre': false } }), /minúsculas/);
  assert.throws(() => config({ subagents: { x: { description: 'x' } } }), /falta «prompt»/);
  assert.throws(() => config({ subagents: { x: { description: 'x', prompt: 'y', model: 'gpt' } } }), /model/);
  assert.throws(() => config({ subagents: { x: { description: 'x', prompt: 'y', roles: ['jefe'] } } }), /roles/);
});
