import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { listTemplates, planTemplate, TEMPLATES_DIR, templateChat, writeTemplate } from '../src/templates.ts';

const answers = { account: 'mi.cuenta_1', name: 'Mi cuenta', about: 'curiosidades de ciencia', audience: 'gente curiosa', language: 'catalán', perWeek: '3' };

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));

test('plantillas: la de Instagram, con su equipo, su plugin y sus preguntas', () => {
  const ig = listTemplates().find((t) => t.id === 'instagram')!;
  assert.equal(ig.name, 'Cuenta de Instagram');
  assert.deepEqual(ig.agents.map((a) => a.id), ['editor', 'investigador', 'verificador', 'arte', 'qa']);
  assert.deepEqual(ig.agents.filter((a) => a.planner).map((a) => a.id), ['editor']);
  assert.deepEqual(ig.plugins, ['instagram']);
  assert.deepEqual(ig.questions.map((q) => q.id), ['account', 'name', 'about', 'audience', 'language', 'perWeek']);
});

test('plantillas: las respuestas se comprueban y una carpeta que ya es proyecto no vale', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-tpl-'));
  assert.throws(() => planTemplate('instagram', dir, { ...answers, account: 'Con Mayúsculas' }), /Usuario de Instagram.*minúsculas/);
  assert.throws(() => planTemplate('instagram', dir, { ...answers, about: '' }), /falta «De qué va la cuenta»/);
  assert.throws(() => planTemplate('instagram', dir, { ...answers, perWeek: '30' }), /entre 1 y 14/);
  assert.throws(() => planTemplate('instagram', dir, { ...answers, about: 'con {{llaves}}' }), /sin llaves/);
  assert.throws(() => planTemplate('nada', dir, answers), /no hay ninguna plantilla/);
  assert.equal(planTemplate('instagram', dir, { ...answers, language: '' }).vars.language, 'castellano', 'el valor por defecto');
  writeFileSync(join(dir, 'foreman.json'), '{}');
  assert.throws(() => planTemplate('instagram', dir, answers), /ya es un proyecto/);
});

test('plantillas: crea el proyecto con las respuestas, la herramienta de diseño copiada y sin tocar lo que ya había', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'foreman-tpl-')), 'nuevo');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs/foreman.md'), 'Mía.');
  const plan = planTemplate('instagram', dir, answers, 'Europe/Madrid');
  assert.deepEqual(plan.files.filter((f) => f.exists).map((f) => f.path), ['docs/foreman.md']);
  const { configPath, written, kept } = writeTemplate('instagram', plan);
  assert.deepEqual(kept, ['docs/foreman.md']);
  assert.equal(readFileSync(join(dir, 'docs/foreman.md'), 'utf8'), 'Mía.');

  const config = loadConfig(configPath);
  assert.equal(config.name, 'Mi cuenta');
  assert.equal(config.timezone, 'Europe/Madrid');
  assert.deepEqual(config.plugins, { instagram: { agents: ['editor'] } });
  assert.deepEqual(config.planners, ['editor']);
  assert.match(config.agents[0].prompt, /@mi\.cuenta_1, carpeta accounts\/mi\.cuenta_1\/\): curiosidades de ciencia, para gente curiosa/);
  assert.match(config.agents.find((a) => a.id === 'arte')!.prompt, /La herramienta de diseño es tuya/);

  // The account's files, in its folder and with the answers.
  const brief = readFileSync(join(dir, 'accounts/mi.cuenta_1/brief.md'), 'utf8');
  assert.match(brief, /Instagram: @mi\.cuenta_1[\s\S]*Idioma: catalán[\s\S]*Zona horaria: Europe\/Madrid[\s\S]*3 posts a la semana/);
  assert.ok(existsSync(join(dir, 'accounts/mi.cuenta_1/posts/.gitkeep')));
  assert.ok(written.includes('tools/design.ts'));
  // No placeholder left in any text it wrote.
  for (const f of walk(dir)) {
    const buf = readFileSync(f);
    if (!buf.includes(0)) assert.ok(!/\{\{\w+\}\}/.test(buf.toString()), `queda un {{…}} en ${relative(dir, f)}`);
  }
  // The design tool: its launcher runnable, its fonts as they are.
  assert.ok(statSync(join(dir, 'tools/design')).mode & 0o100);
  const font = 'tools/assets/fonts/Lora.ttf';
  assert.deepEqual(readFileSync(join(dir, font)), readFileSync(join(TEMPLATES_DIR, 'instagram/files', font)));
  assert.ok(existsSync(join(dir, 'tools/assets/fonts/SpaceGrotesk.ttf')), 'todas las fuentes que declara la herramienta');
  assert.equal(readFileSync(join(dir, '.foreman/.gitignore'), 'utf8'), '*\n');

  const chat = templateChat('instagram', plan.vars)!;
  assert.equal(chat.title, 'Arranque: el brief de @mi.cuenta_1');
  assert.match(chat.body, /publica en catalán, 3 posts a la semana/);
});

test('plantillas: la herramienta de diseño declara solo fuentes que trae', () => {
  const tools = join(TEMPLATES_DIR, 'instagram/files/tools');
  const files = [...readFileSync(join(tools, 'design.ts'), 'utf8').matchAll(/file: '([^']+\.ttf)'/g)].map((m) => m[1]);
  assert.ok(files.length > 5);
  for (const f of new Set(files)) assert.ok(existsSync(join(tools, 'assets/fonts', f)), `falta ${f}`);
});

test('plantillas: la de TikTok, con su franja, su plugin y la herramienta de vídeo', () => {
  const tt = listTemplates().find((t) => t.id === 'tiktok')!;
  assert.equal(tt.name, 'Cuenta de TikTok');
  assert.deepEqual(tt.plugins, ['tiktok']);
  const dir = join(mkdtempSync(join(tmpdir(), 'foreman-tpl-')), 'nuevo');
  const tik = { account: 'mi.cuenta', name: 'Mi TikTok', about: 'recetas en un minuto', audience: 'gente con prisa', language: '', from: '20:30', to: '21:15' };
  assert.throws(() => planTemplate('tiktok', dir, { ...tik, from: '8pm' }), /una hora HH:MM/);
  const plan = planTemplate('tiktok', dir, tik, 'Europe/Madrid');
  const { configPath, written } = writeTemplate('tiktok', plan);
  const config = loadConfig(configPath);
  assert.deepEqual(config.plugins, { tiktok: { agents: ['editor'], window: { from: '20:30', to: '21:15' }, perDay: 1, aiLabel: true } });
  assert.match(config.agents[0].prompt, /tiktok_submit[\s\S]*entre las 20:30 y las 21:15/);
  assert.match(config.agents.find((a) => a.id === 'arte')!.prompt, /tools\/video/);
  assert.ok(config.agents.find((a) => a.id === 'arte')!.owns?.includes('accounts/*/posts/*/video/**'));
  assert.ok(written.includes('tools/video.ts'));
  assert.ok(statSync(join(dir, 'tools/video')).mode & 0o100, 'el lanzador de vídeo se puede ejecutar');
  assert.match(readFileSync(join(dir, 'accounts/mi.cuenta/brief.md'), 'utf8'), /TikTok: @mi\.cuenta[\s\S]*entre las 20:30 y las 21:15/);
  for (const f of walk(dir)) {
    const buf = readFileSync(f);
    if (!buf.includes(0)) assert.ok(!/\{\{\w+\}\}/.test(buf.toString()), `queda un {{…}} en ${relative(dir, f)}`);
    if (!buf.includes(0) && !f.includes('/assets/')) assert.ok(!/instagram/i.test(buf.toString()), `habla de Instagram en ${relative(dir, f)}`);
  }
  assert.match(templateChat('tiktok', plan.vars)!.body, /Configuración → Plugins → TikTok/);
});
