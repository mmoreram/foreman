import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-waits-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      planners: ['lead'],
      agents: ['lead', 'dev', 'front'].map((id) => ({ id, name: id, description: id, prompt: 'x' })),
    }),
  );
  return new Bus(loadConfig(path));
}

/** The ticket in progress, as the dispatcher leaves it while its agent runs. */
function working(bus: Bus, to: string, title = 'Tarea') {
  const t = ticket(bus, { from: 'human', to, title });
  return { t, run: bus.startRun(t.id).run };
}

const runnable = (bus: Bus) => bus.runnable().map((t) => t.id);

test('wait_for: el ticket duerme sin ocupar hueco y se despierta con los resultados cuando se cierran todos', () => {
  const bus = setup();
  const x = ticket(bus, { from: 'human', to: 'dev', title: 'API de búsqueda' });
  const y = ticket(bus, { from: 'human', to: 'front', title: 'Caja de búsqueda' });
  const { t, run } = working(bus, 'lead', 'Integrar la búsqueda');

  assert.throws(() => bus.waitForTickets({ agent: 'dev', ticketId: t.id, tickets: [x.id], reason: 'r' }), /no tuyo/);
  assert.throws(() => bus.waitForTickets({ agent: 'lead', ticketId: t.id, tickets: [x.id], reason: ' ' }), /reason/);
  assert.throws(() => bus.waitForTickets({ agent: 'lead', ticketId: t.id, tickets: [t.id], reason: 'r' }), /a sí mismo/);
  assert.throws(() => bus.waitForTickets({ agent: 'lead', ticketId: t.id, tickets: [999], reason: 'r' }), /no existe el ticket #999/);
  assert.throws(() => bus.waitForTickets({ agent: 'lead', ticketId: t.id, tickets: [], reason: 'r' }), /a qué tickets/);

  bus.waitForTickets({ agent: 'lead', ticketId: t.id, tickets: [y.id, x.id, x.id], reason: 'Necesito la API y la caja' });
  bus.finishRun(run.id, { status: 'ok', result: 'Espero' });
  let w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake, w.waitFor], ['doing', 'tickets', false, [x.id, y.id]]);
  // It doesn't go to the person, and the tickets it waits on are what runs next.
  assert.deepEqual(runnable(bus), [x.id, y.id]);

  bus.startRun(x.id);
  bus.complete({ agent: 'dev', ticketId: x.id, summary: 'API lista en /api/search' });
  w = bus.ticket(t.id);
  assert.deepEqual([w.awaiting, w.wake, w.waitFor], ['tickets', false, [y.id]]);
  assert.match(bus.messages(t.id).at(-1)!.body, /#\d+ «API de búsqueda», al que esperaba, terminado:[\s\S]*API lista[\s\S]*Sigue esperando a #\d+ «Caja de búsqueda»/);

  bus.startRun(y.id);
  bus.complete({ agent: 'front', ticketId: y.id, summary: 'Caja hecha', outcome: 'failed' });
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake, w.waitFor], ['doing', null, true, []]);
  assert.match(bus.messages(t.id).at(-1)!.body, /fallido[\s\S]*Ya no espera a nada más/);
  assert.ok(runnable(bus).includes(t.id));
});

test('after: un ticket nuevo no empieza hasta que se cierran los que tiene delante', () => {
  const bus = setup();
  const x = ticket(bus, { from: 'human', to: 'dev', title: 'Primero' });
  assert.throws(() => bus.createTicket({ from: 'human', to: 'front', title: 'Z', why: 'w', doneWhen: [], after: [77] }), /no existe el ticket #77/);
  const z = bus.createTicket({ from: 'lead', to: 'front', title: 'Después', why: 'w', doneWhen: [], after: [x.id] });
  assert.deepEqual(z.waitFor, [x.id]);
  assert.match(bus.messages(z.id)[0].body, /No empieza hasta que se cierren #\d+ «Primero»/);
  assert.deepEqual(runnable(bus), [x.id]);

  bus.closeTicket({ ticketId: x.id, body: 'Ya no hace falta' });
  assert.deepEqual(bus.ticket(z.id).waitFor, []);
  assert.ok(runnable(bus).includes(z.id));
  assert.match(bus.messages(z.id).at(-1)!.body, /cancelado[\s\S]*Ya no hace falta/);
});

test('wait_for: no deja esperas en círculo ni esperar al ticket padre', () => {
  const bus = setup();
  const a = working(bus, 'lead', 'A').t;
  const b = working(bus, 'dev', 'B').t;
  bus.waitForTickets({ agent: 'lead', ticketId: a.id, tickets: [b.id], reason: 'r' });
  assert.throws(() => bus.waitForTickets({ agent: 'dev', ticketId: b.id, tickets: [a.id], reason: 'r' }), /ya espera, directa o indirectamente/);

  const child = bus.createTicket({ from: 'dev', to: 'front', title: 'Hijo', why: 'w', doneWhen: [], parentId: b.id });
  bus.startRun(child.id);
  assert.throws(() => bus.waitForTickets({ agent: 'front', ticketId: child.id, tickets: [b.id], reason: 'r' }), /ya espera/);
  bus.closeTicket({ ticketId: a.id });
  assert.throws(() => bus.waitForTickets({ agent: 'dev', ticketId: b.id, tickets: [a.id], reason: 'r' }), /ya está cerrado/);
});

test('wait_for: con subtickets abiertos sigue durmiendo hasta que se cierren también', () => {
  const bus = setup();
  const other = ticket(bus, { from: 'human', to: 'front', title: 'Otro' });
  const { t, run } = working(bus, 'dev', 'Con hijo');
  const child = bus.createTicket({ from: 'dev', to: 'front', title: 'Hijo', why: 'w', doneWhen: [], parentId: t.id });
  bus.waitForTickets({ agent: 'dev', ticketId: t.id, tickets: [other.id], reason: 'r' });
  bus.finishRun(run.id, { status: 'ok', result: '' });

  bus.startRun(other.id);
  bus.complete({ agent: 'front', ticketId: other.id, summary: 'ok' });
  assert.deepEqual([bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], ['children', false]);
  bus.startRun(child.id);
  bus.complete({ agent: 'front', ticketId: child.id, summary: 'ok' });
  assert.equal(bus.ticket(t.id).wake, true);
});

test('wait_for: un dispatcher de antes del nombre no la ofrece, porque no sabría despertar', () => {
  const bus = setup();
  const t = working(bus, 'lead').t;
  const names = (waits?: boolean) => tools(bus, { agent: 'lead', ticketId: t.id, waits }).map((x) => x.name);
  assert.ok(names().includes('wait_for'));
  assert.ok(!names(false).includes('wait_for'));
  const create = (waits?: boolean) => tools(bus, { agent: 'lead', ticketId: t.id, waits }).find((x) => x.name === 'create_ticket')!;
  assert.ok('after' in (create().inputSchema as any).properties);
  assert.ok(!('after' in (create(false).inputSchema as any).properties));
});
