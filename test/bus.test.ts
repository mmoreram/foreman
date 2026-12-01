import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { describeTool, Dispatcher, explainTicket } from '../src/dispatcher.ts';
import { ticketText } from '../src/format.ts';
import { ownerOf } from '../src/routing.ts';
import { parseTodo } from '../src/todo.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';
import { Chat } from '../src/chat.ts';
import * as usage from '../src/usage.ts';
import { addProject, loadProjects, removeProject, renameProject } from '../src/projects.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup(limits: Record<string, number> = {}, agents = ['a', 'b', 'asker', 'idle']) {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-'));
  const path = join(dir, 'agents.json');
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      claudeBin: fake,
      limits,
      agents: agents.map((id) => ({ id, name: id.toUpperCase(), description: `agente ${id}`, cwd: '.', prompt: `Eres ${id}.` })),
    }),
  );
  const config = loadConfig(path);
  return { dir, path, config, bus: new Bus(config) };
}

function until(check: () => boolean, ms = 15_000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (check()) return resolve();
      if (Date.now() - start > ms) return reject(new Error('timeout'));
      setTimeout(poll, 50);
    };
    poll();
  });
}

function dispatcher(config: Config, path: string, bus: Bus) {
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  return new Dispatcher(bus, config, mcp, () => {});
}

test('un subticket cerrado despierta al ticket padre con el resultado', () => {
  const { bus } = setup();
  const parent = ticket(bus, { from: 'human', to: 'a', title: 'Padre' });
  bus.startRun(parent.id);
  const child = ticket(bus, { from: 'a', to: 'b', title: 'Hijo', parentId: parent.id });
  assert.equal(child.depth, 1);
  assert.equal(bus.ticket(parent.id).awaiting, 'children');

  bus.complete({ agent: 'b', ticketId: child.id, summary: 'listo' });
  const p = bus.ticket(parent.id);
  assert.equal(p.wake, true);
  assert.match(bus.messages(parent.id).at(-1)!.body, /listo/);
});

test('los límites de profundidad y de dueño se cumplen', () => {
  const { bus } = setup({ maxDepth: 1 });
  const t0 = ticket(bus, { from: 'human', to: 'a', title: 'T0' });
  bus.startRun(t0.id);
  assert.throws(() => ticket(bus, { from: 'b', to: 'a', title: 'x', parentId: t0.id }), /no tuyo/);
  const t1 = ticket(bus, { from: 'a', to: 'b', title: 'T1', parentId: t0.id });
  bus.startRun(t1.id);
  assert.throws(() => ticket(bus, { from: 'b', to: 'a', title: 'T2', parentId: t1.id }), /demasiado larga/);
  assert.throws(() => ticket(bus, { from: 'a', to: 'a', title: 'x' }), /ti mismo/);
  assert.throws(() => ticket(bus, { from: 'human', to: 'nadie', title: 'x' }), /no existe/);
});

test('ask_requester despierta al agente que pidió y su respuesta despierta al dueño', () => {
  const { bus } = setup();
  const parent = ticket(bus, { from: 'human', to: 'a', title: 'P' });
  bus.startRun(parent.id);
  const child = ticket(bus, { from: 'a', to: 'b', title: 'C', parentId: parent.id });
  bus.startRun(child.id);
  bus.finishRun(bus.runs(parent.id)[0].id, { status: 'ok' });

  bus.askRequester({ agent: 'b', ticketId: child.id, question: '¿Azul o rojo?' });
  assert.equal(bus.ticket(child.id).awaiting, 'requester');
  assert.equal(bus.ticket(parent.id).wake, true);

  bus.comment({ author: 'a', ticketId: child.id, body: 'Azul' });
  assert.equal(bus.ticket(child.id).wake, true);
  assert.equal(bus.messages(child.id).at(-1)!.kind, 'answer');
});

test('una ejecución que acaba sin cerrar el ticket se lo devuelve al humano', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'a', title: 'T' });
  const { run } = bus.startRun(t.id);
  bus.finishRun(run.id, { status: 'ok', sessionId: 's1', result: 'pensé mucho' });
  const after = bus.ticket(t.id);
  assert.equal(after.status, 'waiting');
  assert.match(bus.messages(t.id).at(-1)!.body, /pensé mucho/);

  bus.answer({ ticketId: t.id, body: 'Sigue' });
  assert.equal(bus.ticket(t.id).status, 'doing');
  assert.equal(bus.ticket(t.id).wake, true);
  assert.equal(bus.ticket(t.id).runsSinceHuman, 0);
});

test('una ejecución cortada por tiempo se reintenta sola y, si se repite, va al humano', () => {
  const { bus } = setup({ maxTimeoutRetries: 2 });
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Larga' });
  const cut = () => bus.finishRun(bus.startRun(t.id).run.id, { status: 'timeout', sessionId: 's1', error: 'Se cortó.' });

  cut();
  assert.equal(bus.ticket(t.id).status, 'doing');
  assert.equal(bus.ticket(t.id).wake, true, 'retoma su sesión');
  assert.match(bus.messages(t.id).at(-1)!.body, /Reintento automático 1 de 2/);
  cut();
  assert.match(bus.messages(t.id).at(-1)!.body, /Reintento automático 2 de 2/);
  cut();
  assert.equal(bus.ticket(t.id).status, 'waiting');
  assert.equal(bus.ticket(t.id).awaiting, 'human');
  assert.match(bus.messages(t.id).at(-1)!.body, /3 veces seguidas/);

  // Una ejecución normal en medio pone la cuenta a cero.
  bus.answer({ ticketId: t.id, body: 'Sigue' });
  bus.finishRun(bus.startRun(t.id).run.id, { status: 'ok', sessionId: 's1' });
  bus.answer({ ticketId: t.id, body: 'Sigue' });
  cut();
  assert.match(bus.messages(t.id).at(-1)!.body, /Reintento automático 1 de 2/);
});

test('una ejecución que se corta una y otra vez: el planificador mira qué pasa y le dice cómo seguir; a la tercera, la persona, con sus instrucciones', () => {
  const { bus } = setup({ maxTimeoutRetries: 1 });
  bus.config.planners = ['b'];
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Import enorme' });
  const cut = () => bus.finishRun(bus.startRun(t.id).run.id, { status: 'timeout', sessionId: 's1', error: 'Se cortó.', result: 'Sigo importando el lote 3' });
  const escalate = () => {
    cut();
    cut();
    const w = bus.ticket(t.id);
    assert.deepEqual([w.status, w.awaiting], ['doing', 'tickets'], 'no se queda esperando a la persona');
    const look = bus.ticket(w.waitFor[0]);
    assert.deepEqual([look.owner, look.from, look.priority], ['b', 'system', 'alta']);
    assert.match(look.title, new RegExp(`Desbloquear #${t.id}`));
    assert.match(look.spec!.context, /Sigo importando el lote 3/);
    assert.match(bus.messages(t.id).at(-1)!.body, new RegExp(`se lo he pasado a b \\(#${look.id}\\) para que vea qué pasa`));
    // Its answer wakes the cut ticket, in its session.
    const { run } = bus.startRun(look.id);
    bus.complete({ agent: 'b', ticketId: look.id, summary: 'Haz el import por lotes de 1000 y cierra cada lote con check_back' });
    bus.finishRun(run.id, { status: 'ok' });
    assert.equal(bus.ticket(t.id).wake, true);
    assert.match(bus.messages(t.id).map((m) => m.body).join('\n'), /por lotes de 1000/);
  };
  escalate();
  escalate();
  cut();
  cut();
  // Twice already: now it's the person's, and the planner only writes her what to do.
  const w = bus.ticket(t.id);
  const look = bus.ticket(w.waitFor.at(-1)!);
  assert.match(look.title, new RegExp(`Instrucciones para la persona: #${t.id}`));
  const { run } = bus.startRun(look.id);
  bus.passToHuman({ agent: 'b', ticketId: t.id, instructions: '**Qué necesito de ti:** decide si partimos el import en dos tickets.' });
  bus.finishRun(run.id, { status: 'ok' });
  assert.deepEqual([bus.ticket(t.id).status, bus.ticket(t.id).awaiting], ['waiting', 'human'], 'dos veces ya: ahora decide la persona');
});

test('tickets parados: el planificador siempre te escribe instrucciones; si decide él, responde lo que puede, y a la tercera seguida es tuyo', () => {
  const { bus } = setup();
  bus.config.planners = ['b'];
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Página de contacto' });
  const ask = (question: string, extra: { form?: unknown; options?: string[] } = {}) => {
    const { run } = bus.startRun(t.id);
    bus.askHuman({ agent: 'a', ticketId: t.id, question, ...extra });
    bus.finishRun(run.id, { status: 'ok', sessionId: 's1' });
    return bus.ticket(t.id);
  };
  const handOver = (look: number, instructions: string) => {
    const r = bus.startRun(look).run;
    bus.passToHuman({ agent: 'b', ticketId: t.id, instructions });
    bus.finishRun(r.id, { status: 'ok' });
  };

  // By default the planner doesn't answer for the person: it writes her instructions first.
  assert.equal(bus.unblocker(), 'human');
  let w = ask('¿Azul o verde?');
  assert.deepEqual([w.status, w.awaiting], ['doing', 'tickets'], 'antes de llegarte, las instrucciones');
  let look = bus.ticket(w.waitFor[0]);
  assert.match(look.title, new RegExp(`Instrucciones para la persona: #${t.id}`));
  assert.match(look.spec!.limits!, /No respondas tú por la persona/);
  assert.throws(() => bus.passToHuman({ agent: 'b', ticketId: t.id, instructions: 'ok' }), /faltan las instrucciones/);
  handOver(look.id, '**Qué necesito de ti:** elige el color del botón.\n\n**Para qué:** es lo último que falta.');
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.waitFor], ['waiting', 'human', []]);
  assert.equal(bus.messages(t.id).at(-1)!.kind, 'instructions');
  const q = bus.waitingQuestions()[t.id];
  assert.equal(q.instructions, true);
  assert.match(q.text, /elige el color/);
  assert.equal(q.messageId, bus.messages(t.id).filter((m) => m.kind === 'question').at(-1)!.id, 'la imagen de la tarjeta sigue siendo la de la pregunta');
  bus.answer({ ticketId: t.id, body: 'Azul' });

  // Closing it with complete doesn't answer for her: it still goes to the person, the summary as instructions.
  w = ask('¿Sigo con el pie de página?');
  look = bus.ticket(w.waitFor[0]);
  const r0 = bus.startRun(look.id).run;
  bus.complete({ agent: 'b', ticketId: look.id, summary: 'Sí, sigue.' });
  bus.finishRun(r0.id, { status: 'ok' });
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.wake], ['waiting', 'human', false], 'solo explica: no despierta al agente');
  assert.equal(bus.messages(t.id).at(-1)!.kind, 'instructions');
  bus.answer({ ticketId: t.id, body: 'Sí' });

  bus.setUnblocker('planner');
  w = ask('¿El botón arriba o abajo?', { options: ['Arriba', 'Abajo'] });
  assert.deepEqual([w.status, w.awaiting], ['doing', 'tickets'], 'no espera a la persona');
  look = bus.ticket(w.waitFor[0]);
  assert.deepEqual([look.owner, look.from], ['b', 'system']);
  assert.match(look.title, new RegExp(`Responder por la persona a #${t.id}`));
  assert.match(look.spec!.context, /arriba o abajo[\s\S]*«Arriba», «Abajo»/);
  // The planner answers: the asker wakes with it.
  let r = bus.startRun(look.id).run;
  bus.complete({ agent: 'b', ticketId: look.id, summary: 'Abajo, como el resto de formularios del sitio.' });
  bus.finishRun(r.id, { status: 'ok' });
  assert.equal(bus.ticket(t.id).wake, true);
  assert.match(bus.messages(t.id).at(-1)!.body, /como el resto de formularios/);

  // One only the person can answer: handed to her with instructions, the question as it was, form and all.
  const form = { title: 'Datos', fields: [{ id: 'email', label: 'Email de contacto', type: 'text', required: true }] };
  w = ask('Necesito tu email de contacto', { form });
  look = bus.ticket(w.waitFor[0]);
  assert.match(look.spec!.context, /formulario «Datos»[\s\S]*Email de contacto \(obligatorio\)/);
  assert.throws(() => bus.passToHuman({ agent: 'a', ticketId: t.id, instructions: 'x'.repeat(30) }), /solo un planificador/);
  handOver(look.id, '**Qué necesito de ti:** el email al que llegan los mensajes del formulario.');
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting, w.waitFor], ['waiting', 'human', []]);
  assert.equal(bus.ticket(look.id).status, 'done');
  assert.ok(bus.messages(t.id).filter((m) => m.kind === 'question').at(-1)!.form, 'la pregunta sigue con su formulario');
  assert.throws(() => bus.passToHuman({ agent: 'b', ticketId: t.id, instructions: 'x'.repeat(30) }), /no está esperando/);

  // A person's answer resets the count; three in a row without her, and the fourth is hers, with instructions.
  bus.answer({ ticketId: t.id, body: 'hola@ejemplo.com' });
  for (let i = 0; i < 3; i++) {
    look = bus.ticket(ask(`Pregunta ${i}`).waitFor[0]);
    r = bus.startRun(look.id).run;
    bus.complete({ agent: 'b', ticketId: look.id, summary: 'Sí.' });
    bus.finishRun(r.id, { status: 'ok' });
  }
  w = ask('Una más');
  assert.match(bus.ticket(w.waitFor[0]).title, /Instrucciones para la persona/);
  assert.ok(bus.messages(t.id).some((m) => /3 veces seguidas/.test(m.body)));

  // The planner's own questions are the person's, straight away.
  const own = ticket(bus, { from: 'human', to: 'b', title: 'Plan' });
  bus.askHuman({ agent: 'b', ticketId: own.id, question: '¿Empiezo?' });
  assert.equal(bus.ticket(own.id).status, 'waiting');
});

test('tickets parados con el planificador al cargo: una ejecución que falla se la pasa a él', () => {
  const { bus } = setup();
  bus.config.planners = ['b'];
  bus.setUnblocker('planner');
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Migración' });
  bus.finishRun(bus.startRun(t.id).run.id, { status: 'error', sessionId: 's1', error: 'se rompió el sqlite' });
  const w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting], ['doing', 'tickets']);
  const look = bus.ticket(w.waitFor[0]);
  assert.match(look.title, new RegExp(`Desbloquear #${t.id}: se ha parado`));
  assert.match(look.spec!.context, /se rompió el sqlite/);
  assert.throws(() => bus.setUnblocker('nadie' as any), /quién desbloquea/);
});

test('extremo a extremo: una ejecución colgada se corta y se reintenta retomando la sesión', async () => {
  const { bus, config, path, dir } = setup({ stallMinutes: 0.01, maxTimeoutRetries: 1 }, ['hang']);
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const d = dispatcher(config, path, bus);
  const t = ticket(bus, { from: 'human', to: 'hang', title: 'Se cuelga' });
  d.start(100);
  try {
    await until(() => bus.ticket(t.id).status === 'waiting', 30_000);
  } finally {
    d.stop();
  }
  const runs = bus.runs(t.id);
  assert.deepEqual(runs.map((r) => r.status), ['timeout', 'timeout']);
  assert.match(runs[0].error!, /sin dar señales/);
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, `sess-hang-${t.id}`, 'el reintento retoma la sesión cortada');
  assert.match(calls[1].prompt, /Reintento automático 1 de 1/);
});

test('un ticket puede llevar imágenes: se guardan y el agente recibe sus rutas', () => {
  const { bus } = setup();
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const t = ticket(bus, { from: 'human', to: 'a', images: [{ name: 'captura.png', type: 'image/png', data: png }] });
  assert.equal(t.attachments.length, 1);
  assert.deepEqual(readFileSync(t.attachments[0].path), png);
  assert.match(tools(bus, { agent: 'a', ticketId: t.id }).find((x) => x.name === 'get_ticket')!.call({}), /## Imágenes[\s\S]*1\.png \(«captura\.png»\)/);

  const before = bus.tickets().length;
  assert.throws(() => ticket(bus, { from: 'human', to: 'a', images: [{ name: 'x.svg', type: 'image/svg+xml', data: png }] }), /no es una imagen/);
  assert.equal(bus.tickets().length, before, 'si una imagen no vale, no se crea el ticket');
});

test('con el plan al 90 % no empieza nada hasta que se reinicia la ventana', () => {
  const { bus, config, path } = setup();
  const d = dispatcher(config, path, bus);
  const soon = Math.floor(Date.now() / 1000) + 3600;
  const quota = (five: number, week: number, fiveResets = soon) =>
    bus.setQuota({ unifiedWindows: { five_hour: { utilization: five, resetsAt: fiveResets, status: 'allowed' }, seven_day: { utilization: week, resetsAt: soon + 86400, status: 'allowed' } } });

  ticket(bus, { from: 'human', to: 'idle', title: 'Espera' });
  quota(0.93, 0.2);
  d.tick();
  assert.match(d.blocked!, /Uso del plan al 93 % \(ventana de 5 h\)/);
  assert.equal(bus.runs().length, 0);

  quota(0.5, 0.91);
  d.tick();
  assert.match(d.blocked!, /91 % \(semana\)/);

  // La ventana de 5 h ya se reinició: su 95 % es de antes y no cuenta.
  quota(0.95, 0.2, Math.floor(Date.now() / 1000) - 60);
  assert.equal(bus.quotaBlock(90), null);
  assert.equal(bus.quotaBlock(null), null);
});

test('el resumen del día, las alertas y las conversaciones salen de lo que hay en el bus', () => {
  const { bus } = setup();
  const db = (bus as any).db;
  const t1 = ticket(bus, { from: 'human', to: 'a', title: 'Uno' });
  bus.startRun(t1.id);
  const sub = ticket(bus, { from: 'a', to: 'b', title: 'Sub', parentId: t1.id });
  bus.comment({ author: 'b', ticketId: sub.id, body: 'Una duda' });
  bus.complete({ agent: 'b', ticketId: sub.id, summary: 'hecho', pending: 'faltan los tests' });

  const today = bus.daySummary();
  assert.equal(today.opened, 2);
  assert.equal(today.closed, 1);

  // a ↔ b: el ticket abierto y sus mensajes, en orden.
  const talk = bus.conversation('a', 'b');
  assert.deepEqual(talk.map((m) => m.kind), ['ticket', 'note', 'result']);
  assert.equal(talk[0].body, 'Porque sí');
  assert.equal(bus.conversation('b', 'a').length, 3, 'da igual el orden de la pareja');

  // Un ticket que te espera desde hace dos días, y dos agentes editando el mismo fichero.
  const old = ticket(bus, { from: 'human', to: 'a', title: 'Viejo' });
  bus.escalate(old.id, '¿Sigo?');
  db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 2 * 86_400_000).toISOString(), old.id);
  const digest = (edited: string[]) => ({ read: [], edited, commands: 0, tests: 0, searches: 0, web: 0, toolErrors: 0, bus: [], compacted: 0 });
  for (const [agent, id] of [['a', t1.id], ['b', sub.id]] as const) {
    db.prepare("INSERT INTO runs (ticket_id, agent, status, started_at) VALUES (?, ?, 'running', ?)").run(id, agent, new Date().toISOString());
    bus.finishRun(Number(db.prepare('SELECT MAX(id) AS id FROM runs').get().id), { status: 'ok', digest: digest(['src/comun.ts']) });
  }
  const alerts = bus.alerts().map((a) => a.text).join('\n');
  assert.match(alerts, new RegExp(`#${old.id} te espera desde hace 2 d`));
  assert.match(alerts, /`src\/comun\.ts` lo han editado A y B/);
});

test('explicar un ticket guarda un resumen en lenguaje llano', async () => {
  const { bus, config } = setup();
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Revisar el buscador' });
  const text = await explainTicket(bus, config, t.id);
  assert.match(text!, /Qué se pidió[\s\S]*Revisar el buscador/);
});

test('las herramientas MCP usan la identidad del entorno', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'a', title: 'T' });
  bus.startRun(t.id);
  const list = tools(bus, { agent: 'a', ticketId: t.id });
  const call = (name: string, args = {}) => list.find((x) => x.name === name)!.call(args);
  assert.match(call('get_ticket'), /## Por qué\nPorque sí/);
  assert.match(call('create_ticket', { to: 'b', title: 'Ayuda', why: 'x', done_when: ['y'] }), /Creado #2/);
  assert.equal(bus.ticket(2).parentId, t.id);
  assert.throws(() => call('complete', { summary: 'x', ticket_id: 2 }), /no tuyo/);
});

test('extremo a extremo: humano → a → b → a, con claude simulado', async () => {
  const { bus, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const d = dispatcher(config, path, bus);
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Raíz' });
  d.start(100);
  try {
    await until(() => bus.ticket(t.id).status === 'done');
  } finally {
    d.stop();
  }
  const child = bus.children(t.id)[0];
  assert.equal(child.status, 'done');
  assert.match(bus.messages(t.id).map((m) => m.body).join('\n'), /hecho por b/);
  assert.equal(bus.runs(t.id).length, 2);
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => c.agent), ['a', 'b', 'a']);
  assert.equal(calls[2].resume, `sess-a-${t.id}`, 'la segunda vuelta de a retoma su sesión');
  assert.equal(calls[0].compactAt, '75', 'compacta el contexto a los 150k de 200k');
  const digest = bus.runs(child.id)[0].digest!;
  assert.deepEqual(digest.read, ['PLAN.md']);
  assert.deepEqual(digest.edited, ['src/b.ts'], 'rutas relativas al repo');
  assert.equal(digest.commands, 1);
  assert.equal(digest.tests, 1);
  assert.deepEqual(digest.bus, ['lo cerró como hecho']);
  const quota = bus.quota()!;
  assert.equal(quota.fiveHour!.utilization, 0.42);
  assert.equal(quota.sevenDay!.resetsAt, new Date(1793775600 * 1000).toISOString());
  assert.match(calls[2].prompt, /Novedades en el ticket/);
});

test('chat: cada conversación es una sesión suya; responde en texto, junta lo enviado mientras piensa y abre tickets', async () => {
  const { bus, config, path, dir } = setup();
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), planners: ['a'] }));
  config.planners = ['a'];
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const chat = new Chat(bus, config, mcp, () => {});
  const replies = (id: number) => bus.chat(id).filter((m) => m.author === 'a');
  let one = 0;
  let two = 0;
  try {
    one = chat.start('Hola').id;
    assert.ok(chat.status(one), 'está respondiendo');
    chat.send(one, '¿Cómo va?');
    chat.send(one, 'Y otra cosa');
    await until(() => replies(one).length === 1 && !chat.running().length);
    assert.equal(replies(one)[0].body, 'Recibido: Hola\n\n¿Cómo va?\n\nY otra cosa', 'lo que escribe mientras responde le llega a mitad, y responde a todo a la vez');
    assert.deepEqual(replies(one)[0].steps.slice(0, 2), ['Lee PLAN.md', 'Edita src/a.ts'], 'pasos con rutas relativas al repo');

    chat.send(one, 'abre un ticket a b');
    // Another conversation answers at the same time, from scratch.
    two = chat.start('Otra cosa').id;
    assert.equal(chat.running().length, 2, 'las dos a la vez');
    await until(() => replies(one).length === 2 && replies(two).length === 1 && !chat.running().length);
    const opened = bus.tickets({ owner: 'b' });
    assert.equal(opened.length, 1);
    assert.equal(opened[0].from, 'a');
    assert.equal(opened[0].parentId, null);
  } finally {
    chat.stop();
  }
  const lines = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const calls = lines.filter((c) => c.prompt !== undefined);
  const turns = calls.map((c) => [c.prompt, c.resume]);
  assert.deepEqual(turns[0], ['Hola', null]);
  assert.deepEqual(lines.find((c) => c.midTurn)?.midTurn.join('\n\n'), '¿Cómo va?\n\nY otra cosa', 'le llegan con el turno en marcha, no en otro');
  // The last two answer at the same time: either may start first.
  assert.deepEqual(turns.slice(1).sort(), [['Otra cosa', null], ['abre un ticket a b', 'sess-a-chat']].sort());
  assert.match(calls[0].system, /el chat del panel/);
  assert.ok(calls[0].disallowed.includes('mcp__foreman__complete'));
  const list = bus.chatConversations('a');
  assert.deepEqual(list.map((c) => c.updatedAt), list.map((c) => c.updatedAt).sort().reverse(), 'la del último mensaje arriba');
  bus.pinChat(one, true);
  assert.deepEqual(bus.chatConversations('a').map((c) => [c.title, c.pinned]), [['Hola', true], ['Otra cosa', false]], 'las fijadas, siempre arriba');
  assert.equal(bus.chatUnread('a'), 2);
  bus.markChatRead(two);
  assert.equal(bus.chatUnread('a'), 1);
  bus.renameChat(one, 'Saludos');
  assert.equal(bus.chatConversation(one).title, 'Saludos');
  bus.removeChat(two);
  assert.throws(() => bus.chatConversation(two), /no existe/);
  assert.deepEqual(bus.chat(two), [], 'con sus mensajes');
  assert.equal(bus.tickets({ owner: 'b' }).length, 1, 'lo que abrió se queda');
});

test('chat: si falla la autenticación lo vuelve a pedir, hasta 3 reintentos, y luego lo deja', async () => {
  const { bus, config, path, dir } = setup();
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), planners: ['a'] }));
  config.planners = ['a'];
  const log = join(dir, 'calls.log');
  const fails = join(dir, 'auth-fails');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_AUTH_FAILS = fails;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const chat = new Chat(bus, config, mcp, () => {});
  chat.authRetryMs = 300;
  const replies = (id: number) => bus.chat(id).filter((m) => m.author === 'a');
  try {
    // Two failures, then it gets in: the same message, answered.
    writeFileSync(fails, '2');
    const one = chat.start('falla-auth una').id;
    await until(() => replies(one).length === 3 && !chat.running().length);
    assert.deepEqual(replies(one).map((m) => m.error), [true, true, false]);
    assert.match(replies(one)[0].body, /Ha fallado la autenticación \(Failed to authenticate.*reintento 1 de 3/);
    assert.match(replies(one)[1].body, /reintento 2 de 3/);
    assert.equal(replies(one)[2].body, 'Recibido: falla-auth una');
    const prompts = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).prompt);
    assert.deepEqual(prompts, ['falla-auth una', 'falla-auth una', 'falla-auth una'], 'cada reintento, con el mismo mensaje');

    // It never gets in: three retries, and it gives up.
    writeFileSync(fails, '10');
    const two = chat.start('falla-auth dos').id;
    await until(() => replies(two).length === 4 && !chat.running().length);
    assert.match(replies(two)[3].body, /tras 3 reintentos; lo dejo/);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(replies(two).length, 4, 'no lo vuelve a intentar');
    assert.equal(readFileSync(fails, 'utf8'), '6');
    assert.deepEqual(bus.chatPending('a'), [], 'lo que esperaba queda dado');
  } finally {
    chat.stop();
    delete process.env.FAKE_CLAUDE_AUTH_FAILS;
  }
});

test('chat: el hilo de antes se parte en conversaciones por sus «Conversación nueva», sin perder nada', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { bus, config } = setup();
  config.planners = ['a'];
  bus.close();
  // A database from before: one thread per agent, with markers, and the state in settings.
  const raw = new DatabaseSync(config.db);
  raw.exec('DROP TABLE chat; DROP TABLE chat_conversations');
  raw.exec('CREATE TABLE chat (id INTEGER PRIMARY KEY, agent TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, steps TEXT, error INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, form TEXT, answers TEXT)');
  const add = raw.prepare('INSERT INTO chat (agent, author, body, created_at) VALUES (?, ?, ?, ?)');
  add.run('a', 'human', '## Primera idea\n\nDetalles', '2026-11-01T10:00:00Z');
  add.run('a', 'a', 'Respuesta 1', '2026-11-01T10:01:00Z');
  add.run('a', 'system', 'Conversación nueva', '2026-11-02T09:00:00Z');
  add.run('a', 'human', 'Segunda', '2026-11-02T09:01:00Z');
  add.run('a', 'a', 'Respuesta 2', '2026-11-02T09:02:00Z');
  add.run('a', 'a', 'Respuesta 3', '2026-11-02T09:03:00Z');
  raw.exec("INSERT INTO settings (key, value) VALUES ('chatSession:a', 'sess-vieja'), ('chatSeen:a', '4'), ('chatRead:a', '5')");
  raw.close();

  const migrated = new Bus(config);
  const [second, first] = migrated.chatConversations('a');
  assert.deepEqual([first.title, second.title], ['Primera idea', 'Segunda']);
  assert.deepEqual(migrated.chat(first.id).map((m) => m.body), ['## Primera idea\n\nDetalles', 'Respuesta 1']);
  assert.deepEqual(migrated.chat(second.id).map((m) => m.body), ['Segunda', 'Respuesta 2', 'Respuesta 3'], 'la marca queda oculta');
  assert.deepEqual([migrated.chatSession(first.id), migrated.chatSession(second.id)], [null, 'sess-vieja'], 'la última sigue con su sesión');
  assert.deepEqual([first.unread, second.unread], [false, true], 'lo que no habías leído sigue sin leer');
  assert.deepEqual(migrated.chatPending('a'), [], 'nada pendiente para el agente');
  assert.equal(second.updatedAt, '2026-11-02T09:03:00Z');
  assert.ok(existsSync(`${config.db}.antes-de-conversaciones`), 'con una copia de antes');
  migrated.close();
  assert.equal(new Bus(config).chatConversations('a').length, 2, 'solo una vez');
});

test('extremo a extremo: ask_human deja el ticket esperando y la respuesta lo retoma', async () => {
  const { bus, config, path } = setup();
  const d = dispatcher(config, path, bus);
  const t = ticket(bus, { from: 'human', to: 'asker', title: 'Pregunta' });
  d.start(100);
  try {
    await until(() => bus.ticket(t.id).status === 'waiting' && bus.runs(t.id)[0]?.status === 'ok');
    assert.deepEqual(bus.messages(t.id).at(-1)!.options, ['Sí', 'No']);

    const idle = ticket(bus, { from: 'human', to: 'idle', title: 'Nada' });
    await until(() => bus.ticket(idle.id).status === 'waiting');
    assert.match(bus.messages(idle.id).at(-1)!.body, /sin cerrar el ticket/);
  } finally {
    d.stop();
  }
});

test('el tope de ejecuciones por ticket lo devuelve al humano', () => {
  const { bus, config, path } = setup({ maxRunsPerTicket: 1 });
  const t = ticket(bus, { from: 'human', to: 'a', title: 'T' });
  const { run } = bus.startRun(t.id);
  bus.finishRun(run.id, { status: 'ok', sessionId: 's' });
  bus.answer({ ticketId: t.id, body: 'sigue' });
  bus.db.prepare('UPDATE tickets SET runs_since_human = 1 WHERE id = ?').run(t.id);
  const d = dispatcher(config, path, bus);
  d.tick();
  assert.equal(bus.ticket(t.id).status, 'waiting');
  assert.match(bus.messages(t.id).at(-1)!.body, /ejecuciones sin pasar por ti/);
});

test('el estándar de ticket exige qué y por qué, deja hecho cuando opcional y valida la prioridad', () => {
  const { bus } = setup();
  assert.throws(() => bus.createTicket({ from: 'human', to: 'a', title: '', why: 'x', doneWhen: ['y'] }), /qué/);
  assert.throws(() => bus.createTicket({ from: 'human', to: 'a', title: 'T', why: ' ', doneWhen: ['y'] }), /por qué/);
  const open = bus.createTicket({ from: 'human', to: 'a', title: 'Sin criterios', why: 'x', doneWhen: [' '] });
  assert.deepEqual(open.spec!.doneWhen, []);
  assert.match(ticketText(bus, open), /## Hecho cuando\nCuando esté hecho lo que pide el ticket\./);
  assert.throws(() => ticket(bus, { from: 'human', to: 'a', priority: 'urgente' as any }), /prioridad/);
  const t = ticket(bus, { from: 'human', to: 'a', context: 'Ver `src/x.ts`', limits: 'No tocar y', priority: 'alta' });
  assert.deepEqual(t.spec, { why: 'Porque sí', context: 'Ver `src/x.ts`', doneWhen: ['Hecho'], limits: 'No tocar y', notes: '' });
  const list = tools(bus, { agent: 'a', ticketId: t.id });
  const text = list.find((x) => x.name === 'get_ticket')!.call({});
  for (const h of ['## Qué', '## Para quién', '## Prioridad\nalta', '## Por qué', '## Contexto', '## Hecho cuando\n- Hecho', '## Límites'])
    assert.ok(text.includes(h), h);
});

test('la prioridad alta se despacha antes', () => {
  const { bus } = setup();
  ticket(bus, { from: 'human', to: 'a', title: 'normal' });
  ticket(bus, { from: 'human', to: 'b', title: 'urgente', priority: 'alta' });
  assert.equal(bus.runnable()[0].title, 'urgente');
});

test('el cierre sigue el estándar: resumen, ficheros, comprobado y pendiente', () => {
  const { bus } = setup();
  const p = ticket(bus, { from: 'human', to: 'a' });
  bus.startRun(p.id);
  const c = ticket(bus, { from: 'a', to: 'b', parentId: p.id });
  bus.complete({ agent: 'b', ticketId: c.id, summary: 'Listo', files: ['a.ts', 'b.ts'], verified: 'npm test', pending: 'nada' });
  const body = bus.messages(c.id).at(-1)!.body;
  assert.equal(body, 'Listo\n\nFicheros:\n- a.ts\n- b.ts\n\nComprobado:\nnpm test\n\nPendiente:\nnada');
  assert.match(bus.messages(p.id).at(-1)!.body, /Ficheros:\n- a\.ts/);
});

test('who_owns elige el patrón más específico', () => {
  const { bus } = setup();
  bus.config.agents[0].owns = ['packages/**'];
  bus.config.agents[1].owns = ['packages/widget/src/ui/**', 'packages/widget/src/styles.css'];
  assert.equal(ownerOf(bus.config, 'packages/widget/src/ui/App.tsx')?.agent, 'b');
  assert.equal(ownerOf(bus.config, './packages/widget/src/state.ts')?.agent, 'a');
  assert.equal(ownerOf(bus.config, `${bus.config.root}/packages/widget/src/styles.css`)?.agent, 'b');
  assert.equal(ownerOf(bus.config, 'web/index.html'), null);
  const who = tools(bus, { agent: 'a' }).find((x) => x.name === 'who_owns')!.call({ paths: ['packages/widget/src/ui/App.tsx', 'web/x'] });
  assert.match(who, /App\.tsx → b/);
  assert.match(who, /web\/x → sin dueño/);

  const t = ticket(bus, { from: 'human', to: 'asker' });
  bus.startRun(t.id);
  const created = tools(bus, { agent: 'asker', ticketId: t.id })
    .find((x) => x.name === 'create_ticket')!
    .call({ to: 'a', title: 'Cambiar packages/widget/src/styles.css', why: 'x', done_when: ['y'] });
  assert.match(created, /Ojo: .*styles\.css \(b\)/);
});

test('reassign pasa el ticket al dueño correcto y, tras el tope, al humano', () => {
  const { bus } = setup({ maxReassigns: 1 });
  const t = ticket(bus, { from: 'human', to: 'a' });
  const { run } = bus.startRun(t.id);
  bus.reassign({ agent: 'a', ticketId: t.id, to: 'b', reason: 'es CSS' });
  bus.finishRun(run.id, { status: 'ok', sessionId: 'sesion-de-a' });
  let after = bus.ticket(t.id);
  assert.equal(after.owner, 'b');
  assert.equal(after.status, 'backlog');
  assert.equal(after.sessionId, null, 'b no hereda la sesión de a');

  bus.startRun(t.id);
  bus.reassign({ agent: 'b', ticketId: t.id, to: 'a', reason: 'no, es lógica' });
  after = bus.ticket(t.id);
  assert.equal(after.status, 'waiting');
  assert.match(bus.messages(t.id).at(-1)!.body, /¿De quién es\?/);
});

test('las ejecuciones guardan sus pasos y la actividad los resume', async () => {
  const { bus, config, path } = setup();
  const d = dispatcher(config, path, bus);
  const t = ticket(bus, { from: 'human', to: 'b' });
  d.start(100);
  try {
    await until(() => bus.runs(t.id)[0]?.status === 'ok');
  } finally {
    d.stop();
  }
  const events = bus.runEvents(bus.runs(t.id)[0].id);
  assert.deepEqual(
    events.map((e) => e.summary.replace(/\/tmp\/[^ ]+\/src/, 'src')),
    ['Sesión iniciada · fake', 'Voy a ello', 'Lee PLAN.md', 'Edita src/b.ts', '$ npm test', 'Foreman · complete: x', '↳ Busca «precio»'],
  );
  const kinds = bus.activity({ ticketId: t.id }).map((a) => a.kind);
  assert.ok(kinds.includes('ticket') && kinds.includes('run_start') && kinds.includes('run_end') && kinds.includes('message'));
  assert.equal(bus.agentStats().find((s) => s.id === 'b')!.runsToday, 1);
});

test('la actividad se pagina por cursor y se busca sin acentos ni mayúsculas', () => {
  const { bus } = setup();
  for (let i = 0; i < 25; i++) ticket(bus, { from: 'human', to: i % 2 ? 'a' : 'b', title: i === 7 ? 'Imágenes del catálogo' : `Tarea ${i}` });
  const all = bus.activity({ limit: 500 });
  const seen: string[] = [];
  let before: string | undefined;
  for (;;) {
    const page = bus.activity({ limit: 7, before });
    if (!page.length) break;
    seen.push(...page.map((a) => a.key));
    const last = page[page.length - 1];
    before = `${last.at}|${last.key}`;
  }
  // Same lines in the same order, even with many sharing a timestamp.
  assert.deepEqual(seen, all.map((a) => a.key));
  assert.equal(new Set(seen).size, seen.length);

  const found = bus.activity({ q: 'IMAGENES catalogo' });
  assert.ok(found.length > 0 && found.every((a) => a.ticketTitle === 'Imágenes del catálogo'));
  assert.equal(bus.activity({ q: 'no existe' }).length, 0);
  assert.ok(bus.activity({ agent: 'a', limit: 500 }).every((a) => a.actor === 'a' || a.ticketTitle !== 'Tarea 0'));
});

test('describeTool resume las herramientas habituales', () => {
  assert.equal(describeTool('Bash', { command: 'npm test' }), '$ npm test');
  assert.equal(describeTool('Edit', { file_path: 'a.ts' }), 'Edita a.ts');
  assert.equal(describeTool('mcp__foreman__create_ticket', { to: 'dev', title: 'Hola' }), 'Foreman · create_ticket → dev: Hola');
});

test('la base de datos antigua se migra sin perder tickets', () => {
  const { bus, config } = setup();
  bus.db.exec("INSERT INTO tickets (title, body, from_agent, owner, status, created_at, updated_at) VALUES ('viejo', 'texto', 'human', 'a', 'backlog', 'x', 'x')");
  bus.close();
  const again = new Bus(config);
  const t = again.tickets()[0];
  assert.equal(t.body, 'texto');
  assert.equal(t.spec, null);
  assert.equal(t.priority, 'normal');
});

test('el límite es por hora móvil y dice cuándo se libera un hueco', () => {
  const { bus, config, path } = setup({ maxRunsPerHour: 2 });
  const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const recent = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const t = ticket(bus, { from: 'human', to: 'a' });
  const insert = bus.db.prepare("INSERT INTO runs (ticket_id, agent, status, started_at) VALUES (?, 'a', 'ok', ?)");
  insert.run(t.id, old);
  insert.run(t.id, recent(50));
  assert.equal(bus.usage(2).freesAt, null, 'la de hace dos horas no cuenta');
  insert.run(t.id, recent(10));
  const u = bus.usage(2);
  assert.equal(u.lastHour, 2);
  assert.ok(Math.abs(Date.parse(u.freesAt!) - (Date.now() + 10 * 60_000)) < 5_000, 'se libera cuando sale la de hace 50 min');
  const d = dispatcher(config, path, bus);
  d.tick();
  assert.match(d.blocked!, /2 ejecuciones por hora/);
  assert.equal(bus.ticket(t.id).status, 'backlog');
});

test('solo la persona y los planificadores abren tickets nuevos; el resto, dependencias de lo que hace', () => {
  const { bus } = setup();
  bus.config.planners = ['a'];
  ticket(bus, { from: 'a', to: 'b', title: 'Planificado por a' });
  assert.equal(ticket(bus, { from: 'a', to: 'a', title: 'Para sí mismo' }).owner, 'a', 'un planificador se abre trabajo a sí mismo');
  assert.throws(() => ticket(bus, { from: 'b', to: 'a', title: 'Por iniciativa' }), /solo la persona y «a» abren tickets nuevos/);

  const mine = ticket(bus, { from: 'human', to: 'b' });
  assert.throws(() => ticket(bus, { from: 'b', to: 'a', parentId: mine.id }), /que estés haciendo/);
  bus.startRun(mine.id);
  const dep = ticket(bus, { from: 'b', to: 'a', parentId: mine.id });
  assert.equal(dep.parentId, mine.id);

  // Fuera del dispatcher, una sesión interactiva indica el padre con parent_id.
  const create = tools(bus, {}).find((x) => x.name === 'create_ticket')!;
  assert.throws(() => create.call({ as: 'b', to: 'a', title: 'x', why: 'y', done_when: ['z'] }), /abren tickets nuevos/);
  assert.match(create.call({ as: 'b', to: 'a', title: 'x', why: 'y', done_when: ['z'], parent_id: mine.id }), /Creado/);
});

test('sin maxRunsPerHour no hay límite de ejecuciones', () => {
  const { bus, config, path } = setup();
  assert.equal(config.limits.maxRunsPerHour, null);
  const t = ticket(bus, { from: 'human', to: 'idle' });
  const insert = bus.db.prepare("INSERT INTO runs (ticket_id, agent, status, started_at) VALUES (?, 'a', 'ok', ?)");
  for (let i = 0; i < 50; i++) insert.run(t.id, new Date().toISOString());
  const d = dispatcher(config, path, bus);
  d.tick();
  assert.equal(d.blocked, null);
  assert.equal(bus.ticket(t.id).status, 'doing');
  d.stop();
});

const TODO = `# TODO

Intro sin sección.
- [ ] fuera de sección

## 1. Motor
- [x] Hecha
- [ ] Probar el motor con un feed **real**
   Medir antes en un móvil.
- [ ] Otra   tarea

## Decisiones
- [ ] ¿Precalcular el índice?
`;

test('TODO.md: se lee por secciones y una tarea pedida se marca sola al cerrarse', () => {
  const { bus, config } = setup();
  writeFileSync(config.todoFile, TODO);
  const sections = parseTodo(TODO);
  assert.deepEqual(sections.map((s) => [s.title, s.items.length]), [['1. Motor', 3], ['Decisiones', 1]]);
  const item = sections[0].items[1];
  assert.equal(item.key, 'Probar el motor con un feed **real**');
  assert.equal(item.text, 'Probar el motor con un feed **real**\nMedir antes en un móvil.');
  assert.equal(sections[0].items[2].key, 'Otra tarea', 'espacios normalizados');

  const todo = { key: item.key, section: '1. Motor' };
  const t = ticket(bus, { from: 'human', to: 'a', todo });
  assert.deepEqual(t.todo, todo);
  assert.throws(() => ticket(bus, { from: 'human', to: 'a', todo }), /ya está pedida en el ticket #1/);
  assert.throws(() => ticket(bus, { from: 'human', to: 'a', todo: { key: 'Hecha', section: '1. Motor' } }), /ya está hecha/);
  assert.throws(() => ticket(bus, { from: 'human', to: 'a', todo: { key: 'No existe', section: 'x' } }), /ya no está/);
  assert.match(tools(bus, { agent: 'a', ticketId: t.id }).find((x) => x.name === 'get_ticket')!.call({}), /Foreman marcará su casilla/);

  bus.startRun(t.id);
  bus.complete({ agent: 'a', ticketId: t.id, summary: 'Hecho' });
  const after = readFileSync(config.todoFile, 'utf8');
  assert.match(after, /- \[x\] Probar el motor con un feed \*\*real\*\*\n   Medir antes/);
  assert.equal(after.replace('- [x] Probar', '- [ ] Probar'), TODO, 'solo cambia esa casilla');
  assert.match(bus.messages(t.id).at(-1)!.body, /Marcada como hecha en TODO\.md/);
  assert.equal(bus.todoLinks()[item.key].status, 'done');
});

test('TODO.md: si la tarea cambió de texto, no se marca nada y se avisa', () => {
  const { bus, config } = setup();
  writeFileSync(config.todoFile, TODO);
  const t = ticket(bus, { from: 'human', to: 'a', todo: { key: 'Otra tarea', section: '1. Motor' } });
  writeFileSync(config.todoFile, TODO.replace('Otra   tarea', 'Otra tarea reescrita'));
  bus.startRun(t.id);
  bus.complete({ agent: 'a', ticketId: t.id, summary: 'Hecho' });
  assert.ok(!readFileSync(config.todoFile, 'utf8').includes('[x] Otra'));
  assert.match(bus.messages(t.id).at(-1)!.body, /No he encontrado la tarea/);

  const failed = ticket(bus, { from: 'human', to: 'a', todo: { key: '¿Precalcular el índice?', section: 'Decisiones' } });
  bus.startRun(failed.id);
  bus.complete({ agent: 'a', ticketId: failed.id, summary: 'No se pudo', outcome: 'failed' });
  assert.ok(readFileSync(config.todoFile, 'utf8').includes('- [ ] ¿Precalcular'), 'un ticket fallido no marca la tarea');
});

test('docs: un ticket sin padre no se cierra como done sin decir qué cambia para las tiendas', () => {
  const { bus } = setup({}, ['a', 'b', 'docs']);
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Opción nueva' });
  bus.startRun(t.id);
  assert.throws(() => bus.complete({ agent: 'a', ticketId: t.id, summary: 'Hecho' }), /falta «docs».*«ninguno»/s);
  assert.equal(bus.ticket(t.id).status, 'doing');
  bus.complete({ agent: 'a', ticketId: t.id, summary: 'No se pudo', outcome: 'failed' });
  assert.equal(bus.ticket(t.id).status, 'done', 'un cierre fallido no lo exige');
});

test('docs: «ninguno» cierra sin abrir nada', () => {
  const { bus } = setup({}, ['a', 'docs']);
  const t = ticket(bus, { from: 'human', to: 'a' });
  bus.startRun(t.id);
  bus.complete({ agent: 'a', ticketId: t.id, summary: 'Refactor interno', docs: ' Ninguno. ' });
  assert.equal(bus.ticket(t.id).status, 'done');
  assert.equal(bus.tickets().filter((x) => x.owner === 'docs').length, 0);
});

test('docs: un texto abre solo un ticket de prioridad baja para docs y no bloquea el cierre', () => {
  const { bus } = setup({}, ['a', 'docs']);
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Opción nueva' });
  bus.startRun(t.id);
  bus.complete({ agent: 'a', ticketId: t.id, summary: 'Añadida la opción X', files: ['src/x.ts'], docs: 'Nueva opción X en el panel' });
  assert.equal(bus.ticket(t.id).status, 'done');
  assert.equal(bus.ticket(t.id).outcome, 'done');
  const d = bus.tickets().find((x) => x.owner === 'docs')!;
  assert.ok(d, 'abre un ticket para docs');
  assert.equal(d.from, 'a');
  assert.equal(d.priority, 'baja');
  assert.equal(d.status, 'backlog');
  assert.equal(d.parentId, null);
  assert.match(d.title, /Opción nueva/);
  const spec = JSON.stringify(d.spec);
  for (const part of ['Nueva opción X en el panel', 'Añadida la opción X', 'src/x.ts', `#${t.id}`]) assert.ok(spec.includes(part), part);
  assert.match(bus.messages(t.id).map((m) => m.body).join('\n'), new RegExp(`Abierto el ticket #${d.id} para «docs»`));
  assert.match(bus.messages(t.id).find((m) => m.kind === 'result')!.body, /Para la documentación:\nNueva opción X/);
});

test('docs: los subtickets y los tickets del propio docs no lo exigen', () => {
  const { bus } = setup({}, ['a', 'b', 'docs']);
  const p = ticket(bus, { from: 'human', to: 'a' });
  bus.startRun(p.id);
  const c = ticket(bus, { from: 'a', to: 'b', parentId: p.id });
  bus.complete({ agent: 'b', ticketId: c.id, summary: 'Listo' });
  assert.equal(bus.ticket(c.id).status, 'done');
  const d = ticket(bus, { from: 'human', to: 'docs' });
  bus.startRun(d.id);
  bus.complete({ agent: 'docs', ticketId: d.id, summary: 'Documentado' });
  assert.equal(bus.ticket(d.id).status, 'done');
  assert.equal(bus.tickets().filter((x) => x.owner === 'docs').length, 1, 'no abre nada nuevo');
});

test('docs: la herramienta complete pasa el campo', () => {
  const { bus } = setup({}, ['a', 'docs']);
  const t = ticket(bus, { from: 'human', to: 'a' });
  bus.startRun(t.id);
  const complete = tools(bus, { agent: 'a', ticketId: t.id }).find((x) => x.name === 'complete')!;
  assert.ok('docs' in (complete.inputSchema as any).properties);
  complete.call({ summary: 'Hecho', docs: 'Cambia el feed' });
  assert.equal(bus.tickets().filter((x) => x.owner === 'docs').length, 1);
});

test('deploy: lleva lo cerrado desde el último, uno a la vez, y cierra con novedades', () => {
  const { bus } = setup({}, ['a', 'deploy', 'docs']);
  const done = ticket(bus, { from: 'human', to: 'a', title: 'Facetas de color' });
  bus.startRun(done.id);
  bus.complete({ agent: 'a', ticketId: done.id, summary: 'Hecho', docs: 'ninguno' });

  const preview = bus.deployPreview();
  assert.equal(preview.agent, 'deploy');
  assert.equal(preview.since, null);
  assert.deepEqual(preview.tickets.map((t) => t.id), [done.id]);

  const d = bus.createDeploy({ target: 'hosting', note: 'Ojo con el emulador' });
  assert.equal(d.owner, 'deploy');
  assert.equal(d.from, 'human');
  assert.equal(d.priority, 'alta');
  assert.deepEqual(d.deploy, { target: 'hosting', since: null, changes: null });
  assert.match(d.spec!.context, new RegExp(`#${done.id} \\(a\\) Facetas de color`));
  assert.match(d.spec!.limits, /Solo hosting/);
  assert.equal(d.spec!.notes, 'Ojo con el emulador');
  assert.throws(() => bus.createDeploy({ target: 'hosting' }), /ya hay un deploy en marcha/);
  assert.throws(() => bus.createDeploy({ target: 'x' as any }), /objetivo de deploy inválido/);

  bus.startRun(d.id);
  assert.throws(() => bus.step({ agent: 'a', ticketId: d.id, title: 'Build', status: 'running' }), /es de «deploy»/);
  assert.throws(() => bus.step({ agent: 'deploy', ticketId: d.id, title: 'Build', status: 'x' as any }), /estado de paso inválido/);
  bus.step({ agent: 'deploy', ticketId: d.id, title: 'Build', status: 'done', detail: 'dist/ ok' });
  const step = bus.messages(d.id).find((m) => m.kind === 'step')!;
  assert.deepEqual(step.step, { title: 'Build', status: 'done', detail: 'dist/ ok' });

  assert.throws(() => bus.complete({ agent: 'deploy', ticketId: d.id, summary: 'Listo' }), /falta «changes»/);
  bus.complete({ agent: 'deploy', ticketId: d.id, summary: 'Listo', changes: ['Facetas de color'] });
  const closed = bus.ticket(d.id);
  assert.equal(closed.outcome, 'done');
  assert.deepEqual(closed.deploy!.changes, ['Facetas de color']);
  assert.ok(closed.deploy!.finishedAt);
  assert.equal(bus.tickets().filter((t) => t.owner === 'docs').length, 0, 'un deploy no pide docs');
  assert.match(bus.messages(d.id).find((m) => m.kind === 'result')!.body, /Novedades:\n- Facetas de color/);

  const [entry] = bus.deploys();
  assert.equal(entry.ticketId, d.id);
  assert.deepEqual(entry.changes, ['Facetas de color']);
  const next = bus.deployPreview();
  assert.equal(next.since, closed.deploy!.finishedAt);
  assert.deepEqual(next.tickets, [], 'lo ya desplegado no vuelve a salir');
  assert.equal(next.open, null);
});

test('deploy: la herramienta step solo existe dentro de un deploy', () => {
  const { bus } = setup({}, ['a', 'deploy']);
  const normal = ticket(bus, { from: 'human', to: 'deploy' });
  const names = (id: number) => tools(bus, { agent: 'deploy', ticketId: id }).map((t) => t.name);
  assert.ok(!names(normal.id).includes('step'));
  const d = bus.createDeploy({ target: 'all' });
  assert.ok(names(d.id).includes('step'));
  const complete = tools(bus, { agent: 'deploy', ticketId: d.id }).find((t) => t.name === 'complete')!;
  assert.ok('changes' in (complete.inputSchema as any).properties);
});

test('extremo a extremo: solo un deploy confirmado levanta la prohibición de desplegar', async () => {
  const { dir, path, config, bus } = setup({}, ['deploy']);
  config.defaults = { disallowedTools: ['Bash(firebase deploy*)', 'Bash(git push*)'] };
  const log = join(dir, 'calls.jsonl');
  process.env.FAKE_CLAUDE_LOG = log;
  const normal = ticket(bus, { from: 'human', to: 'deploy', title: 'Preparar el build' });
  const d = dispatcher(config, path, bus);
  d.tick();
  await until(() => bus.ticket(normal.id).status === 'done');
  const dep = bus.createDeploy({ target: 'hosting' });
  d.tick();
  // Closed by its MCP server, then the run ends and stores its steps: wait for both.
  await until(() => bus.ticket(dep.id).status === 'done' && bus.runs(dep.id).every((r) => r.status !== 'running'));
  d.stop();
  delete process.env.FAKE_CLAUDE_LOG;

  const [first, second] = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(first.disallowed.includes('Bash(firebase deploy*)'), 'un ticket normal no puede desplegar');
  assert.ok(!first.system.includes('deploy confirmado'));
  assert.ok(!second.disallowed.includes('Bash(firebase deploy*)'), 'el deploy confirmado sí');
  assert.ok(second.disallowed.includes('Bash(git push*)'), 'el resto de prohibiciones sigue');
  assert.ok(second.allowed.includes('Bash(firebase deploy --only hosting*)'));
  assert.ok(!second.allowed.some((a: string) => a.includes('functions')), 'hosting no abre el backend');
  assert.match(second.system, /Este ticket es un deploy confirmado/);

  const t = bus.ticket(dep.id);
  assert.equal(t.outcome, 'done');
  assert.deepEqual(t.deploy!.changes, ['Facetas de color', 'Arreglo del buscador']);
  const steps = bus.messages(dep.id).filter((m) => m.step).map((m) => `${m.step!.title}:${m.step!.status}`);
  assert.deepEqual(steps, ['Comprobaciones:running', 'Comprobaciones:done']);
  assert.ok(bus.ticketEvents(dep.id).length > 0, 'el registro en vivo tiene los pasos de la ejecución');
});

test('cerrar un ticket corta la ejecución que esté en marcha', async () => {
  const { path, config, bus } = setup({}, ['hang']);
  const t = ticket(bus, { from: 'human', to: 'hang' });
  const d = dispatcher(config, path, bus);
  d.tick();
  await until(() => d.runningRuns().length === 1);
  bus.closeTicket({ ticketId: t.id });
  d.cancel(t.id);
  await until(() => d.runningRuns().length === 0);
  d.stop();
  assert.equal(bus.runs(t.id)[0].status, 'cancelled');
  assert.equal(bus.ticket(t.id).outcome, 'cancelled');
});

test('histórico: archivar saca los cerrados del tablero sin tocar su fecha, y reabrir los devuelve', () => {
  const { bus } = setup();
  const open = ticket(bus, { from: 'human', to: 'a', title: 'Abierto' });
  const done = ticket(bus, { from: 'human', to: 'a', title: 'Facetas de color' });
  bus.closeTicket({ ticketId: done.id });
  const updated = bus.ticket(done.id).updatedAt;
  assert.throws(() => bus.archive(open.id), /solo se archivan los cerrados/);
  assert.deepEqual(bus.history().tickets.map((t) => t.id), [done.id], 'el histórico tiene los cerrados aunque no estén archivados');

  assert.equal(bus.archiveDone(), 1);
  assert.equal(bus.archiveDone(), 0);
  assert.deepEqual(bus.tickets({ archived: false }).map((t) => t.id), [open.id]);
  assert.equal(bus.ticket(done.id).updatedAt, updated, 'archivar no cambia updated_at');
  assert.deepEqual(bus.history().tickets.map((t) => t.id), [done.id]);
  assert.equal(bus.history({ q: 'facetas' }).total, 1);
  assert.equal(bus.history({ q: `#${done.id}` }).total, 1);
  assert.equal(bus.history({ q: 'nada' }).total, 0);
  assert.equal(bus.history({ owner: 'b' }).total, 0);

  bus.unarchive(done.id);
  assert.equal(bus.ticket(done.id).archivedAt, null);
  bus.archive(done.id);
  bus.reopen({ ticketId: done.id, body: 'Falta algo' });
  assert.equal(bus.ticket(done.id).archivedAt, null, 'reabrir lo devuelve al tablero');
});

test('las tareas a la vez se eligen en el panel: por defecto, las de agents.json', async () => {
  const { path, config, bus } = setup({}, ['hang', 'hang2', 'hang3']);
  assert.equal(bus.concurrency(), 1);
  assert.throws(() => bus.setConcurrency(4), /de 1 a 3/);
  assert.throws(() => bus.setConcurrency(0), /de 1 a 3/);
  for (const to of ['hang', 'hang2', 'hang3']) ticket(bus, { from: 'human', to });
  const d = dispatcher(config, path, bus);
  d.tick();
  await until(() => d.runningRuns().length === 1);
  bus.setConcurrency(2);
  d.tick();
  await until(() => d.runningRuns().length === 2);
  d.tick();
  assert.equal(d.runningRuns().length, 2, 'no pasa del límite');
  d.stop();
});

test('proyectos: el de --config va primero, los registrados después, con ids únicos', () => {
  const main = setup();
  const other = setup(undefined, ['x']);
  const broken = join(other.dir, 'roto.json');
  writeFileSync(broken, '{');
  const registry = join(main.dir, 'projects.json');
  const id = addProject(other.path, 'Otra tienda', registry);
  assert.equal(id, 'otra-tienda');
  writeFileSync(registry, JSON.stringify({ projects: [...JSON.parse(readFileSync(registry, 'utf8')).projects, { id: 'roto', config: broken }] }));
  const projects = loadProjects(main.path, (p) => ['mcp', p], registry);
  assert.deepEqual(projects.map((p) => p.id), [slugOf(main.config.name), 'otra-tienda'], 'el roto se salta sin tumbar los demás');
  assert.equal(projects[1].config.agents[0].id, 'x');
  assert.deepEqual(projects[1].mcpCommand, ['mcp', other.path]);
  assert.equal(addProject(other.path, 'Otra tienda', registry), 'otra-tienda', 'registrar dos veces no duplica');
  assert.ok(removeProject('otra-tienda', registry));
  assert.equal(loadProjects(main.path, () => [], registry).length, 1);
});

test('proyectos: cambiar el nombre lo pone en el registro, sin tocar el proyecto ni su dirección', () => {
  const one = setup();
  const registry = join(one.dir, 'projects.json');
  const before = readFileSync(one.path, 'utf8');
  const id = addProject(one.path, undefined, registry);
  assert.equal(renameProject(one.path, '  Mi   tienda ', registry), 'Mi tienda');
  let [p] = loadProjects(null, () => [], registry);
  assert.deepEqual([p.id, p.name], [id, 'Mi tienda'], 'el id no cambia');
  assert.equal(readFileSync(one.path, 'utf8'), before, 'su foreman.json sigue igual');
  assert.equal(renameProject(one.path, '', registry), one.config.name, 'vacío: vuelve al de su foreman.json');
  [p] = loadProjects(null, () => [], registry);
  assert.deepEqual([p.id, p.name], [id, one.config.name]);
  assert.equal(renameProject(join(one.dir, 'otro.json'), 'X', registry), null, 'uno que no está registrado');
});

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

test('chat: lo que escribe un Foreman viejo en una base ya migrada vuelve a su conversación, con sus formularios', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { bus, config } = setup();
  config.planners = ['a'];
  const c = bus.startChat({ agent: 'a', body: 'Hola' });
  bus.close();
  // The old Foreman goes on writing its thread, without conversations; its MCP server, newer,
  // leaves the form under the message it answers.
  const raw = new DatabaseSync(config.db);
  const add = raw.prepare('INSERT INTO chat (agent, author, body, created_at) VALUES (?, ?, ?, ?)');
  // After the conversation it started (not fixed dates: the order is by time).
  const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  const asked = Number(add.run('a', 'human', 'Dame el formulario', at(1)).lastInsertRowid);
  add.run('a', 'a', 'Aquí lo tienes', at(2));
  add.run('a', 'system', 'Conversación nueva', at(30));
  add.run('a', 'human', 'Otra cosa', at(31));
  raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?), (?, ?)').run(`chatForm:${asked}`, JSON.stringify({ title: 'Alta', fields: [{ id: 'x', label: 'X', type: 'text' }] }), 'chatSession:a', 'sess-nueva');
  raw.close();

  const again = new Bus(config);
  const [newer, first] = again.chatConversations('a');
  assert.equal(first.id, c.id);
  assert.deepEqual(again.chat(c.id).map((m) => [m.body, m.form?.title ?? null]), [['Hola', null], ['Dame el formulario', null], ['Aquí lo tienes', 'Alta']]);
  assert.deepEqual(again.chat(newer.id).map((m) => m.body), ['Otra cosa'], 'tras su «Conversación nueva», otra');
  assert.equal(again.chatSession(newer.id), 'sess-nueva');
  assert.equal(again.takeChatForm(asked), null, 'el formulario ya está en su respuesta');
});

test('reinicio: un ticket cortado sigue solo en su sesión; un deploy, uno sin sesión o uno cortado dos veces, a la persona', () => {
  const { bus } = setup({}, ['a', 'deploy', 'docs']);
  // Cut mid-run: its session was noted as soon as Claude Code said it.
  const t = ticket(bus, { from: 'human', to: 'a', title: 'Largo' });
  const r1 = bus.startRun(t.id).run;
  bus.noteRunSession(r1.id, 'sess-largo');
  // Never got to say its session.
  const bare = ticket(bus, { from: 'human', to: 'a', title: 'Sin sesión' });
  bus.startRun(bare.id);
  // A deploy.
  const done = ticket(bus, { from: 'human', to: 'a', title: 'Algo' });
  bus.startRun(done.id);
  bus.complete({ agent: 'a', ticketId: done.id, summary: 'Hecho', docs: 'ninguno' });
  const d = bus.createDeploy({ target: 'hosting' });
  const rd = bus.startRun(d.id).run;
  bus.noteRunSession(rd.id, 'sess-deploy');

  bus.recoverOrphanRuns();
  let w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.wake, w.awaiting, w.sessionId], ['doing', true, null, 'sess-largo'], 'sigue, en su sesión');
  assert.match(bus.messages(t.id).at(-1)!.body, /Foreman se reinició en mitad de tu ejecución/);
  assert.equal(bus.runs(t.id, 1)[0].status, 'cancelled');
  assert.deepEqual([bus.ticket(bare.id).status, bus.ticket(bare.id).awaiting], ['waiting', 'human'], 'sin sesión que retomar');
  assert.deepEqual([bus.ticket(d.id).status, bus.ticket(d.id).awaiting], ['waiting', 'human'], 'un deploy no se retoma solo');

  // Cut again in the run that resumed it: now it goes to the person.
  const r2 = bus.startRun(t.id).run;
  bus.noteRunSession(r2.id, 'sess-largo');
  bus.recoverOrphanRuns();
  w = bus.ticket(t.id);
  assert.deepEqual([w.status, w.awaiting], ['waiting', 'human']);
  assert.match(bus.messages(t.id).at(-1)!.body, /otra vez/);
});

test('reinicio: una respuesta del Chat cortada se vuelve a pedir; una ya respondida, no', () => {
  const { bus, config } = setup();
  config.planners = ['a'];
  const cut = bus.startChat({ agent: 'a', body: 'Hazme un resumen' });
  bus.markChatSeen(cut.id, bus.chat(cut.id)[0].id); // given to the agent, then Foreman stopped
  const fine = bus.startChat({ agent: 'a', body: 'Hola' });
  bus.markChatSeen(fine.id, bus.chat(fine.id)[0].id);
  bus.addChat({ conversationId: fine.id, author: 'a', body: 'Hola' });
  assert.deepEqual(bus.chatPending('a'), []);
  assert.equal(bus.chatReopenInterrupted('a'), 1);
  assert.deepEqual(bus.chatPending('a'), [cut.id]);
});

test('chat: se entera de cómo acaban sus tickets (una nota que no lo despierta) y los avisos que pone lo despiertan', async () => {
  const { bus, config, path, dir } = setup();
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), planners: ['a'] }));
  config.planners = ['a'];
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const chat = new Chat(bus, config, mcp, () => {});
  const replies = (id: number) => bus.chat(id).filter((m) => m.author === 'a');
  try {
    const one = chat.start('abre un ticket a b').id;
    await until(() => replies(one).length === 1 && !chat.running().length);
    const [opened] = bus.tickets({ owner: 'b' });
    // A second ticket from this conversation, still open: closing the first is only a note.
    const still = bus.createTicket({ from: 'a', to: 'b', title: 'Sigue abierto', why: 'x', doneWhen: ['Hecho'] });
    bus.db.prepare('UPDATE tickets SET chat_conversation_id = ? WHERE id = ?').run(one, still.id);
    // Another ticket, not opened from here, that the Chat chooses to watch, with the one it opened.
    const other = bus.createTicket({ from: 'a', to: 'b', title: 'Otro', why: 'x', doneWhen: ['Hecho'] });
    const asked = bus.chat(one).at(-1)!.id;
    const watchTool = (name: string) => tools(bus, { agent: 'a', chatMessageId: asked }).find((t) => t.name === name)!;
    assert.ok(!tools(bus, { agent: 'a' }).some((t) => t.name === 'watch_tickets'), 'solo en el chat');
    const said = await watchTool('watch_tickets').call!({ ticket_ids: [opened.id, other.id], then: 'Revisa los dos y cuéntaselo' });
    assert.match(said, /Aviso 1 puesto: te despertaré aquí cuando se cierren #\d+, #\d+/);
    assert.deepEqual(bus.chatWatches(one).map((w) => w.tickets), [[opened.id, other.id]]);
    // The first closes: the watch waits for the other, and the Chat isn't woken by the note.
    bus.complete({ agent: 'b', ticketId: opened.id, summary: 'Hecho el primero' });
    const notes = () => bus.chat(one).filter((m) => m.author === 'foreman');
    assert.deepEqual(notes().map((m) => m.via), ['note']);
    assert.match(notes()[0].body, new RegExp(`^#${opened.id} «Desde el chat» \\(b\\): terminado\\. Hecho el primero`));
    assert.deepEqual(bus.chatPending('a'), [], 'una nota no lo despierta');
    chat.pumpPending();
    assert.equal(chat.running().length, 0);
    // The second closes: the watch fires and wakes it, with both results and what it said it'd do.
    bus.complete({ agent: 'b', ticketId: other.id, summary: 'Hecho el segundo' });
    assert.deepEqual(notes().map((m) => m.via), ['note', 'watch'], 'el ticket que no abrió aquí no deja nota; el aviso, sí');
    assert.match(notes()[1].body, /Hecho el primero[\s\S]*Hecho el segundo[\s\S]*Dijiste que entonces harías esto: Revisa los dos y cuéntaselo$/);
    assert.deepEqual(bus.chatWatches(one), [], 'cumplido');
    chat.pumpPending();
    await until(() => replies(one).length === 2 && !chat.running().length);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.match(calls.at(-1).prompt, /^\(Aviso del tablero, no es de la persona\) #\d+ «Desde el chat»[\s\S]*\n\n\(Aviso del tablero, no es de la persona\) Se han cerrado/, 'la nota va con el aviso');
    // Watching something closed, or too much, says so; a watch can be taken off.
    await assert.rejects(async () => watchTool('watch_tickets').call!({ ticket_ids: [opened.id], then: 'x' }), /ya está cerrado/);
    const third = bus.createTicket({ from: 'a', to: 'b', title: 'Tercero', why: 'x', doneWhen: ['Hecho'] });
    await watchTool('watch_tickets').call!({ ticket_ids: [third.id], mode: 'any', then: 'Sigue' });
    assert.match(await watchTool('unwatch_tickets').call!({ watch_id: 2 }), /Aviso 2 quitado/);
    bus.closeTicket({ ticketId: third.id });
    assert.equal(notes().length, 2, 'quitado: no avisa');
    // The last ticket the conversation had open closes: it wakes the Chat, though it put no watch.
    bus.complete({ agent: 'b', ticketId: still.id, summary: 'Hecho el último' });
    assert.deepEqual(notes().map((m) => m.via), ['note', 'watch', 'closed']);
    assert.deepEqual(bus.chatPending('a'), [one], 'el último abierto lo despierta');
    chat.pumpPending();
    await until(() => replies(one).length === 3 && !chat.running().length);
    const last = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
    assert.match(last.prompt, /Se ha cerrado el último ticket que quedaba abierto de esta conversación: #\d+ «Sigue abierto» \(b\): terminado\.[\s\S]*Hecho el último/);
  } finally {
    chat.stop();
  }
});

test('el pulso del panel: pasos por minuto, lo último de cada ejecución y los carriles', () => {
  const { bus } = setup();
  const t1 = ticket(bus, { from: 'human', to: 'a', title: 'Uno' });
  const t2 = ticket(bus, { from: 'human', to: 'b', title: 'Dos' });
  const r1 = bus.startRun(t1.id).run;
  const r2 = bus.startRun(t2.id).run;
  bus.addRunEvent(r1.id, 'info', 'Sesión iniciada');
  bus.addRunEvent(r1.id, 'tool', '$ ls');
  bus.addRunEvent(r1.id, 'text', 'Miro los ficheros');
  bus.addRunEvent(r2.id, 'tool', 'Lee src/a.ts');
  bus.addRunEvent(r2.id, 'tool_error', 'No existe');
  bus.finishRun(r2.id, { status: 'error', error: 'falló' });

  const live = bus.live();
  // «info» lines are not steps.
  assert.equal(live.today, 4);
  assert.deepEqual(live.steps.map((s) => s.summary), ['No existe', 'Lee src/a.ts', 'Miro los ficheros', '$ ls']);
  assert.equal(live.steps[0].agent, 'b');
  assert.equal(live.steps[0].ticketId, t2.id);
  assert.equal(live.minutes, 30);
  assert.equal(live.perMinute.a.length, 30);
  assert.equal(live.perMinute.a.at(-1), 2);
  assert.equal(live.perMinute.b.at(-1), 2);
  // The step each open run is on; the closed one has none.
  assert.equal(live.current[t1.id]?.summary, 'Miro los ficheros');
  assert.equal(live.current[t2.id], undefined);
  // Both runs on the lanes, with their ticket's title.
  assert.deepEqual(
    live.runs.map((r) => [r.agent, r.title, r.endedAt === null]),
    [
      ['a', 'Uno', true],
      ['b', 'Dos', false],
    ],
  );
});

test('pulso: los pasos de fuera de los tickets y los tokens de todos salen en directo', () => {
  const { bus } = setup();
  const { UsageMeter } = usage;
  const advisor = new UsageMeter();
  bus.tapMeter(advisor, { source: 'advisor', agent: 'negocio', where: 'Consejero', href: '#/advisor/negocio/c/3', steps: true }, (name) => `usa ${name}`);
  const msg = (id: string, usage: object, content: object[] = []) => ({ type: 'assistant', message: { id, model: 'claude-x', usage, content } });
  advisor.feed(msg('m1', { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 99999 }, [{ type: 'tool_use', name: 'WebSearch', input: {} }]));
  // The same message again (another block), with more output: only the difference counts.
  advisor.feed(msg('m1', { input_tokens: 100, output_tokens: 40, cache_creation_input_tokens: 60 }, [{ type: 'tool_use', name: 'StructuredOutput', input: {} }]));
  const ticketRun = new UsageMeter();
  bus.tapMeter(ticketRun, { source: 'ticket', agent: 'a', where: '#1', steps: false }, (name) => name);
  ticketRun.feed(msg('m2', { input_tokens: 5, output_tokens: 5 }, [{ type: 'tool_use', name: 'Read', input: {} }]));
  const live = bus.live();
  assert.equal(live.tokensPerMinute.reduce((a, b) => a + b, 0), 100 + 40 + 60 + 10, 'sin lo que relee de la caché');
  assert.deepEqual(live.steps.map((s) => [s.agent, s.summary, s.ticketId, s.where, s.href]), [['negocio', 'usa WebSearch', 0, 'Consejero', '#/advisor/negocio/c/3']], 'el paso del ticket ya está en run_events');
  assert.equal(live.perMinute.negocio.at(-1), 1);
  assert.deepEqual(Object.values(live.current).map((s) => s.agent), ['negocio'], 'está trabajando');
  assert.equal(live.today, 1);
});

test('cuota del plan: un proyecto parado toma la cifra más reciente de otro, nunca una más vieja', () => {
  const a = setup().bus;
  const b = setup().bus;
  a.setQuota({ unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 2_000_000_000 } } });
  const old = a.quota()!;
  b.setQuota({ unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 2_000_000_000 } } });
  const fresh = { ...b.quota()!, at: new Date(Date.parse(old.at) + 1000).toISOString() };
  assert.equal(a.adoptQuota(fresh), true);
  assert.equal(a.quota()!.fiveHour!.utilization, 0.4);
  assert.equal(a.adoptQuota(old), false, 'una más vieja no pisa la que tiene');
  assert.equal(a.quota()!.fiveHour!.utilization, 0.4);
});
