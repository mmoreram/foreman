import { closeSync, createReadStream, existsSync, openSync, readFileSync, readSync, statSync, unwatchFile, watchFile } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { BRAIN_LIMITS, BrainReader, BrainStore, type Brain } from './brains.ts';
import { reviewPage } from './webguard.ts';
import { addDays, localDate, zonedToUtc } from './schedule.ts';
import { Bus, BusError, CHAT_FILES, DECISION_MODES, UNBLOCKERS, type Unblocker, DEPLOY_STEPS, MAX_CONCURRENCY, MAX_IMAGE_BYTES, MAX_IMAGES, type DecisionMode, type DeployTarget, type Priority, type Upload } from './bus.ts';
import { agentMcpServers, compactAtPercent, HUMAN, LEGACY_CONFIG_FILE, loadConfig, type McpServer } from './config.ts';
import { addProject, openEntry, PROJECT_NAME_LIMIT, purgeProjectData, readRegistry, registryPath, removeProject, renameProject, type Project } from './projects.ts';
import { installTemplate, listTemplates, planTemplate, templateChat, writeTemplate } from './templates.ts';
import { globalUsage, loadPrices, pricesPath, savePrices, summarize, type UsageRow } from './usage.ts';
import { Chat } from './chat.ts';
import { ACTIONS, Actions, COLLECTIONS } from './actions.ts';
import { advisorFolders, Advisors } from './advisors.ts';
import { askClaude, Dispatcher, explainTicket, forkClaude, probeQuota, QUOTA_PROBE_GAP_MS, quotaProbeDue } from './dispatcher.ts';
import { LOOP_MEASURE_TIMEOUT_S, weeklyPace } from './loop.ts';
import { runCheck } from './checks.ts';
import { catalogView } from './catalog.ts';
import { RecipeStore } from './recipes.ts';
import { listSpecs, readSpec } from './specs.ts';
import { addFromCatalog, agentForm, claudeMcpServers, mcpServerAt, removeAgent, saveAgent, setMcpServer, setPlugin, settingsView, testMcpServer } from './settings.ts';
import { InstagramPublisher, pausedText, readIgSecret, writeStorage } from './instagram.ts';
import { VIDEO_DRIVERS } from './drivers.ts';
import { platformWidgets, Widgets } from './widgets.ts';
import { groupView, listNames, PLATFORM_NAME, type Platform } from './crosspost.ts';
import { Approvals } from './plugins.ts';
import { VIDEO_PLUGINS, VideoPublisher, type VideoPluginId } from './video.ts';
import { Permissions } from './permissions.ts';
import { FreesoundPlugin } from './freesound.ts';
import { JamendoPlugin } from './jamendo.ts';
import { GeminiPlugin } from './gemini.ts';
import { resolveMedia, sendFile, sniffMedia } from './media.ts';
import { PLUGIN_CATEGORIES, PLUGINS } from './plugins.ts';
import { folderPath, Setup } from './setup.ts';
import { checkConn, GlobalMachines, LOCKED, Machines, secretsDir } from './machines.ts';
import { warp } from './warp.ts';
import { Ghosts } from './ghosts.ts';
import { GHOST_LIMITATIONS } from './ghost-profiles.ts';
import { lanExtra, lanNetworks, setLanExtra } from './lan.ts';
import { readTodo } from './todo.ts';
import { runButton } from './buttons.ts';
import { randomBytes } from 'node:crypto';
import { Supervisor } from './supervisor.ts';
import { Council, CouncilStore, parseTriage, triagePrompt, type CouncilSeat } from './council.ts';

/** The exit code that asks bin/foreman serve to start Foreman again. */
const RESTART_CODE = 75;
/** An uploaded brain document, as base64. */

const MAX_BODY = 256 * 1024;
/** When serve last probed the plan usage, from any project: the usage is one for all of them. */
let lastQuotaProbe = 0;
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

/**
 * A decision only the person makes (a permission, specs/permisos.md): from the panel in a browser,
 * which sends Sec-Fetch-Site by itself. An agent's curl doesn't, unless it fakes it on purpose:
 * this keeps out a mistake or a prompt that talked it into it, not a determined program on this computer.
 */
export const fromBrowser = (req: IncomingMessage) => fromPanel(req) && req.headers['sec-fetch-site'] === 'same-origin' && ['cors', 'same-origin'].includes(String(req.headers['sec-fetch-mode'] ?? ''));

/** Approving (or retrying) something that goes out to a platform: only the person, from the panel. */
const PUBLISH_BY_PERSON = 'solo la persona aprueba lo que se publica, desde el panel en su navegador';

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

/** Files sent with a Chat message, as the person picked them (any kind). */
const uploads = (v: unknown): Upload[] =>
  (Array.isArray(v) ? v : []).map((i) => ({ name: text(i?.name), type: text(i?.type), data: Buffer.from(text(i?.data), 'base64') }));

const images = (v: unknown): Upload[] =>
  (Array.isArray(v) ? v : []).map((i) => ({ name: text(i?.name), type: text(i?.type), data: Buffer.from(text(i?.data), 'base64') }));

type Send = (status: number, body: unknown, type?: string) => void;
type ProjectSummary = { id: string; name: string; waiting: number; tasks: number; running: number; machines: number };

/**
 * One project: its bus, dispatcher and chat, and its part of the API. Each runs its own agents
 * in its own repo; the server only picks which one a request is for.
 */
/** Restarting Foreman (see serve): what every project's state says about it. */
export type RestartInfo = {
  /** Waiting for what runs to finish, then it restarts. */
  pending: boolean;
  /** How many runs (tickets, Chat, advisors) it is waiting for. */
  waiting: number;
  /** Started by bin/foreman serve, which starts it again: without that, it can't restart itself. */
  supervised: boolean;
  /** Changes on every start: the panel reloads when it sees a new one. */
  boot: string;
};

function openProject(
  project: Project,
  opts: { mcpCommand: string[]; dispatch: boolean; restart?: () => RestartInfo; renamed?: () => void; councilWaiting?: () => number },
  others: () => ProjectSummary[],
) {
  const { config } = project;
  // Its own timers, so a project taken out of Foreman (remove) stops all of them.
  const timers: NodeJS.Timeout[] = [];
  const setInterval = (f: () => void, ms: number) => {
    const t = globalThis.setInterval(f, ms);
    timers.push(t);
    return t;
  };
  const bus = new Bus(config);
  // The tokens of every call made before Foreman recorded them, from the logs (once). Before
  // anything starts, so the sessions that resume are measured from where they were.
  try {
    const t0 = Date.now();
    const n = bus.backfillUsage();
    if (n != null) console.log(`foreman: ${project.name}: uso de tokens reconstruido de los logs (${n} registros, ${Date.now() - t0} ms)`);
  } catch (e) {
    console.error(`foreman: ${project.name}: no he podido reconstruir el uso de tokens: ${(e as Error).message}`);
  }
  const clients = new Set<ServerResponse>();
  let localVersion = 0;
  const changed = () => localVersion++;
  const dispatcher = new Dispatcher(bus, config, opts.mcpCommand, changed);
  const chat = new Chat(bus, config, opts.mcpCommand, changed);
  chat.projectId = project.id;
  const advisors = new Advisors(bus, config, opts.mcpCommand, changed);
  // Actions (Acciones): fixed jobs launched from the panel. One that writes in the repo waits for the
  // agents and holds them while it runs. Like the Chat, they go even with --no-dispatch.
  const actions = new Actions(bus, config, opts.mcpCommand, changed);
  actions.agentsWorking = () => dispatcher.runningRuns().length;
  dispatcher.holdFor = () => actions.writing();
  actions.resume();
  setInterval(() => actions.pump(), 2000).unref();
  // The supervisor: every 10 minutes, what is stopped and shouldn't be (supervisor.ts).
  const supervisor = new Supervisor(
    bus,
    () => new Set(dispatcher.runningRuns().map((r) => r.ticketId)),
    (prompt) => askClaude(bus, config, prompt, { purpose: 'Supervisor', timeoutMs: 90_000 }),
    changed,
  );
  // Tickets close in the agents' MCP servers: a watch they fire (watch_tickets) wakes the Chat from here.
  setInterval(() => chat.pumpPending(), 2000).unref();
  // What an advisor asks the Chat for, once allowed: a new conversation, marked with its pawn.
  advisors.toChat = (body, title, via) => chat.start(body, title, via).id;
  // Fantasmas (specs/fantasmas.md): simulated users that try the product. Their actions go to the Chat.
  const ghosts = new Ghosts(bus, config, opts.mcpCommand, changed);
  /** The profiles' panel: the profiles, the limitations to tick, and how a proposal is going. */
  const ghostProfiles = () => ({ profiles: ghosts.profiles.list(), limitations: GHOST_LIMITATIONS, proposing: ghosts.proposing(), proposeError: ghosts.proposeError() });
  if (chat.agent()) ghosts.toChat = (body, title) => chat.start(body, title).id;
  ghosts.resume();
  // Working in parallel (specs/especificaciones.md): a read-only copy of an agent's conversation
  // publishes the specification others wait for, or answers their questions, while it works.
  const forking = new Set<string>();
  const forkRetry = new Map<string, number>();
  const pumpSpecs = () => {
    if (!opts.dispatch) return;
    for (const w of bus.specWork()) {
      const key = `${w.kind}:${w.ticket.id}:${w.question?.id ?? ''}`;
      if (forking.has(key) || (forkRetry.get(key) ?? 0) > Date.now()) continue;
      const agent = config.agents.find((a) => a.id === w.ticket.owner);
      if (!agent || !w.ticket.sessionId) continue;
      const t = w.ticket;
      const who = (id: number) => {
        const x = bus.ticketOrNull(id);
        return x ? `#${x.id} «${x.title}» (${x.owner})` : `#${id}`;
      };
      const intro = `Eres una copia de solo lectura de tu propia conversación en el ticket #${t.id} «${t.title}». Tú sigues trabajando en él en otra parte; esta copia no cambia nada: solo lee, si le hace falta, y contesta.`;
      const prompt =
        w.kind === 'spec'
          ? `${intro}\n\n${bus.specWaiters(t.id).map((x) => `${who(x.id)}: ${x.title}`).join('\n')}\n\n${bus.specWaiters(t.id).length === 1 ? 'Ese ticket trabaja' : 'Esos tickets trabajan'} en paralelo contigo y necesita${bus.specWaiters(t.id).length === 1 ? '' : 'n'} tu especificación para empezar sin esperarte.\n\nEscribe la especificación de tu ticket: qué vas a hacer y cómo, con lo que otro agente necesita saber para trabajar a la vez: nombres, rutas, componentes, parámetros, formatos, textos y decisiones. Coherente con lo que ya tienes decidido; lo que no tengas decidido, decídelo ahora y dilo. Responde solo con la especificación, en Markdown, sin saludos.`
          : `${intro}\n\n${who(w.question!.fromTicket)} trabaja en paralelo contigo y te pregunta, para poder seguir:\n\n${w.question!.questions}\n\nContesta concreto (nombres, rutas, formatos, decisiones), coherente con lo que ya tienes decidido; lo que no tengas decidido, decídelo ahora y dilo. Si algo no lo puedes contestar, dilo. Responde solo con la respuesta, sin saludos.`;
      forking.add(key);
      changed();
      void forkClaude(bus, config, { agent, ticketId: t.id, sessionId: t.sessionId!, prompt, purpose: w.kind === 'spec' ? `Especificación de #${t.id}` : `Respuesta de #${t.id} a #${w.question!.fromTicket}` })
        .then((text) => {
          try {
            if (!text) {
              // Again in a while; an unanswered question is also the agent's, on its next turn.
              forkRetry.set(key, Date.now() + 10 * 60_000);
              if (w.question) bus.specForkFailed(w.question.id);
            } else if (w.kind === 'spec') {
              if (!bus.ticket(t.id).contract) bus.publishSpec({ agent: t.owner, ticketId: t.id, text, by: 'fork' });
            } else if (bus.specQuestion(w.question!.id)?.status === 'pending') bus.answerSpec({ questionId: w.question!.id, answer: text, by: 'fork' });
          } catch (e) {
            console.error(`foreman: ${project.id}: especificación de #${t.id}: ${(e as Error).message}`);
          }
        })
        .finally(() => {
          forking.delete(key);
          changed();
          tick();
        });
    }
  };
  setInterval(pumpSpecs, 5000).unref();

  // Plugins (specs/plugins.md): Instagram publishes what the person approved, when it is due.
  const instagram = new InstagramPublisher(bus, () => config.plugins?.instagram ?? null, changed);
  instagram.enabled = opts.dispatch;
  setInterval(() => void instagram.tick().catch((e) => console.error(`foreman: ${project.id}: instagram: ${(e as Error).message}`)), 30_000).unref();
  // TikTok, YouTube and X publish with Chrome and the person's session, at a random time in their window (video.ts).
  const videos = new Map<VideoPluginId, VideoPublisher>(VIDEO_DRIVERS.map((d) => [d.id, new VideoPublisher(bus, d, () => config.plugins?.[d.id] ?? null, changed)]));
  const video = (id: string) => {
    const v = videos.get(id as VideoPluginId);
    if (!v) throw new BusError(`no hay ningún plugin de vídeo «${id}»`);
    return v;
  };
  const kick = (v: VideoPublisher) => void v.tick().catch((e) => console.error(`foreman: ${project.id}: ${v.driver.id}: ${(e as Error).message}`));
  // Gemini: images for the agents, with the person's key and a daily cap (gemini.ts).
  const gemini = new GeminiPlugin(bus, () => config.plugins?.gemini ?? null, changed);
  // Freesound: sounds for the agents, with the person's key, only under free licenses (freesound.ts).
  const freesound = new FreesoundPlugin(bus, () => config.plugins?.freesound ?? null, changed);
  // Jamendo: music for the agents, with the person's client id, only CC BY / CC BY-SA (jamendo.ts).
  const jamendo = new JamendoPlugin(bus, () => config.plugins?.jamendo ?? null, changed);
  // Widgets of the top bar (specs/widgets.md): the platforms' accounts, with their followers read in the background.
  const widgets = new Widgets(bus, platformWidgets(config), changed);
  if (opts.dispatch) {
    const readWidgets = () => void widgets.tick().catch((e) => console.error(`foreman: ${project.id}: widgets: ${(e as Error).message}`));
    setTimeout(readWidgets, 15_000).unref();
    setInterval(readWidgets, 60_000).unref();
  }
  // Permissions (specs/permisos.md): what only the person allows, with the buttons of its notice.
  const permissions = new Permissions(bus);
  for (const v of videos.values()) {
    v.enabled = opts.dispatch;
    permissions.on(`${v.driver.id}_publish_now`, (p) => v.publishNow(p));
    setInterval(() => kick(v), 30_000).unref();
    // The stats the agents asked for (plugin_reads): taken within seconds, between publications.
    setInterval(() => void v.read().catch((e) => console.error(`foreman: ${project.id}: ${v.driver.id}: ${(e as Error).message}`)), 3_000).unref();
  }
  // One video for several platforms (crosspost.ts): what is asked together is decided together.
  const groupItems = (group: string) => new Approvals(bus.db).group(group);
  const decideGroup = (group: string, approve: boolean, reason = '') => {
    const errors: string[] = [];
    for (const a of groupItems(group).filter((x) => x.status === 'pending')) {
      try {
        if (a.plugin === 'instagram') approve ? instagram.approve(a.id) : instagram.reject(a.id, reason);
        else approve ? video(a.plugin).approve(a.id) : video(a.plugin).reject(a.id, reason);
      } catch (e) {
        errors.push(`${PLATFORM_NAME[a.plugin as Platform] ?? a.plugin}: ${(e as Error).message}`);
      }
    }
    changed();
    if (errors.length) throw new BusError(errors.join('; '));
  };
  permissions.on('videos_publish_now', (p) => {
    const list = groupItems(String(p.payload.group)).filter((a) => ['pending', 'approved', 'failed'].includes(a.status));
    if (!list.length) throw new BusError('ya no queda nada de ese vídeo por publicar');
    const done: string[] = [];
    const failed: string[] = [];
    for (const a of list) {
      const name = PLATFORM_NAME[a.plugin as Platform] ?? a.plugin;
      try {
        if (a.plugin === 'instagram') instagram.publishNow(a.id);
        else video(a.plugin).publishNow({ ...p, payload: { approval: a.id, plugin: a.plugin } });
        done.push(name);
      } catch (e) {
        failed.push(`${name}: ${(e as Error).message}`);
      }
    }
    if (!done.length) throw new BusError(failed.join('; '));
    for (const v of videos.values()) kick(v);
    return `Foreman lo publica ahora en ${listNames(done)}.${failed.length ? ` No ha podido en ${failed.join('; ')}.` : ''}`;
  });
  // Operators' machines: their sessions, and the commands their MCP servers queue.
  const machines = new Machines(bus, config, changed);
  // Machines are Foreman's now (specs/maquinas-globales.md): one that lived only here moves up, once.
  try {
    const moved = machines.store.moveUp(config);
    if (moved.length) console.log(`foreman: ${project.id}: máquinas pasadas a Foreman: ${moved.join(', ')}`);
  } catch (e) {
    console.error(`foreman: ${project.id}: no he podido pasar sus máquinas a Foreman: ${(e as Error).message}`);
  }
  machines.start(false);
  const conversationList = (advisor: string) => {
    advisors.store.get(advisor);
    return advisors.store.conversations(advisor).map((c) => ({ ...c, running: !!advisors.status(c.id) }));
  };
  const conversationView = (id: number) => ({
    conversation: advisors.store.conversation(id),
    messages: advisors.store.messages(id),
    proposals: advisors.store.proposals(id).map((p) => ({ ...p, chatTitle: p.chatConversationId ? chatTitleOf(p.chatConversationId) : null })),
    // Pages kept from it, and the machines it has looked at (from then on, no web).
    webBlocks: advisors.store.webBlocks(id),
    tainted: advisors.store.tainted(id),
    running: advisors.status(id),
    // Its context (as in the Chat): being compacted now, and where it compacts by itself.
    compacting: advisors.isCompacting(id),
    compactAt: compactAtPercent(config.limits),
  });
  const chatTitleOf = (id: number) => {
    try {
      return bus.chatConversation(id).title;
    } catch {
      return null;
    }
  };
  // With --no-dispatch nothing starts, not even from the panel's actions.
  const tick = () => opts.dispatch && dispatcher.tick();

  // PRAGMA data_version moves when another process (an agent's MCP server) commits;
  // localVersion covers this process's own writes.
  let lastSeen = '';
  setInterval(() => {
    // While something has been working lately, every 30 s too: the pace and «working» are averages over time.
    const tick = bus.activeLately(240_000) ? Math.floor(Date.now() / 30_000) : 0;
    const v = `${bus.dataVersion()}:${localVersion}:${tick}`;
    if (v === lastSeen) return;
    lastSeen = v;
    for (const c of clients) c.write(`event: change\ndata: ${v}\n\n`);
  }, 500);
  setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 25_000);
  // Plan usage comes with every run (rate_limit_event). With nothing running and the panel open,
  // ask for it with a minimal call only when it's an hour old or a window has reset since
  // (quotaProbeDue); the loop asks when it's about to decide on it.
  let probing = false;
  const refreshQuota = async () => {
    if (probing) return;
    probing = true;
    lastQuotaProbe = Date.now();
    changed();
    try {
      await probeQuota(bus, config);
    } finally {
      probing = false;
      changed();
    }
  };
  setInterval(() => {
    if (dispatcher.runningRuns().length) return;
    const nowMs = Date.now();
    if (clients.size && !bus.isPaused() && quotaProbeDue(bus.quota(), nowMs, lastQuotaProbe)) refreshQuota();
    // The loop decides on the plan's usage, panel open or not.
    else if (opts.dispatch && nowMs - lastQuotaProbe >= QUOTA_PROBE_GAP_MS && bus.loopGate().quotaStale) refreshQuota();
  }, 60_000);

  // The loop's metric (specs/loop.md): measured by serve, like a check, before a turn opens.
  let measuring = false;
  const measure = async () => {
    const metric = bus.loop()?.metric;
    if (measuring || !metric) return;
    measuring = true;
    try {
      const r = await runCheck(config, { name: metric.name, run: metric.command, timeout: LOOP_MEASURE_TIMEOUT_S });
      bus.recordMeasure(r);
    } finally {
      measuring = false;
      changed();
    }
  };
  setInterval(() => {
    if (opts.dispatch && bus.loopGate().measureStale) void measure();
  }, 30_000);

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
      Object.assign(config, { agents: next.agents, planners: next.planners, limits: next.limits, defaults: next.defaults, deployAgent: next.deployAgent, deployFixAgent: next.deployFixAgent, loopAgent: next.loopAgent, docsAgent: next.docsAgent, docsAudience: next.docsAudience, guide: next.guide, specs: next.specs, subagents: next.subagents, timezone: next.timezone, autopilot: next.autopilot, humanColor: next.humanColor, claudeBin: next.claudeBin, plugins: next.plugins, ghosts: next.ghosts });
      // The operators live in the database, not in the file.
      bus.syncMachineAgents();
      console.log(`foreman: ${project.id}: configuración recargada (${config.agents.map((a) => a.id).join(', ')})`);
      changed();
      tick();
    } catch (e) {
      console.error(`foreman: ${project.id}: no recargo la configuración: ${(e as Error).message}`);
    }
  });

  /**
   * What needs the person now and can be settled in a click: shown under the bar on every page
   * (and as a desktop notification), all in one shape. Each has its tickets and its buttons: a
   * POST to the panel's API, or a link.
   */
  type NoticeAction = { label: string; primary?: boolean; post?: string; body?: unknown; href?: string; confirm?: string };
  type Notice = { id: string; who: string; color: string | null; text: string; tickets: number[]; since: string; actions: NoticeAction[] };
  const agentName = (id: string) => config.agents.find((a) => a.id === id)?.name ?? id;
  const notices = (): Notice[] => [
    // A permission an agent or the Chat asks for: only she grants it, here.
    ...permissions.pending().map((p): Notice => {
      const first = p.payload.group ? groupItems(String(p.payload.group))[0] : null;
      const clip = p.payload.approval ? { plugin: String(p.payload.plugin ?? 'tiktok'), id: Number(p.payload.approval) } : first ? { plugin: first.plugin, id: first.id } : null;
      const detail = p.detail.length > 400 ? `${p.detail.slice(0, 400)}…` : p.detail;
      return {
        id: `perm-${p.id}`, who: p.agent ? agentName(p.agent) : 'Foreman', color: config.agents.find((x) => x.id === p.agent)?.color ?? null, since: p.requestedAt, tickets: p.ticketId ? [p.ticketId] : [],
        text: `te pide permiso (P${p.id}): ${p.title}${detail ? `. ${detail}` : ''}`,
        actions: [
          { label: 'Conceder', primary: true, post: `/api/permissions/${p.id}/grant`, body: {} },
          { label: 'Denegar', post: `/api/permissions/${p.id}/deny`, body: {} },
          ...(clip ? [{ label: 'Ver el vídeo', href: `#/${clip.plugin}/${clip.id}` }] : []),
          ...(p.chatMessageId && !p.ticketId ? [{ label: 'Ver el chat', href: `#/chat/c/${bus.chatMessage(p.chatMessageId)?.conversationId ?? ''}` }] : []),
        ],
      };
    }),
    // An operator waits for the console the person has.
    ...machines.views().flatMap((m): Notice[] => {
      const w = m.session.wanted;
      if (!w) return [];
      const operator = agentName(m.id);
      return [{
        id: `console-${m.id}`, who: operator, color: m.color, since: w.since, tickets: w.tickets,
        text: `necesita ${operator === m.name ? 'su consola' : `la consola de ${m.name}`} para seguir. Tienes tú el teclado.`,
        actions: [
          { label: 'Devolverle el control', primary: true, post: `/api/machines/${m.id}/control`, body: { who: 'agent' } },
          { label: 'Ver la consola', href: `#/board/m/${m.id}` },
        ],
      }];
    }),
    // A video asked for several platforms at once (crosspost.ts): one notice for all of them.
    ...(() => {
      const pending = [
        ...(config.plugins?.instagram ? instagram.summary().pending.map((a) => ({ ...a, plugin: 'instagram' })) : []),
        ...[...videos.values()].filter((v) => config.plugins?.[v.driver.id]).flatMap((v) => v.summary().pending.map((a) => ({ ...a, plugin: v.driver.id as string }))),
      ].filter((a) => a.group);
      const groups = new Map<string, typeof pending>();
      for (const a of pending) groups.set(a.group!, [...(groups.get(a.group!) ?? []), a]);
      return [...groups.entries()].map(([g, list]): Notice => {
        const a = list.sort((x, y) => x.id - y.id)[0];
        return {
          id: `group-${g}`, who: a.agent ? agentName(a.agent) : 'Foreman', color: config.agents.find((x) => x.id === a.agent)?.color ?? null, since: a.at, tickets: a.ticketId ? [a.ticketId] : [],
          text: `quiere publicar «${a.title}» en ${listNames(list.map((x) => PLATFORM_NAME[x.plugin as Platform] ?? x.plugin))}`,
          actions: [
            { label: 'Revisar', primary: true, href: `#/${a.plugin}/${a.id}` },
            { label: 'Aprobar en todas', post: `/api/videos/${g}/approve`, body: {}, confirm: `¿Aprobar «${a.title}» en ${listNames(list.map((x) => PLATFORM_NAME[x.plugin as Platform] ?? x.plugin))} sin revisarlo antes?` },
          ],
        };
      });
    })(),
    // Instagram: a post waiting for her approval, and one that failed to go out.
    ...(config.plugins?.instagram
      ? [
          ...instagram.summary().pending.filter((a) => !a.group).map((a): Notice => ({
            id: `ig-${a.id}`, who: a.agent ? agentName(a.agent) : 'Instagram', color: config.agents.find((x) => x.id === a.agent)?.color ?? null, since: a.at, tickets: a.ticketId ? [a.ticketId] : [],
            text: `quiere publicar en Instagram «${a.title}»${a.slot ? ` el ${a.slot.slice(0, 16).replace('T', ' a las ')}` : ''}`,
            actions: [{ label: 'Revisar', primary: true, href: `#/instagram/${a.id}` }],
          })),
          // On hold because Meta blocked it: one notice, instead of a failure per post.
          ...((p) =>
            p
              ? [{
                  id: 'ig-paused', who: 'Instagram', color: null, since: p.at, tickets: [],
                  text: `${pausedText(p).replace(/^Instagram /, '')}. Foreman no le hace ninguna llamada a Meta, y los posts aprobados esperan.`,
                  actions: [
                    { label: 'Ya está desbloqueado', primary: true, post: '/api/instagram/resume', body: {} },
                    { label: 'Configuración', href: '#/settings/plugins' },
                  ],
                } satisfies Notice]
              : [])(readIgSecret(config)?.paused ?? null),
          ...instagram.summary().failed.map((a): Notice => ({
            id: `ig-${a.id}`, who: 'Instagram', color: null, since: a.at, tickets: a.ticketId ? [a.ticketId] : [],
            text: `no se ha podido publicar «${a.title}»: ${a.error}`,
            actions: [
              { label: 'Reintentar', primary: true, post: `/api/instagram/${a.id}/retry`, body: {} },
              { label: 'Ver', href: `#/instagram/${a.id}` },
              { label: 'Ya se publicó', post: `/api/instagram/${a.id}/published`, body: {}, confirm: `¿Dar «${a.title}» por publicado? Foreman no lo vuelve a intentar y se lo dice al agente.` },
              { label: 'Cancelar', post: `/api/instagram/${a.id}/cancel`, body: {}, confirm: `¿Cancelar «${a.title}»? No se publicará.` },
            ],
          })),
        ]
      : []),
    // TikTok, YouTube and X: a verification to solve now (Chrome waits in its window), a video waiting for her, and one that failed.
    ...[...videos.values()]
      .filter((v) => config.plugins?.[v.driver.id])
      .flatMap((v): Notice[] => {
        const t = v.summary();
        const { id: plugin, name } = v.driver;
        return [
          ...(t.captcha
            ? [{
                id: `${plugin}-captcha-${t.captcha.id}`, who: name, color: null, since: t.captcha.since, tickets: [],
                text: 'pide una verificación para publicar: resuélvela en la ventana de Chrome que está abierta. Espera hasta media hora.',
                actions: t.captcha.id ? [{ label: 'Ver el vídeo', href: `#/${plugin}/${t.captcha.id}` }] : [],
              } satisfies Notice]
            : []),
          ...t.pending.filter((a) => !a.group).map((a): Notice => ({
            id: `${plugin}-${a.id}`, who: a.agent ? agentName(a.agent) : name, color: config.agents.find((x) => x.id === a.agent)?.color ?? null, since: a.at, tickets: a.ticketId ? [a.ticketId] : [],
            text: `quiere publicar en ${name} «${a.title}»${a.day ? ` el ${a.day}` : ''}`,
            actions: [{ label: 'Revisar', primary: true, href: `#/${plugin}/${a.id}` }],
          })),
          ...t.failed.map((a): Notice => ({
            id: `${plugin}-${a.id}`, who: name, color: null, since: a.at, tickets: a.ticketId ? [a.ticketId] : [],
            text: `no se ha podido publicar «${a.title}»: ${a.error}`,
            actions: [
              { label: 'Reintentar', primary: true, post: `/api/${plugin}/${a.id}/retry`, body: {} },
              { label: 'Ver', href: `#/${plugin}/${a.id}` },
              { label: 'Ya se publicó', post: `/api/${plugin}/${a.id}/published`, body: {}, confirm: `¿Dar «${a.title}» por publicado en ${name}? Foreman no lo vuelve a intentar y se lo dice al agente.` },
              { label: 'Cancelar', post: `/api/${plugin}/${a.id}/cancel`, body: {}, confirm: `¿Cancelar «${a.title}» en ${name}? No se publicará.` },
            ],
          })),
        ];
      }),
    // A task that holds a ticket. If doing it is all it takes (nothing to fill in or give back), it's settled here.
    ...bus
      .tasks({ closedLimit: 0 })
      .filter((t) => t.status === 'open' && t.blocking && t.ticketId !== null && !t.orphan)
      .map((t): Notice => {
        const quick = !t.form && !t.giveBack;
        return {
          id: `task-${t.id}`, who: agentName(t.agent), color: config.agents.find((a) => a.id === t.agent)?.color ?? null, since: t.createdAt, tickets: [t.ticketId!],
          text: `te pide: ${t.title}`,
          actions: quick
            ? [
                { label: 'Hecho', primary: true, post: `/api/tasks/${t.id}/done`, body: {} },
                { label: 'Descartar', post: `/api/tasks/${t.id}/dismiss`, body: {}, confirm: `¿Descartar «${t.title}»? ${agentName(t.agent)} seguirá sin ella.` },
                { label: 'Ver cómo', href: `#/tasks/f/${t.id}` },
              ]
            : [{ label: 'Abrir la tarea', primary: true, href: `#/tasks/f/${t.id}` }],
        };
      }),
  ];

  const state = () => ({
    notices: notices(),
    project: { id: project.id, name: project.name },
    restart: opts.restart?.() ?? null,
    projects: others(),
    council: { waiting: opts.councilWaiting?.() ?? 0 },
    agents: config.agents.map((a) => ({ id: a.id, name: a.name, description: a.description, owns: a.owns ?? [], color: a.color, decisions: bus.decisionMode(a.id), model: bus.agentModel(a.id), parallel: bus.agentParallel(a.id), canParallel: bus.canRunParallel(a.id), mcp: a.machine ? [] : Object.keys(agentMcpServers(config, a)), machine: a.machine ?? null, lan: !!a.lan })),
    human: { id: HUMAN, name: 'Tú', color: config.humanColor },
    planners: config.planners,
    unblocker: bus.unblocker(),
    supervisor: { on: bus.supervisorOn(), last: supervisor.last, log: bus.supervisorLog(30) },
    tickets: bus.tickets({ archived: false }),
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
    // Who asked which ticket for its specification (ask_spec), still unanswered: for «Esperando especificación de #N».
    specAsked: bus.specQuestions({ status: 'pending' }).reduce<Record<number, number[]>>((m, q) => ((m[q.fromTicket] = [...(m[q.fromTicket] ?? []), q.toTicket]), m), {}),
    tasks: bus.taskCounts(),
    reports: bus.reportCounts(),
    deploy: { agent: config.agents.some((a) => a.id === config.deployAgent) ? config.deployAgent : null, open: bus.openDeploy()?.id ?? null, steps: DEPLOY_STEPS },
    chat: { agent: chat.agent()?.id ?? null, running: chat.running().length, unread: chat.agent() ? bus.chatUnread(chat.agent()!.id) : 0 },
    autopilot: {
      enabled: config.autopilot,
      timezone: config.timezone,
      active: bus.schedules().filter((x) => x.status === 'active').length,
      // Posts a plugin will publish (waiting for her or approved): also in Programados.
      publications:
        (config.plugins?.instagram ? instagram.approvals.list('instagram', { status: ['pending', 'approved', 'publishing'] }).length : 0) +
        [...videos.values()].reduce((n, v) => n + (config.plugins?.[v.driver.id] ? v.approvals.list(v.driver.id, { status: ['pending', 'approved', 'publishing'] }).length : 0), 0),
    },
    loop: config.loopAgent ? { agent: config.loopAgent, status: bus.loop()?.status ?? null } : null,
    specs: { folders: config.specs.map((d) => relative(config.root, d).split(sep).join('/') || '.') },
    buttons: bus.buttons(),
    artifacts: bus.artifacts(),
    links: bus.links(),
    widgets: widgets.views(),
    plugins: {
      instagram: config.plugins?.instagram ? { on: true, ...instagram.summary() } : null,
      ...Object.fromEntries([...videos.values()].map((v) => [v.driver.id, config.plugins?.[v.driver.id] ? { on: true, ...v.summary() } : null])),
    },
    advisors: advisors.store.list().map((a) => ({
      id: a.id,
      name: a.name,
      color: a.color,
      model: a.model,
      chatMode: a.chatMode,
      lan: a.lan,
      running: advisors.running().filter((r) => r.advisor === a.id).length,
      unread: advisors.store.unreadCount(a.id),
      proposals: advisors.store.pendingProposals(a.id),
    })),
    machines: machines.views(),
    actions: { running: actions.active().filter((r) => r.status === 'running').length, waiting: actions.active().filter((r) => r.status === 'waiting').length },
    ghosts: { active: ghosts.active() },
    blocked: opts.dispatch ? dispatcher.blocked : 'Dispatcher desactivado (--no-dispatch)',
    // The live strip at the bottom of the panel and the Carriles view (specs/panel.md).
    live: bus.live(),
  });

  /** The Configuración tab, read from the file as it is now (it may have just been written). */
  const settingsPage = () => {
    let current = config;
    try {
      current = loadConfig(project.configPath);
    } catch {}
    return {
      ...settingsView(current, project.configPath),
      checks: current.checks,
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
    // Working in parallel: the questions it asked about other tickets, and those asked about it.
    specQuestions: [...bus.specQuestions({ from: id }), ...bus.specQuestions({ to: id })].sort((a, b) => a.id - b.id),
  });

  /** For the screen with every project (/): what is happening in this one, in a few lines. */
  const overview = () => {
    const tickets = bus.tickets({ archived: false });
    const running = dispatcher.runningRuns();
    const runningIds = new Set(running.map((r) => r.ticketId));
    // The board's columns, as the panel draws them (columnOf in panel/src/shared.tsx).
    const column = (t: (typeof tickets)[number]) =>
      t.status === 'backlog' && (t.waitFor.length || t.specWait.length)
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
    const chatting = chat.running().sort((a, b) => a.startedAt.localeCompare(b.startedAt))[0];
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
      // Lessons the crew proposed, waiting for the person (specs/lecciones.md).
      lessons: bus.lessons('proposed').map((l) => ({ id: l.id, text: l.text, agent: l.agent, at: l.createdAt })),
      loop: config.loopAgent ? (bus.loop()?.status ?? null) : null,
      nextSchedule: next ? { id: next.id, title: next.template.title, at: next.nextRunAt } : null,
      // For the home page: the week to come of the autopilot, and the rest of the crew.
      week: (() => {
        const today = localDate(Date.now(), config.timezone);
        const schedules = new Map(bus.schedules().map((x) => [x.id, x]));
        return bus
          .calendar(today, addDays(today, 6))
          .filter((o) => o.state === 'upcoming' && Date.parse(o.at) >= Date.now())
          .slice(0, 50)
          .map((o) => ({ date: o.date, time: o.time, title: schedules.get(o.scheduleId)?.template.title ?? '', agent: schedules.get(o.scheduleId)?.template.to ?? '' }));
      })(),
      advisors: advisors.store.list().map((a) => ({ id: a.id, name: a.name, color: a.color, running: advisors.running().some((r) => r.advisor === a.id) })),
      machines: machines.views().map((m) => ({ id: m.id, name: m.name, color: m.color, state: m.session.state })),
      // The live strip of the screen with every project: steps and pace, no runs.
      live: (({ runs, ...rest }) => rest)(bus.live(30, 0)),
    };
  };

  /**
   * Instagram posts with a time (the one asked for, or when it went out), for Programados: local
   * date and time in the project's zone, like the schedules' occurrences.
   */
  /** A local date and time in the project's zone, as an instant (ISO). */
  const zonedToUtcIso = (date: string, time: string, zone: string) => new Date(zonedToUtc(date, time, zone)).toISOString();
  const publications = () => {
    const zone = config.timezone;
    const part = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, ...o }).format(d);
    const list = (plugin: 'instagram' | VideoPluginId) => {
      if (!config.plugins?.[plugin]) return [];
      const store = plugin === 'instagram' ? instagram.approvals : video(plugin).approvals;
      return store.list(plugin, { status: ['pending', 'approved', 'publishing', 'published', 'failed'], limit: 500 }).map((a) => {
        const out = a.status === 'published' ? String(a.result?.publishedAt ?? '') : '';
        // A video waiting for her has a day, not yet a time: shown at the start of its window.
        const day = plugin !== 'instagram' && !a.slot && a.payload.day ? zonedToUtcIso(String(a.payload.day), config.plugins![plugin]!.window!.from, zone) : '';
        const at = out || a.slot || day || (a.status === 'approved' || a.status === 'publishing' ? a.decidedAt ?? a.updatedAt : '');
        if (!at) return null;
        const d = new Date(at);
        return {
          id: a.id,
          plugin,
          title: a.title,
          status: a.status,
          agent: a.agent,
          at,
          date: part(d, { year: 'numeric', month: '2-digit', day: '2-digit' }),
          time: part(d, { hour: '2-digit', minute: '2-digit', hour12: false }),
          permalink: ((plugin === 'instagram' ? a.result?.permalink : a.result?.url) as string | undefined) ?? null,
          images: plugin === 'instagram' ? ((a.payload.images ?? []).length as number) : 0,
        };
      });
    };
    return [...list('instagram'), ...VIDEO_PLUGINS.flatMap((id) => list(id))].filter((p): p is NonNullable<typeof p> => !!p).sort((x, y) => x.at.localeCompare(y.at));
  };

  const taskList = () => bus.tasks().map((task) => ({ ...task, messages: bus.taskMessages(task.id) }));

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL, path: string, send: Send) => {
    if (req.method === 'GET') {
      if (path === '/api/state') return send(200, state());
      if (path === '/api/widgets') return send(200, widgets.catalog());
      if (path === '/api/machines') return send(200, machines.store.list().map((m) => ({ ...m, session: machines.views().find((v) => v.id === m.id)!.session })));
      // Foreman's machines this project doesn't have yet, to assign one.
      if (path === '/api/machines/available') return send(200, machines.store.unassigned());
      const ms = path.match(/^\/api\/machines\/([a-z0-9-]+)\/(stream|commands|access)$/);
      if (ms) {
        if (ms[2] === 'access') return send(200, await machines.session(ms[1]).access());
        if (ms[2] === 'commands') return send(200, machines.store.recent(ms[1], Number(url.searchParams.get('limit')) || 30));
        // The console, live: what it shows so far, then each piece as it comes.
        const session = machines.session(ms[1]);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`retry: 2000\n\nevent: screen\ndata: ${JSON.stringify(session.screen())}\n\n`);
        const off = session.listen((data) => res.write(`data: ${JSON.stringify(data)}\n\n`));
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
        req.on('close', () => (off(), clearInterval(ping)));
        return;
      }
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
      if (path === '/api/schedules/calendar') {
        const from = url.searchParams.get('from') ?? '';
        const to = url.searchParams.get('to') ?? '';
        return send(200, {
          timezone: config.timezone,
          occurrences: bus.calendar(from, to),
          publications: publications().filter((p) => p.date >= from && p.date <= to),
        });
      }
      if (path === '/api/schedules')
        return send(200, {
          timezone: config.timezone,
          schedules: bus.schedules({ includeFinished: true }).map((x) => ({ ...x, lastTicket: x.lastTicketId ? bus.ticketOrNull(x.lastTicketId) : null })),
          // What a plugin will publish (Instagram), shown with the schedules: everything scheduled, in one place.
          publications: publications().filter((p) => ['pending', 'approved', 'publishing', 'failed'].includes(p.status)),
        });
      const sr = path.match(/^\/api\/schedules\/(\d+)\/runs$/);
      if (sr) return send(200, bus.scheduleRuns(Number(sr[1])));
      const ev = path.match(/^\/api\/tickets\/(\d+)\/events$/);
      if (ev) return send(200, bus.ticketEvents(Number(ev[1])));
      if (path === '/api/history') {
        const n = (k: string) => Number(url.searchParams.get(k)) || undefined;
        return send(200, bus.history({ q: url.searchParams.get('q') ?? '', owner: url.searchParams.get('agent') ?? '', limit: n('limit'), offset: n('offset') }));
      }
      if (path === '/api/chat') return send(200, chat.conversations());
      const cg = path.match(/^\/api\/chat\/c\/(\d+)$/);
      if (cg) return send(200, chat.view(Number(cg[1])));
      // An attachment of a Chat message: images shown as they are; anything else, only downloaded
      // (never rendered here, so an HTML or SVG file can't run in the panel's origin).
      const cfile = path.match(/^\/api\/chat\/files\/(\d+)\/(\d+)$/);
      if (cfile) {
        const f = bus.chatFile(Number(cfile[1]), Number(cfile[2]));
        // Images and videos (by their bytes) are shown; anything else only downloads, so an HTML or
        // SVG file can't run in the panel's origin.
        const head = Buffer.alloc(16);
        const fd = openSync(f.path, 'r');
        readSync(fd, head, 0, 16, 0);
        closeSync(fd);
        const shown = sniffMedia(head);
        return sendFile(req, res, f.path, shown ?? 'application/octet-stream', { download: shown ? null : f.name, maxAge: 3600 });
      }
      if (path === '/api/advisors') return send(200, advisors.store.list());
      const ac = path.match(/^\/api\/advisors\/([a-z0-9-]+)\/conversations$/);
      if (ac) return send(200, conversationList(ac[1]));
      // The files it wrote, those still there; and one of them, whole.
      const ad = path.match(/^\/api\/advisors\/([a-z0-9-]+)\/(documents|document)$/);
      if (ad) {
        const docs = advisors.store.documents(advisors.store.get(ad[1]).id);
        if (ad[2] === 'documents')
          return send(200, docs.flatMap((d) => {
            const spec = readSpec(config, d.path, advisorFolders(config));
            return spec ? [{ path: d.path, title: spec.title, conversationId: d.conversationId, updatedAt: d.updatedAt, modifiedAt: spec.modifiedAt, inSpecs: config.specs.length > 0 }] : [];
          }));
        const want = url.searchParams.get('path') ?? '';
        const spec = docs.some((d) => d.path === want) ? readSpec(config, want, advisorFolders(config)) : null;
        return spec ? send(200, spec) : send(404, { error: 'Ese documento ya no está, o no lo ha escrito este consejero.' });
      }
      const cv = path.match(/^\/api\/conversations\/(\d+)$/);
      if (cv) return send(200, conversationView(Number(cv[1])));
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
          measures: bus.loopMeasures(30),
          turns: bus.loopTurns().map((t) => ({ ...t, turn: brief(t.ticketId), tickets: t.tickets.map(brief).filter(Boolean) })),
        });
      }
      if (path === '/api/settings') return send(200, settingsPage());
      // The catalog of agents (catalog.ts), with the ones this project already has.
      if (path === '/api/catalog') {
        let current = config;
        try {
          current = loadConfig(project.configPath);
        } catch {}
        return send(200, { catalog: catalogView(current), editable: basename(project.configPath) !== LEGACY_CONFIG_FILE });
      }
      if (path === '/api/recipes') {
        const store = new RecipeStore(bus);
        return send(200, {
          recipes: store.list().map((r) => ({ ...r, plan: store.plan(r) })),
          runs: store.runs(20).map((r) => ({ ...r, tickets: r.tickets.map((id) => bus.ticketOrNull(id)).filter(Boolean).map((t) => ({ id: t!.id, title: t!.title, status: t!.status, outcome: t!.outcome, owner: t!.owner })) })),
        });
      }
      if (path === '/api/lessons') return send(200, { lessons: bus.lessons(), checks: config.checks });
      // Acciones: the fixed list (without their prompts: that's Foreman's business), and their log.
      if (path === '/api/actions')
        return send(200, {
          collections: COLLECTIONS,
          actions: ACTIONS.map(({ prompt: _p, tools: _t, ...a }) => a),
        });
      if (path === '/api/action-runs') return send(200, actions.list(Math.min(Number(url.searchParams.get('limit')) || 50, 200)));
      // Red local (lan.ts): the networks this machine is on, and the ones the person added.
      if (path === '/api/lan') return send(200, { networks: lanNetworks(lanExtra(bus)).map(({ cidr, from }) => ({ cidr, from })), extra: lanExtra(bus) });
      // Fantasmas: the studies, one of them, one of its ghosts, and a screenshot.
      if (path === '/api/ghosts') return send(200, ghosts.list());
      if (path === '/api/ghosts/profiles') return send(200, ghostProfiles());
      const gs = path.match(/^\/api\/ghosts\/(\d+)$/);
      if (gs) return send(200, ghosts.view(Number(gs[1])));
      const gr = path.match(/^\/api\/ghost-runs\/(\d+)$/);
      if (gr) return send(200, ghosts.runView(Number(gr[1])));
      const gi = path.match(/^\/api\/ghosts\/(\d+)\/shots\/(\d+)\/(\d+)\.jpg$/);
      if (gi) {
        const file = ghosts.store.shotPath(Number(gi[1]), `${gi[2]}/${gi[3]}.jpg`);
        if (!file) return send(404, { error: 'no encontrado' });
        res.writeHead(200, { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' });
        return res.end(readFileSync(file));
      }
      // A top bar link's image: its address carries the file's name, so it can be kept.
      const lim = path.match(/^\/api\/links\/([a-z0-9-]+)\/image$/);
      if (lim) {
        const img = bus.linkImage(lim[1]);
        if (!img) return send(404, { error: 'ese enlace no tiene imagen' });
        res.writeHead(200, { 'content-type': img.type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable' });
        return res.end(img.data);
      }
      // Plugins: what Configuración shows, and an approval with its post (and its images) for the person to look at.
      if (path === '/api/plugins')
        return send(200, { list: PLUGINS, categories: PLUGIN_CATEGORIES, instagram: instagram.view(), ...Object.fromEntries([...videos.values()].map((v) => [v.driver.id, v.view()])), gemini: gemini.view(), freesound: freesound.view(), jamendo: jamendo.view(), editable: !project.configPath.endsWith(LEGACY_CONFIG_FILE) });
      const gemImg = path.match(/^\/api\/gemini\/images\/(\d+)$/);
      if (gemImg) {
        const f = gemini.imageFile(Number(gemImg[1]));
        res.writeHead(200, { 'content-type': f.type, 'cache-control': 'private, max-age=600', 'x-content-type-options': 'nosniff' });
        return void res.end(readFileSync(f.path));
      }
      const vgv = path.match(/^\/api\/videos\/([a-z0-9]+)$/);
      if (vgv) return send(200, groupView(bus, vgv[1]));
      const tt = path.match(/^\/api\/(tiktok|youtube|x)\/(\d+)$/);
      if (tt) return send(200, video(tt[1]).detail(Number(tt[2])));
      // The copy of the video (with ranges, so the panel's player can seek) and where it stopped.
      const ttf = path.match(/^\/api\/(tiktok|youtube|x)\/(\d+)\/(video|shot\.png|cover)$/);
      if (ttf) {
        const f = video(ttf[1]).file(Number(ttf[2]), ttf[3] === 'video' ? 'video' : ttf[3] === 'cover' ? 'cover' : 'shot');
        if (!existsSync(f.path)) return send(404, { error: 'ya no está' });
        return sendFile(req, res, f.path, f.type);
      }
      // An image or a video of the project, shown inside what an agent wrote (Markdown «![…](ruta)»).
      if (path === '/api/media') {
        const m = resolveMedia(config, url.searchParams.get('path') ?? '');
        return sendFile(req, res, m.file, m.type);
      }
      const ig = path.match(/^\/api\/instagram\/(\d+)$/);
      if (ig) return send(200, instagram.detail(Number(ig[1])));
      // A reel's video, with ranges so the panel's player can seek.
      const igv = path.match(/^\/api\/instagram\/(\d+)\/video$/);
      if (igv) {
        const f = instagram.videoFile(Number(igv[1]));
        if (!existsSync(f.path)) return send(404, { error: 'ya no está' });
        return sendFile(req, res, f.path, f.type);
      }
      const igi = path.match(/^\/api\/instagram\/(\d+)\/images\/(\d\d\.jpg|cover\.jpg)$/);
      if (igi) {
        const jpeg = instagram.image(Number(igi[1]), igi[2]);
        res.writeHead(200, { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' });
        return res.end(jpeg);
      }
      const ar = path.match(/^\/api\/action-runs\/(\d+)$/);
      if (ar) return send(200, actions.get(Number(ar[1])));
      // An agent of the crew, for its side panel: what its config file says, and whether the panel can change it.
      const ag = path.match(/^\/api\/agents\/([a-z0-9-]+)$/);
      if (ag) {
        const agent = config.agents.find((a) => a.id === ag[1]);
        if (!agent) return send(404, { error: `no existe el agente «${ag[1]}»` });
        if (agent.machine) return send(200, { operator: agent.machine, editable: false, form: null });
        const editable = basename(project.configPath) !== LEGACY_CONFIG_FILE;
        return send(200, { operator: null, editable, configFile: basename(project.configPath), form: agentForm(project.configPath, agent.id) });
      }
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
      // Uso de la IA: tokens, and what they would cost through the API (specs/uso.md).
      if (path === '/api/usage') {
        const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 90, 7), 730);
        const sum = summarize(bus.usageStore.rows(), loadPrices(pricesPath(dirname(registryPath()))), days);
        const title = (id: number) => bus.ticketOrNull(id)?.title ?? '';
        const images = gemini.log.summary(days);
        return send(200, { ...sum, topTickets: sum.topTickets.map((t) => ({ ...t, title: title(t.ticketId) })), images: images.images ? images : null });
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
      // A new ticket carries images, and a link its image (512 KB, a third bigger in base64).
      // A Chat message may carry its attachments (CHAT_FILES.total, in base64, and a margin).
      const chatSend = path === '/api/chat' || /^\/api\/chat\/c\/\d+\/send$/.test(path);
      const body = await readJson(req, chatSend ? Math.ceil((CHAT_FILES.total * 4) / 3) + MAX_BODY : path === '/api/tickets' ? MAX_TICKET_BODY : /^\/api\/links\/[a-z0-9-]+\/image$/.test(path) ? MAX_BODY + 700 * 1024 : MAX_BODY);
      // Machines (operators): saved like the advisors; their session, from the console.
      if (path === '/api/machines') {
        // A new machine (Foreman's, assigned here), one of Foreman's assigned (body.machine) or a change.
        const m = machines.store.save(body);
        machines.refresh();
        tick();
        return send(200, m);
      }
      const mp = path.match(/^\/api\/machines\/([a-z0-9-]+)\/(remove|connect|disconnect|input|control|interrupt|password|forget-password|trust|install-tmux|install-key|remove-foreman-key|access)$/);
      if (mp) {
        const [, id, what] = mp;
        if (what === 'remove') {
          // Out of this project (it stays in Foreman); its tmux session here goes too, if asked.
          const out = await machines.unassign(id, body.closeTmux !== false);
          tick();
          return send(200, { removed: id, ...out });
        }
        const session = machines.session(id);
        if (what === 'connect' && session.machine.locked) throw new BusError(LOCKED);
        if (what === 'connect') session.connect();
        if (what === 'disconnect') session.disconnect();
        if (what === 'input') session.input(String(body.data ?? ''));
        if (what === 'control') session.setControl(body.who === 'human' ? 'human' : 'agent');
        if (what === 'interrupt') session.interrupt();
        if (what === 'password') {
          // From the console the person can also change who it enters as: often the machine wants a specific user.
          const user = typeof body.user === 'string' ? body.user.trim() : null;
          if (user !== null && user !== (session.machine.user ?? '')) {
            const m = machines.store.get(id);
            machines.store.save({ ...m, user });
            machines.refresh();
          }
          session.setPassword(String(body.password ?? ''), !!body.remember);
        }
        if (what === 'forget-password') session.forgetPassword();
        if (what === 'trust') session.trustHost();
        if (what === 'install-tmux') await session.installTmux();
        // Acceso: install a key on the machine, take Foreman's out, or change the way in (tried first).
        if (what === 'install-key') await session.installKey(body.key ?? 'foreman');
        if (what === 'remove-foreman-key') await session.removeForemanKey();
        if (what === 'access') {
          await session.setAccess(body, machines.store);
          changed();
          return send(200, await session.access());
        }
        changed();
        return send(200, machines.views().find((v) => v.id === id) ?? null);
      }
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
          // What it waits for: until they close, or only their specification (specs/especificaciones.md).
          after: Array.isArray(body.after) && body.after.length ? body.after.map(Number) : undefined,
          needsSpec: Array.isArray(body.needsSpec) && body.needsSpec.length ? body.needsSpec.map(Number) : undefined,
        });
        changed();
        tick();
        return send(201, t);
      }
      const tw = path.match(/^\/api\/tickets\/(\d+)\/wait$/);
      if (tw) {
        const mode = text(body.mode);
        if (mode !== 'close' && mode !== 'spec') throw new BusError('«mode»: close o spec');
        const t = bus.changeWait({ ticketId: Number(tw[1]), target: Number(body.target), mode });
        changed();
        tick();
        return send(200, detail(t.id));
      }
      if (path === '/api/deploys') {
        const t = bus.createDeploy({ target: text(body.target) as DeployTarget, note: text(body.note) });
        changed();
        tick();
        return send(201, t);
      }
      if (path === '/api/advisors') {
        const a = advisors.store.save({ id: text(body.id) || undefined, name: body.name, role: body.role, color: body.color, model: body.model, chatMode: body.chatMode, lan: body.lan });
        changed();
        return send(200, a);
      }
      const adr = path.match(/^\/api\/advisors\/([a-z0-9-]+)\/remove$/);
      if (adr) {
        advisors.removeAdvisor(adr[1]);
        return send(200, advisors.store.list());
      }
      const an = path.match(/^\/api\/advisors\/([a-z0-9-]+)\/conversations$/);
      if (an) return send(201, advisors.start(an[1], text(body.body)));
      // A proposal of an advisor to the Chat: «Enviar al Chat» (with her changes) or «Descartar».
      // A page kept from an advisor: «Cargarla igualmente».
      const wb = path.match(/^\/api\/web-blocks\/(\d+)\/allow$/);
      if (wb) {
        advisors.store.allowPage(Number(wb[1]));
        changed();
        return send(200, conversationView(advisors.store.webBlock(Number(wb[1])).conversationId));
      }
      const pr = path.match(/^\/api\/proposals\/(\d+)\/(approve|discard)$/);
      if (pr) {
        const id = Number(pr[1]);
        if (pr[2] === 'approve') {
          if (!chat.agent()) return send(400, { error: 'Este proyecto no tiene Chat (ningún planificador): no hay a quién enviarlo.' });
          advisors.approve(id, body.message);
        } else advisors.discard(id);
        changed();
        return send(200, conversationView(advisors.store.proposal(id).conversationId));
      }
      // An advisor's conversation: compact it now, or whether it compacts by itself (as in the Chat).
      const ck2 = path.match(/^\/api\/conversations\/(\d+)\/(compact|autocompact)$/);
      if (ck2) {
        const id = Number(ck2[1]);
        if (ck2[2] === 'autocompact') advisors.store.setAutoCompact(id, !!body.on);
        else void advisors.compact(id);
        changed();
        return send(ck2[2] === 'compact' ? 202 : 200, conversationView(id));
      }
      const ca = path.match(/^\/api\/conversations\/(\d+)\/(send|rename|remove|cancel|read)$/);
      if (ca) {
        const id = Number(ca[1]);
        const advisor = advisors.store.conversation(id).advisor;
        if (ca[2] === 'send') advisors.send(id, text(body.body));
        if (ca[2] === 'rename') advisors.store.rename(id, body.title);
        if (ca[2] === 'cancel') advisors.cancel(id);
        if (ca[2] === 'read') advisors.store.markRead(id);
        if (ca[2] === 'remove') {
          advisors.removeConversation(id);
          return send(200, conversationList(advisor));
        }
        changed();
        return send(200, conversationView(id));
      }
      // The Chat, in conversations: a new one starts with its first message.
      if (path === '/api/chat') return send(201, chat.start(text(body.body), undefined, undefined, uploads(body.files)));
      const cf = path.match(/^\/api\/chat\/form\/(\d+)$/);
      if (cf) {
        const m = bus.answerChatForm({ messageId: Number(cf[1]), form: body.form, note: text(body.body) });
        chat.poke();
        return send(200, chat.view(m.conversationId));
      }
      // The person takes off a watch the Chat put (watch_tickets).
      const cw = path.match(/^\/api\/chat\/watches\/(\d+)\/cancel$/);
      if (cw) {
        const w = bus.cancelWatch(Number(cw[1]));
        changed();
        return send(200, chat.view(w.conversationId));
      }
      // A conversation's context (specs/panel.md): compact it now, or whether it compacts by itself.
      const ck = path.match(/^\/api\/chat\/c\/(\d+)\/(compact|autocompact)$/);
      if (ck) {
        const id = Number(ck[1]);
        if (ck[2] === 'autocompact') bus.setChatAutoCompact(id, !!body.on);
        else void chat.compact(id);
        changed();
        return send(ck[2] === 'compact' ? 202 : 200, chat.view(id));
      }
      const cc = path.match(/^\/api\/chat\/c\/(\d+)\/(send|rename|pin|remove|cancel|read)$/);
      if (cc) {
        const id = Number(cc[1]);
        if (cc[2] === 'send') chat.send(id, text(body.body), uploads(body.files));
        if (cc[2] === 'rename') bus.renameChat(id, text(body.title));
        if (cc[2] === 'pin') bus.pinChat(id, !!body.pinned);
        if (cc[2] === 'cancel') {
          chat.cancel(id);
          return send(202, { cancelling: true });
        }
        if (cc[2] === 'read') {
          bus.markChatRead(id);
          changed();
          return send(200, { ok: true });
        }
        if (cc[2] === 'remove') {
          chat.remove(id);
          return send(200, chat.conversations());
        }
        changed();
        return send(200, chat.view(id));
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
      // The crew's agents, written to the config file (which the server reloads by itself).
      if (path === '/api/agents/catalog') {
        const taken = [...advisors.store.list().map((a) => a.id), ...machines.store.list().map((m) => m.id)];
        return send(200, addFromCatalog(project.configPath, text(body.id), taken));
      }
      if (path === '/api/recipes/run') {
        const { tickets } = new RecipeStore(bus).run(text(body.id), body.params ?? {}, body.assign ?? {}, HUMAN);
        changed();
        tick();
        return send(200, { tickets: tickets.map((t) => t.id) });
      }
      if (path === '/api/recipes') {
        const r = new RecipeStore(bus).save(body, HUMAN);
        changed();
        return send(200, r);
      }
      const rcd = path.match(/^\/api\/recipes\/([a-z0-9-]+)\/delete$/);
      if (rcd) {
        new RecipeStore(bus).remove(rcd[1]);
        changed();
        return send(200, { removed: rcd[1] });
      }
      if (path === '/api/lessons') {
        bus.addLesson(text(body.text));
        changed();
        return send(200, { lessons: bus.lessons() });
      }
      const ls = path.match(/^\/api\/lessons\/(\d+)$/);
      if (ls) {
        const decision = text(body.decision);
        if (decision !== 'approve' && decision !== 'discard') throw new BusError('decision: approve o discard');
        bus.decideLesson(Number(ls[1]), decision, body.text == null ? undefined : text(body.text));
        changed();
        return send(200, { lessons: bus.lessons() });
      }
      if (path === '/api/agents') {
        const taken = [...advisors.store.list().map((a) => a.id), ...machines.store.list().map((m) => m.id)];
        const form = saveAgent(project.configPath, body, taken);
        return send(200, form);
      }
      const agr = path.match(/^\/api\/agents\/([a-z0-9-]+)\/remove$/);
      if (agr) {
        const open = bus.tickets({ owner: agr[1] }).filter((t) => t.status !== 'done').length;
        removeAgent(project.configPath, agr[1], open);
        return send(200, { removed: agr[1] });
      }
      if (path === '/api/model') {
        bus.setAgentModel(text(body.agent), text(body.model));
        changed();
        return send(200, { agent: text(body.agent), model: bus.agentModel(text(body.agent)) });
      }
      if (path === '/api/parallel') {
        if (typeof body.on !== 'boolean') throw new BusError('en paralelo: on, sí o no');
        bus.setAgentParallel(text(body.agent), body.on);
        changed();
        tick();
        return send(200, { agent: text(body.agent), on: bus.agentParallel(text(body.agent)) });
      }
      if (path === '/api/supervisor') {
        if (typeof body.on === 'boolean') bus.setSupervisor(body.on);
        changed();
        return send(200, { on: bus.supervisorOn() });
      }
      if (path === '/api/supervisor/run') {
        const round = await supervisor.round();
        changed();
        return send(200, { round, on: bus.supervisorOn() });
      }
      if (path === '/api/unblocker') {
        const who = text(body.who) as Unblocker;
        if (!UNBLOCKERS.includes(who)) throw new BusError(`quién desbloquea: ${UNBLOCKERS.join(' o ')}`);
        bus.setUnblocker(who);
        changed();
        return send(200, { unblocker: bus.unblocker() });
      }
      if (path === '/api/decisions') {
        const mode = text(body.mode) as DecisionMode;
        if (!DECISION_MODES.includes(mode)) throw new BusError('modo de decisión desconocido');
        bus.setDecisionMode(text(body.agent), mode);
        changed();
        return send(200, { agent: text(body.agent), mode });
      }
      if (path === '/api/project/name') {
        const wanted = text(body.name);
        if (wanted.trim().length > PROJECT_NAME_LIMIT) throw new BusError(`el nombre, como mucho ${PROJECT_NAME_LIMIT} caracteres`);
        const name = renameProject(project.configPath, wanted);
        if (name === null) throw new BusError(`este proyecto no está en el registro de proyectos (se abrió con --config): cambia «name» en ${project.configPath}`);
        project.name = name;
        // The other projects show it in their switcher too.
        opts.renamed?.();
        return send(200, { name });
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
          metric: body.metric === undefined ? undefined : body.metric,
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
      if (path === '/api/plugins/instagram') {
        setPlugin(project.configPath, 'instagram', body.on ? { agents: body.agents } : null);
        // The file is reloaded by its watch; meanwhile, as it now is.
        config.plugins = loadConfig(project.configPath).plugins;
        changed();
        return send(200, instagram.view());
      }
      if (path === '/api/plugins/gemini') {
        setPlugin(project.configPath, 'gemini', body.on ? { agents: body.agents, model: body.model, size: body.size, perDay: body.perDay } : null);
        config.plugins = loadConfig(project.configPath).plugins;
        changed();
        return send(200, gemini.view());
      }
      if (path === '/api/gemini/connect') return send(200, await gemini.connect(text(body.apiKey)));
      if (path === '/api/gemini/disconnect') return gemini.disconnect(), send(200, gemini.view());
      if (path === '/api/gemini/reconnect') return send(200, gemini.reconnect());
      if (path === '/api/gemini/forget') return gemini.forget(), send(200, gemini.view());
      // The plugins that only need a key: Freesound and Jamendo.
      const kp = path.match(/^\/api\/(?:plugins\/)?(freesound|jamendo)(?:\/(connect|disconnect|reconnect|forget))?$/);
      if (kp && (path.startsWith('/api/plugins/') ? !kp[2] : !!kp[2])) {
        const p = kp[1] === 'freesound' ? freesound : jamendo;
        if (kp[2] === 'connect') return send(200, await p.connect(text(body.apiKey)));
        if (kp[2] === 'disconnect') return p.disconnect(), send(200, p.view());
        if (kp[2] === 'reconnect') return send(200, p.reconnect());
        if (kp[2] === 'forget') return p.forget(), send(200, p.view());
        setPlugin(project.configPath, kp[1] as 'freesound' | 'jamendo', body.on ? { agents: body.agents, nonCommercial: body.nonCommercial } : null);
        config.plugins = loadConfig(project.configPath).plugins;
        changed();
        return send(200, p.view());
      }
      const vp = path.match(/^\/api\/plugins\/(tiktok|youtube|x)$/);
      if (vp) {
        const v = video(vp[1]);
        setPlugin(project.configPath, v.driver.id, body.on ? { agents: body.agents, window: body.window, perDay: body.perDay, ...(v.driver.id === 'youtube' ? { channel: body.channel } : {}), ...(v.driver.id === 'tiktok' ? { aiLabel: body.aiLabel, location: body.location } : {}) } : null);
        config.plugins = loadConfig(project.configPath).plugins;
        changed();
        return send(200, v.view());
      }
      const vs = path.match(/^\/api\/(tiktok|youtube|x)\/(login|disconnect|reconnect|forget)$/);
      if (vs) {
        const v = video(vs[1]);
        if (vs[2] === 'login') return v.login(body.account), send(202, v.view());
        if (vs[2] === 'reconnect') return send(200, v.reconnect());
        if (vs[2] === 'forget') return v.forget(), send(200, v.view());
        return v.disconnect(), send(200, v.view());
      }
      const vg = path.match(/^\/api\/videos\/([a-z0-9]+)\/(approve|reject)$/);
      if (vg) {
        if (vg[2] === 'approve' && !fromBrowser(req)) return send(403, { error: PUBLISH_BY_PERSON });
        decideGroup(vg[1], vg[2] === 'approve', text(body.reason));
        return send(200, groupView(bus, vg[1]));
      }
      const pm = path.match(/^\/api\/permissions\/(\d+)\/(grant|deny)$/);
      if (pm) {
        if (!fromBrowser(req)) return send(403, { error: 'un permiso solo lo concede o lo deniega la persona, desde el panel en su navegador' });
        const p = permissions.decide(Number(pm[1]), pm[2] === 'grant', text(body.reason));
        const plugin = p.action.replace(/_publish_now$/, '');
        if (p.status === 'granted' && videos.has(plugin as VideoPluginId)) kick(video(plugin));
        changed();
        return send(200, p);
      }
      const tta = path.match(/^\/api\/(tiktok|youtube|x)\/(\d+)\/(approve|reject|retry|published|cancel)$/);
      if (tta) {
        const v = video(tta[1]);
        const id = Number(tta[2]);
        // One she was asked to let go out now: approving it is granting that permission.
        if ((tta[3] === 'approve' || tta[3] === 'retry') && !fromBrowser(req)) return send(403, { error: PUBLISH_BY_PERSON });
        const open = tta[3] === 'approve' ? v.openPermission(v.get(id)) : null;
        if (open != null) {
          permissions.decide(open, true);
          kick(v);
          changed();
        } else if (tta[3] === 'approve') v.approve(id);
        else if (tta[3] === 'reject') v.reject(id, text(body.reason));
        else if (tta[3] === 'published' || tta[3] === 'cancel') v.settle(id, tta[3], text(body.url));
        else v.retry(id);
        return send(200, v.detail(id));
      }
      if (path === '/api/instagram/connect') return send(200, await instagram.connect(text(body.token)));
      if (path === '/api/instagram/disconnect') return instagram.disconnect(), send(200, instagram.view());
      if (path === '/api/instagram/reconnect') return send(200, instagram.reconnect());
      if (path === '/api/instagram/forget') return instagram.forget(), send(200, instagram.view());
      // «Ya está desbloqueado»: one read; if Meta lets it in, the hold is lifted and what waits goes out.
      if (path === '/api/instagram/resume') {
        const view = await instagram.resume();
        void instagram.tick().catch(() => {});
        return send(200, view);
      }
      if (path === '/api/instagram/storage') {
        writeStorage(body.remove ? null : { uploadUrl: body.uploadUrl, expiresAt: body.expiresAt });
        changed();
        return send(200, instagram.view());
      }
      const iga = path.match(/^\/api\/instagram\/(\d+)\/(approve|reject|retry|published|cancel)$/);
      if (iga) {
        const id = Number(iga[1]);
        if ((iga[2] === 'approve' || iga[2] === 'retry') && !fromBrowser(req)) return send(403, { error: PUBLISH_BY_PERSON });
        if (iga[2] === 'approve') instagram.approve(id);
        else if (iga[2] === 'reject') instagram.reject(id, text(body.reason));
        else if (iga[2] === 'published' || iga[2] === 'cancel') instagram.settle(id, iga[2], text(body.url));
        else instagram.retry(id);
        return send(200, instagram.detail(id));
      }
      // Widgets of the top bar (specs/widgets.md): install, remove, reorder, read now.
      const wg = path.match(/^\/api\/widgets\/([a-z0-9-]+:[a-z0-9-]+)\/(install|remove|up|down|refresh)$/);
      if (wg) {
        const [, id, what] = wg;
        if (what === 'install') widgets.install(id);
        if (what === 'remove') widgets.remove(id);
        if (what === 'up' || what === 'down') widgets.move(id, what === 'up' ? -1 : 1);
        if (what === 'refresh') await widgets.refresh(id);
        changed();
        return send(200, widgets.catalog());
      }
      if (path === '/api/links') {
        bus.setLink(body, HUMAN);
        changed();
        return send(200, bus.links());
      }
      const li = path.match(/^\/api\/links\/([a-z0-9-]+)\/image$/);
      if (li) {
        bus.setLinkImage(li[1], body.remove ? null : Buffer.from(text(body.data), 'base64'));
        changed();
        return send(200, bus.links());
      }
      const lk = path.match(/^\/api\/links\/([a-z0-9-]+)\/remove$/);
      if (lk) {
        bus.removeLink(lk[1]);
        changed();
        return send(200, bus.links());
      }
      const art = path.match(/^\/api\/artifacts\/([a-z0-9-]+)\/remove$/);
      if (art) {
        bus.removeArtifact(art[1]);
        changed();
        return send(200, bus.artifacts());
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
      if (path === '/api/lan') {
        setLanExtra(bus, body.extra);
        changed();
        return send(200, { networks: lanNetworks(lanExtra(bus)).map(({ cidr, from }) => ({ cidr, from })), extra: lanExtra(bus) });
      }
      // Fantasmas: a new study (Opus prepares it), the person's edits to its draft, and what it can do.
      // Perfiles: the project's audience, that studies are made from (ghost-profiles.ts).
      if (path === '/api/ghosts/profiles') {
        if (body.fromText !== undefined) await ghosts.profileFromText(String(body.fromText));
        else ghosts.profiles.create(body);
        changed();
        return send(201, ghostProfiles());
      }
      if (path === '/api/ghosts/profiles/propose') {
        ghosts.proposeProfiles(text(body.note));
        return send(202, ghostProfiles());
      }
      const gfs = path.match(/^\/api\/ghosts\/profiles\/from-study\/(\d+)$/);
      if (gfs) {
        ghosts.profilesFromStudy(Number(gfs[1]));
        return send(201, ghostProfiles());
      }
      const gp = path.match(/^\/api\/ghosts\/profiles\/(\d+)\/(update|remove|accept)$/);
      if (gp) {
        const id = Number(gp[1]);
        let peopleCleared = false;
        if (gp[2] === 'update') peopleCleared = ghosts.profiles.update(id, body).peopleCleared;
        if (gp[2] === 'remove') ghosts.profiles.remove(id);
        if (gp[2] === 'accept') ghosts.profiles.accept(id);
        changed();
        return send(200, { ...ghostProfiles(), peopleCleared });
      }
      if (path === '/api/ghosts') return send(201, ghosts.create({ note: body.note, profiles: Array.isArray(body.profiles) ? body.profiles : [] }));
      const ga = path.match(/^\/api\/ghosts\/(\d+)\/(update|type|launch|cancel|retry|report|repeat|send|remove|recheck)$/);
      if (ga) {
        const id = Number(ga[1]);
        if (ga[2] === 'update') ghosts.update(id, body);
        if (ga[2] === 'type') await ghosts.editType(id, body.index === null || body.index === undefined ? null : Number(body.index), String(body.instruction ?? ''));
        if (ga[2] === 'launch') ghosts.launch(id, body.force === true);
        if (ga[2] === 'cancel') ghosts.cancel(id);
        if (ga[2] === 'retry') ghosts.retry(id);
        if (ga[2] === 'recheck') ghosts.recheckEnv(id);
        if (ga[2] === 'report') ghosts.reaggregate(id);
        if (ga[2] === 'repeat') return send(201, ghosts.rerun(id));
        if (ga[2] === 'send') ghosts.send(id, body.action === 'all' ? 'all' : Number(body.action));
        if (ga[2] === 'remove') {
          ghosts.remove(id);
          return send(200, ghosts.list());
        }
        return send(200, ghosts.view(id));
      }
      // Acciones: «Ejecutar» one, or cancel one going or waiting.
      const ax = path.match(/^\/api\/actions\/([a-z0-9-]+)\/run$/);
      if (ax) return send(201, actions.start(ax[1], body.inputs ?? {}));
      const ac = path.match(/^\/api\/action-runs\/(\d+)\/cancel$/);
      if (ac) {
        actions.cancel(Number(ac[1]));
        return send(200, actions.get(Number(ac[1])));
      }
      // «Cosas que revisar»: «Descartar» one.
      if (path === '/api/alerts/dismiss') {
        bus.dismissAlert(text(body.key));
        changed();
        return send(200, { alerts: bus.alerts() });
      }
      // One of the options an agent gave in a task's chat.
      const tc = path.match(/^\/api\/tasks\/(\d+)\/choose$/);
      if (tc) {
        const t = bus.chooseTaskOption({ taskId: Number(tc[1]), messageId: Number(body.messageId), option: text(body.option) });
        if (t.chatAgent) chat.poke();
        changed();
        return send(200, taskList());
      }
      const ta = path.match(/^\/api\/tasks\/(\d+)\/(done|cant|ask|dismiss|handover)$/);
      if (ta) {
        const taskId = Number(ta[1]);
        const msg = text(body.body).trim();
        if (ta[2] === 'handover') {
          // «Trasladar a…»: the person doesn't know what to do with it; the Chat looks into it.
          const agent = chat.agent();
          if (!agent) throw new BusError('no hay agente planificador para el chat');
          // In a conversation of its own, not in the middle of another one.
          const task = bus.task(taskId);
          const c = chat.start(bus.handOverTask({ taskId, to: agent.id, body: msg }), `Tarea T${task.id}: ${task.title}`);
          changed();
          return send(200, { tasks: taskList(), conversation: c.id });
        }
        if (ta[2] === 'ask') bus.askAboutTask({ taskId, body: msg });
        else if (ta[2] === 'dismiss') bus.dismissTask({ taskId, body: msg });
        else bus.resolveTask({ taskId, outcome: ta[2] as 'done' | 'cant', body: msg, form: body.form });
        // The Chat hears it: its own tasks, and orphans (their ticket closed or their agent is gone).
        if (bus.task(taskId).chatAgent) chat.poke();
        changed();
        tick();
        return send(200, taskList());
      }
      // «Revisión»: a closed ticket goes back to the planner, as a new Chat conversation («Revisa #N»).
      const rv = path.match(/^\/api\/tickets\/(\d+)\/review$/);
      if (rv) {
        const ticketId = Number(rv[1]);
        const t = bus.ticket(ticketId);
        if (t.status !== 'done') throw new BusError(`el ticket #${t.id} no está cerrado: aún no hay nada que revisar`);
        if (!chat.agent()) throw new BusError('este proyecto no tiene Chat (ningún planificador)');
        const note = text(body.body).trim();
        const c = chat.start(`Revisa #${t.id}${note ? `\n\n${note}` : ''}`, `Revisa #${t.id}: ${t.title}`);
        bus.noteReview(ticketId, c.id, note);
        changed();
        return send(200, { ...detail(ticketId), review: c.id });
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
    root: config.root,
    configPath: project.configPath,
    config,
    /** Taken out of Foreman: everything stopped, its timers too, and its database closed. */
    close() {
      this.stop();
      for (const t of timers) clearInterval(t);
      unwatchFile(config.todoFile);
      unwatchFile(project.configPath);
      bus.close();
    },
    /** For checking what goes into a brain (webguard's reviewer runs with a project's claude). */
    review: (url: string, text: string) => reviewPage(bus, config, url, text),
    get name() {
      return project.name;
    },
    /** Something every project's page shows changed (a project's name): they all refresh. */
    touch: changed,
    handle,
    overview: () => overview(),
    /** Its token usage, for the Uso de la IA of every project (/api/usage at the root). */
    usageRows: () => bus.usageStore.rows(),
    /** The images it made with Gemini (real money), for the same view. */
    imageUsage: (days: number) => gemini.log.summary(days),
    /** Its machines (assigned from Foreman's) and their state, for the root's Máquinas. */
    machineViews: () => machines.views().map((m) => ({ id: m.id, mode: m.mode, operator: m.id, state: m.session.state })),
    /** Foreman's machines changed (their connection): its sessions pick it up. */
    refreshMachines: () => (machines.refresh(), changed()),
    /** «Desconectar de todo» or «Bloquear» at the root: its connection to that machine, if open. */
    disconnectMachine: (id: string) => {
      const was = machines.disconnect(id);
      changed();
      return was;
    },
    quota: () => bus.quota(),
    /** The freshest plan usage, from any project: the same subscription for all. */
    adoptQuota: (q: NonNullable<ReturnType<Bus['quota']>>) => {
      if (bus.adoptQuota(q)) changed();
    },
    summary: (): ProjectSummary => ({
      id: project.id,
      name: project.name,
      waiting: bus.tickets({ status: 'waiting', archived: false }).length,
      tasks: bus.taskCounts().open,
      running: dispatcher.runningRuns().length + chat.running().length + advisors.running().length + actions.running(),
      // Its machines (assigned from Foreman's): its mark in the side bar is the network sign.
      machines: machines.store.list().length,
    }),
    start() {
      // Open tickets that ran before their context was kept: once, from their last run's log.
      try {
        bus.backfillTicketContext();
      } catch {}
      if (!opts.dispatch) return;
      machines.autoconnect();
      dispatcher.start();
      supervisor.start();
      // What a restart cut: tickets resume (recoverOrphanRuns, in start), and so do answers.
      chat.resume();
      advisors.resume();
    },
    /** How many runs are going: Foreman waits for them before it restarts. */
    busy: () => dispatcher.runningRuns().length + chat.running().length + advisors.running().length + machines.busy() + actions.running(),
    /** Foreman is about to restart: nothing new starts. Released: what was held goes on. */
    hold(on: boolean) {
      dispatcher.hold = chat.hold = advisors.hold = actions.hold = supervisor.hold = on;
      if (!on) {
        chat.poke();
        advisors.resume();
        actions.pump();
      }
      changed();
    },
    changed: () => changed(),
    /** Opens a conversation in its Chat (a project just created from a template starts with one). */
    startChat: (body: string, title?: string) => (chat.agent() ? chat.start(body, title).id : null),
    /** Its seat in the Council: its board, to write in its Chat, and its Chat, to wake it. */
    seat: (): CouncilSeat => ({ id: project.id, name: project.name, bus, config, chatAgent: () => chat.agent()?.id ?? null, poke: () => chat.poke() }),
    /** Haiku, with this project's claude, picks who a Council topic may concern. */
    ask: (prompt: string) => askClaude(bus, config, prompt, { purpose: 'Consejo', timeoutMs: 90_000 }),
    stop() {
      dispatcher.stop();
      supervisor.stop();
      chat.stop();
      advisors.stop();
      actions.stop();
      for (const v of videos.values()) v.stop();
      ghosts.stop();
      machines.stop();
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
  // Restarting: bin/foreman serve runs it again when it exits with RESTART_CODE.
  const boot = randomBytes(6).toString('hex');
  const supervised = process.env.FOREMAN_SUPERVISED === '1';
  let pendingRestart = false;
  const restartInfo = (): RestartInfo => ({ pending: pendingRestart, waiting: pendingRestart ? open.reduce((n, p) => n + p.busy(), 0) : 0, supervised, boot });
  // El Consejo: the orchestrators of every project, talking (council.ts). Its file is shared with
  // the Chats' MCP servers; this pumps it.
  const council = new Council(
    new CouncilStore(),
    () => open.map((p) => p.seat()),
    async (t, candidates, author) => {
      const p = open.find((x) => x.id === author) ?? open[0];
      return p ? parseTriage(await p.ask(triagePrompt(t, candidates, author === HUMAN ? 'la persona' : (open.find((x) => x.id === author)?.name ?? author)))) : null;
    },
    () => open.forEach((p) => p.touch()),
  );
  let councilWaiting = 0;
  setInterval(() => {
    council.pump();
    councilWaiting = council.store.waiting();
  }, 2000).unref();
  const add = (project: Project) => {
    const p = openProject(
      project,
      { mcpCommand: project.mcpCommand, dispatch: opts.dispatch, restart: restartInfo, renamed: () => (open.forEach((o) => o.touch()), setupVersion++, council.sync()), councilWaiting: () => councilWaiting },
      summaries,
    );
    open.push(p);
    council.sync();
    if (listening) {
      console.log(`foreman: ${p.name} en http://localhost:${port}/p/${p.id}/`);
      if (opts.dispatch) p.start();
    }
    return p;
  };
  projects.forEach(add);
  // Plan usage is one for all projects: the freshest any of them saw goes to the rest.
  setInterval(() => {
    const fresh = open.map((p) => p.quota()).filter((q): q is NonNullable<typeof q> => !!q).sort((a, b) => b.at.localeCompare(a.at))[0];
    if (fresh) for (const p of open) p.adoptQuota(fresh);
  }, 2000).unref();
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
      if (path === '/api/templates') return send(200, listTemplates());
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
    // Templates (specs/plantillas.md): what would be created, and creating it.
    if (path === '/api/template/plan') {
      const plan = planTemplate(text(body.template), folderPath(text(body.folder)), body.answers ?? {});
      return send(200, { folder: plan.folder, name: plan.config.name, files: plan.files.map(({ path, exists }) => ({ path, exists })) });
    }
    if (path === '/api/template/create') {
      const id = text(body.template);
      const plan = planTemplate(id, folderPath(text(body.folder)), body.answers ?? {});
      const { configPath } = writeTemplate(id, plan);
      let p: ReturnType<typeof openNew>;
      try {
        p = openNew(configPath, addProject(configPath));
      } catch (e) {
        throw new BusError(`está creado, pero no he podido abrirlo: ${(e as Error).message}. Reinicia serve.`);
      }
      // Its tools' dependencies, in the background; the planner is told where the log is.
      void installTemplate(id, plan.folder).then((ok) => console.log(`foreman: ${p.name}: dependencias de la plantilla ${ok ? 'instaladas' : 'sin instalar (mira su registro)'}`));
      const first = templateChat(id, plan.vars);
      const conversation = first ? p.startChat(first.body, first.title) : null;
      return send(201, { id: p.id, conversation });
    }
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

  // Brains: the store is created with the first one; the reader goes through what is pending.
  let brainStore: BrainStore | null = null;
  const brains = (create = false): BrainStore | null => (brainStore ??= create ? new BrainStore() : BrainStore.existing());
  let brainVersion = 0;
  const reader = new BrainReader(
    () => brains(),
    (url, text) => (open[0] ? open[0].review(url, text) : Promise.resolve({ verdict: 'suspicious', fragment: null, reason: 'No hay ningún proyecto con el que revisarla.' })),
    () => brainVersion++,
  );
  const pumpBrains = () => void reader.pump().catch((e) => console.error('foreman: cerebros:', e));
  setInterval(pumpBrains, 60 * 60_000).unref();
  setTimeout(pumpBrains, 5000).unref();
  const projectOf = (id: unknown) => {
    const p = open.find((x) => x.id === id);
    if (!p) throw new BusError('no existe ese proyecto');
    return p;
  };
  const brainView = (_store: BrainStore, b: Brain) => ({ ...b, mounts: open.filter((p) => b.mounts.includes(resolve(p.root))).map((p) => p.id) });
  const handleBrains = async (req: IncomingMessage, path: string, send: Send) => {
    const parts = path.split('/').slice(3).map(decodeURIComponent); // after /api/brains
    if (req.method === 'GET') {
      const store = brains();
      if (!parts.length) return send(200, { brains: store ? store.list().map((b) => brainView(store, b)) : [], projects: open.map((p) => ({ id: p.id, name: p.name })), version: brainVersion });
      if (!store) throw new BusError('no existe ese cerebro');
      const b = store.get(parts[0]);
      if (parts.length === 1) return send(200, { brain: brainView(store, b), sources: store.sources(b.id), projects: open.map((p) => ({ id: p.id, name: p.name })) });
      if (parts[1] === 'sources' && parts[2]) {
        const s = store.source(Number(parts[2]));
        if (s.brainId !== b.id) throw new BusError('esa fuente no es de este cerebro');
        return send(200, { source: s, text: store.text(s) });
      }
      return send(404, { error: 'no encontrado' });
    }
    if (req.method !== 'POST') return send(405, { error: 'método no permitido' });
    if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
    const upload = parts[1] === 'sources' && parts.length === 2;
    const body = await readJson(req, upload ? Math.ceil((BRAIN_LIMITS.uploadBytes * 4) / 3) + MAX_BODY : MAX_BODY);
    const done = (status: number, out: unknown) => (brainVersion++, send(status, out));
    if (!parts.length) {
      const store = brains(true)!;
      return done(201, brainView(store, store.create({ name: body.name, description: body.description })));
    }
    const store = brains();
    if (!store) throw new BusError('no existe ese cerebro');
    const b = store.get(parts[0]);
    if (parts.length === 1) return done(200, brainView(store, store.update(b.id, { name: body.name, description: body.description })));
    if (parts[1] === 'delete') return store.remove(b.id), done(200, { deleted: true });
    if (parts[1] === 'mount') {
      const p = projectOf(body.project);
      body.on === false ? store.unmount(b.id, p.root) : store.mount(b.id, p.root);
      return done(200, brainView(store, store.get(b.id)));
    }
    if (upload) {
      const s =
        body.kind === 'documento'
          ? store.addDocument(b.id, { name: text(body.name), data: Buffer.from(text(body.data), 'base64') })
          : store.addSource(b.id, { kind: text(body.kind), origin: text(body.origin), refresh: body.refresh });
      pumpBrains();
      return done(201, s);
    }
    if (parts[1] === 'sources' && parts[2]) {
      const s = store.source(Number(parts[2]));
      if (s.brainId !== b.id) throw new BusError('esa fuente no es de este cerebro');
      const act = parts[3];
      if (act === 'delete') store.removeSource(s.id);
      else if (act === 'accept') store.accept(s.id);
      else if (act === 'reread') store.reread(s.id), pumpBrains();
      else if (act === 'refresh') store.setRefresh(s.id, text(body.refresh));
      else return send(404, { error: 'no encontrado' });
      return done(200, { ok: true });
    }
    return send(404, { error: 'no encontrado' });
  };

  const councilView = () => {
    const s = council.store;
    return {
      mode: s.mode(),
      waiting: s.waiting(),
      projects: s.projects().map((p) => ({ id: p.id, name: p.name })),
      topics: s.topics(60),
      groups: s.groups(60).map((g) => ({ ...g, last: s.messages(g.id).slice(-1)[0] ?? null })),
      brains: (brains()?.list() ?? []).map((b) => ({ id: b.id, name: b.name })),
      version: council.version,
    };
  };
  const handleCouncil = async (req: IncomingMessage, path: string, send: Send) => {
    const s = council.store;
    const parts = path.split('/').slice(3); // after /api/council
    if (req.method === 'GET') {
      if (!parts.length) return send(200, councilView());
      if (parts[0] === 'groups' && parts[1]) {
        const g = s.group(Number(parts[1]));
        return send(200, { group: g, topic: s.topic(g.topicId), messages: s.messages(g.id) });
      }
      return send(404, { error: 'no encontrado' });
    }
    if (req.method !== 'POST') return send(405, { error: 'método no permitido' });
    if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
    const body = await readJson(req);
    const done = (status: number, out: unknown) => (council.version++, council.pump(), send(status, out));
    if (parts[0] === 'mode') return done(200, { mode: s.setMode(text(body.mode)) });
    if (parts[0] === 'topics' && !parts[1]) return done(201, s.ask({ author: HUMAN, title: body.title, body: body.body }));
    if (parts[0] === 'topics' && parts[1] && (parts[2] === 'approve' || parts[2] === 'reject')) return done(200, s.decide(Number(parts[1]), parts[2] === 'approve'));
    if (parts[0] === 'groups' && parts[1]) {
      const id = Number(parts[1]);
      const act = parts[2];
      if (act === 'say') s.say({ groupId: id, author: HUMAN, body: body.body });
      else if (act === 'extend') s.extend(id);
      else if (act === 'close') s.closeGroup({ groupId: id, by: HUMAN, minutes: body.minutes });
      else if (act === 'invite') s.invite({ groupId: id, by: HUMAN, project: text(body.project), why: body.why });
      else if (act === 'brain') {
        const store = brains();
        if (!store) throw new BusError('no hay cerebros todavía');
        const b = store.get(text(body.brain));
        const doc = s.minutesDocument(id);
        store.addDocument(b.id, { name: doc.name, data: Buffer.from(doc.text) });
        brainVersion++;
        pumpBrains();
      } else return send(404, { error: 'no encontrado' });
      const g = s.group(id);
      return done(200, { group: g, topic: s.topic(g.topicId), messages: s.messages(g.id) });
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
        // The styles come with the bundle now (panel/src/styles/, into dist/app.css). index.html of a panel
        // compiled before still asks for this one: empty, so the old file can go.
        if (path === '/style.css') return send(200, '', 'text/css; charset=utf-8');
        // The panel's typefaces (panel/fonts/, SIL Open Font License).
        const font = path.match(/^\/fonts\/([a-z-]+\.woff2)$/);
        if (font && existsSync(join(opts.panelDir, 'fonts', font[1]))) {
          res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff' });
          return void res.end(readFileSync(join(opts.panelDir, 'fonts', font[1])));
        }
        // The styles that come with the bundle (the console's terminal, xterm.js).
        if (path === '/app.css') return send(200, existsSync(join(opts.panelDir, 'dist/app.css')) ? readFileSync(join(opts.panelDir, 'dist/app.css')) : '', 'text/css; charset=utf-8');
        const icon = ICONS[path];
        if (icon) return send(200, readFileSync(join(opts.panelDir, path.slice(1))), icon);
      }
      // The screen with every project.
      // Uso de la IA, of every project at once, and the prices it is worked out with.
      if (!scoped && req.method === 'GET' && path === '/api/usage') {
        const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 90, 7), 730);
        const dir = dirname(registryPath());
        const prices = loadPrices(pricesPath(dir));
        const per = open.map((p) => ({ id: p.id, name: p.name, rows: p.usageRows() }));
        const own: UsageRow[] = globalUsage(dir).rows();
        if (own.length) per.push({ id: '', name: 'Foreman', rows: own });
        const all = per.flatMap((p) => p.rows).sort((a, b) => a.at.localeCompare(b.at));
        const sum = summarize(all, prices, days);
        const projects = per.map((p) => {
          const s = summarize(p.rows, prices, days);
          return { id: p.id, name: p.name, totals: s.totals, tokens: s.tokens.calls ? s.tokens : null, days: Object.fromEntries(s.days.map((d) => [d.date, d.usd])), dayTokens: Object.fromEntries(s.days.map((d) => [d.date, d.tokens])) };
        });
        // Images made with Gemini: real money, apart from Claude's figures.
        const perImages = open.map((p) => ({ id: p.id, name: p.name, ...p.imageUsage(days) })).filter((p) => p.images > 0);
        const images = perImages.length
          ? { images: perImages.reduce((n, p) => n + p.images, 0), usd: perImages.reduce((n, p) => n + p.usd, 0), projects: perImages.map((p) => ({ id: p.id, name: p.name, images: p.images, usd: p.usd })) }
          : null;
        return send(200, { ...sum, projects, prices, images });
      }
      if (!scoped && path === '/api/prices') {
        const file = pricesPath(dirname(registryPath()));
        if (req.method === 'GET') return send(200, loadPrices(file));
        if (req.method === 'POST') {
          if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
          const body = await readJson(req);
          try {
            return send(200, savePrices(file, (body.models ?? {}) as Record<string, unknown>));
          } catch (e) {
            return send(400, { error: (e as Error).message });
          }
        }
      }
      if (!scoped && req.method === 'GET' && path === '/api/overview')
        return send(200, {
          projects: open.map((p) => p.overview()),
          brains: (brains()?.list() ?? []).map((b) => ({ id: b.id, name: b.name, sources: b.sources, ready: b.ready, held: b.held, mounts: open.filter((p) => b.mounts.includes(resolve(p.root))).map((p) => p.id) })),
          quota: open.map((p) => p.quota()).filter(Boolean).sort((a, b) => b!.at.localeCompare(a!.at))[0] ?? null,
          council: { waiting: councilWaiting } });
      // El Consejo: every project's orchestrators, talking.
      if (!scoped && path.startsWith('/api/council')) return await handleCouncil(req, path, send);
      // Brains (Cerebros): global, mounted on projects.
      if (!scoped && path.startsWith('/api/brains')) return await handleBrains(req, path, send);
      // Machines (specs/maquinas-globales.md): Foreman's, with the projects that have each.
      // Cloudflare WARP on this computer, for the machines that need it (warp.ts).
      if (!scoped && path === '/api/warp' && req.method === 'GET') return send(200, await warp.refresh());
      if (!scoped && path.startsWith('/api/machines')) {
        const g = GlobalMachines.open();
        const view = () =>
          (g?.list() ?? []).map((c) => ({
            ...c,
            projects: open.flatMap((p) => p.machineViews().filter((m) => m.id === c.id).map((m) => ({ id: p.id, name: p.name, mode: m.mode, state: m.state }))),
          }));
        if (req.method === 'GET' && path === '/api/machines') return send(200, view());
        if (req.method === 'POST') {
          if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
          const body = await readJson(req);
          const gm = path.match(/^\/api\/machines\/([a-z0-9-]+)(\/remove|\/disconnect|\/lock|\/unlock)?$/);
          if (!gm || !g?.get(gm[1])) return send(404, { error: 'no existe esa máquina' });
          const users = view().find((c) => c.id === gm[1])!.projects;
          // Every project's connection to it at once; «Bloquear» does that first, then nobody connects until «Desbloquear».
          if (gm[2] === '/disconnect' || gm[2] === '/lock') {
            if (gm[2] === '/lock') g.setLocked(gm[1], true);
            open.forEach((p) => p.disconnectMachine(gm[1]));
            open.forEach((p) => p.refreshMachines());
            return send(200, view());
          }
          if (gm[2] === '/unlock') {
            g.setLocked(gm[1], false);
            open.forEach((p) => p.refreshMachines());
            return send(200, view());
          }
          if (gm[2]) {
            if (users.length) return send(409, { error: `la usa${users.length === 1 ? '' : 'n'} ${users.map((u) => u.name).join(', ')}: quítala antes de ${users.length === 1 ? 'ese proyecto' : 'esos proyectos'}` });
            g.remove(gm[1]);
            return send(200, view());
          }
          const c = g.get(gm[1])!;
          // Checked as when it was created; what isn't sent stays as it is.
          const next = checkConn({ name: body.name ?? c.name, color: body.color ?? c.color, host: body.host ?? c.host, user: body.user ?? c.user ?? '', tmux: body.tmux ?? c.tmux, warp: body.warp ?? c.warp });
          g.update(gm[1], next);
          open.forEach((p) => p.refreshMachines());
          return send(200, view());
        }
      }
      // Taking a project out of Foreman (Configuración → Proyecto): only the person, from her browser,
      // having typed its name; with `purge`, Foreman's data for it is deleted too (never its code).
      if (req.method === 'POST' && path === '/api/projects/remove') {
        if (!fromBrowser(req)) return send(403, { error: 'un proyecto solo lo quita la persona, desde el panel en su navegador' });
        const body = await readJson(req);
        const at = open.findIndex((p) => p.id === text(body.id));
        if (at < 0) return send(404, { error: 'no existe ese proyecto' });
        const p = open[at];
        if (text(body.confirm).trim() !== p.name.trim()) throw new BusError(`para quitarlo, escribe su nombre tal cual: «${p.name}»`);
        if (!readRegistry().some((e) => e.id === p.id)) throw new BusError('este proyecto es el de --config con el que arrancó Foreman: arráncalo sin --config para poder quitarlo');
        const busy = p.busy();
        if (busy) return send(409, { error: `tiene ${busy === 1 ? 'algo' : `${busy} cosas`} en marcha: espera a que termine${busy === 1 ? '' : 'n'} o cancéla${busy === 1 ? 'lo' : 'las'} antes de quitarlo` });
        p.close();
        open.splice(at, 1);
        removeProject(p.id);
        council.sync();
        const deleted = body.purge === true ? purgeProjectData(p.config, p.configPath, secretsDir(p.config)) : [];
        console.log(`foreman: quitado ${p.name} (${p.id})${deleted.length ? `; borrado: ${deleted.join(', ')}` : ''}`);
        setupVersion++;
        open.forEach((o) => o.touch());
        return send(200, { removed: p.id, deleted });
      }
      // Restart Foreman: once what runs finishes («drain»), right now («now»), or not after all («cancel»).
      if (req.method === 'POST' && path === '/api/restart') {
        if (!fromPanel(req)) return send(403, { error: 'falta la cabecera X-Foreman' });
        const when = text((await readJson(req)).when);
        if (when === 'cancel') {
          pendingRestart = false;
          open.forEach((p) => p.hold(false));
          return send(200, restartInfo());
        }
        if (!supervised) throw new BusError('este Foreman no se puede reiniciar solo: arráncalo con «bin/foreman serve» y la próxima vez podrá');
        if (when === 'now') {
          send(202, { restarting: true });
          return void setTimeout(() => shutdown(RESTART_CODE), 100);
        }
        if (when !== 'drain') throw new BusError('when: drain, now o cancel');
        pendingRestart = true;
        open.forEach((p) => p.hold(true));
        return send(202, restartInfo());
      }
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
    // Cloudflare WARP (warp.ts): if no machine has asked for it within two minutes, it goes down.
    if (opts.dispatch && process.env.NODE_TEST_CONTEXT === undefined) warp.settle(2 * 60_000);
    else console.log('foreman: dispatcher desactivado; los tickets no despertarán a nadie');
  });

  const shutdown = (code = 0) => {
    open.forEach((p) => p.stop());
    setup.stop();
    server.close();
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown());
  process.on('SIGTERM', () => shutdown());
  // Waiting to restart: when nothing runs any more, it goes (and bin/foreman starts it again).
  setInterval(() => {
    if (!pendingRestart) return;
    if (open.some((p) => p.busy())) return open.forEach((p) => p.changed());
    shutdown(RESTART_CODE);
  }, 1000).unref();
}
