import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus, chatWakes, FOREMAN } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { Council, CouncilStore, parseTriage, triagePrompt, type CouncilSeat, type Triage } from '../src/council.ts';
import { tools } from '../src/mcp.ts';

const base = mkdtempSync(join(tmpdir(), 'foreman-council-'));
process.env.FOREMAN_COUNCIL = join(base, 'council.db');

function project(id: string, about: string) {
  const dir = mkdtempSync(join(base, `${id}-`));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: about, prompt: 'x' }] }));
  const config = loadConfig(path);
  const bus = new Bus(config);
  let pokes = 0;
  const seat: CouncilSeat = { id, name: id[0].toUpperCase() + id.slice(1), bus, config, chatAgent: () => 'lead', poke: () => pokes++ };
  return { seat, bus, config, pokes: () => pokes };
}

/** The Chat's last message from the Council, in any conversation. */
function councilNotes(bus: Bus) {
  return bus.chatConversations('lead').flatMap((c) => bus.chat(c.id).filter((m) => m.author === FOREMAN && m.via?.startsWith('council')).map((m) => ({ ...m, title: c.title })));
}

test('consejo: un tema sale con permiso, los que levantan la mano forman un grupo, y el grupo tiene su límite', () => {
  const store = new CouncilStore(join(base, 'solo.db'));
  store.syncProjects([
    { id: 'tienda', name: 'Tienda', about: 'web' },
    { id: 'api', name: 'API', about: 'api' },
    { id: 'blog', name: 'Blog', about: 'blog' },
  ]);
  assert.equal(store.mode(), 'permission');
  assert.throws(() => store.ask({ author: 'nadie', title: 'x', body: 'y' }), /no hay ningún proyecto «nadie»/);
  const t = store.ask({ author: 'tienda', conversation: 7, title: 'Cambio el formato de la API: céntimos', body: 'Paso los precios a céntimos.' });
  assert.equal(t.status, 'pending');
  assert.equal(store.waiting(), 1);
  assert.equal(store.decide(t.id, true).status, 'open');
  assert.throws(() => store.decide(t.id, false), /ya no espera tu permiso/);
  store.startRound(t.id, ['api', 'blog'], []);
  assert.throws(() => store.reply({ topicId: t.id, project: 'api', answer: 'interest' }), /falta «note»/);
  store.reply({ topicId: t.id, project: 'api', answer: 'interest', note: 'Leemos esos precios.' });
  assert.throws(() => store.reply({ topicId: t.id, project: 'api', answer: 'pass' }), /ya contestaste/);
  assert.throws(() => store.reply({ topicId: t.id, project: 'tienda', answer: 'pass' }), /no se le ha preguntado/);
  const g = store.closeRound(t.id)!;
  assert.deepEqual(
    store.topic(t.id).answers.map((a) => [a.project, a.answer]),
    [['api', 'interest'], ['blog', 'silent']],
  );
  assert.equal(store.topic(t.id).status, 'grouped');
  assert.deepEqual(g.members.map((m) => [m.project, m.conversation]), [['tienda', 7], ['api', null]]);
  assert.throws(() => store.say({ groupId: g.id, author: 'blog', body: 'hola' }), /no está en el grupo/);
  for (let i = 0; i < g.budget; i++) store.say({ groupId: g.id, author: i % 2 ? 'api' : 'tienda', body: `mensaje ${i}` });
  assert.equal(store.group(g.id).status, 'held');
  assert.equal(store.waiting(), 1);
  assert.throws(() => store.say({ groupId: g.id, author: 'api', body: 'uno más' }), /límite de mensajes/);
  store.say({ groupId: g.id, author: 'human', body: 'La persona siempre puede.' });
  assert.equal(store.extend(g.id).status, 'open');
  // «Con permiso», only the person brings someone in.
  assert.throws(() => store.invite({ groupId: g.id, by: 'api', project: 'blog', why: 'También pinta precios.' }), /solo la persona invita/);
  store.setMode('free');
  store.invite({ groupId: g.id, by: 'api', project: 'blog', why: 'También pinta precios.' });
  assert.throws(() => store.invite({ groupId: g.id, by: 'api', project: 'blog', why: 'otra vez' }), /ya está en el grupo/);
  store.setMode('permission');
  store.leave({ groupId: g.id, project: 'blog' });
  assert.throws(() => store.closeGroup({ groupId: g.id, by: 'api' }), /falta el acta/);
  const closed = store.closeGroup({ groupId: g.id, by: 'api', minutes: 'Céntimos desde el lunes. Tienda: migrar. API: versión 2.' });
  assert.equal(closed.status, 'closed');
  const doc = store.minutesDocument(g.id);
  assert.match(doc.name, /^consejo-g\d+-cambio-el-formato-de-la-api-centimos\.md$/);
  assert.match(doc.text, /## Acta\n\nCéntimos desde el lunes/);
  // Alone in the Council, nobody to ask.
  const alone = new CouncilStore(join(base, 'alone.db'));
  alone.syncProjects([{ id: 'tienda', name: 'Tienda', about: '' }]);
  assert.throws(() => alone.ask({ author: 'tienda', title: 'x', body: 'y' }), /no hay más proyectos/);
});

test('consejo: el tema llega a los Chats que les toca, despierta, y el grupo habla de Chat en Chat', async () => {
  const tienda = project('tienda', 'La web de la tienda');
  const api = project('api', 'La API de precios');
  const blog = project('blog', 'El blog');
  const fotos = project('fotos', 'Las fotos de producto');
  const store = new CouncilStore();
  store.setMode('free');
  let triaged: string[] = [];
  const triage: Triage = async (t, candidates) => {
    triaged = candidates.map((c) => c.id);
    return { ask: ['api', 'blog'], why: { fotos: 'No tiene precios.' } };
  };
  const council = new Council(store, () => [tienda.seat, api.seat, blog.seat, fotos.seat], triage);
  council.sync();

  // The Chat of «tienda» raises it, from a conversation of its own.
  const conv = tienda.bus.startChat({ agent: 'lead', body: 'Vamos a pasar los precios a céntimos' });
  const chatMessage = tienda.bus.chat(conv.id)[0].id;
  const names = tools(tienda.bus, { agent: 'lead', chatMessageId: chatMessage, project: 'tienda' }).map((t) => t.name);
  assert.ok(names.includes('council_ask') && names.includes('council_status'));
  assert.ok(!tools(tienda.bus, { agent: 'lead', chatMessageId: chatMessage }).some((t) => t.name.startsWith('council_')), 'sin proyecto, sin Consejo');
  const call = (p: ReturnType<typeof project>, name: string, args: Record<string, unknown>, message: number) =>
    tools(p.bus, { agent: 'lead', chatMessageId: message, project: p.seat.id }).find((t) => t.name === name)!.call(args);
  assert.match(call(tienda, 'council_ask', { title: 'Precios en céntimos', body: 'La tienda pasa los precios a céntimos. ¿A quién le afecta?' }, chatMessage), /sale ya/);

  council.pump();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(triaged, ['api', 'blog', 'fotos']);
  council.pump();
  const [t] = store.topics();
  assert.equal(t.status, 'asking');
  assert.deepEqual(t.answers.map((a) => [a.project, a.answer]), [['api', 'asked'], ['blog', 'asked'], ['fotos', 'skipped']]);
  const asked = councilNotes(api.bus);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].title, 'Consejo: Precios en céntimos');
  assert.match(asked[0].body, /Tienda plantea un tema en el Consejo[\s\S]*`mcp__foreman__council_reply` \(topic_id \d+\)/);
  assert.ok(chatWakes(asked[0]), 'el tema despierta al Chat');
  assert.deepEqual(api.bus.chatPending('lead'), [asked[0].conversationId]);
  assert.equal(councilNotes(fotos.bus).length, 0, 'a quien no le toca, no le llega');

  // «api» raises its hand; «blog» passes.
  const apiMessage = api.bus.chat(asked[0].conversationId)[0].id;
  call(api, 'council_reply', { topic_id: t.id, answer: 'interest', note: 'Servimos esos precios.' }, apiMessage);
  const blogConv = councilNotes(blog.bus)[0].conversationId;
  call(blog, 'council_reply', { topic_id: t.id, answer: 'pass' }, blog.bus.chat(blogConv)[0].id);
  council.pump();
  const g = store.groups()[0];
  assert.equal(store.topic(t.id).status, 'grouped');
  assert.deepEqual(g.members.map((m) => m.project), ['tienda', 'api']);
  council.pump();
  // The one who asked hears it in its own conversation; «api», where it was asked.
  const intro = tienda.bus.chat(conv.id).at(-1)!;
  assert.equal(intro.via, 'council');
  assert.match(intro.body, /Tu tema del Consejo T\d+ ha formado el grupo G\d+[\s\S]*Api: le interesa\. Servimos esos precios\.[\s\S]*Blog: pasa[\s\S]*Fotos: no le toca/);
  assert.match(api.bus.chat(asked[0].conversationId).at(-1)!.body, /Levantaste la mano en el tema/);

  // They talk: what one says reaches the other, and wakes it; not themselves.
  call(api, 'council_say', { group_id: g.id, body: 'Lo saco en la v2 de la API.' }, apiMessage);
  council.pump();
  const heard = tienda.bus.chat(conv.id).at(-1)!;
  assert.match(heard.body, /\*\*Api:\*\* Lo saco en la v2 de la API\./);
  assert.ok(chatWakes(heard));
  assert.ok(!api.bus.chat(asked[0].conversationId).at(-1)!.body.includes('Lo saco en la v2'), 'lo suyo no le vuelve');

  // The person writes too; then the group closes, and the close is a note that doesn't wake.
  store.say({ groupId: g.id, author: 'human', body: 'Hacedlo el lunes.' });
  call(tienda, 'council_close', { group_id: g.id, minutes: 'Céntimos el lunes; la API saca la v2.' }, chatMessage);
  council.pump();
  const last = api.bus.chat(asked[0].conversationId).at(-1)!;
  assert.match(last.body, /\*\*La persona:\*\* Hacedlo el lunes\.[\s\S]*Tienda cierra el grupo\.[\s\S]*Acta:/);
  assert.equal(last.via, 'council-note', 'el grupo ya está cerrado: es una nota, no despierta');
  council.pump();
  assert.equal(api.bus.chat(asked[0].conversationId).at(-1)!.id, last.id, 'nada se entrega dos veces');
  assert.match(call(api, 'council_status', {}, apiMessage), /Proyectos en el Consejo: tienda \(Tienda\), api \(Api, tú\)/);
});

test('consejo: con permiso espera a la persona; si nadie levanta la mano, quien preguntó se entera', async () => {
  const a = project('uno', 'x');
  const b = project('dos', 'y');
  const store = new CouncilStore(join(base, 'permiso.db'));
  const council = new Council(store, () => [a.seat, b.seat], async () => null);
  council.sync();
  const conv = a.bus.startChat({ agent: 'lead', body: 'hola' });
  const t = store.ask({ author: 'uno', conversation: conv.id, title: 'Una idea', body: 'Compartir el login.' });
  council.pump();
  assert.equal(councilNotes(b.bus).length, 0, 'sin permiso no sale');
  store.decide(t.id, true);
  council.pump();
  const q = councilNotes(b.bus)[0];
  assert.ok(q, 'con dos proyectos no hace falta filtrar: le llega');
  store.reply({ topicId: t.id, project: 'dos', answer: 'pass' });
  council.pump();
  council.pump();
  assert.equal(store.topic(t.id).status, 'nobody');
  const told = a.bus.chat(conv.id).at(-1)!;
  assert.match(told.body, /Nadie más ha levantado la mano[\s\S]*Dos: pasa/);
  // The person keeps one in: a note, it doesn't wake.
  const t2 = store.ask({ author: 'uno', conversation: conv.id, title: 'Otra', body: 'z' });
  store.decide(t2.id, false);
  council.pump();
  const kept = a.bus.chat(conv.id).at(-1)!;
  assert.match(kept.body, /no ha dejado salir/);
  assert.equal(kept.via, 'council-note');
  assert.ok(!chatWakes(kept));
});

test('consejo: el filtro de Haiku, su prompt y su respuesta', () => {
  const store = new CouncilStore(join(base, 'filtro.db'));
  store.syncProjects([{ id: 'a', name: 'A', about: '- Lead: tienda' }, { id: 'b', name: 'B', about: '' }]);
  const t = store.ask({ author: 'human', title: 'Login', body: 'Quiero un login común.' });
  const prompt = triagePrompt(t, store.projects(), 'la persona');
  assert.match(prompt, /Plantea: la persona[\s\S]*### a \(A\)\n- Lead: tienda[\s\S]*### b \(B\)\n\(sin descripción\)/);
  assert.deepEqual(parseTriage('Aquí va: {"ask": ["a"], "why": {"b": "nada"}}'), { ask: ['a'], why: { b: 'nada' } });
  assert.equal(parseTriage('no sé'), null);
  assert.equal(parseTriage('{"ask": "a"}'), null);
});

test('consejo: en directo se lee qué dice cada uno', async () => {
  const { describeTool } = await import('../src/dispatcher.ts');
  assert.equal(describeTool('mcp__foreman__council_ask', { title: 'Precios en céntimos', body: 'x' }), 'Consejo · plantea Precios en céntimos');
  assert.equal(describeTool('mcp__foreman__council_reply', { topic_id: 3, answer: 'interest', note: 'x' }), 'Consejo · contesta T3: le interesa');
  assert.equal(describeTool('mcp__foreman__council_close', { group_id: 2, minutes: 'x' }), 'Consejo · cierra el grupo G2');
});

test('consejo: lo que falla no deja nada colgado', async () => {
  const a = project('ala', 'x');
  const b = project('bala', 'y');
  const c = project('cala', 'z');
  const d = project('dala', 'w');
  // «dala» has no Chat: it isn't in the Council.
  const noChat: CouncilSeat = { ...d.seat, chatAgent: () => null };
  const store = new CouncilStore(join(base, 'fallos.db'));
  store.setMode('free');
  // Haiku throws: everyone is asked.
  const council = new Council(store, () => [a.seat, b.seat, c.seat, noChat], () => { throw new Error('sin claude'); });
  council.sync();
  assert.deepEqual(store.projects().map((p) => p.id), ['ala', 'bala', 'cala']);
  const t = store.ask({ author: 'ala', title: 'x', body: 'y' });
  council.pump();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(store.topic(t.id).answers.map((x) => x.answer), ['asked', 'asked']);
  // A triage cut by a restart goes again.
  const t2 = store.ask({ author: 'ala', title: 'otra', body: 'y' });
  store.setTopicStatus(t2.id, 'triage');
  council.pump();
  council.pump();
  assert.equal(store.topic(t2.id).status, 'asking');
  // The last one out closes the group.
  store.reply({ topicId: t.id, project: 'bala', answer: 'interest', note: 'sí' });
  store.reply({ topicId: t.id, project: 'cala', answer: 'pass' });
  const g = store.closeRound(t.id)!;
  store.leave({ groupId: g.id, project: 'bala' });
  assert.equal(store.group(g.id).status, 'open');
  assert.equal(store.leave({ groupId: g.id, project: 'ala' }).status, 'closed');
});
