import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { budgetBlock, weeklyPace } from '../src/loop.ts';
import { tools } from '../src/mcp.ts';

const MIN = 60_000;
const DAY = 86_400_000;

function setup(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-loop-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      timezone: 'Europe/Madrid',
      planners: ['plan'],
      agents: ['plan', 'dev', 'deploy'].map((id) => ({ id, name: id, description: id, prompt: 'x' })),
      ...extra,
    }),
  );
  const config = loadConfig(path);
  return { config, bus: new Bus(config) };
}

/** Plan usage as `claude -p` reports it; resets in seconds. */
function quota(bus: Bus, fiveHour: number, sevenDay: number, weekResetsInMs = 6 * DAY) {
  const now = Date.now() / 1000;
  bus.setQuota({
    unifiedWindows: {
      five_hour: { utilization: fiveHour, resetsAt: now + 3 * 3600, status: 'allowed' },
      seven_day: { utilization: sevenDay, resetsAt: now + weekResetsInMs / 1000, status: 'allowed' },
    },
  });
}

const turnOf = (bus: Bus) => bus.tickets().find((t) => t.loopTurn && t.status !== 'done')!;

test('loop: el ritmo semanal reparte la ventana por días', () => {
  const reset = new Date(Date.UTC(2026, 10, 10, 12)).toISOString();
  const start = Date.parse(reset) - 7 * DAY;
  assert.deepEqual(weeklyPace(reset, start + 1000), { allowed: 14, nextAt: start + DAY });
  assert.equal(weeklyPace(reset, start + 2.5 * DAY).allowed, 43);
  assert.equal(weeklyPace(reset, start + 7 * DAY - 1).allowed, 100);
  const at = (ms: number) => new Date(ms).toISOString();
  const q = (five: number, week: number) => ({
    fiveHour: { utilization: five, resetsAt: at(start + 3 * DAY), status: 'allowed' },
    sevenDay: { utilization: week, resetsAt: reset, status: 'allowed' },
    at: at(start),
  });
  const now = start + 2.5 * DAY;
  assert.equal(budgetBlock(q(0.3, 0.3), 60, now, at), null);
  assert.match(budgetBlock(q(0.6, 0.3), 60, now, at)!, /Ventana de 5 h al 60 % \(tope 60 %\)/);
  assert.match(budgetBlock(q(0.3, 0.5), 60, now, at)!, /Semana al 50 %, y el ritmo permite 43 %/);
  // A window that already reset no longer counts.
  assert.equal(budgetBlock(q(0.9, 0.3), 60, start + 4 * DAY, at), null);
});

test('loop: loopAgent es por defecto el primer planificador y tiene que serlo', () => {
  assert.equal(setup().config.loopAgent, 'plan');
  assert.equal(setup({ loopAgent: null }).config.loopAgent, null);
  assert.throws(() => setup({ loopAgent: 'dev' }), /loopAgent/);
  const { bus } = setup({ loopAgent: null });
  assert.throws(() => bus.saveLoop({ goal: 'x' }), /no tiene agente de loop/);
});

test('loop: el latido solo abre turno con encargo, cuota reciente y presupuesto', () => {
  const { bus } = setup();
  assert.equal(bus.loopGate().why, 'Todavía no hay encargo.');
  assert.throws(() => bus.saveLoop({ goal: '  ' }), /objetivo/);
  assert.throws(() => bus.saveLoop({ goal: 'x', fiveHourPercent: 95 }), /10 al 90/);
  const loop = bus.saveLoop({ goal: 'Terminar la fase 2 de PLAN.md', doneWhen: 'Todo en verde' });
  assert.equal(loop.fiveHourPercent, 60);
  assert.equal(loop.ticketsPerTurn, 3);
  assert.deepEqual(bus.loopGate(), { open: false, why: 'Comprobando la cuota del plan.', quotaStale: true });
  quota(bus, 0.65, 0.1);
  assert.match(bus.loopGate().why, /Ventana de 5 h al 65 %/);
  quota(bus, 0.2, 0.5, 6 * DAY); // day 1 of the week: the pace allows 14 %
  assert.match(bus.loopGate().why, /Semana al 50 %/);
  quota(bus, 0.2, 0.05);
  bus.setPaused(true);
  assert.equal(bus.loopGate().why, 'El proyecto está en pausa.');
  bus.setPaused(false);
  assert.equal(bus.loopGate().open, true);

  assert.equal(bus.loopTick(), true);
  const turn = turnOf(bus);
  assert.equal(turn.owner, 'plan');
  assert.equal(turn.priority, 'alta');
  assert.match(turn.title, /^Turno del loop · /);
  assert.match(turn.spec!.why, /Terminar la fase 2/);
  assert.match(turn.spec!.context, /Todo en verde/);
  assert.match(bus.loopGate().why, new RegExp(`Turno en curso: #${turn.id}`));
  assert.equal(bus.loopTick(), false);
});

test('loop: work abre los tickets, espera a que terminen y respeta la pausa entre turnos', () => {
  const { bus } = setup();
  bus.saveLoop({ goal: 'Avanzar', ticketsPerTurn: 2 });
  quota(bus, 0.1, 0.05);
  bus.loopTick();
  const turn = turnOf(bus);
  const work = (title: string) => ({ to: 'dev', title, why: 'Avanza el encargo', doneWhen: [] });
  assert.throws(() => bus.loopDecide({ agent: 'dev', ticketId: turn.id, decision: 'work', reason: 'r', tickets: [work('A')] }), /dueño|tuyo|owner|no es/i);
  assert.throws(() => bus.loopDecide({ agent: 'plan', ticketId: turn.id, decision: 'work', reason: 'r', tickets: [work('A'), work('B'), work('C')] }), /como mucho 2/);
  assert.throws(() => bus.loopDecide({ agent: 'plan', ticketId: turn.id, decision: 'work', reason: '', tickets: [work('A')] }), /reason/);
  assert.throws(() => bus.loopDecide({ agent: 'plan', ticketId: turn.id, decision: 'work', reason: 'r', tickets: [{ ...work('A'), to: 'deploy' }] }), /no despliega/);
  const said = bus.loopDecide({ agent: 'plan', ticketId: turn.id, decision: 'work', reason: 'Primero el motor.', tickets: [work('A'), work('B')] });
  const opened = bus.tickets().filter((t) => t.fromLoop).sort((a, b) => a.id - b.id);
  assert.deepEqual(opened.map((t) => t.title), ['A', 'B']);
  assert.ok(opened.every((t) => t.from === 'plan' && t.owner === 'dev' && !t.parentId));
  assert.match(said, /Primero el motor/);
  assert.equal(bus.ticket(turn.id).status, 'done');
  assert.deepEqual(bus.loopTurns()[0].tickets, opened.map((t) => t.id));
  assert.match(bus.loopGate().why, new RegExp(`Esperando a que terminen #${opened[0].id}, #${opened[1].id}`));

  for (const t of opened) bus.complete({ agent: 'dev', ticketId: t.id, summary: 'Hecho' });
  assert.match(bus.loopGate().why, /al menos 15 minutos/);
  assert.equal(bus.loopGate(Date.now() + 16 * MIN).open, true);
  // «Turno ahora» skips the gap, not the budget.
  bus.loopAction('now');
  assert.equal(bus.loopGate().open, true);
  quota(bus, 0.7, 0.05);
  assert.match(bus.loopGate().why, /Ventana de 5 h/);
});

test('loop: wait espera lo pedido y done lo apaga', () => {
  const { bus } = setup();
  bus.saveLoop({ goal: 'Avanzar' });
  quota(bus, 0.1, 0.05);
  bus.loopTick();
  const now = Date.now();
  bus.loopDecide({ agent: 'plan', ticketId: turnOf(bus).id, decision: 'wait', reason: 'Falta el feed del cliente.', waitMinutes: 120 }, now);
  assert.match(bus.loopGate(now + 60 * MIN).why, /pidió esperar/);
  assert.equal(bus.loopGate(now + 121 * MIN).open, false); // quota is fresh only for 20 min…
  quota(bus, 0.1, 0.05);
  assert.equal(bus.loopGate(now + 121 * MIN).why, 'Comprobando la cuota del plan.');
  bus.loopAction('now');
  assert.equal(bus.loopTick(), true);
  bus.loopDecide({ agent: 'plan', ticketId: turnOf(bus).id, decision: 'done', reason: 'La fase 2 está cerrada.' });
  assert.equal(bus.loop()!.status, 'done');
  assert.equal(bus.loop()!.reason, 'La fase 2 está cerrada.');
  assert.deepEqual(bus.loopTurns().map((t) => t.decision), ['done', 'wait']);
});

test('loop: los frenos lo pausan y reanudar empieza a contar de nuevo', () => {
  const { bus } = setup();
  bus.saveLoop({ goal: 'Avanzar' });
  quota(bus, 0.1, 0.05);
  bus.loopTick();
  const work = (title: string) => ({ to: 'dev', title, why: 'x', doneWhen: [] });
  bus.loopDecide({ agent: 'plan', ticketId: turnOf(bus).id, decision: 'work', reason: 'r', tickets: [work('A'), work('B'), work('C')] });
  for (const t of bus.tickets().filter((x) => x.fromLoop)) bus.complete({ agent: 'dev', ticketId: t.id, summary: 'No sale', outcome: 'failed' });
  assert.equal(bus.loopTick(Date.now() + 16 * MIN), true);
  assert.equal(bus.loop()!.status, 'paused');
  assert.equal(bus.loop()!.pausedBy, 'bus');
  assert.match(bus.loop()!.reason!, /Los últimos 3 tickets del loop han fallado/);
  assert.match(bus.loopGate().why, /han fallado/);

  bus.loopAction('resume');
  quota(bus, 0.1, 0.05);
  assert.equal(bus.loopTick(Date.now() + 16 * MIN), true);
  assert.equal(bus.loop()!.status, 'active');
  assert.ok(turnOf(bus));

  // Parar cierra el turno abierto.
  bus.loopAction('stop');
  assert.equal(bus.loop()!.status, 'stopped');
  assert.equal(bus.tickets().filter((t) => t.loopTurn && t.status !== 'done').length, 0);
});

test('loop: la fecha de fin lo termina', () => {
  const { bus } = setup();
  bus.saveLoop({ goal: 'Avanzar', endsOn: '2020-01-01' });
  assert.equal(bus.loopTick(), true);
  assert.equal(bus.loop()!.status, 'done');
  assert.match(bus.loop()!.reason!, /fecha de fin/);
  assert.throws(() => bus.saveLoop({ goal: 'x', endsOn: 'mañana' }), /YYYY-MM-DD/);
});

test('loop: loop_decide solo aparece en un turno del loop', () => {
  const { bus } = setup();
  bus.saveLoop({ goal: 'Avanzar' });
  quota(bus, 0.1, 0.05);
  bus.loopTick();
  const names = (ticketId: number) => tools(bus, { agent: 'plan', ticketId }).map((t) => t.name);
  assert.ok(names(turnOf(bus).id).includes('loop_decide'));
  const other = bus.createTicket({ from: 'human', to: 'plan', title: 'Otra cosa', why: 'x', doneWhen: [] });
  assert.ok(!names(other.id).includes('loop_decide'));
  assert.throws(() => bus.loopDecide({ agent: 'plan', ticketId: other.id, decision: 'wait', reason: 'r' }), /solo vale en un turno/);
  assert.throws(() => bus.complete({ agent: 'plan', ticketId: turnOf(bus).id, summary: 'x' }), /ciérralo con loop_decide/);
});
