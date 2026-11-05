import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { runButton, type ButtonRun, type PanelButton } from '../src/buttons.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-buttons-'));
  mkdirSync(join(dir, 'web'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  return { bus: new Bus(loadConfig(path)), dir };
}

const RELOAD = { id: 'recargar', label: 'Recargar servidor', help: 'Para el servidor local y lo vuelve a arrancar', command: 'echo hola' };

test('botones: los pone un planificador y no funcionan hasta que la persona los aprueba', () => {
  const { bus } = setup();
  assert.ok(!tools(bus, { agent: 'dev', ticketId: 1 }).some((t) => t.name === 'set_button'), 'solo planificadores');
  assert.ok(!tools(bus, { agent: 'lead', ticketId: 1, waits: false }).some((t) => t.name === 'set_button'), 'ni con un dispatcher viejo');
  const set = tools(bus, { agent: 'lead', ticketId: 1 }).find((t) => t.name === 'set_button')!;
  assert.throws(() => set.call({ ...RELOAD, id: 'Mal id' }), /«id»/);
  assert.throws(() => set.call({ ...RELOAD, label: 'Un texto larguísimo para un botón' }), /24/);
  assert.throws(() => set.call({ ...RELOAD, help: '' }), /help/);
  assert.throws(() => set.call({ ...RELOAD, cwd: '../fuera' }), /dentro del proyecto/);
  assert.throws(() => set.call({ ...RELOAD, cwd: 'no-existe' }), /no existe/);
  assert.match(set.call(RELOAD), /dile a la persona que lo revise/);
  const b = bus.button('recargar');
  assert.equal(b.status, 'proposed');
  assert.equal(b.by, 'lead');
  assert.equal(b.timeoutSeconds, 120);

  bus.approveButton('recargar');
  // Only the label: still approved.
  assert.match(set.call({ id: 'recargar', label: 'Recargar' }), /Sigue aprobado/);
  assert.equal(bus.button('recargar').command, 'echo hola', 'lo que no pasas se queda');
  // A different command, or folder, has to be approved again.
  set.call({ id: 'recargar', command: 'echo adiós' });
  assert.equal(bus.button('recargar').status, 'proposed');
  bus.approveButton('recargar');
  set.call({ id: 'recargar', cwd: 'web' });
  assert.equal(bus.button('recargar').status, 'proposed');

  for (let i = 1; i < 6; i++) bus.setButton({ ...RELOAD, id: `b${i}` }, 'lead');
  assert.throws(() => set.call({ ...RELOAD, id: 'otro' }), /como mucho 6/);
  tools(bus, { agent: 'lead', ticketId: 1 }).find((t) => t.name === 'remove_button')!.call({ id: 'b1' });
  assert.equal(bus.buttons().length, 5);
  assert.match(tools(bus, { agent: 'lead', ticketId: 1 }).find((t) => t.name === 'list_buttons')!.call({}), /«recargar» \[esperando[\s\S]*\$ echo adiós\n  en web/);
});

const press = (b: Partial<PanelButton>, root: string) =>
  new Promise<ButtonRun>((ok) => runButton({ ...RELOAD, cwd: '.', confirm: false, timeoutSeconds: 5, status: 'approved', by: 'lead', at: '', approvedAt: '', lastRun: null, ...b } as PanelButton, root, ok));

test('botones: ejecutan el comando en su carpeta y guardan cómo acabó', async () => {
  const { dir } = setup();
  const ok = await press({ command: 'pwd; echo "$FOREMAN_BUTTON"', cwd: 'web' }, dir);
  assert.equal(ok.ok, true);
  assert.equal(ok.exitCode, 0);
  assert.match(ok.output, /\/web\nrecargar\n$/);
  const bad = await press({ command: 'echo se rompe >&2; exit 3' }, dir);
  assert.equal(bad.ok, false);
  assert.equal(bad.exitCode, 3);
  assert.match(bad.output, /se rompe/);
});

test('botones: un «reload» que deja algo en marcha termina igual, y lo que no acaba se para', async () => {
  const { dir } = setup();
  const t = Date.now();
  // The child left behind keeps the output pipe open: it must not hold the button.
  const reload = await press({ command: 'sleep 30 & echo relanzado' }, dir);
  assert.equal(reload.ok, true);
  assert.match(reload.output, /relanzado/);
  assert.ok(Date.now() - t < 3000, 'no espera al que se queda en marcha');
  const slow = await press({ command: 'echo empiezo; sleep 30', timeoutSeconds: 1 }, dir);
  assert.equal(slow.ok, false);
  assert.equal(slow.timedOut, true);
  assert.match(slow.output, /empiezo\nForeman lo paró: pasó de 1 s\./);
});
