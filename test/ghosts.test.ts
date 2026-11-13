import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../src/browser.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { computeMetrics, envUrl, ghostTools, Ghosts, normalizeEnv, normalizeType, type GhostRun, type Study } from '../src/ghosts.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const NO_CHROME = !findChrome() && 'sin Chrome en esta máquina';

/** A project whose «product» is a tiny shop, started by the study's start command. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-ghosts-'));
  const site = join(dir, 'site');
  mkdirSync(site);
  writeFileSync(
    join(site, 'shop.mjs'),
    `import { createServer } from 'node:http';
createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const page = req.url.startsWith('/ramos') ? '<h1>Ramos</h1><p>Rosas · 35 €</p>' : '<h1>Florería</h1><p>Flores a domicilio.</p><a href="/ramos">Ver ramos</a> <a href="https://otra.example/">Fuera</a>';
  res.end('<!doctype html><html><head><title>Florería</title></head><body>' + page + '</body></html>');
}).listen(Number(process.env.FOREMAN_GHOST_PORT), '127.0.0.1');`,
  );
  const fake = join(HERE, 'fake-claude.mjs');
  chmodSync(fake, 0o755);
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', root: site, claudeBin: fake, planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }] }));
  const config = loadConfig(path);
  const bus = new Bus(config);
  const mcp = [process.execPath, '--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path];
  process.env.FAKE_GHOST_START = 'exec node shop.mjs';
  const log = join(dir, 'calls.log');
  process.env.FAKE_CLAUDE_LOG = log;
  return { dir, config, bus, mcp, log };
}

/** Processes working in a folder (Linux only: elsewhere, none). */
function leftovers(dir: string): string[] {
  if (!existsSync('/proc')) return [];
  const out: string[] = [];
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    try {
      if (readlinkSync(`/proc/${pid}/cwd`).startsWith(dir)) out.push(`${pid} ${readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').slice(0, 120)}`);
    } catch {}
  }
  return out;
}

async function until(check: () => boolean, ms = 60_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('tiempo agotado');
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('fantasmas: lo que llega de un modelo o del panel se comprueba', () => {
  const t = normalizeType({ name: '  Con prisa ', goals: [{ goal: 'Comprar', success: 'Ve el pedido' }, { goal: '' }], count: 500, device: 'tablet', patience: 3, model: 'gpt', language: 'xx_YY' });
  assert.deepEqual([t.name, t.goals.length, t.count, t.device, t.patience, t.model, t.language], ['Con prisa', 1, 100, 'desktop', 5, 'haiku', 'es-ES']);
  assert.throws(() => normalizeType({ name: 'Sin objetivos', goals: [] }), /al menos un objetivo/);
  assert.throws(() => normalizeType({ goals: [{ goal: 'x' }] }), /nombre/);
  const env = normalizeEnv({ url: 'http://127.0.0.1:{port}/', start: '', allow: ['https://cdn.example.com/a/b', 'ftp://x', 'nada'], perGhost: true });
  assert.deepEqual(env.allow, ['https://cdn.example.com']);
  assert.equal(env.perGhost, false, 'una copia por fantasma necesita un comando que la levante');
  assert.equal(envUrl(env, 4321), 'http://127.0.0.1:4321/');
  assert.throws(() => envUrl({ ...env, url: 'no es una url' }, null), /no es una dirección web/);
});

test('fantasmas: las cuentas son de Foreman y se comparan con la tanda anterior', () => {
  const types = [normalizeType({ name: 'A', goals: [{ goal: 'Comprar', success: 'x' }], count: 2 })];
  const study = { types } as Study;
  const run = (id: number, result: string, actions: number) =>
    ({ id, typeIdx: 0, status: 'done', actions, verdict: { goals: [{ goal: 'Comprar', result, how: '' }], feeling: '', opinions: [] } }) as unknown as GhostRun;
  const before = [run(1, 'no', 10), run(2, 'rendido', 20)];
  const now = [run(3, 'logrado', 6), run(4, 'logrado', 8)];
  const m = computeMetrics(study, now, () => [], { study, runs: before });
  assert.deepEqual([m.goalsMet, m.goalsTotal, m.avgActions, m.gaveUp], [2, 2, 7, 0]);
  assert.deepEqual(m.compare, [{ type: 'A', goal: 'Comprar', before: '0 de 2', now: '2 de 2' }]);
  assert.equal(computeMetrics(study, before, () => [], null).gaveUp, 1);
});

test('fantasmas: preparar, revisar, lanzar con su copia del producto, el informe, pasarlo al Chat y repetir', { skip: NO_CHROME, timeout: 180_000 }, async () => {
  const { bus, config, mcp, log } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  const sent: { body: string; title: string }[] = [];
  ghosts.toChat = (body, title) => (sent.push({ body, title }), 77);
  try {
    // Preparing: Opus (here, the fake) proposes; the draft waits for the person.
    const s = ghosts.create({ note: 'el alta', total: 3 });
    assert.equal(s.status, 'preparing');
    assert.throws(() => ghosts.create({}), /ya hay una tanda en marcha/);
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    let d = ghosts.store.get(s.id);
    assert.equal(d.status, 'draft', d.error ?? '');
    assert.deepEqual([d.title, d.total, d.types.map((t) => `${t.name}×${t.count}`)], ['Tanda de prueba', 3, ['Con prisa×2', 'Con calma×1']]);
    assert.deepEqual(d.env.allow, ['https://cdn.example.com'], 'solo orígenes web');
    const prep = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((c) => c.ghost?.includes('preparar'));
    assert.equal(prep.cwd, config.root, 'lee el repo');
    const list = (args: string[], flag: string) => {
      const i = args.indexOf(flag);
      const end = args.findIndex((a, k) => k > i && a.startsWith('--'));
      return args.slice(i + 1, end < 0 ? undefined : end);
    };
    assert.deepEqual(list(prep.args, '--allowedTools'), ['Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(wc:*)', 'Bash(git log:*)', 'StructuredOutput'], 'solo lee');
    assert.ok(list(prep.args, '--disallowedTools').includes('Edit'));
    assert.equal(prep.args[prep.args.indexOf('--model') + 1], 'opus');
    assert.match(prep.prompt, /Lo que quiere probar la persona: el alta/);

    // A preparation that fails can be tried again.
    const bad = ghosts.store.create({ title: 'x', note: 'PREPARAR-MAL', total: 2, status: 'preparing' });
    (ghosts as any).prepare(bad.id);
    await until(() => ghosts.store.get(bad.id).status !== 'preparing');
    assert.match(ghosts.store.get(bad.id).error!, /La preparación falló: ha respondido, pero sin la respuesta en el formato pedido/);
    ghosts.remove(bad.id);

    // Reviewing: by hand, and a type rewritten with a phrase.
    d = ghosts.update(s.id, { types: d.types.map((t, i) => ({ ...t, count: i === 0 ? 1 : t.count })), parallel: 3 });
    assert.equal(d.total, 2);
    d = await ghosts.editType(s.id, 1, 'Desconfiada');
    assert.equal(d.types[1].name, 'Desconfiada');
    assert.equal(d.total, 4, 'el tipo reescrito trae su número');
    d = ghosts.update(s.id, { types: d.types.map((t) => ({ ...t, count: 1 })) });
    assert.throws(() => ghosts.update(s.id, { types: [] }) && ghosts.launch(s.id), /ningún tipo/);
    d = ghosts.update(s.id, { types: d.types.map((t) => ({ ...t, count: 1 })) });

    // Launch: the people, the copy of the shop, each ghost with only its browser, then the report.
    ghosts.launch(s.id);
    assert.throws(() => ghosts.update(s.id, { title: 'x' }), /ya no está en borrador/);
    await until(() => ['done', 'failed'].includes(ghosts.store.get(s.id).status), 150_000);
    const done = ghosts.store.get(s.id);
    assert.equal(done.status, 'done', done.error ?? '');
    const runs = ghosts.store.runs(s.id);
    assert.equal(runs.length, 2);
    assert.deepEqual(done.types.map((t) => t.people?.length), [1, 1], 'las personas se quedan en la tanda, para repetirla');
    for (const r of runs) {
      assert.equal(r.status, 'done', r.error ?? '');
      assert.equal(r.verdict!.goals[0].result, 'logrado');
      assert.match(r.verdict!.goals[0].how, /Florería/);
      assert.equal(r.verdict!.feeling, 'Herramientas: mirar,pulsar,escribir,elegir,tecla,desplazar,atras,ir,esperar,anotar,rendirse', 'solo el navegador: nada de Foreman');
      const steps = ghosts.store.steps(r.id);
      assert.deepEqual(steps.map((x) => x.kind), ['action', 'action', 'note']);
      assert.equal(steps[1].title, 'Florería');
      assert.match(steps[1].url, /\/ramos$/);
      assert.ok(steps[0].shot && existsSync(join(ghosts.store.dir(s.id), steps[0].shot)), 'cada paso con su captura');
      assert.equal(r.actions, 2, 'las notas no gastan paciencia');
    }
    // Nothing of theirs is left running: no Chrome, no MCP server (they worked in the ghosts' folders).
    await until(() => leftovers(ghosts.store.dir(s.id)).length === 0, 10_000).catch(() => assert.deepEqual(leftovers(ghosts.store.dir(s.id)), [], 'procesos que quedan'));
    for (const r of runs) assert.ok(!existsSync(join(ghosts.store.dir(s.id), String(r.id), 'chrome.pid')));
    // How each ghost ran: no Claude Code prompt, settings, skills or tools of its own; an empty folder.
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.env?.FOREMAN_GHOST_RUN);
    assert.equal(calls.length, 2);
    for (const c of calls) {
      const at = (f: string) => c.args[c.args.indexOf(f) + 1];
      assert.equal(at('--tools'), '');
      assert.equal(at('--setting-sources'), '');
      assert.ok(c.args.includes('--disable-slash-commands'));
      assert.match(at('--system-prompt'), /^Eres Persona 1, 30 años\./);
      assert.equal(at('--model'), 'haiku');
      assert.match(c.cwd, /ghosts\/\d+\/home\/\d+$/);
      assert.ok(!c.args.includes('--append-system-prompt'));
    }
    // The numbers are Foreman's; findings keep only real ghosts, and their evidence its screenshot.
    assert.deepEqual([done.metrics!.goalsMet, done.metrics!.goalsTotal, done.metrics!.finished], [2, 2, 2]);
    assert.equal(done.headline, 'Probado por 2');
    assert.deepEqual(done.findings[0].runs, runs.map((r) => r.id), 'sin el fantasma 999, que no existe');
    assert.equal(done.findings[0].evidence.length, 1);
    assert.equal(done.findings[0].evidence[0].shot, `${runs[0].id}/2.jpg`, 'la nota del paso 3 enseña la pantalla del paso 2');
    assert.deepEqual(done.actions.map((a) => [a.title, a.findings]), [['Decir qué campo falla', [0]], ['Revisar colores', [1]]]);

    // A report that comes back malformed doesn't take anything down: what makes sense is kept.
    ghosts.store.set(s.id, { summary: 'INFORME-RARO' });
    ghosts.reaggregate(s.id);
    await until(() => ghosts.store.get(s.id).status !== 'aggregating');
    const odd = ghosts.store.get(s.id);
    assert.equal(odd.status, 'done', odd.error ?? '');
    assert.deepEqual(odd.findings.map((f) => [f.title, f.kind, f.runs, f.evidence]), [['Bien', 'friccion', [], []]]);
    assert.deepEqual(odd.actions.map((a) => [a.title, a.findings]), [['Una', []]]);
    ghosts.store.set(s.id, { summary: 'Una floristería.' });
    ghosts.reaggregate(s.id);
    await until(() => ghosts.store.get(s.id).status !== 'aggregating');

    // To the Chat: one, then the rest; with what was seen.
    ghosts.send(s.id, 1);
    assert.match(sent[0].body, /tanda de fantasmas «Tanda de prueba» \(2 usuarios simulados/);
    assert.match(sent[0].body, /### Decir qué campo falla \(prioridad alta\)[\s\S]*\[fallo\] El error no dice qué campo \(2 de 2 fantasmas\)/);
    assert.equal(sent[0].title, 'Fantasmas: Decir qué campo falla');
    assert.throws(() => ghosts.send(s.id, 1), /ya está pasada/);
    const after = ghosts.send(s.id, 'all');
    assert.equal(sent.length, 2);
    assert.doesNotMatch(sent[1].body, /Decir qué campo falla/, 'solo las que faltaban');
    assert.deepEqual(after.actions.map((a) => a.conversationId), [77, 77]);
    assert.throws(() => ghosts.send(s.id, 'all'), /ya están todas pasadas/);

    // Repeating: a draft with the same people, the same environment, and the study it repeats.
    const again = ghosts.rerun(s.id);
    assert.deepEqual([again.status, again.parentId, again.env.start], ['draft', s.id, 'exec node shop.mjs']);
    assert.deepEqual(again.types.map((t) => t.people?.map((p) => p.name)), done.types.map((t) => t.people?.map((p) => p.name)));
    assert.match(again.title, /\(repetición\)$/);
    ghosts.remove(again.id);
    assert.throws(() => ghosts.store.get(again.id), /no existe/);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: el navegador de un fantasma se queda en el producto y se cansa', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const { bus } = setup();
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Tienda</title><h1>Tienda</h1><a href="https://otra.example/">Otra web</a><input aria-label="Nombre"><button onclick="document.title=\'Enviado\'">Enviar</button>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const ghosts = new Ghosts(bus, bus.config, [], () => {});
  const s = ghosts.store.create({ title: 'x', note: '', total: 1, status: 'running', fields: { types: [normalizeType({ name: 'A', goals: [{ goal: 'g', success: 's' }], patience: 5 })], env: normalizeEnv({ url: base }) } });
  const runId = ghosts.store.addRun(s.id, 0, 'A', 1, { name: 'Ana', age: 40, bio: '', quirk: '' });
  ghosts.store.setRun(runId, { entryUrl: base, status: 'running' });
  const list = ghostTools(bus, runId);
  const tool = (name: string) => list.find((t) => t.name === name)!;
  try {
    const seen = await tool('mirar').run!({});
    assert.match(seen, /Pantalla: Tienda — http:\/\/127\.0\.0\.1/);
    assert.match(seen, /\[1\] enlace «Otra web»/);
    assert.match(seen, /\[2\] campo «Nombre» \(vacío\)/);
    assert.match(await tool('pulsar').run!({ ref: 1 }), /Eso te llevaba a otra web \(https:\/\/otra\.example\/\): aquí solo puedes usar el producto\. Sigues donde estabas\.[\s\S]*Pantalla: Tienda/);
    assert.match(await tool('ir').run!({ url: 'https://otra.example/' }), /no pudo|Eso es otra web/);
    assert.match(await tool('escribir').run!({ ref: 2, texto: 'Ana', enviar: false }), /campo «Nombre»: «Ana»/);
    assert.match(await tool('pulsar').run!({ ref: 3 }), /Se te ha acabado la paciencia: después de esto/);
    assert.match(await tool('mirar').run!({}), /^Se te ha acabado la paciencia: no hagas nada más/);
    // Several at once, as Claude Code may call them: one after the other, in order.
    const [noted, looked] = await Promise.all([tool('anotar').run!({ tipo: 'fallo', texto: 'No sé si se envió' }), tool('mirar').run!({})]);
    assert.equal(noted, 'Apuntado. Sigue.');
    assert.match(looked, /paciencia/);
    const steps = ghosts.store.steps(runId);
    assert.deepEqual(steps.map((x) => x.kind), ['action', 'action', 'action', 'action', 'action', 'note']);
    assert.equal(steps[4].title, 'Enviado');
    assert.ok(steps[1].tech.some((t) => t.kind === 'blocked'), 'lo técnico se guarda aparte');
    assert.equal(ghosts.store.run(runId).actions, 5);
    assert.match(await tool('rendirse').run!({ porque: 'Me canso' }), /veredicto/);
    await assert.rejects(tool('mirar').run!({}), /Ya has terminado/);
  } finally {
    server.close();
  }
});

test('fantasmas: cancelar mientras se levanta el entorno lo para, y la tanda queda cancelada', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const { bus, config, mcp } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  try {
    const type = normalizeType({ name: 'A', goals: [{ goal: 'g', success: 's' }], count: 1, people: [{ name: 'Ana', age: 40, bio: '', quirk: '' }] });
    // A copy that never answers.
    const s = ghosts.store.create({ title: 'x', note: '', total: 1, status: 'draft', fields: { types: [type], env: normalizeEnv({ url: 'http://127.0.0.1:{port}/', start: 'exec sleep 300' }) } });
    ghosts.launch(s.id);
    const pidFile = join(ghosts.store.dir(s.id), 'env.log.pid');
    await until(() => existsSync(pidFile));
    const pid = Number(readFileSync(pidFile, 'utf8'));
    ghosts.cancel(s.id);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await until(() => !alive(), 10_000);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(ghosts.store.get(s.id).status, 'cancelled', 'no se vuelve «falló»');
  } finally {
    ghosts.stop();
  }
});
