import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus, FOREMAN } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { Permissions } from '../src/permissions.ts';
import { fromBrowser } from '../src/server.ts';
import { TikTokPublisher, writeTtSecret } from '../src/tiktok.ts';
import { ticket } from './helpers.ts';

const mp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(200, 1)]);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-perm-'));
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  mkdirSync(join(dir, 'videos'));
  writeFileSync(join(dir, 'videos', 'uno.mp4'), mp4());
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: 'bus.db',
      timezone: 'Europe/Madrid',
      planners: ['lead'],
      agents: [
        { id: 'lead', name: 'Lead', description: 'x', prompt: 'x' },
        { id: 'dev', name: 'Dev', description: 'x', prompt: 'x' },
      ],
      plugins: { tiktok: { agents: ['lead'], window: { from: '00:00', to: '00:15' } } },
    }),
  );
  const config = loadConfig(path);
  const bus = new Bus(config);
  return { dir, config, bus };
}

test('permisos: desde un ticket, el ticket espera y solo la decisión de la persona lo despierta', () => {
  const { bus } = setup();
  const t = ticket(bus, { from: 'human', to: 'dev' });
  const run = bus.startRun(t.id).run;
  const call = (name: string, args: Record<string, unknown>, agent = 'dev') => tools(bus, { agent, ticketId: t.id }).find((x) => x.name === name)!.call(args);
  assert.throws(() => call('ask_permission', { title: '' }), /di qué quieres hacer/);
  assert.match(call('ask_permission', { title: 'Borrar la rama release-2024 del remoto', detail: 'Ya está fusionada.' }), /Pedido el permiso P1[\s\S]*termina tu turno/);
  // The run ends: it keeps waiting for her, not «blocked».
  bus.finishRun(run.id, { status: 'ok' });
  let now = bus.ticket(t.id);
  assert.equal(now.status, 'doing');
  assert.equal(now.awaiting, 'permission');
  assert.equal(now.wake, false);
  // The supervisor leaves it alone, however long it waits.
  bus.supervisorTidy(new Set(), -60_000);
  assert.equal(bus.ticket(t.id).awaiting, 'permission');
  assert.equal(bus.supervisorCandidates(-60_000).length, 0);
  // Another agent can't take it back; nobody but the person decides.
  assert.throws(() => call('permission_withdraw', { id: 1 }, 'lead'), /lo pidió «dev», no tú/);
  assert.match(call('permission_status', { id: 1 }), /P1 «Borrar la rama release-2024 del remoto» — esperando a la persona/);
  const perms = new Permissions(bus);
  assert.equal(perms.pending().length, 1);
  perms.decide(1, true);
  now = bus.ticket(t.id);
  assert.equal(now.awaiting, null);
  assert.equal(now.wake, true);
  assert.match(bus.messages(t.id).at(-1)!.body, /ha concedido el permiso P1[\s\S]*Puedes hacerlo/);
  assert.throws(() => perms.decide(1, false), /ya está concedido/);
  // Denied, with why.
  call('ask_permission', { title: 'Escribir al cliente' });
  perms.decide(2, false, 'Todavía no');
  assert.match(bus.messages(t.id).at(-1)!.body, /ha denegado el permiso P2[\s\S]*Motivo: Todavía no[\s\S]*No lo hagas/);
  assert.match(call('permission_status', {}), /P2 «Escribir al cliente» — denegado: «Todavía no»\nP1/);
  // Withdrawn by whoever asked.
  call('ask_permission', { title: 'Otra cosa' });
  assert.match(call('permission_withdraw', { id: 3, reason: 'Ya no' }), /retirado/);
  assert.equal(bus.ticket(t.id).awaiting, null);
});

test('permisos: desde el Chat, la decisión llega a su conversación y la despierta', () => {
  const { bus } = setup();
  const c = bus.startChat({ agent: 'lead', body: 'Borra la caché de producción' });
  const first = bus.chat(c.id)[0];
  bus.markChatSeen(c.id, first.id);
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', chatMessageId: first.id }).find((x) => x.name === name)!.call(args);
  assert.match(call('ask_permission', { title: 'Borrar la caché de producción' }), /P1[\s\S]*te llegará a esta conversación/);
  assert.deepEqual(bus.chatPending('lead'), []);
  new Permissions(bus).decide(1, true);
  const last = bus.chat(c.id).at(-1)!;
  assert.equal(last.author, FOREMAN);
  assert.equal(last.via, 'permission');
  assert.match(last.body, /ha concedido el permiso P1/);
  assert.deepEqual(bus.chatPending('lead'), [c.id], 'despierta al Chat');
  // Advisors never get to ask (nor anything else of this).
  assert.ok(!tools(bus, { advisor: 'x' }).some((x) => x.name.startsWith('ask_permission') || x.name.startsWith('permission_')));
});

test('permisos: «publícalo ya» en TikTok, desde el Chat; al concederlo sale ahora, fuera de la franja', () => {
  const { bus, config } = setup();
  writeTtSecret(config, { account: '@cuenta', connectedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), sessionExpires: null, lastError: null });
  const pub = new TikTokPublisher(bus, () => config.plugins.tiktok ?? null, () => {});
  const perms = new Permissions(bus);
  perms.on('tiktok_publish_now', (p) => pub.publishNow(p));
  const c = bus.startChat({ agent: 'lead', body: 'Sube el vídeo uno ya' });
  const first = bus.chat(c.id)[0];
  const call = (name: string, args: Record<string, unknown>) => tools(bus, { agent: 'lead', chatMessageId: first.id }).find((x) => x.name === name)!.call(args);
  assert.match(call('tiktok_standard', {}), /orden expresa/);
  assert.throws(() => call('tiktok_submit', { title: 'Uno', caption: 'Hola', video: 'videos/uno.mp4', now: true, day: '2099-01-01' }), /con «now» no hace falta «day»/);
  assert.match(call('tiktok_submit', { title: 'Uno', caption: 'Hola #fyp', video: 'videos/uno.mp4', now: true }), /permiso P1 para publicar ya «Uno» \(petición 1\)/);
  // Her notice is the permission's, not the usual «Revisar».
  assert.deepEqual(pub.summary().pending, []);
  assert.equal(perms.pending()[0].title, 'Publicar ya en TikTok «Uno»');
  assert.equal(pub.detail(1).permission, 1);
  assert.match(call('tiktok_publish_now', { id: 1 }), /Ya está pedido: el permiso P1/);
  const before = Date.now();
  perms.decide(1, true);
  const a = pub.approvals.get(1)!;
  assert.equal(a.status, 'approved');
  assert.equal(a.payload.now, true);
  assert.ok(Date.parse(a.slot!) >= before - 1000 && Date.parse(a.slot!) <= Date.now(), 'ahora, no en la franja');
  assert.match(bus.chat(c.id).at(-1)!.body, /concedido el permiso P1[\s\S]*Foreman publica «Uno» \(petición 1\) en TikTok ahora/);
  // A video already approved for later: published now only with a new permission.
  call('tiktok_submit', { title: 'Dos', caption: 'Otro', video: 'videos/uno.mp4' });
  assert.equal(pub.summary().pending.length, 1, 'el normal sí sale con «Revisar»');
  pub.approve(2);
  assert.match(call('tiktok_publish_now', { id: 2, why: 'Me lo ha pedido en el Chat' }), /permiso P2/);
  perms.decide(2, false, 'Mejor esta noche');
  assert.equal(pub.approvals.get(2)!.payload.now, undefined, 'denegado: sigue en su hora');
  // Cancelling the video takes its permission away.
  call('tiktok_publish_now', { id: 2 });
  call('tiktok_cancel', { id: 2, reason: 'Ya no' });
  assert.equal(perms.get(3)!.status, 'withdrawn');
  // Rejecting one asked «now» from the review takes it away too.
  call('tiktok_submit', { title: 'Tres', caption: 'Tercero', video: 'videos/uno.mp4', now: true });
  pub.reject(3, 'No me gusta');
  assert.equal(perms.get(4)!.status, 'withdrawn');
});

test('permisos: solo se deciden desde el navegador', () => {
  const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;
  assert.equal(fromBrowser(req({ 'x-foreman': '1', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })), true);
  assert.equal(fromBrowser(req({ 'x-foreman': '1' })), false, 'un curl sin más');
  assert.equal(fromBrowser(req({ 'x-foreman': '1', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })), false);
  assert.equal(fromBrowser(req({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })), false);
});
