import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { advisorProtocol, AdvisorStore } from '../src/advisors.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { describeTool } from '../src/dispatcher.ts';
import { lanExtra, lanHttp, lanNetworks, lanPorts, lanScan, lanTarget, lanTesting, parseCidr, probe, setLanExtra } from '../src/lan.ts';
import { tools } from '../src/mcp.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-lan-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }, { id: 'infra', name: 'Infra', description: 'x', prompt: 'x', lan: true }] }),
  );
  const config = loadConfig(path);
  return { config, bus: new Bus(config) };
}

test('red local: solo redes privadas; nunca internet, ni la IP de metadatos, ni este ordenador', async () => {
  assert.deepEqual(parseCidr('192.168.1.77/24'), { base: (192 * 2 ** 24 + 168 * 2 ** 16 + 1 * 2 ** 8) >>> 0, bits: 24 });
  assert.ok(parseCidr('10.0.0.5'), 'una sola IP vale');
  for (const bad of ['8.8.8.0/24', '192.168.0.0/8', '10.0.0.0/12', 'nada', '300.1.1.1']) assert.equal(parseCidr(bad), null, bad);
  const { bus } = setup();
  assert.throws(() => setLanExtra(bus, '192.168.50.0/24, 1.1.1.0/24'), /no son redes privadas.*1\.1\.1\.0\/24/);
  assert.deepEqual(setLanExtra(bus, '192.168.50.0/24, 10.9.0.0/16'), ['192.168.50.0/24', '10.9.0.0/16']);
  assert.deepEqual(lanExtra(bus), ['192.168.50.0/24', '10.9.0.0/16']);
  const nets = lanNetworks(lanExtra(bus));
  assert.ok(nets.some((n) => n.cidr === '192.168.50.0/24' && n.from === 'añadida a mano'));
  assert.ok(nets.every((n) => n.bits >= 16));
  assert.equal(await lanTarget('192.168.50.20', nets), '192.168.50.20');
  await assert.rejects(lanTarget('8.8.8.8', nets), /no está en tu red local/);
  await assert.rejects(lanTarget('169.254.169.254', [...nets, { cidr: '169.254.0.0/16', base: (169 * 2 ** 24 + 254 * 2 ** 16) >>> 0, bits: 16, from: 'x' }]), /no es de tu red/);
  await assert.rejects(lanTarget('localhost', nets), /no está en tu red local|este mismo ordenador/);
  await assert.rejects(lanTarget('rm -rf /', nets), /no es una IP ni un nombre/);
});

test('red local: puertos, buscar aparatos y la página de uno (aquí, en la red de pruebas)', async () => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/html', server: 'raspi-panel' });
    res.end('<html><head><title>Mi Raspberry</title></head><body>secreto=1234</body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  lanTesting.loopback = true;
  try {
    const nets = lanNetworks();
    assert.equal(await probe('127.0.0.1', port), 'abierto');
    assert.equal(await probe('127.0.0.1', 1), 'cerrado');
    const ip = await lanTarget('127.0.0.1', nets);
    assert.match(await lanPorts(ip, [port, 1, 99999]), new RegExp(`- ${port}: abierto\\n- 1: cerrado$`));
    const page = await lanHttp(`http://127.0.0.1:${port}/`, nets);
    assert.equal(page, `http://127.0.0.1:${port}/ contesta 200 OK · título «Mi Raspberry» · servidor raspi-panel.`);
    assert.ok(!page.includes('secreto'), 'el contenido no sale');
    // Only the front page: a path or a query never reaches the device.
    assert.equal(await lanHttp(`http://127.0.0.1:${port}/reboot?now=1`, nets), page);
    assert.deepEqual(paths.slice(-1), ['/']);
    const scan = await lanScan({ cidr: '127.0.0.0/30', base: 127 * 2 ** 24, bits: 30, from: 'pruebas' });
    assert.match(scan, /^En 127\.0\.0\.0\/30 responden 2 aparatos/);
    assert.match(scan, /- 127\.0\.0\.1.* — /);
  } finally {
    lanTesting.loopback = false;
    server.close();
  }
});

test('red local: la tienen el consejero y el agente que la tienen activada, y se ve qué miran', () => {
  const { bus, config } = setup();
  const store = new AdvisorStore(bus);
  const off = store.save({ name: 'Negocio', role: 'x' });
  const on = store.save({ name: 'Raspberry', role: 'x', lan: true });
  assert.equal(store.save({ id: off.id, name: 'Negocio', role: 'x' }).lan, false, 'sin decirlo, no cambia');
  const names = (env: Parameters<typeof tools>[1]) => tools(bus, env).map((t) => t.name);
  assert.ok(!names({ advisor: off.id, advisorConversation: 1 }).includes('lan_ping'));
  assert.ok(names({ advisor: on.id, advisorConversation: 1 }).includes('lan_scan'));
  assert.ok(names({ agent: 'infra', ticketId: 1 }).includes('lan_ping'));
  assert.ok(!names({ agent: 'lead', ticketId: 1 }).includes('lan_ping'));
  assert.match(advisorProtocol(config, store.get(on.id)), /## Red local[\s\S]*mcp__foreman__lan_scan/);
  assert.doesNotMatch(advisorProtocol(config, store.get(off.id)), /Red local/);
  assert.equal(describeTool('mcp__foreman__lan_ping', { host: '192.168.1.50' }), 'Red local · ping 192.168.1.50');
  assert.equal(describeTool('mcp__foreman__lan_ports', { host: 'raspberrypi.local', ports: [22, 80] }), 'Red local · puertos raspberrypi.local: 22, 80');
});
