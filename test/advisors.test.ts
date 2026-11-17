import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Advisors, AdvisorStore, titleFrom, writtenDocument } from '../src/advisors.ts';
import { Bus } from '../src/bus.ts';
import { tools } from '../src/mcp.ts';
import { loadConfig } from '../src/config.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-advisors-'));
  mkdirSync(join(dir, 'specs'));
  const path = join(dir, 'foreman.json');
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', claudeBin: fake, specs: 'specs', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }),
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

const ROLE = 'Eres el responsable de negocio. Conoces el producto y escribes specs.';

test('consejeros: se crean desde el panel, con un id que no choca con los agentes', () => {
  const { bus } = setup();
  const store = new AdvisorStore(bus);
  assert.throws(() => store.save({ name: '', role: ROLE }), /nombre/);
  assert.throws(() => store.save({ name: 'Negocio', role: ' ' }), /papel/);
  assert.throws(() => store.save({ name: 'Negocio', role: ROLE, model: 'gpt' }), /opus, sonnet, haiku/);
  assert.throws(() => store.save({ name: 'Un nombre larguísimo para la barra', role: ROLE }), /24/);
  const a = store.save({ name: 'Negocio y Producto', role: ROLE });
  assert.deepEqual([a.id, a.model], ['negocio-y-producto', 'opus']);
  assert.equal(store.save({ name: 'Dev', role: ROLE }).id, 'dev-2', 'dev es un agente');
  for (let i = 3; i <= 10; i++) store.save({ name: `Consejero ${i}`, role: ROLE });
  assert.throws(() => store.save({ name: 'Otro', role: ROLE }), /como mucho 10/);
  assert.equal(store.save({ id: a.id, name: 'Negocio', role: ROLE, model: 'sonnet' }).model, 'sonnet');

  const c = store.start(a.id, '## ¿Qué precio ponemos?\n\nDetalles');
  assert.equal(c.title, '¿Qué precio ponemos?');
  assert.equal(titleFrom('x'.repeat(100)).length, 58);
  store.rename(c.id, 'Precios');
  assert.equal(store.conversation(c.id).title, 'Precios');
  store.remove(a.id);
  assert.throws(() => store.conversation(c.id), /no existe/, 'se lleva sus conversaciones');
});

test('consejeros: cada conversación es una sesión suya, solo lee del tablero y escribe en las specs', async () => {
  const { bus, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const advisors = new Advisors(bus, config, mcp, () => {});
  const a = advisors.store.save({ name: 'Negocio', role: ROLE });
  const answers = (id: number) => advisors.store.messages(id).filter((m) => m.author === a.id);
  try {
    const one = advisors.start(a.id, 'Hola');
    assert.ok(advisors.status(one.id), 'está respondiendo');
    advisors.send(one.id, 'Y otra cosa');
    const two = advisors.start(a.id, 'Otro tema');
    await until(() => answers(one.id).length === 2 && answers(two.id).length === 1 && !advisors.running().length);
    assert.match(answers(one.id)[0].body, /^Consejo: Hola \| herramientas: list_agents,who_owns,get_ticket,list_tickets,list_artifacts,add_artifact,remove_artifact,propose_to_chat,web_fetch$/);
    assert.match(answers(one.id)[1].body, /^Consejo: Y otra cosa/, 'lo enviado mientras piensa va en el siguiente turno');
    assert.ok(advisors.store.conversation(one.id).unread);
    advisors.store.markRead(one.id);
    assert.equal(advisors.store.unreadCount(a.id), 1, 'queda la otra');
    assert.deepEqual(bus.tickets({}), [], 'no abre tickets');
  } finally {
    advisors.stop();
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 3);
  const second = calls.find((c) => c.prompt === 'Y otra cosa');
  assert.match(second.resume, /^sess-adv-\d+$/, 'retoma la sesión de su conversación');
  assert.equal(calls.find((c) => c.prompt === 'Otro tema').resume, null, 'una conversación nueva empieza de cero');
  assert.equal(calls[0].agent, undefined, 'no es un agente del tablero');
  assert.ok(calls[0].allowed.includes(`Edit(/${join(dir, 'specs')}/**)`));
  assert.ok(!calls[0].allowed.includes('Bash'), 'nada de terminal libre');
  assert.deepEqual(calls[0].allowed.filter((t: string) => t.startsWith('Bash')), ['Bash(ls:*)'], 'ni git: --output escribiría fuera');
  assert.equal(calls[0].model, 'opus');
  assert.deepEqual(Object.keys(calls[0].subagents).sort(), ['explorador', 'investigador'], 'ni verificador ni revisor: no cambia código ni pone tareas');
  assert.equal(calls[0].subagents.explorador.model, 'haiku');
  assert.ok(advisors.store.conversations(a.id).flatMap((c) => advisors.store.messages(c.id)).some((m) => m.steps.includes('↳ Busca «precio»')), 'los pasos de un subagente, anidados');
  assert.match(calls[0].system, /Tu papel: Negocio[\s\S]*responsable de negocio[\s\S]*solo en specs\//);
  // The web: pages only through web_fetch (checked), the guard hook on, the investigator reading through Foreman too.
  assert.ok(calls[0].disallowed.includes('WebFetch') && !calls[0].allowed.includes('WebFetch'));
  assert.ok(calls[0].allowed.includes('WebSearch'));
  assert.match(calls[0].settings.hooks.PreToolUse[0].hooks[0].command, /bin\/foreman-guard$/);
  assert.equal(calls[0].settings.hooks.PreToolUse[0].matcher, 'WebSearch|WebFetch');
  assert.deepEqual(calls[0].subagents.investigador.tools, ['WebSearch', 'Read', 'Glob', 'Grep', 'mcp__foreman__web_fetch']);
  assert.match(calls[0].system, /mcp__foreman__web_fetch \(WebFetch no lo tienes\)/);
});

test('consejeros: apuntan los documentos que escriben en sus carpetas, y nada de fuera', async () => {
  const { bus, config, path, dir } = setup();
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const advisors = new Advisors(bus, config, mcp, () => {});
  const a = advisors.store.save({ name: 'Negocio', role: ROLE });
  try {
    const c = advisors.start(a.id, 'Escribe la spec de precios');
    await until(() => !advisors.running().length && advisors.store.messages(c.id).length === 2);
    const docs = advisors.store.documents(a.id);
    assert.deepEqual(docs.map((d) => [d.path, d.conversationId]), [['specs/precios.md', c.id]], 'el Edit de src/ no cuenta');
    assert.match(readFileSync(join(dir, 'specs/precios.md'), 'utf8'), /^# Precios/);
  } finally {
    advisors.stop();
  }
  assert.equal(writtenDocument(config, 'Edit', { file_path: join(dir, 'specs/a/b.md') }), 'specs/a/b.md');
  assert.equal(writtenDocument(config, 'Write', { file_path: join(dir, 'specs/../src/x.md') }), null);
  assert.equal(writtenDocument(config, 'Write', { file_path: join(dir, 'specsx/y.md') }), null);
  assert.equal(writtenDocument(config, 'Read', { file_path: join(dir, 'specs/y.md') }), null);
  advisors.store.remove(a.id);
  assert.deepEqual(advisors.store.documents(a.id), [], 'quitar el consejero quita la lista, no los ficheros');
});

test('consejeros: proponen pedirle algo al Chat; con permiso sale como una conversación nueva, y luego lo saben', async () => {
  const { bus, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const advisors = new Advisors(bus, config, mcp, () => {});
  advisors.toChat = (body, title, via) => bus.startChat({ agent: 'lead', body, title, via }).id;
  const a = advisors.store.save({ name: 'Negocio', role: ROLE });
  assert.equal(a.chatMode, 'ask', 'por defecto, pide permiso');
  const answers = (id: number) => advisors.store.messages(id).filter((m) => m.author === a.id);
  assert.ok(!tools(bus, { agent: 'dev' }).some((t) => t.name === 'propose_to_chat'), 'solo los consejeros');
  try {
    // «Pide permiso»: a card that waits.
    const c = advisors.start(a.id, 'propón construirlo');
    await until(() => answers(c.id).length === 1 && !advisors.running().length);
    assert.match(answers(c.id)[0].body, /tarjeta/);
    const [p] = advisors.store.proposals(c.id);
    assert.equal(p.status, 'pending');
    assert.equal(advisors.store.pendingProposals(a.id), 1);
    assert.equal(bus.chatConversations('lead').length, 0, 'nada sale sin permiso');
    // She changes it and sends it: a new Chat conversation, marked with the advisor.
    advisors.approve(p.id, 'Construye solo el plan básico de specs/precios.md');
    const sent = advisors.store.proposal(p.id);
    assert.equal(sent.status, 'sent');
    const chat = bus.chatConversation(sent.chatConversationId!);
    assert.match(chat.title, /^De Negocio: /);
    const [first] = bus.chat(chat.id);
    assert.equal(first.via, a.id);
    assert.equal(first.author, 'human', 'lo envía la persona, que lo permitió');
    assert.match(first.body, /consejero «Negocio» \(con el permiso de la persona[\s\S]*solo el plan básico[\s\S]*Por qué: Lo hemos decidido/);
    assert.throws(() => advisors.approve(p.id), /ya está decidida/);
    // Its next turn hears what she decided.
    advisors.send(c.id, 'gracias');
    await until(() => answers(c.id).length === 2 && !advisors.running().length);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.match(calls.at(-1).prompt, /^\[Foreman: tus propuestas al Chat\]\n- La persona retocó tu propuesta y la envió al Chat \(conversación \d+ del Chat\)\. Salió así:\n\nConstruye solo el plan básico de specs\/precios\.md\n\n\ngracias$/);
    // Discarded: nothing goes out.
    const q = advisors.store.propose(a.id, c.id, 'Otra cosa', 'Por si acaso');
    advisors.discard(q.id);
    assert.equal(advisors.store.proposal(q.id).status, 'discarded');
    assert.equal(bus.chatConversations('lead').length, 1);
    // No more than five waiting in a conversation.
    for (let i = 0; i < 5; i++) advisors.store.propose(a.id, c.id, `Cosa ${i}`, 'Porque sí');
    assert.throws(() => advisors.store.propose(a.id, c.id, 'Una más', 'Porque sí'), /esperando/);

    // «Libre»: it goes out at once, by itself, up to the daily limit.
    advisors.store.save({ id: a.id, name: 'Negocio', role: ROLE, chatMode: 'free' });
    const d = advisors.start(a.id, 'propón otra');
    await until(() => answers(d.id).length === 1 && !advisors.running().length);
    const [auto] = advisors.store.proposals(d.id);
    assert.deepEqual([auto.status, auto.auto], ['sent', true]);
    assert.match(bus.chat(auto.chatConversationId!)[0].body, /por su cuenta, con el permiso permanente/);
    for (let i = 1; i < 10; i++) advisors.store.propose(a.id, d.id, `Auto ${i}`, 'Porque sí');
    advisors.flush();
    assert.equal(advisors.store.sentToday(a.id), 10);
    assert.equal(advisors.store.propose(a.id, d.id, 'La undécima', 'Porque sí').status, 'pending', 'pasado el límite, vuelve a pedir permiso');
  } finally {
    advisors.stop();
  }
});

test('consejeros: una conversación que ha mirado una máquina se queda sin web y pide permiso para el Chat', async () => {
  const { bus, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const advisors = new Advisors(bus, config, mcp, () => {});
  advisors.toChat = (body, title, via) => bus.startChat({ agent: 'lead', body, title, via }).id;
  const a = advisors.store.save({ name: 'Negocio', role: ROLE, chatMode: 'free' });
  const answers = (id: number) => advisors.store.messages(id).filter((m) => m.author === a.id);
  try {
    const c = advisors.start(a.id, 'Hola');
    await until(() => answers(c.id).length === 1 && !advisors.running().length);
    advisors.store.taint(c.id, 'VPS');
    assert.equal(advisors.store.propose(a.id, c.id, 'Algo', 'Porque sí').status, 'pending', 'aunque esté en «Libre»');
    advisors.send(c.id, 'Sigue');
    await until(() => answers(c.id).length === 2 && !advisors.running().length);
  } finally {
    advisors.stop();
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const last = calls.at(-1);
  assert.equal(last.prompt, 'Sigue');
  assert.ok(!last.allowed.includes('WebSearch') && last.disallowed.includes('WebSearch') && last.disallowed.includes('WebFetch'), 'sin web');
  assert.equal(last.subagents.investigador, undefined, 'ni su investigador');
  assert.ok(!JSON.stringify(last.subagents).includes('web_fetch'));
});
