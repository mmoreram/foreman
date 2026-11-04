import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { messageText, ticketText } from '../src/format.ts';
import { tools } from '../src/mcp.ts';
import { normalizeWhen, occurrencesBetween, zonedToUtc } from '../src/schedule.ts';
import { ticket } from './helpers.ts';

const TZ = 'Europe/Madrid';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);

function setup(extra: Record<string, unknown> = {}, agents = ['director', 'writer', 'art']) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ap-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      planners: ['director'],
      timezone: TZ,
      agents: agents.map((id) => ({ id, name: id, description: id, cwd: '.', prompt: id })),
      ...extra,
    }),
  );
  return { dir, bus: new Bus(loadConfig(path)) };
}

/** A local Madrid time as an instant. */
const at = (date: string, time: string) => zonedToUtc(date, time, TZ);
const tool = (bus: Bus, agent: string, name: string, args: Record<string, unknown>, ticketId?: number) => {
  const t = tools(bus, { agent, ticketId }).find((x) => x.name === name);
  if (!t) throw new Error(`«${agent}» no tiene ${name}`);
  return t.call(args);
};

test('sin agente de docs no se pide «docs» ni se habla de Tinysearch', () => {
  const { bus } = setup();
  assert.equal(bus.config.docsAgent, null);
  const t = ticket(bus, { from: 'human', to: 'writer' });
  bus.startRun(t.id);
  bus.complete({ agent: 'writer', ticketId: t.id, summary: 'Hecho' });
  assert.equal(bus.ticket(t.id).status, 'done');
  const complete = tools(bus, { agent: 'writer', ticketId: t.id }).find((x) => x.name === 'complete')!;
  assert.ok(!('docs' in (complete.inputSchema as any).properties));
  assert.doesNotMatch(complete.description, /Tinysearch|tiendas/);

  const withDocs = setup({ docsAudience: 'quien lee la guía' }, ['director', 'docs', 'writer']).bus;
  assert.equal(withDocs.config.docsAgent, 'docs', 'un agente «docs» lo activa como antes');
  const u = ticket(withDocs, { from: 'human', to: 'writer' });
  withDocs.startRun(u.id);
  assert.throws(() => withDocs.complete({ agent: 'writer', ticketId: u.id, summary: 'Hecho' }), /falta «docs»: qué cambia para quien lee la guía/);
});

test('imágenes de un agente: se copian en orden, con su origen, y solo las del repo', () => {
  const { dir, bus } = setup();
  mkdirSync(join(dir, 'posts/p1'), { recursive: true });
  writeFileSync(join(dir, 'posts/p1/1.png'), PNG);
  writeFileSync(join(dir, 'posts/p1/2.jpg'), JPEG);
  writeFileSync(join(dir, 'posts/p1/logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(dir, 'posts/p1/falsa.png'), 'no soy una imagen');
  const outside = mkdtempSync(join(tmpdir(), 'foreman-fuera-'));
  writeFileSync(join(outside, 'x.png'), PNG);
  symlinkSync(join(outside, 'x.png'), join(dir, 'posts/p1/enlace.png'));
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git/x.png'), PNG);

  const t = ticket(bus, { from: 'human', to: 'director' });
  bus.startRun(t.id);
  const ask = (images: string[]) => tool(bus, 'director', 'ask_human', { question: '¿Lo publico?', options: ['Aprobar', 'Cambios', 'Descartar'], images }, t.id);
  for (const [path, why] of [
    ['posts/p1/logo.svg', /no es una imagen PNG, JPEG, GIF ni WebP/],
    ['posts/p1/falsa.png', /no es una imagen/],
    ['posts/p1/enlace.png', /fuera del repo/],
    [join(outside, 'x.png'), /fuera del repo/],
    ['../x.png', /no existe|fuera del repo/],
    ['.git/x.png', /\.git/],
    ['posts/p1/no-existe.png', /no existe/],
  ] as const)
    assert.throws(() => ask(['posts/p1/1.png', path]), why, path);
  assert.equal(bus.messages(t.id).filter((m) => m.kind === 'question').length, 0, 'si una falla, no se publica nada');
  assert.throws(() => ask(Array(11).fill('posts/p1/1.png')), /como mucho 10 imágenes/);

  ask(['posts/p1/2.jpg', 'posts/p1/1.png']);
  const q = bus.messages(t.id).find((m) => m.kind === 'question')!;
  assert.deepEqual(q.images.map((i) => [i.source, i.type]), [['posts/p1/2.jpg', 'image/jpeg'], ['posts/p1/1.png', 'image/png']]);
  assert.deepEqual(readFileSync(q.images[1].path), PNG, 'es una copia');
  writeFileSync(join(dir, 'posts/p1/1.png'), JPEG);
  assert.deepEqual(readFileSync(q.images[1].path), PNG, 'cambiar el original no cambia lo que se pidió aprobar');
  assert.match(messageText(q), /Imágenes \(ábrelas con Read\):\n1\. .+ \(copia de posts\/p1\/2\.jpg\)/);
  assert.equal(bus.waitingQuestions()[t.id].images, 2);
});

test('imágenes: un subticket las pasa al padre al cerrar, y create_ticket las adjunta', () => {
  const { dir, bus } = setup();
  writeFileSync(join(dir, 'a.png'), PNG);
  const root = ticket(bus, { from: 'human', to: 'director' });
  bus.startRun(root.id);
  tool(bus, 'director', 'create_ticket', { to: 'art', title: 'Componer', why: 'Post', images: ['a.png'] }, root.id);
  const child = bus.children(root.id)[0];
  assert.equal(child.attachments[0].source, 'a.png');
  assert.match(ticketText(bus, child), /«director» adjuntó estas imágenes/);
  bus.startRun(child.id);
  tool(bus, 'art', 'complete', { summary: 'Listo', images: ['a.png', 'a.png'] }, child.id);
  const report = bus.messages(root.id).filter((m) => m.kind === 'result').at(-1)!;
  assert.equal(report.images.length, 2, 'el padre ve las imágenes del cierre');
});

test('autopilot: abre a su hora, de parte de quien lo programó y con la fecha en el título', () => {
  const { bus } = setup();
  const now = at('2026-11-02', '08:00'); // lunes
  const s = bus.createSchedule(
    { to: 'writer', title: 'Escribe el post', why: '3 por semana', repeat: { freq: 'weekly', weekdays: ['mon', 'wed', 'fri'], times: ['09:00'] } },
    'director',
    now,
  );
  assert.equal(s.rule, 'cada lunes, miércoles y viernes a las 9:00');
  assert.equal(s.nextRunAt, new Date(at('2026-11-02', '09:00')).toISOString());
  assert.equal(bus.fireDueSchedules(at('2026-11-02', '08:59')), 0);
  bus.fireDueSchedules(at('2026-11-02', '09:00'));
  const t = bus.ticket(bus.schedule(s.id).lastTicketId!);
  assert.equal(t.title, 'Escribe el post · lun 2 nov');
  assert.equal(t.from, 'director');
  assert.equal(t.owner, 'writer');
  assert.deepEqual(t.schedule, { id: s.id, due: new Date(at('2026-11-02', '09:00')).toISOString(), rule: s.rule });
  assert.match(ticketText(bus, t), /## Programado\nLo abrió el autopilot: programación #\d+ .+lun 2 nov, 9:00 \(Europe\/Madrid\)/);
  assert.equal(bus.schedule(s.id).nextRunAt, new Date(at('2026-11-04', '09:00')).toISOString());

  // Wednesday: Monday's is still open, so it's skipped and the open one gets a note.
  bus.fireDueSchedules(at('2026-11-04', '09:00'));
  assert.equal(bus.schedule(s.id).lastTicketId, t.id);
  assert.equal(bus.scheduleRuns(s.id)[0].outcome, 'skipped_open');
  assert.match(bus.messages(t.id).at(-1)!.body, /se ha saltado la ocurrencia del mié 4 nov/);

  // Friday, with Monday's closed: opens again.
  bus.closeTicket({ ticketId: t.id });
  bus.fireDueSchedules(at('2026-11-06', '09:01'));
  assert.equal(bus.ticket(bus.schedule(s.id).lastTicketId!).title, 'Escribe el post · vie 6 nov');
});

test('autopilot: lo perdido con el bus parado se abre una vez si llega a tiempo, y la pausa cuenta como parado', () => {
  const { bus } = setup();
  const s = bus.createSchedule(
    { to: 'writer', title: 'Ideas', why: 'x', repeat: { freq: 'daily', times: ['09:00'] }, skip_if_open: false },
    'director',
    at('2026-11-02', '08:00'),
  );
  // Off from Monday to Wednesday 15:00: three missed, the last one 6 h ago. One ticket.
  bus.fireDueSchedules(at('2026-11-04', '15:00'));
  const runs = bus.scheduleRuns(s.id);
  assert.deepEqual(runs.map((r) => r.outcome), ['opened', 'skipped_late']);
  assert.match(runs[1].note!, /2 ocurrencias/);
  assert.equal(bus.ticket(runs[0].ticketId!).title, 'Ideas · mié 4 nov');
  assert.equal(bus.schedule(s.id).nextRunAt, new Date(at('2026-11-05', '09:00')).toISOString());

  // Paused on Thursday morning, resumed at 22:00 (13 h late): skipped.
  bus.setPaused(true);
  assert.equal(bus.fireDueSchedules(at('2026-11-05', '09:00')), 0, 'en pausa no se abre nada');
  bus.setPaused(false);
  bus.fireDueSchedules(at('2026-11-05', '22:01'));
  assert.equal(bus.scheduleRuns(s.id)[0].outcome, 'skipped_late');

  // catch_up "skip": only within 10 minutes.
  bus.updateSchedule(s.id, { catch_up: 'skip' }, 'director', at('2026-11-05', '22:02'));
  bus.fireDueSchedules(at('2026-11-06', '09:30'));
  assert.equal(bus.scheduleRuns(s.id)[0].outcome, 'skipped_late');
  bus.fireDueSchedules(at('2026-11-07', '09:05'));
  assert.equal(bus.scheduleRuns(s.id)[0].outcome, 'opened');
});

test('autopilot: una vez, límites y permisos', () => {
  const { bus } = setup({ limits: { maxScheduledPerDay: 1, maxSchedules: 2 } });
  const now = at('2026-11-02', '08:00');
  assert.throws(() => bus.createSchedule({ to: 'writer', title: 'X', why: 'x', at: '2026-11-02T10:00' }, 'writer', now), /solo los planificadores/);
  assert.throws(() => bus.createSchedule({ to: 'writer', title: 'X', why: 'x', at: '2026-11-01T10:00' }, 'director', now), /ya ha pasado/);
  assert.throws(() => bus.createSchedule({ to: 'nadie', title: 'X', why: 'x', at: '2026-11-02T10:00' }, 'director', now), /no existe el agente/);
  assert.throws(() => bus.createSchedule({ to: 'writer', title: 'X', why: '', at: '2026-11-02T10:00' }, 'director', now), /falta «por qué»/);

  const once = bus.createSchedule({ to: 'writer', title: 'Una', why: 'x', at: '2026-11-02T10:00' }, 'director', now);
  const other = bus.createSchedule({ to: 'art', title: 'Otra', why: 'x', at: '2026-11-02T10:00' }, 'director', now);
  assert.throws(() => bus.createSchedule({ to: 'art', title: 'Tercera', why: 'x', at: '2026-11-02T10:00' }, 'director', now), /máximo 2/);
  bus.fireDueSchedules(at('2026-11-02', '10:00'));
  assert.equal(bus.schedule(once.id).status, 'finished');
  assert.deepEqual([once, other].map((x) => bus.scheduleRuns(x.id)[0].outcome).sort(), ['opened', 'skipped_limit'], 'una por el límite diario');
  assert.ok(bus.alerts(at('2026-11-02', '10:00')).some((a) => /límite de 1 tickets programados/.test(a.text)));

  const rec = bus.updateSchedule(other.id, { repeat: { freq: 'daily', times: ['12:00'] } }, 'director', at('2026-11-02', '11:00'));
  assert.equal(rec.status, 'active', 'un cuándo nuevo reactiva la terminada');
  bus.updateSchedule(other.id, { paused: true }, 'human');
  assert.throws(() => bus.updateSchedule(other.id, { paused: false }, 'director'), /la pausó la persona/);
  assert.equal(bus.updateSchedule(other.id, { paused: false }, 'human', at('2026-11-02', '11:00')).status, 'active');
  bus.deleteSchedule(other.id, 'director', 'ya no hace falta');
  assert.throws(() => bus.updateSchedule(other.id, { title: 'Y' }, 'director'), /borrada/);
  assert.equal(bus.fireDueSchedules(at('2026-11-03', '12:00')), 0);
});

test('autopilot: las herramientas solo las ve un planificador, y dicen las próximas ocurrencias', () => {
  const { bus } = setup();
  const names = (agent: string) => tools(bus, { agent }).map((t) => t.name);
  assert.ok(names('director').includes('schedule_ticket'));
  assert.ok(!names('writer').includes('schedule_ticket'));
  const out = tool(bus, 'director', 'schedule_ticket', {
    to: 'director',
    title: 'Planifica la semana',
    why: 'Calendario',
    repeat: { freq: 'weekly', weekdays: ['mon'], times: ['09:00'] },
  });
  assert.match(out, /^Programación #1: cada lunes a las 9:00 \(Europe\/Madrid\)\. Próximas: lun \d+ \w+, 9:00 · lun/);
  assert.match(tool(bus, 'director', 'list_schedules', {}), /#1 \[activa\] → director: Planifica la semana/);
  assert.match(tool(bus, 'director', 'update_schedule', { id: 1, paused: true }), /en pausa \(la pausó director\)/);
  assert.equal(tool(bus, 'director', 'delete_schedule', { id: 1, reason: 'fin' }), 'Programación #1 borrada.');
  assert.equal(tool(bus, 'director', 'list_schedules', {}), 'No hay programaciones.');
  const off = setup({ autopilot: false }).bus;
  assert.ok(!tools(off, { agent: 'director' }).some((t) => t.name === 'schedule_ticket'));
});

test('calendario: las ocurrencias de una regla respetan starts_on, ends_on y el cambio de hora', () => {
  const local = (ms: number) => new Date(ms).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16);
  const between = (repeat: unknown, from: string, to: string, extra: Record<string, unknown> = {}) => {
    const when = normalizeWhen({ repeat, ...extra }, TZ, at('2026-01-01', '00:00'));
    return occurrencesBetween(when, TZ, at(from, '00:00') - 1, at(to, '00:00'), (extra.starts_on as string) ?? '2026-01-01').map(local);
  };
  // Three a week, inside the range and only from starts_on to ends_on, both included.
  assert.deepEqual(
    between({ freq: 'weekly', weekdays: ['mon', 'wed', 'fri'], times: ['09:00', '18:30'] }, '2026-11-01', '2026-11-30', { starts_on: '2026-11-04', ends_on: '2026-11-09' }),
    ['2026-11-04 09:00', '2026-11-04 18:30', '2026-11-06 09:00', '2026-11-06 18:30', '2026-11-09 09:00', '2026-11-09 18:30'],
  );
  // Every two weeks counts from the anchor; the last day of the month is -1.
  assert.deepEqual(between({ freq: 'weekly', every: 2, weekdays: ['tue'], times: ['10:00'] }, '2026-11-01', '2026-12-01', { starts_on: '2026-11-03' }), [
    '2026-11-03 10:00', '2026-11-17 10:00',
  ]);
  assert.deepEqual(between({ freq: 'monthly', month_days: [-1], times: ['20:00'] }, '2027-01-15', '2027-04-01'), ['2027-01-31 20:00', '2027-02-28 20:00', '2027-03-31 20:00']);
  // Clock hours across DST: 9:00 stays 9:00 (the UTC instant moves an hour), and 2:30 on the
  // day the clocks jump doesn't exist, so it opens at 3:30.
  const nine = between({ freq: 'daily', times: ['09:00'] }, '2026-10-24', '2026-10-27');
  assert.deepEqual(nine, ['2026-10-24 09:00', '2026-10-25 09:00', '2026-10-26 09:00']);
  assert.equal(at('2026-10-26', '09:00') - at('2026-10-24', '09:00'), 49 * 3_600_000, 'el día del cambio dura 25 h');
  assert.deepEqual(between({ freq: 'daily', times: ['02:30'] }, '2027-03-27', '2027-03-30'), ['2027-03-27 02:30', '2027-03-28 03:30', '2027-03-29 02:30']);
  // A cap keeps a busy rule from flooding the view.
  assert.equal(occurrencesBetween(normalizeWhen({ repeat: { freq: 'daily', times: ['09:00'] } }, TZ, 0), TZ, 0, at('2030-01-01', '00:00'), '2026-01-01', 10).length, 10);
});

test('calendario: lo pasado sale del historial, lo que viene de la regla, y lo pausado o borrado se distingue', () => {
  const { bus } = setup();
  const now = at('2026-11-02', '08:00'); // lunes
  const daily = bus.createSchedule({ to: 'writer', title: 'Ideas', why: 'x', repeat: { freq: 'daily', times: ['09:00'] }, skip_if_open: false }, 'director', now);
  const once = bus.createSchedule({ to: 'art', title: 'Publica', why: 'x', at: '2026-11-05T12:00' }, 'director', now);
  const gone = bus.createSchedule({ to: 'art', title: 'Borrada', why: 'x', repeat: { freq: 'daily', times: ['10:00'] } }, 'director', now);
  bus.fireDueSchedules(at('2026-11-02', '09:00'));
  bus.fireDueSchedules(at('2026-11-02', '10:00'));
  bus.deleteSchedule(gone.id, 'human', 'no');
  const ticketId = bus.scheduleRuns(daily.id)[0].ticketId;
  // Tuesday 10:00: Monday's opened, Tuesday's missed while «off»; the rest is to come.
  bus.fireDueSchedules(at('2026-11-03', '22:00'));
  bus.updateSchedule(daily.id, { paused: true }, 'human');
  const nowCal = at('2026-11-04', '08:00');
  const week = bus.calendar('2026-11-02', '2026-11-08', nowCal);
  const view = week.map((o) => `${o.date} ${o.time} #${o.scheduleId} ${o.state}${o.ticketId ? ` t${o.ticketId}` : ''}`);
  assert.deepEqual(view, [
    `2026-11-02 09:00 #${daily.id} opened t${ticketId}`,
    `2026-11-03 09:00 #${daily.id} skipped_late`,
    `2026-11-04 09:00 #${daily.id} paused`,
    `2026-11-05 09:00 #${daily.id} paused`,
    `2026-11-05 12:00 #${once.id} upcoming`,
    `2026-11-06 09:00 #${daily.id} paused`,
    `2026-11-07 09:00 #${daily.id} paused`,
    `2026-11-08 09:00 #${daily.id} paused`,
  ]);
  assert.ok(!week.some((o) => o.scheduleId === gone.id), 'las borradas no salen');
  assert.match(week[1].note!, /no estaba en marcha/);
  // Ranges: whole local days, a sane length.
  assert.equal(bus.calendar('2026-11-05', '2026-11-05', nowCal).length, 2);
  assert.throws(() => bus.calendar('2026-11-08', '2026-11-02'), /anterior/);
  assert.throws(() => bus.calendar('2026-11-01', '2027-02-01'), /como mucho 62 días/);
  assert.throws(() => bus.calendar('2026-11-31', '2026-12-01'), /fechas/);
});

test('programación con imágenes y vista previa: se copian al programar y las lleva cada ticket', () => {
  const { dir, bus } = setup();
  mkdirSync(join(dir, 'posts'));
  writeFileSync(join(dir, 'posts', 'a.png'), PNG);
  writeFileSync(join(dir, 'posts', 'b.jpg'), JPEG);
  const now = at('2026-11-02', '08:00');
  const preview = '**Carrusel** de otoño\n\n- 2 fotos';
  const out = tool(bus, 'director', 'schedule_ticket', {
    to: 'writer', title: 'Publica el post', why: 'Aprobado', at: '2030-11-04T12:00', images: ['posts/a.png', 'posts/b.jpg'], preview,
  });
  assert.match(out, /^Programación #1/);
  const s = bus.schedule(1);
  assert.deepEqual(s.template.images.map((i) => [i.source, i.type]), [['posts/a.png', 'image/png'], ['posts/b.jpg', 'image/jpeg']]);
  assert.ok(s.template.images.every((i) => i.path.startsWith(bus.scheduleImagesDir(1))));
  assert.equal(s.template.preview, preview);
  assert.match(tool(bus, 'director', 'list_schedules', {}), /images: posts\/a\.png \(copia: .+\), posts\/b\.jpg[\s\S]*preview:\n    \*\*Carrusel\*\* de otoño/);

  // What opens is what was programmed, even if the file changed since.
  writeFileSync(join(dir, 'posts', 'a.png'), JPEG);
  bus.fireDueSchedules(at('2030-11-04', '12:00'));
  const t = bus.ticket(bus.schedule(1).lastTicketId!);
  assert.equal(t.schedule!.preview, preview);
  assert.deepEqual(t.attachments.map((a) => a.source), ['posts/a.png', 'posts/b.jpg']);
  assert.ok(t.attachments.every((a) => a.path.startsWith(bus.attachmentsDir(t.id))), 'cada ticket tiene su copia');
  assert.deepEqual(readFileSync(t.attachments[0].path), PNG);
  const text = ticketText(bus, t);
  assert.match(text, /## Imágenes\n[\s\S]*1\. .+ \(copia de posts\/a\.png\)/);
  assert.match(text, /## Programado\n[\s\S]*Vista previa de la programación[^\n]*\n\*\*Carrusel\*\* de otoño/);

  // update_schedule: new images replace the old ones (and their files); [] and "" remove them.
  const r = bus.createSchedule({ to: 'writer', title: 'Prepara el post', why: 'x', repeat: { freq: 'daily', times: ['09:00'] }, images: ['posts/b.jpg'] }, 'director', now);
  const oldPath = r.template.images[0].path;
  const changed = bus.updateSchedule(r.id, { images: ['posts/a.png'] }, 'director', now);
  assert.deepEqual(changed.template.images.map((i) => i.type), ['image/jpeg'], 'copia la versión de ahora');
  assert.ok(!existsSync(oldPath), 'la copia anterior se borra');
  assert.equal(bus.updateSchedule(r.id, { title: 'Prepara el próximo post' }, 'director', now).template.images.length, 1, 'sin images, se quedan');
  const cleared = bus.updateSchedule(r.id, { images: [], preview: 'Algo' }, 'director', now);
  assert.deepEqual(cleared.template.images, []);
  assert.deepEqual(readdirSync(bus.scheduleImagesDir(r.id)), []);
  assert.equal(bus.updateSchedule(r.id, { preview: '' }, 'director', now).template.preview, '');

  // Same rules as create_ticket, checked before anything is written.
  const count = bus.schedules({ includeFinished: true }).length;
  assert.throws(() => bus.createSchedule({ to: 'writer', title: 'X', why: 'x', at: '2026-11-03T10:00', images: ['../fuera.png'] }, 'director', now), /no existe|fuera del repo/);
  assert.throws(() => bus.createSchedule({ to: 'writer', title: 'X', why: 'x', at: '2026-11-03T10:00', images: ['posts'] }, 'director', now), /no es un fichero/);
  assert.throws(() => bus.createSchedule({ to: 'writer', title: 'X', why: 'x', at: '2026-11-03T10:00', preview: 'x'.repeat(2001) }, 'director', now), /máximo 2000/);
  assert.throws(() => bus.updateSchedule(r.id, { images: ['.foreman/x.png'] }, 'director', now), /no existe|\.foreman/);
  assert.equal(bus.schedules({ includeFinished: true }).length, count);
});

test('programación sin imágenes ni vista previa: el ticket queda igual que antes', () => {
  const { bus } = setup();
  const s = bus.createSchedule({ to: 'writer', title: 'Planifica', why: 'x', at: '2026-11-02T09:00' }, 'director', at('2026-11-02', '08:00'));
  assert.deepEqual([s.template.images, s.template.preview], [[], '']);
  bus.fireDueSchedules(at('2026-11-02', '09:00'));
  const t = bus.ticket(bus.schedule(s.id).lastTicketId!);
  assert.deepEqual(t.attachments, []);
  assert.ok(!('preview' in t.schedule!));
  assert.doesNotMatch(ticketText(bus, t), /Vista previa|## Imágenes/);
});

test('deploy fallido en los tests: el bus abre un ticket al primer planificador para arreglarlo, uno a la vez', () => {
  const { bus } = setup({}, ['director', 'writer', 'deploy']);
  assert.equal(bus.config.deployFixAgent, 'director', 'por defecto, el primer planificador');
  bus.saveLoop({ goal: 'Avanzar' });
  const fail = (title: string, detail: string) => {
    const d = bus.createDeploy({ target: 'hosting' });
    bus.step({ agent: 'deploy', ticketId: d.id, title: 'Preparación', status: 'done' });
    bus.step({ agent: 'deploy', ticketId: d.id, title, status: 'failed', detail });
    bus.complete({ agent: 'deploy', ticketId: d.id, summary: `Falla ${title}`, outcome: 'failed' });
    return d;
  };
  const d1 = fail('Comprobaciones', '`npm run check:deploy`: 2 tests fallan en `widget/test/semantic.test.ts`');
  const fixes = () => bus.tickets().filter((t) => t.fixesDeploy !== null);
  assert.equal(fixes().length, 1);
  const fix = fixes()[0];
  assert.deepEqual([fix.owner, fix.from, fix.priority, fix.fixesDeploy, fix.status], ['director', 'deploy', 'alta', d1.id, 'backlog']);
  assert.equal(fix.title, `Arreglar lo que ha hecho fallar el deploy #${d1.id}`);
  assert.equal(bus.loop()!.status, 'paused', 'con el código roto, el loop se para');
  assert.match(bus.loop()!.reason!, new RegExp(`#${fix.id} para arreglar el deploy #${d1.id}`));
  assert.match(fix.spec!.context, /2 tests fallan en `widget\/test\/semantic\.test\.ts`/);
  assert.match(fix.spec!.context, /Falla Comprobaciones/);
  assert.match(fix.spec!.limits, /No despliegues/);
  assert.match(bus.messages(d1.id).at(-1)!.body, new RegExp(`Abierto el ticket #${fix.id} para «director»`));

  // Fails again while the fix is open: noted in it, not a second ticket.
  const d2 = fail('Build', 'tsc: error TS2322');
  assert.equal(fixes().length, 1);
  assert.match(bus.messages(fix.id).at(-1)!.body, new RegExp(`El deploy #${d2.id} también ha fallado en «Build»\\.\\n\\ntsc: error TS2322`));
  assert.match(bus.messages(d2.id).at(-1)!.body, new RegExp(`Ya hay un ticket abierto para arreglarlo: #${fix.id}`));

  // Infrastructure, not code: nothing opens. Nor with the fix closed and a good deploy.
  bus.closeTicket({ ticketId: fix.id });
  fail('Producción', 'credenciales caducadas');
  assert.equal(fixes().length, 1);
  const ok = bus.createDeploy({ target: 'hosting' });
  bus.complete({ agent: 'deploy', ticketId: ok.id, summary: 'Listo', changes: ['Nada nuevo'] });
  assert.equal(fixes().length, 1);
  fail('Comprobaciones', 'otro fallo');
  assert.equal(fixes().length, 2, 'cerrado el anterior, uno nuevo');
});

test('deploy fallido: deployFixAgent null lo apaga, y uno que no existe no arranca', () => {
  const off = setup({ deployFixAgent: null }, ['director', 'deploy']).bus;
  const d = off.createDeploy({ target: 'hosting' });
  off.step({ agent: 'deploy', ticketId: d.id, title: 'Comprobaciones', status: 'failed', detail: 'x' });
  off.complete({ agent: 'deploy', ticketId: d.id, summary: 'Falla', outcome: 'failed' });
  assert.ok(!off.tickets().some((t) => t.fixesDeploy !== null));
  assert.throws(() => setup({ deployFixAgent: 'nadie' }), /deployFixAgent: no existe el agente «nadie»/);
  assert.equal(setup({ planners: [] }).bus.config.deployFixAgent, null, 'sin planificadores, nadie');
});
