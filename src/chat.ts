import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BusError, type Bus, type ChatMessage } from './bus.ts';
import { HUMAN, type AgentConfig, type Config } from './config.ts';
import { describeTool, killTree, mcpSetup, runEnv, runError, todoRule } from './dispatcher.ts';

export type ChatStatus = { agent: string; startedAt: string; steps: string[] } | null;

const CHAT_PROTOCOL = `
## Cómo trabajas aquí: el chat del panel

Ahora no estás en un ticket: la persona te escribe directamente desde Foreman Board y lee tus respuestas allí. Lo que escribas al final de tu turno es tu respuesta. Habla en español, claro y al grano, en Markdown.

- Responde, explica, revisa y haz cambios pequeños si te los pide.
- Para ver cómo va el trabajo, usa list_tickets y get_ticket.
- Si te pide trabajo de otro agente, o algo largo que conviene seguir en el tablero, ábrelo con create_ticket (sin padre: eres planificador) y dile qué tickets has abierto. Esos tickets siguen su curso en el tablero; no te despertarán en este chat.
- Aquí no uses complete, ask_human ni ask_requester: si necesitas una decisión o un dato de la persona, pregúntaselo en tu respuesta y termina el turno.
- Si necesitas varios datos de la persona a la vez, o que elija entre opciones conocidas (fechas, cantidades, una de varias alternativas, los datos para dar de alta algo), añade un formulario a tu respuesta con chat_form: le sale debajo y te llega con las respuestas campo a campo. Para una sola pregunta, pregúntala sin más. Nunca pidas secretos en un formulario.
- Si necesitas que la persona haga algo ella misma (iniciar sesión, ejecutar un comando en su máquina, crear una clave, pagar), ponle una tarea con task_for_human, sin ticket_id: le sale en Mis tareas con los pasos y los comandos exactos. Díselo en tu respuesta. Cuando la cierre (o te pida más información, o no pueda), te llega como un mensaje suyo aquí: si pide información, respóndele con task_reply. Nunca le pidas que te pegue secretos.
- Si te pide un botón en la barra de arriba del panel para hacer algo con un clic (recargar el servidor local, regenerar algo), ponlo con set_button (mira antes list_buttons). Prueba tú el comando antes de proponerlo, y dile que le sale en la barra sin aprobar: lo aprueba ella viendo el comando exacto. Si te dice que un botón falla, list_buttons te da el final de su salida.
- Antes de cualquier cosa irreversible o hacia fuera (deploy, publicar, borrar datos, git push), pregunta. Nunca despliegas.
- Otros agentes trabajan en el mismo repositorio a la vez: toca solo lo que te pidan.
`;

/** How many steps of a reply are kept to show under it. */
const MAX_STEPS = 200;

/**
 * The person's direct chat with the orchestrator. Each message (or several sent while the agent
 * was busy) is one headless Claude Code turn that resumes the chat's session, so the agent keeps
 * the conversation. It runs beside the dispatcher: the person is waiting, so neither the pause
 * nor the concurrency limit hold it.
 */
export class Chat {
  private child: ChildProcess | null = null;
  private current: ChatStatus = null;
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

  status(): ChatStatus {
    return this.current;
  }

  messages(): ChatMessage[] {
    const agent = this.agent();
    return agent ? this.bus.chat(agent.id) : [];
  }

  /** Something reached the Chat from outside it (a task the person closed): answer it. */
  poke() {
    this.onChange();
    this.pump();
  }

  send(body: string) {
    const agent = this.agent();
    if (!agent) throw new BusError('no hay agente planificador para el chat');
    this.bus.addChat({ agent: agent.id, author: HUMAN, body: body.trim() });
    this.onChange();
    this.pump();
  }

  /** Forgets the session: the next message starts a conversation from scratch. */
  reset() {
    const agent = this.agent();
    if (!agent) return;
    this.cancel();
    this.bus.setChatSession(agent.id, null);
    const last = this.bus.chat(agent.id, 1)[0];
    if (last) this.bus.markChatSeen(agent.id, last.id);
    this.bus.addChat({ agent: agent.id, author: 'system', body: 'Conversación nueva' });
    this.onChange();
  }

  /** Deletes the conversations before the current one. */
  clearOld(): number {
    const agent = this.agent();
    if (!agent) return 0;
    const n = this.bus.clearOldChat(agent.id);
    this.onChange();
    return n;
  }

  cancel() {
    if (this.child) killTree(this.child);
  }

  stop() {
    this.stopped = true;
    this.cancel();
  }

  private pump() {
    if (this.child || this.stopped) return;
    const agent = this.agent();
    if (!agent) return;
    const unseen = this.bus.chatUnseen(agent.id);
    if (!unseen.length) return;
    this.bus.markChatSeen(agent.id, unseen[unseen.length - 1].id);
    this.run(agent, unseen);
  }

  private run(agent: AgentConfig, unseen: ChatMessage[]) {
    const { defaults, limits } = this.config;
    const session = this.bus.chatSession(agent.id);
    // The tickets it opens for these messages go into the report of the last one.
    const chatMessage = unseen[unseen.length - 1].id;
    const mcp = mcpSetup(this.config, agent, this.mcpCommand, { FOREMAN_AGENT: agent.id, FOREMAN_CHAT_MESSAGE: String(chatMessage) });
    const tool = (name: string) => `mcp__${this.config.mcpName}__${name}`;
    const allowed = [...mcp.tools, ...(defaults.allowedTools ?? []), ...(agent.allowedTools ?? [])];
    const disallowed = [
      ...(defaults.disallowedTools ?? []),
      ...(agent.disallowedTools ?? []),
      tool('complete'), tool('ask_human'), tool('ask_requester'),
    ];
    const model = this.bus.agentModel(agent.id);
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--name', `foreman chat ${agent.id}`,
      '--append-system-prompt', `# Tu rol: ${agent.name} (agente «${agent.id}»)\n\n${agent.prompt}\n${CHAT_PROTOCOL}\n- ${todoRule(this.config)}\n`,
      '--mcp-config', mcp.mcpConfig,
      '--strict-mcp-config',
      '--permission-mode', agent.permissionMode ?? defaults.permissionMode ?? 'auto',
      '--permission-prompts', 'none',
      '--max-budget-usd', String(limits.maxBudgetPerRunUsd),
      '--allowedTools', ...allowed,
      '--disallowedTools', ...disallowed,
      '--model', model,
      ...(session ? ['--resume', session] : []),
    ];
    // A form left by an answer that never got saved isn't this one's.
    this.bus.takeChatForm(agent.id);
    const startedAt = new Date().toISOString();
    const logPath = join(dirname(this.config.db), 'logs', `chat-${agent.id}-${startedAt.replace(/[:.]/g, '-')}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    const log = createWriteStream(logPath);
    log.write(`# chat · ${agent.id} · ${startedAt}\n\n`);

    const child = spawn(this.config.claudeBin, args, {
      cwd: agent.cwd,
      env: { ...process.env, ...runEnv(this.config), FOREMAN_AGENT: agent.id },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own process group, so cancelling takes with it what it left in the background (killTree).
      detached: true,
    });
    const prompt = unseen.map((m) => m.body).join('\n\n');
    // A claude that exits before reading its prompt must not take the server down with it.
    child.stdin!.on('error', () => {});
    child.stdin!.end(prompt);
    this.child = child;
    const steps: string[] = [];
    // Paths relative to the repo, as the person thinks of them.
    const root = this.config.root.endsWith('/') ? this.config.root : `${this.config.root}/`;
    this.current = { agent: agent.id, startedAt, steps };
    this.onChange();

    let out: any = null;
    let sessionId: string | null = null;
    let stderr = '';
    let pending = '';
    let cut: string | null = null;
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event.type === 'result') {
        out = event;
        // Answered: if it doesn't exit, it's waiting on something it left running (see limits.resultGraceSeconds).
        if (!settleTimer) settleTimer = setTimeout(() => ((settled = true), killTree(child)), limits.resultGraceSeconds * 1000);
      }
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      if (event.type === 'rate_limit_event') this.bus.setQuota(event.rate_limit_info);
      for (const part of event.type === 'assistant' && Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part.type !== 'tool_use' || steps.length >= MAX_STEPS) continue;
        steps.push(describeTool(part.name, part.input).replaceAll(root, ''));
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
      this.child = null;
      this.current = null;
      this.bus.endChatTurn(chatMessage);
      const ok = !cut && (code === 0 || settled) && out && !out.is_error && typeof out.result === 'string';
      // A resumed session that fails may be gone: the next message starts afresh. A cut one is
      // fine, its transcript is saved as it goes.
      const killed = !spawnError && code === null;
      if (ok || killed || !session) {
        if (sessionId) this.bus.setChatSession(agent.id, sessionId);
      } else this.bus.setChatSession(agent.id, null);
      const form = this.bus.takeChatForm(agent.id);
      const error = cut ?? spawnError?.message ?? (killed ? 'Respuesta cancelada.' : runError(out?.result || stderr.trim().slice(-1000) || `código de salida ${code}`));
      if (!this.stopped)
        this.bus.addChat(
          ok && out.result.trim()
            ? { agent: agent.id, author: agent.id, body: out.result, steps, form }
            : { agent: agent.id, author: agent.id, body: ok ? '(sin respuesta)' : error, steps, error: !ok },
        );
      this.onChange();
      this.pump();
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  }
}
