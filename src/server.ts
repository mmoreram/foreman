import { existsSync, readFileSync, watchFile } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, relative, sep } from 'node:path';
import { Bus, BusError, DECISION_MODES, DEPLOY_STEPS, MAX_CONCURRENCY, MAX_IMAGE_BYTES, MAX_IMAGES, type DecisionMode, type DeployTarget, type Priority, type Upload } from './bus.ts';
import { agentMcpServers, HUMAN, loadConfig, type McpServer } from './config.ts';
import { openEntry, registryPath, type Project } from './projects.ts';
import { Chat } from './chat.ts';
import { Dispatcher, explainTicket, probeQuota } from './dispatcher.ts';
import { weeklyPace } from './loop.ts';
import { listSpecs, readSpec } from './specs.ts';
import { claudeMcpServers, mcpServerAt, setMcpServer, settingsView, testMcpServer } from './settings.ts';
import { Setup } from './setup.ts';
import { readTodo } from './todo.ts';
import { runButton } from './buttons.ts';

const MAX_BODY = 256 * 1024;
/** How old the plan usage can get before the server asks for it again (only while the panel is open). */
const QUOTA_STALE_MS = 10 * 60_000;
/** A new ticket can carry images, sent as base64 (a third bigger than the files). */
const MAX_TICKET_BODY = MAX_BODY + Math.ceil((MAX_IMAGES * MAX_IMAGE_BYTES * 4) / 3);

function readJson(req: IncomingMessage, max = MAX_BODY): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) return reject(new BusError('petición demasiado grande')), req.destroy();
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new BusError('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * A write from the panel: it sends X-Foreman, which a cross-site form can't send without a CORS
 * preflight we never answer. X-Agent-Bus is what a panel loaded before the rename still sends.
 */
const fromPanel = (req: IncomingMessage) => req.headers['x-foreman'] === '1' || req.headers['x-agent-bus'] === '1';

/** A server from the panel's form: a command with its arguments and env, or a URL. */
function formServer(v: any): McpServer {
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
  if (str(v?.url)) return { type: v.type === 'sse' ? 'sse' : 'http', url: str(v.url) };
  const command = str(v?.command);
  if (!command) throw new BusError('falta el comando del servidor');
  const args = Array.isArray(v?.args) ? v.args.map(str).filter(Boolean) : [];
  const env: Record<string, string> = {};
  for (const line of str(v?.env).split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
    else if (line.trim()) throw new BusError(`env: «${line.trim()}» no es NOMBRE=valor`);
  }
  return { command, ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) };
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

const images = (v: unknown): Upload[] =>
  (Array.isArray(v) ? v : []).map((i) => ({ name: text(i?.name), type: text(i?.type), data: Buffer.from(text(i?.data), 'base64') }));

type Send = (status: number, body: unknown, type?: string) => void;
type ProjectSummary = { id: string; name: string; waiting: number; tasks: number; running: number };

/**
 * One project: its bus, dispatcher and chat, and its part of the API. Each runs its own agents
 * in its own repo; the server only picks which one a request is for.
 */
function openProject(project: Project, opts: { mcpCommand: string[]; dispatch: boolean }, others: () => ProjectSummary[]) {
  const { config } = project;
  const bus = new Bus(config);
  const clients = new Set<ServerResponse>();
  let localVersion = 0;
  const changed = () => localVersion++;
  const dispatcher = new Dispatcher(bus, config, opts.mcpCommand, changed);
  const chat = new Chat(bus, config, opts.mcpCommand, changed);
  // With --no-dispatch nothing starts, not even from the panel's actions.
  const tick = () => opts.dispatch && dispatcher.tick();

  // PRAGMA data_version moves when another process (an agent's MCP server) commits;
  // localVersion covers this process's own writes.
  let lastSeen = '';
  setInterval(() => {
    const v = `${bus.dataVersion()}:${localVersion}`;
    if (v === lastSeen) return;
    lastSeen = v;
    for (const c of clients) c.write(`event: change\ndata: ${v}\n\n`);
  }, 500);
  setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 25_000);
  // Plan usage comes with every run. When nothing has run for a while and the panel is open,
  // ask for it with a minimal call so the numbers at the top stay current.
  let probing = false;
  const refreshQuota = async () => {
    if (probing) return;
    probing = true;
    changed();
    try {
      await probeQuota(bus, config);
    } finally {
      probing = false;
      changed();
    }
  };
  setInterval(() => {
    const at = bus.quota()?.at;
    const stale = !at || Date.now() - Date.parse(at) > QUOTA_STALE_MS;
    if (stale && clients.size && !bus.isPaused() && !dispatcher.runningRuns().length) refreshQuota();
    // The loop decides on the plan's usage, panel open or not.
    else if (opts.dispatch && !dispatcher.runningRuns().length && bus.loopGate().quotaStale) refreshQuota();
  }, 60_000);

  // Plain-language summaries of tickets, written on request (one at a time per ticket).
  const explaining = new Set<number>();
  const explain = async (id: number) => {
    if (explaining.has(id)) return;
    explaining.add(id);
    changed();
    try {
      const text = await explainTicket(bus, config, id);
      if (text) bus.setExplanation(id, { text, at: new Date().toISOString(), messages: bus.messages(id).length, runs: bus.runs(id).length });
    } finally {
      explaining.delete(id);
      changed();
    }
  };

  // Top bar buttons. A run left half-way by a Foreman that stopped (maybe the button restarted
  // it) is over: nothing is waiting for it any more.
  for (const b of bus.buttons())
    if (b.lastRun && !b.lastRun.finishedAt) bus.saveButtonRun(b.id, { ...b.lastRun, finishedAt: new Date().toISOString(), output: `${b.lastRun.output}\nForeman se paró mientras se ejecutaba: no se sabe cómo acabó.`.trim() });
  const pressButton = (id: string) => {
    const b = bus.button(id);
    if (b.status !== 'approved') throw new BusError('este botón aún no está aprobado');
    if (b.lastRun && !b.lastRun.finishedAt) throw new BusError('ya se está ejecutando');
    const started = runButton(b, config.root, (run) => {
      bus.saveButtonRun(id, run);
      changed();
    });
    if (!started.finishedAt) bus.saveButtonRun(id, started);
  };

  // Polling survives editors that replace the file instead of writing it in place.
  watchFile(config.todoFile, { interval: 1000 }, changed);
  // Agents, planners and limits are read live from this object, so a new agent in the config
  // starts taking its tickets without a restart. Paths, port and database stay as they started.
  watchFile(project.configPath, { interval: 1000 }, () => {
    try {
      const next = loadConfig(project.configPath);
      Object.assign(config, { agents: next.agents, planners: next.planners, limits: next.limits, defaults: next.defaults, deployAgent: next.deployAgent, deployFixAgent: next.deployFixAgent, loopAgent: next.loopAgent, docsAgent: next.docsAgent, docsAudience: next.docsAudience, guide: next.guide, specs: next.specs, timezone: next.timezone, autopilot: next.autopilot, humanColor: next.humanColor, claudeBin: next.claudeBin });
      console.log(`foreman: ${project.id}: configuración recargada (${config.agents.map((a) => a.id).join(', ')})`);
      changed();
      tick();
    } catch (e) {
      console.error(`foreman: ${project.id}: no recargo la configuración: ${(e as Error).message}`);
    }
  });

  const state = () => ({
    project: { id: project.id, name: project.name },
    projects: others(),
    agents: config.agents.map((a) => ({ id: a.id, name: a.name, description: a.description, owns: a.owns ?? [], color: a.color, decisions: bus.decisionMode(a.id), model: bus.agentModel(a.id), mcp: Object.keys(agentMcpServers(config, a)) })),
    human: { id: HUMAN, name: 'Tú', color: config.humanColor },
    planners: config.planners,
    tickets: bus.tickets({ archived: false }),
    archived: bus.history({ limit: 0 }).total,
    running: dispatcher.runningRuns(),
    usage: bus.usage(config.limits.maxRunsPerHour ?? undefined),
    agentStats: bus.agentStats(),
    limits: { ...config.limits, maxConcurrentRuns: bus.concurrency() },
    maxConcurrency: MAX_CONCURRENCY,
    paused: bus.isPaused(),
    quota: bus.quota(),
    quotaRefreshing: probing,
    today: bus.daySummary(),
    alerts: bus.alerts(),
    questions: bus.waitingQuestions(),
    tasks: bus.taskCounts(),
    reports: bus.reportCounts(),
    deploy: { agent: config.agents.some((a) => a.id === config.deployAgent) ? config.deployAgent : null, open: bus.openDeploy()?.id ?? null, steps: DEPLOY_STEPS },
    chat: { agent: chat.agent()?.id ?? null, running: chat.status(), unread: chat.agent() ? bus.chatUnread(chat.agent()!.id) : 0 },
    autopilot: { enabled: config.autopilot, timezone: config.timezone, active: bus.schedules().filter((x) => x.status === 'active').length },
    loop: config.loopAgent ? { agent: config.loopAgent, status: bus.loop()?.status ?? null } : null,
    specs: { folders: config.specs.map((d) => relative(config.root, d).split(sep).join('/') || '.') },
    buttons: bus.buttons(),
    blocked: opts.dispatch ? dispatcher.blocked : 'Dispatcher desactivado (--no-dispatch)',
  });

  /** The Configuración tab, read from the file as it is now (it may have just been written). */
  const settingsPage = () => {
    let current = config;
    try {
      current = loadConfig(project.configPath);
    } catch {}
    return {
      ...settingsView(current, project.configPath),
      known: claudeMcpServers(current).map(({ server, ...k }) => k),
    };
  };

  const detail = (id: number) => ({
    ticket: bus.ticket(id),
    messages: bus.messages(id),
    children: bus.children(id),
    runs: bus.runs(id),
    explanation: bus.explanation(id),
    explaining: explaining.has(id),
    tasks: bus.tasks({ ticketId: id }),
  });

  /** For the screen with every project (/): what is happening in this one, in a few lines. */
  const overview = () => {
    const tickets = bus.tickets({ archived: false });
    const running = dispatcher.runningRuns();
    const runningIds = new Set(running.map((r) => r.ticketId));
    // The board's columns, as the panel draws them (columnOf in panel/src/shared.tsx).
    const column = (t: (typeof tickets)[number]) =>
      t.status === 'backlog' && t.waitFor.length
        ? 'blocked'
        : t.status === 'doing' && t.wake && !runningIds.has(t.id)
          ? 'backlog'
          : t.status === 'doing' && !runningIds.has(t.id) && !t.wake && t.awaiting && t.awaiting !== 'human'
            ? 'blocked'
            : t.status;
    const counts = { backlog: 0, doing: 0, blocked: 0, waiting: 0, done: 0 };
    for (const t of tickets) counts[column(t)]++;
    const title = (id: number) => tickets.find((t) => t.id === id)?.title ?? bus.ticketOrNull(id)?.title ?? '';
    const questions = bus.waitingQuestions();
    const since = Date.now() - 24 * 3600_000;
    const chatting = chat.status();
    const next = bus.schedules().filter((x) => x.status === 'active' && x.nextRunAt).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!))[0];
    return {
      id: project.id,
      name: project.name,
      agents: config.agents.map((a) => ({ id: a.id, name: a.name, color: a.color })),
      paused: bus.isPaused(),
      blocked: opts.dispatch ? dispatcher.blocked : null,
      running: running.map((r) => ({ ...r, title: title(r.ticketId) })),
      chat: chatting && chat.agent() ? { agent: chat.agent()!.id, startedAt: chatting.startedAt } : null,
      counts,
      waiting: tickets
        .filter((t) => t.status === 'waiting')
        .map((t) => ({ id: t.id, title: t.title, owner: t.owner, question: questions[t.id]?.text ?? null, at: questions[t.id]?.at ?? t.updatedAt })),
      tasks: bus
        .tasks({ closedLimit: 0 })
        .filter((x) => x.status === 'open')
        .map((x) => ({ id: x.id, title: x.title, agent: x.agent, blocking: x.blocking, at: x.createdAt })),
      today: bus.daySummary(),
      runs: bus
        .runs(undefined, 500)
        .filter((r) => Date.parse(r.startedAt) >= since || !r.endedAt || Date.parse(r.endedAt) >= since)
        .map((r) => ({ agent: r.agent, ticketId: r.ticketId, status: r.status, startedAt: r.startedAt, endedAt: r.endedAt })),
      recent: tickets
        .filter((t) => t.status === 'done')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 3)
        .map((t) => ({ id: t.id, title: t.title, owner: t.owner, outcome: t.outcome, at: t.updatedAt })),
      reports: bus.reportCounts().unseen,
      loop: config.loopAgent ? (bus.loop()?.status ?? null) : null,
      nextSchedule: next ? { id: next.id, title: next.template.title, at: next.nextRunAt } : null,
    };
  };

  const taskList = () => bus.tasks().map((task) => ({ ...task, messages: bus.taskMessages(task.id) }));

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL, path: string, send: Send) => {
    if (req.method === 'GET') {
      if (path === '/api/state') return send(200, state());
      const m = path.match(/^\/api\/tickets\/(\d+)$/);
      if (m) return send(200, detail(Number(m[1])));
      const img = path.match(/^\/api\/tickets\/(\d+)\/images\/(\d+)$/);
      if (img) {
        const a = bus.ticket(Number(img[1])).attachments[Number(img[2])];
        if (!a || !existsSync(a.path)) return send(404, { error: 'no encontrado' });
        res.writeHead(200, { 'content-type': a.type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' });
        return res.end(readFileSync(a.path));
      }
      const mi = path.match(/^\/api\/messages\/(\d+)\/images\/(\d+)$/);
      if (mi) {
        const a = bus.message(Number(mi[1])).images[Number(mi[2])];
        if (!a || !existsSync(a.path)) return send(404, { error: 'no encontrado' });
        res.writeHead(200, { 'content-type': a.type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' });
        return res.end(readFileSync(a.path));
      }
      const si = path.match(/^\/api\/schedules\/(\d+)\/images\/(\d+)$/);
      if (si) {
        const a = bus.schedule(Number(si[1])).template.images[Number(si[2])];
        if (!a || !existsSync(a.path)) return send(404, { error: 'no encontrado' });
        res.writeHead(200, { 'content-type': a.type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' });
        return res.end(readFileSync(a.path));
      }
      if (path === '/api/schedules/calendar')
        return send(200, { timezone: config.timezone, occurrences: bus.calendar(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '') });
      if (path === '/api/schedules')
        return send(200, {
          timezone: config.timezone,
          schedules: bus.schedules({ includeFinished: true }).map((x) => ({ ...x, lastTicket: x.lastTicketId ? bus.ticketOrNull(x.lastTicketId) : null })),
        });
      const sr = path.match(/^\/api\/schedules\/(\d+)\/runs$/);
      if (sr) return send(200, bus.scheduleRuns(Number(sr[1])));
      const ev = path.match(/^\/api\/tickets\/(\d+)\/events$/);
      if (ev) return send(200, bus.ticketEvents(Number(ev[1])));
      if (path === '/api/history') {
        const n = (k: string) => Number(url.searchParams.get(k)) || undefined;
        return send(200, bus.history({ q: url.searchParams.get('q') ?? '', owner: url.searchParams.get('agent') ?? '', limit: n('limit'), offset: n('offset') }));
      }
      if (path === '/api/chat') return send(200, chat.messages());
      if (path === '/api/tasks') return send(200, taskList());
      if (path === '/api/reports') return send(200, bus.reports());
      if (path === '/api/deploys') return send(200, { preview: bus.deployPreview(), deploys: bus.deploys() });
      const r = path.match(/^\/api\/runs\/(\d+)\/events$/);
      if (r) return send(200, bus.runEvents(Number(r[1])));
      if (path === '/api/loop') {
        const quota = bus.quota();
        const week = quota?.sevenDay?.resetsAt ? weeklyPace(quota.sevenDay.resetsAt, Date.now()) : null;
        const brief = (id: number) => {
          const t = bus.ticketOrNull(id);
          return t && { id, title: t.title, status: t.status, outcome: t.outcome, owner: t.owner };
        };
        return send(200, {
          agent: config.loopAgent,
          loop: bus.loop(),
          gate: bus.loopGate(),
          quota,
          weekPace: week?.allowed ?? null,
          turns: bus.loopTurns().map((t) => ({ ...t, turn: brief(t.ticketId), tickets: t.tickets.map(brief).filter(Boolean) })),
        });
      }
      if (path === '/api/settings') return send(200, settingsPage());
      if (path === '/api/specs') return send(200, listSpecs(config));
      if (path === '/api/specs/file') {
        const spec = readSpec(config, url.searchParams.get('path') ?? '');
        return spec ? send(200, spec) : send(404, { error: 'Ese documento no está en las carpetas de especificaciones.' });
      }
      if (path === '/api/todo') return send(200, { file: config.todoFile, sections: readTodo(config.todoFile), links: bus.todoLinks() });
      if (path === '/api/conversation') {
        const a = url.searchParams.get('a') ?? '';
        const b = url.searchParams.get('b') ?? '';
        return send(200, bus.conversation(a, b));
      }
      if (path === '/api/activity') {
        const agent = url.searchParams.get('agent') || undefined;
        const ticket = Number(url.searchParams.get('ticket')) || undefined;
        const q = url.searchParams.get('q') || undefined;
        const before = url.searchParams.get('before') || undefined;
        const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
        const items = bus.activity({ agent, ticketId: ticket, q, before, limit: limit + 1 });
        return send(200, { items: items.slice(0, limit), more: items.length > limit });
      }
      if (path === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      return send(404, { error: 'no encontrado' });
    }

    if (req.method === 'POST') {
      if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
      const body = await readJson(req, path === '/api/tickets' ? MAX_TICKET_BODY : MAX_BODY);
      if (path === '/api/tickets') {
        const t = bus.createTicket({
          from: HUMAN,
          to: text(body.to),
          title: text(body.title),
          why: text(body.why),
          context: text(body.context),
          doneWhen: Array.isArray(body.doneWhen) ? body.doneWhen.map(text) : text(body.doneWhen).split('\n'),
          limits: text(body.limits),
          notes: text(body.notes),
          priority: (text(body.priority) || 'normal') as Priority,
          todo: body.todo && text(body.todo.key) ? { key: text(body.todo.key), section: text(body.todo.section) } : null,
          images: images(body.images),
        });
        changed();
        return send(201, t);
      }
      if (path === '/api/deploys') {
        const t = bus.createDeploy({ target: text(body.target) as DeployTarget, note: text(body.note) });
        changed();
        tick();
        return send(201, t);
      }
      if (path === '/api/chat') {
        chat.send(text(body.body));
        return send(201, chat.messages());
      }
      if (path === '/api/chat/reset') {
        chat.reset();
        return send(200, chat.messages());
      }
      if (path === '/api/chat/clear') {
        chat.clearOld();
        return send(200, chat.messages());
      }
      const cf = path.match(/^\/api\/chat\/(\d+)\/form$/);
      if (cf) {
        const agent = chat.agent();
        if (!agent) throw new BusError('no hay agente planificador para el chat');
        bus.answerChatForm({ agent: agent.id, messageId: Number(cf[1]), form: body.form, note: text(body.body) });
        chat.poke();
        return send(200, chat.messages());
      }
      if (path === '/api/chat/read') {
        const agent = chat.agent();
        if (agent && bus.chatUnread(agent.id)) bus.markChatRead(agent.id);
        return send(200, { ok: true });
      }
      if (path === '/api/chat/cancel') {
        chat.cancel();
        return send(202, { cancelling: true });
      }
      const sa = path.match(/^\/api\/schedules\/(\d+)\/(pause|resume|run|delete)$/);
      if (sa) {
        const id = Number(sa[1]);
        let ticket = null;
        if (sa[2] === 'pause') bus.updateSchedule(id, { paused: true }, HUMAN);
        if (sa[2] === 'resume') bus.updateSchedule(id, { paused: false }, HUMAN);
        if (sa[2] === 'delete') bus.deleteSchedule(id, HUMAN, text(body.reason) || 'borrada desde el panel');
        if (sa[2] === 'run') ticket = bus.runScheduleNow(id);
        changed();
        tick();
        return send(200, { ticket });
      }
      if (path === '/api/archive') {
        const archived = bus.archiveDone();
        changed();
        return send(200, { archived });
      }
      const ar = path.match(/^\/api\/tickets\/(\d+)\/(archive|unarchive)$/);
      if (ar) {
        const id = Number(ar[1]);
        if (ar[2] === 'archive') bus.archive(id);
        else bus.unarchive(id);
        changed();
        return send(200, detail(id));
      }
      if (path === '/api/quota') {
        refreshQuota();
        return send(202, { refreshing: true });
      }
      if (path === '/api/settings/mcp') {
        // Add one written in the form, import one Claude Code has, or remove one.
        const scope = text(body.scope) || 'defaults';
        const name = text(body.name).trim();
        if (!name) throw new BusError('ponle un nombre al servidor');
        let server: McpServer | null = null;
        if (body.import) {
          server = claudeMcpServers(config).find((k) => k.name === name)?.server ?? null;
          if (!server) throw new BusError(`Claude Code no tiene ningún servidor «${name}»`);
        } else if (!body.remove) server = formServer(body.server);
        setMcpServer(project.configPath, scope, name, server);
        changed();
        return send(200, settingsPage());
      }
      if (path === '/api/settings/mcp/test') {
        const name = text(body.name);
        const server = body.import
          ? claudeMcpServers(config).find((k) => k.name === name)?.server
          : body.server
            ? formServer(body.server)
            : mcpServerAt(project.configPath, text(body.scope) || 'defaults', name);
        if (!server) throw new BusError(`no encuentro el servidor «${name}»`);
        return send(200, await testMcpServer(server, config.root));
      }
      if (path === '/api/model') {
        bus.setAgentModel(text(body.agent), text(body.model));
        changed();
        return send(200, { agent: text(body.agent), model: bus.agentModel(text(body.agent)) });
      }
      if (path === '/api/decisions') {
        const mode = text(body.mode) as DecisionMode;
        if (!DECISION_MODES.includes(mode)) throw new BusError('modo de decisión desconocido');
        bus.setDecisionMode(text(body.agent), mode);
        changed();
        return send(200, { agent: text(body.agent), mode });
      }
      if (path === '/api/concurrency') {
        bus.setConcurrency(Number(body.runs));
        changed();
        tick();
        return send(200, { runs: bus.concurrency() });
      }
      if (path === '/api/loop') {
        const loop = bus.saveLoop({
          goal: text(body.goal),
          doneWhen: text(body.doneWhen),
          limits: text(body.limits),
          endsOn: body.endsOn ? text(body.endsOn) : null,
          fiveHourPercent: body.fiveHourPercent == null ? undefined : Number(body.fiveHourPercent),
          ticketsPerTurn: body.ticketsPerTurn == null ? undefined : Number(body.ticketsPerTurn),
        });
        changed();
        return send(200, loop);
      }
      if (path === '/api/loop/action') {
        const action = text(body.action);
        if (!['pause', 'resume', 'stop', 'now'].includes(action)) throw new BusError('acción desconocida');
        const loop = bus.loopAction(action as 'pause' | 'resume' | 'stop' | 'now');
        if (opts.dispatch && action !== 'pause' && action !== 'stop') bus.loopTick();
        changed();
        tick();
        return send(200, loop);
      }
      const bt = path.match(/^\/api\/buttons\/([a-z][a-z0-9-]*)\/(run|approve|remove)$/);
      if (bt) {
        if (bt[2] === 'run') pressButton(bt[1]);
        else if (bt[2] === 'approve') bus.approveButton(bt[1]);
        else bus.removeButton(bt[1]);
        changed();
        return send(200, bus.buttons());
      }
      if (path === '/api/pause') {
        bus.setPaused(!!body.paused);
        changed();
        tick();
        return send(200, { paused: bus.isPaused() });
      }
      const ex = path.match(/^\/api\/tickets\/(\d+)\/explain$/);
      if (ex) {
        const id = bus.ticket(Number(ex[1])).id;
        explain(id);
        return send(202, { explaining: true });
      }
      const rs = path.match(/^\/api\/reports\/(\d+)\/seen$/);
      if (rs) {
        bus.markReportSeen(Number(rs[1]));
        changed();
        return send(200, bus.reports());
      }
      const ta = path.match(/^\/api\/tasks\/(\d+)\/(done|cant|ask)$/);
      if (ta) {
        const taskId = Number(ta[1]);
        const msg = text(body.body).trim();
        if (ta[2] === 'ask') bus.askAboutTask({ taskId, body: msg });
        else bus.resolveTask({ taskId, outcome: ta[2] as 'done' | 'cant', body: msg, form: body.form });
        if (bus.task(taskId).ticketId === null) chat.poke();
        changed();
        tick();
        return send(200, taskList());
      }
      const m = path.match(/^\/api\/tickets\/(\d+)\/(answer|comment|close|reopen)$/);
      if (m) {
        const ticketId = Number(m[1]);
        const msg = text(body.body).trim();
        const withForm = m[2] === 'answer' && body.form !== undefined;
        if (m[2] !== 'close' && !msg && !withForm) throw new BusError('el mensaje está vacío');
        if (m[2] === 'answer') bus.answer({ ticketId, body: msg, form: body.form });
        if (m[2] === 'comment') bus.comment({ author: HUMAN, ticketId, body: msg });
        if (m[2] === 'close') {
          bus.closeTicket({ ticketId, body: msg });
          // Closing means stop: don't let a run carry on (a deploy, above all) on a closed ticket.
          dispatcher.cancel(ticketId);
        }
        if (m[2] === 'reopen') bus.reopen({ ticketId, body: msg });
        changed();
        tick();
        return send(200, detail(ticketId));
      }
      return send(404, { error: 'no encontrado' });
    }
    send(405, { error: 'método no permitido' });
  };

  return {
    id: project.id,
    name: project.name,
    handle,
    overview: () => overview(),
    quota: () => bus.quota(),
    summary: (): ProjectSummary => ({
      id: project.id,
      name: project.name,
      waiting: bus.tickets({ status: 'waiting', archived: false }).length,
      tasks: bus.taskCounts().open,
      running: dispatcher.runningRuns().length + (chat.status() ? 1 : 0),
    }),
    start() {
      if (opts.dispatch) dispatcher.start();
    },
    stop() {
      dispatcher.stop();
      chat.stop();
    },
  };
}

/**
 * Panel server for zero or more projects, in one process. Listens on 127.0.0.1 only. Each
 * project lives under /p/<id>/; plain / is the screen with every project (/api/overview), plain /api is still the first one, and /new/ is «Nuevo
 * proyecto», which can add projects while it runs. Writes need the panel's header (see
 * fromPanel), and the Host check stops DNS rebinding.
 */
export function serve(projects: Project[], opts: { panelDir: string; dispatch: boolean; port: number; mcpFor: (configPath: string) => string[] }) {
  const { port } = opts;
  const summaries = (): ProjectSummary[] => open.map((p) => p.summary());
  const open: ReturnType<typeof openProject>[] = [];
  let listening = false;
  const add = (project: Project) => {
    const p = openProject(project, { mcpCommand: project.mcpCommand, dispatch: opts.dispatch }, summaries);
    open.push(p);
    if (listening) {
      console.log(`foreman: ${p.name} en http://localhost:${port}/p/${p.id}/`);
      if (opts.dispatch) p.start();
    }
    return p;
  };
  projects.forEach(add);
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  // «Nuevo proyecto»: its conversation, and the live updates of its page.
  let setupVersion = 0;
  const setup = new Setup({
    dir: dirname(registryPath()),
    claudeBin: projects[0]?.config.claudeBin ?? 'claude',
    timeoutMs: (projects[0]?.config.limits.runTimeoutMinutes ?? 30) * 60_000,
    onChange: () => setupVersion++,
  });
  const setupClients = new Set<ServerResponse>();
  let setupSeen = '';
  setInterval(() => {
    const v = `${setupVersion}:${open.length}`;
    if (v === setupSeen) return;
    setupSeen = v;
    for (const c of setupClients) c.write(`event: change\ndata: ${v}\n\n`);
  }, 500);
  setInterval(() => {
    for (const c of setupClients) c.write(': ping\n\n');
  }, 25_000);
  /** Opens a project just registered, without a restart. */
  const openNew = (configPath: string, id: string) => add(openEntry({ id, config: configPath }, opts.mcpFor, open.map((p) => p.id)));

  const handleSetup = async (req: IncomingMessage, res: ServerResponse, path: string, send: Send) => {
    if (req.method === 'GET') {
      if (path === '/api/state') return send(200, { setup: setup.view(), projects: summaries() });
      if (path === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        setupClients.add(res);
        req.on('close', () => setupClients.delete(res));
        return;
      }
      return send(404, { error: 'no encontrado' });
    }
    if (req.method !== 'POST') return send(405, { error: 'método no permitido' });
    if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
    const body = await readJson(req);
    if (path === '/api/inspect') return send(200, setup.inspect(text(body.folder)));
    if (path === '/api/start') return setup.start(text(body.folder)), send(201, setup.view());
    if (path === '/api/message') return setup.send(text(body.body)), send(201, setup.view());
    if (path === '/api/cancel') return setup.cancel(), send(202, { cancelling: true });
    if (path === '/api/reset') return setup.reset(), send(200, setup.view());
    if (path === '/api/create' || path === '/api/register') {
      const { configPath, id } = path === '/api/create' ? setup.create() : setup.register(text(body.folder));
      try {
        return send(201, { id: openNew(configPath, id).id });
      } catch (e) {
        throw new BusError(`está registrado, pero no he podido abrirlo: ${(e as Error).message}. Reinicia serve.`);
      }
    }
    return send(404, { error: 'no encontrado' });
  };

  // The tab's icon: the logo of the top bar (panel/favicon.svg), and pictures of it for what can't read SVG.
  const ICONS: Record<string, string> = { '/favicon.svg': 'image/svg+xml', '/favicon.ico': 'image/x-icon', '/apple-touch-icon.png': 'image/png' };
  const server = createServer(async (req, res) => {
    const send: Send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : (body as string));
    };
    const redirect = (to: string) => (res.writeHead(302, { location: to }), res.end());
    try {
      if (!allowedHosts.has(req.headers.host ?? '')) return send(403, { error: 'host no permitido' });
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      if (url.pathname === '/new' || url.pathname === '/p') return redirect(`${url.pathname === '/p' ? '' : url.pathname}/`);
      const scoped = url.pathname.match(/^\/(?:p\/([a-z0-9-]+)|(new))(\/.*)?$/);
      const path = scoped ? (scoped[3] ?? '/') : url.pathname;
      if (req.method === 'GET') {
        if (path === '/' && !scoped && !open.length) return redirect('/new/');
        if (path === '/') return send(200, readFileSync(join(opts.panelDir, 'index.html')), 'text/html; charset=utf-8');
        if (path === '/app.js') return send(200, readFileSync(join(opts.panelDir, 'dist/app.js')), 'text/javascript; charset=utf-8');
        if (path === '/style.css') return send(200, readFileSync(join(opts.panelDir, 'style.css')), 'text/css; charset=utf-8');
        const icon = ICONS[path];
        if (icon) return send(200, readFileSync(join(opts.panelDir, path.slice(1))), icon);
      }
      // The screen with every project.
      if (!scoped && req.method === 'GET' && path === '/api/overview')
        return send(200, { projects: open.map((p) => p.overview()), quota: open.map((p) => p.quota()).filter(Boolean).sort((a, b) => b!.at.localeCompare(a!.at))[0] ?? null });
      if (scoped?.[2]) return await handleSetup(req, res, path, send);
      const project = scoped ? open.find((p) => p.id === scoped[1]) : open[0];
      if (!project) return send(404, { error: 'no existe ese proyecto' });
      await project.handle(req, res, url, path, send);
    } catch (e) {
      if (e instanceof BusError) return send(400, { error: e.message });
      console.error(e);
      send(500, { error: 'error interno' });
    }
  });

  server.listen(port, '127.0.0.1', () => {
    listening = true;
    for (const p of open) console.log(`foreman: ${p.name} en http://localhost:${port}/p/${p.id}/`);
    if (!open.length) console.log(`foreman: sin proyectos todavía; crea el primero en http://localhost:${port}/new/`);
    if (opts.dispatch) open.forEach((p) => p.start());
    else console.log('foreman: dispatcher desactivado; los tickets no despertarán a nadie');
  });

  const shutdown = () => {
    open.forEach((p) => p.stop());
    setup.stop();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
