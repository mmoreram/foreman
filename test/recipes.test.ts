import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { CATALOG, catalogView } from '../src/catalog.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { RecipeStore, checkRecipe, fill } from '../src/recipes.ts';
import { addFromCatalog, agentForm, saveAgent } from '../src/settings.ts';
import { checkProposal } from '../src/setup.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-recipes-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      db: ':memory:',
      planners: ['lead'],
      agents: [
        { id: 'lead', name: 'Lead', description: 'x', prompt: 'x' },
        { id: 'dev', name: 'Dev', description: 'x', prompt: 'x' },
        { id: 'pruebas', name: 'Pruebas', description: 'x', prompt: 'x', catalog: 'qa', browser: true },
      ],
    }),
  );
  return { dir, path, bus: new Bus(loadConfig(path)) };
}

test('catálogo: se añade una copia al foreman.json, con su navegador, y el panel sabe cuáles hay', () => {
  const { path } = setup();
  const before = catalogView(loadConfig(path));
  assert.equal(before.find((c) => c.id === 'qa')!.added, 'pruebas', 'un agente hecho del catálogo cuenta aunque se llame distinto');
  assert.equal(before.find((c) => c.id === 'seo')!.added, null);
  const seo = addFromCatalog(path, 'seo', []);
  assert.equal(seo.id, 'seo');
  assert.equal(seo.catalog, 'seo');
  assert.equal(seo.browser, true);
  const config = loadConfig(path);
  assert.equal(config.agents.find((a) => a.id === 'seo')!.prompt, CATALOG.find((c) => c.id === 'seo')!.prompt);
  assert.equal(addFromCatalog(path, 'seo', []).id, 'seo-2', 'otra copia con otro id');
  assert.throws(() => addFromCatalog(path, 'nada', []), /no tiene «nada»/);
  // Editing keeps the browser unless the form says otherwise.
  saveAgent(path, { id: 'seo', name: 'SEO', description: 'Otra', prompt: 'Eres…' }, []);
  assert.equal(agentForm(path, 'seo').browser, true);
  saveAgent(path, { id: 'seo', name: 'SEO', description: 'Otra', prompt: 'Eres…', browser: false }, []);
  assert.equal(agentForm(path, 'seo').browser, false);
});

test('catálogo: «Nuevo proyecto» puede proponer un rol del catálogo sin escribirlo entero', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-setup-'));
  const p = checkProposal(
    { name: 'Tienda', planners: ['dev'], agents: [{ id: 'dev', name: 'Dev', description: 'Código', prompt: 'Eres…', model: 'sonnet' }, { id: 'qa', catalog: 'qa' }] },
    dir,
  );
  const qa = p.agents.find((a) => a.id === 'qa')!;
  assert.equal(qa.name, 'QA');
  assert.equal(qa.browser, true);
  assert.match(qa.prompt, /QA del proyecto/);
  assert.throws(() => checkProposal({ name: 'x', planners: ['a'], agents: [{ id: 'a', catalog: 'astronauta' }] }, dir), /no tiene «astronauta»/);
});

test('recetas: lanzar una abre sus tickets encadenados, con los parámetros y quien hace cada paso', () => {
  const { bus } = setup();
  const store = new RecipeStore(bus);
  assert.ok(store.list().some((r) => r.id === 'revisar-y-probar' && r.builtin));
  const r = store.get('revisar-y-probar');
  assert.deepEqual(store.plan(r).map((p) => p.agent), [null, 'pruebas'], 'el qa es el agente hecho del catálogo; revisor no hay');
  assert.throws(() => store.run(r.id, { cambio: 'el checkout', url: 'http://x' }, {}, 'human'), /nadie del equipo hace «Revisar el checkout» \(revisor\)/);
  assert.throws(() => store.run(r.id, { url: 'http://x' }, { revision: 'dev' }, 'human'), /falta «Qué cambio»/);
  const { run, tickets } = store.run(r.id, { cambio: 'el checkout', url: 'http://localhost:5173' }, { revision: 'dev' }, 'human');
  assert.deepEqual(tickets.map((t) => [t.title, t.owner]), [['Revisar el checkout', 'dev'], ['Probar el checkout en el navegador', 'pruebas']]);
  assert.match(tickets[1].spec!.context, /localhost:5173[\s\S]*Paso 2 de 2 de la receta/);
  assert.deepEqual(tickets.map((t) => bus.ticket(t.id).waitFor), [[], []], 'los dos a la vez');
  assert.equal(bus.ticket(tickets[0].id).recipeRun, run.id);
  assert.deepEqual(store.runs()[0].tickets, tickets.map((t) => t.id));
});

test('recetas: el Chat guarda una receta propia y los pasos esperan al anterior', () => {
  const { bus } = setup();
  const lead = tools(bus, { agent: 'lead', ticketId: 0 });
  assert.ok(!tools(bus, { agent: 'dev', ticketId: 0 }).some((t) => t.name === 'run_recipe'), 'solo los planificadores');
  const save = lead.find((t) => t.name === 'save_recipe')!;
  const out = save.call({
    name: 'Alta de cliente',
    description: 'Cuando entra un cliente nuevo',
    params: [{ id: 'cliente', label: 'Cliente' }],
    steps: [
      { key: 'cuenta', agent: 'dev', title: 'Crear la cuenta de {{cliente}}', why: 'Cliente nuevo' },
      { agent: 'qa', title: 'Probar la cuenta de {{cliente}}', why: 'Que entra', done_when: ['Entra y ve su panel'] },
    ],
  });
  assert.match(out, /«alta-de-cliente» guardada[\s\S]*1\. Crear la cuenta de \{\{cliente\}\} → dev[\s\S]*2\. .* → pruebas/);
  const ran = lead.find((t) => t.name === 'run_recipe')!.call({ id: 'alta-de-cliente', params: { cliente: 'Acme' } });
  assert.match(ran, /«Crear la cuenta de Acme» \(dev\)/);
  const [first, second] = new RecipeStore(bus).runs()[0].tickets;
  assert.deepEqual(bus.ticket(second).waitFor, [first]);
  assert.equal(bus.ticket(second).spec!.doneWhen[0], 'Entra y ve su panel');
  assert.throws(() => checkRecipe({ name: 'x', steps: [{ agent: 'a', title: 't', why: 'w', after: ['nada'] }] }), /no es un paso anterior/);
  assert.equal(fill('Hola {{ x }} {{y}}', { x: 'A' }), 'Hola A {{y}}');
  new RecipeStore(bus).remove('alta-de-cliente');
  assert.throws(() => new RecipeStore(bus).remove('auditoria-seo'), /no se borran/);
});

test('recetas: el autopilot puede lanzar una receta en cada ocurrencia', () => {
  const { bus } = setup();
  const s = bus.createSchedule({ recipe: 'revisar-y-probar', recipe_params: { cambio: 'la semana', url: 'http://x' }, at: '2030-01-01T09:00' }, 'human', Date.parse('2029-12-31T10:00:00Z'));
  assert.equal(s.template.title, 'Revisar y probar un cambio');
  assert.throws(() => bus.createSchedule({ recipe: 'revisar-y-probar', recipe_params: {}, at: '2030-01-01T09:00' }, 'human'), /necesita «Qué cambio»/);
  // Nobody does «revisor» here: the run says so instead of opening half of it.
  assert.throws(() => bus.runScheduleNow(s.id), /nadie del equipo hace/);
});
