import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { checksFor, parseChecks } from '../src/checks.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

function setup(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-checks-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: ':memory:',
      planners: ['lead'],
      agents: ['lead', 'dev', 'web'].map((id) => ({ id, name: id, description: id, prompt: 'x' })),
      ...extra,
    }),
  );
  const bus = new Bus(loadConfig(path));
  return { dir, bus };
}

const complete = (bus: Bus, agent: string, ticketId: number) => tools(bus, { agent, ticketId }).find((t) => t.name === 'complete')!;

test('comprobaciones: el foreman.json se valida y cada una vale para sus agentes y sus rutas', () => {
  assert.throws(() => parseChecks([{ name: 'x' }]), /falta «run»/);
  assert.throws(() => parseChecks([{ name: 'x', run: 'true', timeout: 1 }]), /timeout/);
  assert.throws(() => parseChecks([{ name: 'x', run: 'a' }, { name: 'x', run: 'b' }]), /ya hay/);
  const { bus } = setup({
    checks: [
      { name: 'tests', run: 'true' },
      { name: 'web', run: 'true', paths: ['web/'], agents: ['web'] },
    ],
  });
  const c = bus.config;
  assert.deepEqual(checksFor(c, 'dev', []).map((x) => x.name), [], 'sin ficheros tocados, nada');
  assert.deepEqual(checksFor(c, 'dev', ['src/a.ts']).map((x) => x.name), ['tests']);
  assert.deepEqual(checksFor(c, 'dev', ['web/a.ts']).map((x) => x.name), ['tests'], 'web solo para el agente web');
  assert.deepEqual(checksFor(c, 'web', [`${c.root}/web/a.ts`]).map((x) => x.name), ['tests', 'web'], 'también con la ruta entera');
});

test('comprobaciones: si fallan el ticket no se cierra, queda dicho y el cierre siguiente pide una lección', async () => {
  const { dir, bus } = setup({ checks: [{ name: 'tests', run: 'test -f ok || { echo "1 test falla: suma"; exit 1; }' }] });
  const t = ticket(bus, { from: 'human', to: 'dev' });
  const tool = complete(bus, 'dev', t.id);
  await assert.rejects(tool.run!({ summary: 'Hecho', files: ['src/a.ts'] }), (e: Error) => {
    assert.match(e.message, /No cierro el ticket: falla la comprobación «tests»[\s\S]*1 test falla: suma[\s\S]*outcome "failed"/);
    return true;
  });
  assert.notEqual(bus.ticket(t.id).status, 'done');
  assert.equal(bus.ticket(t.id).lessonDue, 'checks');
  assert.ok(bus.messages(t.id).some((m) => /no han dejado cerrarlo: ✗ tests/.test(m.body)));

  // Fixed: without a lesson it still doesn't close, and the checks don't run for nothing.
  writeFileSync(join(dir, 'ok'), '');
  await assert.rejects(tool.run!({ summary: 'Hecho', files: ['src/a.ts'] }), /falta «lesson»/);
  const out = await tool.run!({ summary: 'Hecho', files: ['src/a.ts'], lesson: 'Pasa los tests de suma antes de cerrar.' });
  assert.match(out, /Ticket cerrado\. Comprobaciones: ✓ tests/);
  const closed = bus.ticket(t.id);
  assert.equal(closed.status, 'done');
  assert.equal(closed.lessonDue, null);
  const result = bus.messages(t.id).find((m) => m.kind === 'result')!;
  assert.match(result.body, /Comprobaciones de Foreman: ✓ tests/);

  // The lesson waits for the person; approved, every prompt carries it.
  const [lesson] = bus.lessons('proposed');
  assert.equal(lesson.cause, 'checks');
  assert.equal(bus.lessonsNote(), '');
  bus.decideLesson(lesson.id, 'approve', 'Pasa los tests de suma antes de cerrar un cambio en src/.');
  assert.match(bus.lessonsNote(), /## Lecciones del proyecto[\s\S]*tests de suma antes de cerrar un cambio en src/);
});

test('comprobaciones: sin ficheros, como fallido o sin comprobaciones, se cierra como siempre', async () => {
  const { bus } = setup({ checks: [{ name: 'nunca', run: 'exit 1' }] });
  const a = ticket(bus, { from: 'human', to: 'dev' });
  assert.match(await complete(bus, 'dev', a.id).run!({ summary: 'Solo he mirado' }), /^Ticket cerrado\.$/);
  const b = ticket(bus, { from: 'human', to: 'dev' });
  await complete(bus, 'dev', b.id).run!({ summary: 'No se puede', files: ['x'], outcome: 'failed', lesson: 'La API de pagos no deja probar en local.' });
  assert.equal(bus.ticket(b.id).outcome, 'failed');
  assert.equal(bus.lessons('proposed')[0].cause, 'failed', 'al fallar, la lección es voluntaria pero se recoge');
});

test('lecciones: reabrir un ticket pide una lección al cerrarlo; «ninguna» no propone nada', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'dev' });
  bus.complete({ agent: 'dev', ticketId: t.id, summary: 'Hecho' });
  bus.reopen({ ticketId: t.id, body: 'El botón sigue sin ir.' });
  assert.equal(bus.ticket(t.id).lessonDue, 'reopened');
  assert.throws(() => bus.complete({ agent: 'dev', ticketId: t.id, summary: 'Ahora sí' }), /falta «lesson»: la persona reabrió/);
  bus.complete({ agent: 'dev', ticketId: t.id, summary: 'Ahora sí', lesson: 'Ninguna.' });
  assert.deepEqual(bus.lessons(), []);
  bus.addLesson('Los textos del panel, en español.');
  assert.equal(bus.lessons('approved').length, 1);
  bus.decideLesson(bus.lessons('approved')[0].id, 'discard');
  assert.equal(bus.lessonsNote(), '');
});

test('comprobaciones: entre todas caben en el margen antes de que el dispatcher dé la ejecución por atascada', async () => {
  const { bus } = setup({ limits: { stallMinutes: 1 }, checks: [{ name: 'lenta', run: 'sleep 30', timeout: 60 }, { name: 'otra', run: 'true' }] });
  const { runChecks, checksBudget } = await import('../src/checks.ts');
  assert.equal(checksBudget(bus.config), 30);
  const started = Date.now();
  const r = await runChecks(bus.config, bus.config.checks);
  assert.ok(Date.now() - started < 35_000);
  assert.equal(r[0].ok, false);
  assert.match(r[0].output, /cortada a los 30 s/);
  assert.match(r[1].output, /ya se habían gastado/);
});
