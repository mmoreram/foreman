import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus, SUPERVISOR } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { parseVerdict, Supervisor, verdictPrompt } from '../src/supervisor.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-supervisor-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', limits: { maxRunsPerTicket: 5 }, agents: ['a', 'b'].map((id) => ({ id, name: id.toUpperCase(), description: `agente ${id}`, prompt: 'x' })) }));
  const bus = new Bus(loadConfig(path));
  const make = (title: string, to = 'a') => bus.createTicket({ from: 'human', to, title, why: 'x', doneWhen: ['y'] });
  const set = (id: number, fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    bus.db.prepare(`UPDATE tickets SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...(keys.map((k) => fields[k]) as any[]), id);
  };
  const old = new Date(Date.now() - 3600_000).toISOString();
  // A message as if it had been written an hour ago.
  const ask = (id: number, author: string, kind: string, body: string, options?: string[], meta?: object) =>
    Number(
      bus.db
        .prepare('INSERT INTO messages (ticket_id, author, kind, body, options, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, author, kind, body, options ? JSON.stringify(options) : null, meta ? JSON.stringify(meta) : null, old).lastInsertRowid,
    );
  return { bus, make, set, old, ask };
}

test('supervisor: suelta lo que espera a tickets cerrados y despierta lo que nadie iba a despertar', () => {
  const { bus, make, set, old } = setup();
  const before = make('Antes');
  const after = make('Después', 'b');
  // Waiting on «Antes», which closed without letting it go (what releaseWaiters should have done).
  set(after.id, { wait_for: JSON.stringify([before.id, 999]) });
  set(before.id, { status: 'done', outcome: 'done' });
  const parent = make('Padre');
  const child = make('Hijo', 'b');
  set(child.id, { parent_id: parent.id, status: 'done', outcome: 'done' });
  set(parent.id, { status: 'doing', awaiting: 'children', wake: 0, updated_at: old });
  const lost = make('Olvidado');
  set(lost.id, { status: 'doing', awaiting: null, wake: 0, updated_at: old });
  const fresh = make('Recién parado');
  set(fresh.id, { status: 'doing', awaiting: null, wake: 0 });
  const working = make('Trabajando');
  set(working.id, { status: 'doing', awaiting: null, wake: 0, updated_at: old });

  const done = bus.supervisorTidy(new Set([working.id]));
  assert.deepEqual(done.map((d) => [d.ticketId, d.kind]).sort(), [[after.id, 'release'], [parent.id, 'wake'], [lost.id, 'wake']].sort());
  assert.deepEqual(bus.ticket(after.id).waitFor, []);
  const note = bus.messages(after.id).at(-1)!;
  assert.equal(note.author, SUPERVISOR);
  assert.match(note.body, /está terminado[\s\S]*#999 ya no existe[\s\S]*Ya no espera a nada más/);
  assert.equal(bus.ticket(parent.id).wake, true);
  assert.equal(bus.ticket(lost.id).wake, true);
  assert.equal(bus.ticket(fresh.id).wake, false, 'lo que se ha parado hace un momento, se deja');
  assert.equal(bus.ticket(working.id).wake, false, 'lo que tiene una ejecución, se deja');
  assert.equal(bus.supervisorTidy(new Set([working.id])).length, 0, 'una vez arreglado, nada que hacer');
  assert.ok(bus.supervisorLog().some((l) => l.kind === 'release'));
});

test('supervisor: lo que solo necesita «seguir» lo sigue él, sin quitar el freno de ejecuciones; lo demás es de la persona', async () => {
  const { bus, make, set, ask } = setup();
  // Stopped without closing: «Responde para que siga».
  const stopped = make('Parado');
  set(stopped.id, { status: 'waiting', awaiting: 'human', session_id: 's1', runs_since_human: 3 });
  const q1 = ask(stopped.id, 'system', 'question', 'El agente terminó sin cerrar el ticket ni pedir nada.\n\nResponde para que siga, o cierra el ticket.');
  // A real choice.
  const choice = make('Publicar');
  set(choice.id, { status: 'waiting', awaiting: 'human' });
  ask(choice.id, 'a', 'question', 'Instagram ha dicho «Application request limit reached». ¿Qué hago?', ['Reintentar', 'Reprogramar', 'Descartar']);
  // Never: a machine permission, a form, the runs limit, one asked a moment ago.
  const perm = make('Permiso');
  set(perm.id, { status: 'waiting', awaiting: 'human' });
  ask(perm.id, 'a', 'question', '¿Ejecuto rm?', ['Ejecutar', 'No ejecutar'], { approval: 7 });
  const form = make('Formulario');
  set(form.id, { status: 'waiting', awaiting: 'human' });
  ask(form.id, 'a', 'question', 'Datos', undefined, { form: { title: 'x', submit: 'y', fields: [{ id: 'f', label: 'F', type: 'text' }] } });
  const limit = make('En el límite');
  set(limit.id, { status: 'waiting', awaiting: 'human', runs_since_human: 5 });
  ask(limit.id, 'system', 'question', 'Lleva 5 ejecuciones sin respuesta tuya.');
  const recent = make('Recién preguntado');
  set(recent.id, { status: 'waiting', awaiting: 'human' });
  bus.db.prepare("INSERT INTO messages (ticket_id, author, kind, body, created_at) VALUES (?, 'a', 'question', '¿Sigo?', ?)").run(recent.id, new Date().toISOString());

  assert.deepEqual(bus.supervisorCandidates().map((c) => c.ticket.id), [stopped.id, choice.id]);
  assert.match(verdictPrompt(bus.supervisorCandidates()[1]), /Opciones: «Reintentar», «Reprogramar», «Descartar»/);

  const prompts: string[] = [];
  const sup = new Supervisor(bus, () => new Set(), async (p) => {
    prompts.push(p);
    return p.includes('Instagram') ? '{"continue": true, "reply": "Reintentar mañana", "why": "parece obvio"}' : '{"continue": true, "reply": "Sigue con lo que tenías.", "why": "solo se paró"}';
  });
  const round = (await sup.round())!;
  assert.deepEqual([round.continued, round.left], [1, 1]);
  const t = bus.ticket(stopped.id);
  assert.equal(t.status, 'doing');
  assert.equal(t.wake, true);
  assert.equal(t.runsSinceHuman, 3, 'el freno sigue siendo de la persona');
  assert.deepEqual([bus.messages(stopped.id).at(-1)!.author, bus.messages(stopped.id).at(-1)!.body], [SUPERVISOR, 'Sigue con lo que tenías.']);
  // A reply that isn't one of the options: the person's.
  assert.equal(bus.ticket(choice.id).status, 'waiting');
  // Judged once: not asked again about the same question.
  await sup.round();
  assert.equal(prompts.filter((p) => p.includes('Instagram')).length, 1);
  // It stops again: sent on once more, and then no more (twice per ticket).
  set(stopped.id, { status: 'waiting', awaiting: 'human' });
  ask(stopped.id, 'system', 'question', 'Se ha vuelto a parar.');
  await sup.round();
  assert.equal(bus.ticket(stopped.id).status, 'doing');
  set(stopped.id, { status: 'waiting', awaiting: 'human' });
  ask(stopped.id, 'system', 'question', 'Y otra vez.');
  assert.ok(!bus.supervisorCandidates().some((c) => c.ticket.id === stopped.id), 'dos veces, y la tercera es de la persona');
  // Stale: if the person answered in between, it does nothing.
  assert.equal(bus.supervisorContinue({ ticketId: stopped.id, ref: q1, body: 'x', why: 'y' }), false);
  // Off: no rounds.
  bus.setSupervisor(false);
  assert.equal(await sup.round(), null);
});

test('supervisor: lo que dice Haiku se lee con cuidado', () => {
  assert.deepEqual(parseVerdict('{"continue": true, "reply": "reintentar", "why": "x"}', ['Reintentar', 'Descartar']), { continue: true, reply: 'Reintentar', why: 'x' });
  assert.equal(parseVerdict('{"continue": true, "reply": "Otra cosa"}', ['Reintentar'])!.continue, false);
  assert.equal(parseVerdict('{"continue": false, "why": "decide ella"}', null)!.continue, false);
  assert.equal(parseVerdict('{"continue": true, "reply": ""}', null), null);
  assert.equal(parseVerdict('no sé', null), null);
});

test('supervisor: despierta una conversación del Chat cuyos tickets se cerraron todos sin despertarla', () => {
  const { bus, make, set, old } = setup();
  bus.config.planners = ['a'];
  const conv = bus.startChat({ agent: 'a', body: 'Haz dos cosas' });
  bus.markChatSeen(conv.id, bus.chat(conv.id)[0].id);
  bus.addChat({ conversationId: conv.id, author: 'a', body: 'Abiertos dos tickets' });
  bus.db.prepare("UPDATE chat SET created_at = ? WHERE author = 'a'").run(old);
  const one = make('Uno', 'b');
  const two = make('Dos', 'b');
  for (const t of [one, two]) set(t.id, { chat_conversation_id: conv.id });
  // Both closed and only notes came (as before Foreman woke it on the last one), a while ago.
  const later = new Date(Date.now() - 30 * 60_000).toISOString();
  for (const t of [one, two]) set(t.id, { status: 'done', outcome: 'done', updated_at: later });
  bus.db.prepare("INSERT INTO chat (agent, conversation_id, author, via, body, created_at) VALUES ('a', ?, 'foreman', 'note', 'Dos: terminado', ?)").run(conv.id, later);
  assert.deepEqual(bus.chatPending('a'), []);
  const done = bus.supervisorTidy(new Set());
  assert.deepEqual(done.map((a) => a.kind), ['chat']);
  assert.equal(bus.chat(conv.id).at(-1)!.via, 'closed');
  assert.deepEqual(bus.chatPending('a'), [conv.id], 'lo despierta');
  assert.equal(bus.supervisorTidy(new Set()).length, 0, 'una sola vez');
  // A conversation with a ticket still open, or one already answered after the close, isn't touched.
  const busy = bus.startChat({ agent: 'a', body: 'Otra' });
  const open = make('Abierto', 'b');
  set(open.id, { chat_conversation_id: busy.id, updated_at: old });
  bus.db.prepare("INSERT INTO chat (agent, conversation_id, author, via, body, created_at) VALUES ('a', ?, 'foreman', 'note', 'x', ?)").run(busy.id, later);
  assert.equal(bus.supervisorTidy(new Set()).filter((a) => a.kind === 'chat').length, 0);
});
