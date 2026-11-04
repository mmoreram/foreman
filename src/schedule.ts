/**
 * Dates for the autopilot: when a schedule's next occurrence is, and how to say it. Times are
 * wall-clock in the project's zone, so «a las 9:00» stays at 9:00 across DST changes.
 */

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const WEEKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export type Repeat = {
  freq: 'daily' | 'weekly' | 'monthly';
  /** Every N days, weeks or months. */
  every: number;
  weekdays: Weekday[];
  /** 1..31, or -1 for the last day of the month. */
  monthDays: number[];
  /** "HH:mm", sorted. */
  times: string[];
};

/** When a schedule fires: once (`at`) or on a rule (`repeat`). Dates are local "YYYY-MM-DD". */
export type When = { at: string | null; repeat: Repeat | null; startsOn: string | null; endsOn: string | null };

export class ScheduleError extends Error {}

const MAX_TIMES = 6;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES: Record<Weekday, string> = { mon: 'lunes', tue: 'martes', wed: 'miércoles', thu: 'jueves', fri: 'viernes', sat: 'sábado', sun: 'domingo' };

/** Checks and normalizes what an agent or the panel sends. `today` is the local date, for `at` in the past. */
export function normalizeWhen(input: { at?: unknown; repeat?: any; starts_on?: unknown; ends_on?: unknown }, tz: string, nowMs = Date.now()): When {
  const at = input.at == null || input.at === '' ? null : String(input.at);
  const r = input.repeat == null ? null : input.repeat;
  if (!at === !r) throw new ScheduleError('pon «at» (una vez) o «repeat» (recurrente), uno de los dos');
  const startsOn = optDate(input.starts_on, 'starts_on');
  const endsOn = optDate(input.ends_on, 'ends_on');
  if (at) {
    const m = at.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/);
    if (!m || !validDate(m[1]) || !TIME.test(m[2])) throw new ScheduleError(`«at» inválido: ${at} (formato YYYY-MM-DDTHH:mm, hora local)`);
    if (startsOn || endsOn) throw new ScheduleError('starts_on y ends_on solo van con «repeat»');
    if (zonedToUtc(m[1], m[2], tz) <= nowMs) throw new ScheduleError(`«at» ya ha pasado: ${at} (${tz})`);
    return { at, repeat: null, startsOn: null, endsOn: null };
  }
  if (typeof r !== 'object') throw new ScheduleError('«repeat» tiene que ser un objeto');
  if (!['daily', 'weekly', 'monthly'].includes(r.freq)) throw new ScheduleError('repeat.freq: daily, weekly o monthly');
  const every = r.every == null ? 1 : Number(r.every);
  if (!Number.isInteger(every) || every < 1 || every > 12) throw new ScheduleError('repeat.every: un entero de 1 a 12');
  const times = [...new Set((Array.isArray(r.times) ? r.times : []).map(String))].sort() as string[];
  if (!times.length) throw new ScheduleError('repeat.times: al menos una hora, "HH:mm"');
  if (times.length > MAX_TIMES) throw new ScheduleError(`repeat.times: como mucho ${MAX_TIMES} horas al día`);
  for (const t of times) if (!TIME.test(t)) throw new ScheduleError(`repeat.times: hora inválida «${t}» (formato HH:mm)`);
  const weekdays = r.freq === 'weekly' ? [...new Set((Array.isArray(r.weekdays) ? r.weekdays : []).map(String))] : [];
  if (r.freq === 'weekly') {
    if (!weekdays.length) throw new ScheduleError('repeat.weekdays: obligatorio con weekly (mon, tue, wed, thu, fri, sat, sun)');
    for (const d of weekdays) if (!WEEKDAYS.includes(d as Weekday)) throw new ScheduleError(`repeat.weekdays: día inválido «${d}»`);
  }
  const rawDays: unknown[] = Array.isArray(r.month_days ?? r.monthDays) ? (r.month_days ?? r.monthDays) : [];
  const monthDays: number[] = r.freq === 'monthly' ? [...new Set(rawDays.map(Number))] : [];
  if (r.freq === 'monthly') {
    if (!monthDays.length) throw new ScheduleError('repeat.month_days: obligatorio con monthly (1..31, o -1 para el último día)');
    for (const d of monthDays) if (!Number.isInteger(d) || !(d === -1 || (d >= 1 && d <= 31))) throw new ScheduleError(`repeat.month_days: día inválido «${d}»`);
  }
  if (startsOn && endsOn && endsOn < startsOn) throw new ScheduleError('ends_on es anterior a starts_on');
  const repeat: Repeat = {
    freq: r.freq,
    every,
    weekdays: WEEKDAYS.filter((d) => weekdays.includes(d)),
    monthDays: monthDays.sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b)),
    times,
  };
  return { at: null, repeat, startsOn, endsOn };
}

function optDate(v: unknown, name: string): string | null {
  if (v == null || v === '') return null;
  const s = String(v);
  if (!DATE.test(s) || !validDate(s)) throw new ScheduleError(`${name} inválido: ${s} (formato YYYY-MM-DD)`);
  return s;
}

function validDate(s: string): boolean {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// ── Zones ───────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

/** Offset of the zone from UTC at an instant, in ms. */
function offset(ms: number, tz: string): number {
  const p = parts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant of a local date and time. A time that doesn't exist (clocks go forward) moves to
 * the first valid one after it; a repeated one (clocks go back) is its first occurrence.
 */
export function zonedToUtc(date: string, time: string, tz: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // The earlier of the two offsets around that wall time gives the first occurrence.
  const candidates = [wall - offset(wall - 86_400_000, tz), wall - offset(wall + 86_400_000, tz)].sort((a, b) => a - b);
  for (const c of candidates) if (parts(c, tz).date === date && parts(c, tz).time === time) return c;
  // Skipped by DST: as if the clock hadn't jumped (2:30 becomes 3:30).
  return wall - offset(wall - 86_400_000, tz);
}

/** The local date ("YYYY-MM-DD") of an instant. */
export const localDate = (ms: number, tz: string) => parts(ms, tz).date;

/** Local midnight of the day of an instant, as an instant. */
export const startOfLocalDay = (ms: number, tz: string) => zonedToUtc(localDate(ms, tz), '00:00', tz);

// ── Occurrences ─────────────────────────────────────────────────────────

const dayNumber = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;
const fromDayNumber = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
/** Monday-based weekday of a date: 0 = mon. */
const weekdayIndex = (date: string) => (new Date(dayNumber(date) * 86_400_000).getUTCDay() + 6) % 7;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function matches(r: Repeat, date: string, anchor: string): boolean {
  const n = dayNumber(date);
  if (r.freq === 'daily') return (n - dayNumber(anchor)) % r.every === 0;
  if (r.freq === 'weekly') {
    if (!r.weekdays.includes(WEEKDAYS[weekdayIndex(date)])) return false;
    const week = (x: string) => Math.floor((dayNumber(x) - weekdayIndex(x)) / 7);
    return (week(date) - week(anchor)) % r.every === 0;
  }
  const y = +date.slice(0, 4);
  const m = +date.slice(5, 7);
  const d = +date.slice(8, 10);
  const months = (y - +anchor.slice(0, 4)) * 12 + (m - +anchor.slice(5, 7));
  if (months % r.every !== 0) return false;
  return r.monthDays.some((md) => (md === -1 ? d === daysInMonth(y, m) : md === d));
}

/**
 * The first occurrence strictly after `afterMs`, or null if there are no more. `anchor` is the
 * local date that «every N» counts from: starts_on, or the day the schedule was made.
 */
export function nextOccurrence(when: When, tz: string, afterMs: number, anchor: string): number | null {
  if (when.at) {
    const at = zonedToUtc(when.at.slice(0, 10), when.at.slice(11), tz);
    return at > afterMs ? at : null;
  }
  const r = when.repeat!;
  const first = Math.max(dayNumber(localDate(afterMs, tz)), when.startsOn ? dayNumber(when.startsOn) : -Infinity);
  const last = when.endsOn ? dayNumber(when.endsOn) : Infinity;
  // Monthly on the 31st every 12 months can be far; four years covers any rule.
  for (let n = first; n <= Math.min(last, first + 1500); n++) {
    const date = fromDayNumber(n);
    if (!matches(r, date, anchor)) continue;
    for (const t of r.times) {
      const at = zonedToUtc(date, t, tz);
      if (at > afterMs) return at;
    }
  }
  return null;
}

/**
 * Every occurrence after `afterMs` and before `beforeMs`, in order, for the calendar. The same
 * steps as the autopilot's own, so what the calendar shows is what will open. At most `max`.
 */
export function occurrencesBetween(when: When, tz: string, afterMs: number, beforeMs: number, anchor: string, max = 500): number[] {
  const out: number[] = [];
  let t = nextOccurrence(when, tz, afterMs, anchor);
  while (t !== null && t < beforeMs && out.length < max) {
    out.push(t);
    t = nextOccurrence(when, tz, t, anchor);
  }
  return out;
}

/** The local date `days` after another, both "YYYY-MM-DD". */
export const addDays = (date: string, days: number) => fromDayNumber(dayNumber(date) + days);

/** "YYYY-MM-DD", and a real day. */
export const isDate = (s: string) => DATE.test(s) && validDate(s);

// ── Words ───────────────────────────────────────────────────────────────

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
const hour = (t: string) => t.replace(/^0(\d)/, '$1');

/** The rule in words: «cada lunes, miércoles y viernes a las 9:00». */
export function describeWhen(when: When, tz: string): string {
  if (when.at) return `una vez, el ${formatLocal(zonedToUtc(when.at.slice(0, 10), when.at.slice(11), tz), tz)}`;
  const r = when.repeat!;
  const times = `a las ${list(r.times.map(hour))}`;
  let what: string;
  if (r.freq === 'daily') what = r.every === 1 ? 'cada día' : `cada ${r.every} días`;
  else if (r.freq === 'weekly') {
    const days = r.weekdays.length === 7 ? 'todos los días' : r.weekdays.length === 5 && !r.weekdays.includes('sat') && !r.weekdays.includes('sun') ? 'de lunes a viernes' : list(r.weekdays.map((d) => DAY_NAMES[d]));
    what = r.every === 1 ? (r.weekdays.length >= 5 ? days : `cada ${days}`) : `cada ${r.every} semanas, ${days}`;
  } else {
    const days = list(r.monthDays.map((d) => (d === -1 ? 'el último día' : `el ${d}`)));
    what = r.every === 1 ? `cada mes, ${days}` : `cada ${r.every} meses, ${days}`;
  }
  const range = [when.startsOn ? `desde el ${when.startsOn}` : '', when.endsOn ? `hasta el ${when.endsOn}` : ''].filter(Boolean).join(' ');
  return `${what} ${times}${range ? `, ${range}` : ''}`;
}

/** «lun 3 nov, 9:00», in the project's zone. */
export function formatLocal(ms: number, tz: string): string {
  const d = new Date(ms);
  const day = shortLocalDate(ms, tz);
  const time = d.toLocaleTimeString('es-ES', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

/** «lun 3 nov», for ticket titles. */
export function shortLocalDate(ms: number, tz: string): string {
  return new Date(ms).toLocaleDateString('es-ES', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, '').replace(',', '');
}
