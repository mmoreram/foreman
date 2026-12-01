import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AdvisorStore } from '../src/advisors.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { Dispatcher, runTools } from '../src/dispatcher.ts';
import { GlobalMachines, hostArgs, isReadOnly, machineSecretsDir, machinesNote, parseCatalog, probeCommand, Machines, MachineSession, MachineStore, readSecret, secretsDir } from '../src/machines.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE_SSH = join(HERE, 'fake-ssh.py');

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-machines-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', claudeBin: join(HERE, 'fake-claude.mjs'), planners: ['lead'], agents: ['lead', 'dev'].map((id) => ({ id, name: id, description: id, prompt: 'x' })) }));
  const home = join(dir, 'home');
  mkdirSync(home);
  chmodSync(FAKE_SSH, 0o755);
  process.env.FOREMAN_SSH_BIN = FAKE_SSH;
  process.env.FOREMAN_SECRETS = join(dir, 'secrets');
  process.env.FAKE_SSH_HOME = home;
  delete process.env.FAKE_SSH_PASSWORD;
  delete process.env.FAKE_SSH_HOSTKEY;
  const config = loadConfig(path);
  const bus = new Bus(config);
  return { dir, path, home, config, bus, store: new MachineStore(bus) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 15_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timeout');
    await sleep(50);
  }
}

const ROLE = 'Una VPS con nginx y la web.';

test('máquinas: los comandos que solo miran, y los que no', () => {
  for (const c of ['ls -la /var/www', 'tail -n 100 /var/log/syslog', 'systemctl status nginx', 'df -h', 'journalctl -u web --no-pager -n 50', 'cd /srv'])
    assert.ok(isReadOnly(c), c);
  for (const c of ['ls\rrm -rf x', 'ls\x0f', 'cat \x1b[A', 'rm -rf /tmp/x', 'ls; rm x', 'cat a > b', 'ls | sh', 'echo $(id)', 'find / -delete', 'journalctl --vacuum-size=1M', 'systemctl restart nginx', 'sudo ls', 'ls\nrm x', ''])
    assert.ok(!isReadOnly(c), c);
  assert.ok(isReadOnly('pm2 list', ['pm2 list']), 'los propios de la máquina');
  // An advisor's queries: a catalog, with the targets the person listed; never a free command.
  const m = { name: 'VPS', advisorCatalog: { services: ['nginx'], logs: ['/var/log/nginx/error.log'], containers: ['web'] } };
  assert.equal(probeCommand(m, 'system'), 'uptime; echo; free -m; echo; df -h -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null || df -h');
  assert.equal(probeCommand(m, 'log', '/var/log/nginx/error.log', 50), 'tail -n 50 /var/log/nginx/error.log');
  assert.equal(probeCommand(m, 'service_logs', 'nginx', 99999), 'journalctl -u nginx --no-pager -n 500');
  assert.throws(() => probeCommand(m, 'log', '/var/www/app/.env'), /no está entre los que la persona deja mirar/);
  assert.throws(() => probeCommand(m, 'service', 'nginx; rm -rf /'), /no está entre/);
  assert.throws(() => probeCommand(m, 'shell', 'ls'), /no existe la consulta/);
  assert.throws(() => parseCatalog({ logs: ['/var/www/app/.env'] }), /nombre de fichero con secretos/);
  assert.throws(() => parseCatalog({ logs: ['/var/log/../../etc/shadow'] }), /«\.\.»|secretos/);
  assert.throws(() => parseCatalog({ services: ['nginx; reboot'] }), /sin espacios/);
  assert.deepEqual(parseCatalog({ services: 'nginx\nnginx\n\npostgresql' }).services, ['nginx', 'postgresql']);
});

test('máquinas: un operador es un agente más, con un id que no choca, y solo él tiene la terminal', () => {
  const { bus, store, config } = setup();
  assert.throws(() => store.save({ name: 'VPS', host: 'root@vps -oProxyCommand=x', role: ROLE }), /sin espacios/);
  assert.throws(() => store.save({ name: 'VPS', host: '-oProxyCommand=x', role: ROLE }), /sin espacios/);
  assert.throws(() => store.save({ name: 'VPS', host: 'vps', role: '' }), /papel/);
  assert.throws(() => store.save({ name: 'VPS', host: 'vps', user: 'root -oX', role: ROLE }), /usuario/);
  const m = store.save({ name: 'VPS', host: 'deploy@vps.example.com:2222', role: ROLE });
  assert.deepEqual([m.user, m.host], ['deploy', 'vps.example.com:2222'], 'usuario@host: el usuario va a su campo');
  assert.deepEqual(hostArgs(m.host, m.user), ['-p', '2222', 'deploy@vps.example.com']);
  assert.deepEqual(hostArgs('mi-vps', null), ['mi-vps'], 'un alias, tal cual');
  assert.equal(store.save({ ...m, host: 'otro@vps.example.com', user: 'admin' }).user, 'admin', 'el usuario escrito gana');
  assert.equal(store.save({ ...m, user: '' }).user, null, 'sin usuario: el de ~/.ssh/config');
  assert.deepEqual([m.mode, m.model, m.tmux, m.autostart], ['ask', 'sonnet', true, true], 'por defecto, pide permiso');
  assert.equal(store.save({ name: 'Dev', host: 'dev', role: ROLE }).id, 'dev-2', 'dev es un agente');
  const op = config.agents.find((a) => a.id === 'vps')!;
  assert.equal(op.machine, 'vps');
  // A new Bus on the same file sees it too (an MCP server's).
  assert.ok(new Bus(config).config.agents.some((a) => a.id === 'vps'));
  // A database from before the user had its own field: «root@host» splits when it opens. (A machine
  // that still lives only in the project: one of Foreman's takes its connection from Foreman.)
  GlobalMachines.open()!.remove('dev-2');
  bus.db.exec('ALTER TABLE machines DROP COLUMN user');
  bus.db.prepare("UPDATE machines SET host = 'root@vieja.test' WHERE id = 'dev-2'").run();
  const old = new MachineStore(new Bus(config)).get('dev-2');
  assert.deepEqual([old.user, old.host], ['root', 'vieja.test']);

  const t = ticket(bus, { from: 'human', to: 'vps' });
  const names = (agent: string) => tools(bus, { agent, ticketId: t.id }).map((x) => x.name);
  assert.ok(names('vps').includes('terminal_run'));
  assert.ok(!names('dev').some((n) => n.startsWith('terminal_')), 'los demás no la tienen');

  // Everyone else hears which machines there are and that the way to them is a ticket to the operator.
  assert.match(machinesNote(bus), /- VPS \((\w+@)?vps\.example\.com:2222\): su operador es «vps»\.[\s\S]*create_ticket[\s\S]*No le pidas a la persona acceso por SSH/);
  const own = runTools(config, op, ['mcp__foreman__*'], true);
  assert.equal(own.permissionMode, 'dontAsk');
  assert.ok(!own.allowed.includes('Bash') && own.disallowed.includes('Bash'), 'sin Bash en local');
  const other = runTools(config, config.agents.find((a) => a.id === 'dev')!, ['mcp__foreman__*'], true);
  assert.ok(other.disallowed.includes('Bash(ssh:*)') && other.disallowed.some((r) => r.startsWith('Read(/') && r.includes('secrets')), 'los demás, sin ssh ni secretos');
  assert.ok(!runTools(config, config.agents.find((a) => a.id === 'dev')!, [], false).disallowed.includes('Bash(ssh:*)'), 'sin máquinas, nada cambia');

  store.remove(config, 'dev-2');
  assert.ok(!config.agents.some((a) => a.id === 'dev-2'));
});

test('máquinas: en «Pide permiso», un comando que cambia algo espera a la persona; «Ejecutar» lo deja listo y el ticket espera a la máquina', async () => {
  const { bus, store } = setup();
  store.save({ name: 'VPS', host: 'vps', role: ROLE });
  const t = ticket(bus, { from: 'human', to: 'vps' });
  bus.startRun(t.id);
  const run = (args: Record<string, unknown>) => tools(bus, { agent: 'vps', ticketId: t.id }).find((x) => x.name === 'terminal_run')!.run!(args);
  await assert.rejects(run({ command: 'systemctl restart nginx' }), /why/);
  const text = await run({ command: 'systemctl restart nginx', why: 'La web no responde y nginx está colgado.' });
  assert.match(text, /Pendiente de aprobación/);
  const asked = bus.messages(t.id).at(-1)!;
  assert.deepEqual([asked.kind, asked.options, bus.ticket(t.id).status], ['question', ['Ejecutar', 'No ejecutar'], 'waiting']);
  assert.match(asked.body, /systemctl restart nginx/);
  bus.finishRun(bus.runs(t.id)[0].id, { status: 'ok' });
  assert.equal(bus.ticket(t.id).status, 'waiting', 'sigue esperando a la persona');

  bus.answer({ ticketId: t.id, body: 'Ejecutar' });
  const c = store.command(asked.approval!);
  assert.equal(c.status, 'approved');
  assert.deepEqual([bus.ticket(t.id).status, bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], ['doing', 'machine', false], 'no despierta hasta que acabe');
  assert.deepEqual(bus.runnable().map((x) => x.id), [], 'nadie lo coge mientras');
  bus.machineCommandDone(t.id, 'Código de salida: 0');
  assert.deepEqual([bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], [null, true], 'y entonces despierta');

  // «No ejecutar»: rejected, and the operator hears the answer.
  bus.startRun(t.id);
  await run({ command: 'rm -rf /var/cache/web', why: 'Limpiar la caché.' });
  const second = bus.messages(t.id).at(-1)!.approval!;
  bus.answer({ ticketId: t.id, body: 'No ejecutar\nAntes mira cuánto ocupa.' });
  assert.equal(store.command(second).status, 'rejected');
  assert.notEqual(bus.ticket(t.id).status, 'waiting', 'vuelve al operador con la respuesta');
  assert.equal(bus.messages(t.id).at(-1)!.kind, 'answer');

  // Files need the person too.
  bus.startRun(t.id);
  const upload = tools(bus, { agent: 'vps', ticketId: t.id }).find((x) => x.name === 'terminal_upload')!.run!;
  await assert.rejects(upload({ local: 'a', remote: 'b' }), /why/);
  assert.match(await upload({ local: 'a', remote: 'b', why: 'Para desplegarlo.' }), /Pendiente de aprobación/);
  assert.equal(store.command(bus.messages(t.id).at(-1)!.approval!).status, 'pending');

  await assert.rejects(run({ command: 'ls\rrm -rf /', why: 'x' }), /caracteres de control/, 'nada escondido tras un \\r');
  store.save({ ...store.get('vps'), mode: 'look' });
  await assert.rejects(run({ command: 'rm x', why: 'x' }), /Solo mirar/);
});

test('máquinas: la sesión con ssh, los comandos del operador por la cola, y la carpeta que se conserva', async () => {
  const { bus, store, config, home } = setup();
  store.save({ name: 'VPS', host: 'root@vps.test', role: ROLE, tmux: false, mode: 'free' });
  const hub = new Machines(bus, config, () => {});
  hub.start(false);
  const s = hub.session('vps');
  s.connect();
  try {
    await until(() => s.state === 'on');
    const t = ticket(bus, { from: 'human', to: 'vps' });
    const tool = (name: string) => tools(bus, { agent: 'vps', ticketId: t.id }).find((x) => x.name === name)!.run!;
    let out = await tool('terminal_run')({ command: 'mkdir -p web && cd web && echo hola; false' });
    assert.match(out, /Código de salida: 1/);
    assert.match(out, /hola/);
    out = await tool('terminal_run')({ command: 'pwd' });
    assert.match(out, /\/home\/web/, 'sigue en la carpeta del anterior');
    assert.doesNotMatch(out, /__fm/, 'sin el marcador');
    assert.match(await tool('terminal_status')({}), /Teclado: tuyo/);

    // The person takes the keyboard: the operator waits.
    s.input('echo yo\r');
    assert.equal(s.control, 'human');
    // Its ticket waits for the console (not stopped for nothing), and the person hears it's needed.
    bus.startRun(t.id);
    await assert.rejects(tool('terminal_run')({ command: 'pwd' }), /la persona está usando la consola. Foreman le ha avisado[\s\S]*termina tu turno/);
    assert.equal(bus.ticket(t.id).awaiting, 'machine');
    assert.deepEqual(s.view().wanted?.tickets, [t.id]);
    s.setControl('agent');
    assert.equal(s.view().wanted, null);
    assert.deepEqual([bus.ticket(t.id).awaiting, bus.ticket(t.id).wake], [null, true], 'devuelta la consola, se despierta');
    assert.match(bus.messages(t.id).at(-1)!.body, /te ha devuelto la consola de VPS/);
    bus.finishRun(bus.runs(t.id)[0].id, { status: 'ok' });
    out = await tool('terminal_run')({ command: 'pwd' });
    assert.match(out, /La persona usó la consola/);

    // Files: from the repo (not git's or Foreman's), and downloads only into their own folder.
    writeFileSync(join(config.root, 'nota.txt'), 'hola máquina');
    assert.match(await tool('terminal_upload')({ local: 'nota.txt', remote: 'subido/nota.txt' }), /Subido/);
    await assert.rejects(tool('terminal_upload')({ local: '../fuera.txt', remote: 'x' }), /no existe|dentro del repo/);
    assert.match(await tool('terminal_download')({ remote: 'subido/nota.txt', local: 'logs/bajada.txt' }), /Bajado/);
    assert.equal(readFileSync(join(dirname(config.db), 'descargas', 'vps', 'logs', 'bajada.txt'), 'utf8'), 'hola máquina');
    await assert.rejects(tool('terminal_download')({ remote: 'subido/nota.txt', local: '../../foreman.json' }), /sin «\.\.»/);

    // At the prompt, only Ctrl+C outside «Libre».
    store.save({ ...store.get('vps'), mode: 'ask' });
    await assert.rejects(tool('terminal_send')({ ctrl: 'o' }), /solo puedes mandar Ctrl\+C/);
    await assert.rejects(tool('terminal_send')({ text: 'ls', enter: false }), /solo puedes mandar Ctrl\+C/);
    await tool('terminal_send')({ ctrl: 'c' });
    // A command that only looks ran without approval: nothing can be typed into it (a pager's «!» runs anything), only Ctrl+C.
    assert.match(await tool('terminal_run')({ command: 'tail -f ../subido/nota.txt', timeout_seconds: 5 }), /Sigue en marcha/);
    await assert.rejects(tool('terminal_send')({ text: '!rm -rf web', enter: true }), /sin aprobación/);
    await assert.rejects(tool('terminal_send')({ ctrl: 'z' }), /sin aprobación/);
    await tool('terminal_send')({ ctrl: 'c' });
    // Cut with Ctrl+C, bash drops the rest of the line: Foreman takes the prompt coming back as the end.
    await until(() => !s.busy);
    store.save({ ...store.get('vps'), mode: 'free' });

    // An advisor: sees how it is and what was done, with secrets struck out; queries the catalog where the person allows it; and loses the web.
    const advisors = new AdvisorStore(bus);
    const adv = advisors.save({ name: 'Negocio', role: 'x' });
    const conv = advisors.start(adv.id, 'mira la VPS');
    const advTool = (name: string) => tools(bus, { advisor: adv.id, advisorConversation: conv.id }).find((x) => x.name === name)!;
    const call = (name: string, a: Record<string, unknown>) => {
      const t = advTool(name);
      return t.run ? t.run(a) : Promise.resolve(t.call(a));
    };
    assert.match(await call('machines_list', {}), /vps — VPS \(root@vps\.test\)[\s\S]*Solo puedes verla/);
    assert.deepEqual(advisors.tainted(conv.id), [], 'la lista no toca la máquina');
    await tool('terminal_run')({ command: 'echo DB_PASSWORD=hunter2' });
    const log = await call('machine_log', { machine: 'VPS' });
    assert.match(log, /operador, ticket #\d+: echo DB_PASSWORD=\[tachado\]/);
    assert.ok(!log.includes('hunter2'), 'tachado');
    assert.deepEqual(advisors.tainted(conv.id), ['VPS'], 'desde aquí, sin web');
    assert.match(await call('machine_look', { machine: 'vps' }), /Conexión: conectada[\s\S]*Lo que se ve en la consola/);
    await assert.rejects(call('machine_query', { machine: 'vps', probe: 'system' }), /no deja a los consejeros/);
    store.save({ ...store.get('vps'), advisorsLook: true, advisorCatalog: { logs: [join(home, 'web', 'app.log')] } });
    writeFileSync(join(home, 'web', 'app.log'), 'arrancado\nAPI_KEY=abc123secret\nlisto\n');
    const screenBefore = s.screen().length;
    const q = await call('machine_query', { machine: 'vps', probe: 'log', target: join(home, 'web', 'app.log'), lines: 2 });
    assert.match(q, /Código de salida: 0\nAPI_KEY=\[tachado\]\nlisto/);
    assert.doesNotMatch(s.screen().slice(screenBefore), /tail -n/, 'no pasa por la consola del operador');
    await assert.rejects(call('machine_query', { machine: 'vps', probe: 'log', target: '/etc/passwd' }), /no está entre/);
    await assert.rejects(call('machine_query', { machine: 'vps', command: 'free -h' }), /ya no ejecuta comandos: elige una consulta del catálogo en «probe» \(system, /);
    await assert.rejects(call('machine_query', { machine: 'vps', probe: 'service', target: 'nginx' }), /ningún servicio/);
    assert.match(await call('machine_log', { machine: 'vps', limit: 1 }), /consejero negocio: consulta log/);
    assert.ok(!tools(bus, { agent: 'dev', ticketId: t.id }).some((x) => x.name === 'machine_query'), 'los agentes de la crew no');
  } finally {
    hub.stop();
  }
});

test('máquinas: la contraseña se pide en la consola, Foreman la guarda y la escribe por el operador', async () => {
  const { home, store, config } = setup();
  process.env.FAKE_SSH_PASSWORD = 's3creta';
  store.save({ name: 'VPS', host: 'root@vps.test', role: ROLE, tmux: false, mode: 'free' });
  const s = new MachineSession(store.get('vps'), config, () => {});
  s.connect();
  try {
    await until(() => s.state === 'needs-password');
    assert.equal(s.view().user, 'root');
    s.setPassword('mala', false);
    await until(() => s.state === 'needs-password' && !!s.detail);
    assert.match(s.detail!, /no vale/);
    s.setPassword('mala', true);
    await until(() => s.state === 'needs-password' && !s.view().hasPassword);
    assert.equal(readSecret(config, 'vps').password, undefined, 'una que no deja entrar no se guarda');
    // The machine only lets «admin» in: the right password with the wrong user doesn't do either.
    process.env.FAKE_SSH_USER = 'admin';
    s.setPassword('s3creta', false);
    await until(() => s.state === 'needs-password' && /«root»/.test(s.detail ?? ''));
    s.machine = store.save({ ...store.get('vps'), user: 'admin' });
    assert.equal(s.view().user, 'admin');
    s.setPassword('s3creta', true);
    await until(() => s.state === 'on');
    const file = join(machineSecretsDir(), 'vps.json');
    assert.equal(statSync(file).mode & 0o777, 0o600, 'solo la persona puede leerlo');
    assert.equal(readSecret(config, 'vps').password, 's3creta');
    // sudo's prompt (the one with this command's nonce): Foreman types it, and it shows nowhere.
    writeFileSync(join(home, 'esperada'), 's3creta');
    const r = await s.run(1, `bash -c 'read -s -p "$SUDO_PROMPT" p; echo; [ "$p" = "$(cat esperada)" ] && echo correcta'`, 15_000);
    assert.match(r.output, /correcta/);
    assert.doesNotMatch(s.screen(), /s3creta/, 'ni en la consola');
    // Any other «Password:» could be fishing for it: stopped, not answered.
    const fish = await s.run(2, `bash -c 'read -p "[sudo] password for root: " p; echo "[$p]" > pescada'`, 3_000);
    assert.deepEqual([fish.done, fish.exitCode], [true, 130], 'parado, y no se queda colgado');
    await until(() => /no es la de sudo/.test(s.screen()));
    assert.ok(!existsSync(join(home, 'pescada')) || !readFileSync(join(home, 'pescada'), 'utf8').includes('s3creta'));
    s.forgetPassword();
    assert.equal(readSecret(config, 'vps').password, undefined);
  } finally {
    s.disconnect();
    delete process.env.FAKE_SSH_PASSWORD;
    delete process.env.FAKE_SSH_USER;
  }
});

test('máquinas: una máquina nueva no entra hasta confiar en su huella', async () => {
  const { dir, store, config } = setup();
  const key = join(dir, 'hostkey');
  spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', key, '-q']);
  const pub = readFileSync(`${key}.pub`, 'utf8').trim().split(' ').slice(0, 2).join(' ');
  process.env.FAKE_SSH_HOSTKEY = pub;
  const scan = join(dir, 'keyscan');
  writeFileSync(scan, `#!/bin/sh\necho "vps.test ${pub}"\n`);
  chmodSync(scan, 0o755);
  process.env.FOREMAN_SSH_KEYSCAN = scan;
  store.save({ name: 'VPS', host: 'root@vps.test', role: ROLE, tmux: false });
  const s = new MachineSession(store.get('vps'), config, () => {});
  s.connect();
  try {
    await until(() => s.state === 'unknown-host');
    assert.match(s.hostKeys!.join('\n'), /SHA256:.*ED25519/);
    s.trustHost();
    await until(() => s.state === 'on');
    assert.ok(existsSync(join(dir, 'secrets', 'known_hosts')), 'en el known_hosts de Foreman, no en el de la persona');
  } finally {
    s.disconnect();
    delete process.env.FAKE_SSH_HOSTKEY;
    delete process.env.FOREMAN_SSH_KEYSCAN;
  }
});

test('máquinas: la ejecución de un operador lleva su protocolo y solo sus herramientas; la de otro agente, sin ssh', async () => {
  const { bus, store, config, path, dir } = setup();
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  store.save({ name: 'VPS', host: 'root@vps.test', role: ROLE });
  const a = ticket(bus, { from: 'human', to: 'vps', title: 'Mira los logs' });
  const b = ticket(bus, { from: 'human', to: 'dev', title: 'Otra cosa' });
  bus.setConcurrency(2);
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  const d = new Dispatcher(bus, config, mcp, () => {});
  d.start(100);
  try {
    await until(() => existsSync(log) && readFileSync(log, 'utf8').trim().split('\n').length >= 2, 30_000);
  } finally {
    d.stop();
    delete process.env.FAKE_CLAUDE_LOG;
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const op = calls.find((c) => c.agent === 'vps')!;
  const other = calls.find((c) => c.agent === 'dev')!;
  assert.match(op.system, /Tu máquina: VPS/);
  assert.match(op.system, /Pide permiso/);
  assert.ok(op.disallowed.includes('Bash') && !op.allowed.includes('Bash'));
  assert.deepEqual(Object.keys(op.mcp), ['foreman'], 'solo el servidor de Foreman');
  assert.equal(op.subagents, null);
  assert.ok(other.disallowed.includes('Bash(ssh:*)'));
  assert.doesNotMatch(other.system, /Tu máquina/);
  void a, void b;
});

test('máquinas: Acceso cambia cómo entra Foreman, siempre probándolo antes, sin cortar la conexión abierta', async () => {
  const { dir, home, store, config } = setup();
  const keys = join(dir, 'userssh');
  mkdirSync(keys);
  spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'yo@casa', '-f', join(keys, 'nestor'), '-q']);
  spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', 'frase', '-C', 'cifrada', '-f', join(keys, 'cifrada'), '-q']);
  writeFileSync(join(keys, 'suelta.pub'), 'ssh-ed25519 AAAA sin-privada');
  process.env.FOREMAN_SSH_DIR = keys;
  process.env.FAKE_SSH_KEYAUTH = '1';
  process.env.FAKE_SSH_PASSWORD = 's3creta';
  store.save({ name: 'VPS', host: 'root@vps.test', role: ROLE, tmux: false });
  const s = new MachineSession(store.get('vps'), config, () => {});
  s.connect();
  try {
    await until(() => s.state === 'needs-password');
    s.setPassword('s3creta', true);
    await until(() => s.state === 'on');
    let a = await s.access();
    assert.equal(a.method, 'default');
    assert.deepEqual(a.keys.map((k) => [k.name, k.encrypted, k.installed]), [['cifrada', true, false], ['nestor', false, false]], 'solo las que tienen su privada');
    assert.equal(a.foremanKey, null);

    // Not on the machine yet: the test fails and nothing changes (it can't sneak in with the password).
    await assert.rejects(s.setAccess({ method: 'own', key: join(keys, 'nestor') }, store), /No ha cambiado nada: la máquina no deja entrar como «root» con tu clave nestor/);
    assert.equal(store.get('vps').authMethod, null);
    await assert.rejects(s.setAccess({ method: 'own', key: '/etc/passwd' }, store), /no está en tu ~\/\.ssh/);
    await s.installKey(join(keys, 'nestor'));
    a = await s.access();
    assert.equal(a.keys.find((k) => k.name === 'nestor')!.installed, true);
    await s.setAccess({ method: 'own', key: join(keys, 'nestor') }, store);
    assert.deepEqual([store.get('vps').authMethod, store.get('vps').authKey], ['own', join(keys, 'nestor')]);
    assert.equal(s.state, 'on', 'la conexión abierta sigue');

    // A key with a passphrase: asked for, tried, kept.
    await s.installKey(join(keys, 'cifrada'));
    await assert.rejects(s.setAccess({ method: 'own', key: join(keys, 'cifrada') }, store), /tiene frase de paso/);
    await assert.rejects(s.setAccess({ method: 'own', key: join(keys, 'cifrada'), passphrase: 'mala' }, store), /No ha cambiado nada/);
    await s.setAccess({ method: 'own', key: join(keys, 'cifrada'), passphrase: 'frase', remember: true }, store);
    assert.equal(readSecret(config, 'vps').passphrase, 'frase');

    // Foreman's own key: made and put on the machine; it can't be taken out while it's the way in.
    await assert.rejects(s.setAccess({ method: 'foreman' }, store), /aún no tiene clave/);
    await s.installKey('foreman');
    await s.setAccess({ method: 'foreman' }, store);
    assert.equal(readSecret(config, 'vps').passphrase, undefined, 'la frase de paso ya no hace falta');
    await assert.rejects(s.removeForemanKey(), /ahora entra con ella/);
    await s.setAccess({ method: 'password' }, store);
    await s.removeForemanKey();
    assert.equal(readSecret(config, 'vps').key, undefined);
    assert.ok(!readFileSync(join(home, '.ssh', 'authorized_keys'), 'utf8').includes('foreman-vps'), 'fuera de la máquina');
    assert.ok(readFileSync(join(home, '.ssh', 'authorized_keys'), 'utf8').includes('yo@casa'), 'las demás, intactas');

    // The next connection uses the one chosen: with its key it gets in even if the password changed.
    await s.setAccess({ method: 'own', key: join(keys, 'nestor') }, store);
    process.env.FAKE_SSH_PASSWORD = 'otra';
    s.disconnect();
    await until(() => s.state === 'off');
    s.connect();
    await until(() => s.state === 'on');
    assert.match(s.view().access, /tu clave nestor/);
  } finally {
    s.disconnect();
    for (const k of ['FOREMAN_SSH_DIR', 'FAKE_SSH_KEYAUTH', 'FAKE_SSH_PASSWORD']) delete process.env[k];
  }
});

test('máquinas: «Desconectar de todo» y «Bloquear» cierran la conexión de cada proyecto; bloqueada, nadie se conecta hasta desbloquearla', async () => {
  const { bus, store, config, dir } = setup();
  store.save({ name: 'VPS', host: 'root@vps.test', role: ROLE, tmux: false, mode: 'free' });
  // A second project with the same machine (Foreman's machines are shared through its secrets folder).
  const other = join(dir, 'otro');
  mkdirSync(other);
  writeFileSync(join(other, 'foreman.json'), JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'lead', description: 'x', prompt: 'x' }] }));
  const config2 = loadConfig(join(other, 'foreman.json'));
  const bus2 = new Bus(config2);
  new MachineStore(bus2).save({ machine: 'vps', role: ROLE, mode: 'look' });
  const hubs = [new Machines(bus, config, () => {}), new Machines(bus2, config2, () => {})];
  hubs.forEach((h) => h.start(false));
  const g = GlobalMachines.open()!;
  try {
    const [a, b] = hubs.map((h) => h.session('vps'));
    a.connect();
    b.connect();
    await until(() => a.state === 'on' && b.state === 'on');

    // «Desconectar de todo»: each project's connection, the assignments stay.
    assert.deepEqual(hubs.map((h) => h.disconnect('vps')), [true, true]);
    await until(() => a.state === 'off' && b.state === 'off');
    assert.equal(store.get('vps').id, 'vps', 'sigue asignada');
    a.connect();
    await until(() => a.state === 'on');

    // «Bloquear»: locked, then every connection closed.
    g.setLocked('vps', true);
    hubs.forEach((h) => h.disconnect('vps'));
    await until(() => a.state === 'off');
    assert.equal(store.get('vps').locked, true);
    a.connect();
    b.connect();
    assert.deepEqual([a.state, b.state], ['off', 'off'], 'bloqueada, no se conecta nadie');
    assert.equal(hubs[1].views()[0].session.locked, true);
    assert.match(a.view().detail ?? '', /bloqueada/);
    // Its operator hears it plainly, without going round it.
    const t = ticket(bus, { from: 'human', to: 'vps' });
    await assert.rejects(tools(bus, { agent: 'vps', ticketId: t.id }).find((x) => x.name === 'terminal_run')!.run!({ command: 'pwd' }), /bloqueada/);

    // «Desbloquear»: it connects again.
    g.setLocked('vps', false);
    a.connect();
    await until(() => a.state === 'on');
    assert.equal(a.view().locked, false);
  } finally {
    hubs.forEach((h) => h.stop());
  }
});

test('máquinas: un machines.db de antes del bloqueo se abre con todas desbloqueadas', () => {
  const { dir } = setup();
  const path = join(dir, 'viejo.db');
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE machines (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, host TEXT NOT NULL, user TEXT, tmux INTEGER NOT NULL DEFAULT 1, auth_method TEXT, auth_key TEXT, created_at TEXT NOT NULL)");
  db.exec("INSERT INTO machines VALUES ('vps', 'VPS', '#3d6b8a', 'vps.test', 'root', 1, NULL, NULL, '2026-11-17T00:00:00Z')");
  db.close();
  process.env.FOREMAN_MACHINES_DB = path;
  try {
    const g = GlobalMachines.open()!;
    assert.equal(g.get('vps')!.locked, false);
    g.setLocked('vps', true);
    assert.equal(g.get('vps')!.locked, true);
  } finally {
    delete process.env.FOREMAN_MACHINES_DB;
  }
});
