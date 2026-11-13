import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BusError, type Bus } from './bus.ts';
import type { Config } from './config.ts';
import { describeTool, killTree, runEnv, runError } from './dispatcher.ts';
import { sshBans } from './machines.ts';
import { UsageMeter } from './usage.ts';

/**
 * Actions: fixed jobs the person launches from the panel («Acciones»), each done by a run of its
 * own with Opus. The list is Foreman's, not the project's: every action is a definition with its
 * prompt, its limits and the tools it may use, so it behaves the same every time and can be
 * polished. Nothing on the board: each run goes to the actions' log. One that writes in the repo
 * waits for no agent to be working, and holds the dispatcher while it runs (no half-done work in
 * a commit). See specs/acciones.md.
 */

export type ActionInput = { id: string; label: string; placeholder?: string; long?: boolean };
export type ActionDef = {
  id: string;
  collection: string;
  name: string;
  /** One line: what it does, for the list and the search. */
  summary: string;
  /** What it will do, step by step, for its proposal before «Ejecutar». */
  does: string[];
  /** It changes files in the repo (or git): it waits for the agents and holds them while it runs. */
  writes: boolean;
  /** Claude Code tools it may use, besides reading the repo. */
  tools: string[];
  /** Foreman's MCP tools (reading the board). */
  board?: boolean;
  inputs?: ActionInput[];
  /** Among the shortcuts at the top of the panel. */
  shortcut?: boolean;
  prompt: string;
};

export const COLLECTIONS: { id: string; name: string; summary: string }[] = [
  { id: 'git', name: 'Git', summary: 'Commits, cambios, .gitignore y el push.' },
  { id: 'repo', name: 'Repositorio', summary: 'Lo que no debería estar en el repo, y lo que dejan los agentes.' },
  { id: 'foreman', name: 'Foreman', summary: 'Cómo va el trabajo del equipo.' },
];

const READ = ['Read', 'Glob', 'Grep', 'Bash(ls:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git branch:*)', 'Bash(git remote:*)', 'Bash(git rev-parse:*)', 'Bash(git check-ignore:*)', 'Bash(git ls-files:*)', 'Bash(du:*)', 'Bash(wc:*)'];

export const ACTIONS: ActionDef[] = [
  {
    id: 'git-commit',
    collection: 'git',
    name: 'Commit con todos los cambios',
    summary: 'Revisa lo que ha cambiado y hace un commit con todo, con un mensaje claro.',
    does: [
      'Mira qué ha cambiado (git status y git diff).',
      'Comprueba que no se cuela nada que no debería: secretos, .env, bases de datos, capturas, ficheros enormes. Si hay algo así, para y te lo dice.',
      'Añade todo (git add -A) y hace el commit, con un mensaje que explica el porqué, al estilo de los commits del repo.',
      'No hace push.',
    ],
    writes: true,
    tools: [...READ, 'Bash(git add:*)', 'Bash(git commit:*)'],
    board: true,
    inputs: [{ id: 'message', label: 'Mensaje del commit (opcional)', placeholder: 'Si lo dejas vacío, lo escribe a partir de los cambios', long: true }],
    shortcut: true,
    prompt: `Haz un commit con todos los cambios del repo.

1. Mira el estado: git status, git diff --stat y git diff (también lo nuevo sin seguimiento). Si no hay nada que commitear, dilo y termina.
2. Revisa que no se cuele nada que no debería ir a git: secretos (.env, claves, tokens, contraseñas en el código), bases de datos y sus ficheros (-wal, -shm), logs, capturas y carpetas temporales de agentes (.shots-*, .foreman-shots), dependencias (node_modules) o ficheros muy grandes. Si encuentras algo así, NO hagas el commit: di qué es y en qué ruta, sin enseñar el contenido de un secreto, y sugiere añadirlo al .gitignore (eso lo hace la acción «Revisar el .gitignore»).
3. Si todo está bien: git add -A y git commit.
4. El mensaje: si la persona te ha dado uno, úsalo tal cual. Si no, mira el estilo de los últimos commits (git log --oneline -15) y escribe uno en esa línea: una primera línea corta que diga qué cambia, y si hace falta un cuerpo breve con el porqué. Si te ayuda, mira con list_tickets qué tickets se cerraron hace poco para entender por qué cambió.
5. Nunca hagas push, ni amend, ni rebase, ni cambies de rama.

Termina con: el mensaje del commit, su hash corto y qué ficheros incluye (resumido si son muchos).`,
  },
  {
    id: 'git-changes',
    collection: 'git',
    name: 'Qué ha cambiado y por qué',
    summary: 'Explica en llano lo que hay sin commitear y lo último que se ha hecho.',
    does: ['Lee los cambios sin commitear y los últimos commits.', 'Los relaciona con los tickets que se han cerrado.', 'Te lo explica en llano, agrupado por tema. No cambia nada.'],
    writes: false,
    tools: READ,
    board: true,
    shortcut: true,
    prompt: `Explícale a la persona qué ha cambiado en el repo y por qué, sin cambiar nada.

1. Lo que hay sin commitear: git status y git diff (y lo nuevo sin seguimiento).
2. Lo último que se ha commiteado: git log --oneline -20 y, si la rama sigue a otra remota, lo que va por delante de ella (git status -sb).
3. Con list_tickets y get_ticket, relaciona los cambios con los tickets que se han cerrado o están en marcha: quién lo hizo y para qué.

Responde agrupado por tema, en lenguaje llano (qué cambia para quien usa el producto, no la lista de ficheros), y al final lo que convendría hacer: si hay algo listo para commitear, algo a medias o algo raro.`,
  },
  {
    id: 'git-ignore',
    collection: 'git',
    name: 'Revisar el .gitignore',
    summary: 'Busca lo que no debería ir a git y lo añade al .gitignore.',
    does: [
      'Mira lo que hay sin seguimiento y lo que ya está en git.',
      'Añade al .gitignore lo que no debería subirse (dependencias, compilados, datos, logs, secretos, capturas de agentes), con un comentario por bloque.',
      'Solo toca el .gitignore. Si hay algo ya commiteado que no debería estar, te lo dice, sin sacarlo de git.',
    ],
    writes: true,
    tools: [...READ, 'Edit', 'Write'],
    prompt: `Revisa el .gitignore del repo y déjalo bien.

1. Lee el .gitignore actual (si no hay, se crea en la raíz).
2. Mira lo que hay sin seguimiento (git status --porcelain --ignored y git ls-files --others --exclude-standard) y qué tipo de proyecto es (package.json, pyproject, etc.).
3. Añade lo que no debería ir a git y falte: dependencias (node_modules, .venv…), compilados y cachés, bases de datos locales y sus ficheros, logs, ficheros de entorno con secretos (.env, .env.*, pero no los .env.example), carpetas de datos de Foreman (.foreman/, .agent-bus/), capturas y temporales de agentes (.shots-*/, .foreman-shots/), y lo del sistema y los editores (.DS_Store, .idea/, .vscode/).
4. Ordénalo por bloques, cada uno con un comentario de una línea. No borres reglas que ya estaban salvo que estén repetidas.
5. Solo puedes editar el .gitignore. Si ves ficheros ya commiteados que no deberían estar (un .env, una base de datos), NO los saques de git: díselo a la persona con la ruta y el comando que lo haría (git rm --cached …).

Termina con lo que has añadido y por qué, y lo que la persona debería mirar.`,
  },
  {
    id: 'git-push',
    collection: 'git',
    name: 'Preparar el push',
    summary: 'Comprueba que está todo listo para subir y te da el comando exacto.',
    does: ['Comprueba la rama, a dónde sube y qué commits van.', 'Avisa si hay algo sin commitear o algo raro en lo que sube.', 'Te da el comando exacto para hacer el push tú. No lo hace.'],
    writes: false,
    tools: READ,
    shortcut: true,
    prompt: `Prepara el push para que lo haga la persona: tú no puedes hacer push.

1. git status -sb, git branch -vv y git remote -v: en qué rama está, qué remota sigue y cuántos commits van por delante.
2. Lista los commits que subirían (git log --oneline @{u}..HEAD, o los de la rama si aún no sigue ninguna remota).
3. Avisa de lo que no cuadre: cambios sin commitear, commits con secretos o ficheros que no deberían ir (míralo con git show --stat), una rama sin remota, o que vaya por detrás de la remota (entonces hace falta un pull antes).
4. Si está lista, da el comando exacto en un bloque de código (por ejemplo git push, o git push -u origin <rama> si aún no tiene remota).

No hagas push, ni pull, ni cambies nada.`,
  },
  {
    id: 'repo-secrets',
    collection: 'repo',
    name: 'Buscar secretos y lo que no debería subirse',
    summary: 'Revisa el repo en busca de claves, contraseñas y ficheros que no deberían estar.',
    does: ['Busca secretos en lo que está en git y en lo que se subiría (claves, tokens, contraseñas, .env, claves privadas).', 'Busca ficheros que no deberían estar: bases de datos, volcados, ficheros enormes.', 'Te dice qué y dónde, sin enseñar los secretos. No cambia nada.'],
    writes: false,
    tools: READ,
    prompt: `Busca en el repo secretos y ficheros que no deberían estar en git, sin cambiar nada.

1. Lo que está en git (git ls-files) y lo que se subiría (lo nuevo sin seguimiento que no está ignorado).
2. Secretos: ficheros .env o de credenciales, claves privadas (BEGIN … PRIVATE KEY), tokens con forma conocida (ghp_, sk-, AKIA, xox…), contraseñas o claves escritas en el código o en la configuración, cadenas de conexión con contraseña. Usa Grep con cuidado: nada de volcar ficheros enteros.
3. Lo que no debería estar: bases de datos y volcados, ficheros muy grandes (más de 5 MB), compilados, dependencias.
4. Mira también en el historial reciente si algún secreto se commiteó y luego se borró (git log -p -S para las cadenas sospechosas, solo los últimos 50 commits).

NUNCA escribas el valor de un secreto en tu respuesta: di el fichero, la línea y de qué tipo es (por ejemplo «token de GitHub»), con el valor tachado. Termina con lo que conviene hacer con cada cosa (rotar la clave, sacarla de git, moverla a un .env ignorado).`,
  },
  {
    id: 'repo-cleanup',
    collection: 'repo',
    name: 'Limpiar lo que dejan los agentes',
    summary: 'Recoge capturas, temporales y restos de los agentes en una papelera que se puede deshacer.',
    does: [
      'Busca restos sin seguimiento en git: carpetas de capturas (.shots-*), temporales, logs y pruebas sueltas.',
      'Los mueve a .foreman/papelera/<fecha>/, sin borrar nada: se pueden recuperar.',
      'Nunca toca lo que está en git ni lo que está fuera del repo.',
    ],
    writes: true,
    tools: [...READ, 'Bash(mkdir:*)', 'Bash(mv:*)'],
    prompt: `Recoge los restos que dejan los agentes en el repo, sin borrar nada.

1. Busca lo que no está en git y no está ignorado o está ignorado pero es claramente un resto (git status --porcelain --ignored): carpetas de capturas (.shots-*, .foreman-shots, screenshots sueltas en la raíz), temporales (tmp/, *.tmp, scratch), logs sueltos (*.log fuera de carpetas de logs del producto), pruebas y salidas sueltas que dejó un agente.
2. Muévelos con mv a .foreman/papelera/<AAAA-MM-DD-HHMM>/, conservando su ruta relativa (mkdir -p antes). No uses rm: así se pueden recuperar.
3. NUNCA muevas nada que esté en git (git ls-files), nada fuera del repo, ni dependencias, datos del producto, bases de datos, .env o .foreman/.agent-bus. Si dudas de algo, no lo muevas: lístalo como dudoso.

Termina con lo que has movido (y dónde está ahora), lo que has dejado por dudoso y cómo recuperarlo (mv de vuelta).`,
  },
  {
    id: 'foreman-day',
    collection: 'foreman',
    name: 'Resumen del día',
    summary: 'Qué ha hecho hoy el equipo, qué está en marcha y qué te espera.',
    does: ['Lee los tickets del día en el tablero.', 'Te cuenta qué se ha cerrado, qué está en marcha, qué te espera a ti y qué ha ido mal. No cambia nada.'],
    writes: false,
    tools: ['Read', 'Glob', 'Grep'],
    board: true,
    shortcut: true,
    prompt: `Haz el resumen del día del equipo, sin cambiar nada.

Con list_tickets (y get_ticket para lo que haga falta), cuenta:
1. Qué se ha cerrado hoy, agrupado por tema, en lenguaje llano: qué cambia para el producto.
2. Qué está en marcha y quién lo lleva.
3. Qué espera a la persona: preguntas, aprobaciones y tareas. Esto, lo primero y con los números de ticket.
4. Qué ha ido mal: tickets fallidos, ejecuciones cortadas, cosas que llevan mucho paradas.

Corto y al grano: que se lea en un minuto.`,
  },
  {
    id: 'foreman-stuck',
    collection: 'foreman',
    name: 'Revisar los tickets atascados',
    summary: 'Busca los tickets parados y te dice por qué y qué haría con cada uno.',
    does: ['Busca los tickets que llevan tiempo parados: bloqueados, esperando, cortados o sin nadie que los coja.', 'Mira cada uno y te dice por qué está parado y qué harías. No cambia nada.'],
    writes: false,
    tools: ['Read', 'Glob', 'Grep'],
    board: true,
    shortcut: true,
    prompt: `Revisa los tickets atascados, sin cambiar nada.

Con list_tickets y get_ticket, busca los que no avanzan: bloqueados o esperando desde hace horas, con ejecuciones cortadas o fallidas, en backlog sin que nadie los coja, o esperando a otros tickets que tampoco avanzan.

Para cada uno: en qué está, por qué está parado (con lo que dicen su conversación y sus ejecuciones) y qué harías (responder algo concreto, dividirlo, pasárselo a otro agente, cerrarlo…). Lo que dependa de la persona, primero. Corto: una entrada por ticket.`,
  },
];

export const actionDef = (id: string) => ACTIONS.find((a) => a.id === id) ?? null;

export type ActionStatus = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
export type ActionRun = {
  id: number;
  action: string;
  name: string;
  inputs: Record<string, string>;
  status: ActionStatus;
  result: string | null;
  error: string | null;
  steps: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

const now = () => new Date().toISOString();
const MAX_STEPS = 300;

function toRun(r: Record<string, any>): ActionRun {
  return {
    id: Number(r.id),
    action: String(r.action),
    name: actionDef(String(r.action))?.name ?? String(r.action),
    inputs: r.inputs ? JSON.parse(String(r.inputs)) : {},
    status: r.status,
    result: r.result ?? null,
    error: r.error ?? null,
    steps: r.steps ? JSON.parse(String(r.steps)) : [],
    createdAt: String(r.created_at),
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
  };
}

/** The protocol every action run gets, on top of its own prompt. */
function actionProtocol(config: Config, a: ActionDef): string {
  return `
## Cómo trabajas aquí: una acción de Foreman

La persona ha lanzado desde el panel de Foreman la acción «${a.name}» en el proyecto «${config.name}». No es un ticket: haces solo esto, ahora, y lo que escribas al final de tu turno es lo que ella lee en el registro de acciones. En español, en Markdown, claro y al grano.

- Haz exactamente lo que dice la acción, ni más ni menos. Si algo no cuadra o es arriesgado, para y explícalo en vez de improvisar.
- Nunca hagas git push, ni despliegues, ni toques nada fuera del repo.
- Nunca pidas ni escribas contraseñas, tokens ni claves.
`;
}

/**
 * Runs the actions: one headless Claude Code turn each, with Opus, its own prompt and only its
 * tools. Several may run at once, except those that write in the repo: one at a time, and only
 * when no agent is working (they wait in «waiting»).
 */
export class Actions {
  private runs = new Map<number, ChildProcess>();
  private stopped = false;
  hold = false;
  /** Set by the server: how many of the crew's runs are going (the repo is theirs then). */
  agentsWorking: () => number = () => 0;

  private bus: Bus;
  private config: Config;
  private mcpCommand: string[];
  private onChange: () => void;

  constructor(bus: Bus, config: Config, mcpCommand: string[], onChange: () => void) {
    this.bus = bus;
    this.config = config;
    this.mcpCommand = mcpCommand;
    this.onChange = onChange;
  }

  private get db() {
    return this.bus.db;
  }

  list(limit = 50): ActionRun[] {
    return this.db.prepare('SELECT * FROM action_runs ORDER BY id DESC LIMIT ?').all(limit).map(toRun);
  }

  get(id: number): ActionRun {
    const r = this.db.prepare('SELECT * FROM action_runs WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe la acción ${id}`);
    return toRun(r);
  }

  /** A run going, or waiting for its turn. */
  active(): ActionRun[] {
    return this.db.prepare("SELECT * FROM action_runs WHERE status IN ('waiting', 'running') ORDER BY id").all().map(toRun);
  }

  /**
   * An action that writes in the repo is going, or waiting for the agents to finish: the
   * dispatcher starts nothing new meanwhile (else a busy board would keep it waiting forever).
   */
  writing(): string | null {
    const w = this.active().find((r) => actionDef(r.action)?.writes);
    if (!w) return null;
    return w.status === 'running'
      ? `La acción «${w.name}» está escribiendo en el repo: los agentes esperan a que termine`
      : `La acción «${w.name}» espera a que terminen los agentes para escribir en el repo: no empiezo nada nuevo`;
  }

  running(): number {
    return this.runs.size;
  }

  /** «Ejecutar»: queued; it starts now if it can. */
  start(actionId: string, inputs: Record<string, unknown> = {}): ActionRun {
    const a = actionDef(actionId);
    if (!a) throw new BusError(`no existe la acción «${actionId}»`);
    const clean: Record<string, string> = {};
    for (const i of a.inputs ?? []) {
      const v = typeof inputs[i.id] === 'string' ? (inputs[i.id] as string).trim() : '';
      if (v.length > 4000) throw new BusError(`«${i.label}»: como mucho 4000 caracteres`);
      if (v) clean[i.id] = v;
    }
    if (a.writes && this.active().some((r) => r.action === a.id)) throw new BusError(`«${a.name}» ya está en marcha o esperando`);
    const id = Number(this.db.prepare("INSERT INTO action_runs (action, inputs, status, created_at) VALUES (?, ?, 'waiting', ?)").run(a.id, JSON.stringify(clean), now()).lastInsertRowid);
    this.onChange();
    this.pump();
    return this.get(id);
  }

  cancel(id: number) {
    const r = this.get(id);
    if (r.status === 'waiting') {
      this.db.prepare("UPDATE action_runs SET status = 'cancelled', error = 'Cancelada antes de empezar.', finished_at = ? WHERE id = ?").run(now(), id);
      this.onChange();
      return;
    }
    const child = this.runs.get(id);
    if (child) killTree(child);
  }

  /** At start: what a restart cut is marked as such; what waited, waits on. */
  resume() {
    this.db.prepare("UPDATE action_runs SET status = 'failed', error = 'Foreman se reinició mientras se hacía: mira cómo quedó antes de repetirla.', finished_at = ? WHERE status = 'running'").run(now());
    this.pump();
  }

  stop() {
    this.stopped = true;
    for (const c of this.runs.values()) killTree(c);
  }

  /** Starts what can start: reading ones at once; a writing one alone, with no agent working. */
  pump() {
    if (this.stopped || this.hold) return;
    for (const r of this.active()) {
      if (r.status !== 'waiting') continue;
      const a = actionDef(r.action);
      if (!a) {
        this.db.prepare("UPDATE action_runs SET status = 'failed', error = 'Esa acción ya no existe.', finished_at = ? WHERE id = ?").run(now(), r.id);
        continue;
      }
      if (a.writes && (this.agentsWorking() > 0 || this.active().some((x) => x.status === 'running' && actionDef(x.action)?.writes))) continue;
      this.run(a, r);
    }
  }

  private run(a: ActionDef, r: ActionRun) {
    const { config } = this;
    const identity = { FOREMAN_ACTION: a.id };
    const mcpConfig = JSON.stringify({ mcpServers: a.board ? { [config.mcpName]: { command: this.mcpCommand[0], args: this.mcpCommand.slice(1), env: identity } } : {} });
    const inputs = Object.entries(r.inputs)
      .map(([k, v]) => `- ${a.inputs?.find((i) => i.id === k)?.label ?? k}: ${v}`)
      .join('\n');
    const prompt = `${a.prompt}${inputs ? `\n\nLo que ha indicado la persona:\n${inputs}` : ''}`;
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--name', `foreman acción ${a.id}`,
      '--append-system-prompt', actionProtocol(config, a),
      '--mcp-config', mcpConfig,
      '--strict-mcp-config',
      '--permission-mode', 'dontAsk',
      '--permission-prompts', 'none',
      '--allowedTools', ...a.tools, ...(a.board ? [`mcp__${config.mcpName}__*`] : []),
      '--disallowedTools', 'Bash(git push:*)', 'WebSearch', 'WebFetch', ...sshBans(),
      '--model', 'opus',
      '--no-session-persistence',
    ];
    const startedAt = now();
    this.db.prepare("UPDATE action_runs SET status = 'running', started_at = ? WHERE id = ?").run(startedAt, r.id);
    const logPath = join(dirname(config.db), 'logs', `action-${a.id}-${startedAt.replace(/[:.]/g, '-')}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    const log = createWriteStream(logPath);
    const child = spawn(config.claudeBin, args, { cwd: config.root, env: { ...process.env, ...runEnv(config), ...identity }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    this.runs.set(r.id, child);
    this.onChange();
    child.stdin!.on('error', () => {});
    child.stdin!.end(prompt);
    const steps: string[] = [];
    const root = config.root.endsWith('/') ? config.root : `${config.root}/`;
    let out: any = null;
    let pending = '';
    const meter = new UsageMeter();
    this.bus.tapMeter(meter, { source: 'action', agent: 'Acción', where: a.name, steps: true }, describeTool);
    let stderr = '';
    let lastSave = 0;
    const save = (force = false) => {
      if (!force && Date.now() - lastSave < 1000) return;
      lastSave = Date.now();
      this.db.prepare('UPDATE action_runs SET steps = ? WHERE id = ?').run(JSON.stringify(steps), r.id);
      this.onChange();
    };
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      meter.feed(event);
      if (event.type === 'result') out = event;
      if (event.type === 'rate_limit_event') this.bus.setQuota(event.rate_limit_info);
      for (const part of event.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part.type !== 'tool_use' || steps.length >= MAX_STEPS) continue;
        steps.push(describeTool(part.name, part.input).replaceAll(root, ''));
        save();
      }
    };
    child.stdout!.on('data', (d: Buffer) => {
      log.write(d);
      pending += d;
      const lines = pending.split('\n');
      pending = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr!.on('data', (d) => ((stderr += d), log.write(d)));
    const timeout = setTimeout(() => killTree(child), config.limits.runTimeoutMinutes * 60_000);
    let finished = false;
    const finish = (code: number | null, spawnError?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      log.end();
      onLine(pending);
      this.bus.recordUsage({ source: 'action', ref: a.id }, meter);
      this.runs.delete(r.id);
      const ok = (code === 0 || out) && out && !out.is_error && typeof out.result === 'string';
      const killed = !spawnError && code === null && !ok;
      if (!this.stopped) {
        save(true);
        this.db
          .prepare('UPDATE action_runs SET status = ?, result = ?, error = ?, finished_at = ? WHERE id = ?')
          .run(
            ok ? 'done' : killed ? 'cancelled' : 'failed',
            ok ? out.result : null,
            ok ? null : killed ? 'Cancelada (o superó el tiempo máximo).' : spawnError?.message ?? runError(out?.result || stderr.trim().slice(-1000) || `código de salida ${code}`),
            now(),
            r.id,
          );
      }
      this.onChange();
      this.pump();
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  }
}
