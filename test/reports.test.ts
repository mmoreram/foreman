import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-reports-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev', 'front'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }),
  );
  return new Bus(loadConfig(path));
}

/** Runs a ticket and closes it as its owner would. */
function finish(bus: Bus, id: number, summary: string, extra: Record<string, unknown> = {}) {
  const t = bus.ticket(id);
  const run = bus.startRun(id).run;
  bus.complete({ agent: t.owner, ticketId: id, summary, ...extra });
  bus.finishRun(run.id, { status: 'ok' });
}

test('informes: lo que abre el Chat para un mensaje se junta, y está listo cuando todo se cierra y el Chat ha terminado', () => {
  const bus = setup();
  const msg = bus.addChat({ agent: 'lead', author: 'human', body: 'Haz la búsqueda: API y caja en la web' });
  const chat = tools(bus, { agent: 'lead', chatMessageId: msg });
  const create = (to: string, title: string) => chat.find((x) => x.name === 'create_ticket')!.call({ to, title, why: 'La búsqueda', done_when: ['Hecho'] });
  create('dev', 'API de búsqueda');
  const api = bus.tickets().find((t) => t.title === 'API de búsqueda')!;
  // Closes before the Chat finishes: the report waits for the rest of the turn.
  finish(bus, api.id, 'API lista en /api/search', { files: ['src/search.ts'], verified: 'npm test', pending: 'Paginar' });
  assert.equal(bus.reports()[0].status, 'open');
  create('front', 'Caja de búsqueda');
  bus.endChatTurn(msg);
  assert.equal(bus.reportCounts().unseen, 0);

  const box = bus.tickets().find((t) => t.title === 'Caja de búsqueda')!;
  const run = bus.startRun(box.id).run;
  const sub = ticket(bus, { from: 'front', to: 'dev', title: 'Endpoint de sugerencias', parentId: box.id });
  finish(bus, sub.id, 'Sugerencias en /api/suggest');
  bus.complete({ agent: 'front', ticketId: box.id, summary: 'Caja hecha', outcome: 'failed' });
  bus.finishRun(run.id, { status: 'ok' });

  const [r] = bus.reports();
  assert.deepEqual([r.origin, r.status, r.title], ['chat', 'ready', 'Haz la búsqueda: API y caja en la web']);
  assert.deepEqual(r.tickets.map((t) => [t.title, t.owner, t.outcome]), [
    ['API de búsqueda', 'dev', 'done'],
    ['Caja de búsqueda', 'front', 'failed'],
    ['Endpoint de sugerencias', 'dev', 'done'],
  ]);
  assert.deepEqual(r.tickets[0].result, { summary: 'API lista en /api/search', files: ['src/search.ts'], verified: 'npm test', pending: 'Paginar' });
  assert.deepEqual(bus.reportCounts(), { unseen: 1, latest: { id: r.id, title: r.title } });
  bus.markReportSeen(r.id);
  assert.equal(bus.reportCounts().unseen, 0);
});

test('informes: un ticket tuyo que se reparte en subtickets tiene el suyo; uno sin subtickets, no', () => {
  const bus = setup();
  const alone = ticket(bus, { from: 'human', to: 'dev', title: 'Cambiar un texto' });
  finish(bus, alone.id, 'Cambiado');
  assert.equal(bus.reports().length, 0);

  const big = ticket(bus, { from: 'human', to: 'lead', title: 'Rediseñar la portada', why: 'Convierte poco' });
  const run = bus.startRun(big.id).run;
  const a = ticket(bus, { from: 'lead', to: 'front', title: 'Maqueta', parentId: big.id });
  ticket(bus, { from: 'lead', to: 'dev', title: 'Datos', parentId: big.id });
  assert.equal(bus.reports().length, 1, 'uno por ticket, aunque tenga varios subtickets');
  bus.finishRun(run.id, { status: 'ok' });
  finish(bus, a.id, 'Maqueta hecha');
  assert.equal(bus.reports()[0].status, 'open');
  const data = bus.tickets().find((t) => t.title === 'Datos')!;
  finish(bus, data.id, 'Datos listos');
  finish(bus, big.id, 'Portada nueva publicada');
  const [r] = bus.reports();
  assert.deepEqual([r.origin, r.status, r.title, r.request, r.tickets.length], ['ticket', 'ready', 'Rediseñar la portada', 'Convierte poco', 3]);
});

test('informes: si Foreman se reinicia en mitad de una respuesta del Chat, su informe puede completarse', () => {
  const bus = setup();
  const msg = bus.addChat({ agent: 'lead', author: 'human', body: 'Arregla el login' });
  const t = bus.createTicket({ from: 'lead', to: 'dev', title: 'Login', why: 'x', doneWhen: ['x'], chatMessageId: msg });
  finish(bus, t.id, 'Arreglado');
  assert.equal(bus.reports()[0].status, 'open');
  bus.endChatTurns();
  assert.equal(bus.reports()[0].status, 'ready');
});

test('chat: las respuestas del agente cuentan como sin leer hasta que la persona abre el chat', () => {
  const bus = setup();
  bus.addChat({ agent: 'lead', author: 'lead', body: 'Respuesta de antes' });
  assert.equal(bus.chatUnread('lead'), 0, 'lo de antes de existir esto cuenta como leído');
  bus.addChat({ agent: 'lead', author: 'human', body: 'Hola' });
  bus.addChat({ agent: 'lead', author: 'system', body: 'Conversación nueva' });
  assert.equal(bus.chatUnread('lead'), 0, 'lo tuyo y los avisos no cuentan');
  bus.addChat({ agent: 'lead', author: 'lead', body: 'Hola, ¿qué hacemos?' });
  bus.addChat({ agent: 'lead', author: 'lead', body: 'Error', error: true });
  assert.equal(bus.chatUnread('lead'), 2);
  bus.markChatRead('lead');
  assert.equal(bus.chatUnread('lead'), 0);
});
