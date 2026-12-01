import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { Chat } from '../src/chat.ts';
import { loadConfig } from '../src/config.ts';
import { Settle } from '../src/dispatcher.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('Settle: sin nada en segundo plano corta tras la gracia; con algo, espera a que acabe; un turno nuevo anula el corte', async () => {
  const limits = { resultGraceSeconds: 0.05, backgroundWaitMinutes: 0.005 };
  let ended = 0;
  const plain = new Settle(limits, () => ended++);
  plain.feed({ type: 'result', result: 'hecho' });
  await wait(100);
  assert.equal(ended, 1, 'sin nada en segundo plano: la gracia de siempre');
  assert.ok(plain.settled && !plain.gaveUpOnBackground);

  ended = 0;
  const bg = new Settle(limits, () => ended++);
  bg.feed({ type: 'system', subtype: 'task_started', task_id: 't1', is_backgrounded: true });
  bg.feed({ type: 'result', result: 'lanzado' });
  assert.ok(bg.waitingOnBackground);
  await wait(100);
  assert.equal(ended, 0, 'con un deploy en segundo plano no se corta tras la gracia');
  bg.feed({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed' });
  bg.feed({ type: 'system', subtype: 'init' });
  assert.ok(!bg.waitingOnBackground, 'el turno nuevo anula la espera');
  bg.feed({ type: 'result', result: 'desplegado' });
  await wait(100);
  assert.equal(ended, 1, 'tras el último resultado, la gracia de siempre');
  assert.ok(!bg.gaveUpOnBackground);

  ended = 0;
  const stuck = new Settle(limits, () => ended++);
  stuck.feed({ type: 'system', subtype: 'task_started', task_id: 't2', is_backgrounded: true });
  stuck.feed({ type: 'result', result: 'lanzado' });
  await wait(450);
  assert.equal(ended, 1, 'algo en segundo plano que no acaba se corta en backgroundWaitMinutes');
  assert.ok(stuck.gaveUpOnBackground);

  ended = 0;
  const resumed = new Settle(limits, () => ended++);
  resumed.feed({ type: 'system', subtype: 'task_notification', task_id: 'viejo', status: 'stopped' });
  resumed.feed({ type: 'result', result: '' });
  resumed.feed({ type: 'system', subtype: 'init' });
  await wait(100);
  assert.equal(ended, 0, 'el resultado vacío de una sesión retomada no corta el turno que viene detrás');
});

/** A `claude` that prints the given stream-json lines, waiting where a line is a number (ms). */
function script(dir: string, name: string, lines: (object | number)[]): string {
  const path = join(dir, `${name}.mjs`);
  writeFileSync(
    path,
    `#!/usr/bin/env node
// It starts with its prompt (the first message on stdin, as the Chat sends it), as Claude Code does.
process.stdin.once('data', async () => {
  for (const l of ${JSON.stringify(lines)}) {
    if (typeof l === 'number') await new Promise((r) => setTimeout(r, l));
    else console.log(JSON.stringify(l));
  }
  process.exit(0);
});
`,
  );
  chmodSync(path, 0o755);
  return path;
}

function chatWith(lines: (object | number)[]) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-bg-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      claudeBin: script(dir, 'claude', lines),
      planners: ['lead'],
      limits: { resultGraceSeconds: 0.2 },
      agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }],
    }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  return { bus, chat: new Chat(bus, config, ['true'], () => {}) };
}

async function answers(bus: Bus, chat: Chat, id: number, timeout = 8000) {
  const start = Date.now();
  while (chat.status(id) && Date.now() - start < timeout) await wait(50);
  return bus.chat(id).filter((m) => m.author === 'lead');
}

test('chat: un deploy en segundo plano no se corta; lo que dijo al lanzarlo sale ya y sigue al terminar, como en la terminal', async () => {
  const S = { session_id: 'sess-bg' };
  const { bus, chat } = chatWith([
    { type: 'system', subtype: 'init', ...S },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'firebase deploy', run_in_background: true } }] }, ...S },
    { type: 'system', subtype: 'task_started', task_id: 'b1', is_backgrounded: true, ...S },
    { type: 'result', is_error: false, result: 'Deploy lanzado; te cuento cuando acabe.', ...S },
    1200,
    { type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed', ...S },
    { type: 'system', subtype: 'init', ...S },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Hecho' }] }, ...S },
    { type: 'result', is_error: false, result: 'Desplegado en producción.', ...S },
  ]);
  const c = chat.start('Despliega');
  await wait(700);
  const early = bus.chat(c.id).filter((m) => m.author === 'lead');
  assert.deepEqual(early.map((m) => m.body), ['Deploy lanzado; te cuento cuando acabe.'], 'lo que dijo al lanzarlo sale en ese momento');
  assert.ok(chat.status(c.id), 'y la respuesta sigue en marcha, esperando al deploy');
  const all = await answers(bus, chat, c.id);
  assert.deepEqual(all.map((m) => [m.body, !!m.error]), [['Deploy lanzado; te cuento cuando acabe.', false], ['Desplegado en producción.', false]]);
  chat.stop();
});

test('chat: al retomar una sesión con avisos de lo que quedó cortado, el resultado vacío del principio no se come la respuesta', async () => {
  const S = { session_id: 'sess-r' };
  const { bus, chat } = chatWith([
    { type: 'system', subtype: 'task_notification', task_id: 'viejo', status: 'stopped', ...S },
    { type: 'system', subtype: 'init', ...S },
    { type: 'result', is_error: false, num_turns: 0, result: '', ...S },
    { type: 'system', subtype: 'init', ...S },
    600,
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'tail deploy.log' } }] }, ...S },
    { type: 'result', is_error: false, result: 'El build sigue compilando.', ...S },
  ]);
  const c = chat.start('¿Cómo va?');
  const all = await answers(bus, chat, c.id);
  assert.deepEqual(all.map((m) => m.body), ['El build sigue compilando.']);
  chat.stop();
});
