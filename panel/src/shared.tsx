import { createPortal } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
// Types, people and small helpers shared by the panel's views.

export type Status = 'backlog' | 'doing' | 'waiting' | 'done';
export type Priority = 'alta' | 'normal' | 'baja';
export type Spec = { why: string; context: string; doneWhen: string[]; limits: string; notes: string };
export type Ticket = {
  id: number;
  title: string;
  body: string;
  spec: Spec | null;
  priority: Priority;
  from: string;
  owner: string;
  status: Status;
  outcome: 'done' | 'failed' | 'cancelled' | null;
  parentId: number | null;
  awaiting: 'children' | 'requester' | 'human' | 'tickets' | 'task' | 'timer' | 'machine' | 'spec' | 'permission' | null;
  /** With awaiting «timer»: when it wakes to check again, and what. */
  wakeAt?: string | null;
  checkBack?: string | null;
  /** Tokens its conversation holds, as of its last run or the one going (src/dispatcher.ts). */
  context?: number | null;
  /** Other open tickets it waits on (wait_for, or «after» when it was opened). */
  waitFor?: number[];
  /** Tickets whose specification it waits for (specs/especificaciones.md). */
  specWait?: number[];
  /** Its specification, once published: what others working in parallel rely on. */
  contract?: { text: string; version: number; at: string; readers: number[] } | null;
  wake: boolean;
  reassigns: number;
  todo: TodoRef | null;
  attachments: Attachment[];
  deploy: DeployInfo | null;
  archivedAt: string | null;
  /** Set on tickets the autopilot opened. */
  schedule: { id: number; due: string; rule: string; preview?: string } | null;
  /** Set on the ticket the bus opens when a deploy fails on its checks or build. */
  fixesDeploy: number | null;
  loopTurn?: number | null;
  fromLoop?: number | null;
  createdAt: string;
  updatedAt: string;
};
export type Message = {
  id: number;
  author: string;
  kind: string;
  body: string;
  options: string[] | null;
  step: Step | null;
  images: Attachment[];
  form?: Form | null;
  answers?: FormAnswers | null;
  /** On a question an operator asks to run a command: the command's id. */
  approval?: number | null;
  createdAt: string;
};
/** A form an agent asks the person to fill in (see src/forms.ts). */
export type FormField = {
  id: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'date' | 'email' | 'url' | 'boolean' | 'select' | 'multiselect';
  help: string;
  required: boolean;
  options: string[];
  default: FormValue | null;
  placeholder: string;
};
export type FormValue = string | number | boolean | string[];
export type Form = { title: string; submit: string; fields: FormField[] };
export type FormAnswers = Record<string, FormValue | null>;
/** An image on a ticket or a message. `source` is the repo path an agent attached it from. */
export type Attachment = { name: string; type: string; size: number; source?: string };
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type Schedule = {
  id: number;
  template: { to: string; title: string; why: string; priority: Priority; images: Attachment[]; preview: string };
  when: { at: string | null; repeat: unknown | null };
  rule: string;
  skipIfOpen: boolean;
  catchUp: 'once' | 'skip';
  status: 'active' | 'paused' | 'finished' | 'deleted';
  pausedBy: string | null;
  createdBy: string;
  nextRunAt: string | null;
  lastTicket: Ticket | null;
  createdAt: string;
  updatedAt: string;
};
export type ScheduleRun = {
  id: number;
  dueAt: string;
  at: string;
  outcome: 'opened' | 'manual' | 'skipped_open' | 'skipped_late' | 'skipped_limit' | 'failed';
  ticketId: number | null;
  note: string | null;
};
/** One occurrence in the Programados calendar: past ones with what happened, the rest to come. */
export type CalendarOccurrence = {
  scheduleId: number;
  at: string;
  /** Local to the project: "YYYY-MM-DD" and "HH:mm". */
  date: string;
  time: string;
  state: 'upcoming' | 'paused' | ScheduleRun['outcome'];
  ticketId: number | null;
  note: string | null;
};
/** A post a plugin publishes (Instagram, TikTok), in Programados beside the schedules (server.ts, publications). */
export type Publication = {
  id: number;
  plugin: 'instagram' | 'tiktok' | 'youtube' | 'x';
  title: string;
  status: 'pending' | 'approved' | 'publishing' | 'published' | 'failed';
  agent: string | null;
  at: string;
  date: string;
  time: string;
  permalink: string | null;
  images: number;
};
export type StepStatus = 'running' | 'done' | 'failed' | 'skipped';
export type Step = { title: string; status: StepStatus; detail: string };
export type DeployTarget = 'hosting' | 'all';
export type DeployInfo = { target: DeployTarget; since: string | null; changes: string[] | null; finishedAt?: string };
export type Deploy = {
  ticketId: number;
  target: DeployTarget;
  status: Status;
  outcome: Ticket['outcome'];
  changes: string[] | null;
  createdAt: string;
  endedAt: string | null;
};
export type DeployPreview = {
  agent: string | null;
  open: number | null;
  since: string | null;
  targets: Record<DeployTarget, string>;
  steps: string[];
  tickets: { id: number; title: string; owner: string; closedAt: string }[];
};
export type Run = {
  id: number;
  agent: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  costUsd: number | null;
  error: string | null;
  digest: RunDigest | null;
};
export type RunDigest = {
  read: string[];
  edited: string[];
  commands: number;
  tests: number;
  searches: number;
  web: number;
  toolErrors: number;
  bus: string[];
  compacted: number;
};
export type RunEvent = { id: number; at: string; kind: 'text' | 'tool' | 'tool_error' | 'info'; summary: string; detail: string | null };
export type Activity = {
  key: string;
  at: string;
  kind: 'ticket' | 'message' | 'run_start' | 'run_end';
  ticketId: number;
  ticketTitle: string;
  actor: string;
  detail: string;
  text: string;
  runId: number | null;
  costUsd: number | null;
  digest: RunDigest | null;
};
/** How an agent decides when there are options (see DecisionMode in the server). */
export type DecisionMode = 'ask' | 'safe' | 'auto';
export type Agent = {
  id: string;
  name: string;
  description: string;
  owns: string[];
  color: string;
  decisions?: DecisionMode;
  /** The model it runs with (Bus.agentModel). */
  model?: string;
  /** It may work on several of its tickets at once (Bus.agentParallel). */
  parallel?: boolean;
  /** False for an operator or the deploy agent, which always go one at a time. */
  canParallel?: boolean;
  /** MCP servers it has besides Foreman's (mcpServers in foreman.json). */
  mcp?: string[];
  /** An operator: the machine it works on. */
  machine?: string | null;
  /** It may read the local network (src/lan.ts): its dot is a network sign. */
  lan?: boolean;
};
export type AgentStats = {
  id: string;
  open: Record<'backlog' | 'doing' | 'waiting', number>;
  doneToday: number;
  runsToday: number;
  costToday: number;
  lastRunAt: string | null;
};
export type RunningRun = { runId: number; ticketId: number; agent: string; startedAt: string };
export type ProjectSummary = { id: string; name: string; waiting: number; tasks?: number; running: number; machines?: number };
export type ReportResult = { summary: string; files: string[]; verified: string; pending: string; checks?: CheckResult[] } | { text: string };
/** A project check Foreman ran before letting a ticket close (src/checks.ts). */
export type CheckResult = { name: string; ok: boolean; ms: number; output: string };
export type ReportTicket = {
  id: number;
  title: string;
  owner: string;
  from: string;
  status: Status;
  outcome: 'done' | 'failed' | 'cancelled' | null;
  parentId: number | null;
  depth: number;
  createdAt: string;
  updatedAt: string;
  runs: number;
  result: ReportResult | null;
};
export type Report = {
  id: number;
  origin: 'chat' | 'ticket';
  title: string;
  request: string;
  status: 'open' | 'ready';
  createdAt: string;
  readyAt: string | null;
  seenAt: string | null;
  tickets: ReportTicket[];
  tasks: HumanTask[];
};
export type TaskStatus = 'open' | 'done' | 'cant' | 'cancelled' | 'dismissed';
export type TaskMessage = { id: number; taskId: number; author: string; kind: 'question' | 'answer' | 'note' | 'system'; body: string; createdAt: string; options?: string[] | null; chosen?: string | null };
export type HumanTask = {
  id: number;
  /** Null for a task the Chat gave. */
  ticketId: number | null;
  ticketTitle: string;
  chatAgent?: string | null;
  agent: string;
  title: string;
  why: string;
  steps: string[];
  commands: { run: string; where: string; expect: string }[];
  doneWhen: string;
  giveBack: string;
  form?: Form | null;
  answers?: FormAnswers | null;
  blocking: boolean;
  status: TaskStatus;
  resolution: string | null;
  asking: boolean;
  createdAt: string;
  resolvedAt: string | null;
  updatedAt: string;
  /** Its ticket closed («closed») or its agent is gone («no-agent»): what you do with it goes to the Chat. */
  orphan?: 'closed' | 'no-agent' | null;
  ticketOwner?: string | null;
  messages?: TaskMessage[];
};
/** A plugin that publishes videos with Chrome (TikTok, YouTube, X), as the state carries it. */
export type VideoPluginState = { on: true; pending: { id: number; title: string }[]; failed: { id: number; title: string; error: string }[]; captcha: { id: number | null; since: string } | null };

/** Something that needs the person now, settled in a click (server.ts, notices): shown under the bar. */
export type NoticeAction = { label: string; primary?: boolean; post?: string; body?: unknown; href?: string; confirm?: string };
export type Notice = { id: string; who: string; color: string | null; text: string; tickets: number[]; since: string; actions: NoticeAction[] };
/** Restarting Foreman: see RestartInfo in server.ts. */
export type RestartInfo = { pending: boolean; waiting: number; supervised: boolean; boot: string };
export type State = {
  restart?: RestartInfo | null;
  project: { id: string; name: string };
  /** Every project the panel serves, this one included. */
  projects: ProjectSummary[];
  /** El Consejo: what waits on the person there. Missing from a server before it. */
  council?: { waiting: number };
  agents: Agent[];
  human: { id: string; name: string; color: string };
  planners: string[];
  /** Who sees first a ticket that would wait for the person: herself, or the first planner. */
  unblocker?: 'human' | 'planner';
  /** The supervisor (supervisor.ts): on or off, its last round and what it did. Missing from a server before it. */
  supervisor?: {
    on: boolean;
    last: { at: string; tidied: number; continued: number; left: number } | null;
    log: { id: number; at: string; ticketId: number; kind: 'release' | 'wake' | 'continue' | 'left' | 'chat'; summary: string }[];
  };
  agentStats: AgentStats[];
  tickets: Ticket[];
  running: RunningRun[];
  usage: { lastHour: number; today: number; freesAt: string | null };
  limits: { maxRunsPerHour: number | null; maxConcurrentRuns: number; scheduleCatchUpHours: number; contextTokens?: number; compactAtTokens?: number | null; freshAtTokens?: number | null };
  /** The most runs at the same time the panel offers. */
  maxConcurrency: number;
  paused: boolean;
  blocked: string | null;
  /** The top bar's buttons a planner set up (src/buttons.ts). */
  buttons?: PanelButton[];
  /** Pages the agents published for the project (src/artifacts.ts), the newest first. */
  artifacts?: Artifact[];
  /** The top bar's links (src/links.ts). */
  links?: BarLink[];
  /** The widgets installed in the top bar (src/widgets.ts), in order. */
  widgets?: Widget[];
  /** Plugins (src/plugins.ts): what waits for the person, and what failed to go out. */
  plugins?: {
    instagram: { on: true; pending: { id: number; title: string; item: string; agent: string | null; ticketId: number | null; slot: string | null; at: string }[]; failed: { id: number; title: string; error: string }[] } | null;
    tiktok?: VideoPluginState | null;
    youtube?: VideoPluginState | null;
    x?: VideoPluginState | null;
  };
  /** Consejeros: agents to talk to in saved conversations, outside the board. */
  advisors?: AdvisorSummary[];
  machines?: MachineView[];
  notices?: Notice[];
  /** Tickets waiting for an answer about another's specification: who they asked. */
  specAsked?: Record<number, number[]>;
  /** Acciones going or waiting for the agents (src/actions.ts). */
  actions?: { running: number; waiting: number };
  /** Fantasmas: studies being prepared, going or writing their report (src/ghosts.ts). */
  ghosts?: { active: number };
  quota: Quota | null;
  quotaRefreshing: boolean;
  today: DaySummary;
  alerts: Alert[];
  questions: Record<number, { text: string; at: string; author: string; messageId: number; images: number }>;
  /** Open tasks for the person. Missing from a server not yet restarted. */
  tasks?: { open: number; asking: number };
  /** Ready reports not opened yet. Missing from a server not yet restarted. */
  reports?: { unseen: number; latest: { id: number; title: string } | null };
  deploy: { agent: string | null; open: number | null; steps: string[] };
  /** How many tickets are in the history. */
  autopilot: { enabled: boolean; timezone: string; active: number; publications?: number };
  /** The loop's planner and status; null without one. Missing from a server not yet restarted. */
  loop?: { agent: string; status: LoopStatus | null } | null;
  /** Spec folders from the project root; empty hides the tab. Missing from a server not yet restarted. */
  specs?: { folders: string[] };
  /** running: how many conversations are answering; unread: how many have answers you haven't read. */
  chat: { agent: string | null; running: number; unread?: number };
  /** The live strip and the Carriles view. Missing from a server not yet restarted. */
  live?: Live;
};
/** A step of a run, as the live strip shows it (Bus.live in src/bus.ts). */
/** A step outside the tickets (the Chat, an advisor, an action, a ghost) has ticketId 0, `where` instead, and `href` to open it. */
export type LiveStep = { id: number; at: string; kind: 'text' | 'tool' | 'tool_error'; summary: string; agent: string; ticketId: number; project?: string; where?: string; href?: string };
export type LiveRun = { id: number; agent: string; ticketId: number; title: string; status: string; startedAt: string; endedAt: string | null };
/** `perMinute[agent]` has `minutes` slots, oldest first; `current` is the step each open run is on, by ticket. */
export type Live = { at: string; minutes: number; steps: LiveStep[]; perMinute: Record<string, number[]>; tokensPerMinute?: number[]; today: number; current: Record<number, LiveStep>; runs: LiveRun[] };
export type ChatConversation = {
  id: number;
  agent: string;
  title: string;
  pinned: boolean;
  unread: boolean;
  createdAt: string;
  updatedAt: string;
  running?: boolean;
  /** How much of the model's context it takes, as of its last answer (src/chat.ts). */
  context?: { tokens: number; window: number; at: string } | null;
  autoCompact?: boolean;
  compactions?: { at: string; trigger: 'manual' | 'auto'; before: number; after: number }[];
};
export type ChatRun = { conversationId: number; agent: string; startedAt: string; steps: string[]; took?: number[] };
/** A file the person attached to a Chat message (src/bus.ts, CHAT_FILES). */
export type ChatFile = { name: string; type: string; size: number };
export type ChatMessage = { id: number; conversationId: number; agent: string; author: string; body: string; steps: string[]; error: boolean; at: string; form?: Form | null; answers?: FormAnswers | null; via?: string | null; files?: ChatFile[] };
export type DaySummary = {
  opened: number;
  closed: number;
  failed: number;
  cancelled: number;
  waitingYou: number;
  runs: Record<string, number>;
  cut: number;
  errors: number;
};
export type Alert = { level: 'warn' | 'info'; text: string; ticketIds: number[]; agent?: string; key?: string };
export type Explanation = { text: string; at: string; messages: number; runs: number };
export type ConversationItem = { at: string; ticketId: number; ticketTitle: string; author: string; kind: string; body: string };
export type QuotaWindow = { utilization: number; resetsAt: string | null; status: string };
export type Quota = { fiveHour: QuotaWindow | null; sevenDay: QuotaWindow | null; at: string };
export type Detail = {
  ticket: Ticket;
  messages: Message[];
  children: Ticket[];
  runs: Run[];
  explanation: Explanation | null;
  explaining: boolean;
  tasks?: HumanTask[];
  specQuestions?: SpecQuestion[];
};
/** A question one ticket asked another about its specification (src/bus.ts). */
export type SpecQuestion = { id: number; fromTicket: number; toTicket: number; agent: string; questions: string; answer: string | null; answeredBy: 'agent' | 'fork' | null; status: 'pending' | 'answered' | 'dropped'; createdAt: string; answeredAt: string | null };
export type View = 'advisor' | 'ghosts' | 'usage' | 'recipes' | 'board' | 'tasks' | 'reports' | 'chat' | 'autopilot' | 'loop' | 'todo' | 'activity' | 'agents' | 'talk' | 'specs' | 'deploy' | 'history' | 'settings';

/** A widget of the top bar (src/widgets.ts): data from its provider, drawn by widgets.tsx. */
export type Widget = {
  id: string;
  provider: string;
  title: string;
  mark: { icon: string; color: string };
  href: string | null;
  value: { n: number; approx: boolean; unit: string } | { text: string } | null;
  lines: string[];
  status: 'ok' | 'stale' | 'error' | 'off';
  readAt: string | null;
};

/** An operator's machine and its SSH session (src/machines.ts). */
export type MachineMode = 'look' | 'ask' | 'free';
export type MachineSessionView = {
  state: 'off' | 'connecting' | 'on' | 'reconnecting' | 'needs-password' | 'unknown-host' | 'error';
  detail: string | null;
  control: 'agent' | 'human';
  busy: { id: number; command: string; startedAt: string } | null;
  tmux: boolean | null;
  hasPassword: boolean;
  hasKey: boolean;
  hostKeys: string[] | null;
  /** The operator needs the keyboard the person has: since when, for which tickets. */
  wanted: { since: string; tickets: number[] } | null;
  /** Who it enters as: the machine's user, or the one ssh would use. */
  user: string | null;
  /** How it gets in, in words. */
  access: string;
  waiting: number;
  /** Locked from the root's Máquinas: nobody connects to it. */
  locked?: boolean;
};
export type MachineView = { id: string; name: string; color: string; host: string; user: string | null; model: string; mode: MachineMode; tmux: boolean; warp?: boolean; autostart: boolean; advisorsLook: boolean; advisorCatalog: AdvisorCatalog; createdAt: string; session: MachineSessionView; shared?: boolean };
/** One of Foreman's machines, as the root and «Asignar» see it (src/machines.ts, MachineConn). */
export type MachineConn = { id: string; name: string; color: string; host: string; user: string | null; tmux: boolean; warp?: boolean; locked?: boolean; createdAt: string; projects?: { id: string; name: string; mode: MachineMode; state: string }[] };
export type AdvisorCatalog = { services: string[]; logs: string[]; containers: string[] };
export type Machine = MachineView & { role: string; readOnly: string[] };
export type MachineCommand = {
  id: number;
  machine: string;
  ticketId: number | null;
  /** Who asked, when it isn't the operator: an advisor's id. */
  actor: string | null;
  kind: 'run' | 'send' | 'read' | 'status' | 'upload' | 'download' | 'query';
  input: Record<string, any>;
  why: string | null;
  status: 'queued' | 'pending' | 'approved' | 'rejected' | 'running' | 'done' | 'failed';
  output: string | null;
  exitCode: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type ChatMode = 'ask' | 'free';
export type AdvisorSummary = { id: string; name: string; color: string; model: string; chatMode: ChatMode; lan?: boolean; running: number; unread: number; proposals: number };
export type Advisor = { id: string; name: string; role: string; color: string; model: string; chatMode: ChatMode; lan?: boolean; createdAt: string };
/** A web page kept from an advisor because it looked like it had instructions for it (src/webguard.ts). */
export type WebBlock = { id: number; advisor: string; conversationId: number; url: string; fragment: string | null; reason: string | null; status: 'blocked' | 'allowed'; createdAt: string };
/** What an advisor proposes to ask the Chat (src/advisors.ts). */
export type Proposal = {
  id: number;
  advisor: string;
  conversationId: number;
  message: string;
  why: string;
  status: 'pending' | 'approved' | 'sent' | 'discarded' | 'failed';
  auto: boolean;
  edited: boolean;
  chatConversationId: number | null;
  chatTitle: string | null;
  error: string | null;
  createdAt: string;
  decidedAt: string | null;
};
export type Conversation = {
  id: number;
  advisor: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  unread: boolean;
  running?: boolean;
  /** How much of the model's context it takes, as of its last answer (as in the Chat). */
  context?: { tokens: number; window: number; at: string } | null;
  autoCompact?: boolean;
  compactions?: { at: string; trigger: 'manual' | 'auto'; before: number; after: number }[];
};
export type AdvisorMessage = { id: number; conversationId: number; author: string; body: string; steps: string[]; error: boolean; at: string };
export type AdvisorRun = { conversationId: number; advisor: string; startedAt: string; steps: string[] };
/** A file an advisor wrote, still there; `inSpecs`: it also shows in the Specs tab. */
export type AdvisorDocument = { path: string; title: string; conversationId: number | null; updatedAt: string; modifiedAt: string; inSpecs: boolean };

export type LoopStatus = 'active' | 'paused' | 'done' | 'stopped';
export type Loop = {
  goal: string;
  doneWhen: string;
  limits: string;
  endsOn: string | null;
  fiveHourPercent: number;
  ticketsPerTurn: number;
  metric?: LoopMetric | null;
  status: LoopStatus;
  reason: string | null;
  pausedBy: 'human' | 'bus' | null;
  wakeAt: string | null;
  since: string;
  createdAt: string;
  updatedAt: string;
};
export type LoopTicket = { id: number; title: string; status: Status; outcome: string | null; owner: string };
export type LoopTurn = {
  id: number;
  ticketId: number;
  openedAt: string;
  decidedAt: string | null;
  decision: 'work' | 'wait' | 'done' | null;
  reason: string | null;
  wakeAt: string | null;
  turn: LoopTicket | null;
  tickets: LoopTicket[];
  fiveHour: number | null;
  sevenDay: number | null;
};
export type LoopData = {
  agent: string | null;
  loop: Loop | null;
  gate: { open: boolean; why: string };
  quota: Quota | null;
  weekPace: number | null;
  measures?: LoopMeasure[];
  turns: LoopTurn[];
};
/** The loop's goal as a number (src/loop.ts). */
export type LoopMetric = { name: string; command: string; target: number; better: 'lower' | 'higher'; unit: string };
export type LoopMeasure = { id: number; at: string; value: number | null; ok: boolean; output: string };

export type SpecFile = { path: string; title: string; size: number; modifiedAt: string };
export type SpecDoc = SpecFile & { content: string };
export type TodoRef = { key: string; section: string };
export type TodoItem = { key: string; text: string; done: boolean; line: number };
export type TodoSection = { title: string; line: number; items: TodoItem[] };
export type TodoLink = { ticketId: number; status: Status; outcome: Ticket['outcome']; owner: string };
export type TodoData = { file: string; sections: TodoSection[]; links: Record<string, TodoLink> };
/** What the new-ticket form starts with, e.g. a TODO.md task. */
export type Draft = { to?: string; title?: string; why?: string; doneWhen?: string; todo?: TodoRef };

/** The board's columns: the ticket's status, plus «blocked» for what can't move until something else does. */
export type Column = Status | 'blocked';
export const COLUMNS: { status: Column; label: string }[] = [
  { status: 'backlog', label: 'Por hacer' },
  { status: 'doing', label: 'En marcha' },
  { status: 'blocked', label: 'Bloqueado' },
  { status: 'waiting', label: 'Te espera' },
  { status: 'done', label: 'Hecho' },
];

/**
 * Where a ticket goes on the board. Blocked: in doing but asleep until its subtickets, the
 * tickets it waits on or its requester answer; or in the backlog and not allowed to start yet.
 * Nothing runs for them, so they don't hold up the tickets running at the same time.
 */
export function columnOf(t: Ticket, running: boolean): Column {
  if (t.status === 'backlog' && (t.waitFor?.length || t.specWait?.length)) return 'blocked';
  // Woken (what it waited on arrived) but not running yet: it's queued, like a new one.
  if (t.status === 'doing' && t.wake && !running) return 'backlog';
  // Asleep until she grants or denies a permission (specs/permisos.md): it's hers, like a question.
  if (t.status === 'doing' && !running && !t.wake && t.awaiting === 'permission') return 'waiting';
  if (t.status === 'doing' && !running && !t.wake && t.awaiting && t.awaiting !== 'human') return 'blocked';
  return t.status;
}
export const STATUS_LABEL: Record<Status, string> = { backlog: 'Por hacer', doing: 'En marcha', waiting: 'Te espera', done: 'Hecho' };
export const KIND_LABEL: Record<string, string> = {
  note: 'nota',
  question: 'pregunta',
  answer: 'respuesta',
  result: 'resultado',
  system: 'sistema',
  step: 'paso',
  instructions: 'instrucciones para ti',
};

/** Who is who, for the chips. Filled from /api/state. */
export const PEOPLE = new Map<string, { name: string; color: string; lan?: boolean }>();

/** An agent (or you), always in the same colour. */
/**
 * In place of the coloured dot, for whoever may read the local network (src/lan.ts): three
 * linked boxes, in its colour (--c).
 */
export function LanSign(props: { class?: string }) {
  return (
    <svg class={`lan-sign ${props.class ?? ''}`} viewBox="0 0 16 16" width="12" height="12" aria-label="red local" role="img">
      <path d="M6 1.5h4v3.5H6zM1.5 11h4v3.5h-4zM10.5 11h4v3.5h-4zM8 5v3M3.5 11V8h9v3" fill="none" stroke="var(--c)" stroke-width="1.5" stroke-linejoin="round" />
    </svg>
  );
}

export function Chip(props: { id: string; label?: string }) {
  const p = PEOPLE.get(props.id) ?? { name: props.id, color: '#888' };
  return (
    <span class={`chip ${props.id === 'human' ? 'human' : ''}`} style={{ '--c': p.color } as any} title={p.lan ? `${props.id} · tiene acceso a la red local` : props.id}>
      {p.lan ? <LanSign /> : <span class="dot" />}
      {props.label ?? p.name}
    </span>
  );
}

/** The project this page is for: the panel lives at /p/<id>/, and plain / is the first project. /new/ is «Nuevo proyecto». */
export const BASE = location.pathname.match(/^\/(p\/[a-z0-9-]+|new)(?=\/|$)/)?.[0] ?? '';

/** A server path for this page's project. */
export const url = (path: string) => BASE + path;

/** A link on the top bar (src/links.ts). */
export type BarLink = { id: string; label: string; url: string; color: string | null; image?: string | null; imageOnly?: boolean; by: string; at: string };

/** A page an agent published for the project (src/artifacts.ts). */
export type Artifact = { id: string; url: string; title: string; description: string; by: string; at: string; updatedAt: string };

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(
    url(path),
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json', 'x-foreman': '1' }, body: JSON.stringify(body) },
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

export function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'ahora';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return `hace ${Math.floor(s / 86400)} d`;
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function duration(from: string, to: string | null): string {
  const s = ((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000;
  return s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

/** First line of Markdown without its marks, for one-line previews. */
export const plain = (md: string) =>
  (md.split('\n').find((l) => l.trim() && !/^\s*(```|\|?\s*-{2,})/.test(l)) ?? '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>|]/g, '')
    .trim()
    .slice(0, 160);

/**
 * Closes the side panel on a click outside it, unless that click opened another ticket
 * (a card, a link to a ticket…), which swaps the panel's content instead.
 */
export function useCloseOnOutsideClick(close: () => void, enabled = true) {
  const latest = useRef(close);
  latest.current = close;
  const on = useRef(enabled);
  on.current = enabled;
  useEffect(() => {
    let startedOutside = false;
    let hash = '';
    let at = [0, 0];
    const down = (e: PointerEvent) => {
      startedOutside = !inPanel(e.target);
      hash = location.hash;
      at = [e.clientX, e.clientY];
    };
    // Bubble phase on document: the clicked element's own handlers have already run.
    const click = (e: MouseEvent) => {
      if (!on.current || !startedOutside || inPanel(e.target)) return; // also a text selection dragged out of the panel
      if (Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 5) return; // a drag, not a click
      if (location.hash !== hash) return; // the click opened another ticket
      if ((e.target as Element).closest?.('a[href*="/t/"]')) return; // a link to a ticket, about to navigate
      latest.current();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('click', click);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('click', click);
    };
  }, []);
}

/** The side panel and the dialogs opened over it. */
const inPanel = (target: EventTarget | null) => !!(target as Element | null)?.closest?.('.detail, .modal, .side-panel, .side-backdrop, .viewer, .actions-panel, .actions-button');

// The bus mark: tickets queued, the first one leaving.
export function Logo() {
  return (
    <svg class="logo" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="currentColor" />
      <rect x="5" y="6" width="9" height="3" rx="1.5" fill="var(--surface)" />
      <rect x="5" y="10.5" width="9" height="3" rx="1.5" fill="var(--surface)" />
      <rect x="5" y="15" width="9" height="3" rx="1.5" fill="var(--surface)" />
      <circle cx="18" cy="7.5" r="1.75" fill="var(--surface)" />
    </svg>
  );
}

/** Bumps on every change the server pushes. */
export function useVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const es = new EventSource(url('/api/events'));
    es.addEventListener('change', () => setVersion((v) => v + 1));
    es.onopen = () => setVersion((v) => v + 1);
    return () => es.close();
  }, []);
  return version;
}

export type Theme = 'auto' | 'light' | 'dark';
export const THEME_LABEL: Record<Theme, string> = { auto: '◐ Auto', light: '☀ Claro', dark: '☾ Oscuro' };

/**
 * Dark, light or the system's, remembered in this browser. Dark is the default since the redesign
 * (specs/panel.md): the choice made with the old panel (foreman-theme) is not carried over.
 */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return (localStorage.getItem('foreman-look') as Theme) || 'dark';
    } catch {
      return 'dark';
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('foreman-look', theme);
    } catch {}
  }, [theme]);
  const next = () => setTheme((t) => (t === 'dark' ? 'light' : t === 'light' ? 'auto' : 'dark'));
  return [theme, next];
}

/** Bumps when the theme changes, for what paints with the theme's colours (canvas). */
export function useThemeVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setV((x) => x + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = matchMedia('(prefers-color-scheme: light)');
    const on = () => setV((x) => x + 1);
    mq.addEventListener('change', on);
    return () => (mo.disconnect(), mq.removeEventListener('change', on));
  }, []);
  return v;
}

/** Configuration panels open at once (one may open another): the page stays locked while any is. */
let lockedBy = 0;

/** Locks the page's scroll while `on`: shared by the config side panels and the settings window. */
export function useScrollLock(on: boolean | undefined) {
  useEffect(() => {
    if (!on) return;
    if (lockedBy++ === 0) document.documentElement.classList.add('panel-locked');
    return () => {
      if (--lockedBy === 0) document.documentElement.classList.remove('panel-locked');
    };
  }, [on]);
}

/**
 * The right half of the screen, full height. Two kinds:
 * - for what was picked in a list (a task, a report): the list stays usable beside it;
 * - `config`: a page over the page. The background dims and stops scrolling, and a click outside
 *   doesn't close it (nothing typed is lost by a stray click): only × or Esc.
 * Every setting of the panel opens in one of these, and each thing in exactly one.
 */
export function SidePanel(props: { title: string; close: () => void; children: preact.ComponentChildren; config?: boolean }) {
  useEffect(() => {
    // The innermost one closes first: Esc goes to the last opened.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('aside.detail')) return;
      const panels = document.querySelectorAll('aside.side-panel');
      if (panels[panels.length - 1] !== ref.current) return;
      // It's this one's: nothing under it (the machines' drawer) closes too.
      e.stopPropagation();
      props.close();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [props.close]);
  useScrollLock(props.config);
  const ref = useRef<HTMLElement>(null);
  // What was picked in a list floats over it and goes with a click outside; settings don't.
  useCloseOnOutsideClick(props.close, !props.config);
  // Straight into the page, wherever it's opened from: inside a window with a transform (Configuración,
  // centred with one) a fixed panel would be drawn within that window and cut by it.
  return createPortal(
    <>
      {props.config && <div class="side-backdrop" aria-hidden="true" />}
      <aside ref={ref} class={`side-panel ${props.config ? 'config' : ''}`} role={props.config ? 'dialog' : undefined} aria-modal={props.config ? true : undefined} aria-label={props.title}>
        <div class="detail-head">
          <h2>{props.title}</h2>
          <button onClick={props.close} aria-label="Cerrar">
            ×
          </button>
        </div>
        {props.children}
      </aside>
    </>,
    document.body,
  );
}

export type ButtonRun = { startedAt: string; finishedAt: string | null; exitCode: number | null; ok: boolean | null; timedOut: boolean; output: string };
export type PanelButton = {
  id: string;
  label: string;
  help: string;
  command: string;
  cwd: string;
  confirm: boolean;
  timeoutSeconds: number;
  status: 'proposed' | 'approved';
  by: string;
  at: string;
  approvedAt: string | null;
  lastRun: ButtonRun | null;
};

/**
 * A menu that drops from a button on the top bar: where to put it, and closing it with a click
 * outside it, Escape, or a change of page. `inside` is the selector of what counts as inside.
 */
export function useDropdown(inside: string, width = 240) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState({ left: 0, top: 0 });
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!(e.target as Element).closest?.(inside)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const away = () => setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    addEventListener('hashchange', away);
    return () => (document.removeEventListener('pointerdown', close), document.removeEventListener('keydown', esc), removeEventListener('hashchange', away));
  }, [open]);
  const toggle = () => {
    const r = button.current!.getBoundingClientRect();
    setAt({ left: Math.max(8, Math.min(r.left, innerWidth - width - 8)), top: r.bottom + 4 });
    setOpen(!open);
  };
  return { open, setOpen, at, button, toggle, style: { left: `${at.left}px`, top: `${at.top}px` } };
}

/** Cloudflare WARP on this computer, for the machines that need it (src/warp.ts). */
export type WarpView = { installed: boolean; service: boolean | null; connected: boolean | null; ours: boolean; users: string[]; canManage: boolean | null; setup: string; error: string | null; checkedAt: string | null };
