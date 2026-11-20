import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Quota } from '../src/bus.ts';
import { QUOTA_IDLE_STALE_MS, QUOTA_PROBE_GAP_MS, quotaProbeDue } from '../src/dispatcher.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-11-20T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function quota(at: number, fiveResets: number | null = at + 3 * 60 * MIN, weekResets: number | null = at + 3 * 86_400_000): Quota {
  return {
    at: iso(at),
    fiveHour: { utilization: 0.4, resetsAt: fiveResets === null ? null : iso(fiveResets), status: 'allowed' },
    sevenDay: { utilization: 0.2, resetsAt: weekResets === null ? null : iso(weekResets), status: 'allowed' },
  };
}

test('sin dato, sondea; nunca dos veces dentro del margen', () => {
  assert.equal(quotaProbeDue(null, T0, 0), true);
  assert.equal(quotaProbeDue(null, T0, T0 - QUOTA_PROBE_GAP_MS + MIN), false);
});

test('un dato de hace menos de una hora no se vuelve a pedir', () => {
  // The old rule asked every 10 minutes with the panel open; now an idle hour is fine.
  assert.equal(quotaProbeDue(quota(T0 - 11 * MIN), T0, 0), false);
  assert.equal(quotaProbeDue(quota(T0 - 59 * MIN), T0, 0), false);
  assert.equal(quotaProbeDue(quota(T0 - QUOTA_IDLE_STALE_MS - MIN), T0, 0), true);
});

test('una ventana renovada desde el dato lo deja viejo', () => {
  const at = T0 - 20 * MIN;
  assert.equal(quotaProbeDue(quota(at, T0 - MIN), T0, 0), true);
  assert.equal(quotaProbeDue(quota(at, T0 + MIN), T0, 0), false);
  // Read after the reset: the window's date is old, but the figure isn't.
  assert.equal(quotaProbeDue(quota(at, at - MIN), T0, 0), false);
  assert.equal(quotaProbeDue(quota(at, null, null), T0, 0), false);
  // Even then, a probe that just failed isn't repeated within the gap.
  assert.equal(quotaProbeDue(quota(at, T0 - MIN), T0, T0 - 5 * MIN), false);
});
