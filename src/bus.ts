import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, closeSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canMessage, HUMAN, type AgentConfig, type Config } from './config.ts';
import {
  addDays, describeWhen, formatLocal, isDate, localDate, nextOccurrence, normalizeWhen, occurrencesBetween, ScheduleError, shortLocalDate, startOfLocalDay, zonedToUtc, type When,
} from './schedule.ts';
import { checkAnswers, formatAnswers, normalizeForm, type Form, type FormAnswers } from './forms.ts';
import { findTodo, markTodoDone, readTodo, type TodoRef } from './todo.ts';
import { BUTTON_LIMITS, normalizeButton, type ButtonRun, type PanelButton } from './buttons.ts';
import { findArtifact, upsertArtifact, type Artifact } from './artifacts.ts';
import { LINK_LIMITS, linkImageType, upsertLink, type BarLink } from './links.ts';
import { Approvals, APPROVALS_SCHEMA } from './plugins.ts';
import {
  budgetBlock, checkMetric, lastNumber, LOOP_DEFAULTS, LOOP_FAILURES_IN_A_ROW, LOOP_MEASURE_FRESH_MS, LOOP_MIN_GAP_MS, LOOP_QUOTA_FRESH_MS, LOOP_STALLED_TURNS, LOOP_WAIT_DEFAULT_MIN, LOOP_WAIT_RANGE_MIN, reached, showValue, weeklyPace,
  type Loop, type LoopGate, type LoopInput, type LoopMeasure, type LoopMetric, type LoopTurn,
} from './loop.ts';
import { checksLine, type CheckResult } from './checks.ts';
import { RecipeStore } from './recipes.ts';
import { UsageStore, type UsageContext, type UsageMeter } from './usage.ts';
import { contextOf } from './context.ts';

export type Status = 'backlog' | 'doing' | 'waiting' | 'done';
export type Outcome = 'done' | 'failed' | 'cancelled';
/** What a `doing` ticket is waiting on while no agent runs it. `waiting` tickets always wait on the human. */
export type Awaiting = 'children' | 'requester' | 'human' | 'tickets' | 'task' | 'timer' | 'machine' | 'spec' | 'permission';

/**
 * A ticket's specification (specs/especificaciones.md): what it will do and how, with what others
 * need to work at the same time. Published with publish_spec; the answers to other tickets'
 * questions are added to it. `readers`: the tickets that relied on it, told when it changes.
 */
export type Contract = { text: string; version: number; at: string; readers: number[] };

/** A question one ticket asked another about its specification (ask_spec). */
export type SpecQuestion = {
  id: number;
  fromTicket: number;
  toTicket: number;
  agent: string;
  questions: string;
  answer: string | null;
  /** Who answered: the agent itself, or a read-only copy of its conversation. */
  answeredBy: 'agent' | 'fork' | null;
  status: 'pending' | 'answered' | 'dropped';
  /** A copy of the conversation tried and couldn't: it's the agent's to answer. */
  forkFailed: boolean;
  createdAt: string;
  answeredAt: string | null;
};
/**
 * How an agent decides when there are options: «ask» asks the person every time; «safe» takes the
 * option it recommends except for anything irreversible or outward (the default, as it always
 * was); «auto» always takes it. What Foreman forbids (git push, deploys nobody confirmed, a
 * project's disallowedTools) stays forbidden in all three.
 */
export type DecisionMode = 'ask' | 'safe' | 'auto';
export const DECISION_MODES: DecisionMode[] = ['ask', 'safe', 'auto'];
/** The models the panel offers for an agent (Claude Code's aliases, always the latest of each). */
export const MODELS = ['opus', 'sonnet', 'haiku'] as const;
export type ModelChoice = (typeof MODELS)[number];
export const DEFAULT_MODEL: ModelChoice = 'opus';
/** «instructions»: what the planner tells the person a stuck ticket needs from her (see passToHuman). */
export type MessageKind = 'note' | 'question' | 'answer' | 'result' | 'system' | 'step' | 'instructions';
export type Priority = 'alta' | 'normal' | 'baja';
export const PRIORITIES: Priority[] = ['alta', 'normal', 'baja'];

/** The standard parts of a ticket besides what (title), for whom (owner) and from whom. See docs/contract.md. */
export type TicketSpec = {
  /** Por qué: the problem or goal behind it. */
  why: string;
  /** Contexto: what already exists (files, functions, data, decisions) to work from. */
  context: string;
  /** Hecho cuando: checkable criteria to call it done. Empty: when what it asks for is done. */
  doneWhen: string[];
  /** Límites: what not to touch or do. */
  limits: string;
  /** Comentarios: anything else. */
  notes: string;
};

export type NewTicket = {
  from: string;
  to: string;
  title: string;
  why: string;
  context?: string;
  doneWhen: string[];
  limits?: string;
  notes?: string;
  priority?: Priority;
  /** The TODO.md item this ticket is for. Closing it as done ticks the item. */
  todo?: TodoRef | null;
  /** Images to go with the ticket, e.g. a screenshot of the problem. */
  images?: Upload[];
  /** Images from the repo an agent sends along, in order: copied when the ticket is opened. */
  repoImages?: string[];
  parentId?: number | null;
  /** Tickets that have to close first: until then the dispatcher leaves it in the backlog. */
  after?: number[];
  /** Tickets whose specification is enough to start (specs/especificaciones.md): it starts once they publish it. */
  needsSpec?: number[];
  /** The Chat message this ticket was opened for: it goes into that message's report. */
  chatMessageId?: number | null;
};

/** The standard close-out: what was done, where, how it was checked and what's left. */
export type Completion = {
  summary: string;
  files?: string[];
  verified?: string;
  pending?: string;
  /**
   * What changes for the product's users (`docsAudience`), or «ninguno». With a `docsAgent`, required
   * to close a root ticket as done (except its own); anything but «ninguno» opens it a ticket.
   */
  docs?: string;
  /** Deploys only: what's new in production with this deploy, in the person's words, one item each. */
  changes?: string[];
  /** What another agent should know next time, or «ninguna». Owed after failed checks or a reopen; welcome on a failure. */
  lesson?: string;
  /** The project's checks Foreman ran before letting it close (checks.ts). */
  checks?: CheckResult[];
};

/** Why a lesson is asked for: see LESSON_CAUSES. «own»: the agent offered one by itself. */
export type LessonCause = 'checks' | 'reopened' | 'failed' | 'own';
export const LESSON_CAUSES: Record<LessonCause, string> = {
  checks: 'en este ticket han fallado las comprobaciones del proyecto antes de cerrarlo',
  reopened: 'la persona reabrió este ticket porque no estaba bien',
  failed: 'lo cierras como fallido',
  own: 'la has propuesto tú',
};
export const LESSON_HOW =
  'Escribe en una o dos frases lo que otro agente de este proyecto tendría que saber para que no le pase lo mismo: general, no la historia de este ticket ' +
  '(«Antes de tocar el esquema, pasa npm run db:check: los tests no lo cubren»). La persona la revisa y, si la aprueba, la leen todos los agentes. ' +
  'Si no hay nada que aprender (un fallo de fuera, algo que no se repetirá), pon «ninguna».';
export const LESSON_MAX = 500;
export type Lesson = { id: number; ticketId: number | null; agent: string; cause: LessonCause; text: string; status: 'proposed' | 'approved' | 'discarded'; createdAt: string; decidedAt: string | null };
const isNoLesson = (s: string) => /^ningun[ao]\.?$/i.test(s.trim());
/** The approved lessons a prompt carries, newest first. */
export const LESSONS_IN_PROMPT = 40;

/** What a deploy publishes. Backend only when the person picks it. */
export type DeployTarget = 'hosting' | 'all';
export const DEPLOY_TARGETS: Record<DeployTarget, string> = {
  hosting: 'Hosting: panel, web pública y widget',
  all: 'Hosting y backend: además, reglas de Firestore y Storage y Functions',
};
/** The steps a deploy reports, in order, so the panel can show what's left. The agent may add others. */
export const DEPLOY_STEPS = ['Preparación', 'Comprobaciones', 'Build', 'Preview', 'Producción', 'Verificación'];
/** The steps whose failure is the code's, not the infrastructure's: a deploy that fails on them opens a ticket to fix it. */
export const DEPLOY_FIX_STEPS = ['Comprobaciones', 'Build'];
export type DeployInfo = {
  target: DeployTarget;
  /** When the previous successful deploy finished; null for the first one. */
  since: string | null;
  /** What's new, filled in when the deploy closes as done. */
  changes: string[] | null;
  /** When it closed as done. */
  finishedAt?: string;
};
/** A deploy in the panel's log. */
export type Deploy = {
  ticketId: number;
  target: DeployTarget;
  status: Status;
  outcome: Outcome | null;
  changes: string[] | null;
  createdAt: string;
  /** When it closed, if it has. */
  endedAt: string | null;
};
export type StepStatus = 'running' | 'done' | 'failed' | 'skipped';
export const STEP_STATUSES: StepStatus[] = ['running', 'done', 'failed', 'skipped'];
/** A step an agent reports while it works, e.g. «Comprobaciones», done. */
export type Step = { title: string; status: StepStatus; detail: string };

/** The agent that keeps the shop-facing documentation; the bus opens it a ticket on every close that changes something shops see. */

/** `docs` says nothing changes for the shops. */
export function isNoDocs(docs: string): boolean {
  return /^(ninguno|ninguna|nada|none)\.?$/i.test(docs.trim());
}

/** An image as it arrives, before it's saved. */
export type Upload = { name: string; type: string; data: Buffer };
/**
 * An image saved with a ticket or a message. `path` is absolute, so agents can open it with Read.
 * `source` is the repo path an agent sent it from: the copy is what was shown, even if that changes.
 */
export type Attachment = { name: string; type: string; size: number; path: string; source?: string };

/** Everything an agent's images can take up on one ticket. */
export const MAX_TICKET_IMAGE_BYTES = 200 * 1024 * 1024;

/** Image types the panel can show and Claude Code's Read can open. No SVG: it can carry scripts. */
export const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** Who sees first a ticket that would wait for the person (see routeToPlanner). */
export type Unblocker = 'human' | 'planner';
export const UNBLOCKERS: Unblocker[] = ['human', 'planner'];
/** Questions and stops the planner can take in a row on one ticket before the next is the person's. */
const ROUTE_LIMIT = 3;
const ROUTED_MARK = 'para que lo resuelva por ti';
/** The title of a planner's ticket that may only explain, never answer: see releaseWaiters. */
const EXPLAIN_TITLE = 'Instrucciones para la persona: #';
/** How the planner writes what a stuck ticket needs from the person (pass_to_human). */
export const INSTRUCTIONS_GUIDE =
  'Escríbelas para alguien que no ha leído el ticket, en Markdown corto y en este orden: ' +
  '**Qué necesito de ti** (una frase: la decisión que tiene que tomar o lo que tiene que hacer), ' +
  '**Para qué** (una o dos frases: qué se desbloquea con ello y por qué no puede decidirlo un agente) y ' +
  '**Cómo** (los pasos, si hay que hacer algo: dónde, qué mirar; y qué responder: si hay opciones o formulario, cuál recomiendas y por qué). ' +
  'Sin historial, sin detalles técnicos que no necesite para responder, sin repetir la pregunta entera.';
export const MAX_IMAGES = 6;
/** The most runs at the same time the panel offers. They share the repo, so more gets risky. */
export const MAX_CONCURRENCY = 3;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** One of the plan's usage windows, as Claude Code reports it. `utilization` goes from 0 to 1. */
export type QuotaWindow = { utilization: number; resetsAt: string | null; status: string };
/** Plan usage: the 5-hour window and the weekly one, and when it was last known. */
export type Quota = { fiveHour: QuotaWindow | null; sevenDay: QuotaWindow | null; at: string };

export type Ticket = {
  id: number;
  title: string;
  /** Free text of tickets created before the standard; empty on new ones. */
  body: string;
  spec: TicketSpec | null;
  priority: Priority;
  todo: TodoRef | null;
  attachments: Attachment[];
  /** Set on deploys started from the panel's Deploy tab: only the person creates them. */
  deploy: DeployInfo | null;
  /** When it left the board for the history. Only closed tickets; reopening brings it back. */
  archivedAt: string | null;
  /** Set on tickets the autopilot opened: which schedule, and the occurrence it is for. */
  schedule: TicketSchedule | null;
  /** Set on the ticket the bus opens when a deploy fails on its checks or build: that deploy's id. */
  fixesDeploy: number | null;
  /** Set on a loop turn: the turn's id. */
  loopTurn: number | null;
  /** Set on the work tickets a loop turn opened: that turn's id. */
  fromLoop: number | null;
  /** Why its next close owes a lesson (see Bus.lessonOwed). */
  lessonDue: LessonCause | null;
  /** Set on tickets a recipe opened: that run's id. */
  recipeRun: number | null;
  from: string;
  owner: string;
  status: Status;
  outcome: Outcome | null;
  parentId: number | null;
  depth: number;
  wake: boolean;
  awaiting: Awaiting | null;
  /**
   * Other tickets (not its subtickets) it is waiting on, still open: one in the backlog doesn't
   * start, one in doing sleeps. When the last of them closes, it is cleared and the ticket goes on.
   */
  waitFor: number[];
  /** Tickets whose specification it waits for (needs_spec): one in the backlog doesn't start until they publish it. */
  specWait: number[];
  /** Its specification, once published. */
  contract: Contract | null;
  /** With awaiting «timer»: when it wakes to check on something again (check_back). */
  wakeAt: string | null;
  /** What it said it would check when it wakes. */
  checkBack: string | null;
  sessionId: string | null;
  /** Tokens its conversation held after its last run (or the one going), for the card's bar; null if unknown or started afresh. */
  context: number | null;
  runsSinceHuman: number;
  reassigns: number;
  lastSeenMessageId: number;
  createdAt: string;
  updatedAt: string;
};

export type Message = {
  id: number;
  ticketId: number;
  author: string;
  kind: MessageKind;
  body: string;
  options: string[] | null;
  /** On `step` messages. */
  step: Step | null;
  /** Images an agent attached, in order. */
  images: Attachment[];
  /** On a question: the form the agent asked the person to fill in. */
  form: Form | null;
  /** On the answer to a form: what the person sent, checked. */
  answers: FormAnswers | null;
  /** On a question that asks to run a command on a machine (an operator in «Pide permiso»): that command's id. */
  approval: number | null;
  createdAt: string;
};

/** `preview` is the schedule's, when it has one. */
export type TicketSchedule = { id: number; due: string; rule: string; preview?: string };

export type ScheduleTemplate = {
  to: string;
  title: string;
  why: string;
  context: string;
  doneWhen: string[];
  limits: string;
  notes: string;
  priority: Priority;
  /** Copies taken when it was programmed: every ticket it opens carries these. */
  images: Attachment[];
  /** Short Markdown that shows what each occurrence is about, for the panel and the ticket. */
  preview: string;
  /** Instead of one ticket, each occurrence runs this recipe (recipes.ts) with these parameters. */
  recipe?: { id: string; params: Record<string, string> } | null;
};
export type ScheduleStatus = 'active' | 'paused' | 'finished' | 'deleted';
export type CatchUp = 'once' | 'skip';
/** A ticket the autopilot opens on a date or on a rule. */
export type Schedule = {
  id: number;
  template: ScheduleTemplate;
  when: When;
  /** The rule in words. */
  rule: string;
  /** The local date «every N» counts from. */
  anchor: string;
  skipIfOpen: boolean;
  catchUp: CatchUp;
  status: ScheduleStatus;
  pausedBy: string | null;
  createdBy: string;
  nextRunAt: string | null;
  lastTicketId: number | null;
  deletedReason: string | null;
  createdAt: string;
  updatedAt: string;
};
export type ScheduleOutcome = 'opened' | 'manual' | 'skipped_open' | 'skipped_late' | 'skipped_limit' | 'failed';
export type ScheduleRun = { id: number; scheduleId: number; dueAt: string; at: string; outcome: ScheduleOutcome; ticketId: number | null; note: string | null };
/**
 * One occurrence in the calendar. Past ones come from the history, with what happened; the ones
 * to come, from the rule. `date` and `time` are local to the project.
 */
export type CalendarOccurrence = {
  scheduleId: number;
  at: string;
  date: string;
  time: string;
  state: 'upcoming' | 'paused' | ScheduleOutcome;
  ticketId: number | null;
  note: string | null;
};
/** What schedule_ticket and update_schedule take, as the agent sends it. */
export type ScheduleInput = {
  to?: string;
  title?: string;
  why?: string;
  context?: string;
  done_when?: string[];
  limits?: string;
  notes?: string;
  priority?: Priority;
  at?: string | null;
  repeat?: unknown;
  starts_on?: string | null;
  ends_on?: string | null;
  skip_if_open?: boolean;
  catch_up?: CatchUp;
  paused?: boolean;
  /** Repo paths, like `images` in create_ticket. Replaces the schedule's images; [] removes them. */
  images?: string[];
  preview?: string | null;
  /** Runs a recipe instead of opening one ticket; null takes it out. */
  recipe?: string | null;
  recipe_params?: Record<string, string>;
};

/** An image from the repo that passed the checks, before it's copied. */
type CheckedImage = { real: string; rel: string; type: string; size: number };

/** The longest `preview` a schedule takes. */
export const MAX_SCHEDULE_PREVIEW = 2000;
/** The longest range the calendar asks for at once: a month view is six weeks. */
const MAX_CALENDAR_DAYS = 62;

/** How late a schedule with catch_up "skip" can still fire: the dispatcher's own slack. */
const SKIP_TOLERANCE_MS = 10 * 60_000;

export type Run = {
  id: number;
  ticketId: number;
  agent: string;
  status: 'running' | 'ok' | 'error' | 'timeout' | 'cancelled';
  startedAt: string;
  endedAt: string | null;
  costUsd: number | null;
  sessionId: string | null;
  result: string | null;
  error: string | null;
  digest: RunDigest | null;
};

/** What a run did, counted while it runs, so the panel can say it in one line. Paths are repo-relative. */
export type RunDigest = {
  read: string[];
  edited: string[];
  commands: number;
  tests: number;
  searches: number;
  web: number;
  toolErrors: number;
  /** What it did on the bus, in words: «abrió un ticket para frontend», «lo cerró»… */
  bus: string[];
  compacted: number;
};

/** A plain-language summary of a ticket, written on request, and how much of the ticket it had seen. */
export type Explanation = { text: string; at: string; messages: number; runs: number };

/** Something in the bus that looks wrong and is worth a look. */
/** `key`: the same while it says the same about the same tickets (counts and days may move); «Descartar» hides it by that. */
export type Alert = { level: 'warn' | 'info'; text: string; ticketIds: number[]; agent?: string; key?: string };

/** Today, in numbers. */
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

/** A message between two parties, or a ticket one opened for the other, in a conversation view. */
export type ConversationItem = {
  at: string;
  ticketId: number;
  ticketTitle: string;
  author: string;
  kind: string;
  body: string;
};

/** One step of a run, as the agent does it: text it writes, a tool it calls, a tool that fails. */
export type RunEvent = {
  id: number;
  runId: number;
  at: string;
  kind: 'text' | 'tool' | 'tool_error' | 'info';
  summary: string;
  detail: string | null;
};

/** A step of a run as the live strip shows it: who, on which ticket, what. */
export type LiveStep = { id: number; at: string; kind: 'text' | 'tool' | 'tool_error'; summary: string; agent: string; ticketId: number; where?: string; href?: string };
/** A run on the Carriles view. */
export type LiveRun = { id: number; agent: string; ticketId: number; title: string; status: string; startedAt: string; endedAt: string | null };
/** The crew's pulse (Bus.live). `perMinute[agent]` has `minutes` slots, oldest first. `current` is keyed by ticket. */
export type Live = { at: string; minutes: number; steps: LiveStep[]; perMinute: Record<string, number[]>; tokensPerMinute: number[]; today: number; current: Record<number, LiveStep>; runs: LiveRun[] };
/**
 * Who a pulse comes from, for work outside the tickets (the Chat, an advisor, an action, a ghost):
 * `agent` for its colour and name, `where` to show instead of a ticket, `href` to open it.
 */
export type PulseFrom = { source: string; agent: string; where: string; href?: string | null; steps: boolean };

/** A line of the activity timeline. */
export type Activity = {
  /** Unique within the timeline; with `at`, the cursor for the next page. */
  key: string;
  at: string;
  kind: 'ticket' | 'message' | 'run_start' | 'run_end';
  ticketId: number;
  ticketTitle: string;
  actor: string;
  /** Message kind, run status… */
  detail: string;
  text: string;
  runId: number | null;
  costUsd: number | null;
  /** On run_end: what the run did. */
  digest: RunDigest | null;
};

export type AgentStats = {
  id: string;
  open: Record<'backlog' | 'doing' | 'waiting', number>;
  doneToday: number;
  runsToday: number;
  costToday: number;
  lastRunAt: string | null;
};

/**
 * A message in the person's direct chat with an agent, outside the tickets. `author` is the
 * person, the agent, or 'system' for markers such as «conversación nueva».
 */
/**
 * A task for the person (Mis tareas): something only they can do (log in, pay, run something on
 * their machine, check something physical), with a clear spec. Not a decision: those are ask_human.
 * «blocking» ones put the agent's ticket to sleep until the person closes them.
 */
/** cancelled: the agent took it back; dismissed: the person discarded it. */
export type TaskStatus = 'open' | 'done' | 'cant' | 'cancelled' | 'dismissed';
export type TaskCommand = { run: string; where: string; expect: string };
export type TaskSpec = {
  why: string;
  steps: string[];
  commands: TaskCommand[];
  /** How the person knows it's done. */
  doneWhen: string;
  /** What they have to send back when they close it (e.g. «pega la salida»); empty: nothing. */
  giveBack: string;
  /** Fields to fill in to close it as done; null: none. */
  form: Form | null;
};
export type HumanTask = TaskSpec & {
  id: number;
  /** The ticket it came from; null for one the Chat gave. */
  ticketId: number | null;
  ticketTitle: string;
  /** Set on tasks from the Chat: its agent, who gets the answer as a message. */
  chatAgent: string | null;
  /** On tasks from the Chat: the message it was given for, whose conversation gets the answer. */
  chatMessageId: number | null;
  agent: string;
  title: string;
  blocking: boolean;
  status: TaskStatus;
  /** The person's note on done, their reason on «no puedo», the agent's on cancel. */
  resolution: string | null;
  /** The person asked something and the agent hasn't answered yet. */
  asking: boolean;
  /** What they filled in the task's form when they closed it. */
  answers: FormAnswers | null;
  createdAt: string;
  resolvedAt: string | null;
  updatedAt: string;
  /**
   * A task of a ticket that can't hear about it any more: the ticket closed («closed») or its agent
   * is gone from the config («no-agent»). What the person does with it goes to the Chat instead.
   */
  orphan: 'closed' | 'no-agent' | null;
  /** Its ticket's owner, for the panel («su agente ya no existe»). */
  ticketOwner: string | null;
};
export type TaskMessage = {
  id: number;
  taskId: number;
  author: string;
  kind: 'question' | 'answer' | 'note' | 'system';
  body: string;
  createdAt: string;
  /** An agent's reply that asks the person to choose: they show as buttons. */
  options: string[] | null;
  /** The one the person chose, once she has. */
  chosen: string | null;
};
/** What an agent sends to create a task. */
export type NewTask = {
  agent: string;
  ticketId: number;
  title: string;
  why: string;
  steps: unknown;
  commands?: unknown;
  doneWhen: string;
  giveBack?: string;
  form?: unknown;
  blocking?: boolean;
};

/**
 * A report: what the agents did for one request of the person, once all of it has closed. Either
 * what the Chat opened for one message (origin «chat»), or a ticket the person opened that was
 * split into subtickets (origin «ticket»). Its content is read live from the tickets.
 */
export type ReportStatus = 'open' | 'ready';
export type ReportResult = { summary: string; files: string[]; verified: string; pending: string; checks?: CheckResult[] } | { text: string };
export type ReportTicket = {
  id: number;
  title: string;
  owner: string;
  from: string;
  status: Status;
  outcome: Outcome | null;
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
  status: ReportStatus;
  createdAt: string;
  readyAt: string | null;
  seenAt: string | null;
  tickets: ReportTicket[];
  /** Open tasks for the person from those tickets. */
  tasks: HumanTask[];
};

/** A conversation with the Chat: its own Claude session, its own messages. */
export type ChatConversation = {
  id: number;
  agent: string;
  title: string;
  pinned: boolean;
  /** It has answers the person hasn't read. */
  unread: boolean;
  /** How much of the model's context the conversation takes, as of its last answer; null before the first. */
  context: { tokens: number; window: number; at: string } | null;
  /** Compacts by itself at the project's threshold (limits.compactAtTokens); off: only by hand, or at the model's limit. */
  autoCompact: boolean;
  /** Each time it was compacted: by hand or by itself, and tokens before and after (the latest 50). */
  compactions: ChatCompaction[];
  createdAt: string;
  updatedAt: string;
};

export type ChatCompaction = { at: string; trigger: 'manual' | 'auto'; before: number; after: number };

export type ChatMessage = {
  id: number;
  conversationId: number;
  agent: string;
  author: string;
  body: string;
  steps: string[];
  error: boolean;
  at: string;
  /** A form the agent put on its answer (chat_form), and what the person sent on it. */
  form: Form | null;
  answers: FormAnswers | null;
  /** Sent by an advisor (its id), with the person's permission. */
  via: string | null;
  /** Files the person attached (chat-files/, next to the database). */
  files: ChatFile[];
};

/** A file attached to a Chat message: its own name for display, and where it is kept. */
export type ChatFile = { name: string; type: string; size: number; path: string };
/** What the person can attach to one Chat message. Any kind: the agent opens them with Read. */
export const CHAT_FILES = { perMessage: 10, bytes: 25 * 1024 * 1024, total: 50 * 1024 * 1024 };

export class BusError extends Error {}

/** Who writes what the supervisor does in a ticket (supervisor.ts). */
export const SUPERVISOR = 'supervisor';
/** How many times the supervisor sends one ticket on, at most: past that, the person sees it. */
export const SUPERVISOR_MAX_CONTINUES = 2;
/** What the supervisor did: let go of a ticket waiting on closed ones, woke one nobody would, sent one on, or left it to the person. */
export type SupervisorAction = { id: number; at: string; ticketId: number; kind: 'release' | 'wake' | 'continue' | 'left' | 'chat'; summary: string; ref: number | null };
/** A ticket waiting on the person that may only need «seguir»: what Haiku reads to decide. */
export type SupervisorCandidate = { ticket: Ticket; ask: Message; question: Message | null; lastResult: string | null };

/** The author of Foreman's own notes in the Chat (a ticket closed, a watch fired). */
export const FOREMAN = 'foreman';

/** A Chat message that gets the agent going: the person's, a watch it asked for, or the Council (council.ts). */
/** Foreman's lines that wake the Chat: a watch fired, the Council, a permission, the last open ticket closed. */
export const CHAT_WAKING_VIAS = ['watch', 'council', 'permission', 'closed'] as const;
export function chatWakes(m: { author: string; via: string | null }): boolean {
  return m.author === HUMAN || (m.author === FOREMAN && !!m.via && (CHAT_WAKING_VIAS as readonly string[]).includes(m.via));
}

/** A watch the Chat put on tickets (watch_tickets). */
export type ChatWatch = { id: number; conversationId: number; tickets: number[]; mode: 'all' | 'any'; instruction: string; status: 'open' | 'fired' | 'cancelled'; createdAt: string; firedAt: string | null };
const toWatch = (r: Record<string, any>): ChatWatch => ({
  id: Number(r.id), conversationId: Number(r.conversation_id), tickets: JSON.parse(String(r.tickets)), mode: r.mode === 'any' ? 'any' : 'all',
  instruction: String(r.instruction), status: r.status, createdAt: String(r.created_at), firedAt: r.fired_at ? String(r.fired_at) : null,
});
/** How many watches a conversation can have open at once, and how many tickets one watches. */
const MAX_WATCHES = 10;
const MAX_WATCHED = 20;

/** The columns of human_tasks, for creating it and for rebuilding it (see migrateTasks). */
const TASK_COLUMNS = `
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER REFERENCES tickets(id),
  chat_agent TEXT,
  chat_message_id INTEGER,
  agent TEXT NOT NULL,
  title TEXT NOT NULL,
  spec TEXT NOT NULL,
  blocking INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',
  resolution TEXT,
  asking INTEGER NOT NULL DEFAULT 0,
  answers TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  updated_at TEXT NOT NULL
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  from_agent TEXT NOT NULL,
  owner TEXT NOT NULL,
  status TEXT NOT NULL,
  outcome TEXT,
  parent_id INTEGER REFERENCES tickets(id),
  depth INTEGER NOT NULL DEFAULT 0,
  wake INTEGER NOT NULL DEFAULT 0,
  awaiting TEXT,
  session_id TEXT,
  runs_since_human INTEGER NOT NULL DEFAULT 0,
  reassigns INTEGER NOT NULL DEFAULT 0,
  spec TEXT,
  todo TEXT,
  attachments TEXT,
  explanation TEXT,
  deploy TEXT,
  archived_at TEXT,
  schedule TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  last_seen_message_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  author TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  options TEXT,
  meta TEXT,
  attachments TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_ticket ON messages(ticket_id, id);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  agent TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  cost_usd REAL,
  session_id TEXT,
  result TEXT,
  error TEXT,
  digest TEXT
);
CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS run_events_run ON run_events(run_id, id);
CREATE INDEX IF NOT EXISTS tickets_created ON tickets(created_at);
CREATE INDEX IF NOT EXISTS messages_created ON messages(created_at);
CREATE INDEX IF NOT EXISTS runs_started ON runs(started_at);
CREATE INDEX IF NOT EXISTS runs_ended ON runs(ended_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  steps TEXT,
  error INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_agent ON chat(agent, id);
CREATE TABLE IF NOT EXISTS chat_conversations (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  title TEXT NOT NULL,
  session_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  -- The last of the person's messages given to the agent, and the last the person has read.
  seen_id INTEGER NOT NULL DEFAULT 0,
  read_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_conversations_agent ON chat_conversations(agent, updated_at);
-- What the Chat asked to hear about (watch_tickets): when these tickets close (all, or any), Foreman
-- wakes it in its conversation with what it said it would do then.
CREATE TABLE IF NOT EXISTS chat_watches (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  tickets TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'all',
  instruction TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  fired_at TEXT
);
CREATE INDEX IF NOT EXISTS chat_watches_conversation ON chat_watches(conversation_id, status);
CREATE TABLE IF NOT EXISTS advisor_documents (
  advisor TEXT NOT NULL,
  path TEXT NOT NULL,
  conversation_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (advisor, path)
);
CREATE TABLE IF NOT EXISTS advisors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  color TEXT NOT NULL,
  model TEXT NOT NULL,
  -- Asking the Chat for things: 'ask' (each one with the person's permission) or 'free'.
  chat_mode TEXT NOT NULL DEFAULT 'ask',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS advisor_conversations (
  id INTEGER PRIMARY KEY,
  advisor TEXT NOT NULL,
  title TEXT NOT NULL,
  session_id TEXT,
  seen_id INTEGER NOT NULL DEFAULT 0,
  read_id INTEGER NOT NULL DEFAULT 0,
  -- The machines it has looked at (JSON list of names): from then on, no web (webguard.ts).
  tainted TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS advisor_conversations_advisor ON advisor_conversations(advisor, updated_at);
CREATE TABLE IF NOT EXISTS advisor_messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES advisor_conversations(id),
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  steps TEXT,
  error INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS advisor_messages_conversation ON advisor_messages(conversation_id, id);
-- What an advisor proposes to ask the Chat (advisors.ts): pending until the person decides,
-- or approved by its permanent permission; sent opens a Chat conversation.
CREATE TABLE IF NOT EXISTS advisor_proposals (
  id INTEGER PRIMARY KEY,
  advisor TEXT NOT NULL,
  conversation_id INTEGER NOT NULL,
  message TEXT NOT NULL,
  why TEXT NOT NULL,
  status TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0,
  -- The person changed the message before sending it.
  edited INTEGER NOT NULL DEFAULT 0,
  chat_conversation_id INTEGER,
  error TEXT,
  told INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS advisor_proposals_conversation ON advisor_proposals(conversation_id, id);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY,
  template TEXT NOT NULL,
  rule TEXT NOT NULL,
  anchor TEXT NOT NULL,
  skip_if_open INTEGER NOT NULL DEFAULT 1,
  catch_up TEXT NOT NULL DEFAULT 'once',
  status TEXT NOT NULL,
  paused_by TEXT,
  created_by TEXT NOT NULL,
  next_run_at TEXT,
  last_ticket_id INTEGER,
  deleted_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_runs (
  id INTEGER PRIMARY KEY,
  schedule_id INTEGER NOT NULL REFERENCES schedules(id),
  due_at TEXT NOT NULL,
  at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  ticket_id INTEGER,
  note TEXT
);
CREATE INDEX IF NOT EXISTS schedule_runs_schedule ON schedule_runs(schedule_id, id);
CREATE TABLE IF NOT EXISTS human_tasks (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER REFERENCES tickets(id),
  chat_agent TEXT,
  chat_message_id INTEGER,
  agent TEXT NOT NULL,
  title TEXT NOT NULL,
  spec TEXT NOT NULL,
  blocking INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',
  resolution TEXT,
  asking INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS human_tasks_ticket ON human_tasks(ticket_id);
CREATE TABLE IF NOT EXISTS task_messages (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES human_tasks(id),
  author TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  options TEXT,
  chosen TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_messages_task ON task_messages(task_id, id);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  origin TEXT NOT NULL,
  chat_message_id INTEGER,
  title TEXT NOT NULL,
  request TEXT NOT NULL,
  roots TEXT NOT NULL DEFAULT '[]',
  intake_done INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  ready_at TEXT,
  seen_at TEXT
);
CREATE INDEX IF NOT EXISTS reports_chat ON reports(chat_message_id);
CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  host TEXT NOT NULL,
  user TEXT,
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'ask',
  tmux INTEGER NOT NULL DEFAULT 1,
  read_only TEXT NOT NULL DEFAULT '[]',
  autostart INTEGER NOT NULL DEFAULT 1,
  -- The advisors may run read-only queries on it (apart from the operator's console).
  advisors_look INTEGER NOT NULL DEFAULT 0,
  -- What the advisors may look at besides the general state: {services, logs, containers}.
  advisor_catalog TEXT,
  -- How Foreman gets in (machines.ts, AuthMethod), and the person's key for «own».
  auth_method TEXT,
  auth_key TEXT,
  created_at TEXT NOT NULL
);
-- The actions the person launched from the panel (actions.ts): its log, newest first.
CREATE TABLE IF NOT EXISTS action_runs (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  inputs TEXT,
  status TEXT NOT NULL,
  result TEXT,
  error TEXT,
  steps TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
-- Web pages checked for instructions aimed at an agent (webguard.ts), by their text's hash.
CREATE TABLE IF NOT EXISTS web_checks (
  hash TEXT PRIMARY KEY,
  verdict TEXT NOT NULL,
  fragment TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
-- Pages kept from an advisor because they looked like instructions for it; the person may let one through.
CREATE TABLE IF NOT EXISTS web_blocks (
  id INTEGER PRIMARY KEY,
  advisor TEXT NOT NULL,
  conversation_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  fragment TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'blocked',
  told INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS web_blocks_conversation ON web_blocks(conversation_id, id);
CREATE TABLE IF NOT EXISTS machine_commands (
  id INTEGER PRIMARY KEY,
  machine TEXT NOT NULL,
  ticket_id INTEGER,
  -- Who asked, when it isn't the operator: an advisor's id.
  actor TEXT,
  kind TEXT NOT NULL,
  input TEXT NOT NULL,
  why TEXT,
  status TEXT NOT NULL,
  output TEXT,
  exit_code INTEGER,
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS machine_commands_status ON machine_commands(status, id);
CREATE INDEX IF NOT EXISTS machine_commands_machine ON machine_commands(machine, id);
CREATE TABLE IF NOT EXISTS loop_turns (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER,
  opened_at TEXT NOT NULL,
  decided_at TEXT,
  decision TEXT,
  reason TEXT,
  wake_at TEXT,
  tickets TEXT NOT NULL DEFAULT '[]',
  five_hour INTEGER,
  seven_day INTEGER
);
-- Lessons (specs/lecciones.md): what an agent learnt when something went wrong, proposed to the
-- person; the approved ones go into every prompt of the project.
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER,
  agent TEXT NOT NULL,
  cause TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS lessons_status ON lessons(status, id);
-- Recipes (specs/recetas.md): chains of tickets with parameters, the project's own.
CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recipe_runs (
  id INTEGER PRIMARY KEY,
  recipe_id TEXT NOT NULL,
  name TEXT NOT NULL,
  params TEXT NOT NULL,
  tickets TEXT NOT NULL,
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL
);
-- The loop's metric (specs/loop.md, Objetivo medible): each time Foreman measured it.
CREATE TABLE IF NOT EXISTS loop_measures (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  value REAL,
  ok INTEGER NOT NULL,
  output TEXT
);
-- The pulse of everything that calls Claude (Bus.tapMeter): a step outside the tickets (theirs are
-- in run_events), or the new tokens of a message. Kept two days: it's for the live strip.
CREATE TABLE IF NOT EXISTS pulse (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  agent TEXT NOT NULL,
  place TEXT,
  href TEXT,
  summary TEXT,
  tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pulse_at ON pulse(at);
-- Fantasmas (specs/fantasmas.md, ghosts.ts): a study, each of its ghosts, and each step of one.
CREATE TABLE IF NOT EXISTS ghost_studies (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  pitch TEXT,
  summary TEXT,
  env TEXT,
  types TEXT,
  parallel INTEGER NOT NULL DEFAULT 4,
  headline TEXT,
  report TEXT,
  findings TEXT,
  actions TEXT,
  metrics TEXT,
  parent_id INTEGER,
  steps TEXT,
  readiness TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS ghost_runs (
  id INTEGER PRIMARY KEY,
  study_id INTEGER NOT NULL,
  type_idx INTEGER NOT NULL,
  type_name TEXT NOT NULL,
  n INTEGER NOT NULL,
  persona TEXT NOT NULL,
  status TEXT NOT NULL,
  entry_url TEXT,
  verdict TEXT,
  review TEXT,
  error TEXT,
  actions INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS ghost_runs_study ON ghost_runs(study_id, id);
CREATE TABLE IF NOT EXISTS ghost_profiles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  limitations TEXT NOT NULL DEFAULT '[]',
  limits TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT 'desktop',
  network TEXT NOT NULL DEFAULT 'normal',
  patience INTEGER NOT NULL DEFAULT 30,
  language TEXT NOT NULL DEFAULT 'es-ES',
  model TEXT NOT NULL DEFAULT 'haiku',
  goals TEXT NOT NULL DEFAULT '[]',
  people TEXT NOT NULL DEFAULT '[]',
  proposed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ghost_steps (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL,
  n INTEGER NOT NULL,
  kind TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  url TEXT,
  title TEXT,
  shot TEXT,
  tech TEXT,
  note_kind TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ghost_steps_run ON ghost_steps(run_id, n);
-- The supervisor (specs/supervisor.md, supervisor.ts): what it did, and what it left to the person.
CREATE TABLE IF NOT EXISTS supervisor_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  ticket_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  ref INTEGER
);
CREATE INDEX IF NOT EXISTS supervisor_log_ticket ON supervisor_log(ticket_id, kind);

-- Permissions (specs/permisos.md, permissions.ts): what an agent or the Chat asks the person to
-- allow expressly. Only the person decides, with the buttons of the panel's notice.
CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  payload TEXT,
  agent TEXT,
  ticket_id INTEGER,
  chat_message_id INTEGER,
  status TEXT NOT NULL,
  note TEXT,
  result TEXT,
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS permissions_status ON permissions(status);
CREATE INDEX IF NOT EXISTS permissions_ticket ON permissions(ticket_id, status);
`;

const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);

function toTicket(r: Record<string, any>): Ticket {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    spec: r.spec ? JSON.parse(r.spec) : null,
    priority: r.priority ?? 'normal',
    todo: r.todo ? JSON.parse(r.todo) : null,
    attachments: r.attachments ? JSON.parse(r.attachments) : [],
    deploy: r.deploy ? JSON.parse(r.deploy) : null,
    archivedAt: r.archived_at ?? null,
    schedule: r.schedule ? JSON.parse(r.schedule) : null,
    fixesDeploy: r.fixes_deploy == null ? null : Number(r.fixes_deploy),
    loopTurn: r.loop_turn == null ? null : Number(r.loop_turn),
    fromLoop: r.from_loop == null ? null : Number(r.from_loop),
    lessonDue: r.lesson_due ?? null,
    recipeRun: r.recipe_run == null ? null : Number(r.recipe_run),
    from: r.from_agent,
    owner: r.owner,
    status: r.status,
    outcome: r.outcome,
    parentId: r.parent_id,
    depth: r.depth,
    wake: !!r.wake,
    awaiting: r.awaiting,
    waitFor: r.wait_for ? JSON.parse(r.wait_for) : [],
    specWait: r.spec_wait ? JSON.parse(r.spec_wait) : [],
    contract: r.contract ? JSON.parse(r.contract) : null,
    wakeAt: r.wake_at ?? null,
    checkBack: r.check_back ?? null,
    sessionId: r.session_id,
    context: r.context_tokens == null ? null : Number(r.context_tokens),
    runsSinceHuman: r.runs_since_human,
    reassigns: r.reassigns,
    lastSeenMessageId: r.last_seen_message_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** An alert's identity: its words without their numbers, its tickets and its agent. */
function alertKey(a: Alert): string {
  return createHash('sha256').update(`${a.text.replace(/\d+/g, '#')}|${[...a.ticketIds].sort((x, y) => x - y).join(',')}|${a.agent ?? ''}`).digest('hex').slice(0, 16);
}

function toTask(r: Record<string, any>): HumanTask {
  return {
    id: Number(r.id),
    ticketId: r.ticket_id == null ? null : Number(r.ticket_id),
    ticketTitle: r.ticket_title ?? '',
    chatAgent: r.chat_agent ?? null,
    chatMessageId: r.chat_message_id == null ? null : Number(r.chat_message_id),
    agent: r.agent,
    title: r.title,
    // Tasks from before forms have none in their spec.
    ...({ form: null, ...JSON.parse(r.spec) } as TaskSpec),
    blocking: !!r.blocking,
    status: r.status,
    resolution: r.resolution ?? null,
    asking: !!r.asking,
    answers: r.answers ? JSON.parse(r.answers) : null,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? null,
    updatedAt: r.updated_at,
    // Bus.withOrphan fills it in: it needs the config.
    orphan: r.ticket_status === 'done' ? 'closed' : null,
    ticketOwner: r.ticket_owner ?? null,
  };
}

const TASK_LIMITS = { steps: 30, commands: 20, openPerTicket: 5 };

/** Checks what an agent sends: a task the person can do without asking anything first. */
function normalizeTask(input: NewTask): { title: string; spec: TaskSpec } {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const title = text(input.title);
  if (!title) throw new BusError('falta «title»: qué tiene que hacer la persona, en una línea');
  const why = text(input.why);
  if (!why) throw new BusError('falta «why»: por qué hace falta y para qué la necesitas');
  if (!Array.isArray(input.steps)) throw new BusError('falta «steps»: los pasos, en orden, uno por elemento');
  const steps = input.steps.map(text).filter(Boolean);
  if (!steps.length) throw new BusError('falta «steps»: los pasos, en orden, uno por elemento');
  if (steps.length > TASK_LIMITS.steps) throw new BusError(`como mucho ${TASK_LIMITS.steps} pasos: si es más, divídela en varias tareas`);
  if (input.commands != null && !Array.isArray(input.commands)) throw new BusError('«commands» tiene que ser una lista');
  const commands = ((input.commands as unknown[] | undefined) ?? []).map((c, i) => {
    const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const run = typeof o.run === 'string' ? o.run.replace(/\s+$/, '') : '';
    if (!run.trim()) throw new BusError(`commands[${i}]: falta «run», el comando exacto`);
    return { run, where: text(o.where), expect: text(o.expect) };
  });
  if (commands.length > TASK_LIMITS.commands) throw new BusError(`como mucho ${TASK_LIMITS.commands} comandos`);
  const doneWhen = text(input.doneWhen);
  if (!doneWhen) throw new BusError('falta «done_when»: cómo sabe la persona que ya está hecha');
  const form = input.form == null ? null : normalizeForm(input.form);
  return { title, spec: { why, steps, commands, doneWhen, giveBack: text(input.giveBack), form } };
}

/** The error of a run cut by a Foreman restart, which its ticket resumes. */
const INTERRUPTED = 'interrumpida por un reinicio de Foreman';

/** A Chat conversation's title from its first message: its first line, short. */
function chatTitle(body: string): string {
  const line = body.trim().split('\n')[0].replace(/^#+\s*/, '').trim() || 'Conversación';
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

function toChatConversation(r: Record<string, any>): ChatConversation {
  return {
    id: Number(r.id),
    agent: String(r.agent),
    title: String(r.title),
    pinned: !!r.pinned,
    unread: !!r.unread,
    context: r.context_tokens != null ? { tokens: Number(r.context_tokens), window: Number(r.context_window ?? 200_000), at: String(r.context_at ?? r.updated_at) } : null,
    autoCompact: r.auto_compact == null ? true : !!r.auto_compact,
    compactions: r.compactions ? JSON.parse(String(r.compactions)) : [],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** What the person attaches to a Chat message: how many, and how big. */
function checkChatFiles(files: Upload[]) {
  if (files.length > CHAT_FILES.perMessage) throw new BusError(`como mucho ${CHAT_FILES.perMessage} adjuntos por mensaje`);
  const mb = (n: number) => `${n / 1024 / 1024} MB`;
  for (const f of files) {
    if (!f.data.length) throw new BusError(`«${f.name}» está vacío`);
    if (f.data.length > CHAT_FILES.bytes) throw new BusError(`«${f.name}» pasa de ${mb(CHAT_FILES.bytes)}`);
  }
  if (files.reduce((n, f) => n + f.data.length, 0) > CHAT_FILES.total) throw new BusError(`los adjuntos de un mensaje no pueden pasar de ${mb(CHAT_FILES.total)} en total`);
}

function toChatMessage(r: Record<string, any>): ChatMessage {
  return {
    id: Number(r.id),
    conversationId: Number(r.conversation_id),
    agent: String(r.agent),
    author: String(r.author),
    body: String(r.body),
    steps: r.steps ? JSON.parse(String(r.steps)) : [],
    error: !!r.error,
    at: String(r.created_at),
    form: r.form ? JSON.parse(String(r.form)) : null,
    answers: r.answers ? JSON.parse(String(r.answers)) : null,
    via: r.via ? String(r.via) : null,
    files: r.files ? JSON.parse(String(r.files)) : [],
  };
}

function toMessage(r: Record<string, any>): Message {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    author: r.author,
    kind: r.kind,
    body: r.body,
    options: r.options ? JSON.parse(r.options) : null,
    step: r.kind === 'step' && r.meta ? JSON.parse(r.meta) : null,
    images: r.attachments ? JSON.parse(r.attachments) : [],
    form: r.kind === 'question' && r.meta ? (JSON.parse(r.meta).form ?? null) : null,
    answers: r.kind === 'answer' && r.meta ? (JSON.parse(r.meta).answers ?? null) : null,
    approval: r.kind === 'question' && r.meta ? (JSON.parse(r.meta).approval ?? null) : null,
    createdAt: r.created_at,
  };
}

function toSchedule(r: Record<string, any>, tz: string): Schedule {
  const when: When = JSON.parse(r.rule);
  return {
    id: Number(r.id),
    // Schedules made before images and preview don't have them.
    template: { images: [], preview: '', ...JSON.parse(r.template) },
    when,
    rule: describeWhen(when, tz),
    anchor: r.anchor,
    skipIfOpen: !!r.skip_if_open,
    catchUp: r.catch_up,
    status: r.status,
    pausedBy: r.paused_by ?? null,
    createdBy: r.created_by,
    nextRunAt: r.next_run_at ?? null,
    lastTicketId: r.last_ticket_id == null ? null : Number(r.last_ticket_id),
    deletedReason: r.deleted_reason ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const toScheduleRun = (r: Record<string, any>): ScheduleRun => ({
  id: Number(r.id),
  scheduleId: Number(r.schedule_id),
  dueAt: r.due_at,
  at: r.at,
  outcome: r.outcome,
  ticketId: r.ticket_id == null ? null : Number(r.ticket_id),
  note: r.note ?? null,
});

/** The image type from a file's first bytes, whatever its extension says. */
function sniffImage(path: string): string | null {
  const b = Buffer.alloc(12);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, b, 0, 12, 0);
  } finally {
    closeSync(fd);
  }
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function toRun(r: Record<string, any>): Run {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    agent: r.agent,
    status: r.status,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    costUsd: r.cost_usd,
    sessionId: r.session_id,
    result: r.result,
    error: r.error,
    digest: r.digest ? JSON.parse(r.digest) : null,
  };
}

function normalizeSpec(input: NewTicket): TicketSpec {
  const why = (input.why ?? '').trim();
  if (!why) throw new BusError('falta «por qué»: el problema o el objetivo detrás del ticket');
  const doneWhen = (input.doneWhen ?? []).map((c) => String(c).trim()).filter(Boolean);
  return {
    why,
    context: (input.context ?? '').trim(),
    doneWhen,
    limits: (input.limits ?? '').trim(),
    notes: (input.notes ?? '').trim(),
  };
}

export function completionText(c: Completion): string {
  const parts = [c.summary.trim()];
  const changes = (c.changes ?? []).map((x) => x.trim()).filter(Boolean);
  if (changes.length) parts.push(`Novedades:\n${changes.map((x) => `- ${x}`).join('\n')}`);
  const files = (c.files ?? []).map((f) => f.trim()).filter(Boolean);
  if (files.length) parts.push(`Ficheros:\n${files.map((f) => `- ${f}`).join('\n')}`);
  if (c.verified?.trim()) parts.push(`Comprobado:\n${c.verified.trim()}`);
  if (c.checks?.length) parts.push(`Comprobaciones de Foreman: ${checksLine(c.checks)}`);
  if (c.pending?.trim()) parts.push(`Pendiente:\n${c.pending.trim()}`);
  if (c.docs?.trim()) parts.push(`Para la documentación:\n${c.docs.trim()}`);
  return parts.join('\n\n');
}

/**
 * The queue and its rules. Every process (panel server, dispatcher, one MCP server per
 * agent run) opens its own Bus on the same SQLite file; WAL keeps them out of each other's way.
 */
export class Bus {
  readonly db: DatabaseSync;
  readonly config: Config;

  constructor(config: Config, path = config.db) {
    this.config = config;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
    // The plugins' approvals (plugins.ts, specs/plugins.md).
    this.db.exec(APPROVALS_SCHEMA);
    Approvals.migrate(this.db);
    this.migrate();
    this.usageStore = new UsageStore(this.db);
    this.syncMachineAgents();
  }

  /** Token usage and what it would cost through the API (src/usage.ts, specs/uso.md). */
  readonly usageStore: UsageStore;

  /**
   * The live strip and the top bar hear a call as it goes: its steps (if it isn't a ticket's run,
   * whose steps are in run_events) and its tokens. Never throws: the pulse must not stop the work.
   */
  tapMeter(meter: UsageMeter, from: PulseFrom, describe: (name: string, input: unknown) => string) {
    const add = (summary: string | null, tokens: number) => {
      try {
        this.db
          .prepare('INSERT INTO pulse (at, source, agent, place, href, summary, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(now(), from.source, from.agent, from.where, from.href ?? null, summary, tokens);
        if (Math.random() < 0.002) this.db.prepare('DELETE FROM pulse WHERE at < ?').run(new Date(Date.now() - 2 * 86_400_000).toISOString());
      } catch {}
    };
    meter.tap = (e) => {
      if (e.tokens) add(null, e.tokens);
      if (e.tool && from.steps) add(describe(e.tool.name, e.tool.input).replaceAll(`${this.config.root}/`, ''), 0);
    };
  }

  /** Something called Claude in the last `ms` (a pulse row, or a step of a ticket's run). */
  activeLately(ms: number): boolean {
    const since = new Date(Date.now() - ms).toISOString();
    try {
      if (this.db.prepare('SELECT 1 FROM pulse WHERE at >= ? LIMIT 1').get(since)) return true;
      const last = this.db.prepare('SELECT at FROM run_events ORDER BY id DESC LIMIT 1').get();
      return !!last && String(last.at) >= since;
    } catch {
      return false;
    }
  }

  /** Records what one call to Claude used, read by its meter. Never throws: usage must not stop the work. */
  recordUsage(ctx: UsageContext, meter: UsageMeter) {
    try {
      this.usageStore.record(ctx, meter.sessionId, meter.take());
    } catch (e) {
      console.error(`foreman: no he podido guardar el uso de tokens: ${(e as Error).message}`);
    }
  }

  /**
   * The usage of every call made before Foreman recorded it, from the logs, once per database.
   * Runs in serve before anything starts, so the sessions' totals are known when they resume.
   */
  backfillUsage(): number | null {
    if (this.setting('usageBackfill')) return null;
    const runs = this.db.prepare('SELECT id, agent, ticket_id, started_at, ended_at FROM runs');
    const info = new Map<number, { agent: string; ticketId: number; at: string | null }>();
    for (const r of runs.all() as Record<string, any>[]) info.set(r.id, { agent: r.agent, ticketId: r.ticket_id, at: r.ended_at ?? r.started_at });
    let n = 0;
    this.db.exec('BEGIN');
    try {
      n = this.usageStore.backfill(join(dirname(this.config.db), 'logs'), (id) => info.get(id) ?? null);
      this.setSetting('usageBackfill', JSON.stringify({ at: now(), rows: n }));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return n;
  }

  /**
   * Operators (machines.ts) are agents of the crew, kept in the database: they go into
   * config.agents, after the foreman.json's, so tickets, routing and the panel treat them as
   * any other. Called again when they change and when the config is reloaded. One whose id an
   * agent of the foreman.json took meanwhile is left out.
   */
  syncMachineAgents() {
    const own = this.config.agents.filter((a) => !a.machine);
    const taken = new Set(own.map((a) => a.id));
    const rows = this.db.prepare('SELECT * FROM machines ORDER BY created_at, id').all();
    const machines: AgentConfig[] = rows
      .filter((r) => !taken.has(String(r.id)))
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        description: `Operador de la máquina ${r.name} (${r.user ? `${r.user}@${r.host}` : r.host}), por SSH: es el único que trabaja en ella. Pídele lo que haya que hacer o mirar allí (logs, servicios, despliegues, mantenimiento).`,
        cwd: this.config.root,
        prompt: String(r.role),
        color: String(r.color),
        canMessage: ['*'],
        model: String(r.model),
        machine: String(r.id),
      }));
    this.config.agents = [...own, ...machines];
  }

  /** Columns added after a database was created. */
  private migrate() {
    const columns = new Set(this.db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name));
    if (!columns.has('reassigns')) this.db.exec('ALTER TABLE tickets ADD COLUMN reassigns INTEGER NOT NULL DEFAULT 0');
    if (!columns.has('spec')) this.db.exec('ALTER TABLE tickets ADD COLUMN spec TEXT');
    if (!columns.has('todo')) this.db.exec('ALTER TABLE tickets ADD COLUMN todo TEXT');
    if (!columns.has('attachments')) this.db.exec('ALTER TABLE tickets ADD COLUMN attachments TEXT');
    if (!columns.has('explanation')) this.db.exec('ALTER TABLE tickets ADD COLUMN explanation TEXT');
    // How full its conversation is (specs/contexto.md): for the card's bar and to start afresh.
    if (!columns.has('context_tokens')) this.db.exec('ALTER TABLE tickets ADD COLUMN context_tokens INTEGER');
    const runColumns = new Set(this.db.prepare('PRAGMA table_info(runs)').all().map((c) => c.name));
    if (!columns.has('deploy')) this.db.exec('ALTER TABLE tickets ADD COLUMN deploy TEXT');
    if (!columns.has('archived_at')) this.db.exec('ALTER TABLE tickets ADD COLUMN archived_at TEXT');
    const messageColumns = new Set(this.db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name));
    if (!messageColumns.has('meta')) this.db.exec('ALTER TABLE messages ADD COLUMN meta TEXT');
    if (!messageColumns.has('attachments')) this.db.exec('ALTER TABLE messages ADD COLUMN attachments TEXT');
    if (!columns.has('schedule')) this.db.exec('ALTER TABLE tickets ADD COLUMN schedule TEXT');
    if (!columns.has('fixes_deploy')) this.db.exec('ALTER TABLE tickets ADD COLUMN fixes_deploy INTEGER');
    if (!columns.has('loop_turn')) this.db.exec('ALTER TABLE tickets ADD COLUMN loop_turn INTEGER');
    if (!columns.has('from_loop')) this.db.exec('ALTER TABLE tickets ADD COLUMN from_loop INTEGER');
    if (!runColumns.has('digest')) this.db.exec('ALTER TABLE runs ADD COLUMN digest TEXT');
    if (!columns.has('priority')) this.db.exec("ALTER TABLE tickets ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
    if (!columns.has('wait_for')) this.db.exec('ALTER TABLE tickets ADD COLUMN wait_for TEXT');
    if (!columns.has('wake_at')) this.db.exec('ALTER TABLE tickets ADD COLUMN wake_at TEXT');
    if (!columns.has('check_back')) this.db.exec('ALTER TABLE tickets ADD COLUMN check_back TEXT');
    if (!columns.has('report_id')) this.db.exec('ALTER TABLE tickets ADD COLUMN report_id INTEGER');
    // The Chat conversation that opened it: when it closes, a note goes there.
    if (!columns.has('chat_conversation_id')) this.db.exec('ALTER TABLE tickets ADD COLUMN chat_conversation_id INTEGER');
    if (!columns.has('check_backs')) this.db.exec('ALTER TABLE tickets ADD COLUMN check_backs INTEGER NOT NULL DEFAULT 0');
    // Why its next close owes a lesson: «checks» (they failed on it) or «reopened» (the person sent it back).
    if (!columns.has('lesson_due')) this.db.exec('ALTER TABLE tickets ADD COLUMN lesson_due TEXT');
    // The recipe run that opened it.
    if (!columns.has('recipe_run')) this.db.exec('ALTER TABLE tickets ADD COLUMN recipe_run INTEGER');
    // Working in parallel on another ticket's specification (specs/especificaciones.md).
    if (!columns.has('contract')) this.db.exec('ALTER TABLE tickets ADD COLUMN contract TEXT');
    if (!columns.has('spec_wait')) this.db.exec('ALTER TABLE tickets ADD COLUMN spec_wait TEXT');
    this.db.exec(`CREATE TABLE IF NOT EXISTS spec_questions (
      id INTEGER PRIMARY KEY,
      from_ticket INTEGER NOT NULL,
      to_ticket INTEGER NOT NULL,
      agent TEXT NOT NULL,
      questions TEXT NOT NULL,
      answer TEXT,
      answered_by TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      fork_failed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      answered_at TEXT
    )`);
    this.migrateSearch();
    this.migrateTasks();
    const taskMessageColumns = new Set(this.db.prepare('PRAGMA table_info(task_messages)').all().map((c) => String(c.name)));
    if (!taskMessageColumns.has('options')) this.db.exec('ALTER TABLE task_messages ADD COLUMN options TEXT');
    if (!taskMessageColumns.has('chosen')) this.db.exec('ALTER TABLE task_messages ADD COLUMN chosen TEXT');
    const taskColumns = new Set(this.db.prepare('PRAGMA table_info(human_tasks)').all().map((c) => c.name));
    if (!taskColumns.has('answers')) this.db.exec('ALTER TABLE human_tasks ADD COLUMN answers TEXT');
    const chatColumns = new Set(this.db.prepare('PRAGMA table_info(chat)').all().map((c) => c.name));
    if (!chatColumns.has('form')) this.db.exec('ALTER TABLE chat ADD COLUMN form TEXT');
    if (!chatColumns.has('answers')) this.db.exec('ALTER TABLE chat ADD COLUMN answers TEXT');
    // A message an advisor sent to the Chat: its id (the author stays the person, who allowed it).
    if (!chatColumns.has('via')) this.db.exec('ALTER TABLE chat ADD COLUMN via TEXT');
    if (!chatColumns.has('files')) this.db.exec('ALTER TABLE chat ADD COLUMN files TEXT');
    // A conversation's context: how full it is, whether it compacts by itself, and when it was compacted.
    const convColumns = new Set(this.db.prepare('PRAGMA table_info(chat_conversations)').all().map((c) => String(c.name)));
    if (!convColumns.has('context_tokens')) this.db.exec('ALTER TABLE chat_conversations ADD COLUMN context_tokens INTEGER');
    if (!convColumns.has('context_window')) this.db.exec('ALTER TABLE chat_conversations ADD COLUMN context_window INTEGER');
    if (!convColumns.has('context_at')) this.db.exec('ALTER TABLE chat_conversations ADD COLUMN context_at TEXT');
    if (!convColumns.has('auto_compact')) this.db.exec('ALTER TABLE chat_conversations ADD COLUMN auto_compact INTEGER NOT NULL DEFAULT 1');
    if (!convColumns.has('compactions')) this.db.exec('ALTER TABLE chat_conversations ADD COLUMN compactions TEXT');
    const advisorColumns = new Set(this.db.prepare('PRAGMA table_info(advisors)').all().map((c) => String(c.name)));
    if (!advisorColumns.has('chat_mode')) this.db.exec("ALTER TABLE advisors ADD COLUMN chat_mode TEXT NOT NULL DEFAULT 'ask'");
    // Red local (lan.ts): whether it may read the local network.
    if (!advisorColumns.has('lan')) this.db.exec('ALTER TABLE advisors ADD COLUMN lan INTEGER NOT NULL DEFAULT 0');
    if (!chatColumns.has('conversation_id')) this.migrateChatConversations();
    else this.adoptLooseChat();
    // The machine's user, in its own field: «root@vps» becomes user «root» and host «vps».
    const machineColumns = new Set(this.db.prepare('PRAGMA table_info(machines)').all().map((c) => String(c.name)));
    if (!machineColumns.has('advisors_look')) this.db.exec('ALTER TABLE machines ADD COLUMN advisors_look INTEGER NOT NULL DEFAULT 0');
    if (!machineColumns.has('advisor_catalog')) this.db.exec('ALTER TABLE machines ADD COLUMN advisor_catalog TEXT');
    if (!machineColumns.has('auth_method')) this.db.exec('ALTER TABLE machines ADD COLUMN auth_method TEXT');
    if (!machineColumns.has('auth_key')) this.db.exec('ALTER TABLE machines ADD COLUMN auth_key TEXT');
    // Its console was the old shared tmux session («foreman»): renamed to the project's on connecting (specs/maquinas-globales.md).
    if (!machineColumns.has('tmux_legacy')) this.db.exec('ALTER TABLE machines ADD COLUMN tmux_legacy INTEGER NOT NULL DEFAULT 0');
    const advisorConversationColumns = new Set(this.db.prepare('PRAGMA table_info(advisor_conversations)').all().map((c) => String(c.name)));
    if (!advisorConversationColumns.has('tainted')) this.db.exec('ALTER TABLE advisor_conversations ADD COLUMN tainted TEXT');
    // Its context, as in the Chat's conversations: how full, whether it compacts by itself, and when it was compacted.
    if (!advisorConversationColumns.has('context_tokens')) this.db.exec('ALTER TABLE advisor_conversations ADD COLUMN context_tokens INTEGER');
    if (!advisorConversationColumns.has('context_window')) this.db.exec('ALTER TABLE advisor_conversations ADD COLUMN context_window INTEGER');
    if (!advisorConversationColumns.has('context_at')) this.db.exec('ALTER TABLE advisor_conversations ADD COLUMN context_at TEXT');
    if (!advisorConversationColumns.has('auto_compact')) this.db.exec('ALTER TABLE advisor_conversations ADD COLUMN auto_compact INTEGER NOT NULL DEFAULT 1');
    if (!advisorConversationColumns.has('compactions')) this.db.exec('ALTER TABLE advisor_conversations ADD COLUMN compactions TEXT');
    // Fantasmas: what a study's environment lacks (readiness), and each ghost's report written from its steps (review).
    const ghostStudyColumns = new Set(this.db.prepare('PRAGMA table_info(ghost_studies)').all().map((c) => String(c.name)));
    if (!ghostStudyColumns.has('readiness')) this.db.exec('ALTER TABLE ghost_studies ADD COLUMN readiness TEXT');
    const ghostRunColumns = new Set(this.db.prepare('PRAGMA table_info(ghost_runs)').all().map((c) => String(c.name)));
    if (!ghostRunColumns.has('review')) this.db.exec('ALTER TABLE ghost_runs ADD COLUMN review TEXT');
    const commandColumns = new Set(this.db.prepare('PRAGMA table_info(machine_commands)').all().map((c) => String(c.name)));
    if (!commandColumns.has('actor')) this.db.exec('ALTER TABLE machine_commands ADD COLUMN actor TEXT');
    if (!machineColumns.has('user')) {
      this.db.exec('ALTER TABLE machines ADD COLUMN user TEXT');
      for (const r of this.db.prepare("SELECT id, host FROM machines WHERE host LIKE '%@%'").all()) {
        const host = String(r.host);
        const at = host.lastIndexOf('@');
        this.db.prepare('UPDATE machines SET user = ?, host = ? WHERE id = ?').run(host.slice(0, at), host.slice(at + 1), r.id);
      }
    }
  }

  /**
   * Chat messages with no conversation: written by a Foreman still running the code from before
   * conversations, after something newer (an MCP server it started) had already migrated the
   * database. They continue that Foreman's thread: up to its next «Conversación nueva» they go on
   * in the agent's latest conversation, after it in new ones, and its session goes to the last.
   * Forms that thread's MCP server left under a message (chat_form) go on the answer after it.
   */
  private adoptLooseChat() {
    const rows = this.db.prepare('SELECT id, agent, author, body, created_at FROM chat WHERE conversation_id IS NULL ORDER BY agent, id').all();
    if (!rows.length) return;
    this.tx(() => {
      const byAgent = new Map<string, Record<string, any>[]>();
      for (const r of rows) byAgent.set(String(r.agent), [...(byAgent.get(String(r.agent)) ?? []), r]);
      for (const [agent, list] of byAgent) {
        const latest = this.db.prepare('SELECT id FROM chat_conversations WHERE agent = ? ORDER BY id DESC LIMIT 1').get(agent)?.id;
        const segments: Record<string, any>[][] = [[]];
        for (const r of list) {
          if (r.author === 'system' && segments.at(-1)!.some((m) => m.author !== 'system')) segments.push([]);
          segments.at(-1)!.push(r);
        }
        const session = this.setting(`chatSession:${agent}`);
        const seen = Number(this.setting(`chatSeen:${agent}`) ?? Infinity);
        const read = Number(this.setting(`chatRead:${agent}`) ?? Infinity);
        segments.forEach((seg, i) => {
          const real = seg.filter((m) => m.author !== 'system');
          if (!real.length) return;
          const last = i === segments.length - 1;
          const max = Number(real.at(-1)!.id);
          let id: number;
          // The first part continues the conversation it was in, unless it starts with a marker.
          if (i === 0 && latest != null && seg[0].author !== 'system') id = Number(latest);
          else {
            const first = real.find((m) => m.author === HUMAN) ?? real[0];
            id = Number(
              this.db
                .prepare('INSERT INTO chat_conversations (agent, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
                .run(agent, chatTitle(String(first.body)), String(real[0].created_at), String(real.at(-1)!.created_at)).lastInsertRowid,
            );
          }
          for (const m of seg) this.db.prepare('UPDATE chat SET conversation_id = ? WHERE id = ?').run(id, Number(m.id));
          this.db
            .prepare('UPDATE chat_conversations SET updated_at = MAX(updated_at, ?), seen_id = MAX(seen_id, ?), read_id = MAX(read_id, ?) WHERE id = ?')
            .run(String(real.at(-1)!.created_at), last ? Math.min(seen, max) : max, Math.min(read, max), id);
          if (last && session) this.db.prepare('UPDATE chat_conversations SET session_id = ? WHERE id = ?').run(session, id);
        });
        this.db.prepare('DELETE FROM chat WHERE agent = ? AND conversation_id IS NULL').run(agent);
      }
      // Lost forms: on the first answer after the message they were made for, if it has none.
      for (const f of this.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'chatForm:%'").all()) {
        const msgId = Number(String(f.key).slice('chatForm:'.length));
        const m = Number.isInteger(msgId) ? this.chatMessage(msgId) : null;
        if (!m) continue;
        const answer = this.db
          .prepare('SELECT id FROM chat WHERE conversation_id = ? AND id > ? AND author = ? AND form IS NULL AND error = 0 ORDER BY id LIMIT 1')
          .get(m.conversationId, m.id, m.agent);
        if (!answer) continue;
        this.db.prepare('UPDATE chat SET form = ? WHERE id = ?').run(String(f.value), Number(answer.id));
        this.db.prepare('DELETE FROM settings WHERE key = ?').run(String(f.key));
      }
    });
  }

  /**
   * The Chat used to be one thread per agent, cut by «Conversación nueva» markers. Now each
   * conversation is its own, with its own session: the thread is split at those markers, nothing
   * is deleted (the markers stay, hidden). The conversation after the last marker keeps the
   * session; the older ones are read-only memories (writing in one starts a fresh session). A copy
   * of the database is kept beside it first.
   */
  private migrateChatConversations() {
    const rows = this.db.prepare('SELECT id, agent, author, body, created_at FROM chat ORDER BY agent, id').all();
    if (rows.length && this.config.db !== ':memory:') {
      const copy = `${this.config.db}.antes-de-conversaciones`;
      if (!existsSync(copy)) this.db.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('ALTER TABLE chat ADD COLUMN conversation_id INTEGER');
      const byAgent = new Map<string, Record<string, any>[]>();
      for (const r of rows) byAgent.set(String(r.agent), [...(byAgent.get(String(r.agent)) ?? []), r]);
      const insert = this.db.prepare('INSERT INTO chat_conversations (agent, title, session_id, seen_id, read_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      const assign = this.db.prepare('UPDATE chat SET conversation_id = ? WHERE id = ?');
      for (const [agent, list] of byAgent) {
        // Segments: what comes before each marker, with the marker going to the next one.
        const segments: Record<string, any>[][] = [[]];
        for (const r of list) {
          if (r.author === 'system' && segments.at(-1)!.some((m) => m.author !== 'system')) segments.push([]);
          segments.at(-1)!.push(r);
        }
        const seen = Number(this.setting(`chatSeen:${agent}`) ?? Infinity);
        const read = Number(this.setting(`chatRead:${agent}`) ?? Infinity);
        const session = this.setting(`chatSession:${agent}`);
        segments.forEach((seg, i) => {
          const real = seg.filter((m) => m.author !== 'system');
          if (!real.length) return;
          const last = i === segments.length - 1;
          const max = Number(real.at(-1)!.id);
          const first = real.find((m) => m.author === HUMAN) ?? real[0];
          const id = Number(
            insert.run(agent, chatTitle(String(first.body)), last ? session : null, last ? Math.min(seen, max) : max, Math.min(read, max), String(real[0].created_at), String(real.at(-1)!.created_at)).lastInsertRowid,
          );
          for (const m of seg) assign.run(id, Number(m.id));
        });
        // A trailing marker with nothing after it: it belongs to no conversation, and goes.
        this.db.prepare('DELETE FROM chat WHERE agent = ? AND conversation_id IS NULL').run(agent);
        for (const k of ['chatSeen', 'chatRead', 'chatSession', 'chatForm']) this.db.prepare('DELETE FROM settings WHERE key = ?').run(`${k}:${agent}`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS chat_conversation ON chat(conversation_id, id)');
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * Tasks from the Chat have no ticket. The first version of the table required one, and SQLite
   * can't drop a NOT NULL: the table is rebuilt once, keeping every task and message.
   */
  private migrateTasks() {
    const needs = () => this.db.prepare('PRAGMA table_info(human_tasks)').all().some((c) => c.name === 'ticket_id' && Number(c.notnull) === 1);
    if (!needs()) return;
    this.db.exec('PRAGMA foreign_keys = OFF');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (needs()) {
        this.db.exec(`
          CREATE TABLE human_tasks_new (${TASK_COLUMNS});
          INSERT INTO human_tasks_new (id, ticket_id, agent, title, spec, blocking, status, resolution, asking, created_at, resolved_at, updated_at)
            SELECT id, ticket_id, agent, title, spec, blocking, status, resolution, asking, created_at, resolved_at, updated_at FROM human_tasks;
          DROP TABLE human_tasks;
          ALTER TABLE human_tasks_new RENAME TO human_tasks;
          CREATE INDEX IF NOT EXISTS human_tasks_ticket ON human_tasks(ticket_id);`);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
  }

  /**
   * Full-text indexes for searching the activity: ticket titles and message bodies, without
   * accents. Triggers keep them in step; an existing database gets them filled once.
   */
  private migrateSearch() {
    const exists = () => !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'messages_fts'").get();
    if (exists()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!exists()) {
        for (const [table, column] of [['tickets', 'title'], ['messages', 'body']]) {
          const fts = `${table}_fts`;
          this.db.exec(`
            CREATE VIRTUAL TABLE ${fts} USING fts5(${column}, content='${table}', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
            CREATE TRIGGER ${fts}_ai AFTER INSERT ON ${table} BEGIN
              INSERT INTO ${fts}(rowid, ${column}) VALUES (new.id, new.${column});
            END;
            CREATE TRIGGER ${fts}_ad AFTER DELETE ON ${table} BEGIN
              INSERT INTO ${fts}(${fts}, rowid, ${column}) VALUES ('delete', old.id, old.${column});
            END;
            CREATE TRIGGER ${fts}_au AFTER UPDATE OF ${column} ON ${table} BEGIN
              INSERT INTO ${fts}(${fts}, rowid, ${column}) VALUES ('delete', old.id, old.${column});
              INSERT INTO ${fts}(rowid, ${column}) VALUES (new.id, new.${column});
            END;
            INSERT INTO ${fts}(${fts}) VALUES ('rebuild');`);
        }
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  close() {
    this.db.close();
  }

  private txDepth = 0;

  /** One transaction; a tx inside another joins it. */
  private tx<T>(fn: () => T): T {
    if (this.txDepth) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth++;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.txDepth--;
    }
  }

  // ── Reads ────────────────────────────────────────────────────────────

  /** Changes whenever any connection commits; the panel server polls it to push updates. */
  dataVersion(): number {
    return Number(this.db.prepare('PRAGMA data_version').get()!.data_version);
  }

  ticket(id: number): Ticket {
    const r = this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el ticket #${id}`);
    return toTicket(r);
  }

  tickets(filter: { status?: Status; owner?: string; limit?: number; archived?: boolean } = {}): Ticket[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.archived !== undefined) where.push(filter.archived ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
    if (filter.status) (where.push('status = ?'), params.push(filter.status));
    if (filter.owner) (where.push('owner = ?'), params.push(filter.owner));
    const sql = `SELECT * FROM tickets ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY updated_at DESC LIMIT ?`;
    return this.db.prepare(sql).all(...params, filter.limit ?? 500).map(toTicket);
  }

  messages(ticketId: number, afterId = 0): Message[] {
    return this.db
      .prepare('SELECT * FROM messages WHERE ticket_id = ? AND id > ? ORDER BY id')
      .all(ticketId, afterId)
      .map(toMessage);
  }

  children(ticketId: number): Ticket[] {
    return this.db.prepare('SELECT * FROM tickets WHERE parent_id = ? ORDER BY id').all(ticketId).map(toTicket);
  }

  runs(ticketId?: number, limit = 50): Run[] {
    const rows = ticketId
      ? this.db.prepare('SELECT * FROM runs WHERE ticket_id = ? ORDER BY id DESC LIMIT ?').all(ticketId, limit)
      : this.db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map(toRun);
  }

  runEvents(runId: number, afterId = 0): RunEvent[] {
    return this.db
      .prepare('SELECT * FROM run_events WHERE run_id = ? AND id > ? ORDER BY id')
      .all(runId, afterId)
      .map((r: Record<string, any>) => ({ id: r.id, runId: r.run_id, at: r.at, kind: r.kind, summary: r.summary, detail: r.detail }));
  }

  /** Every step of every run of a ticket, in order: a deploy's live log. */
  ticketEvents(ticketId: number): RunEvent[] {
    return this.db
      .prepare('SELECT e.* FROM run_events e JOIN runs r ON r.id = e.run_id WHERE r.ticket_id = ? ORDER BY e.id')
      .all(ticketId)
      .map((r: Record<string, any>) => ({ id: r.id, runId: r.run_id, at: r.at, kind: r.kind, summary: r.summary, detail: r.detail }));
  }

  /**
   * The crew's pulse, for the panel's live strip (specs/panel.md): the latest steps of every run,
   * how many steps each agent took per minute over the last `minutes`, today's total, the step each
   * open run is on, and the runs of the last `hours` (the Carriles view). Steps are found by id range
   * from the newest one (ids grow with time), so this never walks the whole table.
   */
  live(minutes = 30, hours = 6): Live {
    const STEP_KINDS = "('text', 'tool', 'tool_error')";
    const lastId = (this.db.prepare('SELECT MAX(id) AS id FROM run_events').get() as { id: number | null }).id ?? 0;
    const nowMs = Date.now();
    const since = new Date(nowMs - minutes * 60_000).toISOString();
    const step = (r: Record<string, any>): LiveStep => ({ id: r.id, at: r.at, kind: r.kind, summary: r.summary, agent: r.agent, ticketId: r.ticket_id });
    const steps = this.db
      .prepare(`SELECT e.id, e.at, e.kind, e.summary, r.agent, r.ticket_id FROM run_events e JOIN runs r ON r.id = e.run_id WHERE e.id > ? AND e.kind IN ${STEP_KINDS} ORDER BY e.id DESC LIMIT 14`)
      .all(lastId - 5000)
      .map(step);
    const perMinute: Record<string, number[]> = {};
    for (const r of this.db
      .prepare(`SELECT e.at, r.agent FROM run_events e JOIN runs r ON r.id = e.run_id WHERE e.id > ? AND e.at >= ? AND e.kind IN ${STEP_KINDS}`)
      .all(lastId - 50_000, since) as { at: string; agent: string }[]) {
      const slot = minutes - 1 - Math.floor((nowMs - Date.parse(r.at)) / 60_000);
      if (slot < 0 || slot >= minutes) continue;
      (perMinute[r.agent] ??= new Array(minutes).fill(0))[slot]++;
    }
    const midnight = new Date(nowMs);
    midnight.setHours(0, 0, 0, 0);
    const today = (this.db.prepare(`SELECT COUNT(*) AS n FROM run_events WHERE id > ? AND at >= ? AND kind IN ${STEP_KINDS}`).get(lastId - 500_000, midnight.toISOString()) as { n: number }).n;
    const lastRun = (this.db.prepare('SELECT MAX(id) AS id FROM runs').get() as { id: number | null }).id ?? 0;
    const runs = this.db
      .prepare('SELECT r.id, r.agent, r.ticket_id, r.status, r.started_at, r.ended_at, t.title FROM runs r JOIN tickets t ON t.id = r.ticket_id WHERE r.id > ? AND (r.ended_at IS NULL OR r.ended_at >= ?) ORDER BY r.id')
      .all(lastRun - 1000, new Date(nowMs - hours * 3600_000).toISOString())
      .map((r: Record<string, any>) => ({ id: r.id, agent: r.agent, ticketId: r.ticket_id, title: r.title, status: r.status, startedAt: r.started_at, endedAt: r.ended_at }));
    const current: Record<number, LiveStep> = {};
    for (const r of runs.filter((x) => !x.endedAt)) {
      const last = this.db.prepare(`SELECT e.id, e.at, e.kind, e.summary, ? AS agent, ? AS ticket_id FROM run_events e WHERE e.run_id = ? AND e.kind IN ${STEP_KINDS} ORDER BY e.id DESC LIMIT 1`).get(r.agent, r.ticketId, r.id);
      if (last) current[r.ticketId] = step(last as Record<string, any>);
    }
    // Everything else that calls Claude (the Chat, advisors, actions, ghosts): its steps, and everyone's tokens.
    const tokensPerMinute = new Array(minutes).fill(0);
    let othersToday = 0;
    try {
      const fromPulse = (r: Record<string, any>): LiveStep => ({ id: -Number(r.id), at: String(r.at), kind: 'tool', summary: String(r.summary), agent: String(r.agent), ticketId: 0, where: String(r.place ?? r.source), href: r.href ? String(r.href) : undefined });
      for (const r of this.db.prepare('SELECT at, agent, summary, tokens FROM pulse WHERE at >= ?').all(since)) {
        const slot = minutes - 1 - Math.floor((nowMs - Date.parse(String(r.at))) / 60_000);
        if (slot < 0 || slot >= minutes) continue;
        tokensPerMinute[slot] += Number(r.tokens);
        if (r.summary != null) (perMinute[String(r.agent)] ??= new Array(minutes).fill(0))[slot]++;
      }
      const recent = this.db.prepare('SELECT * FROM pulse WHERE summary IS NOT NULL ORDER BY id DESC LIMIT 14').all().map(fromPulse);
      steps.push(...recent);
      steps.sort((a, b) => b.at.localeCompare(a.at));
      steps.splice(14);
      othersToday = Number(this.db.prepare('SELECT COUNT(*) AS n FROM pulse WHERE summary IS NOT NULL AND at >= ?').get(midnight.toISOString())!.n);
      // Working now: whoever took a step in the last minute and a half, each place once.
      const busy = new Set<string>();
      for (const r of this.db.prepare('SELECT * FROM pulse WHERE summary IS NOT NULL AND at >= ? ORDER BY id DESC').all(new Date(nowMs - 90_000).toISOString())) {
        const key = `${r.agent}|${r.place}`;
        if (busy.has(key)) continue;
        busy.add(key);
        current[-Number(r.id)] = fromPulse(r);
      }
    } catch {}
    return { at: new Date(nowMs).toISOString(), minutes, steps, perMinute, tokensPerMinute, today: today + othersToday, current, runs };
  }

  addRunEvent(runId: number, kind: RunEvent['kind'], summary: string, detail?: string | null) {
    this.db
      .prepare('INSERT INTO run_events (run_id, at, kind, summary, detail) VALUES (?, ?, ?, ?, ?)')
      .run(runId, now(), kind, summary.slice(0, 500), detail ? detail.slice(0, 8000) : null);
  }

  /**
   * Everything that happened, newest first: tickets opened, messages, runs started and finished.
   * One page at a time: `before` is the `at|key` of the last line already shown. `q` finds the
   * messages that contain it and every line of the tickets whose title does. Each part of the union
   * walks its own date index and stops once it has a page, so it doesn't matter how long the history is.
   */
  activity(filter: { agent?: string; ticketId?: number; q?: string; before?: string; limit?: number } = {}): Activity[] {
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 500);
    const cut = filter.before?.indexOf('|') ?? -1;
    const [beforeAt, beforeKey] = cut > 0 ? [filter.before!.slice(0, cut), filter.before!.slice(cut + 1)] : [null, null];
    // Each word as a prefix, all of them required: «imag catal» finds «Imágenes del catálogo».
    const words = (filter.q ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
    const match = words.length ? words.map((w) => `"${w.replaceAll('"', '""')}"*`).join(' ') : null;
    const agent = filter.agent ?? null;
    const ticket = filter.ticketId ?? null;
    // Lines sharing a timestamp with the cursor are fetched again and sorted out by key below.
    const part = (select: string, from: string, at: string, actor: string, other: string, messageId: string) =>
      `SELECT * FROM (SELECT ${select} FROM ${from}
         WHERE ${at} IS NOT NULL AND (:before IS NULL OR ${at} <= :before)
           AND (:agent IS NULL OR ${actor} = :agent OR ${other} = :agent)
           AND (:ticket IS NULL OR t.id = :ticket)
           AND (:match IS NULL OR t.id IN (SELECT rowid FROM tickets_fts WHERE tickets_fts MATCH :match)${
             messageId ? ` OR ${messageId} IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH :match)` : ''})
         ORDER BY ${at} DESC LIMIT :fetch)`;
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           ${part(`t.created_at AS at, 'ticket:' || printf('%012d', t.id) AS key, 'ticket' AS kind, t.id AS ticket_id, t.title AS title,
                   t.from_agent AS actor, t.owner AS detail, t.title AS text, NULL AS run_id, NULL AS cost, NULL AS digest`,
                  'tickets t', 't.created_at', 't.from_agent', 't.owner', '')}
           UNION ALL
           ${part(`m.created_at, 'message:' || printf('%012d', m.id), 'message', m.ticket_id, t.title, m.author, m.kind, m.body, NULL, NULL, NULL`,
                  'messages m JOIN tickets t ON t.id = m.ticket_id', 'm.created_at', 'm.author', 't.owner', 'm.id')}
           UNION ALL
           ${part(`r.started_at, 'run_start:' || printf('%012d', r.id), 'run_start', r.ticket_id, t.title, r.agent, 'running', '', r.id, NULL, NULL`,
                  'runs r JOIN tickets t ON t.id = r.ticket_id', 'r.started_at', 'r.agent', 'r.agent', '')}
           UNION ALL
           ${part(`r.ended_at, 'run_end:' || printf('%012d', r.id), 'run_end', r.ticket_id, t.title, r.agent, r.status, COALESCE(r.error, ''), r.id, r.cost_usd, r.digest`,
                  'runs r JOIN tickets t ON t.id = r.ticket_id', 'r.ended_at', 'r.agent', 'r.agent', '')}
         )
         WHERE :before IS NULL OR at < :before OR (at = :before AND key < :beforeKey)
         ORDER BY at DESC, key DESC LIMIT :limit`,
      )
      .all({ before: beforeAt, beforeKey, agent, ticket, limit, fetch: limit + 50, match });
    return rows.map((r: Record<string, any>) => ({
      key: r.key,
      at: r.at,
      kind: r.kind,
      ticketId: r.ticket_id,
      ticketTitle: r.title,
      actor: r.actor,
      detail: r.detail,
      text: r.text,
      runId: r.run_id,
      costUsd: r.cost,
      digest: r.digest ? JSON.parse(r.digest) : null,
    }));
  }

  agentStats(): AgentStats[] {
    const since = today();
    return this.config.agents.map(({ id }) => {
      const open = { backlog: 0, doing: 0, waiting: 0 };
      for (const r of this.db.prepare("SELECT status, COUNT(*) AS n FROM tickets WHERE owner = ? AND status != 'done' GROUP BY status").all(id))
        open[r.status as keyof typeof open] = Number(r.n);
      const done = this.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE owner = ? AND status = 'done' AND updated_at >= ?").get(id, since)!;
      const runs = this.db
        .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS cost FROM runs WHERE agent = ? AND started_at >= ?')
        .get(id, since)!;
      const last = this.db.prepare('SELECT MAX(started_at) AS at FROM runs WHERE agent = ?').get(id)!;
      return {
        id,
        open,
        doneToday: Number(done.n),
        runsToday: Number(runs.n),
        costToday: Number(runs.cost),
        lastRunAt: (last.at as string) ?? null,
      };
    });
  }

  // ── Insights for the panel ───────────────────────────────────────────

  /** Today, in numbers: what was opened, closed and run, and what needs you. */
  daySummary(): DaySummary {
    const since = today();
    const n = (sql: string, ...params: (string | number)[]) => Number(this.db.prepare(sql).get(...params)!.n);
    const closed = (outcome: Outcome) =>
      n("SELECT COUNT(*) AS n FROM tickets WHERE status = 'done' AND outcome = ? AND updated_at >= ?", outcome, since);
    const runs: Record<string, number> = {};
    for (const r of this.db.prepare('SELECT agent, COUNT(*) AS n FROM runs WHERE started_at >= ? GROUP BY agent').all(since))
      runs[String(r.agent)] = Number(r.n);
    return {
      opened: n('SELECT COUNT(*) AS n FROM tickets WHERE created_at >= ?', since),
      closed: closed('done'),
      failed: closed('failed'),
      cancelled: closed('cancelled'),
      waitingYou: n("SELECT COUNT(*) AS n FROM tickets WHERE status = 'waiting'"),
      runs,
      cut: n("SELECT COUNT(*) AS n FROM runs WHERE status = 'timeout' AND started_at >= ?", since),
      errors: n("SELECT COUNT(*) AS n FROM runs WHERE status = 'error' AND started_at >= ?", since),
    };
  }

  /** Patterns that usually mean something is off, newest data only (the last day or week). */
  alerts(nowMs = Date.now()): Alert[] {
    const out: Alert[] = [];
    // The autopilot: occurrences lost to the daily limit, and schedules stuck behind an open ticket.
    if (this.config.autopilot) {
      const dayStart = new Date(startOfLocalDay(nowMs, this.config.timezone)).toISOString();
      const limited = Number(this.db.prepare("SELECT COUNT(*) AS n FROM schedule_runs WHERE outcome = 'skipped_limit' AND at >= ?").get(dayStart)!.n);
      if (limited)
        out.push({ level: 'warn', text: `El autopilot se ha saltado ${limited} ${limited === 1 ? 'ocurrencia' : 'ocurrencias'} hoy por el límite de ${this.config.limits.maxScheduledPerDay} tickets programados al día`, ticketIds: [] });
      for (const sc of this.schedules()) {
        const last = this.scheduleRuns(sc.id, 3);
        if (last.length === 3 && last.every((r) => r.outcome === 'skipped_open'))
          out.push({ level: 'warn', text: `La programación #${sc.id} «${sc.template.title}» lleva 3 ocurrencias saltadas: su ticket #${last[0].ticketId} sigue abierto`, ticketIds: last[0].ticketId ? [last[0].ticketId] : [] });
      }
    }
    const dayAgo = new Date(nowMs - 86_400_000).toISOString();
    const weekAgo = new Date(nowMs - 7 * 86_400_000).toISOString();
    const name = (id: string) => this.config.agents.find((a) => a.id === id)?.name ?? id;

    for (const t of this.db.prepare("SELECT * FROM tickets WHERE status = 'waiting' AND updated_at < ? ORDER BY updated_at").all(dayAgo).map(toTicket))
      out.push({ level: 'warn', text: `#${t.id} te espera desde hace ${Math.floor((nowMs - Date.parse(t.updatedAt)) / 86_400_000)} d: «${t.title}»`, ticketIds: [t.id] });

    for (const t of this.db.prepare("SELECT * FROM tickets WHERE status != 'done' AND reassigns >= 2").all().map(toTicket))
      out.push({ level: 'warn', text: `#${t.id} se ha reasignado ${t.reassigns} veces: ningún agente lo reconoce como suyo`, ticketIds: [t.id] });

    for (const r of this.db
      .prepare(
        `SELECT r.ticket_id, COUNT(*) AS n FROM runs r JOIN tickets t ON t.id = r.ticket_id
         WHERE r.status IN ('timeout', 'error') AND r.started_at >= ? AND t.status != 'done'
         GROUP BY r.ticket_id HAVING n >= 2`,
      )
      .all(dayAgo))
      out.push({ level: 'warn', text: `#${r.ticket_id}: ${r.n} ejecuciones cortadas o fallidas en 24 h`, ticketIds: [Number(r.ticket_id)] });

    for (const r of this.db
      .prepare(
        `SELECT t.owner AS agent, GROUP_CONCAT(DISTINCT m.ticket_id) AS ids, COUNT(*) AS n
         FROM messages m JOIN tickets t ON t.id = m.ticket_id
         WHERE m.author = 'system' AND m.body LIKE 'El agente terminó sin cerrar%' AND m.created_at >= ?
         GROUP BY t.owner HAVING n >= 2`,
      )
      .all(weekAgo))
      out.push({
        level: 'info',
        agent: String(r.agent),
        text: `${name(String(r.agent))} ha acabado ${r.n} veces sin cerrar el ticket ni pedir nada (7 días): puede que no entienda qué se espera`,
        ticketIds: String(r.ids).split(',').map(Number),
      });

    for (const r of this.db
      .prepare(
        `SELECT r.agent, COUNT(*) AS n, GROUP_CONCAT(DISTINCT r.ticket_id) AS ids FROM run_events e JOIN runs r ON r.id = e.run_id
         WHERE e.kind = 'tool_error' AND e.at >= ? GROUP BY r.agent HAVING n >= 5`,
      )
      .all(dayAgo)) {
      const top = this.db
        .prepare(
          `SELECT e.summary, COUNT(*) AS n FROM run_events e JOIN runs r ON r.id = e.run_id
           WHERE e.kind = 'tool_error' AND e.at >= ? AND r.agent = ? GROUP BY e.summary ORDER BY n DESC LIMIT 1`,
        )
        .get(dayAgo, r.agent);
      out.push({
        level: 'info',
        agent: String(r.agent),
        text: `${name(String(r.agent))}: ${r.n} herramientas fallidas en 24 h${top ? `; la más repetida (×${top.n}): «${String(top.summary).slice(0, 120)}»` : ''}`,
        ticketIds: String(r.ids).split(',').map(Number),
      });
    }

    const editors = new Map<string, { agents: Set<string>; tickets: Set<number> }>();
    for (const r of this.db.prepare('SELECT agent, ticket_id, digest FROM runs WHERE digest IS NOT NULL AND started_at >= ?').all(weekAgo)) {
      for (const file of (JSON.parse(String(r.digest)) as RunDigest).edited) {
        const e = editors.get(file) ?? { agents: new Set(), tickets: new Set() };
        e.agents.add(String(r.agent));
        e.tickets.add(Number(r.ticket_id));
        editors.set(file, e);
      }
    }
    for (const [file, e] of editors)
      if (e.agents.size >= 2)
        out.push({ level: 'info', text: `\`${file}\` lo han editado ${[...e.agents].map(name).join(' y ')} esta semana`, ticketIds: [...e.tickets] });

    for (const r of this.db
      .prepare(
        `SELECT m.author AS agent, GROUP_CONCAT(m.ticket_id) AS ids, COUNT(*) AS n FROM messages m
         WHERE m.kind = 'result' AND m.body LIKE '%' || char(10) || 'Pendiente:' || char(10) || '%' AND m.created_at >= ?
         GROUP BY m.author HAVING n >= 2`,
      )
      .all(weekAgo))
      out.push({
        level: 'info',
        agent: String(r.agent),
        text: `${name(String(r.agent))} ha cerrado ${r.n} tickets dejando cosas pendientes esta semana`,
        ticketIds: String(r.ids).split(',').map(Number),
      });
    // The person's «Descartar»: gone until it changes (other tickets, another agent).
    const dismissed = this.dismissedAlerts();
    return out.map((a) => ({ ...a, key: alertKey(a) })).filter((a) => !dismissed[a.key]);
  }

  private dismissedAlerts(): Record<string, string> {
    try {
      return JSON.parse(this.setting('dismissedAlerts') ?? '{}');
    } catch {
      return {};
    }
  }

  /** «Descartar» on «Cosas que revisar». The newest 300 are kept. */
  dismissAlert(key: string) {
    if (!/^[0-9a-f]{16}$/.test(key)) throw new BusError('ese aviso no existe');
    const list = Object.entries({ ...this.dismissedAlerts(), [key]: now() })
      .sort((a, b) => b[1].localeCompare(a[1]))
      .slice(0, 300);
    this.setSetting('dismissedAlerts', JSON.stringify(Object.fromEntries(list)));
  }

  /** Everything two parties have said to each other: tickets one opened for the other and their messages. */
  conversation(a: string, b: string, limit = 400): ConversationItem[] {
    return this.db
      .prepare(
        `SELECT * FROM (
           SELECT t.created_at AS at, t.id AS ticket_id, t.title, t.from_agent AS author, 'ticket' AS kind,
                  COALESCE(json_extract(t.spec, '$.why'), t.body) AS body, 0 AS seq
             FROM tickets t WHERE (t.from_agent = ? AND t.owner = ?) OR (t.from_agent = ? AND t.owner = ?)
           UNION ALL
           SELECT m.created_at, m.ticket_id, t.title, m.author, m.kind, m.body, m.id
             FROM messages m JOIN tickets t ON t.id = m.ticket_id
            WHERE ((t.from_agent = ? AND t.owner = ?) OR (t.from_agent = ? AND t.owner = ?))
         ) ORDER BY at DESC, seq DESC LIMIT ?`,
      )
      .all(a, b, b, a, a, b, b, a, limit)
      .reverse()
      .map((r: Record<string, any>) => ({ at: r.at, ticketId: r.ticket_id, ticketTitle: r.title, author: r.author, kind: r.kind, body: r.body ?? '' }));
  }

  explanation(ticketId: number): Explanation | null {
    const v = this.db.prepare('SELECT explanation FROM tickets WHERE id = ?').get(ticketId)?.explanation;
    return v ? JSON.parse(String(v)) : null;
  }

  /** Stores an explanation without touching updated_at: it isn't news on the ticket. */
  setExplanation(ticketId: number, e: Explanation) {
    this.db.prepare('UPDATE tickets SET explanation = ? WHERE id = ?').run(JSON.stringify(e), ticketId);
  }

  /**
   * The question each waiting ticket is waiting on, with its message id and how many images it shows.
   * With the planner's instructions after it, their text instead (`instructions`): it's what she reads first.
   */
  waitingQuestions(): Record<number, { text: string; at: string; author: string; messageId: number; images: number; instructions?: boolean }> {
    const out: Record<number, { text: string; at: string; author: string; messageId: number; images: number; instructions?: boolean }> = {};
    for (const r of this.db
      .prepare(
        `SELECT m.id, m.ticket_id, m.kind, m.body, m.created_at, m.author, m.attachments FROM messages m JOIN tickets t ON t.id = m.ticket_id
         WHERE t.status = 'waiting' AND m.kind IN ('question', 'instructions') ORDER BY m.id`,
      )
      .all()) {
      const id = Number(r.ticket_id);
      if (r.kind === 'instructions') {
        if (out[id]) out[id] = { ...out[id], text: String(r.body), at: String(r.created_at), author: String(r.author), instructions: true };
        continue;
      }
      out[id] = {
        text: String(r.body),
        at: String(r.created_at),
        author: String(r.author),
        messageId: Number(r.id),
        images: r.attachments ? JSON.parse(String(r.attachments)).length : 0,
      };
    }
    return out;
  }

  /**
   * Runs in the last hour (a rolling window, which the limit applies to) and today.
   * When the hour is full, `freesAt` says when its oldest run leaves the window.
   */
  usage(maxPerHour = Infinity): { lastHour: number; today: number; freesAt: string | null } {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const inHour = this.db
      .prepare('SELECT started_at FROM runs WHERE started_at > ? ORDER BY started_at DESC')
      .all(hourAgo)
      .map((r) => String(r.started_at));
    const day = this.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE started_at >= ?').get(today())!;
    const freesAt =
      inHour.length >= maxPerHour ? new Date(Date.parse(inHour[maxPerHour - 1]) + 3_600_000).toISOString() : null;
    return { lastHour: inHour.length, today: Number(day.n), freesAt };
  }

  isPaused(): boolean {
    return this.db.prepare("SELECT value FROM settings WHERE key = 'paused'").get()?.value === '1';
  }

  setPaused(paused: boolean) {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(paused ? '1' : '0');
  }

  /** Runs at the same time, as chosen in the panel; without a choice, `limits.maxConcurrentRuns`. */
  concurrency(): number {
    const v = Number(this.db.prepare("SELECT value FROM settings WHERE key = 'maxConcurrentRuns'").get()?.value);
    return v >= 1 ? v : this.config.limits.maxConcurrentRuns;
  }

  setConcurrency(runs: number) {
    if (!Number.isInteger(runs) || runs < 1 || runs > MAX_CONCURRENCY)
      throw new BusError(`tareas a la vez: de 1 a ${MAX_CONCURRENCY}`);
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('maxConcurrentRuns', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(runs));
  }

  /** Which agents may work on several tickets at once, as chosen in the panel. */
  agentParallels(): Record<string, boolean> {
    try {
      return JSON.parse(this.setting('agentParallel') ?? '{}');
    } catch {
      return {};
    }
  }

  /**
   * Whether an agent may work on several of its tickets at once (as many as the project's
   * «tareas a la vez» allow): the panel's choice, else its foreman.json's `parallel`, else no. An
   * operator has one terminal and the deploy agent one deploy, so they always go one at a time.
   */
  agentParallel(agent: string): boolean {
    if (!this.canRunParallel(agent)) return false;
    const a = this.config.agents.find((x) => x.id === agent)!;
    return !!(this.agentParallels()[agent] ?? a.parallel ?? false);
  }

  /** Whether the agent may work on several tickets at once at all (see agentParallel). */
  canRunParallel(agent: string): boolean {
    const a = this.config.agents.find((x) => x.id === agent);
    return !!a && !a.machine && agent !== this.config.deployAgent;
  }

  setAgentParallel(agent: string, on: boolean) {
    this.assertAgent(agent);
    if (on && !this.canRunParallel(agent))
      throw new BusError(`${agent} va de uno en uno: ${this.config.agents.find((a) => a.id === agent)?.machine ? 'es el operador de una máquina y tiene un solo terminal' : 'es el agente de deploy'}`);
    this.setSetting('agentParallel', JSON.stringify({ ...this.agentParallels(), [agent]: on }));
  }

  /** Each agent's decision mode, as chosen in the panel; those not in it use «safe». */
  decisionModes(): Record<string, DecisionMode> {
    const raw = this.db.prepare("SELECT value FROM settings WHERE key = 'decisionModes'").get()?.value;
    return raw ? JSON.parse(String(raw)) : {};
  }

  decisionMode(agent: string): DecisionMode {
    return this.decisionModes()[agent] ?? 'safe';
  }

  setDecisionMode(agent: string, mode: DecisionMode) {
    this.assertAgent(agent);
    if (!DECISION_MODES.includes(mode)) throw new BusError(`modo de decisión: ${DECISION_MODES.join(', ')}`);
    const modes = { ...this.decisionModes(), [agent]: mode };
    if (mode === 'safe') delete modes[agent];
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('decisionModes', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(modes));
  }

  /** The model chosen in the panel for each agent; those not in it use their config's. */
  agentModels(): Record<string, ModelChoice> {
    try {
      return JSON.parse(this.setting('agentModels') ?? '{}');
    } catch {
      return {};
    }
  }

  /**
   * What the agent runs with: the panel's choice, else its config's, else Opus (what Claude Code
   * ran them with before there was a choice, so nothing changes until someone picks).
   */
  agentModel(agent: string): string {
    const a = this.config.agents.find((x) => x.id === agent);
    return this.agentModels()[agent] ?? a?.model ?? this.config.defaults.model ?? DEFAULT_MODEL;
  }

  setAgentModel(agent: string, model: string) {
    this.assertAgent(agent);
    if (!(MODELS as readonly string[]).includes(model)) throw new BusError(`modelo: ${MODELS.join(', ')}`);
    this.setSetting('agentModels', JSON.stringify({ ...this.agentModels(), [agent]: model }));
  }

  // ── The Chat: conversations with the first planner ───────────────────

  /** Its conversations: pinned first, then by their last message. */
  chatConversations(agent: string): ChatConversation[] {
    return this.db
      .prepare(
        `SELECT c.*, EXISTS (SELECT 1 FROM chat m WHERE m.conversation_id = c.id AND m.id > c.read_id AND m.author NOT IN (?, 'system')) AS unread
         FROM chat_conversations c WHERE c.agent = ? ORDER BY c.pinned DESC, c.updated_at DESC, c.id DESC`,
      )
      .all(HUMAN, agent)
      .map(toChatConversation);
  }

  chatConversation(id: number): ChatConversation {
    const r = this.db
      .prepare(`SELECT c.*, EXISTS (SELECT 1 FROM chat m WHERE m.conversation_id = c.id AND m.id > c.read_id AND m.author NOT IN (?, 'system')) AS unread FROM chat_conversations c WHERE c.id = ?`)
      .get(HUMAN, id);
    if (!r) throw new BusError(`no existe la conversación ${id}`);
    return toChatConversation(r);
  }

  /** A new conversation, with the person's first message. Returns it. */
  /** A new conversation. Its first message is the person's, or Foreman's (`author`: the Council opens some). */
  startChat(input: { agent: string; body: string; title?: string; via?: string; author?: string; files?: Upload[] }): ChatConversation {
    const body = input.body?.trim() ?? '';
    if (!body && !input.files?.length) throw new BusError('el mensaje está vacío');
    return this.tx(() => {
      const at = now();
      const id = Number(
        this.db
          .prepare('INSERT INTO chat_conversations (agent, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
          .run(input.agent, chatTitle(input.title ?? (body || basename(input.files![0].name) || 'adjunto')), at, at).lastInsertRowid,
      );
      this.addChat({ conversationId: id, author: input.author === FOREMAN ? FOREMAN : HUMAN, body, via: input.via, files: input.files });
      return this.chatConversation(id);
    });
  }

  /** A conversation's messages, oldest first: the last `limit`. */
  chat(conversationId: number, limit = 300): ChatMessage[] {
    return this.db
      .prepare("SELECT * FROM (SELECT * FROM chat WHERE conversation_id = ? AND author != 'system' ORDER BY id DESC LIMIT ?) ORDER BY id")
      .all(conversationId, limit)
      .map(toChatMessage);
  }

  /** One message, wherever it is. */
  chatMessage(id: number): ChatMessage | null {
    const r = this.db.prepare('SELECT * FROM chat WHERE id = ?').get(id);
    return r ? toChatMessage(r) : null;
  }

  addChat(input: { conversationId: number; author: string; body: string; steps?: string[]; error?: boolean; form?: Form | null; via?: string | null; files?: Upload[] }): number {
    const files = input.files ?? [];
    if (!input.body.trim() && !files.length) throw new BusError('el mensaje está vacío');
    checkChatFiles(files);
    const c = this.chatConversation(input.conversationId);
    const at = now();
    const r = this.db
      .prepare('INSERT INTO chat (agent, conversation_id, author, body, steps, error, form, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.agent, c.id, input.author, input.body, input.steps?.length ? JSON.stringify(input.steps) : null, input.error ? 1 : 0, input.form ? JSON.stringify(input.form) : null, input.via ?? null, at);
    const id = Number(r.lastInsertRowid);
    if (files.length) {
      // Our own file names (the message id, its place and a clean version of the name): the original is for display.
      const dir = this.chatFilesDir(c.id);
      mkdirSync(dir, { recursive: true });
      const saved: ChatFile[] = files.map((f, i) => {
        const name = basename(f.name || `adjunto-${i + 1}`).slice(0, 200) || `adjunto-${i + 1}`;
        const path = join(dir, `${id}-${i + 1}-${name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}`);
        writeFileSync(path, f.data);
        return { name, type: f.type || 'application/octet-stream', size: f.data.length, path };
      });
      this.db.prepare('UPDATE chat SET files = ? WHERE id = ?').run(JSON.stringify(saved), id);
    }
    this.db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?').run(at, c.id);
    return id;
  }

  /** Where a conversation's attachments live: next to the database, one folder per conversation. */
  chatFilesDir(conversationId: number): string {
    return join(dirname(this.config.db), 'chat-files', String(conversationId));
  }

  /** One attachment of a Chat message, to show or download it. */
  chatFile(messageId: number, n: number): ChatFile {
    const m = this.chatMessage(messageId);
    const f = m?.files[n];
    if (!f || !existsSync(f.path)) throw new BusError('no existe ese adjunto');
    return f;
  }

  renameChat(id: number, title: string) {
    this.chatConversation(id);
    const t = title?.trim();
    if (!t) throw new BusError('el título está vacío');
    if (t.length > 80) throw new BusError('el título va en 80 caracteres como mucho');
    this.db.prepare('UPDATE chat_conversations SET title = ? WHERE id = ?').run(t, id);
  }

  /** How much context the conversation takes now (from its last answer, or a compaction). */
  setChatContext(id: number, tokens: number, window: number | null) {
    this.db
      .prepare('UPDATE chat_conversations SET context_tokens = ?, context_window = COALESCE(?, context_window), context_at = ? WHERE id = ?')
      .run(Math.max(0, Math.round(tokens)), window, now(), id);
  }

  /** It was compacted: noted (the latest 50), and its context is what's left. */
  addChatCompaction(id: number, c: Omit<ChatCompaction, 'at'>) {
    const conv = this.chatConversation(id);
    const list = [...conv.compactions, { ...c, at: now() }].slice(-50);
    this.db.prepare('UPDATE chat_conversations SET compactions = ? WHERE id = ?').run(JSON.stringify(list), id);
    this.setChatContext(id, c.after, null);
  }

  setChatAutoCompact(id: number, on: boolean) {
    this.chatConversation(id);
    this.db.prepare('UPDATE chat_conversations SET auto_compact = ? WHERE id = ?').run(on ? 1 : 0, id);
  }

  /** Pinned ones stay at the top of the list. */
  pinChat(id: number, pinned: boolean) {
    this.chatConversation(id);
    this.db.prepare('UPDATE chat_conversations SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  }

  /** Deletes a conversation and its messages. Its tickets, tasks and reports stay. */
  removeChat(id: number) {
    this.chatConversation(id);
    this.tx(() => {
      this.db.prepare('DELETE FROM chat WHERE conversation_id = ?').run(id);
      this.db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(id);
    });
    rmSync(this.chatFilesDir(id), { recursive: true, force: true });
  }

  /**
   * The Chat puts a form on the answer it is writing (chat_form). Its MCP server runs in another
   * process, so it waits here, under the message being answered, until the answer is saved
   * (takeChatForm). One per answer: a second replaces the first.
   */
  setChatForm(chatMessageId: number, form: unknown): Form {
    const f = normalizeForm(form);
    this.setSetting(`chatForm:${chatMessageId}`, JSON.stringify(f));
    return f;
  }

  takeChatForm(chatMessageId: number): Form | null {
    const raw = this.setting(`chatForm:${chatMessageId}`);
    if (raw === null) return null;
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(`chatForm:${chatMessageId}`);
    return JSON.parse(raw);
  }

  /** The person sends a Chat form: it is kept on that answer, and reaches its conversation as their message. */
  answerChatForm(input: { messageId: number; form: unknown; note?: string }): ChatMessage {
    return this.tx(() => {
      const m = this.chatMessage(input.messageId);
      if (!m?.form) throw new BusError('ese mensaje del Chat no tiene formulario');
      if (m.answers) throw new BusError('ya enviaste ese formulario');
      const answers = checkAnswers(m.form, input.form);
      this.db.prepare('UPDATE chat SET answers = ? WHERE id = ?').run(JSON.stringify(answers), m.id);
      this.addChat({ conversationId: m.conversationId, author: HUMAN, body: formatAnswers(m.form, answers, input.note ?? '') });
      return { ...m, answers };
    });
  }

  /**
   * What the agent hasn't been given yet in a conversation: the person's messages and Foreman's
   * notes (a ticket closed, a watch fired). Only the person's messages and fired watches wake it
   * (chatWakes); notes wait for the next turn.
   */
  chatUnseen(conversationId: number): ChatMessage[] {
    const seen = Number(this.db.prepare('SELECT seen_id FROM chat_conversations WHERE id = ?').get(conversationId)?.seen_id ?? 0);
    return this.chat(conversationId, 50).filter((m) => (m.author === HUMAN || m.author === FOREMAN) && m.id > seen);
  }

  markChatSeen(conversationId: number, id: number) {
    this.db.prepare('UPDATE chat_conversations SET seen_id = MAX(seen_id, ?) WHERE id = ?').run(id, conversationId);
  }

  /** Gives back messages as not given to the agent (its answer failed and will be asked again). */
  unmarkChatSeen(conversationId: number, beforeId: number) {
    this.db.prepare('UPDATE chat_conversations SET seen_id = MIN(seen_id, ?) WHERE id = ?').run(beforeId, conversationId);
  }

  /** The agent's conversations with something of the person's it hasn't been given yet. */
  chatPending(agent: string): number[] {
    return this.db
      .prepare(
        `SELECT c.id FROM chat_conversations c WHERE c.agent = ?
           AND EXISTS (SELECT 1 FROM chat m WHERE m.conversation_id = c.id AND m.id > c.seen_id AND (m.author = ? OR (m.author = ? AND m.via IN (${CHAT_WAKING_VIAS.map(() => '?').join(', ')})))) ORDER BY c.id`,
      )
      .all(agent, HUMAN, FOREMAN, ...CHAT_WAKING_VIAS)
      .map((r) => Number(r.id));
  }

  /**
   * Conversations whose answer was cut by a restart: the person's last messages were given to the
   * agent and nothing came back. They are marked as not given, so the Chat answers them again.
   * Returns how many.
   */
  chatReopenInterrupted(agent: string): number {
    let n = 0;
    for (const c of this.db.prepare('SELECT id, seen_id FROM chat_conversations WHERE agent = ?').all(agent)) {
      const last = this.db.prepare("SELECT id, author, via FROM chat WHERE conversation_id = ? AND author != 'system' ORDER BY id DESC LIMIT 1").get(Number(c.id));
      if (!last || !chatWakes({ author: String(last.author), via: last.via == null ? null : String(last.via) }) || Number(last.id) > Number(c.seen_id)) continue;
      const answered = Number(this.db.prepare("SELECT MAX(id) AS id FROM chat WHERE conversation_id = ? AND author NOT IN (?, ?, 'system')").get(Number(c.id), HUMAN, FOREMAN)?.id ?? 0);
      this.db.prepare('UPDATE chat_conversations SET seen_id = ? WHERE id = ?').run(answered, Number(c.id));
      n++;
    }
    return n;
  }

  /** How many conversations have answers the person hasn't read. */
  chatUnread(agent: string): number {
    return this.chatConversations(agent).filter((c) => c.unread).length;
  }

  /** The person has read a conversation up to now. */
  markChatRead(conversationId: number) {
    const last = Number(this.db.prepare('SELECT MAX(id) AS id FROM chat WHERE conversation_id = ?').get(conversationId)?.id ?? 0);
    this.db.prepare('UPDATE chat_conversations SET read_id = MAX(read_id, ?) WHERE id = ?').run(last, conversationId);
  }

  /** The Claude session a conversation resumes, so the agent remembers it. */
  chatSession(conversationId: number): string | null {
    const v = this.db.prepare('SELECT session_id FROM chat_conversations WHERE id = ?').get(conversationId)?.session_id;
    return v == null ? null : String(v);
  }

  setChatSession(conversationId: number, sessionId: string | null) {
    this.db.prepare('UPDATE chat_conversations SET session_id = ? WHERE id = ?').run(sessionId, conversationId);
  }

  setting(key: string): string | null {
    const v = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    return v == null ? null : String(v);
  }

  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  // ── Panel buttons ────────────────────────────────────────────────────

  /** The top bar's buttons (see buttons.ts), in the order they were added. */
  buttons(): PanelButton[] {
    try {
      return JSON.parse(this.setting('buttons') ?? '[]');
    } catch {
      return [];
    }
  }

  button(id: string): PanelButton {
    const b = this.buttons().find((x) => x.id === id);
    if (!b) throw new BusError(`no hay ningún botón «${id}»`);
    return b;
  }

  private saveButtons(list: PanelButton[]) {
    this.setSetting('buttons', JSON.stringify(list));
  }

  /** Adds or changes one. A new command (or folder) waits for the person to approve it. */
  setButton(raw: Record<string, unknown>, by: string): PanelButton {
    const list = this.buttons();
    const i = list.findIndex((x) => x.id === String(raw.id ?? '').trim());
    if (i < 0 && list.length >= BUTTON_LIMITS.buttons) throw new BusError(`como mucho ${BUTTON_LIMITS.buttons} botones: quita alguno con remove_button`);
    const b = normalizeButton(raw, this.config.root, by, i < 0 ? null : list[i]);
    if (i < 0) list.push(b);
    else list[i] = b;
    this.saveButtons(list);
    return b;
  }

  approveButton(id: string): PanelButton {
    const list = this.buttons();
    const b = list.find((x) => x.id === id);
    if (!b) throw new BusError(`no hay ningún botón «${id}»`);
    Object.assign(b, { status: 'approved', approvedAt: now() });
    this.saveButtons(list);
    return b;
  }

  removeButton(id: string) {
    const list = this.buttons();
    if (!list.some((x) => x.id === id)) throw new BusError(`no hay ningún botón «${id}»`);
    this.saveButtons(list.filter((x) => x.id !== id));
  }

  saveButtonRun(id: string, run: ButtonRun) {
    const list = this.buttons();
    const b = list.find((x) => x.id === id);
    if (!b) return;
    b.lastRun = run;
    this.saveButtons(list);
  }

  // ── Top bar links ────────────────────────────────────────────────────

  /** The top bar's links (see links.ts), in their order. */
  links(): BarLink[] {
    try {
      return JSON.parse(this.setting('links') ?? '[]');
    } catch {
      return [];
    }
  }

  /**
   * Adds one, or changes the one with that id. `image`: a path in the repo for its image (an agent
   * gives it that way), or "" to take it off; the panel uploads it with setLinkImage instead.
   */
  setLink(raw: Record<string, unknown>, by: string): { link: BarLink; added: boolean } {
    const { list, link, added } = upsertLink(this.links(), raw, by);
    if (link.imageOnly && !link.image && !(typeof raw.image === 'string' && raw.image.trim())) throw new BusError('«solo la imagen» necesita una imagen');
    this.setSetting('links', JSON.stringify(list));
    if (typeof raw.image === 'string') {
      if (!raw.image.trim()) this.setLinkImage(link.id, null);
      else {
        const [c] = this.checkRepoImages([raw.image]);
        this.setLinkImage(link.id, readFileSync(c.real));
      }
    }
    return { link: this.links().find((l) => l.id === link.id)!, added };
  }

  /** Where the links' images are, by the project's database. */
  private linksDir(): string {
    return join(dirname(this.config.db), 'links');
  }

  /** Puts (or with null, takes off) a link's image: PNG, JPEG, GIF or WebP, up to 512 KB. */
  setLinkImage(id: string, data: Buffer | null): BarLink {
    const list = this.links();
    const l = list.find((x) => x.id === id);
    if (!l) throw new BusError(`no hay ningún enlace «${id}»: mira list_links`);
    const old = l.image ? join(this.linksDir(), l.image) : null;
    if (data) {
      const kind = linkImageType(data);
      if (!kind) throw new BusError('la imagen tiene que ser PNG, JPEG, GIF o WebP');
      if (data.length > LINK_LIMITS.imageBytes) throw new BusError(`la imagen pesa más de ${LINK_LIMITS.imageBytes / 1024} KB: es para un botón pequeño`);
      mkdirSync(this.linksDir(), { recursive: true });
      // Named by its content: a new image is a new address, so no browser keeps the old one.
      const name = `${id}-${createHash('sha256').update(data).digest('hex').slice(0, 10)}.${kind.ext}`;
      writeFileSync(join(this.linksDir(), name), data);
      l.image = name;
    } else {
      l.image = null;
      l.imageOnly = false;
    }
    if (old && old !== (l.image ? join(this.linksDir(), l.image) : null)) rmSync(old, { force: true });
    this.setSetting('links', JSON.stringify(list));
    return l;
  }

  /** A link's image, for the panel. */
  linkImage(id: string): { data: Buffer; type: string } | null {
    const l = this.links().find((x) => x.id === id);
    if (!l?.image) return null;
    const file = join(this.linksDir(), l.image);
    if (!existsSync(file)) return null;
    const data = readFileSync(file);
    return { data, type: linkImageType(data)?.type ?? 'application/octet-stream' };
  }

  removeLink(id: string): BarLink {
    const list = this.links();
    const l = list.find((x) => x.id === id);
    if (!l) throw new BusError(`no hay ningún enlace «${id}»: mira list_links`);
    if (l.image) rmSync(join(this.linksDir(), l.image), { force: true });
    this.setSetting('links', JSON.stringify(list.filter((x) => x.id !== id)));
    return l;
  }

  // ── Artifacts ────────────────────────────────────────────────────────

  /** The project's artifacts (see artifacts.ts), the newest first. */
  artifacts(): Artifact[] {
    try {
      return JSON.parse(this.setting('artifacts') ?? '[]');
    } catch {
      return [];
    }
  }

  /** Adds one, or changes the one with the same url or id. */
  setArtifact(raw: Record<string, unknown>, by: string): { artifact: Artifact; added: boolean } {
    const { list, artifact, added } = upsertArtifact(this.artifacts(), raw, by);
    this.setSetting('artifacts', JSON.stringify(list));
    return { artifact, added };
  }

  /** Takes one out, by its id or its url. */
  removeArtifact(key: string): Artifact {
    const list = this.artifacts();
    const a = findArtifact(list, key);
    this.setSetting('artifacts', JSON.stringify(list.filter((x) => x.id !== a.id)));
    return a;
  }

  // ── Autopilot ────────────────────────────────────────────────────────

  schedules(filter: { includeFinished?: boolean } = {}): Schedule[] {
    const statuses = filter.includeFinished ? "('active', 'paused', 'finished')" : "('active', 'paused')";
    return this.db
      .prepare(`SELECT * FROM schedules WHERE status IN ${statuses} ORDER BY status = 'active' DESC, next_run_at IS NULL, next_run_at, id`)
      .all()
      .map((r) => toSchedule(r, this.config.timezone));
  }

  schedule(id: number): Schedule {
    const r = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe la programación #${id}`);
    return toSchedule(r, this.config.timezone);
  }

  scheduleRuns(scheduleId: number, limit = 20): ScheduleRun[] {
    return this.db.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?').all(scheduleId, limit).map(toScheduleRun);
  }

  /** Only the person and the planners program tickets, and only with the autopilot on. */
  private assertScheduler(by: string) {
    if (!this.config.autopilot) throw new BusError('el autopilot está desactivado en este proyecto («autopilot»: false)');
    if (by !== HUMAN && !this.config.planners.includes(by)) throw new BusError('solo los planificadores programan tickets');
  }

  /** The ticket a schedule would open, checked with the same rules as create_ticket. */
  private scheduleTemplate(input: ScheduleInput, by: string, base?: ScheduleTemplate): ScheduleTemplate {
    const pick = <T,>(v: T | undefined, b: T) => (v === undefined ? b : v);
    // A recipe: who, what and why come from it unless they are given.
    const recipeId = input.recipe === undefined ? (base?.recipe?.id ?? null) : input.recipe;
    let recipe: ScheduleTemplate['recipe'] = null;
    if (recipeId) {
      const store = new RecipeStore(this);
      const r = store.get(recipeId);
      const params = Object.fromEntries(Object.entries(input.recipe_params ?? base?.recipe?.params ?? {}).map(([k, v]) => [k, String(v)]));
      for (const p of r.params) if (p.required && !params[p.id]?.trim()) throw new BusError(`la receta «${r.name}» necesita «${p.label}» (recipe_params.${p.id})`);
      const first = store.plan(r)[0];
      recipe = { id: r.id, params };
      input = { ...input, to: input.to ?? first.agent ?? by, title: input.title ?? r.name, why: input.why ?? (r.description || `Receta «${r.name}»`) };
    }
    const t: ScheduleTemplate = {
      to: String(pick(input.to, base?.to ?? '')).trim(),
      title: String(pick(input.title, base?.title ?? '')).trim(),
      why: String(pick(input.why, base?.why ?? '')).trim(),
      context: String(pick(input.context, base?.context ?? '') ?? '').trim(),
      doneWhen: (pick(input.done_when, base?.doneWhen ?? []) ?? []).map((c) => String(c).trim()).filter(Boolean),
      limits: String(pick(input.limits, base?.limits ?? '') ?? '').trim(),
      notes: String(pick(input.notes, base?.notes ?? '') ?? '').trim(),
      priority: pick(input.priority, base?.priority ?? 'normal') ?? 'normal',
      images: base?.images ?? [],
      preview: String(pick(input.preview, base?.preview ?? '') ?? '').trim(),
      ...(recipe ? { recipe } : {}),
    };
    if (recipe) return t;
    if (t.preview.length > MAX_SCHEDULE_PREVIEW)
      throw new BusError(`«preview» tiene ${t.preview.length} caracteres (máximo ${MAX_SCHEDULE_PREVIEW}): resúmelo`);
    if (!t.title) throw new BusError('falta «qué»: el título del ticket');
    if (!t.why) throw new BusError('falta «por qué»: el problema o el objetivo detrás del ticket');
    if (!PRIORITIES.includes(t.priority)) throw new BusError(`prioridad inválida: ${t.priority} (alta, normal o baja)`);
    this.assertAgent(t.to);
    if (!canMessage(this.config, by, t.to)) throw new BusError(`«${by}» no puede abrir tickets a «${t.to}»`);
    return t;
  }

  private when(input: ScheduleInput, nowMs: number, base?: When): When {
    const touched = ['at', 'repeat', 'starts_on', 'ends_on'].some((k) => (input as any)[k] !== undefined);
    if (!touched && base) return base;
    const fresh = input.at !== undefined || input.repeat !== undefined;
    try {
      return normalizeWhen(
        {
          at: fresh ? input.at : base?.at,
          repeat: fresh ? input.repeat : base?.repeat && { ...base.repeat, month_days: base.repeat.monthDays },
          starts_on: input.starts_on !== undefined ? input.starts_on : base?.startsOn,
          ends_on: input.ends_on !== undefined ? input.ends_on : base?.endsOn,
        },
        this.config.timezone,
        nowMs,
      );
    } catch (e) {
      if (e instanceof ScheduleError) throw new BusError(e.message);
      throw e;
    }
  }

  private catchUp(v: unknown, base: CatchUp): CatchUp {
    if (v === undefined) return base;
    if (v !== 'once' && v !== 'skip') throw new BusError('catch_up: "once" o "skip"');
    return v;
  }

  createSchedule(input: ScheduleInput, by: string, nowMs = Date.now()): Schedule {
    this.assertScheduler(by);
    const template = this.scheduleTemplate(input, by);
    const when = this.when(input, nowMs);
    const catchUp = this.catchUp(input.catch_up, 'once');
    // Checked before anything is written: a bad path leaves no schedule behind.
    const images = input.images === undefined ? [] : this.checkRepoImages(input.images);
    return this.tx(() => {
      const count = Number(this.db.prepare("SELECT COUNT(*) AS n FROM schedules WHERE status IN ('active', 'paused')").get()!.n);
      if (count >= this.config.limits.maxSchedules)
        throw new BusError(`ya hay ${count} programaciones (máximo ${this.config.limits.maxSchedules}): borra o reutiliza alguna`);
      const anchor = when.startsOn ?? localDate(nowMs, this.config.timezone);
      const next = nextOccurrence(when, this.config.timezone, nowMs, anchor);
      if (next === null) throw new BusError('esa regla no tiene ninguna ocurrencia futura');
      const at = new Date(nowMs).toISOString();
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO schedules (template, rule, anchor, skip_if_open, catch_up, status, created_by, next_run_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
          )
          .run(JSON.stringify(template), JSON.stringify(when), anchor, input.skip_if_open === false ? 0 : 1, catchUp, by, new Date(next).toISOString(), at, at)
          .lastInsertRowid,
      );
      if (images.length) {
        template.images = this.copyChecked(this.scheduleImagesDir(id), images);
        this.db.prepare('UPDATE schedules SET template = ? WHERE id = ?').run(JSON.stringify(template), id);
      }
      return this.schedule(id);
    });
  }

  /** Changes what's given. A new «when» counts from now; tickets already open stay as they are. */
  updateSchedule(id: number, input: ScheduleInput, by: string, nowMs = Date.now()): Schedule {
    this.assertScheduler(by);
    return this.tx(() => {
      const s = this.schedule(id);
      if (s.status === 'deleted') throw new BusError(`la programación #${id} está borrada`);
      if (input.paused === false && s.status === 'paused' && s.pausedBy === HUMAN && by !== HUMAN)
        throw new BusError(`la programación #${id} la pausó la persona: pídele que la reanude`);
      const template = this.scheduleTemplate(input, by, s.template);
      const images = input.images === undefined ? null : this.checkRepoImages(input.images);
      const catchUp = this.catchUp(input.catch_up, s.catchUp);
      const when = this.when(input, nowMs, s.when);
      const whenChanged = JSON.stringify(when) !== JSON.stringify(s.when);
      const anchor = whenChanged ? (when.startsOn ?? localDate(nowMs, this.config.timezone)) : s.anchor;
      let next = s.nextRunAt;
      let status = s.status;
      if (whenChanged || (s.status === 'paused' && input.paused === false)) {
        const n = nextOccurrence(when, this.config.timezone, nowMs, anchor);
        if (n === null && whenChanged) throw new BusError('esa regla no tiene ninguna ocurrencia futura');
        next = n === null ? null : new Date(n).toISOString();
        if (status === 'finished') status = 'active';
      }
      let pausedBy = s.pausedBy;
      if (input.paused === true && status !== 'finished') (status = 'paused'), (pausedBy = by);
      if (input.paused === false && status === 'paused') (status = next ? 'active' : 'finished'), (pausedBy = null);
      // New images replace the old ones: copied now, so what's seen is what will open.
      if (images) template.images = this.copyChecked(this.scheduleImagesDir(id), images);
      this.db
        .prepare(
          `UPDATE schedules SET template = ?, rule = ?, anchor = ?, skip_if_open = ?, catch_up = ?, status = ?, paused_by = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          JSON.stringify(template), JSON.stringify(when), anchor,
          (input.skip_if_open ?? s.skipIfOpen) ? 1 : 0, catchUp,
          status, pausedBy, next, new Date(nowMs).toISOString(), id,
        );
      if (images) this.removeUnused(this.scheduleImagesDir(id), template.images);
      return this.schedule(id);
    });
  }

  /** Stops it for good. Its history stays, and its tickets keep pointing at it. */
  deleteSchedule(id: number, by: string, reason: string) {
    this.assertScheduler(by);
    const s = this.schedule(id);
    if (s.status === 'deleted') throw new BusError(`la programación #${id} ya está borrada`);
    this.db
      .prepare("UPDATE schedules SET status = 'deleted', next_run_at = NULL, deleted_reason = ?, updated_at = ? WHERE id = ?")
      .run(`${by === HUMAN ? 'La persona' : `«${by}»`}: ${reason.trim() || 'sin motivo'}`, now(), id);
  }

  /** The panel's «Lanzar ahora»: its ticket now, whether or not the last one is open. The rule doesn't move. */
  runScheduleNow(id: number, nowMs = Date.now()): Ticket {
    this.assertScheduler(HUMAN);
    return this.tx(() => {
      const s = this.schedule(id);
      if (s.status === 'deleted') throw new BusError(`la programación #${id} está borrada`);
      return this.openScheduled(s, nowMs, 'manual', nowMs);
    });
  }

  /**
   * Opens the tickets that are due. Runs on every dispatcher tick. Nothing while the project is
   * paused: what falls in a pause is late when it resumes, like with the computer off.
   * Returns how many schedules it handled.
   */
  fireDueSchedules(nowMs = Date.now()): number {
    if (!this.config.autopilot || this.isPaused()) return 0;
    const due = this.db
      .prepare("SELECT * FROM schedules WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at")
      .all(new Date(nowMs).toISOString())
      .map((r) => toSchedule(r, this.config.timezone));
    for (const s of due) this.tx(() => this.fire(this.schedule(s.id), nowMs));
    return due.length;
  }

  private fire(s: Schedule, nowMs: number) {
    const record = (dueMs: number, outcome: ScheduleOutcome, ticketId: number | null, note: string | null) =>
      this.recordScheduleRun(s.id, dueMs, outcome, ticketId, note, nowMs);
    const tz = this.config.timezone;
    // Every occurrence up to now: one if it's on time, several after a long gap.
    const missed: number[] = [];
    let t: number | null = Date.parse(s.nextRunAt!);
    while (t !== null && t <= nowMs && missed.length < 1000) {
      missed.push(t);
      t = nextOccurrence(s.when, tz, t, s.anchor);
    }
    while (t !== null && t <= nowMs) t = nextOccurrence(s.when, tz, t, s.anchor);
    const latest = missed[missed.length - 1];
    const tolerance = s.catchUp === 'once' ? this.config.limits.scheduleCatchUpHours * 3_600_000 : SKIP_TOLERANCE_MS;
    const onTime = nowMs - latest <= tolerance;
    const skipped = onTime ? missed.slice(0, -1) : missed;
    if (skipped.length)
      record(skipped[0], 'skipped_late', null,
        skipped.length === 1
          ? 'Foreman no estaba en marcha (o el proyecto estaba en pausa) a esa hora.'
          : `${skipped.length} ocurrencias, hasta el ${formatLocal(skipped[skipped.length - 1], tz)}, con Foreman parado o en pausa.`);
    if (onTime) {
      const last = s.lastTicketId ? this.ticketOrNull(s.lastTicketId) : null;
      const opened = this.countScheduleRuns('opened', startOfLocalDay(nowMs, tz));
      if (s.skipIfOpen && last && last.status !== 'done') {
        record(latest, 'skipped_open', last.id, `#${last.id} sigue abierto.`);
        this.addMessage(last.id, 'system', 'system', `El autopilot se ha saltado la ocurrencia del ${formatLocal(latest, tz)} de la programación #${s.id}: este ticket sigue abierto.`);
      } else if (opened >= this.config.limits.maxScheduledPerDay) {
        record(latest, 'skipped_limit', null, `Ya se han abierto ${opened} tickets programados hoy (limits.maxScheduledPerDay).`);
      } else {
        try {
          this.openScheduled(s, latest, 'opened', nowMs);
        } catch (e) {
          if (!(e instanceof BusError)) throw e;
          record(latest, 'failed', null, e.message);
        }
      }
    }
    this.db
      .prepare('UPDATE schedules SET next_run_at = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(t === null ? null : new Date(t).toISOString(), t === null ? 'finished' : 'active', new Date(nowMs).toISOString(), s.id);
  }

  private openScheduled(s: Schedule, dueMs: number, outcome: 'opened' | 'manual', nowMs: number): Ticket {
    const tz = this.config.timezone;
    const tpl = s.template;
    if (tpl.recipe) return this.openScheduledRecipe(s, dueMs, outcome, nowMs);
    const t = this.createTicket({
      from: s.createdBy,
      to: tpl.to,
      title: `${tpl.title} · ${shortLocalDate(dueMs, tz)}`,
      why: tpl.why,
      context: tpl.context,
      doneWhen: tpl.doneWhen,
      limits: tpl.limits,
      notes: tpl.notes,
      priority: tpl.priority,
    });
    const schedule: TicketSchedule = { id: s.id, due: new Date(dueMs).toISOString(), rule: s.rule, ...(tpl.preview ? { preview: tpl.preview } : {}) };
    this.db.prepare('UPDATE tickets SET schedule = ? WHERE id = ?').run(JSON.stringify(schedule), t.id);
    if (tpl.images.length) this.update(t.id, { attachments: JSON.stringify(this.copyScheduleImages(t.id, tpl.images)) });
    this.addMessage(t.id, 'system', 'system',
      outcome === 'manual' ? `Abierto a mano desde la programación #${s.id} (${s.rule}).` : `Abierto por el autopilot: programación #${s.id} (${s.rule}).`);
    this.db.prepare('UPDATE schedules SET last_ticket_id = ?, updated_at = ? WHERE id = ?').run(t.id, now(), s.id);
    this.recordScheduleRun(s.id, dueMs, outcome, t.id, null, nowMs);
    return this.ticket(t.id);
  }

  /** An occurrence that runs a recipe: its tickets carry the schedule; the last one is the one it watches. */
  private openScheduledRecipe(s: Schedule, dueMs: number, outcome: 'opened' | 'manual', nowMs: number): Ticket {
    const { tickets } = new RecipeStore(this).run(s.template.recipe!.id, s.template.recipe!.params, {}, s.createdBy);
    const schedule: TicketSchedule = { id: s.id, due: new Date(dueMs).toISOString(), rule: s.rule };
    for (const t of tickets) {
      this.db.prepare('UPDATE tickets SET schedule = ? WHERE id = ?').run(JSON.stringify(schedule), t.id);
      this.addMessage(t.id, 'system', 'system', `${outcome === 'manual' ? 'Abierto a mano desde' : 'Abierto por el autopilot:'} la programación #${s.id} (${s.rule}), que lanza la receta «${s.template.title}».`);
    }
    const last = tickets.at(-1)!;
    this.db.prepare('UPDATE schedules SET last_ticket_id = ?, updated_at = ? WHERE id = ?').run(last.id, now(), s.id);
    this.recordScheduleRun(s.id, dueMs, outcome, last.id, `Receta: ${tickets.map((t) => `#${t.id}`).join(', ')}`, nowMs);
    return this.ticket(last.id);
  }

  private recordScheduleRun(scheduleId: number, dueMs: number, outcome: ScheduleOutcome, ticketId: number | null, note: string | null, nowMs: number) {
    this.db
      .prepare('INSERT INTO schedule_runs (schedule_id, due_at, at, outcome, ticket_id, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run(scheduleId, new Date(dueMs).toISOString(), new Date(nowMs).toISOString(), outcome, ticketId, note);
  }

  private countScheduleRuns(outcome: ScheduleOutcome, sinceMs: number): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM schedule_runs WHERE outcome = ? AND at >= ?').get(outcome, new Date(sinceMs).toISOString())!.n);
  }

  /**
   * The occurrences of every schedule from one local day to another, both included, in order.
   * What already happened comes from the history; what's to come, from each rule (from its next
   * occurrence if it's active, from now if it's paused). Deleted schedules don't show.
   */
  calendar(from: string, to: string, nowMs = Date.now()): CalendarOccurrence[] {
    if (!isDate(from) || !isDate(to)) throw new BusError('from y to: fechas "YYYY-MM-DD"');
    if (to < from) throw new BusError('to es anterior a from');
    if (to > addDays(from, MAX_CALENDAR_DAYS - 1)) throw new BusError(`como mucho ${MAX_CALENDAR_DAYS} días de una vez`);
    const tz = this.config.timezone;
    const startMs = zonedToUtc(from, '00:00', tz);
    const endMs = zonedToUtc(addDays(to, 1), '00:00', tz);
    const item = (scheduleId: number, ms: number, state: CalendarOccurrence['state'], ticketId: number | null, note: string | null): CalendarOccurrence => {
      const d = new Date(ms);
      return {
        scheduleId, at: d.toISOString(), date: localDate(ms, tz),
        time: d.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
        state, ticketId, note,
      };
    };
    const out = this.db
      .prepare(
        `SELECT r.* FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
         WHERE s.status != 'deleted' AND r.due_at >= ? AND r.due_at < ? ORDER BY r.due_at, r.id`,
      )
      .all(new Date(startMs).toISOString(), new Date(endMs).toISOString())
      .map(toScheduleRun)
      .map((r) => item(r.scheduleId, Date.parse(r.dueAt), r.outcome, r.ticketId, r.note));
    for (const s of this.schedules()) {
      const after = s.status === 'paused' ? nowMs : s.nextRunAt ? Date.parse(s.nextRunAt) - 1 : null;
      if (after === null) continue;
      for (const ms of occurrencesBetween(s.when, tz, Math.max(after, startMs - 1), endMs, s.anchor))
        out.push(item(s.id, ms, s.status === 'paused' ? 'paused' : 'upcoming', null, null));
    }
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.scheduleId - b.scheduleId);
  }

  // ── Loop ─────────────────────────────────────────────────────────────

  /** The person's standing order for this project, or null if there is none. */
  loop(): Loop | null {
    const v = this.setting('loop');
    return v ? JSON.parse(v) : null;
  }

  private setLoop(loop: Loop) {
    this.setSetting('loop', JSON.stringify({ ...loop, updatedAt: now() }));
  }

  /** Writes the standing order and switches it on. Editing it keeps the diary. */
  saveLoop(input: LoopInput): Loop {
    if (!this.config.loopAgent) throw new BusError('este proyecto no tiene agente de loop (loopAgent)');
    const old = this.loop();
    const goal = (input.goal ?? old?.goal ?? '').trim();
    if (!goal) throw new BusError('falta el objetivo del encargo');
    const endsOn = input.endsOn === undefined ? (old?.endsOn ?? null) : input.endsOn || null;
    if (endsOn && !isDate(endsOn)) throw new BusError('la fecha de fin va como YYYY-MM-DD');
    const pct = Number(input.fiveHourPercent ?? old?.fiveHourPercent ?? LOOP_DEFAULTS.fiveHourPercent);
    if (!Number.isInteger(pct) || pct < 10 || pct > 90) throw new BusError('el tope de la ventana de 5 h va del 10 al 90 %');
    const perTurn = Number(input.ticketsPerTurn ?? old?.ticketsPerTurn ?? LOOP_DEFAULTS.ticketsPerTurn);
    if (!Number.isInteger(perTurn) || perTurn < 1 || perTurn > 10) throw new BusError('los tickets por turno van de 1 a 10');
    let metric: LoopMetric | null;
    try {
      metric = input.metric === undefined ? (old?.metric ?? null) : checkMetric(input.metric);
    } catch (e) {
      throw new BusError((e as Error).message);
    }
    // A new or changed metric is measured again before the next turn.
    if (JSON.stringify(metric) !== JSON.stringify(old?.metric ?? null)) this.db.exec('DELETE FROM loop_measures');
    const at = now();
    const loop: Loop = {
      goal,
      doneWhen: (input.doneWhen ?? old?.doneWhen ?? '').trim(),
      limits: (input.limits ?? old?.limits ?? '').trim(),
      endsOn,
      fiveHourPercent: pct,
      ticketsPerTurn: perTurn,
      metric,
      status: 'active',
      reason: null,
      pausedBy: null,
      wakeAt: old?.status === 'active' ? old.wakeAt : null,
      skipWait: false,
      since: old?.status === 'active' ? old.since : at,
      createdAt: old?.createdAt ?? at,
      updatedAt: at,
    };
    this.setLoop(loop);
    return loop;
  }

  /** The panel's buttons. «now» skips the waits on the next check, never the budget. */
  loopAction(action: 'pause' | 'resume' | 'stop' | 'now'): Loop {
    const loop = this.loop();
    if (!loop) throw new BusError('no hay encargo');
    const next: Loop =
      action === 'pause'
        ? { ...loop, status: 'paused', pausedBy: 'human', reason: 'Lo has pausado tú.' }
        : action === 'resume'
          ? { ...loop, status: 'active', pausedBy: null, reason: null, since: now() }
          : action === 'stop'
            ? { ...loop, status: 'stopped', pausedBy: null, reason: 'Lo has parado tú.', wakeAt: null }
            : { ...loop, wakeAt: null, skipWait: true };
    if (action === 'now' && loop.status !== 'active') throw new BusError('el loop no está activo');
    this.tx(() => {
      this.setLoop(next);
      const turn = this.openLoopTurn();
      if (action === 'stop' && turn) this.closeTicket({ ticketId: turn.id, body: 'Loop parado desde el panel.' });
    });
    return this.loop()!;
  }

  loopMeasures(limit = 30): LoopMeasure[] {
    return this.db
      .prepare('SELECT * FROM loop_measures ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r) => ({ id: Number(r.id), at: String(r.at), value: r.value == null ? null : Number(r.value), ok: !!r.ok, output: String(r.output ?? '') }));
  }

  /**
   * What serve measured (the metric's command, run like a check). Reaching the target ends the
   * loop; a failed measure is kept, and the next turn sees why.
   */
  recordMeasure(result: { ok: boolean; output: string }, nowMs = Date.now()): LoopMeasure {
    const loop = this.loop();
    const value = result.ok ? lastNumber(result.output) : null;
    const ok = result.ok && value !== null;
    const at = new Date(nowMs).toISOString();
    this.db.prepare('INSERT INTO loop_measures (at, value, ok, output) VALUES (?, ?, ?, ?)').run(at, value, ok ? 1 : 0, result.output.slice(-2000));
    this.db.exec('DELETE FROM loop_measures WHERE id NOT IN (SELECT id FROM loop_measures ORDER BY id DESC LIMIT 200)');
    if (loop?.metric && loop.status === 'active' && ok && reached(loop.metric, value!)) {
      const m = loop.metric;
      this.setLoop({
        ...loop,
        status: 'done',
        reason: `Objetivo alcanzado: «${m.name}» está en ${showValue(value!, m.unit)} (meta: ${m.better === 'lower' ? '≤' : '≥'} ${showValue(m.target, m.unit)}).`,
        wakeAt: null,
      });
    }
    return this.loopMeasures(1)[0];
  }

  loopTurns(limit = 30): LoopTurn[] {
    return this.db
      .prepare('SELECT * FROM loop_turns ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r: Record<string, any>) => ({
        id: r.id,
        ticketId: r.ticket_id,
        openedAt: r.opened_at,
        decidedAt: r.decided_at,
        decision: r.decision,
        reason: r.reason,
        wakeAt: r.wake_at,
        tickets: JSON.parse(r.tickets),
        fiveHour: r.five_hour,
        sevenDay: r.seven_day,
      }));
  }

  private openLoopTurn(): Ticket | null {
    const r = this.db.prepare("SELECT * FROM tickets WHERE loop_turn IS NOT NULL AND status != 'done' ORDER BY id DESC LIMIT 1").get();
    return r ? toTicket(r) : null;
  }

  private openLoopWork(): Ticket[] {
    return this.db.prepare("SELECT * FROM tickets WHERE from_loop IS NOT NULL AND status != 'done' ORDER BY id").all().map(toTicket);
  }

  /** Whether a turn can open now, and if not, the first thing in the way. Cheap: no agent runs. */
  loopGate(nowMs = Date.now()): LoopGate {
    const at = (ms: number) => formatLocal(ms, this.config.timezone);
    const loop = this.loop();
    if (!this.config.loopAgent) return { open: false, why: 'Este proyecto no tiene agente de loop.' };
    if (!loop) return { open: false, why: 'Todavía no hay encargo.' };
    if (loop.status !== 'active') return { open: false, why: loop.reason ?? 'El loop no está activo.' };
    if (this.isPaused()) return { open: false, why: 'El proyecto está en pausa.' };
    const turn = this.openLoopTurn();
    if (turn)
      return { open: false, why: turn.status === 'waiting' ? `Esperando tu respuesta en el turno #${turn.id}.` : `Turno en curso: #${turn.id}.` };
    const work = this.openLoopWork();
    if (work.length) return { open: false, why: `Esperando a que terminen ${work.map((t) => `#${t.id}`).join(', ')}.` };
    if (!loop.skipWait) {
      if (loop.wakeAt && Date.parse(loop.wakeAt) > nowMs) return { open: false, why: `El último turno pidió esperar: vuelve a mirar ${at(Date.parse(loop.wakeAt))}.` };
      const last = this.db.prepare('SELECT COALESCE(decided_at, opened_at) AS at FROM loop_turns ORDER BY id DESC LIMIT 1').get()?.at;
      if (last && nowMs - Date.parse(String(last)) < LOOP_MIN_GAP_MS)
        return { open: false, why: `Entre turnos pasan al menos 15 minutos: vuelve a mirar ${at(Date.parse(String(last)) + LOOP_MIN_GAP_MS)}.` };
    }
    if (loop.metric) {
      const last = this.loopMeasures(1)[0];
      if (!last || nowMs - Date.parse(last.at) > LOOP_MEASURE_FRESH_MS) return { open: false, why: `Midiendo «${loop.metric.name}».`, measureStale: true };
    }
    const quota = this.quota();
    if (!quota || nowMs - Date.parse(quota.at) > LOOP_QUOTA_FRESH_MS) return { open: false, why: 'Comprobando la cuota del plan.', quotaStale: true };
    const budget = budgetBlock(quota, loop.fiveHourPercent, nowMs, at);
    if (budget) return { open: false, why: budget };
    return { open: true, why: 'Listo para un turno.' };
  }

  /**
   * The dispatcher's heartbeat for the loop: applies the end date and the brakes, and opens a
   * turn when the gate lets it. True when something changed.
   */
  loopTick(nowMs = Date.now()): boolean {
    const loop = this.loop();
    if (!loop || loop.status !== 'active' || !this.config.loopAgent) return false;
    if (loop.endsOn && localDate(nowMs, this.config.timezone) > loop.endsOn) {
      this.setLoop({ ...loop, status: 'done', reason: `Ha llegado la fecha de fin (${loop.endsOn}).`, wakeAt: null });
      return true;
    }
    const brake = this.loopBrake(loop);
    if (brake) {
      this.pauseLoop(brake);
      return true;
    }
    if (!this.loopGate(nowMs).open) return false;
    this.openTurn(loop, nowMs);
    return true;
  }

  private pauseLoop(reason: string) {
    const loop = this.loop();
    if (loop?.status === 'active') this.setLoop({ ...loop, status: 'paused', pausedBy: 'bus', reason });
  }

  /** Too many failures, or work turns that closed nothing well: stop and let the person look. */
  private loopBrake(loop: Loop): string | null {
    const closed = this.db
      .prepare("SELECT id, outcome FROM tickets WHERE from_loop IS NOT NULL AND status = 'done' AND updated_at >= ? ORDER BY updated_at DESC LIMIT ?")
      .all(loop.since, LOOP_FAILURES_IN_A_ROW);
    if (closed.length === LOOP_FAILURES_IN_A_ROW && closed.every((r) => r.outcome === 'failed'))
      return `Los últimos ${LOOP_FAILURES_IN_A_ROW} tickets del loop han fallado (${closed.map((r) => `#${r.id}`).join(', ')}). Míralos antes de reanudar.`;
    const turns = this.loopTurns(LOOP_STALLED_TURNS).filter((t) => t.decidedAt && t.decidedAt >= loop.since);
    if (turns.length < LOOP_STALLED_TURNS || turns.some((t) => t.decision !== 'work')) return null;
    const tickets = turns.flatMap((t) => t.tickets).map((id) => this.ticketOrNull(id));
    if (tickets.some((t) => !t || t.status !== 'done' || t.outcome === 'done')) return null;
    return `${LOOP_STALLED_TURNS} turnos de trabajo seguidos sin cerrar bien ninguno de sus tickets. Mira qué pasa antes de reanudar.`;
  }

  /** The metric and how it has gone, for a turn. */
  private metricLine(m: LoopMetric): string {
    const measures = this.loopMeasures(8);
    const last = measures[0];
    const goal = `${m.better === 'lower' ? '≤' : '≥'} ${showValue(m.target, m.unit)}`;
    const now = !last ? 'todavía sin medir' : last.ok ? `ahora ${showValue(last.value!, m.unit)}` : `la última medida ha fallado:\n\n  \`\`\`\n${last.output.split('\n').slice(-15).map((l) => `  ${l}`).join('\n')}\n  \`\`\``;
    const trend = measures.filter((x) => x.ok).reverse().map((x) => showValue(x.value!, m.unit));
    return (
      `- **Objetivo medible «${m.name}»:** \`${m.command}\` (cuenta el último número que imprime). Meta: ${goal}; ${now}.` +
      (trend.length > 1 ? ` Evolución (de antigua a reciente): ${trend.join(' → ')}.` : '') +
      ' Elige el trabajo que más lo mueva; si la medida falla o no mide lo que debe, arreglarla es lo primero.'
    );
  }

  private openTurn(loop: Loop, nowMs: number): Ticket {
    const agent = this.config.loopAgent!;
    const tz = this.config.timezone;
    const at = (ms: number) => formatLocal(ms, tz);
    const quota = this.quota();
    const pct = (w: Quota['fiveHour']) => (w ? Math.round(w.utilization * 100) : null);
    const window = (w: Quota['fiveHour']) => (w ? `al ${pct(w)} %${w.resetsAt ? ` (se reinicia ${at(Date.parse(w.resetsAt))})` : ''}` : 'sin datos');
    const pace = quota?.sevenDay?.resetsAt ? weeklyPace(quota.sevenDay.resetsAt, nowMs).allowed : null;
    const line = (t: Ticket) => `- #${t.id} [${t.status}${t.outcome ? ` · ${t.outcome}` : ''}] → ${t.owner}: ${t.title}`;
    const turns = this.loopTurns(5).reverse();
    const ours = this.db.prepare('SELECT * FROM tickets WHERE from_loop IS NOT NULL ORDER BY id DESC LIMIT 15').all().map(toTicket).reverse();
    const board = this.db
      .prepare("SELECT * FROM tickets WHERE status != 'done' AND from_loop IS NULL AND loop_turn IS NULL ORDER BY id DESC LIMIT 20")
      .all()
      .map(toTicket);
    const sources = [
      `TODO: ${this.config.todoFile}`,
      ...(this.config.specs.length ? [`especificaciones: ${this.config.specs.join(', ')}`] : []),
      ...(this.config.guide ? [`guía del proyecto: ${this.config.guide}`] : []),
    ];
    const spec: TicketSpec = {
      why: `Eres el loop de este proyecto: decide qué conviene hacer ahora para avanzar en el encargo de la persona, y cómo.\n\n**Encargo:** ${loop.goal}`,
      context: [
        `- **Cumplido cuando:** ${loop.doneWhen || (loop.metric ? 'cuando la medida llegue a la meta (Foreman lo detecta solo).' : 'no lo ha dicho; juzga tú cuándo está cumplido el objetivo.')}`,
        ...(loop.metric ? [this.metricLine(loop.metric)] : []),
        `- **Límites del encargo:** ${loop.limits || 'ninguno aparte de los de este ticket.'}`,
        `- **Cuota del plan:** ventana de 5 h ${window(quota?.fiveHour ?? null)}; el loop para al ${loop.fiveHourPercent} %. ` +
          `Semana ${window(quota?.sevenDay ?? null)}${pace !== null ? `; el ritmo permite ${pace} % hasta hoy` : ''}. Cada ticket gasta cuota: que cada uno valga la pena.`,
        `- **Turnos anteriores:**${turns.length ? '\n' + turns.map((t) => `  - ${at(Date.parse(t.openedAt))} · ${t.decision ?? 'sin decidir'}${t.reason ? `: ${t.reason}` : ''}${t.tickets.length ? ` (abrió ${t.tickets.map((id) => `#${id}`).join(', ')})` : ''}`).join('\n') : ' este es el primero.'}`,
        `- **Tickets que ha abierto el loop:**${ours.length ? '\n' + ours.map((t) => `  ${line(t)}`).join('\n') : ' ninguno todavía.'}`,
        `- **Abierto ahora en el tablero** (no lo dupliques):${board.length ? '\n' + board.map((t) => `  ${line(t)}`).join('\n') : ' nada.'}`,
        `- **Dónde mirar:** ${sources.join('; ')}.`,
      ].join('\n'),
      doneWhen: ['Has cerrado este turno con loop_decide, o has preguntado a la persona con ask_human porque necesitas una decisión suya.'],
      limits:
        `No despliegues ni pidas deploys. Como mucho ${loop.ticketsPerTurn} tickets en este turno. ` +
        'No hagas aquí el trabajo: investiga lo que necesites para decidir, y el trabajo va en los tickets.',
      notes: [
        'Cierra con loop_decide:',
        `- **work:** abre de 1 a ${loop.ticketsPerTurn} tickets que hagan avanzar el encargo ahora, con el estándar de ticket y a quien le toca (who_owns). Mejor tickets que se cierren en una ejecución. El siguiente turno llega cuando se cierren todos.`,
        '- **wait:** si ahora no toca nada (falta algo de fuera, conviene esperar a otro trabajo, no compensa gastar cuota), con wait_minutes.',
        '- **done:** si el encargo está cumplido. reason es el resumen para la persona.',
      ].join('\n'),
    };
    return this.tx(() => {
      const createdAt = now();
      const turnId = Number(
        this.db
          .prepare('INSERT INTO loop_turns (opened_at, five_hour, seven_day) VALUES (?, ?, ?)')
          .run(createdAt, pct(quota?.fiveHour ?? null), pct(quota?.sevenDay ?? null)).lastInsertRowid,
      );
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO tickets (title, body, spec, priority, from_agent, owner, status, depth, loop_turn, created_at, updated_at)
             VALUES (?, '', ?, 'alta', ?, ?, 'backlog', 0, ?, ?, ?)`,
          )
          .run(`Turno del loop · ${at(nowMs)}`, JSON.stringify(spec), agent, agent, turnId, createdAt, createdAt).lastInsertRowid,
      );
      this.db.prepare('UPDATE loop_turns SET ticket_id = ? WHERE id = ?').run(id, turnId);
      this.addMessage(id, 'system', 'system', 'Abierto por el loop: hay presupuesto y nada del loop en marcha.');
      this.setLoop({ ...loop, wakeAt: null, skipWait: false });
      return this.ticket(id);
    });
  }

  /** How a turn closes: the planner's decision, applied by the bus. Returns what it did, in words. */
  loopDecide(
    input: { agent: string; ticketId: number; decision: string; reason: string; tickets?: Omit<NewTicket, 'from'>[]; waitMinutes?: number },
    nowMs = Date.now(),
  ): string {
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      if (!t.loopTurn) throw new BusError('loop_decide solo vale en un turno del loop');
      this.assertOwner(t, input.agent);
      if (t.status === 'done') throw new BusError(`el turno #${t.id} ya está cerrado`);
      const reason = input.reason?.trim();
      if (!reason) throw new BusError('falta «reason»: por qué decides esto, en una o dos frases');
      const loop = this.loop();
      if (!loop) throw new BusError('ya no hay encargo: cierra el turno con complete');
      let summary: string;
      let opened: number[] = [];
      let wakeAt: string | null = null;
      if (input.decision === 'work') {
        if (loop.status !== 'active') throw new BusError(`el loop ya no está activo (${loop.reason ?? loop.status}): cierra con decision «wait»`);
        const list = input.tickets ?? [];
        if (!list.length) throw new BusError(`falta «tickets»: con work, de 1 a ${loop.ticketsPerTurn}`);
        if (list.length > loop.ticketsPerTurn) throw new BusError(`como mucho ${loop.ticketsPerTurn} tickets por turno`);
        for (const x of list) {
          if (x.to === this.config.deployAgent) throw new BusError('el loop no despliega: el deploy lo lanza la persona desde el panel');
          const created = this.createTicket({ ...x, doneWhen: x.doneWhen ?? [], from: input.agent, parentId: null });
          this.update(created.id, { from_loop: t.loopTurn });
          this.addMessage(created.id, 'system', 'system', `Abierto por el loop en el turno #${t.id}.`);
          opened.push(created.id);
        }
        summary = `Abre ${opened.map((id) => `#${id}`).join(', ')}. ${reason}`;
      } else if (input.decision === 'wait') {
        const [min, max] = LOOP_WAIT_RANGE_MIN;
        const minutes = Math.min(max, Math.max(min, Math.round(Number(input.waitMinutes ?? LOOP_WAIT_DEFAULT_MIN)) || LOOP_WAIT_DEFAULT_MIN));
        wakeAt = new Date(nowMs + minutes * 60_000).toISOString();
        this.setLoop({ ...loop, wakeAt });
        summary = `Espera ${minutes} min, hasta ${formatLocal(Date.parse(wakeAt), this.config.timezone)}. ${reason}`;
      } else if (input.decision === 'done') {
        this.setLoop({ ...loop, status: 'done', reason, pausedBy: null, wakeAt: null });
        summary = `Encargo cumplido. ${reason}`;
      } else throw new BusError('decision: work, wait o done');
      this.addMessage(t.id, input.agent, 'result', summary);
      this.update(t.id, { status: 'done', outcome: 'done', awaiting: null, wake: 0 });
      this.releaseWaiters(t, 'done', summary);
      this.db
        .prepare('UPDATE loop_turns SET decided_at = ?, decision = ?, reason = ?, wake_at = ?, tickets = ? WHERE id = ?')
        .run(now(), input.decision, reason, wakeAt, JSON.stringify(opened), t.loopTurn);
      return summary;
    });
  }

  ticketOrNull(id: number): Ticket | null {
    const r = this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
    return r ? toTicket(r) : null;
  }

  /** The latest plan usage seen, or null if no run has reported it yet. */
  quota(): Quota | null {
    const v = this.db.prepare("SELECT value FROM settings WHERE key = 'quota'").get()?.value;
    return v ? JSON.parse(String(v)) : null;
  }

  /**
   * The plan window at or over `percent`, if any, so the dispatcher waits for it to reset.
   * A window whose reset time has passed no longer counts: its figure is from before the reset.
   */
  quotaBlock(percent: number | null): { window: 'fiveHour' | 'sevenDay'; pct: number; resetsAt: string | null } | null {
    const quota = this.quota();
    if (!quota || percent === null) return null;
    for (const window of ['sevenDay', 'fiveHour'] as const) {
      const w = quota[window];
      if (!w || (w.resetsAt && Date.parse(w.resetsAt) <= Date.now())) continue;
      const pct = Math.round(w.utilization * 100);
      if (pct >= percent || w.status === 'rejected') return { window, pct, resetsAt: w.resetsAt };
    }
    return null;
  }

  /**
   * The plan's usage is one for every project (the person's subscription), but each project keeps
   * the last figure its own runs saw. `serve` hands every project the freshest one, so one that has
   * been idle doesn't show (or decide on) an old figure. True if it was older.
   */
  adoptQuota(q: Quota): boolean {
    const own = this.quota();
    if (own && own.at >= q.at) return false;
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('quota', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(q));
    return true;
  }

  /** Stores the usage from a `rate_limit_event` of `claude -p --output-format stream-json`. */
  setQuota(info: any) {
    const windows = info?.unifiedWindows ?? {};
    const win = (w: any): QuotaWindow | null =>
      w && typeof w.utilization === 'number'
        ? { utilization: w.utilization, resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null, status: String(w.status ?? '') }
        : null;
    const quota: Quota = { fiveHour: win(windows.five_hour), sevenDay: win(windows.seven_day), at: now() };
    if (!quota.fiveHour && !quota.sevenDay) return;
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('quota', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(quota));
  }

  // ── Writes shared by agents and the human ────────────────────────────

  /** «Revisión» on a closed ticket: noted on it, with the Chat conversation that got it. */
  noteReview(ticketId: number, conversationId: number, note: string) {
    const t = this.ticket(ticketId);
    if (t.status !== 'done') throw new BusError(`el ticket #${t.id} no está cerrado: aún no hay nada que revisar`);
    this.addMessage(t.id, HUMAN, 'note', `Se lo he pasado al Chat para que lo revise: [ver la conversación](#/chat/c/${conversationId}).${note ? `\n\n${note}` : ''}`);
  }

  private addMessage(ticketId: number, author: string, kind: MessageKind, body: string, options?: string[], meta?: unknown, images?: Attachment[]) {
    const at = now();
    this.db
      .prepare('INSERT INTO messages (ticket_id, author, kind, body, options, meta, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ticketId, author, kind, body, options?.length ? JSON.stringify(options) : null, meta ? JSON.stringify(meta) : null, images?.length ? JSON.stringify(images) : null, at);
    this.db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(at, ticketId);
  }

  message(id: number): Message {
    const r = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el mensaje ${id}`);
    return toMessage(r);
  }

  private update(id: number, fields: Record<string, string | number | null>) {
    const keys = Object.keys(fields);
    this.db
      .prepare(`UPDATE tickets SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => fields[k]), now(), id);
  }

  /**
   * What a plugin has to tell the ticket that asked it for something (specs/plugins.md): a note
   * from the system, or with `wake`, the person's words that its agent has to act on (a post she
   * turned down, with why). Waking reopens a closed ticket and answers one that waits.
   */
  pluginNote(ticketId: number, body: string, wake: boolean) {
    this.tx(() => {
      const t = this.ticketOrNull(ticketId);
      if (!t) return;
      if (!wake) return void this.addMessage(t.id, 'system', 'system', body);
      this.addMessage(t.id, HUMAN, 'note', body);
      const go = t.sessionId ? { status: 'doing', wake: 1, awaiting: null, runs_since_human: 0, check_backs: 0 } : { status: 'backlog', wake: 0, awaiting: null, runs_since_human: 0, check_backs: 0 };
      if (t.status === 'done') this.update(t.id, { ...go, outcome: null, archived_at: null });
      else if (t.status === 'waiting') this.update(t.id, go);
      else this.wake(t);
    });
  }

  /** Something new reached a ticket an agent is working on: run it again. */
  private wake(t: Ticket) {
    if (t.status === 'doing') this.update(t.id, { wake: 1, awaiting: null });
  }

  private openChildren(ticketId: number): number {
    return Number(
      this.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE parent_id = ? AND status != 'done'").get(ticketId)!.n,
    );
  }

  /** Most tickets one ticket can wait on at once. */
  static readonly MAX_WAITS = 10;

  /**
   * Checks the tickets `waiter` would wait on (null: a ticket not created yet) and returns them
   * sorted and without repeats. They have to exist and be open, and none may already wait, through
   * any chain of waits or subtickets, on `waiter`: that would be a deadlock.
   */
  private checkWaits(waiter: number | null, ids: unknown): number[] {
    if (!Array.isArray(ids) || !ids.length) throw new BusError('di a qué tickets esperas: una lista de números');
    const list = [...new Set(ids.map(Number))].sort((a, b) => a - b);
    if (list.some((n) => !Number.isInteger(n) || n <= 0)) throw new BusError('los tickets se dicen por su número: [12, 15]');
    if (list.length > Bus.MAX_WAITS) throw new BusError(`como mucho ${Bus.MAX_WAITS} tickets a la vez`);
    for (const id of list) {
      if (id === waiter) throw new BusError('un ticket no puede esperarse a sí mismo');
      const t = this.ticketOrNull(id);
      if (!t) throw new BusError(`no existe el ticket #${id}`);
      if (t.status === 'done') throw new BusError(`el ticket #${id} ya está cerrado: no hay que esperarlo`);
    }
    if (waiter !== null) {
      // What each open ticket waits on: its own waits and its open subtickets.
      const next = (id: number) => {
        const t = this.ticketOrNull(id);
        if (!t || t.status === 'done') return [];
        const children = this.db.prepare("SELECT id FROM tickets WHERE parent_id = ? AND status != 'done'").all(id).map((r) => Number(r.id));
        return [...t.waitFor, ...children];
      };
      const seen = new Set<number>();
      const stack = [...list];
      while (stack.length) {
        const id = stack.pop()!;
        if (id === waiter) throw new BusError(`#${waiter} no puede esperar a esos tickets: alguno ya espera, directa o indirectamente, a #${waiter}`);
        if (seen.has(id)) continue;
        seen.add(id);
        stack.push(...next(id));
      }
    }
    return list;
  }

  /**
   * The owner of a ticket in progress can't go on until other tickets close (not its subtickets:
   * work already on the board). It sleeps until the last one closes, gets their results, and is
   * woken in the same session. The tickets it waits on are worked as usual.
   */
  waitForTickets(input: { agent: string; ticketId: number; tickets: unknown; reason: string }): Ticket {
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      if (t.status !== 'doing') throw new BusError(`solo puedes esperar desde un ticket que estés haciendo, y el #${t.id} está en ${t.status}`);
      if (t.loopTurn) throw new BusError('un turno del loop no espera: ciérralo con loop_decide (wait)');
      const reason = input.reason?.trim();
      if (!reason) throw new BusError('falta «reason»: qué necesitas de esos tickets');
      const list = [...new Set([...t.waitFor, ...this.checkWaits(t.id, input.tickets)])].sort((a, b) => a - b);
      this.addMessage(t.id, input.agent, 'note', `Espera a ${this.ticketList(list)} para seguir: ${reason}`);
      this.update(t.id, { wait_for: JSON.stringify(list), awaiting: 'tickets', wake: 0 });
      return this.ticket(t.id);
    });
  }

  /** Minutes a check_back can wait, at least and at most. */
  static readonly CHECK_BACK_MINUTES: [number, number] = [2, 240];

  /**
   * The owner of a ticket in progress left something running outside its run (an import, a build,
   * a propagation) and has to look at it later before going on. The ticket sleeps without a run
   * slot and wakes in the same session after `minutes`.
   */
  checkBack(input: { agent: string; ticketId: number; minutes: unknown; reason: string }, nowMs = Date.now()): Ticket {
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      if (t.status !== 'doing') throw new BusError(`solo puedes programar una revisión desde un ticket que estés haciendo, y el #${t.id} está en ${t.status}`);
      if (t.loopTurn) throw new BusError('un turno del loop no espera: ciérralo con loop_decide (wait)');
      const reason = input.reason?.trim();
      if (!reason) throw new BusError('falta «reason»: qué vas a revisar y cómo (el log, el proceso, el fichero)');
      const [min, max] = Bus.CHECK_BACK_MINUTES;
      const minutes = Math.round(Number(input.minutes));
      if (!Number.isFinite(minutes) || minutes < min || minutes > max) throw new BusError(`«minutes» entre ${min} y ${max}`);
      const done = Number(this.db.prepare('SELECT check_backs FROM tickets WHERE id = ?').get(t.id)!.check_backs);
      const cap = this.config.limits.maxCheckBacks;
      if (done >= cap)
        throw new BusError(`ya has revisado ${done} veces este ticket (el máximo es ${cap}): cuéntale a la persona con ask_human cómo va y qué esperas`);
      const wakeAt = new Date(nowMs + minutes * 60_000).toISOString();
      this.addMessage(t.id, input.agent, 'note', `Vuelvo a mirar a las ${formatLocal(Date.parse(wakeAt), this.config.timezone)} (en ${minutes} min): ${reason}`);
      this.update(t.id, { awaiting: 'timer', wake: 0, wake_at: wakeAt, check_back: reason, check_backs: done + 1 });
      return this.ticket(t.id);
    });
  }

  /** Wakes the tickets whose check_back is due. Returns how many. */
  wakeDueChecks(nowMs = Date.now()): number {
    const due = this.db
      .prepare("SELECT * FROM tickets WHERE status = 'doing' AND awaiting = 'timer' AND wake_at IS NOT NULL AND wake_at <= ?")
      .all(new Date(nowMs).toISOString())
      .map(toTicket);
    for (const t of due)
      this.tx(() => {
        this.addMessage(t.id, 'system', 'system', `Es la hora de revisar: ${t.checkBack ?? 'lo que dejaste en marcha'}. Si aún no ha terminado, vuelve a programar la revisión con check_back.`);
        // A check isn't a run «without the person» like the others: it's capped by maxCheckBacks instead.
        this.update(t.id, { wake: 1, awaiting: null, wake_at: null, runs_since_human: Math.max(0, t.runsSinceHuman - 1) });
      });
    return due.length;
  }

  /** «#12 «Título» y #15 «Otro»», for messages. */
  private ticketList(ids: number[]): string {
    const one = (id: number) => `#${id} «${this.ticketOrNull(id)?.title ?? '?'}»`;
    return ids.length === 1 ? one(ids[0]) : `${ids.slice(0, -1).map(one).join(', ')} y ${one(ids.at(-1)!)}`;
  }

  /**
   * A ticket closed: tells every ticket that waited on it, with its result, and lets go of those
   * that have nothing left to wait on (one in doing wakes; one in the backlog can start).
   */
  private releaseWaiters(closed: Ticket, outcome: Outcome, summary: string) {
    this.settleReport(closed.id);
    this.tellChatClosed(closed, outcome, summary);
    const label = outcome === 'done' ? 'terminado' : outcome === 'failed' ? 'fallido' : 'cancelado';
    const waiters = this.db
      .prepare("SELECT * FROM tickets WHERE wait_for IS NOT NULL AND status != 'done' AND EXISTS (SELECT 1 FROM json_each(wait_for) WHERE value = ?)")
      .all(closed.id)
      .map(toTicket);
    // A planner's ticket that may only explain (routeToPlanner) closed any way but passToHuman: what it
    // said can't wake the stuck ticket, which goes to the person, with that as its instructions.
    const explainOnly = closed.from === 'system' && closed.title.startsWith(EXPLAIN_TITLE);
    for (const w of waiters) {
      const left = w.waitFor.filter((id) => id !== closed.id && this.ticketOrNull(id)?.status !== 'done');
      if (explainOnly) {
        if (summary.trim()) this.addMessage(w.id, closed.owner, 'instructions', summary.trim());
        this.update(w.id, { wait_for: left.length ? JSON.stringify(left) : null, status: 'waiting', awaiting: 'human', wake: 0 });
        continue;
      }
      this.addMessage(
        w.id,
        'system',
        'result',
        `#${closed.id} «${closed.title}», al que esperaba, ${label}:\n\n${summary}` +
          (left.length ? `\n\nSigue esperando a ${this.ticketList(left)}.` : outcome === 'done' ? '' : '\n\nYa no espera a nada más: decide cómo seguir.'),
      );
      if (left.length) {
        this.update(w.id, { wait_for: JSON.stringify(left) });
        continue;
      }
      this.update(w.id, { wait_for: null });
      // With subtickets still open it keeps sleeping: the last of those wakes it.
      if (w.status === 'doing') this.goOnIfFree(this.ticket(w.id));
    }
    this.releaseSpecWaiters(closed);
  }

  // ── Specifications: working in parallel (specs/especificaciones.md) ──────────────────────────

  /** A ticket in doing that waited on something: it sleeps on what's left, or wakes. */
  private goOnIfFree(t: Ticket) {
    if (t.status !== 'doing') return;
    this.update(
      t.id,
      t.waitFor.length
        ? { awaiting: 'tickets' }
        : this.openChildren(t.id)
          ? { awaiting: 'children' }
          : this.blockingTasks(t.id)
            ? { awaiting: 'task' }
            : t.specWait.length || this.pendingQuestionsFrom(t.id).length
              ? { awaiting: 'spec', wake: 0 }
              : { wake: 1, awaiting: null },
    );
  }

  private toQuestion = (r: Record<string, any>): SpecQuestion => ({
    id: Number(r.id),
    fromTicket: Number(r.from_ticket),
    toTicket: Number(r.to_ticket),
    agent: r.agent,
    questions: r.questions,
    answer: r.answer ?? null,
    answeredBy: r.answered_by ?? null,
    status: r.status,
    forkFailed: !!r.fork_failed,
    createdAt: r.created_at,
    answeredAt: r.answered_at ?? null,
  });

  specQuestion(id: number): SpecQuestion | null {
    const r = this.db.prepare('SELECT * FROM spec_questions WHERE id = ?').get(id);
    return r ? this.toQuestion(r) : null;
  }

  /** Questions about tickets, by who asked, to whom, or all still waiting. */
  specQuestions(filter: { from?: number; to?: number; status?: SpecQuestion['status'] } = {}): SpecQuestion[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.from != null) where.push('from_ticket = ?'), args.push(filter.from);
    if (filter.to != null) where.push('to_ticket = ?'), args.push(filter.to);
    if (filter.status) where.push('status = ?'), args.push(filter.status);
    return this.db
      .prepare(`SELECT * FROM spec_questions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`)
      .all(...args)
      .map(this.toQuestion);
  }

  private pendingQuestionsFrom(ticketId: number) {
    return this.specQuestions({ from: ticketId, status: 'pending' });
  }

  /** The specification as an agent reads it. */
  private contractText(t: Ticket): string {
    return `Especificación de #${t.id} «${t.title}» (${t.owner}, versión ${t.contract!.version}):\n\n${t.contract!.text}`;
  }

  /** Adds a reader to a ticket's specification (it relied on it: told if it changes). */
  private addReader(t: Ticket, reader: number) {
    if (!t.contract || t.contract.readers.includes(reader)) return;
    this.update(t.id, { contract: JSON.stringify({ ...t.contract, readers: [...t.contract.readers, reader] }) });
  }

  /**
   * What a copy of a conversation has to do, for serve: tickets others wait on that have no
   * specification yet, and questions nobody has answered. Only for tickets that already have a
   * conversation (a session) to copy; the rest their agent does on its first turn.
   */
  specWork(): { kind: 'spec' | 'answer'; ticket: Ticket; question: SpecQuestion | null }[] {
    const out: { kind: 'spec' | 'answer'; ticket: Ticket; question: SpecQuestion | null }[] = [];
    const awaited = new Set<number>();
    for (const r of this.db.prepare("SELECT spec_wait FROM tickets WHERE spec_wait IS NOT NULL AND status != 'done'").all())
      for (const n of JSON.parse(String(r.spec_wait))) awaited.add(Number(n));
    for (const n of awaited) {
      const t = this.ticketOrNull(n);
      if (t && t.status !== 'done' && !t.contract && t.sessionId) out.push({ kind: 'spec', ticket: t, question: null });
    }
    for (const q of this.specQuestions({ status: 'pending' })) {
      const t = this.ticketOrNull(q.toTicket);
      if (t && t.status !== 'done' && t.sessionId && !q.forkFailed) out.push({ kind: 'answer', ticket: t, question: q });
    }
    return out;
  }

  /**
   * `waiter` needs the specification of `n`: if it is published, it gets it now (false); if not,
   * `n` is asked for it in its ticket (true: the caller adds `n` to its spec_wait).
   */
  private askForSpec(waiter: Ticket, n: number): boolean {
    const other = this.ticket(n);
    if (other.contract) {
      this.addMessage(waiter.id, 'system', 'result', this.contractText(other));
      this.addReader(other, waiter.id);
      return false;
    }
    this.addMessage(
      n,
      'system',
      'note',
      `#${waiter.id} «${waiter.title}» (${waiter.owner}) trabaja en paralelo contigo y necesita tu especificación para empezar: qué vas a hacer y cómo, con lo que necesita saber (nombres, rutas, formatos, decisiones). Publícala con publish_spec antes de nada; después sigue con lo tuyo.`,
    );
    return true;
  }

  /**
   * The person changes how a ticket waits for another (from the panel): until it closes
   * (`close`, wait_for) or only for its specification (`spec`, spec_wait).
   */
  changeWait(input: { ticketId: number; target: number; mode: 'close' | 'spec' }): Ticket {
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
      const n = Number(input.target);
      const waits = t.waitFor.includes(n) ? 'close' : t.specWait.includes(n) ? 'spec' : null;
      if (!waits) throw new BusError(`el ticket #${t.id} no espera a #${n}`);
      if (waits === input.mode) return t;
      if (input.mode === 'spec') {
        const waitFor = t.waitFor.filter((x) => x !== n);
        const specWait = this.askForSpec(t, n) ? [...t.specWait, n] : t.specWait;
        this.update(t.id, { wait_for: waitFor.length ? JSON.stringify(waitFor) : null, spec_wait: specWait.length ? JSON.stringify(specWait) : null });
        this.addMessage(t.id, HUMAN, 'note', `Ya no espera a que se cierre #${n}: le basta con su especificación${specWait.includes(n) ? '' : ', que ya tiene'}.`);
      } else {
        this.checkWaits(t.id, [n]);
        const specWait = t.specWait.filter((x) => x !== n);
        this.update(t.id, { wait_for: JSON.stringify([...t.waitFor, n]), spec_wait: specWait.length ? JSON.stringify(specWait) : null });
        this.addMessage(t.id, HUMAN, 'note', `Ya no le basta con la especificación de #${n}: espera a que se cierre.`);
      }
      this.goOnIfFree(this.ticket(t.id));
      return this.ticket(t.id);
    });
  }

  /** Tickets that wait for this one's specification. */
  specWaiters(ticketId: number): Ticket[] {
    return this.db
      .prepare("SELECT * FROM tickets WHERE spec_wait IS NOT NULL AND status != 'done' AND EXISTS (SELECT 1 FROM json_each(spec_wait) WHERE value = ?)")
      .all(ticketId)
      .map(toTicket);
  }

  /**
   * Publishes (or changes) a ticket's specification, at once: whoever waited for it is let go now,
   * whoever relied on an earlier version is told (and woken, if it's in doing).
   */
  publishSpec(input: { agent: string; ticketId: number; text: unknown; by?: 'agent' | 'fork' }): Ticket {
    const text = String(input.text ?? '').trim();
    if (!text) throw new BusError('la especificación está vacía: qué vas a hacer y cómo, con lo que otros necesitan saber (nombres, rutas, formatos, decisiones)');
    if (text.length > 20_000) throw new BusError('la especificación es demasiado larga (20.000 caracteres): lo detallado, en un fichero de specs, y aquí lo esencial');
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      if (input.by !== 'fork') this.assertOwner(t, input.agent);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
      const before = t.contract;
      const contract: Contract = { text, version: (before?.version ?? 0) + 1, at: now(), readers: before?.readers ?? [] };
      this.update(t.id, { contract: JSON.stringify(contract) });
      const fresh = this.ticket(t.id);
      if (input.by === 'fork')
        this.addMessage(
          t.id,
          'system',
          'note',
          `Mientras trabajabas, una copia de tu conversación ha publicado tu especificación, porque ${this.ticketList(this.specWaiters(t.id).map((w) => w.id)) || 'otro ticket'} la esperaba:\n\n${text}\n\nRespétala. Si no puedes, cámbiala con publish_spec y explica qué cambia (se avisará a quien la usa).`,
        );
      else this.addMessage(t.id, 'system', 'system', before ? `Especificación cambiada (versión ${contract.version}).` : 'Especificación publicada.');
      // Those that relied on the earlier version: the new one, and a nudge to check it.
      for (const id of before ? before.readers : []) {
        const r = this.ticketOrNull(id);
        if (!r || r.status === 'done') continue;
        this.addMessage(r.id, 'system', 'note', `#${t.id} ha cambiado su especificación. Revisa si afecta a lo que estás haciendo.\n\n${this.contractText(fresh)}`);
        this.wake(r);
      }
      this.releaseSpecWaitersOf(fresh);
      return this.ticket(t.id);
    });
  }

  /** Lets go of the tickets that waited for this one's specification, now that it has one. */
  private releaseSpecWaitersOf(t: Ticket) {
    for (const w of this.specWaiters(t.id)) {
      const left = w.specWait.filter((id) => id !== t.id);
      this.update(w.id, { spec_wait: left.length ? JSON.stringify(left) : null });
      this.addMessage(w.id, 'system', 'result', `${this.contractText(t)}${left.length ? `\n\nSigue esperando la especificación de ${this.ticketList(left)}.` : ''}`);
      this.addReader(this.ticket(t.id), w.id);
      this.goOnIfFree(this.ticket(w.id));
    }
  }

  /** A ticket closed: whoever waited for its specification, or an answer from it, goes on. */
  private releaseSpecWaiters(closed: Ticket) {
    for (const w of this.specWaiters(closed.id)) {
      const left = w.specWait.filter((id) => id !== closed.id);
      this.update(w.id, { spec_wait: left.length ? JSON.stringify(left) : null });
      this.addMessage(w.id, 'system', 'result', `#${closed.id} «${closed.title}» se ha cerrado sin publicar su especificación. Decide con lo que haya (su resultado está en el ticket).`);
      this.goOnIfFree(this.ticket(w.id));
    }
    for (const q of this.specQuestions({ to: closed.id, status: 'pending' })) {
      this.db.prepare("UPDATE spec_questions SET status = 'dropped', answered_at = ? WHERE id = ?").run(now(), q.id);
      this.addMessage(q.fromTicket, 'system', 'result', `#${closed.id} se ha cerrado sin contestar tus preguntas${closed.contract ? `. Su especificación:\n\n${this.contractText(closed)}` : '.'}`);
      this.goOnIfFree(this.ticket(q.fromTicket));
    }
  }

  /**
   * One ticket asks another about its specification. It sleeps until it is answered (or the other
   * closes): an ending of its turn, like wait_for. What's already in the other's specification it
   * gets now, with the question.
   */
  askSpec(input: { agent: string; ticketId: number; target: unknown; questions: unknown }): SpecQuestion {
    const questions = String(input.questions ?? '').trim();
    if (!questions) throw new BusError('di qué necesitas saber: preguntas concretas (A, B, C)');
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      const target = this.ticketOrNull(Number(input.target));
      if (!target) throw new BusError(`no existe el ticket #${input.target}`);
      if (target.id === t.id) throw new BusError('no te puedes preguntar a ti mismo');
      if (target.status === 'done') throw new BusError(`#${target.id} ya está cerrado: mira su resultado con get_ticket`);
      const id = Number(
        this.db.prepare('INSERT INTO spec_questions (from_ticket, to_ticket, agent, questions, created_at) VALUES (?, ?, ?, ?, ?)').run(t.id, target.id, input.agent, questions, now())
          .lastInsertRowid,
      );
      this.addMessage(t.id, input.agent, 'note', `Preguntas a #${target.id} sobre su especificación (P${id}):\n\n${questions}`);
      this.addMessage(
        target.id,
        'system',
        'note',
        `#${t.id} «${t.title}» (${t.owner}) necesita saber esto de tu ticket para trabajar en paralelo (pregunta P${id}):\n\n${questions}\n\nContéstalo con answer_spec (question_id ${id}) antes de seguir con lo tuyo: lo que contestes pasa a tu especificación.`,
      );
      this.update(t.id, { status: 'doing', awaiting: 'spec', wake: 0 });
      return this.specQuestion(id)!;
    });
  }

  /**
   * Answers a question: by the asked ticket's agent (answer_spec), or by a read-only copy of its
   * conversation (`fork`, from serve). The answer goes into its specification and to who asked.
   */
  answerSpec(input: { questionId: number; answer: unknown; agent?: string; by: 'agent' | 'fork' }): SpecQuestion {
    const answer = String(input.answer ?? '').trim();
    if (!answer) throw new BusError('la respuesta está vacía');
    return this.tx(() => {
      const q = this.specQuestion(input.questionId);
      if (!q) throw new BusError(`no existe la pregunta P${input.questionId}`);
      const target = this.ticket(q.toTicket);
      if (input.by === 'agent') this.assertOwner(target, input.agent ?? '');
      if (q.status !== 'pending') throw new BusError(`la pregunta P${q.id} ya está ${q.status === 'answered' ? 'contestada' : 'cerrada'}`);
      this.db.prepare("UPDATE spec_questions SET status = 'answered', answer = ?, answered_by = ?, answered_at = ? WHERE id = ?").run(answer, input.by, now(), q.id);
      // Into the specification: a commitment, not a chat.
      const added = `### Respuesta a #${q.fromTicket} (P${q.id})\n\n> ${q.questions.replace(/\n/g, '\n> ')}\n\n${answer}`;
      const contract: Contract = target.contract
        ? { ...target.contract, text: `${target.contract.text}\n\n${added}`, version: target.contract.version + 1, at: now() }
        : { text: added, version: 1, at: now(), readers: [] };
      if (!contract.readers.includes(q.fromTicket)) contract.readers = [...contract.readers, q.fromTicket];
      this.update(target.id, { contract: JSON.stringify(contract) });
      if (input.by === 'fork')
        this.addMessage(
          target.id,
          'system',
          'note',
          `Mientras trabajabas, una copia de tu conversación ha contestado en tu nombre a #${q.fromTicket} (P${q.id}):\n\n> ${q.questions.replace(/\n/g, '\n> ')}\n\n${answer}\n\nYa es parte de tu especificación: respétalo. Si no puedes, cámbiala con publish_spec y explica qué cambia (se avisará a #${q.fromTicket}).`,
        );
      else this.addMessage(target.id, 'system', 'system', `Contestada la pregunta P${q.id} de #${q.fromTicket}.`);
      this.addMessage(q.fromTicket, target.owner, 'answer', `Respuesta de #${target.id} «${target.title}» (P${q.id}):\n\n${answer}`);
      this.goOnIfFree(this.ticket(q.fromTicket));
      return this.specQuestion(q.id)!;
    });
  }

  /**
   * A copy couldn't answer: the agent will, on its next turn (the question is in its ticket). It
   * isn't woken by force: it may be asleep on its own waits.
   */
  specForkFailed(questionId: number) {
    const q = this.specQuestion(questionId);
    if (!q || q.status !== 'pending') return;
    this.db.prepare('UPDATE spec_questions SET fork_failed = 1 WHERE id = ?').run(q.id);
  }

  private assertAgent(id: string) {
    if (!this.config.agents.some((a) => a.id === id)) throw new BusError(`no existe el agente «${id}»`);
  }

  private assertOwner(t: Ticket, agent: string) {
    if (t.owner !== agent) throw new BusError(`el ticket #${t.id} es de «${t.owner}», no tuyo`);
  }

  createTicket(input: NewTicket): Ticket {
    const { from, to } = input;
    const title = (input.title ?? '').trim();
    if (!title) throw new BusError('falta «qué»: el título del ticket');
    const spec = normalizeSpec(input);
    const priority = input.priority ?? 'normal';
    if (!PRIORITIES.includes(priority)) throw new BusError(`prioridad inválida: ${priority} (alta, normal o baja)`);
    this.assertAgent(to);
    // A planner can queue work for itself (dev plans with the person, its dispatcher instance does it).
    if (from === to && (input.parentId || !this.config.planners.includes(from)))
      throw new BusError('no puedes abrirte un ticket a ti mismo');
    // Foreman itself («system») may: it asks the planner to look into a ticket that keeps getting cut.
    if (from !== 'system' && !canMessage(this.config, from, to)) throw new BusError(`«${from}» no puede abrir tickets a «${to}»`);
    return this.tx(() => {
      const after = input.after?.length ? this.checkWaits(null, input.after) : [];
      const needsSpec = input.needsSpec?.length ? this.checkWaits(null, input.needsSpec).filter((n) => !after.includes(n)) : [];
      let depth = 0;
      const parentId = input.parentId ?? null;
      if (input.todo) {
        const found = findTodo(readTodo(this.config.todoFile), input.todo.key);
        if (!found) throw new BusError('esa tarea ya no está en TODO.md: recarga el panel');
        if (found.item.done) throw new BusError('esa tarea ya está hecha en TODO.md');
        const open = this.ticketForTodo(input.todo.key);
        if (open && open.status !== 'done') throw new BusError(`esa tarea ya está pedida en el ticket #${open.id}`);
      }
      const planner = from === HUMAN || from === 'system' || this.config.planners.includes(from);
      if (!parentId && !planner)
        throw new BusError(
          `solo la persona y ${this.config.planners.map((p) => `«${p}»`).join(', ') || 'nadie más'} abren tickets nuevos. ` +
            'Tú solo puedes abrir subtickets: dependencias de un ticket tuyo que estés haciendo (parent_id).',
        );
      if (parentId) {
        const parent = this.ticket(parentId);
        this.assertOwner(parent, from);
        if (parent.status === 'done') throw new BusError(`el ticket #${parent.id} ya está cerrado`);
        if (!planner && parent.status !== 'doing')
          throw new BusError(`solo puedes abrir dependencias de un ticket que estés haciendo, y el #${parent.id} está en ${parent.status}`);
        depth = parent.depth + 1;
        const { maxDepth, maxOpenChildren } = this.config.limits;
        if (depth > maxDepth)
          throw new BusError(`cadena demasiado larga (máximo ${maxDepth} niveles). Pregunta al humano con ask_human.`);
        if (this.openChildren(parent.id) >= maxOpenChildren)
          throw new BusError(`el ticket #${parent.id} ya tiene ${maxOpenChildren} subtickets abiertos`);
      }
      const at = now();
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO tickets (title, body, spec, priority, todo, from_agent, owner, status, parent_id, depth, created_at, updated_at)
             VALUES (?, '', ?, ?, ?, ?, ?, 'backlog', ?, ?, ?, ?)`,
          )
          .run(title, JSON.stringify(spec), priority, input.todo ? JSON.stringify(input.todo) : null, from, to, parentId, depth, at, at)
          .lastInsertRowid,
      );
      if (needsSpec.length) {
        // What's already published comes now; the rest it waits for, and they're asked for it.
        const waiting = needsSpec.filter((n) => this.askForSpec(this.ticket(id), n));
        if (waiting.length) {
          this.update(id, { spec_wait: JSON.stringify(waiting) });
          this.addMessage(id, 'system', 'system', `No empieza hasta tener la especificación de ${this.ticketList(waiting)}.`);
        }
      }
      if (after.length) {
        this.update(id, { wait_for: JSON.stringify(after) });
        this.addMessage(id, 'system', 'system', `No empieza hasta que se cierren ${this.ticketList(after)}.`);
      }
      if (input.images?.length) this.update(id, { attachments: JSON.stringify(this.saveImages(id, input.images)) });
      if (input.repoImages?.length) this.update(id, { attachments: JSON.stringify(this.copyRepoImages(id, input.repoImages)) });
      if (parentId) {
        this.addMessage(parentId, 'system', 'system', `Abierto el subticket #${id} para «${to}»: ${title}`);
        this.update(parentId, { awaiting: 'children' });
        this.reportForSplit(parentId);
      } else if (input.chatMessageId && from !== HUMAN) {
        this.addToChatReport(id, input.chatMessageId);
        const m = this.chatMessage(input.chatMessageId);
        if (m) this.update(id, { chat_conversation_id: m.conversationId });
      }
      return this.ticket(id);
    });
  }

  /** A note on a ticket. If someone other than its owner writes, the owner wakes up to read it. */
  comment(input: { author: string; ticketId: number; body: string; images?: string[] }): Message[] {
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      const planner = this.config.planners.includes(input.author);
      if (input.author !== HUMAN && input.author !== t.owner && input.author !== t.from && !planner)
        throw new BusError(`solo «${t.owner}» y «${t.from}» pueden escribir en el ticket #${t.id}`);
      // A ticket stuck because its agent stopped without closing or asking (the system's «Responde
      // para que siga»): its requester or a planner can send it on, as the person would. A question
      // the agent asked the person (ask_human) stays hers.
      const unsticks =
        input.author !== HUMAN && input.author !== t.owner && (planner || input.author === t.from) &&
        t.status === 'waiting' && t.awaiting === 'human' && this.messages(t.id).reverse().find((m) => m.kind === 'question')?.author === 'system';
      const answering = unsticks || (t.awaiting === 'requester' && input.author === t.from);
      const images = input.images?.length ? this.copyRepoImages(t.id, input.images) : undefined;
      this.addMessage(t.id, input.author, answering ? 'answer' : 'note', input.body, undefined, undefined, images);
      // Not resetting runs_since_human: agents sending each other on can't loop for ever.
      if (unsticks) this.update(t.id, t.sessionId ? { status: 'doing', wake: 1, awaiting: null, check_backs: 0 } : { status: 'backlog', wake: 0, awaiting: null, check_backs: 0 });
      else if (input.author !== t.owner) this.wake(t);
      return this.messages(t.id);
    });
  }

  // ── Agent-only writes ────────────────────────────────────────────────

  askHuman(input: { agent: string; ticketId: number; question: string; options?: string[]; images?: string[]; form?: unknown }) {
    const form = input.form == null ? null : normalizeForm(input.form);
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      const images = input.images?.length ? this.copyRepoImages(t.id, input.images) : undefined;
      this.addMessage(t.id, input.agent, 'question', input.question, form ? undefined : input.options, form ? { form } : undefined, images);
      if (this.routeToPlanner(t, 'question', input.question, { options: form ? undefined : input.options, form, images: images?.length ?? 0 })) return;
      this.update(t.id, { status: 'waiting', awaiting: 'human', wake: 0 });
    });
  }

  /**
   * An operator in «Pide permiso» asks to run a command: a question with «Ejecutar» and «No
   * ejecutar», tied to the command, which waits as «pending» until the person answers (see answer).
   */
  askApproval(input: { agent: string; ticketId: number; commandId: number; question: string }) {
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      this.addMessage(t.id, input.agent, 'question', input.question, ['Ejecutar', 'No ejecutar'], { approval: input.commandId });
      this.update(t.id, { status: 'waiting', awaiting: 'human', wake: 0 });
    });
  }

  /**
   * The operator needs the console and the person has it: its ticket waits (as for an approved
   * command) instead of stopping for nothing. It wakes when she gives it back (machineCommandDone).
   */
  awaitConsole(ticketId: number, machine: string) {
    this.tx(() => {
      const t = this.ticket(ticketId);
      if (t.status !== 'doing' || t.awaiting === 'machine') return;
      this.addMessage(t.id, 'system', 'note', `La consola de ${machine} la tiene la persona: este ticket espera a que se la devuelva (Foreman le ha avisado).`);
      this.update(t.id, { awaiting: 'machine', wake: 0 });
    });
  }

  /**
   * A ticket asked the person for a permission (permissions.ts): it waits for her, and nothing but
   * her decision wakes it (the supervisor leaves `permission` alone).
   */
  awaitPermission(ticketId: number, body: string) {
    this.tx(() => {
      const t = this.ticketOrNull(ticketId);
      if (!t) return;
      this.addMessage(t.id, 'system', 'note', body);
      if (t.status === 'doing') this.update(t.id, { awaiting: 'permission', wake: 0 });
    });
  }

  /** The person decided on a permission: the ticket hears it and, once no other of hers is pending, carries on. */
  permissionDecided(ticketId: number, body: string) {
    this.tx(() => {
      const t = this.ticketOrNull(ticketId);
      if (!t) return;
      this.addMessage(t.id, 'system', 'note', body);
      const left = Number(this.db.prepare("SELECT COUNT(*) AS n FROM permissions WHERE ticket_id = ? AND status = 'pending'").get(t.id)!.n);
      if (left || t.status !== 'doing') return;
      if (t.awaiting === 'permission' || !t.awaiting) this.goOnIfFree(t);
    });
  }

  /** A command the person approved has finished: what it printed goes on the ticket, and its operator wakes. */
  machineCommandDone(ticketId: number, body: string) {
    this.tx(() => {
      const t = this.ticket(ticketId);
      this.addMessage(t.id, 'system', 'note', body);
      if (t.status === 'doing' && t.awaiting === 'machine') this.update(t.id, { wake: 1, awaiting: null });
    });
  }

  /** Ask whoever opened the ticket. Without an agent to wake (opened by a person), it's the human. */
  askRequester(input: { agent: string; ticketId: number; question: string; images?: string[] }) {
    const t = this.ticket(input.ticketId);
    if (t.from === HUMAN || !t.parentId) return this.askHuman(input);
    this.tx(() => {
      this.assertOwner(t, input.agent);
      const images = input.images?.length ? this.copyRepoImages(t.id, input.images) : undefined;
      this.addMessage(t.id, input.agent, 'question', input.question, undefined, undefined, images);
      this.update(t.id, { awaiting: 'requester', wake: 0 });
      const parent = this.ticket(t.parentId!);
      this.addMessage(
        parent.id,
        input.agent,
        'question',
        `Pregunta desde el subticket #${t.id}: ${input.question}\n\nResponde con reply (ticket_id: ${t.id}).`,
        undefined,
        undefined,
        images,
      );
      this.wake(parent);
    });
  }

  /**
   * Pass a ticket that isn't yours to the agent it belongs to. It starts from scratch with
   * the new owner; after `maxReassigns` passes it goes to the human instead.
   */
  reassign(input: { agent: string; ticketId: number; to: string; reason: string }): Ticket {
    this.assertAgent(input.to);
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
      if (input.to === t.owner) throw new BusError(`el ticket #${t.id} ya es de «${t.owner}»`);
      if (t.reassigns >= this.config.limits.maxReassigns) {
        const q = `Nadie lo reconoce como suyo: se ha reasignado ${t.reassigns} veces. «${input.agent}» propone «${input.to}»: ${input.reason}\n\n¿De quién es?`;
        this.addMessage(t.id, input.agent, 'question', q);
        if (!this.routeToPlanner(t, 'stuck', q, { explainOnly: true })) this.update(t.id, { status: 'waiting', awaiting: 'human', wake: 0 });
        return this.ticket(t.id);
      }
      this.addMessage(t.id, 'system', 'system', `Reasignado de «${t.owner}» a «${input.to}»: ${input.reason}`);
      this.update(t.id, {
        owner: input.to,
        status: 'backlog',
        awaiting: null,
        wake: 0,
        session_id: null,
        context_tokens: null,
        last_seen_message_id: 0,
        reassigns: t.reassigns + 1,
      });
      return this.ticket(t.id);
    });
  }

  complete(input: Completion & { agent: string; ticketId: number; outcome?: 'done' | 'failed'; images?: string[]; dryRun?: boolean }) {
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
      if (t.loopTurn) throw new BusError('este es un turno del loop: ciérralo con loop_decide (work, wait o done)');
      const outcome = input.outcome ?? 'done';
      if (!input.summary?.trim()) throw new BusError('falta el resumen de lo hecho');
      // A deploy publishes what other tickets already documented; it says what's new instead.
      const changes = (input.changes ?? []).map((c) => String(c).trim()).filter(Boolean);
      if (t.deploy && outcome === 'done' && !changes.length)
        throw new BusError(
          'falta «changes»: la lista breve de novedades que llegan a producción con este deploy, una por elemento, ' +
            'en palabras de la persona y sacadas de los tickets del contexto. Si no hay ninguna, pon un elemento que lo diga.',
        );
      const docsAgent = this.config.docsAgent;
      const needsDocs = outcome === 'done' && !t.parentId && !t.deploy && !!docsAgent && t.owner !== docsAgent;
      const docs = input.docs?.trim() ?? '';
      if (needsDocs && !docs)
        throw new BusError(
          `falta «docs»: qué cambia para ${this.config.docsAudience} (lo que ven, instalan o configuran), en una o dos frases. ` +
            `Si no cambia nada que vean, pon «ninguno». Con un texto, Foreman abre solo un ticket de prioridad baja a «${docsAgent}»; tu cierre no espera.`,
        );
      const lesson = input.lesson?.trim() ?? '';
      const owed = this.lessonOwed(t);
      if (owed && !lesson) throw new BusError(`falta «lesson»: ${LESSON_CAUSES[owed]}. ${LESSON_HOW}`);
      if (lesson.length > LESSON_MAX) throw new BusError(`«lesson» tiene ${lesson.length} caracteres (máximo ${LESSON_MAX}): una o dos frases`);
      if (input.dryRun) return;
      const result = completionText({ ...input, changes });
      const images = input.images?.length ? this.copyRepoImages(t.id, input.images) : undefined;
      const meta = {
        summary: input.summary.trim(),
        files: (input.files ?? []).map((f) => String(f).trim()).filter(Boolean),
        verified: input.verified?.trim() ?? '',
        pending: input.pending?.trim() ?? '',
        ...(input.checks?.length ? { checks: input.checks } : {}),
      };
      this.addMessage(t.id, input.agent, 'result', result, undefined, meta, images);
      if (lesson && !isNoLesson(lesson)) this.proposeLesson(t, input.agent, owed ?? (outcome === 'failed' ? 'failed' : 'own'), lesson);
      if (t.lessonDue) this.update(t.id, { lesson_due: null });
      this.update(t.id, { status: 'done', outcome, awaiting: null, wake: 0 });
      this.dropBlockingTasks(t.id, `${input.agent} cerró el ticket #${t.id} sin necesitarla ya.`);
      this.noteOrphanedTasks(t.id);
      if (t.deploy)
        this.update(t.id, { deploy: JSON.stringify({ ...t.deploy, changes: changes.length ? changes : null, finishedAt: outcome === 'done' ? now() : undefined }) });
      if (t.parentId) this.reportToParent(t, input.agent, outcome, result, images);
      this.releaseWaiters(t, outcome, result);
      if (t.todo && outcome === 'done') this.tickTodo(t);
      if (needsDocs && !isNoDocs(docs)) this.openDocsTicket(t, input.agent, input, docs);
      if (t.deploy && outcome === 'failed') this.openDeployFix(t, input.agent, input.summary.trim());
    });
  }

  /**
   * A deploy that failed on its checks or build failed because of the code: the bus opens a ticket
   * to `deployFixAgent` with what failed, so it gets fixed without the person passing it on. Like the
   * docs ticket, it isn't a subticket (the deploy is closed and nobody waits). One at a time: while
   * one is open, a new failure is noted in it.
   */
  private openDeployFix(deploy: Ticket, from: string, summary: string) {
    const agent = this.config.deployFixAgent;
    if (!agent) return;
    const failed = this.messages(deploy.id).filter((m) => m.step?.status === 'failed').at(-1)?.step;
    if (!failed || !DEPLOY_FIX_STEPS.includes(failed.title)) return;
    const detail = failed.detail ? `\n\n${failed.detail}` : '';
    const open = this.db.prepare("SELECT * FROM tickets WHERE fixes_deploy IS NOT NULL AND status != 'done' ORDER BY id DESC LIMIT 1").get();
    if (open) {
      const fix = toTicket(open);
      this.addMessage(fix.id, 'system', 'system', `El deploy #${deploy.id} también ha fallado en «${failed.title}».${detail}\n\nCierre del deploy:\n\n${summary}`);
      this.addMessage(deploy.id, 'system', 'system', `Ya hay un ticket abierto para arreglarlo: #${fix.id} (de «${fix.owner}»). Se le ha añadido este fallo.`);
      return;
    }
    const spec: TicketSpec = {
      why: `El deploy #${deploy.id} («${deploy.title}») ha fallado en el paso «${failed.title}», antes de publicar nada. Hasta que se arregle, no se puede desplegar.`,
      context: [
        `- **Lo que falló en «${failed.title}»:**${failed.detail ? `\n\n${failed.detail.replace(/^/gm, '  ')}` : ' el agente de deploy no dejó detalle; está en su cierre.'}`,
        `- **Cierre del deploy:**\n\n${summary.replace(/^/gm, '  ')}`,
        `- **El deploy entero:** get_ticket con ticket_id ${deploy.id} (pasos, comandos y salida).`,
      ].join('\n'),
      doneWhen: [`Lo que falló en «${failed.title}» pasa en local, con el mismo comando que usa el deploy`],
      limits: 'No despliegues: cuando esté arreglado, la persona relanza el deploy desde el panel.',
      notes: 'Abierto automáticamente por Foreman al fallar el deploy. Si el arreglo es de otro agente, ábrele un subticket (who_owns dice de quién es cada fichero).',
    };
    const at = now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO tickets (title, body, spec, priority, from_agent, owner, status, depth, fixes_deploy, created_at, updated_at)
           VALUES (?, '', ?, 'alta', ?, ?, 'backlog', 0, ?, ?, ?)`,
        )
        .run(`Arreglar lo que ha hecho fallar el deploy #${deploy.id}`, JSON.stringify(spec), from, agent, deploy.id, at, at).lastInsertRowid,
    );
    this.addMessage(deploy.id, 'system', 'system', `Abierto el ticket #${id} para «${agent}»: arreglar lo que ha fallado en «${failed.title}».`);
    this.addMessage(id, 'system', 'system', `Abierto por Foreman al fallar el deploy #${deploy.id} en «${failed.title}».`);
    this.pauseLoop(`Se ha abierto el ticket #${id} para arreglar el deploy #${deploy.id}: el código está roto. Míralo antes de reanudar.`);
  }

  /**
   * The ticket for docs after a close that changes something shops see. It isn't a subticket:
   * the origin is already closed and nobody waits for it. It goes in as is, without the
   * create_ticket rules (only planners open root tickets), because the bus opens it, not the agent.
   */
  private openDocsTicket(origin: Ticket, from: string, c: Completion, docs: string) {
    const files = (c.files ?? []).map((f) => f.trim()).filter(Boolean);
    const spec: TicketSpec = {
      why: `El ticket #${origin.id} «${origin.title}» se ha cerrado y cambia algo para ${this.config.docsAudience}:\n\n${docs}`,
      context: [
        `- **Ticket de origen:** #${origin.id}, cerrado por «${from}». Ábrelo con get_ticket para ver su conversación.`,
        `- **Resumen del cierre:**\n\n${c.summary.trim().replace(/^/gm, '  ')}`,
        files.length ? `- **Ficheros:**\n${files.map((f) => `  - ${f}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      doneWhen: [`La documentación refleja el cambio del ticket #${origin.id}`],
      limits: 'Abierto automáticamente por Foreman al cerrar el ticket de origen.',
      notes: '',
    };
    const at = now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO tickets (title, body, spec, priority, todo, from_agent, owner, status, parent_id, depth, created_at, updated_at)
           VALUES (?, '', ?, 'baja', NULL, ?, ?, 'backlog', NULL, 0, ?, ?)`,
        )
        .run(`Documentar: ${origin.title}`, JSON.stringify(spec), from, this.config.docsAgent, at, at).lastInsertRowid,
    );
    this.addMessage(origin.id, 'system', 'system', `Abierto el ticket #${id} para «${this.config.docsAgent}»: documentar este cambio.`);
    this.addMessage(id, 'system', 'system', `Abierto por Foreman al cerrar el ticket #${origin.id}.`);
  }

  /** An agent marks the step it's on, so the person can follow a long job (a deploy) part by part. */
  step(input: { agent: string; ticketId: number; title: string; status: StepStatus; detail?: string }) {
    const title = (input.title ?? '').trim();
    if (!title) throw new BusError('falta el título del paso');
    if (!STEP_STATUSES.includes(input.status)) throw new BusError(`estado de paso inválido: ${input.status} (${STEP_STATUSES.join(', ')})`);
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
      const detail = (input.detail ?? '').trim();
      const label = { running: 'empieza', done: 'hecho', failed: 'falla', skipped: 'se salta' }[input.status];
      this.addMessage(t.id, input.agent, 'step', `Paso «${title}»: ${label}${detail ? `\n\n${detail}` : ''}`, undefined, {
        title,
        status: input.status,
        detail,
      } satisfies Step);
    });
  }

  // ── Deploys ──────────────────────────────────────────────────────────

  /** The deploy that hasn't closed yet, if any: only one at a time. */
  openDeploy(): Ticket | null {
    const r = this.db.prepare("SELECT * FROM tickets WHERE deploy IS NOT NULL AND status != 'done' ORDER BY id DESC LIMIT 1").get();
    return r ? toTicket(r) : null;
  }

  /** When the last deploy that went well closed. */
  lastDeployAt(): string | null {
    const r = this.db
      .prepare("SELECT json_extract(deploy, '$.finishedAt') AS at FROM tickets WHERE json_extract(deploy, '$.finishedAt') IS NOT NULL ORDER BY at DESC LIMIT 1")
      .get();
    return r ? String(r.at) : null;
  }

  /** Tickets closed as done since the last good deploy: what a deploy now would publish. */
  doneSince(since: string | null): Ticket[] {
    return this.db
      .prepare(
        `SELECT * FROM tickets WHERE status = 'done' AND outcome = 'done' AND deploy IS NULL AND parent_id IS NULL
           AND (? IS NULL OR updated_at > ?) ORDER BY updated_at DESC LIMIT 100`,
      )
      .all(since, since)
      .map(toTicket);
  }

  /** What the panel shows before you confirm a deploy. */
  deployPreview() {
    const since = this.lastDeployAt();
    return {
      agent: this.config.agents.some((a) => a.id === this.config.deployAgent) ? this.config.deployAgent : null,
      open: this.openDeploy()?.id ?? null,
      since,
      targets: DEPLOY_TARGETS,
      steps: DEPLOY_STEPS,
      tickets: this.doneSince(since).map(({ id, title, owner, updatedAt }) => ({ id, title, owner, closedAt: updatedAt })),
    };
  }

  /**
   * A deploy, after the person confirmed it in the panel. Only the panel's server calls this:
   * agents can't create deploys, and the dispatcher only lets the deploy agent publish inside one.
   */
  createDeploy(input: { target: DeployTarget; note?: string }): Ticket {
    const agent = this.config.deployAgent;
    this.assertAgent(agent);
    if (!DEPLOY_TARGETS[input.target]) throw new BusError(`objetivo de deploy inválido: ${input.target}`);
    return this.tx(() => {
      const open = this.openDeploy();
      if (open) throw new BusError(`ya hay un deploy en marcha: el #${open.id}`);
      const since = this.lastDeployAt();
      const done = this.doneSince(since);
      const spec: TicketSpec = {
        why: `La persona ha pedido y confirmado este deploy desde el panel. Objetivo: ${DEPLOY_TARGETS[input.target]}.`,
        context: [
          since ? `Último deploy correcto: ${since}.` : 'Es el primer deploy que se lanza desde el panel.',
          done.length
            ? `Tickets cerrados como hechos desde entonces (de aquí salen las novedades):\n${done.map((t) => `- #${t.id} (${t.owner}) ${t.title}`).join('\n')}`
            : 'No hay tickets cerrados como hechos desde entonces.',
        ].join('\n\n'),
        doneWhen: [
          'Se ha seguido DEPLOY.md para este objetivo y check:deploy ha pasado entero',
          'Lo publicado responde como dice la verificación de DEPLOY.md',
          'El cierre lleva la lista de novedades («changes»)',
        ],
        limits:
          input.target === 'hosting'
            ? 'Solo hosting: nada de reglas, Functions ni secretos.'
            : 'Hosting y backend, como dice DEPLOY.md. Nada de secretos ni de regenerar scripts sin preguntar.',
        notes: (input.note ?? '').trim(),
      };
      const at = now();
      const deploy: DeployInfo = { target: input.target, since, changes: null };
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO tickets (title, body, spec, priority, deploy, from_agent, owner, status, depth, created_at, updated_at)
             VALUES (?, '', ?, 'alta', ?, ?, ?, 'backlog', 0, ?, ?)`,
          )
          .run(
            input.target === 'hosting' ? 'Deploy de hosting' : 'Deploy de hosting y backend',
            JSON.stringify(spec), JSON.stringify(deploy), HUMAN, agent, at, at,
          ).lastInsertRowid,
      );
      this.addMessage(id, 'system', 'system', 'Deploy confirmado desde el panel.');
      return this.ticket(id);
    });
  }

  /** Every deploy, newest first, for the panel's log. */
  deploys(limit = 100): Deploy[] {
    return this.db
      .prepare('SELECT * FROM tickets WHERE deploy IS NOT NULL ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map(toTicket)
      .map((t) => ({
        ticketId: t.id,
        target: t.deploy!.target,
        status: t.status,
        outcome: t.outcome,
        changes: t.deploy!.changes,
        createdAt: t.createdAt,
        endedAt: t.status === 'done' ? (t.deploy!.finishedAt ?? t.updatedAt) : null,
      }));
  }

  /** The latest ticket opened for a TODO.md item. */
  ticketForTodo(key: string): Ticket | null {
    const r = this.db
      .prepare("SELECT * FROM tickets WHERE json_extract(todo, '$.key') = ? ORDER BY id DESC LIMIT 1")
      .get(key);
    return r ? toTicket(r) : null;
  }

  /** Every ticket linked to a TODO.md item, latest per item. */
  todoLinks(): Record<string, { ticketId: number; status: Status; outcome: Outcome | null; owner: string }> {
    const links: Record<string, { ticketId: number; status: Status; outcome: Outcome | null; owner: string }> = {};
    for (const r of this.db.prepare('SELECT * FROM tickets WHERE todo IS NOT NULL ORDER BY id').all()) {
      const t = toTicket(r);
      links[t.todo!.key] = { ticketId: t.id, status: t.status, outcome: t.outcome, owner: t.owner };
    }
    return links;
  }

  private tickTodo(t: Ticket) {
    const ok = markTodoDone(this.config.todoFile, t.todo!.key);
    this.addMessage(
      t.id,
      'system',
      'system',
      ok
        ? `Marcada como hecha en TODO.md (sección «${t.todo!.section}»).`
        : 'No he encontrado la tarea sin marcar en TODO.md: su texto ha cambiado o ya estaba marcada. Revísala a mano.',
    );
  }

  private reportToParent(t: Ticket, author: string, outcome: Outcome, summary: string, images?: Attachment[]) {
    const parent = this.ticket(t.parentId!);
    const label = outcome === 'done' ? 'terminado' : outcome === 'failed' ? 'fallido' : 'cancelado';
    this.addMessage(parent.id, author, 'result', `Subticket #${t.id} «${t.title}» ${label}:\n\n${summary}`, undefined, undefined, images);
    // Still waiting on other tickets: the last of those wakes it.
    if (this.openChildren(parent.id) === 0) {
      if (parent.waitFor.length) this.update(parent.id, { awaiting: 'tickets' });
      else if (parent.status === 'doing' && this.blockingTasks(parent.id)) this.update(parent.id, { awaiting: 'task' });
      else this.wake(parent);
    }
  }

  // ── The Chat hears about its tickets ────────────────────────────────

  /**
   * The Chat asks to be woken when tickets close: all of them (or the first, with «any»), in the
   * conversation it is answering, with what it said it would do then.
   */
  watchTickets(input: { chatMessageId: number; ticketIds: number[]; mode?: 'all' | 'any'; instruction: string }): ChatWatch {
    return this.tx(() => {
      const m = this.chatMessage(input.chatMessageId);
      if (!m) throw new BusError('no encuentro esta conversación del Chat');
      const ids = [...new Set((input.ticketIds ?? []).map(Number))];
      if (!ids.length || ids.some((id) => !Number.isInteger(id) || id <= 0)) throw new BusError('ticket_ids: la lista de tickets a vigilar (números)');
      if (ids.length > MAX_WATCHED) throw new BusError(`como mucho ${MAX_WATCHED} tickets por aviso`);
      const instruction = input.instruction?.trim() ?? '';
      if (!instruction) throw new BusError('falta «then»: qué harás cuando se cierren');
      if (instruction.length > 2000) throw new BusError('«then» va en 2000 caracteres como mucho');
      const mode = input.mode === 'any' ? 'any' : 'all';
      const tickets = ids.map((id) => this.ticket(id));
      const closed = tickets.filter((t) => t.status === 'done');
      if (mode === 'all' ? closed.length === tickets.length : closed.length > 0)
        throw new BusError(`${this.ticketList(closed.map((t) => t.id))} ya ${closed.length === 1 ? 'está cerrado' : 'están cerrados'}: míralo con get_ticket y sigue ahora, sin esperar`);
      const open = Number(this.db.prepare("SELECT COUNT(*) AS n FROM chat_watches WHERE conversation_id = ? AND status = 'open'").get(m.conversationId)!.n);
      if (open >= MAX_WATCHES) throw new BusError(`esta conversación ya espera ${MAX_WATCHES} avisos: quita alguno con unwatch_tickets`);
      const id = Number(
        this.db
          .prepare('INSERT INTO chat_watches (conversation_id, tickets, mode, instruction, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(m.conversationId, JSON.stringify(ids), mode, instruction, now()).lastInsertRowid,
      );
      return this.chatWatch(id);
    });
  }

  chatWatch(id: number): ChatWatch {
    const r = this.db.prepare('SELECT * FROM chat_watches WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el aviso ${id}`);
    return toWatch(r);
  }

  /** A conversation's watches still waiting. */
  chatWatches(conversationId: number): ChatWatch[] {
    return this.db.prepare("SELECT * FROM chat_watches WHERE conversation_id = ? AND status = 'open' ORDER BY id").all(conversationId).map(toWatch);
  }

  /** Takes a watch off (the Chat, from the conversation it is in; or the person, from the panel). */
  cancelWatch(id: number, conversationId?: number): ChatWatch {
    const w = this.chatWatch(id);
    if (conversationId !== undefined && w.conversationId !== conversationId) throw new BusError(`el aviso ${id} es de otra conversación`);
    if (w.status !== 'open') throw new BusError(`el aviso ${id} ya no está esperando`);
    this.db.prepare("UPDATE chat_watches SET status = 'cancelled' WHERE id = ?").run(id);
    return { ...w, status: 'cancelled' };
  }

  /** The conversation a Chat message is in. */
  chatConversationOf(chatMessageId: number): number {
    const m = this.chatMessage(chatMessageId);
    if (!m) throw new BusError('no encuentro esta conversación del Chat');
    return m.conversationId;
  }

  /**
   * A ticket closed: the watches it completes wake the Chat in their conversations; and if the
   * Chat opened it, its conversation gets a note (read with the next message, it doesn't wake it).
   */
  private tellChatClosed(closed: Ticket, outcome: Outcome, summary: string) {
    const alive = (id: number) => !!this.db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(id);
    const label = (o: Outcome | null) => (o === 'done' ? 'terminado' : o === 'failed' ? 'fallido' : 'cancelado');
    const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);
    const woken = new Set<number>();
    const watches = this.db
      .prepare("SELECT * FROM chat_watches WHERE status = 'open' AND EXISTS (SELECT 1 FROM json_each(tickets) WHERE value = ?)")
      .all(closed.id)
      .map(toWatch);
    for (const w of watches) {
      if (!alive(w.conversationId)) {
        this.db.prepare("UPDATE chat_watches SET status = 'cancelled' WHERE id = ?").run(w.id);
        continue;
      }
      const tickets = w.tickets.map((id) => this.ticketOrNull(id));
      const done = tickets.filter((t): t is Ticket => !!t && t.status === 'done');
      if (w.mode === 'all' && done.length < w.tickets.length) continue;
      const lines = (w.mode === 'any' ? [closed] : done).map((t) => {
        const text = t.id === closed.id ? summary : (this.lastResult(t.id) ?? '');
        const o = t.id === closed.id ? outcome : t.outcome;
        return `- #${t.id} «${t.title}» (${t.owner}): ${label(o)}.${text ? `\n\n${short(text, 1500).replace(/^/gm, '  > ')}` : ''}`;
      });
      const head = w.mode === 'any' || w.tickets.length === 1 ? `Se ha cerrado #${closed.id}` : `Se han cerrado ${this.ticketList(w.tickets)}`;
      this.addChat({
        conversationId: w.conversationId,
        author: FOREMAN,
        via: 'watch',
        body: `${head}, que me pediste vigilar (aviso ${w.id}).\n\n${lines.join('\n')}\n\nDijiste que entonces harías esto: ${w.instruction}`,
      });
      this.db.prepare("UPDATE chat_watches SET status = 'fired', fired_at = ? WHERE id = ?").run(now(), w.id);
      woken.add(w.conversationId);
    }
    const from = this.db.prepare('SELECT chat_conversation_id AS c FROM tickets WHERE id = ?').get(closed.id)?.c;
    const conversation = from == null ? null : Number(from);
    if (conversation !== null && !woken.has(conversation) && alive(conversation)) {
      // The last ticket the conversation had open: it wakes the Chat even without a watch, so
      // nothing stays waiting on a turn nobody would start (via 'closed', see chatWakes).
      if (!this.chatOpenTickets(conversation)) {
        this.addChat({ conversationId: conversation, author: FOREMAN, via: 'closed', body: `#${closed.id} «${closed.title}» (${closed.owner}): ${label(outcome)}.${summary.trim() ? `\n\n${short(summary.trim(), 1500)}` : ''}` });
        return;
      }
      const first = summary.split('\n').find((l) => l.trim()) ?? '';
      this.addChat({ conversationId: conversation, author: FOREMAN, via: 'note', body: `#${closed.id} «${closed.title}» (${closed.owner}): ${label(outcome)}. ${short(first.trim(), 300)}`.trim() });
    }
  }

  /** How many tickets opened from a Chat conversation are still open. */
  chatOpenTickets(conversationId: number): number {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE chat_conversation_id = ? AND status != 'done' AND archived_at IS NULL").get(conversationId)!.n);
  }

  /** The last close-out written on a ticket. */
  private lastResult(ticketId: number): string | null {
    const r = this.db.prepare("SELECT body FROM messages WHERE ticket_id = ? AND kind = 'result' ORDER BY id DESC LIMIT 1").get(ticketId);
    return r ? String(r.body) : null;
  }

  // ── Reports (Informes) ───────────────────────────────────────────────

  /** The top of a ticket's chain of parents. */
  private rootOf(id: number): Ticket {
    let t = this.ticket(id);
    for (let i = 0; t.parentId && i < 50; i++) t = this.ticket(t.parentId);
    return t;
  }

  /** A ticket the Chat opened for one message joins that message's report (made on its first ticket). */
  private addToChatReport(ticketId: number, chatMessageId: number) {
    let r = this.db.prepare("SELECT * FROM reports WHERE chat_message_id = ? AND origin = 'chat'").get(chatMessageId);
    if (!r) {
      const msg = this.db.prepare('SELECT body FROM chat WHERE id = ?').get(chatMessageId);
      const request = String(msg?.body ?? '').trim() || this.ticket(ticketId).title;
      const title = request.split('\n')[0].replace(/\s+/g, ' ').slice(0, 90) + (request.split('\n')[0].length > 90 ? '…' : '');
      const id = Number(
        this.db.prepare("INSERT INTO reports (origin, chat_message_id, title, request, created_at) VALUES ('chat', ?, ?, ?, ?)").run(chatMessageId, title, request, now()).lastInsertRowid,
      );
      r = this.db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
    }
    const roots: number[] = JSON.parse(String(r!.roots));
    this.db.prepare('UPDATE reports SET roots = ? WHERE id = ?').run(JSON.stringify([...roots, ticketId]), r!.id);
    this.update(ticketId, { report_id: Number(r!.id) });
  }

  /** A ticket the person opened got its first subticket: it gets a report, ready when all of it closes. */
  private reportForSplit(parentId: number) {
    const root = this.rootOf(parentId);
    if (root.from !== HUMAN || root.deploy || root.loopTurn) return;
    if (this.db.prepare('SELECT report_id FROM tickets WHERE id = ?').get(root.id)!.report_id != null) return;
    const id = Number(
      this.db
        .prepare("INSERT INTO reports (origin, title, request, roots, intake_done, created_at) VALUES ('ticket', ?, ?, ?, 1, ?)")
        .run(root.title, root.spec?.why ?? root.body, JSON.stringify([root.id]), now()).lastInsertRowid,
    );
    this.update(root.id, { report_id: id });
  }

  /** The Chat finished answering a message: no more tickets join its report. */
  endChatTurn(chatMessageId: number) {
    this.tx(() => {
      const r = this.db.prepare("SELECT id FROM reports WHERE chat_message_id = ? AND origin = 'chat'").get(chatMessageId);
      if (!r) return;
      this.db.prepare('UPDATE reports SET intake_done = 1 WHERE id = ?').run(r.id);
      this.checkReport(Number(r.id));
    });
  }

  /** Every Chat answer in progress is over (Foreman restarted): their reports can complete. */
  endChatTurns() {
    for (const r of this.db.prepare("SELECT chat_message_id FROM reports WHERE origin = 'chat' AND intake_done = 0").all())
      this.endChatTurn(Number(r.chat_message_id));
  }

  /** A ticket closed: its report may be complete now. */
  private settleReport(ticketId: number) {
    const reportId = this.db.prepare('SELECT report_id FROM tickets WHERE id = ?').get(this.rootOf(ticketId).id)?.report_id;
    if (reportId != null) this.checkReport(Number(reportId));
  }

  /** Every ticket of a report's trees, its roots first and each one's subtickets under it. */
  private reportTicketIds(roots: number[]): number[] {
    const out: number[] = [];
    const walk = (id: number) => {
      out.push(id);
      for (const r of this.db.prepare('SELECT id FROM tickets WHERE parent_id = ? ORDER BY id').all(id)) walk(Number(r.id));
    };
    roots.forEach(walk);
    return out;
  }

  private checkReport(id: number) {
    const r = this.db.prepare("SELECT * FROM reports WHERE id = ? AND status = 'open' AND intake_done = 1").get(id);
    if (!r) return;
    const ids = this.reportTicketIds(JSON.parse(String(r.roots)));
    if (!ids.length) return;
    const open = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE status != 'done' AND id IN (${ids.map(() => '?').join(',')})`).get(...ids)!.n);
    if (!open) this.db.prepare("UPDATE reports SET status = 'ready', ready_at = ? WHERE id = ?").run(now(), id);
  }

  report(id: number): Report {
    const r = this.db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
    if (!r) throw new BusError(`no existe el informe ${id}`);
    const ids = this.reportTicketIds(JSON.parse(String(r.roots)));
    const tickets = ids.map((tid): ReportTicket => {
      const t = this.ticket(tid);
      const res = this.db
        .prepare("SELECT body, meta FROM messages WHERE ticket_id = ? AND kind = 'result' AND author = ? ORDER BY id DESC LIMIT 1")
        .get(t.id, t.owner);
      const result: ReportResult | null = res ? (res.meta ? JSON.parse(String(res.meta)) : { text: String(res.body) }) : null;
      const runs = Number(this.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE ticket_id = ?').get(t.id)!.n);
      return { id: t.id, title: t.title, owner: t.owner, from: t.from, status: t.status, outcome: t.outcome, parentId: t.parentId, depth: t.depth, createdAt: t.createdAt, updatedAt: t.updatedAt, runs, result };
    });
    const tasks = this.db
      .prepare(`${Bus.TASK_SELECT} WHERE h.status = 'open' AND (h.ticket_id IN (${ids.map(() => '?').join(',') || 'NULL'}) OR (h.chat_message_id IS NOT NULL AND h.chat_message_id = ?)) ORDER BY h.id`)
      .all(...ids, r.chat_message_id ?? null)
      .map(toTask);
    return {
      id: Number(r.id),
      origin: r.origin as Report['origin'],
      title: String(r.title),
      request: String(r.request),
      status: r.status as ReportStatus,
      createdAt: String(r.created_at),
      readyAt: (r.ready_at as string) ?? null,
      seenAt: (r.seen_at as string) ?? null,
      tickets,
      tasks,
    };
  }

  /** The latest reports, newest first: in progress and ready. */
  reports(limit = 50): Report[] {
    return this.db
      .prepare('SELECT id FROM reports ORDER BY COALESCE(ready_at, created_at) DESC, id DESC LIMIT ?')
      .all(limit)
      .map((r) => this.report(Number(r.id)));
  }

  /** Ready reports not opened yet, and the latest of them, for the panel's notice. */
  reportCounts(): { unseen: number; latest: { id: number; title: string } | null } {
    const unseen = Number(this.db.prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'ready' AND seen_at IS NULL").get()!.n);
    const latest = this.db.prepare("SELECT id, title FROM reports WHERE status = 'ready' AND seen_at IS NULL ORDER BY ready_at DESC LIMIT 1").get();
    return { unseen, latest: latest ? { id: Number(latest.id), title: String(latest.title) } : null };
  }

  markReportSeen(id: number) {
    this.db.prepare("UPDATE reports SET seen_at = ? WHERE id = ? AND status = 'ready' AND seen_at IS NULL").run(now(), this.report(id).id);
  }

  // ── Tasks for the person (Mis tareas) ────────────────────────────────

  private static readonly TASK_SELECT = 'SELECT h.*, t.title AS ticket_title, t.status AS ticket_status, t.owner AS ticket_owner FROM human_tasks h LEFT JOIN tickets t ON t.id = h.ticket_id';

  /** Whether a task's ticket can still hear about it: see HumanTask.orphan. */
  private withOrphan(task: HumanTask): HumanTask {
    if (task.ticketId === null) return { ...task, orphan: null };
    if (task.orphan) return task;
    return task.ticketOwner && !this.config.agents.some((a) => a.id === task.ticketOwner) ? { ...task, orphan: 'no-agent' } : task;
  }

  /** An orphan task goes to the Chat, if the project has one (else, as before, to its ticket). */
  private toChat(task: HumanTask): boolean {
    if (task.ticketId === null) return true;
    return !!task.orphan && this.config.agents.some((a) => a.id === this.config.planners[0]);
  }

  task(id: number): HumanTask {
    const r = this.db.prepare(`${Bus.TASK_SELECT} WHERE h.id = ?`).get(id);
    if (!r) throw new BusError(`no existe la tarea T${id}`);
    return this.withOrphan(toTask(r));
  }

  /** Open ones first (blocking, then the oldest), then the latest closed ones. */
  tasks(filter: { ticketId?: number; closedLimit?: number } = {}): HumanTask[] {
    const decorate = (r: Record<string, any>) => this.withOrphan(toTask(r));
    if (filter.ticketId) return this.db.prepare(`${Bus.TASK_SELECT} WHERE h.ticket_id = ? ORDER BY h.id`).all(filter.ticketId).map(decorate);
    const open = this.db.prepare(`${Bus.TASK_SELECT} WHERE h.status = 'open' ORDER BY h.blocking DESC, h.id`).all().map(decorate);
    const closed = this.db
      .prepare(`${Bus.TASK_SELECT} WHERE h.status != 'open' ORDER BY h.resolved_at DESC, h.id DESC LIMIT ?`)
      .all(filter.closedLimit ?? 30)
      .map(toTask);
    return [...open, ...closed];
  }

  /** Open tasks, and how many of them are waiting on the agent's answer. */
  taskCounts(): { open: number; asking: number } {
    const r = this.db.prepare("SELECT COUNT(*) AS open, COALESCE(SUM(asking), 0) AS asking FROM human_tasks WHERE status = 'open'").get()!;
    return { open: Number(r.open), asking: Number(r.asking) };
  }

  taskMessages(taskId: number): TaskMessage[] {
    return this.db
      .prepare('SELECT * FROM task_messages WHERE task_id = ? ORDER BY id')
      .all(taskId)
      .map((r) => ({
        id: Number(r.id), taskId: Number(r.task_id), author: String(r.author), kind: r.kind as TaskMessage['kind'], body: String(r.body), createdAt: String(r.created_at),
        options: r.options ? JSON.parse(String(r.options)) : null, chosen: r.chosen ? String(r.chosen) : null,
      }));
  }

  private addTaskMessage(taskId: number, author: string, kind: TaskMessage['kind'], body: string, options?: string[] | null) {
    const at = now();
    this.db.prepare('INSERT INTO task_messages (task_id, author, kind, body, options, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(taskId, author, kind, body, options?.length ? JSON.stringify(options) : null, at);
    this.db.prepare('UPDATE human_tasks SET updated_at = ? WHERE id = ?').run(at, taskId);
  }

  /** Open blocking tasks of a ticket: while there's one, it sleeps. */
  private blockingTasks(ticketId: number): number {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM human_tasks WHERE ticket_id = ? AND status = 'open' AND blocking = 1").get(ticketId)!.n);
  }

  /** A closed ticket doesn't need its blocking tasks any more. The others stay for the person. */
  private dropBlockingTasks(ticketId: number, why: string) {
    const ids = this.db.prepare("SELECT id FROM human_tasks WHERE ticket_id = ? AND status = 'open' AND blocking = 1").all(ticketId).map((r) => Number(r.id));
    for (const id of ids) {
      this.db.prepare("UPDATE human_tasks SET status = 'cancelled', resolution = ?, asking = 0, resolved_at = ?, updated_at = ? WHERE id = ?").run(why, now(), now(), id);
      this.addTaskMessage(id, 'system', 'system', `Ya no hace falta: ${why}`);
    }
  }

  /** The agent has to hear about something on a task: wake its ticket, or reopen it if it closed. */
  private nudgeTicket(t: Ticket) {
    if (t.status === 'doing') this.update(t.id, { wake: 1, awaiting: null, runs_since_human: 0 });
    else if (t.status === 'done')
      this.update(t.id, t.sessionId
        ? { status: 'doing', outcome: null, wake: 1, awaiting: null, runs_since_human: 0, archived_at: null }
        : { status: 'backlog', outcome: null, awaiting: null, runs_since_human: 0, archived_at: null });
  }

  /**
   * The owner of a ticket in progress gives the person a task. A blocking one puts the ticket to
   * sleep until the person closes it (done or «no puedo»); otherwise the agent goes on.
   */
  createTask(input: NewTask): HumanTask {
    const { title, spec } = normalizeTask(input);
    const blocking = input.blocking !== false;
    return this.tx(() => {
      const t = this.ticket(input.ticketId);
      this.assertOwner(t, input.agent);
      if (t.status !== 'doing') throw new BusError(`solo puedes poner tareas desde un ticket que estés haciendo, y el #${t.id} está en ${t.status}`);
      if (t.loopTurn && blocking) throw new BusError('un turno del loop no espera: pon la tarea con blocking false, o ábrela desde un ticket de trabajo');
      const open = Number(this.db.prepare("SELECT COUNT(*) AS n FROM human_tasks WHERE ticket_id = ? AND status = 'open'").get(t.id)!.n);
      if (open >= TASK_LIMITS.openPerTicket) throw new BusError(`el ticket #${t.id} ya tiene ${open} tareas abiertas para la persona: espera a que las cierre`);
      const at = now();
      const id = Number(
        this.db
          .prepare('INSERT INTO human_tasks (ticket_id, agent, title, spec, blocking, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(t.id, input.agent, title, JSON.stringify(spec), blocking ? 1 : 0, at, at).lastInsertRowid,
      );
      this.addMessage(t.id, input.agent, 'note', `Te he puesto la tarea T${id} «${title}»${blocking ? '. El ticket espera a que la hagas.' : ', sin parar el ticket.'}`);
      if (blocking) this.update(t.id, { awaiting: 'task', wake: 0 });
      return this.task(id);
    });
  }

  /**
   * The Chat gives the person a task, outside any ticket. It never blocks: the Chat has nothing to
   * put to sleep. What the person says on it reaches the Chat as one of their messages.
   */
  createChatTask(input: Omit<NewTask, 'ticketId' | 'blocking'> & { chatMessageId: number }): HumanTask {
    const { title, spec } = normalizeTask({ ...input, ticketId: 0 });
    if (this.config.planners[0] !== input.agent) throw new BusError('solo el agente del Chat pone tareas fuera de un ticket');
    const at = now();
    const id = Number(
      this.db
        .prepare('INSERT INTO human_tasks (ticket_id, chat_agent, chat_message_id, agent, title, spec, blocking, created_at, updated_at) VALUES (NULL, ?, ?, ?, ?, ?, 0, ?, ?)')
        .run(input.agent, input.chatMessageId, input.agent, title, JSON.stringify(spec), at, at).lastInsertRowid,
    );
    return this.task(id);
  }

  /** What the person did on a Chat task reaches the Chat as their message, and it answers. */
  private tellChat(task: HumanTask, body: string) {
    // In the conversation it came from (or the one an orphan started); if that one was deleted, in a new one.
    const from = task.chatMessageId ? this.chatMessage(task.chatMessageId) : null;
    if (from) return void this.addChat({ conversationId: from.conversationId, author: HUMAN, body });
    const agent = task.chatAgent ?? this.config.planners[0];
    // An orphan: the Chat hears whose it was and why it comes to it.
    const intro =
      task.ticketId !== null
        ? `La tarea T${task.id} «${task.title}» era del ticket #${task.ticketId} «${task.ticketTitle}»${task.ticketOwner ? ` (de ${task.ticketOwner})` : ''}, ` +
          (task.orphan === 'no-agent' ? `cuyo agente ya no existe` : 'que ya está cerrado') +
          `: por eso te lo cuento a ti. Mira el ticket (get_ticket) si te hace falta, y decide qué hacer: abrir lo que haga falta, contestarme en la tarea (task_reply) o darla por terminada (task_cancel).\n\n`
        : '';
    const c = this.startChat({ agent, body: intro + body, title: `Tarea T${task.id}: ${task.title}` });
    const first = this.chat(c.id)[0];
    if (first) this.db.prepare('UPDATE human_tasks SET chat_agent = ?, chat_message_id = ? WHERE id = ?').run(agent, first.id, task.id);
  }

  /** A ticket closed with tasks still open that didn't hold it: they stay, and say so. */
  private noteOrphanedTasks(ticketId: number) {
    const ids = this.db.prepare("SELECT id FROM human_tasks WHERE ticket_id = ? AND status = 'open'").all(ticketId).map((r) => Number(r.id));
    const chat = this.config.agents.some((a) => a.id === this.config.planners[0]);
    for (const id of ids)
      this.addTaskMessage(
        id,
        'system',
        'system',
        `El ticket #${ticketId} se ha cerrado. Esta tarea sigue abierta por si aún quieres hacerla${chat ? ': lo que hagas con ella (o si necesitas algo) se lo cuento al Chat' : ''}. Si ya no hace falta, descártala.`,
      );
  }

  /** «Necesito más información»: the question goes to the task's chat and wakes whoever gave it. */
  askAboutTask(input: { taskId: number; body: string }): HumanTask {
    return this.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'open') throw new BusError(`la tarea T${task.id} ya está cerrada`);
      const body = input.body?.trim();
      if (!body) throw new BusError('di qué necesitas saber');
      this.addTaskMessage(task.id, HUMAN, 'question', body);
      this.db.prepare('UPDATE human_tasks SET asking = 1 WHERE id = ?').run(task.id);
      if (this.toChat(task)) {
        this.tellChat(task, `Sobre la tarea T${task.id} «${task.title}», necesito más información:\n\n${body}\n\n(Respóndeme con task_reply, task_id: ${task.id}.)`);
        return this.task(task.id);
      }
      const t = this.ticket(task.ticketId!);
      this.addMessage(t.id, HUMAN, 'note', `Sobre la tarea T${task.id} «${task.title}», la persona necesita más información:\n\n${body}\n\nRespóndele con task_reply (task_id: ${task.id}).`);
      this.nudgeTicket(t);
      return this.task(task.id);
    });
  }

  /**
   * The person hands an open task to the Chat («Trasladar a…»): they don't know what to do with it.
   * Notes it in the task's thread and returns what to send to the Chat as their message: the task
   * whole, where it came from, and what to look into. The task stays open; the Chat can answer in
   * it (task_reply), take it back (task_cancel) or sort it out on the board.
   */
  handOverTask(input: { taskId: number; to: string; body?: string }): string {
    return this.tx(() => {
      const t = this.task(input.taskId);
      if (t.status !== 'open') throw new BusError(`la tarea T${t.id} ya está cerrada`);
      const note = input.body?.trim() ?? '';
      const to = this.config.agents.find((a) => a.id === input.to)?.name ?? input.to;
      const from = this.config.agents.find((a) => a.id === t.agent)?.name ?? t.agent;
      this.addTaskMessage(t.id, HUMAN, 'note', `Se la he pasado a ${to} para que mire qué hay que hacer.${note ? `\n\n${note}` : ''}`);
      const ticket = t.ticketId === null ? null : this.ticket(t.ticketId);
      const where = ticket
        ? `el ticket #${ticket.id} «${ticket.title}» (ahora ${({ backlog: 'en cola', doing: 'en curso', waiting: 'esperando una respuesta', done: 'cerrado' } as Record<string, string>)[ticket.status] ?? ticket.status})`
        : 'el Chat';
      const lines = [
        `Te paso la tarea T${t.id} «${t.title}», que me puso ${from} desde ${where}${t.blocking ? ' y que lo tiene parado' : ''}. No sé bien qué hacer con ella.`,
        ...(note ? ['', note] : []),
        '',
        'Mira en qué está el ticket y dime, en claro:',
        '- si sigue haciendo falta; si no, retírala con task_cancel;',
        '- si la puede hacer un agente en vez de mí; si es así, organízalo;',
        '- y si de verdad me toca a mí, qué tengo que hacer y por qué, sin dar nada por sabido. Si hace falta, reescríbela con task_reply (con los pasos enteros) para que me quede en la tarea.',
        '',
        `**La tarea T${t.id}**`,
        '',
        `Por qué: ${t.why}`,
        '',
        'Pasos:',
        ...t.steps.map((x, i) => `${i + 1}. ${x}`),
        ...t.commands.map((c) => `\nComando${c.where ? ` (en ${c.where})` : ''}:\n\`\`\`\n${c.run}\n\`\`\``),
        '',
        `Está hecha cuando: ${t.doneWhen}`,
        ...(t.giveBack ? [`Hay que devolverle: ${t.giveBack}`] : []),
        ...this.taskMessages(t.id).filter((m) => m.kind === 'question' || m.kind === 'answer').map((m) => `\n${m.author === HUMAN ? 'Yo' : (this.config.agents.find((a) => a.id === m.author)?.name ?? m.author)}: ${m.body}`),
      ];
      return lines.join('\n');
    });
  }

  /** The agent answers in a task's chat (whoever gave it, or the ticket's owner now). */
  replyToTask(input: { agent: string; taskId: number; body: string; options?: unknown }): HumanTask {
    return this.tx(() => {
      const task = this.task(input.taskId);
      const owner = task.ticketId === null ? task.agent : this.ticket(task.ticketId).owner;
      // A planner may too: the person hands tasks to the Chat («Trasladar a…»).
      if (input.agent !== task.agent && input.agent !== owner && !this.config.planners.includes(input.agent)) throw new BusError(`la tarea T${task.id} es de «${task.agent}», no tuya`);
      const body = input.body?.trim();
      if (!body) throw new BusError('el mensaje está vacío');
      const options = Array.isArray(input.options) ? [...new Set(input.options.map((o) => String(o).trim()).filter(Boolean))] : [];
      if (options.length === 1 || options.length > 6) throw new BusError('«options»: de 2 a 6, si le das a elegir');
      if (options.some((o) => o.length > 120)) throw new BusError('cada opción, como mucho 120 caracteres: lo que se elige, no la explicación (eso va en el mensaje)');
      if (task.status !== 'open' && options.length) throw new BusError(`la tarea T${task.id} ya está cerrada: no hay nada que elegir`);
      this.addTaskMessage(task.id, input.agent, 'answer', body, options);
      this.db.prepare('UPDATE human_tasks SET asking = 0 WHERE id = ?').run(task.id);
      return this.task(task.id);
    });
  }

  /**
   * The person picks one of the options an agent gave in a task's chat. It goes back like an
   * answer: to its ticket (which wakes), or to the Chat for its own tasks and orphans.
   */
  chooseTaskOption(input: { taskId: number; messageId: number; option: string }): HumanTask {
    return this.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'open') throw new BusError(`la tarea T${task.id} ya está cerrada`);
      const m = this.taskMessages(task.id).find((x) => x.id === input.messageId);
      if (!m?.options?.length) throw new BusError('ese mensaje no da a elegir');
      if (m.chosen) throw new BusError(`ya elegiste «${m.chosen}»`);
      const option = m.options.find((o) => o === input.option);
      if (!option) throw new BusError('esa opción no está entre las que te dio');
      this.db.prepare('UPDATE task_messages SET chosen = ? WHERE id = ?').run(option, m.id);
      this.addTaskMessage(task.id, HUMAN, 'answer', `Elijo: ${option}`);
      this.db.prepare('UPDATE human_tasks SET asking = 0 WHERE id = ?').run(task.id);
      const said = `Sobre la tarea T${task.id} «${task.title}», de lo que me propusiste elijo: **${option}**.`;
      if (this.toChat(task)) {
        this.tellChat(task, said);
        return this.task(task.id);
      }
      const t = this.ticket(task.ticketId!);
      this.addMessage(t.id, HUMAN, 'answer', `${said}\n\nSi cambian los pasos, reescríbelos en la tarea con task_reply.`);
      this.update(t.id, { runs_since_human: 0 });
      this.nudgeTicket(t);
      return this.task(task.id);
    });
  }

  /** The agent takes a task back: it found another way, or doesn't need it. */
  cancelTask(input: { agent: string; taskId: number; reason: string }): HumanTask {
    return this.tx(() => {
      const task = this.task(input.taskId);
      const owner = task.ticketId === null ? task.agent : this.ticket(task.ticketId).owner;
      // A planner may too: the person hands tasks to the Chat («Trasladar a…»).
      if (input.agent !== task.agent && input.agent !== owner && !this.config.planners.includes(input.agent)) throw new BusError(`la tarea T${task.id} es de «${task.agent}», no tuya`);
      if (task.status !== 'open') throw new BusError(`la tarea T${task.id} ya está cerrada`);
      const reason = input.reason?.trim();
      if (!reason) throw new BusError('falta «reason»: por qué ya no hace falta');
      this.db.prepare("UPDATE human_tasks SET status = 'cancelled', resolution = ?, asking = 0, resolved_at = ?, updated_at = ? WHERE id = ?").run(reason, now(), now(), task.id);
      this.addTaskMessage(task.id, input.agent, 'system', `Ya no hace falta: ${reason}`);
      return this.task(task.id);
    });
  }

  /**
   * The person closes a task: done (with what it asked to send back) or «no puedo» (with why).
   * A blocking task done lets its ticket go on once nothing else holds it; «no puedo» always
   * wakes the agent, which has to find another way.
   */
  resolveTask(input: { taskId: number; outcome: 'done' | 'cant'; body?: string; form?: unknown }): HumanTask {
    return this.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'open') throw new BusError(`la tarea T${task.id} ya está cerrada`);
      let body = input.body?.trim() ?? '';
      if (input.outcome === 'cant' && !body) throw new BusError('di por qué no puedes hacerla: el agente lo necesita para buscar otro camino');
      // Its form is what it gives back: done means filled in.
      const answers = input.outcome === 'done' && task.form ? checkAnswers(task.form, input.form) : null;
      // In the task's own thread the panel shows the answers apart: there, just the note.
      const note = body;
      if (answers) body = formatAnswers(task.form!, answers, body);
      // It asked for something back and she sent nothing: often there's nothing to give but «hecho». Said plainly, so the agent doesn't wait for it.
      else if (input.outcome === 'done' && task.giveBack && !body) body = `Hecha, sin nada más que devolver (pedías: ${task.giveBack}).`;
      this.db
        .prepare('UPDATE human_tasks SET status = ?, resolution = ?, answers = ?, asking = 0, resolved_at = ?, updated_at = ? WHERE id = ?')
        .run(input.outcome, body || null, answers ? JSON.stringify(answers) : null, now(), now(), task.id);
      const said = answers ? `Formulario enviado.${note ? `\n\n${note}` : ''}` : body;
      this.addTaskMessage(task.id, HUMAN, 'answer', input.outcome === 'done' ? `Hecho.${said ? `\n\n${said}` : ''}` : `No puedo hacerla: ${body}`);
      if (this.toChat(task)) {
        // An orphan's ticket keeps the record, without waking or reopening anything.
        if (task.ticketId !== null)
          this.addMessage(task.ticketId, HUMAN, 'note', `Tarea T${task.id} «${task.title}» ${input.outcome === 'done' ? 'hecha' : 'que no pude hacer'} después de cerrarse el ticket: se lo he contado al Chat.${body ? `\n\n${body}` : ''}`);
        this.tellChat(
          task,
          input.outcome === 'done'
            ? `He hecho la tarea T${task.id} «${task.title}».${body ? `\n\n${body}` : ''}`
            : `No puedo hacer la tarea T${task.id} «${task.title}»: ${body}\n\nBusca otro camino, o dime qué necesitas.`,
        );
        return this.task(task.id);
      }
      const t = this.ticket(task.ticketId!);
      if (input.outcome === 'done') {
        this.addMessage(t.id, HUMAN, 'answer', `Tarea T${task.id} «${task.title}» hecha.${body ? `\n\n${body}` : ''}`);
        this.update(t.id, { runs_since_human: 0 });
        // Waiting on it: go on when nothing else holds the ticket. A non-blocking one is just news.
        if (task.blocking && t.status === 'doing' && t.awaiting === 'task' && !this.blockingTasks(t.id))
          this.update(t.id, t.waitFor.length ? { awaiting: 'tickets' } : this.openChildren(t.id) ? { awaiting: 'children' } : { wake: 1, awaiting: null });
      } else {
        this.addMessage(
          t.id,
          HUMAN,
          'answer',
          `No puedo hacer la tarea T${task.id} «${task.title}»: ${body}\n\nBusca otro camino; si no lo hay, pregúntame con ask_human o cierra el ticket como failed.`,
        );
        this.nudgeTicket(t);
      }
      return this.task(task.id);
    });
  }

  /**
   * The person discards a task: they won't do it, and needn't say why. Its agent hears it on its
   * ticket; a ticket waiting on it goes on without it, like when it's done. The Chat isn't told:
   * that would start a run just to hear «vale».
   */
  dismissTask(input: { taskId: number; body?: string }): HumanTask {
    return this.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'open') throw new BusError(`la tarea T${task.id} ya está cerrada`);
      const body = input.body?.trim() ?? '';
      this.db.prepare("UPDATE human_tasks SET status = 'dismissed', resolution = ?, asking = 0, resolved_at = ?, updated_at = ? WHERE id = ?").run(body || null, now(), now(), task.id);
      this.addTaskMessage(task.id, HUMAN, 'answer', `Descartada.${body ? `\n\n${body}` : ''}`);
      if (task.ticketId === null || task.orphan) return this.task(task.id);
      const t = this.ticket(task.ticketId);
      if (t.status === 'done') return this.task(task.id);
      this.addMessage(
        t.id,
        HUMAN,
        'answer',
        `He descartado la tarea T${task.id} «${task.title}»: no la voy a hacer.${body ? `\n\n${body}` : ''}\n\nSigue sin ella. Si sin ella no se puede, pregúntame con ask_human o cierra el ticket como failed; no me la vuelvas a poner igual.`,
      );
      this.update(t.id, { runs_since_human: 0 });
      if (task.blocking && t.status === 'doing' && t.awaiting === 'task' && !this.blockingTasks(t.id))
        this.update(t.id, t.waitFor.length ? { awaiting: 'tickets' } : this.openChildren(t.id) ? { awaiting: 'children' } : { wake: 1, awaiting: null });
      return this.task(task.id);
    });
  }

  // ── Human-only writes ────────────────────────────────────────────────

  /** With `form`, the answers to the form of the question it waits on; `body` is then an optional note. */
  answer(input: { ticketId: number; body: string; form?: unknown }) {
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      if (t.status !== 'waiting') throw new BusError(`el ticket #${t.id} no está esperando respuesta`);
      // An operator asked to run a command: «Ejecutar» runs it, and the ticket waits for it to
      // finish (Foreman wakes the operator with what it printed). Anything else turns it down.
      const asked = this.messages(t.id).reverse().find((m) => m.kind === 'question');
      if (asked?.approval && input.form === undefined) {
        const command = this.db.prepare("SELECT id, status FROM machine_commands WHERE id = ?").get(asked.approval);
        if (command?.status === 'pending') {
          const yes = /^\s*ejecutar\b/i.test(input.body);
          this.db.prepare('UPDATE machine_commands SET status = ? WHERE id = ?').run(yes ? 'approved' : 'rejected', asked.approval);
          if (yes) {
            this.addMessage(t.id, HUMAN, 'answer', input.body.trim() || 'Ejecutar');
            this.update(t.id, { status: 'doing', awaiting: 'machine', wake: 0, runs_since_human: 0, check_backs: 0 });
            return;
          }
        }
      }
      if (input.form !== undefined) {
        const question = this.messages(t.id).reverse().find((m) => m.kind === 'question');
        if (!question?.form) throw new BusError(`el ticket #${t.id} no espera un formulario`);
        const answers = checkAnswers(question.form, input.form);
        this.addMessage(t.id, HUMAN, 'answer', formatAnswers(question.form, answers, input.body), undefined, { answers });
      } else {
        if (!input.body.trim()) throw new BusError('la respuesta está vacía');
        this.addMessage(t.id, HUMAN, 'answer', input.body);
      }
      this.update(t.id, t.sessionId
        ? { status: 'doing', wake: 1, awaiting: null, runs_since_human: 0, check_backs: 0 }
        : { status: 'backlog', wake: 0, awaiting: null, runs_since_human: 0, check_backs: 0 });
    });
  }

  closeTicket(input: { ticketId: number; body?: string }) {
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
      this.addMessage(t.id, HUMAN, 'result', input.body?.trim() || 'Cerrado a mano.');
      this.update(t.id, { status: 'done', outcome: 'cancelled', awaiting: null, wake: 0 });
      this.dropBlockingTasks(t.id, `Cerraste el ticket #${t.id}.`);
      this.noteOrphanedTasks(t.id);
      if (t.parentId) this.reportToParent(t, HUMAN, 'cancelled', input.body?.trim() || 'Cerrado a mano.');
      this.releaseWaiters(t, 'cancelled', input.body?.trim() || 'Cerrado a mano.');
    });
  }

  reopen(input: { ticketId: number; body: string }) {
    this.tx(() => {
      const t = this.ticket(input.ticketId);
      if (t.status !== 'done') throw new BusError(`el ticket #${t.id} no está cerrado`);
      this.addMessage(t.id, HUMAN, 'note', input.body);
      this.update(t.id, t.sessionId
        ? { status: 'doing', outcome: null, wake: 1, runs_since_human: 0, archived_at: null, lesson_due: 'reopened' }
        : { status: 'backlog', outcome: null, runs_since_human: 0, archived_at: null, lesson_due: 'reopened' });
    });
  }

  // ── Lessons ──────────────────────────────────────────────────────────
  // See specs/lecciones.md. The agent writes them when it closes; the person approves them.

  /** Why this close owes a lesson, if it does. */
  private lessonOwed(t: Ticket): LessonCause | null {
    if (t.deploy || t.loopTurn) return null;
    return t.lessonDue;
  }

  private proposeLesson(t: Ticket, agent: string, cause: LessonCause, text: string) {
    this.db.prepare('INSERT INTO lessons (ticket_id, agent, cause, text, created_at) VALUES (?, ?, ?, ?, ?)').run(t.id, agent, cause, text, now());
    this.addMessage(t.id, 'system', 'system', `Lección propuesta a la persona: «${text}». Si la aprueba, la leerán todos los agentes del proyecto.`);
  }

  /**
   * The project's checks failed on a close: it is noted on the ticket (the person sees what
   * happened) and its close will owe a lesson.
   */
  noteChecksFailed(ticketId: number, results: CheckResult[]) {
    this.tx(() => {
      const t = this.ticket(ticketId);
      this.addMessage(t.id, 'system', 'system', `Las comprobaciones del proyecto no han dejado cerrarlo: ${checksLine(results)}.`);
      if (!t.lessonDue) this.update(t.id, { lesson_due: 'checks' });
    });
  }

  lessons(status?: Lesson['status']): Lesson[] {
    const rows = status
      ? this.db.prepare('SELECT * FROM lessons WHERE status = ? ORDER BY id DESC').all(status)
      : this.db.prepare("SELECT * FROM lessons WHERE status != 'discarded' ORDER BY id DESC").all();
    return rows.map((r) => ({
      id: Number(r.id),
      ticketId: r.ticket_id == null ? null : Number(r.ticket_id),
      agent: String(r.agent),
      cause: r.cause as LessonCause,
      text: String(r.text),
      status: r.status as Lesson['status'],
      createdAt: String(r.created_at),
      decidedAt: r.decided_at == null ? null : String(r.decided_at),
    }));
  }

  /** The person approves (maybe rewording it), discards, or takes back an approved lesson. */
  decideLesson(id: number, decision: 'approve' | 'discard', text?: string) {
    const row = this.db.prepare('SELECT * FROM lessons WHERE id = ?').get(id);
    if (!row) throw new BusError(`no existe la lección ${id}`);
    const body = (text ?? String(row.text)).trim();
    if (!body) throw new BusError('la lección está vacía');
    if (body.length > LESSON_MAX) throw new BusError(`como mucho ${LESSON_MAX} caracteres`);
    this.db.prepare('UPDATE lessons SET status = ?, text = ?, decided_at = ? WHERE id = ?').run(decision === 'approve' ? 'approved' : 'discarded', body, now(), id);
  }

  /** A lesson the person writes herself: approved from the start. */
  addLesson(text: string) {
    const body = text.trim();
    if (!body) throw new BusError('escribe la lección');
    if (body.length > LESSON_MAX) throw new BusError(`como mucho ${LESSON_MAX} caracteres`);
    this.db.prepare("INSERT INTO lessons (ticket_id, agent, cause, text, status, created_at, decided_at) VALUES (NULL, ?, 'own', ?, 'approved', ?, ?)").run(HUMAN, body, now(), now());
  }

  /** The approved lessons, for the prompts: empty when there are none. */
  lessonsNote(): string {
    const rows = this.db.prepare("SELECT text FROM lessons WHERE status = 'approved' ORDER BY id DESC LIMIT ?").all(LESSONS_IN_PROMPT);
    if (!rows.length) return '';
    return `
## Lecciones del proyecto

Lo que el equipo ha aprendido cuando algo salió mal, aprobado por la persona. Tenlo en cuenta en tu trabajo:
${rows.map((r) => `- ${String(r.text).replace(/\s*\n\s*/g, ' ')}`).join('\n')}
`;
  }

  /** One transaction for a module that writes several things (recipes.ts). */
  transaction<T>(fn: () => T): T {
    return this.tx(fn);
  }

  // ── History ──────────────────────────────────────────────────────────
  // Archiving only moves a closed ticket off the board. It doesn't touch updated_at, which
  // says when the ticket last changed (and what a deploy would carry).

  /** Archives every closed ticket still on the board. Returns how many. */
  archiveDone(): number {
    return Number(this.db.prepare("UPDATE tickets SET archived_at = ? WHERE status = 'done' AND archived_at IS NULL").run(now()).changes);
  }

  archive(ticketId: number) {
    const t = this.ticket(ticketId);
    if (t.status !== 'done') throw new BusError(`el ticket #${t.id} no está cerrado: solo se archivan los cerrados`);
    this.db.prepare('UPDATE tickets SET archived_at = ? WHERE id = ?').run(now(), t.id);
  }

  unarchive(ticketId: number) {
    this.db.prepare('UPDATE tickets SET archived_at = NULL WHERE id = ?').run(this.ticket(ticketId).id);
  }

  /** Closed tickets, archived or still on the board, last closed first, optionally matching a text. */
  history(filter: { q?: string; owner?: string; limit?: number; offset?: number } = {}): { tickets: Ticket[]; total: number } {
    const q = filter.q?.trim() ? `%${filter.q.trim()}%` : null;
    const owner = filter.owner || null;
    const where = `status = 'done' AND (? IS NULL OR owner = ? OR from_agent = ?)
      AND (? IS NULL OR ('#' || id) LIKE ? OR title LIKE ? OR spec LIKE ? OR body LIKE ?)`;
    const params = [owner, owner, owner, q, q, q, q, q];
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE ${where}`).get(...params)!.n);
    const tickets = this.db
      .prepare(`SELECT * FROM tickets WHERE ${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, filter.limit ?? 100, filter.offset ?? 0)
      .map(toTicket);
    return { tickets, total };
  }

  // ── Dispatcher ───────────────────────────────────────────────────────

  /** Tickets with something for their agent to do, oldest first. */
  runnable(): Ticket[] {
    return this.db
      .prepare(
        `SELECT * FROM tickets WHERE status = 'backlog' OR (status = 'doing' AND wake = 1)
         ORDER BY CASE priority WHEN 'alta' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, updated_at ASC`,
      )
      .all()
      .map(toTicket)
      // A backlog ticket opened with «after» waits for those to close before it starts.
      .filter((t) => this.config.agents.some((a) => a.id === t.owner) && !(t.status === 'backlog' && (t.waitFor.length || t.specWait.length)));
  }

  /** Hand a ticket back to the human with an explanation, e.g. when a limit is hit. */
  escalate(ticketId: number, reason: string) {
    this.tx(() => {
      this.addMessage(ticketId, 'system', 'question', reason);
      // A limit is a brake: the planner only explains it, it can't lift it for the person.
      if (this.routeToPlanner(this.ticket(ticketId), 'stuck', reason, { explainOnly: true })) return;
      this.update(ticketId, { status: 'waiting', awaiting: 'human', wake: 0 });
    });
  }

  /** Claims the ticket and returns what the agent hasn't seen yet. */
  startRun(ticketId: number): { run: Run; ticket: Ticket; unseen: Message[] } {
    return this.tx(() => {
      const before = this.ticket(ticketId);
      const unseen = this.messages(ticketId, before.lastSeenMessageId);
      const lastSeen = unseen.length ? unseen[unseen.length - 1].id : before.lastSeenMessageId;
      this.update(ticketId, {
        status: 'doing',
        wake: 0,
        awaiting: null,
        wake_at: null,
        runs_since_human: before.runsSinceHuman + 1,
        last_seen_message_id: lastSeen,
      });
      this.db
        .prepare("INSERT INTO runs (ticket_id, agent, status, started_at) VALUES (?, ?, 'running', ?)")
        .run(ticketId, before.owner, now());
      return { run: this.runs(ticketId, 1)[0], ticket: this.ticket(ticketId), unseen };
    });
  }

  finishRun(
    runId: number,
    out: {
      status: Run['status'];
      costUsd?: number | null;
      sessionId?: string | null;
      result?: string | null;
      error?: string | null;
      digest?: RunDigest | null;
    },
  ) {
    this.tx(() => {
      const run = toRun(this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId)!);
      this.db
        .prepare('UPDATE runs SET status = ?, ended_at = ?, cost_usd = ?, session_id = ?, result = ?, error = ?, digest = ? WHERE id = ?')
        .run(
          out.status, now(), out.costUsd ?? null, out.sessionId ?? null, out.result ?? null, out.error ?? null,
          out.digest ? JSON.stringify(out.digest) : null, runId,
        );
      // A ticket reassigned during the run belongs to someone else now: don't hand them this session.
      if (out.sessionId && this.ticket(run.ticketId).owner === run.agent) this.update(run.ticketId, { session_id: out.sessionId });

      // The agent should leave the ticket closed, waiting on someone, or with new input to read.
      // If it just stopped, the human decides what happens next.
      const t = this.ticket(run.ticketId);
      if (t.status !== 'doing' || t.wake || t.awaiting === 'requester' || t.awaiting === 'machine' || t.awaiting === 'permission') return;
      if (this.openChildren(t.id) > 0) return this.update(t.id, { awaiting: 'children' });
      if (t.waitFor.length) return this.update(t.id, { awaiting: 'tickets' });
      if (this.blockingTasks(t.id)) return this.update(t.id, { awaiting: 'task' });
      if (t.wakeAt) return this.update(t.id, { awaiting: 'timer' });
      // Waiting for another ticket's specification or an answer from it (ask_spec).
      if (t.specWait.length || this.pendingQuestionsFrom(t.id).length) return this.update(t.id, { awaiting: 'spec' });

      // A run that was cut (too long or stuck) usually just needs another go: retry it,
      // resuming the session so the agent carries on, and only bother the human if it keeps happening.
      const cuts = out.status === 'timeout' ? this.timeoutsInARow(t.id) : 0;
      const max = this.config.limits.maxTimeoutRetries;
      if (cuts && cuts <= max) {
        this.addMessage(
          t.id,
          'system',
          'note',
          `${out.error ?? 'La ejecución se cortó.'} Reintento automático ${cuts} de ${max}: sigue donde lo dejaste. ` +
            'Si la tarea no cabe en una ejecución, haz una parte, cierra con complete y deja el resto en pending.',
        );
        return this.update(t.id, t.sessionId ? { wake: 1 } : { status: 'backlog' });
      }
      // Cut again and again: the planner looks into it and says what to do, instead of it waiting for the person.
      if (out.status === 'timeout' && this.escalateCut(t, cuts, out)) return;
      const why =
        out.status === 'timeout'
          ? `${out.error ?? 'La ejecución se cortó.'} Ya se ha cortado ${cuts} veces seguidas, así que no lo reintento más: puede que la tarea sea demasiado grande o que algo la bloquee. Puedes dividirla, darle más contexto o cerrarla.`
          : out.status === 'error'
            ? `La ejecución falló: ${out.error ?? 'error desconocido'}`
            : 'El agente terminó sin cerrar el ticket ni pedir nada.';
      const last = out.result ? `\n\nSu última respuesta:\n${out.result}` : '';
      this.addMessage(t.id, 'system', 'question', `${why}${last}\n\nResponde para que siga, o cierra el ticket.`);
      // Cuts first have their own way to the planner (escalateCut); past it, it only explains them to the person.
      if (this.routeToPlanner(t, 'stuck', `${why}${last}`, { explainOnly: out.status === 'timeout' })) return;
      this.update(t.id, { status: 'waiting', awaiting: 'human' });
    });
  }

  /**
   * A ticket cut by the time limit more times than it retries: a ticket for the first planner, to
   * see what it was doing and why it doesn't finish, and to say what to do (in the ticket, or by
   * splitting it, handing it to someone else or closing it). The cut ticket waits for that one and
   * wakes with its answer. Not for the planner's own tickets, nor more than twice for one ticket:
   * then it's the person's.
   */
  private escalateCut(t: Ticket, cuts: number, out: { result?: string | null; error?: string | null }): boolean {
    const planner = this.config.planners[0];
    if (!planner || !this.config.agents.some((a) => a.id === planner) || t.owner === planner || t.from === 'system') return false;
    const before = Number(this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE ticket_id = ? AND author = 'system' AND body LIKE '%se lo he pasado a%para que vea qué pasa%'").get(t.id)?.n ?? 0);
    if (before >= 2) return false;
    const minutes = t.deploy ? this.config.limits.deployTimeoutMinutes : this.config.limits.runTimeoutMinutes;
    const last = out.result?.trim() ? `\n\nLo último que dijo ${t.owner}:\n${out.result.trim().slice(0, 2000)}` : '';
    const look = this.createTicket({
      from: 'system',
      to: planner,
      title: `Desbloquear #${t.id}: se corta por tiempo`,
      why: `El ticket #${t.id} «${t.title}» (de ${t.owner}) se ha cortado ${cuts} veces seguidas por el tiempo máximo de una ejecución (${minutes} min). Hay que ver qué está haciendo y por qué no termina, y decirle cómo seguir, para que no se quede parado esperando a la persona.`,
      context: `Mira #${t.id} con get_ticket: su conversación y sus ejecuciones (los pasos de cada una dicen en qué se le iba el tiempo).${last}`,
      doneWhen: [
        `Sabes por qué #${t.id} no termina (demasiado grande, un comando que se queda colgado, algo que espera y no llega…).`,
        `Lo has desbloqueado: con instrucciones concretas en tu cierre (le llegan a ${t.owner} al despertar), o dividiéndolo, pasándoselo a otro agente o cerrándolo; o, si solo la persona puede decidir, con pass_to_human (ticket_id: ${t.id}) y unas instrucciones para ella. ${INSTRUCTIONS_GUIDE}`,
      ],
      limits: `No hagas tú el trabajo de #${t.id}: desbloquéalo.`,
      priority: 'alta',
    });
    this.addMessage(t.id, 'system', 'note', `${out.error ?? 'La ejecución se cortó.'} Se ha cortado ${cuts} veces seguidas: se lo he pasado a ${planner} (#${look.id}) para que vea qué pasa y te diga cómo seguir. Este ticket espera a #${look.id}.`);
    this.update(t.id, { wait_for: JSON.stringify([look.id]), awaiting: 'tickets', wake: 0 });
    return true;
  }

  // ── Who unblocks: the planner, and the person with its instructions ──

  /**
   * What the first planner does with a ticket that would wait for the person: «human» (the default),
   * it only writes her instructions; «planner», it decides it if it can, and writes them if not.
   */
  // ── The supervisor (supervisor.ts, specs/supervisor.md) ──────────────

  supervisorOn(): boolean {
    return this.setting('supervisor') !== 'off';
  }

  setSupervisor(on: boolean) {
    this.setSetting('supervisor', on ? 'on' : 'off');
  }

  supervisorLog(limit = 60): SupervisorAction[] {
    return this.db
      .prepare('SELECT * FROM supervisor_log ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r: any) => ({ id: Number(r.id), at: String(r.at), ticketId: Number(r.ticket_id), kind: r.kind, summary: String(r.summary), ref: r.ref == null ? null : Number(r.ref) }));
  }

  private logSupervisor(ticketId: number, kind: SupervisorAction['kind'], summary: string, ref: number | null = null) {
    this.db.prepare('INSERT INTO supervisor_log (at, ticket_id, kind, summary, ref) VALUES (?, ?, ?, ?, ?)').run(now(), ticketId, kind, summary, ref);
    // It shows in the live strip like any step (the pulse).
    try {
      this.db
        .prepare('INSERT INTO pulse (at, source, agent, place, href, summary, tokens) VALUES (?, ?, ?, ?, ?, ?, 0)')
        .run(now(), 'supervisor', 'Supervisor', `#${ticketId}`, `#/board/t/${ticketId}`, summary);
    } catch {}
  }

  /**
   * What fell through the cracks, put right without deciding anything: tickets waiting on ones
   * already closed (or gone), and tickets in «doing» that nothing will ever wake (their subtickets,
   * tasks or timer are done, or they were left without a run). `running`: the tickets with a run now.
   * Nothing that only went quiet a moment ago: `staleMs` without a change first.
   */
  supervisorTidy(running: Set<number>, staleMs = 15 * 60_000): SupervisorAction[] {
    const done: SupervisorAction[] = [];
    const stale = new Date(Date.now() - staleMs).toISOString();
    const label = (o: Outcome | null) => (o === 'done' ? 'terminado' : o === 'failed' ? 'fallido' : 'cancelado');
    const note = (t: Ticket, kind: SupervisorAction['kind'], summary: string) => {
      this.logSupervisor(t.id, kind, summary);
      done.push(this.supervisorLog(1)[0]);
    };
    // Waking: like a release, it keeps sleeping on what is still open (subtickets, a blocking task).
    const goOn = (t: Ticket) => this.update(t.id, this.openChildren(t.id) ? { awaiting: 'children' } : this.blockingTasks(t.id) ? { awaiting: 'task' } : { wake: 1, awaiting: null });
    const open = this.db.prepare("SELECT * FROM tickets WHERE status != 'done' AND archived_at IS NULL AND deploy IS NULL ORDER BY id").all().map(toTicket);
    for (const t of open) {
      this.tx(() => {
        // Waiting on tickets closed or gone: releaseWaiters didn't let it go.
        if (t.waitFor.length) {
          const gone = t.waitFor.filter((id) => {
            const w = this.ticketOrNull(id);
            return !w || w.status === 'done';
          });
          if (!gone.length) return;
          const left = t.waitFor.filter((id) => !gone.includes(id));
          const lines = gone.map((id) => {
            const w = this.ticketOrNull(id);
            if (!w) return `#${id} ya no existe.`;
            const result = this.lastResult(id)?.trim();
            return `#${id} «${w.title}», al que esperaba, está ${label(w.outcome)}.${result ? `\n\n${result.slice(0, 1500)}` : ''}`;
          });
          this.addMessage(
            t.id,
            SUPERVISOR,
            'result',
            `${lines.join('\n\n')}${left.length ? `\n\nSigue esperando a ${this.ticketList(left)}.` : '\n\nYa no espera a nada más: sigue.'}`,
          );
          this.update(t.id, { wait_for: left.length ? JSON.stringify(left) : null });
          if (!left.length && t.status === 'doing' && !running.has(t.id)) goOn(t);
          note(t, 'release', `Esperaba a ${gone.map((id) => `#${id}`).join(', ')}, ya ${gone.length === 1 ? 'cerrado' : 'cerrados'}: ${left.length ? 'sigue esperando al resto' : 'lo suelto'}`);
          return;
        }
        if (t.status !== 'doing' || t.wake || running.has(t.id) || t.updatedAt > stale) return;
        let why: string | null = null;
        if (t.awaiting === 'children' && !this.openChildren(t.id)) why = 'Sus subtickets ya están cerrados';
        else if (t.awaiting === 'task' && !this.blockingTasks(t.id)) why = 'La tarea que esperaba ya no está abierta';
        else if (t.awaiting === 'timer' && t.wakeAt && t.wakeAt <= stale) why = 'Su temporizador venció y no se despertó';
        else if (t.awaiting === 'tickets') why = 'Ya no espera a ningún ticket';
        else if (!t.awaiting) why = 'Estaba en marcha sin nadie trabajando en él';
        if (!why) return;
        this.addMessage(t.id, SUPERVISOR, 'note', `${why}: lo despierto para que siga.`);
        goOn(t);
        note(t, 'wake', `${why}: lo despierto`);
      });
    }
    for (const c of this.supervisorQuietChats(staleMs)) {
      this.tx(() => {
        const t = this.ticket(c.ticketId);
        this.addChat({
          conversationId: c.conversationId,
          author: FOREMAN,
          via: 'closed',
          body: `Ya no queda abierto ningún ticket de esta conversación y nadie te había avisado. El último en cerrarse: #${t.id} «${t.title}» (${t.owner}): ${label(t.outcome)}.`,
        });
        note(t, 'chat', `Se cerraron todos los tickets de una conversación del Chat y nadie lo despertó: lo despierto`);
      });
    }
    return done;
  }

  /**
   * Chat conversations left waiting on nothing: their tickets all closed after the Chat's last
   * answer, and only notes came of it (closed before the Chat woke on its last ticket, or a turn
   * that ended while one was closing). Only recent ones (`windowMs`), quiet for `staleMs`, and
   * once per closed ticket. The last ticket closed in each, to wake it about.
   */
  supervisorQuietChats(staleMs = 15 * 60_000, windowMs = 6 * 3600_000): { conversationId: number; ticketId: number }[] {
    const stale = new Date(Date.now() - staleMs).toISOString();
    const since = new Date(Date.now() - windowMs).toISOString();
    const out: { conversationId: number; ticketId: number }[] = [];
    for (const r of this.db.prepare('SELECT DISTINCT chat_conversation_id AS c FROM tickets WHERE chat_conversation_id IS NOT NULL AND updated_at > ?').all(since)) {
      const conversationId = Number(r.c);
      if (this.chatOpenTickets(conversationId)) continue;
      const last = this.db.prepare("SELECT author, via, created_at FROM chat WHERE conversation_id = ? AND author != 'system' ORDER BY id DESC LIMIT 1").get(conversationId);
      // Only when the last word is a note nobody answered: anything else, someone is on it.
      if (!last || String(last.author) !== FOREMAN || last.via !== 'note' || String(last.created_at) > stale || String(last.created_at) < since) continue;
      const answered = String(this.db.prepare("SELECT MAX(created_at) AS at FROM chat WHERE conversation_id = ? AND author NOT IN (?, ?, 'system')").get(conversationId, HUMAN, FOREMAN)?.at ?? '');
      const closed = this.db
        .prepare("SELECT id FROM tickets WHERE chat_conversation_id = ? AND status = 'done' AND updated_at > ? ORDER BY updated_at DESC LIMIT 1")
        .get(conversationId, answered);
      if (!closed) continue;
      const ticketId = Number(closed.id);
      if (this.db.prepare("SELECT 1 FROM supervisor_log WHERE ticket_id = ? AND kind = 'chat'").get(ticketId)) continue;
      out.push({ conversationId, ticketId });
    }
    return out;
  }

  /**
   * Tickets waiting on the person that may only need «seguir»: what the person would see (the
   * question, or the planner's instructions) and nothing the supervisor must never touch: a
   * deploy, a machine's permission, a form (data only she has), a ticket at the runs limit or cut
   * again and again (brakes on spending that she lifts), one already sent on twice, or one whose
   * question was already judged hers. Only after `quietMs`, so the person sees it first.
   */
  supervisorCandidates(quietMs = 5 * 60_000): SupervisorCandidate[] {
    const quiet = new Date(Date.now() - quietMs).toISOString();
    const out: SupervisorCandidate[] = [];
    for (const t of this.db.prepare("SELECT * FROM tickets WHERE status = 'waiting' AND awaiting = 'human' AND archived_at IS NULL AND deploy IS NULL ORDER BY id").all().map(toTicket)) {
      const messages = this.messages(t.id);
      const question = [...messages].reverse().find((m) => m.kind === 'question') ?? null;
      const instructions = [...messages].reverse().find((m) => m.kind === 'instructions') ?? null;
      const ask = [question, instructions].filter((m): m is Message => !!m).sort((a, b) => b.id - a.id)[0];
      if (!ask || ask.createdAt > quiet) continue;
      // Something after it (the person wrote, a note): it isn't simply waiting.
      if (messages[messages.length - 1].id !== ask.id && messages.slice(messages.indexOf(ask) + 1).some((m) => m.author === HUMAN)) continue;
      if (question?.approval || question?.form) continue;
      if (t.runsSinceHuman >= this.config.limits.maxRunsPerTicket) continue;
      if (question && /Ya se ha cortado \d+ veces|Nadie lo reconoce como suyo/.test(question.body)) continue;
      const sent = Number(this.db.prepare("SELECT COUNT(*) AS n FROM supervisor_log WHERE ticket_id = ? AND kind = 'continue'").get(t.id)!.n);
      if (sent >= SUPERVISOR_MAX_CONTINUES) continue;
      if (this.db.prepare("SELECT 1 FROM supervisor_log WHERE ticket_id = ? AND kind = 'left' AND ref = ?").get(t.id, ask.id)) continue;
      out.push({ ticket: t, ask, question, lastResult: this.lastResult(t.id) });
    }
    return out;
  }

  /**
   * The supervisor sends a ticket on, as the person would with «seguir»; but it doesn't reset the
   * runs limit (runs_since_human): that brake stays the person's. Only if it still waits on the
   * same thing (`ref`, the question or instructions it read). Returns whether it did.
   */
  supervisorContinue(input: { ticketId: number; ref: number; body: string; why: string }): boolean {
    return this.tx(() => {
      const t = this.ticketOrNull(input.ticketId);
      if (!t || t.status !== 'waiting' || t.awaiting !== 'human') return false;
      const last = [...this.messages(t.id)].reverse().find((m) => m.kind === 'question' || m.kind === 'instructions' || m.author === HUMAN);
      if (last?.id !== input.ref) return false;
      const body = input.body.trim();
      if (!body) return false;
      this.addMessage(t.id, SUPERVISOR, 'answer', body);
      this.update(t.id, t.sessionId ? { status: 'doing', wake: 1, awaiting: null, check_backs: 0 } : { status: 'backlog', wake: 0, awaiting: null, check_backs: 0 });
      this.logSupervisor(t.id, 'continue', `Le he dicho que siga: ${input.why}`.slice(0, 300), input.ref);
      return true;
    });
  }

  /** The supervisor read it and it is the person's: noted, so it isn't asked again about the same question. */
  supervisorLeave(input: { ticketId: number; ref: number; why: string }) {
    this.logSupervisor(input.ticketId, 'left', `Es tuyo: ${input.why}`.slice(0, 300), input.ref);
  }

  unblocker(): Unblocker {
    return this.setting('unblocker') === 'planner' ? 'planner' : 'human';
  }

  setUnblocker(who: Unblocker) {
    if (!UNBLOCKERS.includes(who)) throw new BusError(`quién desbloquea: ${UNBLOCKERS.join(' o ')}`);
    if (who === 'planner' && !this.config.planners.some((p) => this.config.agents.some((a) => a.id === p)))
      throw new BusError('este proyecto no tiene planificador («planners» en su configuración)');
    this.setSetting('unblocker', who);
  }

  /**
   * Nothing waits for the person without the first planner seeing it first: a question for her
   * (ask_human), a run that failed or stopped without closing, a limit. It gets a ticket of its own
   * and the stuck one waits for it. With «planner» unblocking it decides what it can (its summary
   * wakes the asker); what it can't, and everything with «human» or past ROUTE_LIMIT answers in a
   * row, it hands to the person with instructions (passToHuman). Not for the planner's own tickets,
   * deploys or command approvals. False when it goes straight to the person.
   */
  private routeToPlanner(
    t: Ticket,
    kind: 'question' | 'stuck',
    text: string,
    extra: { options?: string[]; form?: Form | null; images?: number; explainOnly?: boolean } = {},
  ): boolean {
    const planner = this.config.planners[0];
    if (!planner || !this.config.agents.some((a) => a.id === planner) || t.owner === planner || t.deploy) return false;
    const planName = this.config.agents.find((a) => a.id === planner)?.name ?? planner;
    let decide = this.unblocker() === 'planner' && !extra.explainOnly;
    if (decide) {
      const lastHuman = Number(this.db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM messages WHERE ticket_id = ? AND author = ?').get(t.id, HUMAN)!.n);
      const routed = Number(
        this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE ticket_id = ? AND author = 'system' AND id > ? AND body LIKE ?").get(t.id, lastHuman, `%${ROUTED_MARK}%`)!.n,
      );
      if (routed >= ROUTE_LIMIT) {
        this.addMessage(t.id, 'system', 'note', `${planName} ya ha respondido ${routed} veces seguidas por ti en este ticket: esta vez te toca a ti, con sus instrucciones.`);
        decide = false;
      }
    }
    const who = this.config.agents.find((a) => a.id === t.owner)?.name ?? t.owner;
    const asked = [
      text.trim(),
      extra.options?.length ? `Opciones que propone: ${extra.options.map((o) => `«${o}»`).join(', ')}.` : '',
      extra.form
        ? `Lo pide con un formulario «${extra.form.title}»:\n${extra.form.fields.map((f) => `- ${f.label}${f.required ? ' (obligatorio)' : ''}${f.options?.length ? `: ${f.options.join(' / ')}` : ''}`).join('\n')}`
        : '',
      extra.images ? `Con ${extra.images} ${extra.images === 1 ? 'imagen' : 'imágenes'}: míralas en #${t.id}.` : '',
    ].filter(Boolean).join('\n\n');
    const what = kind === 'question' ? `La pregunta de ${who}` : 'Lo que pasó';
    const pass = `pass_to_human (ticket_id: ${t.id}, instructions): #${t.id} pasa a esperar a la persona con tus instrucciones arriba del todo, y su pregunta debajo tal cual. ${INSTRUCTIONS_GUIDE}`;
    const theirs =
      'Es de la persona lo que solo sabe o puede hacer ella (una prueba en su navegador o en un aparato, una cuenta, un gusto suyo, un dato que no está en ningún sitio) ' +
      'y lo irreversible o hacia fuera (desplegar, publicar, borrar datos, escribir a alguien, gastar dinero).';
    const priority = t.priority === 'alta' ? 'alta' : 'normal';
    const look = !decide
      ? this.createTicket({
          from: 'system',
          to: planner,
          title: `${EXPLAIN_TITLE}${t.id}`,
          why: `#${t.id} «${t.title}» (de ${who}) ${kind === 'question' ? 'le pregunta algo a la persona' : 'se ha parado y la espera'}. Ella no sigue el trabajo de los agentes: sin unas instrucciones tuyas no sabe qué se le pide ni para qué.`,
          context: `${what}:\n\n${asked}\n\nEl ticket entero, con get_ticket(${t.id}).`,
          doneWhen: [`Sabes qué se le pide a la persona en #${t.id} y para qué.`, `Se lo has pasado con ${pass}`],
          limits: `No respondas tú por la persona ni hagas el trabajo de #${t.id}: solo se lo explicas.`,
          priority,
        })
      : kind === 'question'
        ? this.createTicket({
            from: 'system',
            to: planner,
            title: `Responder por la persona a #${t.id}: pregunta de ${who}`,
            why: `La persona ha elegido que tú veas antes que ella lo que la para. ${who} le pregunta en #${t.id} «${t.title}»; respóndelo tú si puedes, para que no espere.`,
            context: `${what}:\n\n${asked}\n\nEl ticket entero, con get_ticket(${t.id}).`,
            doneWhen: [
              `Si puedes decidirlo con lo que sabes (el código, las specs, lo que la persona ya dijo en el Chat o en otros tickets), lo decides y cierras este ticket con complete. Tu resumen le llega a ${who} como respuesta: escríbelo para él, con la decisión, por qué y qué hacer.`,
              `${theirs} Eso se lo pasas con ${pass}`,
            ],
            limits: `No hagas tú el trabajo de #${t.id}: solo respondes la pregunta.`,
            priority,
          })
        : this.createTicket({
            from: 'system',
            to: planner,
            title: `Desbloquear #${t.id}: se ha parado`,
            why: `La persona ha elegido que tú veas antes que ella lo que la para. #${t.id} «${t.title}» (de ${who}) se ha parado y le tocaba a ella decir cómo sigue.`,
            context: `${what}:\n\n${asked}\n\nMira #${t.id} con get_ticket: su conversación y sus ejecuciones.`,
            doneWhen: [
              `Sabes por qué se ha parado #${t.id}.`,
              `Lo has desbloqueado: con instrucciones concretas en tu cierre (le llegan a ${who} al despertar), o dividiéndolo, pasándoselo a otro agente o cerrándolo. ${theirs} Eso se lo pasas con ${pass}`,
            ],
            limits: `No hagas tú el trabajo de #${t.id}: desbloquéalo.`,
            priority,
          });
    this.addMessage(
      t.id,
      'system',
      'note',
      decide
        ? `${kind === 'question' ? 'Esta pregunta' : 'Este parón'} lo ve primero ${planName}: se lo he pasado (#${look.id}) ${ROUTED_MARK}. Si no puede decidirlo, te llegará a ti con sus instrucciones.`
        : `Antes de que te llegue, ${planName} te escribe unas instrucciones (#${look.id}): qué necesita de ti y para qué.`,
    );
    this.update(t.id, { status: 'doing', wait_for: JSON.stringify([...t.waitFor, look.id]), awaiting: 'tickets', wake: 0 });
    return true;
  }

  /**
   * The planner hands to the person what was routed to it: its instructions go on the stuck ticket
   * (the panel shows them first), which waits for her with its question as it was, form and all;
   * the planner's ticket closes.
   */
  passToHuman(input: { agent: string; ticketId: number; instructions: string }): Ticket {
    return this.tx(() => {
      if (!this.config.planners.includes(input.agent)) throw new BusError('solo un planificador pasa a la persona lo que le llegó para desbloquear');
      const t = this.ticket(input.ticketId);
      const look = t.waitFor.map((id) => this.ticketOrNull(id)).find((l) => l && l.status !== 'done' && l.from === 'system' && l.owner === input.agent);
      if (!look) throw new BusError(`#${t.id} no está esperando a que tú lo desbloquees`);
      const instructions = input.instructions?.trim() ?? '';
      if (instructions.length < 20) throw new BusError(`faltan las instrucciones para la persona («instructions»): ${INSTRUCTIONS_GUIDE}`);
      const left = t.waitFor.filter((id) => id !== look.id);
      this.addMessage(t.id, input.agent, 'instructions', instructions);
      this.update(t.id, { wait_for: left.length ? JSON.stringify(left) : null, status: 'waiting', awaiting: 'human', wake: 0 });
      this.addMessage(look.id, input.agent, 'result', `Se lo he pasado a la persona con estas instrucciones: #${t.id} la espera a ella.\n\n${instructions}`);
      this.update(look.id, { status: 'done', outcome: 'done', awaiting: null, wake: 0 });
      this.releaseWaiters(look, 'done', `Pasado a la persona (#${t.id}).`);
      return this.ticket(t.id);
    });
  }

  /** How many of the ticket's latest runs ended cut by the dispatcher, without a different run in between. */
  private timeoutsInARow(ticketId: number): number {
    let n = 0;
    for (const r of this.runs(ticketId, 50)) {
      if (r.status !== 'timeout') break;
      n++;
    }
    return n;
  }

  /**
   * A screenshot from Foreman's browser (browser.ts), as a note on the ticket: the person sees what
   * the agent saw. Returns where it is, so the agent can open it with Read.
   */
  attachScreenshot(ticketId: number, author: string, png: Buffer, body: string): string {
    const t = this.ticket(ticketId);
    if (png.length > MAX_IMAGE_BYTES) throw new BusError('la captura pesa demasiado');
    this.assertTicketRoom(t.id, png.length);
    const dir = this.attachmentsDir(t.id);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `navegador-${Date.now()}.png`);
    writeFileSync(path, png);
    this.addMessage(t.id, author, 'note', body, undefined, undefined, [{ name: 'captura.png', type: 'image/png', size: png.length, path }]);
    return path;
  }

  /** Where a ticket's images live: next to the database, one folder per ticket. */
  attachmentsDir(ticketId: number): string {
    return join(dirname(this.config.db), 'attachments', String(ticketId));
  }

  private saveImages(ticketId: number, images: Upload[]): Attachment[] {
    if (images.length > MAX_IMAGES) throw new BusError(`como mucho ${MAX_IMAGES} imágenes por ticket`);
    for (const img of images) {
      if (!IMAGE_TYPES[img.type]) throw new BusError(`«${img.name}» no es una imagen PNG, JPEG, GIF o WebP`);
      if (img.data.length > MAX_IMAGE_BYTES) throw new BusError(`«${img.name}» pasa de ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    }
    const dir = this.attachmentsDir(ticketId);
    mkdirSync(dir, { recursive: true });
    return images.map((img, i) => {
      // Our own file name: the original one is only for display.
      const path = join(dir, `${i + 1}.${IMAGE_TYPES[img.type]}`);
      writeFileSync(path, img.data);
      return { name: img.name.slice(0, 200) || `imagen-${i + 1}`, type: img.type, size: img.data.length, path };
    });
  }

  /**
   * Copies images from the repo for an agent's message, in order. Only regular files inside the
   * root (after resolving links), never in .git or Foreman's data folder (.foreman, .agent-bus), typed by their bytes. All or nothing.
   */
  private copyRepoImages(ticketId: number, paths: string[]): Attachment[] {
    const checked = this.checkRepoImages(paths);
    const dir = this.attachmentsDir(ticketId);
    this.assertTicketRoom(ticketId, checked.reduce((sum, c) => sum + c.size, 0));
    return this.copyChecked(dir, checked);
  }

  /** The repo paths an agent sent, checked: see copyRepoImages. */
  private checkRepoImages(paths: string[]): CheckedImage[] {
    const max = this.config.limits.maxImagesPerMessage;
    if (!Array.isArray(paths)) throw new BusError('«images» es una lista de rutas del repo');
    if (paths.length > max) throw new BusError(`como mucho ${max} imágenes por mensaje (limits.maxImagesPerMessage)`);
    const root = realpathSync(this.config.root);
    return paths.map((p) => {
      const given = String(p ?? '').trim();
      const fail = (why: string) => new BusError(`${given || '(vacía)'}: ${why}`);
      if (!given) throw fail('ruta vacía');
      let real: string;
      try {
        real = realpathSync(isAbsolute(given) ? given : resolve(root, given));
      } catch {
        throw fail('no existe');
      }
      const rel = relative(root, real);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw fail('fuera del repo');
      if (rel.split(sep).some((part) => ['.git', '.foreman', '.agent-bus'].includes(part))) throw fail('no se adjunta nada de .git ni de los datos de Foreman (.foreman, .agent-bus)');
      const st = statSync(real);
      if (!st.isFile()) throw fail('no es un fichero');
      if (st.size > MAX_IMAGE_BYTES) throw fail(`pesa ${(st.size / 1024 / 1024).toFixed(1).replace('.', ',')} MB (máximo ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`);
      const type = sniffImage(real);
      if (!type) throw fail('no es una imagen PNG, JPEG, GIF ni WebP');
      return { real, rel, type, size: st.size };
    });
  }

  private assertTicketRoom(ticketId: number, adding: number) {
    const dir = this.attachmentsDir(ticketId);
    const used = existsSync(dir) ? readdirSync(dir).reduce((sum, f) => sum + statSync(join(dir, f)).size, 0) : 0;
    if (used + adding > MAX_TICKET_IMAGE_BYTES)
      throw new BusError(`el ticket #${ticketId} pasaría de ${MAX_TICKET_IMAGE_BYTES / 1024 / 1024} MB en imágenes`);
  }

  private copyChecked(dir: string, checked: CheckedImage[]): Attachment[] {
    mkdirSync(dir, { recursive: true });
    // Our own names: the batch tag keeps two messages' images apart.
    const tag = randomBytes(4).toString('hex');
    return checked.map((c, i) => {
      const path = join(dir, `a-${tag}-${i + 1}.${IMAGE_TYPES[c.type]}`);
      copyFileSync(c.real, path);
      return { name: c.rel.split(sep).pop()!, type: c.type, size: c.size, path, source: c.rel };
    });
  }

  /** Where a schedule keeps its images, apart from the tickets'. */
  scheduleImagesDir(scheduleId: number): string {
    return join(dirname(this.config.db), 'attachments', 'schedules', String(scheduleId));
  }

  /** A schedule's images, copied again for one of its tickets: each ticket keeps its own. */
  private copyScheduleImages(ticketId: number, images: Attachment[]): Attachment[] {
    const present = images.filter((a) => existsSync(a.path));
    this.assertTicketRoom(ticketId, present.reduce((sum, a) => sum + a.size, 0));
    const dir = this.attachmentsDir(ticketId);
    mkdirSync(dir, { recursive: true });
    const tag = randomBytes(4).toString('hex');
    return present.map((a, i) => {
      const path = join(dir, `s-${tag}-${i + 1}.${IMAGE_TYPES[a.type]}`);
      copyFileSync(a.path, path);
      return { ...a, path };
    });
  }

  /** Removes the files of a folder that `keep` no longer points at. */
  private removeUnused(dir: string, keep: Attachment[]) {
    if (!existsSync(dir)) return;
    const kept = new Set(keep.map((a) => a.path));
    for (const f of readdirSync(dir)) if (!kept.has(join(dir, f))) rmSync(join(dir, f), { force: true });
  }

  /** Drops a ticket's session: its next run starts afresh, with an empty context. */
  forgetSession(ticketId: number) {
    this.db.prepare('UPDATE tickets SET session_id = NULL, context_tokens = NULL WHERE id = ?').run(ticketId);
  }

  /**
   * Open tickets that ran before their context was kept (specs/contexto.md): read once from their
   * last run's log, so their card shows it too. Only those that still resume a session. Returns how many.
   */
  backfillTicketContext(): number {
    const rows = this.db
      .prepare("SELECT t.id, (SELECT MAX(r.id) FROM runs r WHERE r.ticket_id = t.id) AS run FROM tickets t WHERE t.status != 'done' AND t.session_id IS NOT NULL AND t.context_tokens IS NULL")
      .all();
    let filled = 0;
    for (const r of rows) {
      if (r.run == null) continue;
      const path = join(dirname(this.config.db), 'logs', `run-${r.run}.log`);
      if (!existsSync(path)) continue;
      let last: number | null = null;
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (!line.startsWith('{')) continue;
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        const ctx = contextOf(event);
        if (ctx.tokens != null) last = ctx.tokens;
        if (ctx.compacted) last = ctx.compacted.after;
      }
      if (last == null) continue;
      this.setTicketContext(Number(r.id), last);
      filled++;
    }
    return filled;
  }

  /** How full a ticket's conversation is, in tokens. Doesn't touch updated_at: nothing changed for the person. */
  setTicketContext(ticketId: number, tokens: number | null) {
    this.db.prepare('UPDATE tickets SET context_tokens = ? WHERE id = ?').run(tokens, ticketId);
  }

  /** The session of a run in progress, as soon as Claude Code says it (see recoverOrphanRuns). */
  noteRunSession(runId: number, sessionId: string) {
    this.db.prepare("UPDATE runs SET session_id = ? WHERE id = ? AND status = 'running'").run(sessionId, runId);
  }

  /**
   * Runs left `running` by a Foreman that stopped (a restart). Claude Code keeps a session's
   * transcript as it goes, so the ticket wakes in the same session and carries on, told to check
   * what was cut half-way. Back to the person instead: a deploy (resuming one by itself would be
   * risky), a ticket with no session to resume, or one whose last run was cut like this too (so a
   * run that brings Foreman down can't loop).
   */
  recoverOrphanRuns() {
    for (const r of this.db.prepare("SELECT * FROM runs WHERE status = 'running'").all().map(toRun)) {
      const t = this.ticketOrNull(r.ticketId);
      const session = r.sessionId ?? t?.sessionId ?? null;
      const before = this.db.prepare("SELECT error FROM runs WHERE ticket_id = ? AND id < ? AND status != 'running' ORDER BY id DESC LIMIT 1").get(r.ticketId, r.id);
      const again = String(before?.error ?? '') === INTERRUPTED;
      if (!t || t.deploy || !session || t.status !== 'doing' || t.owner !== r.agent || again) {
        this.finishRun(r.id, { status: 'error', sessionId: session, error: again ? `${INTERRUPTED} otra vez` : 'el dispatcher se detuvo durante la ejecución' });
        continue;
      }
      this.tx(() => {
        this.db.prepare("UPDATE runs SET status = 'cancelled', ended_at = ?, session_id = ?, error = ? WHERE id = ?").run(now(), session, INTERRUPTED, r.id);
        this.addMessage(
          t.id,
          'system',
          'note',
          'Foreman se reinició en mitad de tu ejecución. Sigue donde lo dejaste, en la misma sesión. Lo último que hacías puede haberse cortado a medias ' +
            '(un comando, una edición, algo que lanzaste): compruébalo antes de seguir.',
        );
        this.update(t.id, { session_id: session, wake: 1, awaiting: null });
      });
    }
  }
}
