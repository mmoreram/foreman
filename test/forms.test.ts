import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { checkAnswers, formatAnswers, normalizeForm } from '../src/forms.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-forms-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  return { bus: new Bus(loadConfig(path)), path, db: join(dir, 'bus.db') };
}

const ALTA = {
  title: 'Alta de la tienda',
  fields: [
    { id: 'tienda', label: 'Nombre de la tienda', type: 'text' },
    { id: 'pais', label: 'País', type: 'select', options: ['España', 'Portugal', 'Francia'], default: 'España' },
    { id: 'estancias', label: 'Estancias', type: 'multiselect', options: ['salón', 'dormitorio', 'cocina'], required: false },
    { id: 'productos', label: 'Productos a importar', type: 'number', help: 'Aproximado' },
    { id: 'desde', label: 'Desde', type: 'date', required: false },
    { id: 'fotos', label: 'Importar fotos', type: 'boolean' },
  ],
};

test('formularios: lo que manda el agente se comprueba, y nunca piden secretos', () => {
  const f = normalizeForm(ALTA);
  assert.equal(f.submit, 'Enviar');
  assert.deepEqual(f.fields.map((x) => [x.id, x.required]), [['tienda', true], ['pais', true], ['estancias', false], ['productos', true], ['desde', false], ['fotos', false]]);
  assert.equal(f.fields[1].default, 'España');
  assert.throws(() => normalizeForm({ fields: [] }), /al menos un campo/);
  assert.throws(() => normalizeForm({ fields: [{ id: 'Mal Id', label: 'x', type: 'text' }] }), /«id» en minúsculas/);
  assert.throws(() => normalizeForm({ fields: [{ id: 'a', label: 'x', type: 'color' }] }), /«type» tiene que ser/);
  assert.throws(() => normalizeForm({ fields: [{ id: 'a', label: 'x', type: 'select', options: ['uno'] }] }), /al menos dos opciones/);
  assert.throws(() => normalizeForm({ fields: [{ id: 'a', label: 'A' , type: 'text' }, { id: 'a', label: 'B', type: 'text' }] }), /repetido/);
  for (const label of ['Contraseña de Firebase', 'API key de Resend', 'Token de GitHub', 'Número de tarjeta'])
    assert.throws(() => normalizeForm({ fields: [{ id: 'x', label, type: 'text' }] }), /no piden secretos/, label);
});

test('formularios: las respuestas se comprueban y le llegan al agente campo a campo', () => {
  const f = normalizeForm(ALTA);
  assert.throws(() => checkAnswers(f, { pais: 'España', productos: 10 }), /«Nombre de la tienda» es obligatorio/);
  assert.throws(() => checkAnswers(f, { tienda: 'IKEA', pais: 'Italia', productos: 1 }), /no es una de las opciones/);
  assert.throws(() => checkAnswers(f, { tienda: 'IKEA', pais: 'España', productos: 'muchos' }), /número/);
  assert.throws(() => checkAnswers(f, { tienda: 'IKEA', pais: 'España', productos: 1, desde: '3/2/2026' }), /fecha/);
  const a = checkAnswers(f, { tienda: ' IKEA ', pais: 'España', estancias: ['salón', 'cocina'], productos: '3412,5', desde: '', fotos: true });
  assert.deepEqual(a, { tienda: 'IKEA', pais: 'España', estancias: ['salón', 'cocina'], productos: 3412.5, desde: null, fotos: true });
  const text = formatAnswers(f, a, 'Empieza por el salón');
  assert.match(text, /^Respuestas al formulario «Alta de la tienda»:/);
  assert.match(text, /- \*\*Estancias\*\* \(`estancias`\): salón, cocina/);
  assert.match(text, /- \*\*Desde\*\* \(`desde`\): —/);
  assert.match(text, /- \*\*Importar fotos\*\* \(`fotos`\): Sí/);
  assert.match(text, /```json\n\{"tienda":"IKEA",.*\}\n```\n\nEmpieza por el salón$/);
});

test('formularios: en un ticket, la pregunta lleva el formulario y la respuesta lo rellena', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'dev', title: 'Importar otra tienda' });
  const run = bus.startRun(t.id).run;
  const ask = tools(bus, { agent: 'dev', ticketId: t.id }).find((x) => x.name === 'ask_human')!;
  assert.ok((ask.inputSchema as any).properties.form, 'ask_human ofrece form');
  assert.throws(() => ask.call({ question: '¿Qué tienda?', form: { fields: [{ id: 'pw', label: 'Contraseña', type: 'text' }] } }), /no piden secretos/);
  ask.call({ question: 'Necesito los datos de la tienda', form: ALTA, options: ['Ignorado'] });
  bus.finishRun(run.id, { status: 'ok' });
  // Before it reaches the person, the planner writes her instructions.
  bus.passToHuman({ agent: 'lead', ticketId: t.id, instructions: '**Qué necesito de ti:** responde a dev en este ticket.' });
  const q = bus.messages(t.id).find((m) => m.kind === 'question')!;
  assert.equal(q.form?.fields.length, 6);
  assert.equal(q.options, null, 'con formulario no hay botones');

  assert.throws(() => bus.answer({ ticketId: t.id, body: '', form: { pais: 'España' } }), /obligatorio/);
  assert.equal(bus.ticket(t.id).status, 'waiting');
  bus.answer({ ticketId: t.id, body: 'Gracias', form: { tienda: 'Maisons du Monde', pais: 'Francia', productos: 800 } });
  const a = bus.messages(t.id).at(-1)!;
  assert.equal(a.kind, 'answer');
  assert.deepEqual(a.answers, { tienda: 'Maisons du Monde', pais: 'Francia', estancias: null, productos: 800, desde: null, fotos: false });
  assert.match(a.body, /Maisons du Monde/);
  assert.notEqual(bus.ticket(t.id).status, 'waiting', 'sigue: backlog o doing según tenga sesión');

  // A question without a form takes text, as always.
  const t2 = ticket(bus, { from: 'human', to: 'dev', title: 'Otra' });
  bus.startRun(t2.id);
  bus.askHuman({ agent: 'dev', ticketId: t2.id, question: '¿Seguro?' });
  bus.passToHuman({ agent: 'lead', ticketId: t2.id, instructions: '**Qué necesito de ti:** confirma a dev que siga.' });
  assert.throws(() => bus.answer({ ticketId: t2.id, body: '', form: {} }), /no espera un formulario/);
  bus.answer({ ticketId: t2.id, body: 'Sí' });
});

test('formularios: una tarea con formulario se cierra rellenándolo', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'dev', title: 'Conectar el CLIP' });
  bus.startRun(t.id);
  const task = bus.createTask({
    agent: 'dev',
    ticketId: t.id,
    title: 'Arranca el servidor CLIP',
    why: 'El índice lo necesita',
    steps: ['Arráncalo'],
    doneWhen: 'Responde en /health',
    giveBack: 'dónde escucha',
    form: { fields: [{ id: 'url', label: 'URL del servidor', type: 'url' }, { id: 'gpu', label: 'Con GPU', type: 'boolean' }] },
  });
  assert.equal(task.form?.fields.length, 2);
  assert.throws(() => bus.resolveTask({ taskId: task.id, outcome: 'done', body: 'listo' }), /faltan las respuestas/);
  assert.throws(() => bus.resolveTask({ taskId: task.id, outcome: 'done', form: { url: 'localhost:8000' } }), /http/);
  const done = bus.resolveTask({ taskId: task.id, outcome: 'done', form: { url: 'http://localhost:8000', gpu: true } });
  assert.deepEqual(done.answers, { url: 'http://localhost:8000', gpu: true });
  assert.match(bus.messages(t.id).at(-1)!.body, /Tarea T1 «Arranca el servidor CLIP» hecha\.\n\nRespuestas al formulario:\n\n- \*\*URL del servidor\*\* \(`url`\): http:\/\/localhost:8000/);
  assert.equal(bus.taskMessages(task.id).at(-1)!.body, 'Hecho.\n\nFormulario enviado.', 'en su hilo, sin el JSON');
  // «No puedo» doesn't need the form.
  const other = bus.createTask({ agent: 'dev', ticketId: t.id, title: 'Otra', why: 'x', steps: ['x'], doneWhen: 'x', form: { fields: [{ id: 'a', label: 'A', type: 'text' }] }, blocking: false });
  assert.equal(bus.resolveTask({ taskId: other.id, outcome: 'cant', body: 'No tengo acceso' }).status, 'cant');
});

test('formularios: el Chat pone uno en su respuesta y lo que envías le llega como mensaje tuyo', () => {
  const { bus } = setup();
  const conv = bus.startChat({ agent: 'lead', body: 'Quiero añadir otra tienda' });
  const msg = bus.chat(conv.id)[0].id;
  const chatTools = tools(bus, { agent: 'lead', chatMessageId: msg });
  assert.ok(chatTools.some((x) => x.name === 'chat_form'));
  assert.ok(!tools(bus, { agent: 'dev', ticketId: 1 }).some((x) => x.name === 'chat_form'), 'solo en el chat');
  assert.ok(!tools(bus, { agent: 'lead', chatMessageId: msg, waits: false }).some((x) => x.name === 'chat_form'), 'ni con un dispatcher viejo');

  assert.equal(bus.takeChatForm(msg), null);
  chatTools.find((x) => x.name === 'chat_form')!.call({ form: ALTA });
  // What chat.ts does when the answer is saved.
  const reply = bus.addChat({ conversationId: conv.id, author: 'lead', body: 'Rellena esto y la doy de alta', form: bus.takeChatForm(msg) });
  assert.equal(bus.takeChatForm(msg), null, 'se usa una vez');
  assert.equal(bus.chat(conv.id).at(-1)!.form?.title, 'Alta de la tienda');

  assert.throws(() => bus.answerChatForm({ messageId: msg, form: {} }), /no tiene formulario/);
  bus.answerChatForm({ messageId: reply, form: { tienda: 'Kave Home', pais: 'España', productos: 50 }, note: 'Sin prisa' });
  const [answered, mine] = bus.chat(conv.id).slice(-2);
  assert.equal(answered.answers?.tienda, 'Kave Home');
  assert.equal(mine.author, 'human');
  assert.match(mine.body, /Kave Home[\s\S]*Sin prisa$/);
  assert.equal(bus.chatUnseen(conv.id).at(-1)!.id, mine.id, 'el Chat lo leerá en su próximo turno');
  assert.throws(() => bus.answerChatForm({ messageId: reply, form: { tienda: 'x', pais: 'España', productos: 1 } }), /ya enviaste/);
});

test('formularios: una base de datos de antes gana las columnas sin perder nada', () => {
  const { bus, path, db } = setup();
  const t = ticket(bus, { from: 'human', to: 'dev', title: 'x' });
  bus.startRun(t.id);
  bus.createTask({ agent: 'dev', ticketId: t.id, title: 'Vieja', why: 'x', steps: ['x'], doneWhen: 'x' });
  bus.startChat({ agent: 'lead', body: 'Hola' });
  bus.close();
  const raw = new DatabaseSync(db);
  raw.exec('ALTER TABLE human_tasks DROP COLUMN answers; ALTER TABLE chat DROP COLUMN form; ALTER TABLE chat DROP COLUMN answers');
  // A task saved before forms has no «form» in its spec.
  const spec = JSON.parse(String(raw.prepare('SELECT spec FROM human_tasks').get()!.spec));
  delete spec.form;
  raw.prepare('UPDATE human_tasks SET spec = ?').run(JSON.stringify(spec));
  raw.close();
  const again = new Bus(loadConfig(path));
  assert.equal(again.task(1).title, 'Vieja');
  assert.equal(again.task(1).form, null);
  assert.equal(again.chat(again.chatConversations('lead')[0].id)[0].form, null);
});
