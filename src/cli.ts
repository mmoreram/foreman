import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Bus, type Priority } from './bus.ts';
import { configIn, fromEnv, HUMAN, loadConfig } from './config.ts';
import { ticketLine } from './format.ts';
import { serveMcp } from './mcp.ts';
import { addProject, loadProjects, readRegistry, registryPath, removeProject } from './projects.ts';
import { serve } from './server.ts';
import { claudeLogin, LOGIN_HELP } from './dispatcher.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(HERE, '..');

const USAGE = `foreman <comando> [--config foreman.json]

Foreman: Foreman Board (el panel) y Foreman Crew (los agentes de Claude Code que se piden trabajo con tickets).
Sin --config: FOREMAN_CONFIG, o foreman.json (o agent-bus.json) en la carpeta actual, o el primer proyecto registrado.

  setup                   Una vez, tras clonar: comprueba Node y claude, instala y compila el panel
  serve [--no-dispatch] [--port <n>]
                          Panel en localhost y dispatcher que despierta a los agentes,
                          de este proyecto y de los registrados (se cambia arriba en el panel).
                          Sin ningún proyecto, abre «Nuevo proyecto»
  projects                Proyectos registrados en esta máquina
  projects add <foreman.json> [--name <nombre>]
                          Registra otro proyecto para el panel
  projects remove <id>    Lo quita del panel (no borra nada de él)
  mcp                     Servidor MCP por stdio (lo arranca el dispatcher en cada ejecución)
  send --to <agente> --title <qué> --why <por qué> --done <criterio> [--done …]
       [--context …] [--limits …] [--notes …] [--priority alta|normal|baja]
                          Abre un ticket como humano
  status                  Tickets abiertos y ejecuciones de hoy`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: 'string' },
    'no-dispatch': { type: 'boolean', default: false },
    port: { type: 'string' },
    name: { type: 'string' },
    to: { type: 'string' },
    title: { type: 'string' },
    why: { type: 'string' },
    done: { type: 'string', multiple: true },
    context: { type: 'string' },
    limits: { type: 'string' },
    notes: { type: 'string' },
    priority: { type: 'string' },
  },
});

/** The project to act on: --config, FOREMAN_CONFIG, ./foreman.json (or ./agent-bus.json), or the first registered one. */
function findConfig(): string {
  const given = values.config ?? fromEnv('CONFIG');
  if (given) return resolve(given);
  const here = configIn('.');
  if (here) return here;
  const first = readRegistry()[0];
  if (first) return resolve(first.config);
  throw new Error('no sé qué proyecto usar: pasa --config <foreman.json>, ejecútalo en la carpeta de un proyecto con foreman.json, o registra uno con «projects add»');
}
// serve also starts with no project at all (it opens «Nuevo proyecto»); it picks its own below.
const configPath = ['projects', 'setup', 'serve'].includes(positionals[0]) || !positionals[0] ? '' : findConfig();
const config = configPath ? loadConfig(configPath) : (null as never);

switch (positionals[0]) {
  case 'setup':
    setup();
    break;
  case 'serve': {
    await buildPanel();
    // --config or ./foreman.json first; without them, the registered ones, or none.
    const given = values.config ?? fromEnv('CONFIG') ?? configIn('.');
    const mcpFor = (path: string) => [process.execPath, ...process.execArgv, join(HERE, 'cli.ts'), 'mcp', '--config', path];
    const projects = loadProjects(given, mcpFor);
    const port = Number(values.port ?? fromEnv('PORT') ?? projects[0]?.config.port ?? 4477);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--port: «${values.port ?? fromEnv('PORT')}» no es un puerto`);
    serve(projects, { panelDir: join(PKG, 'panel'), dispatch: !values['no-dispatch'], port, mcpFor });
    break;
  }
  case 'projects': {
    const [, action, arg] = positionals;
    if (action === 'add') {
      if (!arg) throw new Error('projects add necesita la ruta de su foreman.json');
      console.log(`Registrado «${addProject(arg, values.name)}» en ${registryPath()}. Reinicia serve para verlo en el panel.`);
    } else if (action === 'remove') {
      if (!arg) throw new Error('projects remove necesita el id del proyecto');
      console.log(removeProject(arg) ? `Quitado «${arg}». Reinicia serve.` : `No hay ningún proyecto «${arg}» registrado.`);
    } else {
      const list = readRegistry();
      console.log(`${registryPath()}\n` + (list.map((e) => `${e.id ?? '?'}\t${e.name ?? ''}\t${e.config}`).join('\n') || 'Sin proyectos registrados: solo el de --config.'));
    }
    break;
  }
  case 'mcp':
    serveMcp(config);
    break;
  case 'send': {
    if (!values.to || !values.title) throw new Error('send necesita --to, --title, --why y al menos un --done');
    const bus = new Bus(config);
    const ticket = bus.createTicket({
      from: HUMAN,
      to: values.to,
      title: values.title,
      why: values.why ?? '',
      doneWhen: values.done ?? [],
      context: values.context,
      limits: values.limits,
      notes: values.notes,
      priority: values.priority as Priority | undefined,
    });
    console.log('Creado', ticketLine(ticket));
    break;
  }
  case 'status': {
    const bus = new Bus(config);
    const open = bus.tickets().filter((t) => t.status !== 'done');
    console.log(open.map(ticketLine).join('\n') || 'No hay tickets abiertos.');
    const max = config.limits.maxRunsPerHour;
    const u = bus.usage(max ?? undefined);
    console.log(`\nÚltima hora: ${u.lastHour}${max ? `/${max}` : ''} ejecuciones · hoy: ${u.today}`);
    break;
  }
  default:
    console.log(USAGE);
}

/**
 * After a clone: checks what Foreman needs (Node is already checked by bin/foreman), installs
 * the dependencies with this Node's npm and builds the panel. Stops at the first thing missing.
 */
function setup() {
  const ok = (s: string) => console.log(`✓ ${s}`);
  const fail = (s: string) => (console.error(`✗ ${s}`), process.exit(1));
  ok(`Node ${process.versions.node} (${process.execPath})`);
  const claude = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (claude.error || claude.status !== 0)
    fail('No encuentro «claude» en el PATH. Instala Claude Code (https://claude.com/claude-code), entra con tu cuenta (claude, y luego /login) y vuelve a ejecutar setup.');
  ok(`Claude Code ${claude.stdout.trim()}`);
  // Foreman runs the terminal's claude: being logged in to the desktop app or an editor isn't enough.
  const login = claudeLogin('claude');
  if (login?.loggedIn === false) fail(LOGIN_HELP);
  if (login) ok(login.authMethod === 'claude.ai' ? 'Sesión iniciada con tu cuenta de Claude' : `Sesión iniciada (${login.authMethod ?? 'otro método'}): si es una API key, las ejecuciones se cobran aparte en vez de gastar tu suscripción`);
  // The npm that comes with this Node, so dependencies match the Node that runs the bus.
  const npmBin = join(dirname(process.execPath), 'npm');
  const npm = existsSync(npmBin) ? npmBin : 'npm';
  const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}` };
  const install = spawnSync(npm, [existsSync(join(PKG, 'package-lock.json')) ? 'ci' : 'install', '--no-audit', '--no-fund'], { cwd: PKG, env, stdio: 'inherit' });
  if (install.error || install.status !== 0) fail(`No he podido instalar las dependencias con ${npm}${install.error ? `: ${install.error.message}` : ''}.`);
  ok('Dependencias instaladas');
  buildPanel().then(
    () => {
      ok('Panel compilado');
      console.log(`\nListo. Arranca Foreman con:\n\n  ${join(PKG, 'bin/foreman')} serve\n\ny abre http://localhost:4477 para crear tu primer proyecto.`);
    },
    (e) => fail(`No he podido compilar el panel: ${(e as Error).message}`),
  );
}

async function buildPanel() {
  // esbuild and preact come from the repo's root node_modules.
  const { build } = await import('esbuild').catch(() => {
    console.error(`foreman: faltan las dependencias. Ejecuta antes: ${join(PKG, 'bin/foreman')} setup`);
    process.exit(1);
  });
  await build({
    entryPoints: [join(PKG, 'panel/src/main.tsx')],
    outfile: join(PKG, 'panel/dist/app.js'),
    bundle: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    // The typefaces stay files of their own, served from panel/fonts/ (src/server.ts).
    external: ['/fonts/*'],
    minify: true,
    logLevel: 'warning',
  });
}
