import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { forkClaude } from '../src/dispatcher.ts';
import { ticketText } from '../src/format.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-spec-'));
  const path = join(dir, 'foreman.json');
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: fake, planners: ['lead'], agents: ['lead', 'web', 'menu'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  return { dir, bus: new Bus(loadConfig(path)) };
}
const tool = (bus: Bus, agent: string, ticketId: number, name: string) => tools(bus, { agent, ticketId }).find((t) => t.name === name)!;

test('especificaciones: el menú espera solo la especificación de la página, y empieza en cuanto se publica', () => {
  const { bus } = setup();
  const page = ticket(bus, { from: 'lead', to: 'web', title: 'Crear la página Configuración' });
  const menu = ticket(bus, { from: 'lead', to: 'menu', title: 'Poner Configuración en el menú', needsSpec: [page.id] });
  assert.deepEqual(bus.ticket(menu.id).specWait, [page.id]);
  assert.ok(!bus.runnable().some((t) => t.id === menu.id), 'no empieza todavía');
  assert.ok(bus.runnable().some((t) => t.id === page.id));
  assert.match(ticketText(bus, bus.ticket(page.id)), /#2 espera tu especificación para empezar: publícala con publish_spec antes de nada/);

  // Published mid-run, at once: the menu goes now, while the page keeps working.
  assert.match(tool(bus, 'web', page.id, 'publish_spec').call({ text: 'Ruta /configuracion, título «Configuración», para todos.' }), /versión 1\): la tienen #2/);
  const m = bus.ticket(menu.id);
  assert.deepEqual(m.specWait, []);
  assert.ok(bus.runnable().some((t) => t.id === menu.id), 'ya puede empezar');
  assert.match(bus.messages(menu.id).at(-1)!.body, /Especificación de #1 «Crear la página Configuración» \(web, versión 1\):\n\nRuta \/configuracion/);
  assert.deepEqual(bus.ticket(page.id).contract!.readers, [menu.id]);

  // A ticket opened once it's published gets it straight away.
  const footer = ticket(bus, { from: 'lead', to: 'menu', title: 'Enlace en el pie', needsSpec: [page.id] });
  assert.deepEqual(bus.ticket(footer.id).specWait, []);
  assert.match(bus.messages(footer.id).at(-1)!.body, /Ruta \/configuracion/);

  // Changed: whoever relied on it is told, and woken if it's in doing.
  (bus as any).update(menu.id, { status: 'doing', wake: 0, awaiting: 'children' });
  tool(bus, 'web', page.id, 'publish_spec').call({ text: 'Ruta /ajustes, título «Configuración».' });
  assert.match(bus.messages(menu.id).at(-1)!.body, /#1 ha cambiado su especificación\. Revisa si afecta[\s\S]*versión 2[\s\S]*\/ajustes/);
  assert.match(bus.messages(footer.id).at(-1)!.body, /ha cambiado su especificación/);
});

test('especificaciones: preguntar a otro ticket, contestar (el agente o una copia) y seguir', () => {
  const { bus } = setup();
  const page = ticket(bus, { from: 'lead', to: 'web', title: 'Crear la página Configuración' });
  const menu = ticket(bus, { from: 'lead', to: 'menu', title: 'Poner Configuración en el menú' });
  (bus as any).update(menu.id, { status: 'doing' });
  assert.throws(() => tool(bus, 'menu', menu.id, 'ask_spec').call({ ticket: menu.id, questions: 'x' }), /a ti mismo/);
  assert.match(tool(bus, 'menu', menu.id, 'ask_spec').call({ ticket: page.id, questions: '¿Qué ruta? ¿Quién la ve?' }), /Preguntado a #1 \(P1\)/);
  let m = bus.ticket(menu.id);
  assert.deepEqual([m.status, m.awaiting, m.wake], ['doing', 'spec', false]);
  assert.match(ticketText(bus, bus.ticket(page.id)), /Preguntas sin contestar sobre tu ticket[\s\S]*P1, de #2: ¿Qué ruta\? ¿Quién la ve\?/);
  // No conversation to copy yet: it's the agent's, on its turn.
  assert.deepEqual(bus.specWork(), []);
  assert.throws(() => tool(bus, 'menu', menu.id, 'answer_spec').call({ question_id: 1, answer: 'x' }), /es de «web», no tuyo/);
  assert.match(tool(bus, 'web', page.id, 'answer_spec').call({ question_id: 1, answer: '/configuracion, para todos.' }), /#2 ya la tiene/);
  m = bus.ticket(menu.id);
  assert.deepEqual([m.awaiting, m.wake], [null, true], 'despierta con la respuesta');
  assert.match(bus.messages(menu.id).at(-1)!.body, /Respuesta de #1 «Crear la página Configuración» \(P1\):\n\n\/configuracion, para todos\./);
  const c = bus.ticket(page.id).contract!;
  assert.match(c.text, /### Respuesta a #2 \(P1\)\n\n> ¿Qué ruta\? ¿Quién la ve\?\n\n\/configuracion, para todos\./);
  assert.deepEqual(c.readers, [menu.id]);

  // With a conversation: a copy answers (serve does it); the agent is told on its next turn.
  (bus as any).update(page.id, { status: 'doing', session_id: 'sesion-web' });
  (bus as any).update(menu.id, { wake: 0 });
  tool(bus, 'menu', menu.id, 'ask_spec').call({ ticket: page.id, questions: '¿Icono?' });
  const work = bus.specWork();
  assert.deepEqual(work.map((w) => [w.kind, w.ticket.id, w.question?.id]), [['answer', page.id, 2]]);
  bus.answerSpec({ questionId: 2, answer: 'El engranaje.', by: 'fork' });
  assert.match(bus.messages(page.id).at(-1)!.body, /una copia de tu conversación ha contestado en tu nombre a #2 \(P2\)[\s\S]*El engranaje\.[\s\S]*respétalo/);
  assert.equal(bus.specQuestion(2)!.answeredBy, 'fork');
  assert.equal(bus.ticket(menu.id).wake, true);
  assert.throws(() => bus.answerSpec({ questionId: 2, answer: 'otra', by: 'fork' }), /ya está contestada/);
});

test('especificaciones: una copia publica la que falta; si el ticket se cierra sin ella, los que esperaban siguen', async () => {
  const { bus } = setup();
  const page = ticket(bus, { from: 'lead', to: 'web', title: 'Crear la página Configuración' });
  (bus as any).update(page.id, { status: 'doing', session_id: 'sesion-web' });
  const menu = ticket(bus, { from: 'lead', to: 'menu', title: 'Poner Configuración en el menú', needsSpec: [page.id] });
  assert.deepEqual(bus.specWork().map((w) => [w.kind, w.ticket.id]), [['spec', page.id]]);
  bus.publishSpec({ agent: 'web', ticketId: page.id, text: 'Ruta /configuracion.', by: 'fork' });
  assert.match(bus.messages(page.id).at(-1)!.body, /una copia de tu conversación ha publicado tu especificación, porque #2 «Poner Configuración en el menú» la esperaba/);
  assert.deepEqual(bus.ticket(menu.id).specWait, []);
  assert.deepEqual(bus.specWork(), []);

  // Another waits on a ticket that closes without a specification, and a question to it is dropped.
  const other = ticket(bus, { from: 'lead', to: 'web', title: 'Otra cosa' });
  const waiter = ticket(bus, { from: 'lead', to: 'menu', title: 'Depende de otra cosa', needsSpec: [other.id] });
  const asker = ticket(bus, { from: 'lead', to: 'menu', title: 'Pregunta a otra cosa' });
  (bus as any).update(asker.id, { status: 'doing' });
  bus.askSpec({ agent: 'menu', ticketId: asker.id, target: other.id, questions: '¿Cómo?' });
  bus.closeTicket({ ticketId: other.id, body: 'Ya no hace falta.' });
  assert.deepEqual(bus.ticket(waiter.id).specWait, []);
  assert.match(bus.messages(waiter.id).at(-1)!.body, /se ha cerrado sin publicar su especificación/);
  assert.equal(bus.specQuestions({ from: asker.id })[0].status, 'dropped');
  assert.equal(bus.ticket(asker.id).wake, true);
});

test('especificaciones: la copia de la conversación solo lee y contesta', async () => {
  const { dir, bus } = setup();
  const log = join(dir, 'fork.log');
  process.env.FAKE_FORK_LOG = log;
  const page = ticket(bus, { from: 'lead', to: 'web', title: 'Crear la página Configuración' });
  const agent = bus.config.agents.find((a) => a.id === 'web')!;
  const out = await forkClaude(bus, bus.config, { agent, ticketId: page.id, sessionId: 'sesion-web', prompt: '¿Qué ruta?', purpose: 'prueba' });
  delete process.env.FAKE_FORK_LOG;
  assert.equal(out, `La ruta es /configuracion (copia de #${page.id}).`);
  const call = JSON.parse(readFileSync(log, 'utf8').trim());
  const after = (flag: string) => call.args[call.args.indexOf(flag) + 1];
  assert.equal(after('--resume'), 'sesion-web');
  assert.ok(call.args.includes('--fork-session'), 'una copia: la conversación original sigue intacta');
  assert.deepEqual(call.args.slice(call.args.indexOf('--tools') + 1, call.args.indexOf('--tools') + 4), ['Read', 'Glob', 'Grep']);
  assert.ok(!call.args.includes('--mcp-config'), 'sin las herramientas de Foreman');
});

test('especificaciones: las herramientas solo salen con un serve que sabe trabajar en paralelo', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'lead', to: 'web' });
  const names = (specs?: boolean) => tools(bus, { agent: 'web', ticketId: t.id, specs }).map((x) => x.name);
  const params = (specs?: boolean) => Object.keys((tools(bus, { agent: 'web', ticketId: t.id, specs }).find((x) => x.name === 'create_ticket')!.inputSchema as any).properties);
  for (const n of ['publish_spec', 'ask_spec', 'answer_spec']) {
    assert.ok(names().includes(n));
    assert.ok(!names(false).includes(n), `${n} no sale con un serve de antes`);
  }
  assert.ok(params().includes('needs_spec'));
  assert.ok(!params(false).includes('needs_spec'));
});

test('especificaciones: la persona cambia cómo espera un ticket, desde el panel', () => {
  const { bus } = setup();
  const page = ticket(bus, { from: 'lead', to: 'web', title: 'Crear la página Configuración' });
  const menu = ticket(bus, { from: 'human', to: 'menu', title: 'Poner Configuración en el menú', after: [page.id] });
  assert.deepEqual([bus.ticket(menu.id).waitFor, bus.ticket(menu.id).specWait], [[page.id], []]);
  // Until it closes → only its specification: still waits (none yet), and #1 is asked for it.
  let m = bus.changeWait({ ticketId: menu.id, target: page.id, mode: 'spec' });
  assert.deepEqual([m.waitFor, m.specWait], [[], [page.id]]);
  assert.match(bus.messages(page.id).at(-1)!.body, /#2 «Poner Configuración en el menú» \(menu\) trabaja en paralelo contigo y necesita tu especificación/);
  assert.ok(!bus.runnable().some((t) => t.id === menu.id));
  // And back.
  m = bus.changeWait({ ticketId: menu.id, target: page.id, mode: 'close' });
  assert.deepEqual([m.waitFor, m.specWait], [[page.id], []]);
  assert.throws(() => bus.changeWait({ ticketId: menu.id, target: 99, mode: 'spec' }), /no espera a #99/);
  // With the specification already published, switching lets it start at once.
  bus.publishSpec({ agent: 'web', ticketId: page.id, text: 'Ruta /configuracion.' });
  m = bus.changeWait({ ticketId: menu.id, target: page.id, mode: 'spec' });
  assert.deepEqual([m.waitFor, m.specWait], [[], []]);
  assert.ok(bus.runnable().some((t) => t.id === menu.id), 'ya puede empezar');
  assert.ok(bus.messages(menu.id).some((x) => /Especificación de #1[\s\S]*Ruta \/configuracion/.test(x.body)));
  assert.match(bus.messages(menu.id).at(-1)!.body, /le basta con su especificación, que ya tiene/);
  // A new ticket from the panel can wait both ways.
  const other = ticket(bus, { from: 'lead', to: 'web', title: 'Otra' });
  const both = ticket(bus, { from: 'human', to: 'menu', title: 'Las dos esperas', after: [other.id], needsSpec: [page.id] });
  assert.deepEqual([bus.ticket(both.id).waitFor, bus.ticket(both.id).specWait], [[other.id], []]);
});
