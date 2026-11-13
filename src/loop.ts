import type { Quota } from './bus.ts';

/** The person's standing order for a project, and where it stands. One per project. */
export type Loop = {
  goal: string;
  doneWhen: string;
  limits: string;
  /** YYYY-MM-DD: after that day the loop counts as finished. */
  endsOn: string | null;
  /** Ceiling for the 5-hour window, in %. */
  fiveHourPercent: number;
  ticketsPerTurn: number;
  /** A number Foreman measures before each turn; reaching the target ends the loop. Null: none. */
  metric: LoopMetric | null;
  status: 'active' | 'paused' | 'done' | 'stopped';
  /** Why it is paused, done or stopped. */
  reason: string | null;
  pausedBy: 'human' | 'bus' | null;
  /** A turn asked to look again no earlier than this. */
  wakeAt: string | null;
  /** «Turno ahora»: the next turn skips the waits, not the budget. */
  skipWait: boolean;
  /** When it was last activated or resumed: the brakes only count what came after. */
  since: string;
  createdAt: string;
  updatedAt: string;
};

export type LoopInput = { goal?: string; doneWhen?: string; limits?: string; endsOn?: string | null; fiveHourPercent?: number; ticketsPerTurn?: number; metric?: LoopMetric | null };

/**
 * The goal as a number (specs/loop.md, «Objetivo medible»): a command whose output ends in a number
 * (the last one it prints counts), and the value to reach.
 */
export type LoopMetric = { name: string; command: string; target: number; better: 'lower' | 'higher'; unit: string };
export type LoopMeasure = { id: number; at: string; value: number | null; ok: boolean; output: string };
/** A measure is fresh this long: a turn opens only after one this recent. */
export const LOOP_MEASURE_FRESH_MS = 10 * 60_000;
export const LOOP_MEASURE_TIMEOUT_S = 300;

/** The last number in a command's output, with a decimal point or comma. */
export function lastNumber(text: string): number | null {
  const all = [...text.matchAll(/-?\d+(?:[.,]\d+)?/g)];
  if (!all.length) return null;
  const n = Number(all.at(-1)![0].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export const reached = (m: LoopMetric, v: number) => (m.better === 'lower' ? v <= m.target : v >= m.target);

/** «0,8 s», for people. */
export function showValue(v: number, unit: string): string {
  return `${String(Math.round(v * 1000) / 1000).replace('.', ',')}${unit ? ` ${unit}` : ''}`;
}

/** Checks a metric as the panel sends it. */
export function checkMetric(raw: any): LoopMetric | null {
  if (raw == null || raw === false) return null;
  const command = String(raw.command ?? '').trim();
  if (!command) return null;
  const name = String(raw.name ?? '').trim() || 'Objetivo';
  const target = Number(String(raw.target ?? '').replace(',', '.'));
  if (!Number.isFinite(target)) throw new Error('la meta del objetivo tiene que ser un número');
  const better = raw.better === 'higher' ? 'higher' : raw.better === 'lower' ? 'lower' : null;
  if (!better) throw new Error('di si el objetivo es bajar (lower) o subir (higher)');
  return { name: name.slice(0, 80), command, target, better, unit: String(raw.unit ?? '').trim().slice(0, 20) };
}

export type LoopTurn = {
  id: number;
  ticketId: number;
  openedAt: string;
  decidedAt: string | null;
  decision: 'work' | 'wait' | 'done' | null;
  reason: string | null;
  wakeAt: string | null;
  tickets: number[];
  fiveHour: number | null;
  sevenDay: number | null;
};

/** Whether a turn can open now and, if not, the first thing in the way, in words for the panel. */
export type LoopGate = { open: boolean; why: string; quotaStale?: boolean; measureStale?: boolean };

export const LOOP_DEFAULTS = { fiveHourPercent: 60, ticketsPerTurn: 3 };
export const LOOP_CHECK_MS = 30_000;
export const LOOP_MIN_GAP_MS = 15 * 60_000;
export const LOOP_QUOTA_FRESH_MS = 20 * 60_000;
export const LOOP_WAIT_DEFAULT_MIN = 60;
export const LOOP_WAIT_RANGE_MIN: [number, number] = [15, 1440];
/** Brakes: failed loop tickets in a row, and work turns in a row that closed nothing as done. */
export const LOOP_FAILURES_IN_A_ROW = 3;
export const LOOP_STALLED_TURNS = 3;

const DAY = 86_400_000;

/**
 * How much of the weekly window the loop may have used by now: the week is spread over its
 * 7 days, and on day n of the window it may reach n × 100/7 %. `nextAt` is when the next day starts.
 */
export function weeklyPace(resetsAt: string, nowMs: number): { allowed: number; nextAt: number } {
  const start = Date.parse(resetsAt) - 7 * DAY;
  const day = Math.min(7, Math.max(1, Math.ceil((nowMs - start) / DAY)));
  return { allowed: Math.round((day * 100) / 7), nextAt: start + day * DAY };
}

/** The budget part of the gate: the 5-hour ceiling and the weekly pace. Null when there's room. */
export function budgetBlock(quota: Quota | null, fiveHourPercent: number, nowMs: number, at: (ms: number) => string): string | null {
  const live = (w: Quota['fiveHour']) => w && (!w.resetsAt || Date.parse(w.resetsAt) > nowMs) ? w : null;
  const five = live(quota?.fiveHour ?? null);
  if (five && Math.round(five.utilization * 100) >= fiveHourPercent)
    return `Ventana de 5 h al ${Math.round(five.utilization * 100)} % (tope ${fiveHourPercent} %)${five.resetsAt ? `: sigue cuando se reinicie, ${at(Date.parse(five.resetsAt))}` : ''}.`;
  const week = live(quota?.sevenDay ?? null);
  if (week?.resetsAt) {
    const pct = Math.round(week.utilization * 100);
    const pace = weeklyPace(week.resetsAt, nowMs);
    if (pct >= pace.allowed)
      return `Semana al ${pct} %, y el ritmo permite ${pace.allowed} % hasta hoy: sigue ${at(pace.nextAt)}.`;
  }
  return null;
}
