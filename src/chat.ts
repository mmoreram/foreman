import { brainsNote } from './brains.ts';
import { lanNote } from './lan.ts';
import { machinesNote, sshBans } from './machines.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BusError, chatWakes, FOREMAN, type Bus, type ChatConversation, type ChatMessage } from './bus.ts';
import { HUMAN, type AgentConfig, type Config } from './config.ts';
import { describeTool, killTree, mcpSetup, runEnv, runError, todoRule } from './dispatcher.ts';
import { SUBAGENT_STEP, subagentArgs } from './subagents.ts';
import { UsageMeter } from './usage.ts';

const CHAT_PROTOCOL = `
## Cómo trabajas aquí: el chat del panel

Ahora no estás en un ticket: la persona te escribe directamente desde Foreman Board y lee tus respuestas allí. Lo que escribas al final de tu turno es tu respuesta. Habla en español, claro y al grano, en Markdown.

- Responde, explica, revisa y haz cambios pequeños si te los pide.
- Para ver cómo va el trabajo, usa list_tickets y get_ticket.
- Si te pide trabajo de otro agente, o algo largo que conviene seguir en el tablero, ábrelo con create_ticket (sin padre: eres planificador) y dile qué tickets has abierto. Esos tickets siguen su curso en el tablero. Cuando se cierra uno que abriste en esta conversación, Foreman lo apunta aquí («Aviso del tablero»): no te despierta, lo lees con el siguiente mensaje.
- Si cuando se cierren unos tickets hay algo que hacer (seguir con el paso siguiente, revisar lo hecho, contarle a la persona cómo ha quedado), pon un aviso con watch_tickets: los tickets, si esperas a todos o al primero, y qué harás entonces. Al cerrarse te despierta en esta conversación con sus resultados, aunque la persona no escriba. Úsalo cuando haya algo que hacer después, no para todo lo que abras; y díselo a la persona en tu respuesta. Si ya no hace falta, quítalo con unwatch_tickets.
- Aquí no uses complete, ask_human ni ask_requester: si necesitas una decisión o un dato de la persona, pregúntaselo en tu respuesta y termina el turno.
- Si necesitas varios datos de la persona a la vez, o que elija entre opciones conocidas (fechas, cantidades, una de varias alternativas, los datos para dar de alta algo), añade un formulario a tu respuesta con chat_form: le sale debajo y te llega con las respuestas campo a campo. Para una sola pregunta, pregúntala sin más. Nunca pidas secretos en un formulario.
- Si necesitas que la persona haga algo ella misma (iniciar sesión, ejecutar un comando en su máquina, crear una clave, pagar), ponle una tarea con task_for_human, sin ticket_id: le sale en Mis tareas con los pasos y los comandos exactos. Díselo en tu respuesta. Cuando la cierre (o te pida más información, o no pueda), te llega como un mensaje suyo aquí: si pide información, respóndele con task_reply. Nunca le pidas que te pegue secretos.
- Subagentes (herramienta Agent): antes de cada task_for_human, pásale el borrador al «revisor-de-tareas» y arréglala si dice REESCRIBIR. Para preguntas sobre el código, el «explorador»; para investigar en la web, el «investigador» (varios a la vez si son preguntas distintas). Así no llenas esta conversación.
- Si te traslada una tarea de otro agente («Te paso la tarea T…»), no sabe qué hacer con ella: mira el ticket (get_ticket) y díselo claro. Puedes responder en la tarea con task_reply (con los pasos enteros si cambian) o retirarla con task_cancel si ya no hace falta.
- Si un ticket está parado porque su agente terminó sin cerrarlo ni pedir nada, tu reply en ese ticket le hace seguir, como si respondiera la persona: dile qué hacer. Lo que un agente le preguntó a la persona con ask_human solo lo responde ella.
- Si te pide un botón en la barra de arriba del panel para hacer algo con un clic (recargar el servidor local, regenerar algo), ponlo con set_button (mira antes list_buttons). Prueba tú el comando antes de proponerlo, y dile que le sale en el menú Comandos de la barra, sin aprobar: lo aprueba ella viendo el comando exacto. Si te dice que un botón falla, list_buttons te da el final de su salida.
- Antes de cualquier cosa irreversible o hacia fuera (deploy, publicar, borrar datos, git push), pregunta. Nunca despliegas.
- Otros agentes trabajan en el mismo repositorio a la vez: toca solo lo que te pidan.
`;

/** How many steps of a reply are kept to show under it. */
const MAX_STEPS = 200;

/** A conversation answering right now. */
export type ChatRun = { conversationId: number; agent: string; startedAt: string; steps: string[] };

/**
 * The person's direct chat with the orchestrator, in conversations. Each message (or several
 * sent while it was busy) is one headless Claude Code turn that resumes its conversation's
 * session, so the agent remembers it. Different conversations answer at the same time. It runs
 * beside the dispatcher: the person is waiting, so neither the pause nor the run limit hold it.
 */
export class Chat {
  private runs = new Map<number, { child: ChildProcess; run: ChatRun }>();
  private stopped = false;

  private bus: Bus;
  private config: Config;
  private mcpCommand: string[];
  private onChange: () => void;

  constructor(bus: Bus, config: Config, mcpCommand: string[], onChange: () => void) {
    this.bus = bus;
    this.config = config;
    this.mcpCommand = mcpCommand;
    this.onChange = onChange;
    // A Chat answer cut by a restart won't open any more tickets: their reports can complete.
    bus.endChatTurns();
  }

  /** The agent the person talks to: the first planner. */
  agent(): AgentConfig | null {
    const id = this.config.planners[0];
    return this.config.agents.find((a) => a.id === id) ?? null;
  }

  private need(): AgentConfig {
    const agent = this.agent();
    if (!agent) throw new BusError('no hay agente planificador para el chat');
    return agent;
  }

  running(): ChatRun[] {
    return [...this.runs.values()].map((r) => r.run);
  }

  status(conversationId: number): ChatRun | null {
    return this.runs.get(conversationId)?.run ?? null;
  }

  conversations(): (ChatConversation & { running: boolean })[] {
    const agent = this.agent();
    return agent ? this.bus.chatConversations(agent.id).map((c) => ({ ...c, running: this.runs.has(c.id) })) : [];
  }

  /** A conversation, its messages and whether it is answering. */
  view(conversationId: number) {
    return { conversation: this.bus.chatConversation(conversationId), messages: this.bus.chat(conversationId), watches: this.bus.chatWatches(conversationId), running: this.status(conversationId) };
  }

  /** Something reached the Chat from outside (a task the person closed, a form): answer it. */
  poke() {
    this.onChange();
    this.pumpPending();
  }

  /**
   * Answers the conversations with something waiting. Tickets close in the agents' MCP servers,
   * other processes: the server calls this every few seconds so the watches they fire wake it.
   */
  pumpPending() {
    const agent = this.agent();
    if (agent) for (const id of this.bus.chatPending(agent.id)) this.pump(id);
  }

  /** A new conversation, starting with this message. */
  start(body: string, title?: string, via?: string): ChatConversation {
    const c = this.bus.startChat({ agent: this.need().id, body, title, via });
    this.onChange();
    this.pump(c.id);
    return c;
  }

  send(conversationId: number, body: string) {
    this.bus.addChat({ conversationId, author: HUMAN, body: body.trim() });
    this.onChange();
    this.pump(conversationId);
  }

  cancel(conversationId: number) {
    const r = this.runs.get(conversationId);
    if (r) killTree(r.child);
  }

  remove(conversationId: number) {
    this.cancel(conversationId);
    this.bus.removeChat(conversationId);
    this.onChange();
  }

  stop() {
    this.stopped = true;
    for (const r of this.runs.values()) killTree(r.child);
  }

  /** Holding: no new answers start (Foreman is about to restart); what's sent waits. */
  hold = false;

  /** At start: answers again what a restart cut, and whatever was left waiting. */
  resume() {
    const agent = this.agent();
    if (!agent) return;
    this.bus.chatReopenInterrupted(agent.id);
    this.poke();
  }

  private pump(conversationId: number) {
    if (this.runs.has(conversationId) || this.stopped || this.hold) return;
    const agent = this.agent();
    if (!agent) return;
    let unseen: ChatMessage[];
    try {
      unseen = this.bus.chatUnseen(conversationId);
    } catch {
      return;
    }
    // Notes alone (a ticket closed) wait for the next message: only the person or a watch wake it.
    if (!unseen.some(chatWakes)) return;
    this.bus.markChatSeen(conversationId, unseen[unseen.length - 1].id);
    this.run(agent, conversationId, unseen);
  }

  private run(agent: AgentConfig, conversationId: number, unseen: ChatMessage[]) {
    const { defaults, limits } = this.config;
    const session = this.bus.chatSession(conversationId);
    // The tickets it opens for these messages go into the report of the last one.
    const chatMessage = unseen[unseen.length - 1].id;
    const mcp = mcpSetup(this.config, agent, this.mcpCommand, { FOREMAN_AGENT: agent.id, FOREMAN_CHAT_MESSAGE: String(chatMessage) });
    const tool = (name: string) => `mcp__${this.config.mcpName}__${name}`;
    const allowed = [...mcp.tools, ...(defaults.allowedTools ?? []), ...(agent.allowedTools ?? [])];
    const disallowed = [
      ...(defaults.disallowedTools ?? []),
      ...(agent.disallowedTools ?? []),
      tool('complete'), tool('ask_human'), tool('ask_requester'),
      // In a project with machines, only their operators get to them.
      ...(this.config.agents.some((a) => a.machine) ? sshBans() : []),
    ];
    const model = this.bus.agentModel(agent.id);
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--name', `foreman chat ${agent.id} ${conversationId}`,
      '--append-system-prompt', `# Tu rol: ${agent.name} (agente «${agent.id}»)\n\n${agent.prompt}\n${CHAT_PROTOCOL}\n- ${todoRule(this.config)}\n${machinesNote(this.bus)}${brainsNote(this.config)}${this.bus.lessonsNote()}${agent.lan ? lanNote((t) => `mcp__${this.config.mcpName}__${t}`) : ''}`,
      '--mcp-config', mcp.mcpConfig,
      '--strict-mcp-config',
      '--permission-mode', agent.permissionMode ?? defaults.permissionMode ?? 'auto',
      '--permission-prompts', 'none',
      '--max-budget-usd', String(limits.maxBudgetPerRunUsd),
      '--allowedTools', ...allowed,
      '--disallowedTools', ...disallowed,
      ...subagentArgs(this.config, 'chat'),
      '--model', model,
      ...(session ? ['--resume', session] : []),
    ];
    const startedAt = new Date().toISOString();
    const logPath = join(dirname(this.config.db), 'logs', `chat-${agent.id}-${conversationId}-${startedAt.replace(/[:.]/g, '-')}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    const log = createWriteStream(logPath);
    log.write(`# chat · ${agent.id} · conversación ${conversationId} · ${startedAt}\n\n`);

    const child = spawn(this.config.claudeBin, args, {
      cwd: agent.cwd,
      env: { ...process.env, ...runEnv(this.config), FOREMAN_AGENT: agent.id },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own process group, so cancelling takes with it what it left in the background (killTree).
      detached: true,
    });
    const prompt = unseen.map((m) => (m.author === FOREMAN ? `(Aviso del tablero, no es de la persona) ${m.body}` : m.body)).join('\n\n');
    // A claude that exits before reading its prompt must not take the server down with it.
    child.stdin!.on('error', () => {});
    child.stdin!.end(prompt);
    const steps: string[] = [];
    // Paths relative to the repo, as the person thinks of them.
    const root = this.config.root.endsWith('/') ? this.config.root : `${this.config.root}/`;
    this.runs.set(conversationId, { child, run: { conversationId, agent: agent.id, startedAt, steps } });
    this.onChange();

    let out: any = null;
    let sessionId: string | null = null;
    let stderr = '';
    let pending = '';
    const meter = new UsageMeter();
    this.bus.tapMeter(meter, { source: 'chat', agent: agent.id, where: 'Chat', href: `#/chat/c/${conversationId}`, steps: true }, describeTool);
    let cut: string | null = null;
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      meter.feed(event);
      if (event.type === 'result') {
        out = event;
        // Answered: if it doesn't exit, it's waiting on something it left running (see limits.resultGraceSeconds).
        if (!settleTimer) settleTimer = setTimeout(() => ((settled = true), killTree(child)), limits.resultGraceSeconds * 1000);
      }
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      if (event.type === 'rate_limit_event') this.bus.setQuota(event.rate_limit_info);
      for (const part of event.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part.type !== 'tool_use' || steps.length >= MAX_STEPS) continue;
        steps.push((event.parent_tool_use_id ? SUBAGENT_STEP : '') + describeTool(part.name, part.input).replaceAll(root, ''));
        this.onChange();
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
    let settleTimer: NodeJS.Timeout | null = null;
    let settled = false;
    const timeout = setTimeout(() => {
      cut = `La respuesta superó el tiempo máximo (${limits.runTimeoutMinutes} min).`;
      killTree(child);
    }, limits.runTimeoutMinutes * 60_000);

    let finished = false;
    const finish = (code: number | null, spawnError?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (settleTimer) clearTimeout(settleTimer);
      if (settled) killTree(child, 'SIGKILL');
      log.end();
      onLine(pending);
      this.bus.recordUsage({ source: 'chat', agent: agent.id, ref: String(conversationId) }, meter);
      this.runs.delete(conversationId);
      this.bus.endChatTurn(chatMessage);
      const form = this.bus.takeChatForm(chatMessage);
      // Deleted while it answered: nothing to save it in.
      let exists = true;
      try {
        this.bus.chatConversation(conversationId);
      } catch {
        exists = false;
      }
      const ok = !cut && (code === 0 || settled) && out && !out.is_error && typeof out.result === 'string';
      const killed = !spawnError && code === null;
      if (exists && !this.stopped) {
        // A resumed session that fails may be gone: the next message starts afresh. A cut one is
        // fine, its transcript is saved as it goes.
        if (ok || killed || !session) {
          if (sessionId) this.bus.setChatSession(conversationId, sessionId);
        } else this.bus.setChatSession(conversationId, null);
        const error = cut ?? spawnError?.message ?? (killed ? 'Respuesta cancelada.' : runError(out?.result || stderr.trim().slice(-1000) || `código de salida ${code}`));
        this.bus.addChat(
          ok && out.result.trim()
            ? { conversationId, author: agent.id, body: out.result, steps, form }
            : { conversationId, author: agent.id, body: ok ? '(sin respuesta)' : error, steps, error: !ok },
        );
      }
      this.onChange();
      if (exists) this.pump(conversationId);
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  }
}
