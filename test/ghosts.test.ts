import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../src/browser.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig, parseGhosts } from '../src/config.ts';
import { GhostBrowser } from '../src/ghost-browser.ts';
import { GhostProfiles } from '../src/ghost-profiles.ts';
import { computeMetrics, declaredEnv, ghostSystem, pickPeople, SIMULATION_STANDARD, envUrl, ghostTools, Ghosts, normalizeEnv, normalizeReview, normalizeType, readinessOf, transcript, type GhostRun, type GhostStep, type Study } from '../src/ghosts.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const NO_CHROME = !findChrome() && 'sin Chrome en esta máquina';

/** A project whose «product» is a tiny shop, started by the study's start command. */
function setup(extra: Record<string, unknown> = {}) {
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
  writeFileSync(path, JSON.stringify({ db: 'bus.db', root: site, claudeBin: fake, planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }], ...extra }));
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

/** Two accepted profiles, as the person would define them. */
function twoProfiles(bus: Bus) {
  const profiles = new GhostProfiles(bus);
  const goals = [{ goal: 'Mirar ramos', success: 'Ve los ramos' }];
  const a = profiles.create({ name: 'Con prisa', description: 'Quiere flores ya', limitations: ['movil'], goals });
  const b = profiles.create({ name: 'Con calma', description: 'Compara antes de comprar', goals });
  return { profiles, a, b };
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
  // Where those that didn't get it stopped, and the technical errors repeated across ghosts.
  const step = (runId: number, n: number, url: string, tech: { kind: string; text: string }[] = []) =>
    ({ id: n, runId, n, kind: 'action', action: 'pulsar', detail: '', url, title: 'Pago', shot: null, tech, noteKind: null, createdAt: '' }) as unknown as GhostStep;
  const steps: Record<number, GhostStep[]> = {
    1: [step(1, 1, 'http://x/'), step(1, 2, 'http://x/pago?id=4', [{ kind: 'http', text: '500 /api/pago/41' }])],
    2: [step(2, 1, 'http://x/pago', [{ kind: 'http', text: '500 /api/pago/77' }, { kind: 'blocked', text: 'otra web' }])],
  };
  const withReview = before.map((r, i) => ({ ...r, review: i === 0 ? { consistent: false } : null })) as unknown as GhostRun[];
  const b = computeMetrics(study, withReview, (id) => steps[id] ?? [], null);
  assert.deepEqual(b.stops, [{ where: '/pago (Pago)', n: 2, runs: [1, 2] }]);
  assert.deepEqual(b.techTop, [{ text: 'http: # /api/pago/#', n: 2, runs: [1, 2] }]);
  assert.equal(b.doubtful, 1);
});

test('fantasmas: el modo simulación del proyecto, lo que falta y la ficha de cada fantasma', () => {
  // The block in foreman.json is checked.
  assert.equal(parseGhosts(undefined), null);
  assert.throws(() => parseGhosts({ start: 'x' }), /ghosts.url/);
  assert.throws(() => parseGhosts({ url: 'http://a/', perGhost: 'sí' }), /perGhost/);
  assert.throws(() => parseGhosts([]), /tiene que ser un objeto/);
  const g = parseGhosts({ url: 'http://127.0.0.1:{port}/', start: 'npm run sim', data: 'Cuenta: demo@example.com' })!;
  const env = declaredEnv(g);
  assert.deepEqual([env.declared, env.data, env.start], [true, 'Cuenta: demo@example.com', 'npm run sim']);
  // Without an isolated copy and without the project vouching for the URL, it is not ready.
  const guess = normalizeEnv({ url: 'https://producto.example/', declared: true });
  assert.equal(guess.declared, true);
  const loose = { ...guess, declared: false };
  const r = readinessOf(loose, [{ text: 'Sin tarjeta de pruebas', blocking: false, source: 'opus' }, { text: 'viejo', blocking: true, source: 'foreman' }]);
  assert.equal(r.ready, false);
  assert.deepEqual(r.missing.map((m) => [m.source, m.blocking]), [['foreman', true], ['foreman', false], ['opus', false]], 'lo de Foreman se recalcula; lo de Opus se queda');
  assert.equal(readinessOf({ ...guess, declared: true }, []).ready, true, 'una dirección que declara el proyecto vale sin copia');
  assert.equal(readinessOf({ ...loose, start: 'npm start' }, []).ready, true);
  // A ghost's report, checked: one per goal, kinds and steps that make sense, at most three proposals.
  const review = normalizeReview(
    { summary: 's', goals: [{ result: 'rarísimo', expected: 'e', received: 'r', steps: [3, 0, 'x'] }], issues: [{ kind: 'x', text: 't', step: -2 }, { text: '' }], consistent: false, proposals: ['a', 'b', 'c', 'd'] },
    [{ goal: 'Comprar', success: 'ok' }, { goal: 'Pagar', success: 'ok' }],
  )!;
  assert.deepEqual(review.goals.map((x) => [x.goal, x.result, x.steps]), [['Comprar', 'no', [3]], ['Pagar', 'no', []]]);
  assert.deepEqual(review.issues, [{ kind: 'friccion', text: 't', step: null }]);
  assert.deepEqual([review.consistent, review.proposals.length], [false, 3]);
  assert.equal(normalizeReview(null, []), null);
  // A long visit keeps its start and its end (where it gave up).
  const many = Array.from({ length: 400 }, (_, i) => ({ id: i, runId: 1, n: i + 1, kind: i === 399 ? 'end' : 'action', action: 'pulsar', detail: `[${i}]`, url: 'http://x/', title: 'X', shot: null, tech: [], noteKind: null, createdAt: '' }) as unknown as GhostStep);
  const t = transcript(many, 4000);
  assert.ok(t.length < 4200);
  assert.match(t, /^1\. pulsar \[0\]/);
  assert.match(t, /400\. se rinde/);
  assert.match(t, /caracteres del medio sin enseñar/);
});

test('fantasmas: el estándar del modo simulación es uno: el código, la spec y el contrato de los agentes lo dicen igual', () => {
  const spec = readFileSync(join(HERE, '../specs/fantasmas.md'), 'utf8');
  const section = spec.slice(spec.indexOf('### Cómo preparar un proyecto para los fantasmas'), spec.indexOf('### Los campos'));
  assert.ok(section.length > 100, 'la spec tiene la sección');
  const titles = [...section.matchAll(/^\d+\. \*\*(.+?)\.\*\*/gm)].map((m) => m[1]);
  assert.deepEqual(titles, SIMULATION_STANDARD.map((x) => x.title), 'los mismos puntos, en el mismo orden');
  const contract = readFileSync(join(HERE, '../docs/contract.md'), 'utf8');
  assert.match(contract, /## Fantasmas[\s\S]*\.\.\/specs\/fantasmas\.md[\s\S]*Cómo preparar un proyecto para los fantasmas/);
});

test('fantasmas: con el modo simulación declarado, Opus lo comprueba pero no lo cambia; sin copia aislada no se lanza', async () => {
  const { bus, config } = setup({ ghosts: { url: 'http://127.0.0.1:{port}/', start: 'exec node shop.mjs', data: 'Cuenta: demo@example.com', notes: 'Del proyecto.' } });
  const ghosts = new Ghosts(bus, config, [], () => {});
  try {
    process.env.FAKE_GHOST_START = 'algo que Opus se ha inventado';
    const { a } = twoProfiles(bus);
    const s = ghosts.create({ profiles: [{ id: a.id, count: 2 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    const d = ghosts.store.get(s.id);
    assert.equal(d.status, 'draft', d.error ?? '');
    const prep = readFileSync(process.env.FAKE_CLAUDE_LOG!, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.ghost?.includes('preparar')).at(-1);
    assert.match(prep.prompt, /cumple el estándar de Foreman para el modo simulación:\n   1\. Una copia aislada/);
    assert.match(prep.prompt, /"start": "exec node shop\.mjs"/);
    assert.deepEqual([d.env.declared, d.env.start, d.env.data], [true, 'exec node shop.mjs', 'Cuenta: demo@example.com']);
    assert.equal(d.env.notes, 'Del proyecto.\n\nAislada.');
    assert.deepEqual(d.readiness!.missing.map((m) => m.text), ['No hay tarjeta de pruebas.']);
    assert.equal(d.readiness!.ready, true);
    // The panel can't make an environment «declared».
    const edited = ghosts.update(s.id, { env: { ...d.env, start: '', declared: true } });
    assert.equal(edited.env.declared, true, 'sigue siendo el del proyecto');
    // A guessed one, without an isolated copy: «Lanzar» says what is missing, «Lanzar igualmente» goes on.
    ghosts.store.set(s.id, { env: { ...d.env, start: '', declared: false } });
    assert.throws(() => ghosts.launch(s.id), /no está listo: No hay una copia aislada/);
  } finally {
    process.env.FAKE_GHOST_START = 'exec node shop.mjs';
    ghosts.stop();
  }
});

test('fantasmas: preparar, revisar, lanzar con su copia del producto, el informe, pasarlo al Chat y repetir', { skip: NO_CHROME, timeout: 180_000 }, async () => {
  const { bus, config, mcp, log } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  const sent: { body: string; title: string }[] = [];
  ghosts.toChat = (body, title) => (sent.push({ body, title }), 77);
  try {
    // Preparing: Opus (here, the fake) proposes; the draft waits for the person.
    const { a, b } = twoProfiles(bus);
    const s = ghosts.create({ note: 'el alta', profiles: [{ id: a.id, count: 2 }, { id: b.id, count: 1 }] });
    assert.equal(s.status, 'preparing');
    assert.throws(() => ghosts.create({ profiles: [{ id: a.id, count: 1 }] }), /ya hay una tanda en marcha/);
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
    assert.match(prep.prompt, new RegExp(`\\[perfil ${a.id}\\] Con prisa[\\s\\S]*\\[perfil ${b.id}\\] Con calma`));
    assert.doesNotMatch(prep.prompt, /Propón los tipos de usuario/);
    assert.deepEqual(d.types.map((t) => t.goals[0].goal), ['Comprar un ramo', 'Comprar un ramo'], 'los objetivos de esta tanda');
    assert.deepEqual(d.types.map((t) => t.device), ['mobile', 'desktop'], 'lo demás, del perfil');
    assert.match(prep.prompt, /no declara un modo simulación[\s\S]*estándar de Foreman[\s\S]*11\. Comprobado\./);
    assert.deepEqual([d.env.declared, d.env.data], [false, 'Cuenta: prueba@example.com']);
    assert.equal(d.readiness!.ready, true, 'tiene copia aislada');
    assert.deepEqual(d.readiness!.missing.map((m) => [m.source, m.text]), [['foreman', d.readiness!.missing[0].text], ['opus', 'No hay tarjeta de pruebas.']]);
    assert.match(d.readiness!.missing[0].text, /no declara su modo simulación/);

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
      assert.deepEqual([r.verdict!.goals[0].expected, r.verdict!.goals[0].received], ['Ver ramos', 'Vi ramos']);
      // Its report, by Haiku from its steps.
      assert.ok(r.review, 'cada fantasma con su ficha');
      assert.deepEqual([r.review!.goals[0].goal, r.review!.goals[0].expected, r.review!.goals[0].steps], ['Comprar un ramo', 'Ver los ramos', [2]]);
      assert.deepEqual(r.review!.issues.map((x) => x.kind), ['friccion', 'friccion']);
      assert.equal(r.review!.proposals.length, 3);
    }
    const all = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const fichas = all.filter((c) => c.ghost?.includes('ficha'));
    assert.equal(fichas.length, 2);
    for (const f of fichas) {
      assert.equal(f.args[f.args.indexOf('--model') + 1], 'haiku');
      assert.equal(f.env.FOREMAN_GHOST_RUN, null, 'no es el fantasma: no tiene navegador');
      assert.match(f.prompt, /1\. mirar/, 'lee todos sus pasos');
    }
    assert.ok(all.filter((c) => c.ghost?.includes('personas')).every((c) => c.args[c.args.indexOf('--model') + 1] === 'haiku'), 'las personas, con Haiku');
    const report = all.filter((c) => c.ghost?.includes('informe')).at(-1);
    assert.match(report.cwd, /recorridos$/);
    // The visits carry the product's own text: Opus reads only their folder, never the rest of the machine.
    assert.deepEqual(list(report.args, '--tools'), ['Read,Grep,Glob']);
    assert.deepEqual(list(report.args, '--allowedTools'), ['Read(./**)', 'StructuredOutput']);
    assert.ok(list(report.args, '--disallowedTools').includes('Bash'), 'sin Bash');
    assert.deepEqual(JSON.parse(list(report.args, '--settings')[0]), { permissions: { blockReadsOutsideWorkingDirectories: true } });
    assert.match(report.prompt, /Esperaba: Ver los ramos\. Recibió: Vio «Ramos»/);
    assert.match(report.prompt, /NO cuadra con sus pasos: Dice que pagó/);
    assert.doesNotMatch(report.prompt, /mirar  →/, 'sin los pasos tal cual: están en la carpeta');
    for (const r of runs) assert.match(readFileSync(join(report.cwd, `${r.id}.txt`), 'utf8'), /2\. pulsar \[\d+\] → Florería/);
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
      assert.match(at('--system-prompt'), /Datos de prueba que te han dado[^\n]*\n+Cuenta: prueba@example\.com/);
      assert.equal(at('--model'), 'haiku');
      assert.match(c.cwd, /ghosts\/\d+\/home\/\d+$/);
      assert.ok(!c.args.includes('--append-system-prompt'));
    }
    // The numbers are Foreman's; findings keep only real ghosts, and their evidence its screenshot.
    assert.deepEqual([done.metrics!.goalsMet, done.metrics!.goalsTotal, done.metrics!.finished, done.metrics!.doubtful], [2, 2, 2, 2]);
    assert.deepEqual(done.metrics!.stops, [], 'todos lo lograron');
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

test('fantasmas: crear una tanda pide perfiles aceptados, una vez cada uno', () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  const { profiles, a } = twoProfiles(bus);
  const proposed = profiles.create({ name: 'Propuesto', proposed: true });
  try {
    assert.throws(() => ghosts.create({ profiles: [] }), /elige al menos un perfil/);
    assert.throws(() => ghosts.create({ profiles: [{ id: proposed.id, count: 1 }] }), /aún es una propuesta: acéptalo antes/);
    assert.throws(() => ghosts.create({ profiles: [{ id: a.id, count: 1 }, { id: a.id, count: 2 }] }), /un perfil solo puede entrar una vez/);
    assert.throws(() => ghosts.create({ profiles: [{ id: a.id, count: 101 }] }), /como mucho 100 fantasmas/);
    assert.throws(() => ghosts.create({ profiles: [{ id: 999, count: 1 }] }), /no existe el perfil 999/);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: el prompt de un perfil no deja líneas vacías', () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  const { a } = twoProfiles(bus);
  try {
    const s = ghosts.store.create({ title: 'x', note: '', total: 1, status: 'draft', fields: { types: [{ ...normalizeType({ name: 'Con prisa', who: 'Quiere flores ya', goals: [{ goal: 'g', success: 's' }] }), profileId: a.id }], pitch: 'Flores.' } });
    const sys = ghostSystem(ghosts.store.get(s.id), ghosts.store.get(s.id).types[0], { name: 'Ana', age: 40, bio: '', quirk: '' }, (n) => n);
    assert.match(sys, /Quién eres: Quiere flores ya/);
    assert.doesNotMatch(sys, /Lo que sabes y lo que no: *\n/);
    assert.doesNotMatch(sys, /Cómo te comportas: *\n/);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: proponer perfiles los deja como propuestas hasta aceptarlos', async () => {
  const { bus, config, log } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  try {
    ghosts.proposeProfiles();
    assert.equal(ghosts.proposing(), true);
    assert.throws(() => ghosts.proposeProfiles(), /ya estoy proponiendo perfiles/);
    await until(() => !ghosts.proposing());
    const proposed = ghosts.profiles.list();
    assert.deepEqual(proposed.map((p) => [p.name, p.proposed]), [['Abuela', true], ['Estudiante', true]]);
    const call = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((c) => c.ghost?.includes('perfiles'));
    assert.equal(call.cwd, config.root, 'lee el repo');
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'opus');
    assert.throws(() => ghosts.create({ profiles: [{ id: proposed[0].id, count: 1 }] }), /aún es una propuesta/);
    ghosts.profiles.accept(proposed[0].id);
    const s = ghosts.create({ profiles: [{ id: proposed[0].id, count: 1 }] });
    assert.equal(s.types[0].name, 'Abuela');
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: si la propuesta de perfiles falla, se dice', async () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  try {
    ghosts.proposeProfiles('PERFILES-MAL');
    await until(() => !ghosts.proposing());
    assert.match(String(ghosts.proposeError()), /No he podido proponer los perfiles: ha respondido, pero sin la respuesta en el formato pedido/);
    assert.deepEqual(ghosts.profiles.list(), []);
    ghosts.proposeProfiles();
    assert.equal(ghosts.proposeError(), null, 'al volver a probar, se borra');
    await until(() => !ghosts.proposing());
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: un perfil a partir de una frase', async () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  try {
    const p = await ghosts.profileFromText('Persona mayor que desconfía');
    assert.deepEqual([p.name, p.proposed, p.limitations], ['Persona mayor que desconfía', false, ['desconfia']]);
    await assert.rejects(ghosts.profileFromText('  '), /describe el perfil/);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: copiar los perfiles de una tanda de antes, con sus personas', () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  try {
    const old = normalizeType({ name: 'Con prisa', who: 'Quiere flores ya', knows: 'Poco', patterns: 'Escanea', limits: 'Prisa', device: 'mobile', goals: [{ goal: 'g', success: 's' }], people: [{ name: 'Ana', age: 30 }, { name: 'Eva', age: 40 }] });
    const s = ghosts.store.create({ title: 'Vieja', note: '', total: 2, status: 'done', fields: { types: [old] } });
    const [p] = ghosts.profilesFromStudy(s.id);
    assert.deepEqual([p.name, p.proposed, p.device, p.people.map((x) => x.name)], ['Con prisa', false, 'mobile', ['Ana', 'Eva']]);
    assert.equal(p.description, 'Quiere flores ya\nPoco\nEscanea');
    assert.equal(p.limits, 'Prisa');
    assert.deepEqual(p.limitations, ['movil']);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: una propuesta cortada por un reinicio se repite sin duplicar', async () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  try {
    bus.setSetting('ghostProfilesProposing', '1');
    ghosts.profiles.create({ name: 'A medias', proposed: true });
    const kept = ghosts.profiles.create({ name: 'Aceptado' });
    ghosts.resume();
    assert.equal(ghosts.proposing(), true);
    await until(() => !ghosts.proposing());
    assert.deepEqual(ghosts.profiles.list().map((p) => p.name), [kept.name, 'Abuela', 'Estudiante']);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: una preparación que falla se puede reintentar', async () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  const { a } = twoProfiles(bus);
  try {
    const s = ghosts.create({ note: 'PREPARAR-MAL', profiles: [{ id: a.id, count: 1 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    assert.equal(ghosts.store.get(s.id).status, 'failed');
    ghosts.retry(s.id);
    assert.equal(ghosts.store.get(s.id).status, 'preparing');
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: cambiar un perfil de la tanda con una frase no le quita sus limitaciones', async () => {
  const { bus, config } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  const profiles = new GhostProfiles(bus);
  const p = profiles.create({ name: 'Mayor', description: 'Jubilada', limitations: ['baja-vision', 'solo-teclado'], goals: [{ goal: 'g', success: 's' }] });
  try {
    const s = ghosts.create({ profiles: [{ id: p.id, count: 1 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    const d = await ghosts.editType(s.id, 0, 'Desconfiada');
    assert.deepEqual([d.types[0].profileId, d.types[0].limitations], [p.id, ['baja-vision', 'solo-teclado']]);
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: una copia que ya no es su perfil no saca de su reserva ni la llena', { skip: NO_CHROME, timeout: 120_000 }, async () => {
  const { bus, config, mcp } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  const { profiles, a } = twoProfiles(bus);
  profiles.addPeople(a.id, ['Rosa', 'Pilar'].map((name) => ({ name, age: 50, bio: '', quirk: '' })));
  try {
    const s = ghosts.create({ profiles: [{ id: a.id, count: 1 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    const d = ghosts.store.get(s.id);
    ghosts.update(s.id, { types: [{ ...d.types[0], who: 'Otra persona distinta' }] });
    ghosts.launch(s.id);
    await until(() => ['done', 'failed'].includes(ghosts.store.get(s.id).status), 100_000);
    const done = ghosts.store.get(s.id);
    assert.equal(done.status, 'done', done.error ?? '');
    assert.ok(!['Rosa', 'Pilar'].includes(done.types[0].people![0].name), 'no sale de la reserva');
    assert.deepEqual(profiles.get(a.id).people.map((x) => x.name), ['Rosa', 'Pilar'], 'la reserva no cambia');
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: «Volver a comprobar el entorno» lee el modo simulación nuevo sin tocar lo revisado', async () => {
  const { bus, config, log } = setup();
  const ghosts = new Ghosts(bus, config, [], () => {});
  const { a } = twoProfiles(bus);
  try {
    const s = ghosts.create({ profiles: [{ id: a.id, count: 1 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    ghosts.update(s.id, { summary: 'Mi resumen revisado.' });
    assert.equal(ghosts.store.get(s.id).env.declared, false);
    // The master declared the simulation mode; the live config reload brings it in.
    config.ghosts = parseGhosts({ url: 'http://127.0.0.1:{port}/', start: 'exec node shop.mjs', data: 'Cuenta: nueva@example.com', notes: 'ARREGLADO' });
    ghosts.recheckEnv(s.id);
    assert.throws(() => ghosts.update(s.id, { summary: 'x' }), /espera: comprobando el entorno/);
    await until(() => !ghosts.view(s.id).busy);
    const d = ghosts.store.get(s.id);
    assert.equal(d.status, 'draft');
    assert.deepEqual([d.env.declared, d.env.start, d.env.data], [true, 'exec node shop.mjs', 'Cuenta: nueva@example.com']);
    assert.equal(d.summary, 'Mi resumen revisado.', 'lo revisado se queda');
    assert.deepEqual(d.types.map((t) => t.name), ['Con prisa']);
    assert.deepEqual(d.readiness!.missing, [], 'ya no falta nada');
    const call = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.ghost?.includes('comprobar entorno')).at(-1);
    assert.equal(call.cwd, config.root, 'lee el repo');
    assert.doesNotMatch(call.prompt, /Propón los tipos|perfil \d/, 'solo el entorno');
  } finally {
    config.ghosts = null;
    ghosts.stop();
  }
});

test('fantasmas: el setup y la copia de cada fantasma saben su perfil', { skip: NO_CHROME, timeout: 120_000 }, async () => {
  const { bus, config, mcp, dir } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  const { a, b } = twoProfiles(bus);
  const seen = join(dir, 'seen.txt');
  try {
    const s = ghosts.create({ profiles: [{ id: a.id, count: 1 }, { id: b.id, count: 1 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    const d = ghosts.store.get(s.id);
    ghosts.update(s.id, {
      env: {
        ...d.env,
        perGhost: true,
        start: `echo "start $FOREMAN_GHOST_PROFILE $FOREMAN_GHOST_PROFILE_NAME" >> ${seen}; exec node shop.mjs`,
        setup: `echo "setup $FOREMAN_GHOST_PROFILE $FOREMAN_GHOST_PROFILE_NAME" >> ${seen}; echo http://127.0.0.1:$FOREMAN_GHOST_PORT/`,
      },
    });
    ghosts.launch(s.id);
    await until(() => ['done', 'failed'].includes(ghosts.store.get(s.id).status), 100_000);
    assert.equal(ghosts.store.get(s.id).status, 'done', ghosts.store.get(s.id).error ?? '');
    const lines = readFileSync(seen, 'utf8').trim().split('\n').sort();
    assert.deepEqual(lines, [`setup ${b.id} Con calma`, `setup ${a.id} Con prisa`, `start ${b.id} Con calma`, `start ${a.id} Con prisa`].sort());
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: pickPeople saca sin repetir', () => {
  const pool = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, age: 30, bio: '', quirk: '' }));
  let k = 0;
  const seq = () => [0.9, 0.1, 0.5, 0.3][k++ % 4];
  const got = pickPeople(pool, 3, seq).map((p) => p.name);
  assert.equal(got.length, 3);
  assert.equal(new Set(got).size, 3);
  assert.ok(got.every((n) => pool.some((p) => p.name === n)));
  assert.deepEqual(pickPeople(pool, 9).map((p) => p.name).sort(), ['A', 'B', 'C', 'D', 'E']);
});

test('fantasmas: las personas salen de la reserva del perfil, la completan y «Repetir» usa las mismas', { skip: NO_CHROME, timeout: 120_000 }, async () => {
  const { bus, config, mcp, log } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  const { profiles, a, b } = twoProfiles(bus);
  profiles.addPeople(a.id, ['Rosa', 'Pilar', 'Juana', 'Marta', 'Lola'].map((name) => ({ name, age: 50, bio: 'Vive en Sevilla.', quirk: '' })));
  profiles.addPeople(b.id, [{ name: 'Tomás', age: 60, bio: '', quirk: '' }]);
  try {
    const s = ghosts.create({ profiles: [{ id: a.id, count: 2 }, { id: b.id, count: 2 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    ghosts.launch(s.id);
    await until(() => ['done', 'failed'].includes(ghosts.store.get(s.id).status), 100_000);
    const done = ghosts.store.get(s.id);
    assert.equal(done.status, 'done', done.error ?? '');
    const [ta, tb] = done.types;
    assert.equal(ta.people!.length, 2);
    assert.ok(ta.people!.every((p) => ['Rosa', 'Pilar', 'Juana', 'Marta', 'Lola'].includes(p.name)), 'de la reserva');
    assert.ok(tb.people!.some((p) => p.name === 'Tomás'));
    const made = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.ghost?.includes('personas'));
    assert.equal(made.length, 1, 'solo para el perfil al que le faltaba gente');
    assert.match(made[0].prompt, /Crea 1 personas/);
    assert.match(made[0].prompt, /Tomás/, 'sin repetir nombres');
    assert.equal(profiles.get(b.id).people.length, 2, 'la nueva se queda en la reserva');
    profiles.addPeople(a.id, [{ name: 'Nueva', age: 20, bio: '', quirk: '' }]);
    const again = ghosts.rerun(s.id);
    assert.deepEqual(again.types.map((t) => t.people!.map((p) => p.name)), done.types.map((t) => t.people!.map((p) => p.name)));
  } finally {
    ghosts.stop();
  }
});

test('fantasmas: un perfil borrado no rompe su tanda', { skip: NO_CHROME, timeout: 120_000 }, async () => {
  const { bus, config, mcp } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  const { profiles, a } = twoProfiles(bus);
  try {
    const s = ghosts.create({ profiles: [{ id: a.id, count: 1 }] });
    await until(() => ghosts.store.get(s.id).status !== 'preparing');
    profiles.remove(a.id);
    ghosts.launch(s.id);
    await until(() => ['done', 'failed'].includes(ghosts.store.get(s.id).status), 100_000);
    const done = ghosts.store.get(s.id);
    assert.equal(done.status, 'done', done.error ?? '');
    assert.equal(done.types[0].people!.length, 1);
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

/** A page served on 127.0.0.1 for a browser test; returns its address and how to close it. */
async function page(html: string) {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, close: () => server.close() };
}

const foldAt = (text: string) => text.split('\n').findIndex((l) => l.includes('más abajo'));

test('navegador: baja visión ve la mitad', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const p = await page(`<!doctype html><title>Larga</title>${Array.from({ length: 40 }, (_, i) => `<p>Párrafo ${i + 1}</p>`).join('')}`);
  const normal = new GhostBrowser({ allow: [new URL(p.url).origin] });
  const zoomed = new GhostBrowser({ allow: [new URL(p.url).origin], zoom: 2 });
  try {
    await normal.start();
    await zoomed.start();
    await normal.goto(p.url);
    await zoomed.goto(p.url);
    const a = foldAt((await normal.snapshot()).text);
    const b = foldAt((await zoomed.snapshot()).text);
    assert.ok(a > 0 && b > 0, `las dos tienen pliegue (${a}, ${b})`);
    assert.ok(b < a * 0.7, `con zoom cabe menos (${b} frente a ${a})`);
  } finally {
    normal.close();
    zoomed.close();
    p.close();
  }
});

test('navegador: el temblor desvía el clic de lo pequeño, no de lo grande', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const p = await page(`<!doctype html><title>Botones</title><style>body{margin:0} a{position:absolute;display:block;width:6px;height:6px;background:#000}</style>
    <a href="#uno" style="left:10px;top:10px" aria-label="Uno"></a><a href="#dos" style="left:24px;top:24px" aria-label="Dos"></a>
    <button style="position:absolute;left:100px;top:200px;width:200px;height:60px" onclick="document.title='Grande'">Grande</button>`);
  const b = new GhostBrowser({ allow: [new URL(p.url).origin], tremor: 14, random: () => 1 });
  try {
    await b.start();
    await b.goto(p.url);
    await b.snapshot();
    assert.match(String(await b.click(1)), /Te ha temblado la mano: has pulsado \[2\] en vez de \[1\]/);
    assert.equal(await b.click(3), null, 'en un botón grande el clic sigue dentro');
    assert.equal((await b.snapshot()).title, 'Grande');
  } finally {
    b.close();
    p.close();
  }
});

test('navegador: el móvil viejo frena la CPU', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const b = new GhostBrowser({ allow: [], slowCpu: true });
  const calls: { method: string; params: any }[] = [];
  const send = (b as any).send.bind(b);
  (b as any).send = (method: string, params: any, inSession?: boolean) => (calls.push({ method, params }), send(method, params, inSession));
  try {
    await b.start();
    assert.deepEqual(calls.find((c) => c.method === 'Emulation.setCPUThrottlingRate')?.params, { rate: 4 });
  } finally {
    b.close();
  }
});

test('navegador: solo teclado, sin pulsar ni elegir y con el foco a la vista', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const { bus } = setup();
  const p = await page('<!doctype html><title>Alta</title><h1>Alta</h1><input aria-label="Nombre"><select aria-label="Ciudad"><option>Madrid</option></select>');
  const ghosts = new Ghosts(bus, bus.config, [], () => {});
  const type = normalizeType({ name: 'Teclado', goals: [{ goal: 'g', success: 's' }], limitations: ['solo-teclado'] });
  const s = ghosts.store.create({ title: 'x', note: '', total: 1, status: 'running', fields: { types: [type], env: normalizeEnv({ url: p.url }) } });
  const runId = ghosts.store.addRun(s.id, 0, 'Teclado', 1, { name: 'Ana', age: 40, bio: '', quirk: '' });
  ghosts.store.setRun(runId, { entryUrl: p.url, status: 'running' });
  const list = ghostTools(bus, runId);
  const tool = (name: string) => list.find((t) => t.name === name)!;
  try {
    const names = list.map((t) => t.name);
    assert.ok(!names.includes('pulsar') && !names.includes('elegir'), names.join(','));
    assert.deepEqual((tool('escribir').inputSchema as any).required, ['texto']);
    assert.match(await tool('escribir').run!({ texto: 'Ana' }), /No hay ningún campo con el foco: muévete con Tab/);
    assert.match(await tool('tecla').run!({ tecla: 'Tab' }), /campo «Nombre» \(vacío\) \[foco\]/);
    assert.match(await tool('escribir').run!({ texto: 'Ana' }), /campo «Nombre»: «Ana» \[foco\]/);
    const sys = ghostSystem(ghosts.store.get(s.id), type, { name: 'Ana', age: 40, bio: '', quirk: '' }, (n) => n);
    assert.doesNotMatch(sys, /pulsar|elegir/);
    assert.match(sys, /Solo usas el teclado/);
  } finally {
    await tool('rendirse').run!({ porque: 'fin' });
    p.close();
  }
});

test('fantasmas: si el entorno no arranca, la tanda vuelve al borrador diciendo qué ha fallado', { skip: NO_CHROME, timeout: 60_000 }, async () => {
  const { bus, config, mcp } = setup();
  const ghosts = new Ghosts(bus, config, mcp, () => {});
  try {
    const type = normalizeType({ name: 'A', goals: [{ goal: 'g', success: 's' }], count: 1, people: [{ name: 'Ana', age: 40, bio: '', quirk: '' }] });
    const s = ghosts.store.create({ title: 'x', note: '', total: 1, status: 'draft', fields: { types: [type], env: normalizeEnv({ url: 'http://127.0.0.1:{port}/', start: 'echo falta la base de datos; exit 3' }) } });
    ghosts.launch(s.id);
    await until(() => ghosts.store.get(s.id).status !== 'running');
    const d = ghosts.store.get(s.id);
    assert.equal(d.status, 'draft');
    assert.match(d.error!, /No se ha lanzado ningún fantasma: el entorno de pruebas no arranca[\s\S]*falta la base de datos/);
    assert.deepEqual(d.readiness!.missing.filter((m) => m.source === 'env').length, 1);
    assert.equal(ghosts.store.runs(s.id).length, 0, 'sin fantasmas a medias');
    assert.deepEqual(d.types[0].people!.map((p) => p.name), ['Ana'], 'las personas se quedan');
    // Fixed, the next launch starts again (with the shop this time).
    ghosts.update(s.id, { env: { ...d.env, start: 'exec sleep 300' } });
    assert.equal(ghosts.store.get(s.id).readiness!.missing.filter((m) => m.source === 'env').length, 0, 'el fallo de antes se va al cambiar el entorno');
  } finally {
    ghosts.stop();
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
