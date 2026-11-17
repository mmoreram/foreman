import { spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BusError } from './bus.ts';
import { CONFIG_FILE, configFrom, LEGACY_CONFIG_FILE } from './config.ts';
import { localDate } from './schedule.ts';

/**
 * Project templates (specs/plantillas.md): a project already thought out, that «Nuevo proyecto»
 * creates from a few answers instead of a conversation. Each is a folder in templates/: its
 * template.json (what it asks, the foreman.json it becomes, what to install and the first Chat
 * message) and files/, copied into the project. Text in both carries {{answer}} placeholders,
 * paths included; anything already in the folder is left as it is.
 */

export const TEMPLATES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../templates');

export type TemplateQuestion = {
  id: string;
  label: string;
  placeholder?: string;
  help?: string;
  default?: string;
  type?: 'text' | 'number';
  pattern?: string;
  patternHelp?: string;
  max?: number;
  min?: number;
};

type TemplateFile = {
  name: string;
  description: string;
  team: string;
  questions: TemplateQuestion[];
  /** npm install in this folder of the project, once created; its output to `log`. */
  install?: { cwd: string; log: string };
  /** The planner's first Chat conversation. */
  chat?: { title: string; body: string };
  config: Record<string, any>;
};

export type TemplateView = {
  id: string;
  name: string;
  description: string;
  team: string;
  questions: TemplateQuestion[];
  agents: { id: string; name: string; description: string; model: string | null; planner: boolean }[];
  plugins: string[];
};

const ID = /^[a-z][a-z0-9-]*$/;

function readTemplate(id: string): TemplateFile {
  if (!ID.test(id)) throw new BusError(`plantilla inválida «${id}»`);
  const file = join(TEMPLATES_DIR, id, 'template.json');
  if (!existsSync(file)) throw new BusError(`no hay ninguna plantilla «${id}»`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function listTemplates(): TemplateView[] {
  if (!existsSync(TEMPLATES_DIR)) return [];
  return readdirSync(TEMPLATES_DIR)
    .filter((id) => ID.test(id) && existsSync(join(TEMPLATES_DIR, id, 'template.json')))
    .sort()
    .map((id) => {
      const t = readTemplate(id);
      return {
        id,
        name: t.name,
        description: t.description,
        team: t.team,
        questions: t.questions,
        agents: (t.config.agents ?? []).map((a: any) => ({ id: a.id, name: a.name, description: a.description, model: a.model ?? null, planner: (t.config.planners ?? []).includes(a.id) })),
        plugins: Object.keys(t.config.plugins ?? {}),
      };
    });
}

/** The answers, checked against the questions, plus what every template gets (date, timezone). */
export function checkAnswers(t: TemplateFile, raw: Record<string, unknown>, timezone: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of t.questions) {
    const v = String(raw?.[q.id] ?? '').trim() || q.default || '';
    if (!v) throw new BusError(`falta «${q.label}»`);
    if (/[{}\n\r]/.test(v)) throw new BusError(`«${q.label}»: sin llaves ni saltos de línea`);
    if (q.max && q.type !== 'number' && v.length > q.max) throw new BusError(`«${q.label}»: como mucho ${q.max} caracteres`);
    if (q.pattern && !new RegExp(q.pattern).test(v)) throw new BusError(`«${q.label}»: ${q.patternHelp ?? 'formato no válido'}`);
    if (q.type === 'number') {
      const n = Number(v);
      if (!Number.isInteger(n) || (q.min != null && n < q.min) || (q.max != null && n > q.max)) throw new BusError(`«${q.label}»: un número entre ${q.min} y ${q.max}`);
    }
    out[q.id] = v;
  }
  return { ...out, timezone, date: localDate(Date.now(), timezone) };
}

const render = (text: string, vars: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);

/** Renders every string in a JSON value. */
function renderJson(v: any, vars: Record<string, string>): any {
  if (typeof v === 'string') return render(v, vars);
  if (Array.isArray(v)) return v.map((x) => renderJson(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renderJson(x, vars)]));
  return v;
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name), base) : [relative(base, join(dir, d.name))]));
}

export type TemplatePlan = {
  folder: string;
  config: Record<string, any>;
  vars: Record<string, string>;
  /** Each file of the template: where it goes (relative to the folder) and whether it is already there. */
  files: { path: string; from: string; exists: boolean }[];
};

/** What creating the project would write, without writing anything. Throws if it can't be created. */
export function planTemplate(id: string, folder: string, answers: Record<string, unknown>, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone): TemplatePlan {
  const t = readTemplate(id);
  if (!folder.startsWith(sep)) throw new BusError('la carpeta tiene que ser una ruta absoluta');
  for (const name of [CONFIG_FILE, LEGACY_CONFIG_FILE]) if (existsSync(join(folder, name))) throw new BusError(`${join(folder, name)} ya existe: esa carpeta ya es un proyecto`);
  const vars = checkAnswers(t, answers, timezone);
  const config = renderJson(t.config, vars);
  try {
    configFrom(config, join(folder, CONFIG_FILE));
  } catch (e) {
    throw new BusError(`la plantilla no da un foreman.json válido: ${(e as Error).message}`);
  }
  const src = join(TEMPLATES_DIR, id, 'files');
  const files = existsSync(src)
    ? walk(src).map((from) => {
        const path = render(from, vars).split(sep).join('/');
        return { path, from, exists: existsSync(join(folder, path)) };
      })
    : [];
  return { folder, config, vars, files };
}

/** Writes the project from a plan: the files that aren't there yet and its foreman.json. */
export function writeTemplate(id: string, plan: TemplatePlan): { configPath: string; written: string[]; kept: string[] } {
  const src = join(TEMPLATES_DIR, id, 'files');
  mkdirSync(plan.folder, { recursive: true });
  const written: string[] = [];
  const kept: string[] = [];
  for (const f of plan.files) {
    const to = join(plan.folder, f.path);
    if (existsSync(to)) {
      kept.push(f.path);
      continue;
    }
    const from = join(src, f.from);
    const buf = readFileSync(from);
    mkdirSync(dirname(to), { recursive: true });
    // Text (no NUL byte) gets the answers; anything else (fonts) goes as it is.
    writeFileSync(to, buf.includes(0) ? buf : render(buf.toString('utf8'), plan.vars));
    chmodSync(to, statSync(from).mode & 0o777);
    written.push(f.path);
  }
  const configPath = join(plan.folder, CONFIG_FILE);
  writeFileSync(configPath, JSON.stringify(plan.config, null, 2) + '\n');
  // The bus's data stays out of the project's git without touching its .gitignore.
  mkdirSync(join(plan.folder, '.foreman'), { recursive: true });
  writeFileSync(join(plan.folder, '.foreman', '.gitignore'), '*\n');
  return { configPath, written, kept };
}

/**
 * Installs what the template's tools need (npm install), in the background, with this same Node
 * (serve runs on 22.18 or newer). Its output goes to the log the planner is told about.
 */
export function installTemplate(id: string, folder: string): Promise<boolean> {
  const t = readTemplate(id);
  if (!t.install) return Promise.resolve(true);
  const cwd = join(folder, t.install.cwd);
  if (!existsSync(join(cwd, 'package.json'))) return Promise.resolve(false);
  const log = join(folder, t.install.log);
  mkdirSync(dirname(log), { recursive: true });
  const fd = openSync(log, 'a');
  const npm = join(dirname(process.execPath), 'npm');
  return new Promise((done) => {
    const child = spawn(existsSync(npm) ? npm : 'npm', ['install', '--no-audit', '--no-fund'], {
      cwd,
      stdio: ['ignore', fd, fd],
      env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}` },
    });
    child.on('error', () => (closeSync(fd), done(false)));
    child.on('close', (code) => (closeSync(fd), done(code === 0)));
  });
}

/** The planner's first Chat message, with the answers. */
export function templateChat(id: string, vars: Record<string, string>): { title: string; body: string } | null {
  const c = readTemplate(id).chat;
  return c ? { title: render(c.title, vars), body: render(c.body, vars) } : null;
}
