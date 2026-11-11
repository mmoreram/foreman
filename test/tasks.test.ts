import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus, type NewTask } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-tasks-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }),
  );
  return new Bus(loadConfig(path));
}

function working(bus: Bus, to = 'dev') {
  const t = ticket(bus, { from: 'human', to, title: 'Publicar la web' });
  return { t, run: bus.startRun(t.id).run };
}

const LOGIN: Omit<NewTask, 'agent' | 'ticketId'> = {
  title: 'Inicia sesión en Firebase',
  why: 'El deploy necesita tus credenciales y yo no puedo iniciar sesión por ti.',
  steps: ['Abre una terminal.', 'Ejecuta el comando y sigue el navegador.'],
  commands: [{ run: 'firebase login', where: '/var/www/web', expect: 'Success! Logged in as …' }],
  doneWhen: '`firebase projects:list` lista tus proyectos.',
};

test('tareas: hace falta una especificación clara', () => {
  const bus = setup();
  const { t } = working(bus);
  const make = (extra: Partial<NewTask>) => () => bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN, ...extra });
  assert.throws(make({ title: ' ' }), /falta «title»/);
  assert.throws(make({ why: '' }), /falta «why»/);
  assert.throws(make({ steps: [] }), /falta «steps»/);
  assert.throws(make({ steps: 'hazlo' }), /falta «steps»/);
  assert.throws(make({ commands: [{ where: '/x' }] }), /commands\[0\]: falta «run»/);
  assert.throws(make({ doneWhen: '' }), /falta «done_when»/);
  assert.throws(() => bus.createTask({ agent: 'lead', ticketId: t.id, ...LOGIN }), /no tuyo/);
  const other = ticket(bus, { from: 'human', to: 'dev' });
  assert.throws(() => bus.createTask({ agent: 'dev', ticketId: other.id, ...LOGIN }), /que estés haciendo/);
  assert.equal(bus.tasks().length, 0);
});

test('tareas: una bloqueante para el ticket, no lo devuelve a la persona, y «Hecho» lo despierta con lo que devolviste', () => {
  const bus = setup();
  const { t, run } = working(bus);
  const task = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN, giveBack: 'pega la última línea de la salida' });
  assert.deepEqual([task.blocking, task.status, task.steps.length, task.commands[0].where], [true, 'open', 2, '/var/www/web']);
  bus.finishRun(run.id, { status: 'ok', result: 'Espero a la persona' });
  let w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake], ['doing', 'task', false]);
  assert.deepEqual(bus.runnable(), []);
  assert.deepEqual(bus.taskCounts(), { open: 1, asking: 0 });

  // «Necesito más información»: the agent is woken to answer in the task.
  bus.askAboutTask({ taskId: task.id, body: '¿Con qué cuenta?' });
  assert.equal(bus.task(task.id).asking, true);
  w = bus.ticket(t.id);
  assert.equal(w.wake, true);
  assert.match(bus.messages(t.id).at(-1)!.body, /T\d+[\s\S]*¿Con qué cuenta\?[\s\S]*task_reply \(task_id: \d+\)/);
  const r2 = bus.startRun(t.id).run;
  bus.replyToTask({ agent: 'dev', taskId: task.id, body: 'Con la de la empresa.' });
  bus.finishRun(r2.id, { status: 'ok', result: 'Respondido' });
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake], ['doing', 'task', false], 'vuelve a dormir: la tarea sigue abierta');
  assert.equal(bus.task(task.id).asking, false);
  assert.deepEqual(bus.taskMessages(task.id).map((m) => [m.author, m.kind]), [['human', 'question'], ['dev', 'answer']]);

  assert.throws(() => bus.resolveTask({ taskId: task.id, outcome: 'done' }), /pide que devuelvas algo: pega la última línea/);
  bus.resolveTask({ taskId: task.id, outcome: 'done', body: 'Success! Logged in as yo@empresa.com' });
  w = bus.ticket(t.id);
  assert.deepEqual([w.awaiting, w.wake], [null, true]);
  assert.match(bus.messages(t.id).at(-1)!.body, /Tarea T\d+ «Inicia sesión en Firebase» hecha\.[\s\S]*Logged in/);
  assert.deepEqual(bus.taskCounts(), { open: 0, asking: 0 });
  assert.throws(() => bus.resolveTask({ taskId: task.id, outcome: 'cant', body: 'x' }), /ya está cerrada/);
});

test('tareas: «No puedo hacerla» pide el motivo y siempre despierta al agente, aunque le queden otras', () => {
  const bus = setup();
  const { t, run } = working(bus);
  const a = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN });
  const b = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN, title: 'Crea la clave de la API' });
  bus.finishRun(run.id, { status: 'ok' });
  assert.throws(() => bus.resolveTask({ taskId: a.id, outcome: 'cant', body: ' ' }), /di por qué/);

  bus.resolveTask({ taskId: a.id, outcome: 'done' });
  assert.deepEqual([bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], ['task', false], 'con otra bloqueante abierta sigue durmiendo');
  bus.resolveTask({ taskId: b.id, outcome: 'cant', body: 'No tengo acceso a esa consola' });
  assert.equal(bus.ticket(t.id).wake, true);
  assert.match(bus.messages(t.id).at(-1)!.body, /No puedo hacer la tarea T\d+ «Crea la clave de la API»: No tengo acceso[\s\S]*otro camino/);
});

test('tareas: una que no bloquea deja seguir al agente, y un ticket cerrado se reabre si la persona pregunta', () => {
  const bus = setup();
  const { t, run } = working(bus);
  const task = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN, title: 'Renueva el dominio', blocking: false });
  assert.equal(bus.ticket(t.id).awaiting, null);
  bus.complete({ agent: 'dev', ticketId: t.id, summary: 'Web publicada' });
  bus.finishRun(run.id, { status: 'ok' });
  assert.equal(bus.task(task.id).status, 'open', 'cerrar el ticket no retira las que no bloquean');

  bus.askAboutTask({ taskId: task.id, body: '¿Hasta cuándo?' });
  const w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.outcome], ['backlog', null], 'sin sesión, vuelve al backlog para que responda');
});

test('tareas: cerrar el ticket retira las bloqueantes; el agente puede retirarlas; desde MCP', () => {
  const bus = setup();
  const { t } = working(bus);
  const a = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN });
  bus.closeTicket({ ticketId: t.id, body: 'Ya no hace falta' });
  assert.equal(bus.task(a.id).status, 'cancelled');
  assert.match(bus.taskMessages(a.id).at(-1)!.body, /Cerraste el ticket/);

  const { t: t2 } = working(bus);
  const list = tools(bus, { agent: 'dev', ticketId: t2.id });
  const call = (name: string, args: Record<string, unknown>) => list.find((x) => x.name === name)!.call(args);
  const out = call('task_for_human', { title: 'Instala ffmpeg', why: 'Lo necesito para los vídeos', steps: ['Instálalo'], commands: [{ run: 'sudo apt install ffmpeg' }], done_when: '`ffmpeg -version` responde' });
  assert.match(out, /Tarea T\d+ puesta\. Tu ticket espera/);
  const id = bus.tasks({ ticketId: t2.id })[0].id;
  assert.match(call('task_cancel', { task_id: id, reason: 'Ya está instalado' }), /retirada/);
  assert.equal(bus.task(id).status, 'cancelled');
  assert.throws(() => call('task_cancel', { task_id: id, reason: 'x' }), /ya está cerrada/);

  // A dispatcher from before doesn't know how to wake the ticket: the tools aren't offered.
  assert.ok(!tools(bus, { agent: 'dev', ticketId: t2.id, waits: false }).some((x) => x.name.startsWith('task_')));
});

test('check_back: el ticket duerme sin hueco, se despierta a su hora en la misma sesión y no gasta el límite de ejecuciones', () => {
  const bus = setup();
  const { t, run } = working(bus);
  const t0 = Date.parse('2026-11-04T13:00:00Z');
  assert.throws(() => bus.checkBack({ agent: 'dev', ticketId: t.id, minutes: 1, reason: 'x' }, t0), /entre 2 y 240/);
  assert.throws(() => bus.checkBack({ agent: 'dev', ticketId: t.id, minutes: 15, reason: ' ' }, t0), /falta «reason»/);
  bus.checkBack({ agent: 'dev', ticketId: t.id, minutes: 15, reason: 'el import de /tmp/import.log' }, t0);
  bus.finishRun(run.id, { status: 'ok', result: 'Lo miro luego' });
  let w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake, w.wakeAt], ['doing', 'timer', false, '2026-11-04T13:15:00.000Z'], 'no vuelve a la persona');
  assert.deepEqual(bus.runnable(), []);

  assert.equal(bus.wakeDueChecks(t0 + 14 * 60_000), 0);
  const before = bus.ticket(t.id).runsSinceHuman;
  assert.equal(bus.wakeDueChecks(t0 + 15 * 60_000), 1);
  w = bus.ticket(t.id);
  assert.deepEqual([w.awaiting, w.wake], [null, true]);
  assert.match(bus.messages(t.id).at(-1)!.body, /Es la hora de revisar: el import/);
  bus.startRun(t.id);
  assert.equal(bus.ticket(t.id).runsSinceHuman, before, 'una revisión no cuenta para maxRunsPerTicket');
  assert.equal(bus.ticket(t.id).wakeAt, null);
});

test('check_back: tiene un máximo, y responder la persona lo reinicia', () => {
  const bus = setup();
  bus.config.limits.maxCheckBacks = 2;
  const { t } = working(bus);
  for (let i = 0; i < 2; i++) {
    bus.checkBack({ agent: 'dev', ticketId: t.id, minutes: 5, reason: 'build' });
    bus.wakeDueChecks(Date.now() + 6 * 60_000);
    bus.startRun(t.id);
  }
  assert.throws(() => bus.checkBack({ agent: 'dev', ticketId: t.id, minutes: 5, reason: 'build' }), /ya has revisado 2 veces[\s\S]*ask_human/);
  bus.askHuman({ agent: 'dev', ticketId: t.id, question: '¿Sigo esperando?' });
  bus.answer({ ticketId: t.id, body: 'Sí' });
  bus.startRun(t.id);
  assert.doesNotThrow(() => bus.checkBack({ agent: 'dev', ticketId: t.id, minutes: 5, reason: 'build' }));
});

test('tareas del Chat: sin ticket, nunca paran nada, y lo que haces en ellas le llega al Chat como un mensaje tuyo', () => {
  const bus = setup();
  const conv = bus.startChat({ agent: 'lead', body: 'Publica la web' });
  const msg = bus.chat(conv.id)[0].id;
  const chat = tools(bus, { agent: 'lead', chatMessageId: msg });
  const call = (name: string, args: Record<string, unknown>) => chat.find((x) => x.name === name)!.call(args);
  assert.match(call('task_for_human', { ...LOGIN, done_when: LOGIN.doneWhen }), /Mis tareas/);
  const [task] = bus.tasks();
  assert.deepEqual([task.ticketId, task.chatAgent, task.blocking], [null, 'lead', false]);
  assert.throws(() => bus.createChatTask({ agent: 'dev', chatMessageId: msg, ...LOGIN }), /solo el agente del Chat/);

  const unseen = () => bus.chatUnseen(conv.id).map((m) => m.body);
  bus.markChatSeen(conv.id, msg);
  bus.askAboutTask({ taskId: task.id, body: '¿Qué cuenta?' });
  assert.match(unseen().at(-1)!, /tarea T\d+[\s\S]*¿Qué cuenta\?[\s\S]*task_reply/);
  call('task_reply', { task_id: task.id, body: 'La de la empresa' });
  assert.equal(bus.task(task.id).asking, false);
  bus.resolveTask({ taskId: task.id, outcome: 'done', body: 'Listo' });
  assert.match(unseen().at(-1)!, /He hecho la tarea T\d+ «Inicia sesión en Firebase»\.[\s\S]*Listo/);

  // It shows in the report of the message it came up in.
  const t = bus.createTicket({ from: 'lead', to: 'dev', title: 'Deploy', why: 'x', doneWhen: ['x'], chatMessageId: msg });
  const other = tools(bus, { agent: 'lead', chatMessageId: msg }).find((x) => x.name === 'task_for_human')!;
  other.call({ ...LOGIN, title: 'Renueva el dominio', done_when: LOGIN.doneWhen });
  assert.deepEqual(bus.report(bus.reports()[0].id).tasks.map((x) => x.title), ['Renueva el dominio']);
  assert.ok(t.id);
});

test('tareas: una base de datos con la primera versión de la tabla se rehace sin perder nada', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'foreman-tasks-old-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  const config = loadConfig(path);
  const first = new Bus(config);
  const { t } = working(first);
  first.close();
  const db = new DatabaseSync(config.db);
  db.exec(`DROP TABLE task_messages; DROP TABLE human_tasks;
    CREATE TABLE human_tasks (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), agent TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL,
      blocking INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'open', resolution TEXT, asking INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, resolved_at TEXT, updated_at TEXT NOT NULL);
    CREATE TABLE task_messages (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES human_tasks(id), author TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);`);
  const spec = JSON.stringify({ why: 'w', steps: ['s'], commands: [], doneWhen: 'd', giveBack: '' });
  db.prepare("INSERT INTO human_tasks (ticket_id, agent, title, spec, created_at, updated_at) VALUES (?, 'dev', 'Vieja', ?, 'x', 'x')").run(t.id, spec);
  db.prepare("INSERT INTO task_messages (task_id, author, kind, body, created_at) VALUES (1, 'human', 'question', '¿Qué?', 'x')").run();
  db.close();

  const bus = new Bus(config);
  assert.deepEqual(bus.tasks().map((x) => [x.title, x.ticketId, x.chatAgent]), [['Vieja', t.id, null]]);
  assert.equal(bus.taskMessages(1)[0].body, '¿Qué?');
  const msg = bus.chat(bus.startChat({ agent: 'lead', body: 'x' }).id)[0].id;
  assert.equal(bus.createChatTask({ agent: 'lead', chatMessageId: msg, ...LOGIN }).ticketId, null);
});

test('tareas: la persona puede descartarla sin decir por qué, y el ticket sigue sin ella', () => {
  const bus = setup();
  const { t, run } = working(bus);
  const a = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN });
  const b = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN, title: 'Crea la clave de la API' });
  bus.finishRun(run.id, { status: 'ok' });

  bus.dismissTask({ taskId: a.id });
  assert.equal(bus.task(a.id).status, 'dismissed');
  assert.equal(bus.task(a.id).resolution, null);
  assert.deepEqual([bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], ['task', false], 'con otra bloqueante abierta sigue durmiendo');
  assert.match(bus.messages(t.id).at(-1)!.body, /descartado la tarea T\d+ «Inicia sesión en Firebase»[\s\S]*Sigue sin ella/);

  bus.dismissTask({ taskId: b.id, body: 'Ya no me interesa esa API' });
  assert.deepEqual([bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], [null, true]);
  assert.match(bus.messages(t.id).at(-1)!.body, /Ya no me interesa esa API/);
  assert.deepEqual(bus.taskCounts(), { open: 0, asking: 0 });
  assert.throws(() => bus.dismissTask({ taskId: b.id }), /ya está cerrada/);
});

test('tareas: «Trasladar» se la pasa al Chat con todo su contexto, y un planificador puede responder en ella o retirarla', () => {
  const bus = setup();
  const { t } = working(bus);
  const task = bus.createTask({ agent: 'dev', ticketId: t.id, ...LOGIN });
  bus.askAboutTask({ taskId: task.id, body: '¿Con qué cuenta?' });
  const msg = bus.handOverTask({ taskId: task.id, to: 'lead', body: 'No sé si esto sigue haciendo falta' });
  assert.match(msg, new RegExp(`^Te paso la tarea T${task.id} «Inicia sesión en Firebase», que me puso dev desde el ticket #${t.id} «Publicar la web»`));
  for (const part of ['No sé si esto sigue haciendo falta', 'task_cancel', 'task_reply', LOGIN.why, '1. Abre una terminal.', 'firebase login', '(en /var/www/web)', LOGIN.doneWhen, 'Yo: ¿Con qué cuenta?'])
    assert.ok(msg.includes(part), part);
  assert.equal(bus.task(task.id).status, 'open', 'sigue abierta');
  assert.match(bus.taskMessages(task.id).at(-1)!.body, /^Se la he pasado a lead/);
  bus.replyToTask({ agent: 'lead', taskId: task.id, body: 'Con la de empresa.' });
  assert.equal(bus.task(task.id).asking, false);
  bus.cancelTask({ agent: 'lead', taskId: task.id, reason: 'Ya hay credenciales en el CI.' });
  assert.throws(() => bus.handOverTask({ taskId: task.id, to: 'lead' }), /ya está cerrada/);
});

test('reply: quien abrió un ticket parado (o un planificador) le hace seguir; lo que el agente le preguntó a la persona sigue siendo suyo', () => {
  const bus = setup();
  const t = ticket(bus, { from: 'human', to: 'dev', title: 'Algo' });
  const run = bus.startRun(t.id).run;
  bus.finishRun(run.id, { status: 'ok', result: 'Espero a la suite', sessionId: 's1' });
  assert.deepEqual([bus.ticket(t.id).status, bus.ticket(t.id).awaiting], ['waiting', 'human'], 'parado: terminó sin cerrar ni pedir nada');
  const call = (agent: string, args: Record<string, unknown>) => {
    const tool = tools(bus, { agent }).find((x) => x.name === 'reply')!;
    return tool.call({ ...args }) as string;
  };
  assert.match(call('lead', { ticket_id: t.id, body: 'Sigue: corre la suite por partes.' }), /sigue con tu mensaje/);
  let w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake], ['doing', null, true]);
  assert.equal(bus.messages(t.id).at(-1)!.kind, 'answer');

  const run2 = bus.startRun(t.id).run;
  bus.askHuman({ agent: 'dev', ticketId: t.id, question: '¿Despliego a producción?' });
  bus.finishRun(run2.id, { status: 'ok', result: 'Pregunto', sessionId: 's1' });
  assert.match(call('lead', { ticket_id: t.id, body: 'Sí, despliega.' }), /sigue esperando a la persona/);
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting], ['waiting', 'human'], 'una aprobación no la da otro agente');
});
