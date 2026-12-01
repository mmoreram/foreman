import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BusError, FOREMAN, type Bus } from './bus.ts';
import { fromEnv, HUMAN, type Config } from './config.ts';
import { registryPath } from './projects.ts';

/**
 * El Consejo (specs/consejo.md): the orchestrators of every project, talking. One of them (or the
 * person) raises a topic; the others it may concern hear it in their Chat and raise their hand or
 * pass, once. Those who raised it and the one who asked become a group, where the real
 * conversation happens. Nobody gives orders to another project: what is agreed, each takes to its
 * own board.
 *
 * It lives in one SQLite file for every project (council.db, beside projects.json), written by the
 * Chats' MCP servers (the council_* tools, council-tools.ts) and by `serve`, whose Council pumps it: it asks Haiku
 * who a topic may concern, closes rounds, forms groups and carries every message into the Chat
 * conversations of the projects it goes to.
 */

export const COUNCIL_LIMITS = {
  titleChars: 120,
  bodyChars: 6000,
  noteChars: 1500,
  minutesChars: 8000,
  /** How long a round waits for answers before the silent ones count as passing. */
  roundMinutes: 30,
  /** Messages from the orchestrators before a group stops and asks the person. */
  groupBudget: 30,
  /** What «Dar más» adds. */
  extraBudget: 20,
  /** Topics a project can have in the air (pending or asking) at once. */
  openTopicsPerProject: 3,
  /** With more projects than this to ask, Haiku picks who it may concern first. */
  triageAbove: 2,
};

export type CouncilMode = 'permission' | 'free';
export type TopicStatus = 'pending' | 'open' | 'triage' | 'asking' | 'grouped' | 'nobody' | 'rejected';
export type Answer = 'asked' | 'interest' | 'contribute' | 'pass' | 'skipped' | 'silent';
export type GroupStatus = 'open' | 'held' | 'closed';

export type CouncilProject = { id: string; name: string; about: string };
export type TopicAnswer = { project: string; answer: Answer; note: string | null; at: string | null; conversation: number | null };
export type Topic = {
  id: number;
  /** A project's id, or «human». */
  author: string;
  conversation: number | null;
  title: string;
  body: string;
  status: TopicStatus;
  createdAt: string;
  closesAt: string | null;
  decidedAt: string | null;
  groupId: number | null;
  answers: TopicAnswer[];
};
export type Member = { project: string; conversation: number | null; joinedAt: string; leftAt: string | null; invitedBy: string | null; introduced: boolean; delivered: number };
export type CouncilMessage = { id: number; groupId: number; author: string; body: string; kind: 'say' | 'join' | 'leave' | 'close' | 'extend'; at: string };
export type Group = {
  id: number;
  topicId: number;
  title: string;
  status: GroupStatus;
  budget: number;
  /** Messages from the orchestrators so far (what the budget counts). */
  used: number;
  createdAt: string;
  closedAt: string | null;
  closedBy: string | null;
  minutes: string | null;
  members: Member[];
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS council_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, about TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS council_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS council_topics (
  id INTEGER PRIMARY KEY,
  author TEXT NOT NULL,
  conversation INTEGER,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closes_at TEXT,
  decided_at TEXT,
  group_id INTEGER,
  told INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS council_answers (
  topic_id INTEGER NOT NULL REFERENCES council_topics(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  conversation INTEGER,
  answer TEXT NOT NULL,
  note TEXT,
  at TEXT,
  PRIMARY KEY (topic_id, project)
);
CREATE TABLE IF NOT EXISTS council_groups (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  budget INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  closed_by TEXT,
  minutes TEXT
);
CREATE TABLE IF NOT EXISTS council_members (
  group_id INTEGER NOT NULL REFERENCES council_groups(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  conversation INTEGER,
  joined_at TEXT NOT NULL,
  left_at TEXT,
  invited_by TEXT,
  introduced INTEGER NOT NULL DEFAULT 0,
  delivered INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, project)
);
CREATE TABLE IF NOT EXISTS council_messages (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES council_groups(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS council_messages_group ON council_messages(group_id, id);
`;

/**
 * Where the Council lives: FOREMAN_COUNCIL, or council.db beside the projects' registry (so a
 * Foreman with a registry of its own, for trying things, has a Council of its own too).
 */
export function councilPath(): string {
  return fromEnv('COUNCIL') || join(dirname(registryPath()), 'council.db');
}

const now = () => new Date().toISOString();
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).trimEnd()}…` : s);

function need(value: unknown, what: string, max: number): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw new BusError(`falta ${what}`);
  if (s.length > max) throw new BusError(`${what}: como mucho ${max} caracteres`);
  return s;
}

const toTopic = (r: any, answers: TopicAnswer[]): Topic => ({
  id: Number(r.id),
  author: String(r.author),
  conversation: r.conversation == null ? null : Number(r.conversation),
  title: String(r.title),
  body: String(r.body),
  status: r.status as TopicStatus,
  createdAt: String(r.created_at),
  closesAt: r.closes_at == null ? null : String(r.closes_at),
  decidedAt: r.decided_at == null ? null : String(r.decided_at),
  groupId: r.group_id == null ? null : Number(r.group_id),
  answers,
});
const toAnswer = (r: any): TopicAnswer => ({ project: String(r.project), answer: r.answer as Answer, note: r.note == null ? null : String(r.note), at: r.at == null ? null : String(r.at), conversation: r.conversation == null ? null : Number(r.conversation) });
const toMember = (r: any): Member => ({
  project: String(r.project),
  conversation: r.conversation == null ? null : Number(r.conversation),
  joinedAt: String(r.joined_at),
  leftAt: r.left_at == null ? null : String(r.left_at),
  invitedBy: r.invited_by == null ? null : String(r.invited_by),
  introduced: !!r.introduced,
  delivered: Number(r.delivered),
});
const toMessage = (r: any): CouncilMessage => ({ id: Number(r.id), groupId: Number(r.group_id), author: String(r.author), body: String(r.body), kind: r.kind, at: String(r.at) });

/** The Council's file. Opened by `serve` for good, and by a Chat's MCP server on each call. */
export class CouncilStore {
  readonly db: DatabaseSync;

  static existing(path = councilPath()): CouncilStore | null {
    return existsSync(path) ? new CouncilStore(path) : null;
  }

  constructor(path = councilPath()) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  private tx<T>(f: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = f();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ── Projects and mode ──────────────────────────────────────────────

  /** The projects this Foreman serves, as `serve` sees them: who can be asked. */
  syncProjects(projects: CouncilProject[]) {
    this.tx(() => {
      this.db.prepare('DELETE FROM council_projects').run();
      const add = this.db.prepare('INSERT INTO council_projects (id, name, about, updated_at) VALUES (?, ?, ?, ?)');
      for (const p of projects) add.run(p.id, p.name, p.about, now());
    });
  }

  projects(): CouncilProject[] {
    return this.db.prepare('SELECT * FROM council_projects ORDER BY rowid').all().map((r: any) => ({ id: String(r.id), name: String(r.name), about: String(r.about) }));
  }

  project(id: string): CouncilProject {
    const p = this.projects().find((x) => x.id === id);
    if (!p) throw new BusError(`no hay ningún proyecto «${id}» en el Consejo (están: ${this.projects().map((x) => x.id).join(', ') || 'ninguno'})`);
    return p;
  }

  name(id: string): string {
    if (id === HUMAN) return 'la persona';
    return this.projects().find((p) => p.id === id)?.name ?? id;
  }

  mode(): CouncilMode {
    const r = this.db.prepare("SELECT value FROM council_settings WHERE key = 'mode'").get();
    return r?.value === 'free' ? 'free' : 'permission';
  }

  setMode(mode: string): CouncilMode {
    if (mode !== 'free' && mode !== 'permission') throw new BusError('mode: «permission» o «free»');
    this.db.prepare("INSERT INTO council_settings (key, value) VALUES ('mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(mode);
    return mode;
  }

  // ── Topics ─────────────────────────────────────────────────────────

  /**
   * A topic raised. A project's waits for the person's permission in «con permiso»; the person's,
   * and any in «libre», go out at once.
   */
  ask(input: { author: string; conversation?: number | null; title: unknown; body: unknown }): Topic {
    const title = need(input.title, 'el título (title)', COUNCIL_LIMITS.titleChars);
    const body = need(input.body, 'el planteamiento (body)', COUNCIL_LIMITS.bodyChars);
    return this.tx(() => {
      if (input.author !== HUMAN) {
        this.project(input.author);
        const open = Number(this.db.prepare("SELECT COUNT(*) AS n FROM council_topics WHERE author = ? AND status IN ('pending', 'open', 'triage', 'asking')").get(input.author)!.n);
        if (open >= COUNCIL_LIMITS.openTopicsPerProject) throw new BusError(`ya tienes ${open} temas en el aire en el Consejo: espera a que se resuelvan`);
        if (this.projects().length < 2) throw new BusError('en el Consejo no hay más proyectos que el tuyo');
      }
      const status: TopicStatus = input.author === HUMAN || this.mode() === 'free' ? 'open' : 'pending';
      const id = Number(
        this.db
          .prepare('INSERT INTO council_topics (author, conversation, title, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(input.author, input.conversation ?? null, title, body, status, now()).lastInsertRowid,
      );
      return this.topic(id);
    });
  }

  topic(id: number): Topic {
    const r = this.db.prepare('SELECT * FROM council_topics WHERE id = ?').get(Number(id));
    if (!r) throw new BusError(`no existe el tema ${id} del Consejo`);
    return toTopic(r, this.db.prepare('SELECT * FROM council_answers WHERE topic_id = ? ORDER BY rowid').all(Number(id)).map(toAnswer));
  }

  topics(limit = 100): Topic[] {
    return this.db
      .prepare('SELECT id FROM council_topics ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r: any) => this.topic(Number(r.id)));
  }

  private topicsWhere(status: TopicStatus): Topic[] {
    return this.db
      .prepare('SELECT id FROM council_topics WHERE status = ? ORDER BY id')
      .all(status)
      .map((r: any) => this.topic(Number(r.id)));
  }

  /** The person lets a pending topic out, or keeps it in. */
  decide(id: number, approve: boolean): Topic {
    return this.tx(() => {
      const t = this.topic(id);
      if (t.status !== 'pending') throw new BusError(`el tema ${id} ya no espera tu permiso`);
      this.db.prepare('UPDATE council_topics SET status = ?, decided_at = ? WHERE id = ?').run(approve ? 'open' : 'rejected', approve ? null : now(), id);
      return this.topic(id);
    });
  }

  /** Who a topic goes to (the rest pass without being asked: they don't concern them). */
  startRound(id: number, ask: string[], skipped: { project: string; why: string }[]) {
    this.tx(() => {
      const t = this.topic(id);
      if (t.status !== 'open' && t.status !== 'triage') return;
      const add = this.db.prepare('INSERT OR REPLACE INTO council_answers (topic_id, project, answer, note, at) VALUES (?, ?, ?, ?, ?)');
      for (const p of ask) add.run(id, p, 'asked', null, null);
      for (const s of skipped) add.run(id, s.project, 'skipped', s.why, now());
      const closes = new Date(Date.now() + COUNCIL_LIMITS.roundMinutes * 60_000).toISOString();
      this.db.prepare("UPDATE council_topics SET status = 'asking', closes_at = ? WHERE id = ?").run(closes, id);
    });
  }

  setTopicStatus(id: number, status: TopicStatus) {
    this.db.prepare('UPDATE council_topics SET status = ? WHERE id = ?').run(status, id);
  }

  /** A project's answer to a topic it was asked: once. */
  reply(input: { topicId: number; project: string; answer: unknown; note?: unknown }): Topic {
    const answer = String(input.answer ?? '');
    if (!['interest', 'contribute', 'pass'].includes(answer)) throw new BusError('answer: «interest» (me interesa), «contribute» (tengo algo que aportar) o «pass» (no me toca)');
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (answer !== 'pass' && !note) throw new BusError('falta «note»: una línea de por qué te interesa o qué aportas');
    if (note.length > COUNCIL_LIMITS.noteChars) throw new BusError(`note: como mucho ${COUNCIL_LIMITS.noteChars} caracteres`);
    return this.tx(() => {
      const t = this.topic(input.topicId);
      const mine = t.answers.find((a) => a.project === input.project);
      if (!mine) throw new BusError(`el tema ${t.id} no se le ha preguntado a tu proyecto`);
      if (t.status !== 'asking') throw new BusError(`la ronda del tema ${t.id} ya se cerró`);
      if (mine.answer !== 'asked') throw new BusError(`ya contestaste al tema ${t.id}`);
      this.db.prepare('UPDATE council_answers SET answer = ?, note = ?, at = ? WHERE topic_id = ? AND project = ?').run(answer, note || null, now(), t.id, input.project);
      return this.topic(t.id);
    });
  }

  setAnswerConversation(topicId: number, project: string, conversation: number) {
    this.db.prepare('UPDATE council_answers SET conversation = ? WHERE topic_id = ? AND project = ?').run(conversation, topicId, project);
  }

  /**
   * The round is over (everyone answered, or the time ran out): the silent ones pass, and those who
   * raised their hand join the one who asked in a group. Returns the group, or null if nobody did.
   */
  closeRound(id: number): Group | null {
    return this.tx(() => {
      const t = this.topic(id);
      if (t.status !== 'asking') return null;
      this.db.prepare("UPDATE council_answers SET answer = 'silent', at = ? WHERE topic_id = ? AND answer = 'asked'").run(now(), id);
      const hands = this.topic(id).answers.filter((a) => a.answer === 'interest' || a.answer === 'contribute');
      if (!hands.length) {
        this.db.prepare("UPDATE council_topics SET status = 'nobody', decided_at = ? WHERE id = ?").run(now(), id);
        return null;
      }
      const at = now();
      const g = Number(
        this.db
          .prepare("INSERT INTO council_groups (topic_id, title, status, budget, created_at) VALUES (?, ?, 'open', ?, ?)")
          .run(id, t.title, COUNCIL_LIMITS.groupBudget, at).lastInsertRowid,
      );
      const add = this.db.prepare('INSERT INTO council_members (group_id, project, conversation, joined_at) VALUES (?, ?, ?, ?)');
      if (t.author !== HUMAN) add.run(g, t.author, t.conversation, at);
      for (const h of hands) add.run(g, h.project, h.conversation, at);
      this.db.prepare("UPDATE council_topics SET status = 'grouped', decided_at = ?, group_id = ? WHERE id = ?").run(at, g, id);
      return this.group(g);
    });
  }

  /** Topics whose author hasn't heard how they ended (nobody raised a hand, the person kept it in). */
  untold(): Topic[] {
    return this.db
      .prepare("SELECT id FROM council_topics WHERE told = 0 AND status IN ('nobody', 'rejected') AND author != ? ORDER BY id")
      .all(HUMAN)
      .map((r: any) => this.topic(Number(r.id)));
  }

  markTold(id: number) {
    this.db.prepare('UPDATE council_topics SET told = 1 WHERE id = ?').run(id);
  }

  pending(): Topic[] {
    return this.topicsWhere('pending');
  }
  inTriage(): Topic[] {
    return this.topicsWhere('triage');
  }

  /** A project that can't be asked after all (it has no Chat): it passes, with why. */
  skipAnswer(topicId: number, project: string, why: string) {
    this.db.prepare("UPDATE council_answers SET answer = 'skipped', note = ?, at = ? WHERE topic_id = ? AND project = ? AND answer = 'asked'").run(why, now(), topicId, project);
  }
  toTriage(): Topic[] {
    return this.topicsWhere('open');
  }
  asking(): Topic[] {
    return this.topicsWhere('asking');
  }

  // ── Groups ─────────────────────────────────────────────────────────

  group(id: number): Group {
    const r: any = this.db.prepare('SELECT * FROM council_groups WHERE id = ?').get(Number(id));
    if (!r) throw new BusError(`no existe el grupo ${id} del Consejo`);
    const used = Number(this.db.prepare("SELECT COUNT(*) AS n FROM council_messages WHERE group_id = ? AND kind = 'say' AND author != ?").get(r.id, HUMAN)!.n);
    return {
      id: Number(r.id),
      topicId: Number(r.topic_id),
      title: String(r.title),
      status: r.status as GroupStatus,
      budget: Number(r.budget),
      used,
      createdAt: String(r.created_at),
      closedAt: r.closed_at == null ? null : String(r.closed_at),
      closedBy: r.closed_by == null ? null : String(r.closed_by),
      minutes: r.minutes == null ? null : String(r.minutes),
      members: this.db.prepare('SELECT * FROM council_members WHERE group_id = ? ORDER BY rowid').all(r.id).map(toMember),
    };
  }

  groups(limit = 100): Group[] {
    return this.db
      .prepare('SELECT id FROM council_groups ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r: any) => this.group(Number(r.id)));
  }

  /** Groups still going (open or waiting for the person), for delivering. */
  liveGroups(): Group[] {
    return this.db
      .prepare("SELECT id FROM council_groups WHERE status != 'closed' OR EXISTS (SELECT 1 FROM council_members m WHERE m.group_id = council_groups.id AND m.left_at IS NULL AND m.delivered < (SELECT COALESCE(MAX(id), 0) FROM council_messages WHERE group_id = council_groups.id)) ORDER BY id")
      .all()
      .map((r: any) => this.group(Number(r.id)));
  }

  messages(groupId: number, after = 0): CouncilMessage[] {
    return this.db.prepare('SELECT * FROM council_messages WHERE group_id = ? AND id > ? ORDER BY id').all(groupId, after).map(toMessage);
  }

  private member(g: Group, project: string): Member {
    const m = g.members.find((x) => x.project === project && !x.leftAt);
    if (!m) throw new BusError(`tu proyecto no está en el grupo ${g.id}`);
    return m;
  }

  /** A message to the group: from a member, or from the person (who is always in). */
  say(input: { groupId: number; author: string; body: unknown }): CouncilMessage {
    const body = need(input.body, 'el mensaje (body)', COUNCIL_LIMITS.bodyChars);
    return this.tx(() => {
      const g = this.group(input.groupId);
      if (g.status === 'closed') throw new BusError(`el grupo ${g.id} está cerrado`);
      if (input.author !== HUMAN) {
        this.member(g, input.author);
        if (g.status === 'held') throw new BusError(`el grupo ${g.id} ha llegado a su límite de mensajes y espera a la persona: no escribas más hasta que te llegue algo`);
      }
      const id = Number(this.db.prepare("INSERT INTO council_messages (group_id, author, body, kind, at) VALUES (?, ?, ?, 'say', ?)").run(g.id, input.author, body, now()).lastInsertRowid);
      if (input.author !== HUMAN && g.used + 1 >= g.budget) this.db.prepare("UPDATE council_groups SET status = 'held' WHERE id = ?").run(g.id);
      return toMessage(this.db.prepare('SELECT * FROM council_messages WHERE id = ?').get(id));
    });
  }

  /** The person gives a held group more room. */
  extend(groupId: number, extra = COUNCIL_LIMITS.extraBudget): Group {
    return this.tx(() => {
      const g = this.group(groupId);
      if (g.status === 'closed') throw new BusError(`el grupo ${g.id} está cerrado`);
      this.db.prepare("UPDATE council_groups SET budget = ?, status = 'open' WHERE id = ?").run(Math.max(g.budget, g.used) + extra, g.id);
      this.db.prepare("INSERT INTO council_messages (group_id, author, body, kind, at) VALUES (?, ?, ?, 'extend', ?)").run(g.id, HUMAN, `La persona deja seguir al grupo: ${extra} mensajes más.`, now());
      return this.group(g.id);
    });
  }

  /** Someone brings another project in (a member, or the person). */
  invite(input: { groupId: number; by: string; project: string; why: unknown }): Group {
    const why = need(input.why, 'por qué (why)', COUNCIL_LIMITS.noteChars);
    return this.tx(() => {
      const g = this.group(input.groupId);
      if (g.status === 'closed') throw new BusError(`el grupo ${g.id} está cerrado`);
      if (input.by !== HUMAN) {
        this.member(g, input.by);
        // «Con permiso»: who joins a group is the person's call, as which topics go out.
        if (this.mode() !== 'free') throw new BusError(`el Consejo está «con permiso»: solo la persona invita a otro proyecto a un grupo. Pídeselo en el grupo (council_say), diciendo a quién y por qué`);
      }
      this.project(input.project);
      const was = g.members.find((m) => m.project === input.project);
      if (was && !was.leftAt) throw new BusError(`${this.name(input.project)} ya está en el grupo`);
      if (was) this.db.prepare('UPDATE council_members SET left_at = NULL, introduced = 0, invited_by = ?, joined_at = ? WHERE group_id = ? AND project = ?').run(input.by, now(), g.id, input.project);
      else this.db.prepare('INSERT INTO council_members (group_id, project, joined_at, invited_by) VALUES (?, ?, ?, ?)').run(g.id, input.project, now(), input.by);
      this.db.prepare("INSERT INTO council_messages (group_id, author, body, kind, at) VALUES (?, ?, ?, 'join', ?)").run(g.id, input.by, `${this.name(input.by)} invita a ${this.name(input.project)}: ${why}`, now());
      return this.group(g.id);
    });
  }

  leave(input: { groupId: number; project: string; why?: unknown }): Group {
    return this.tx(() => {
      const g = this.group(input.groupId);
      this.member(g, input.project);
      const why = typeof input.why === 'string' && input.why.trim() ? `: ${clip(input.why.trim(), COUNCIL_LIMITS.noteChars)}` : '.';
      this.db.prepare('UPDATE council_members SET left_at = ? WHERE group_id = ? AND project = ?').run(now(), g.id, input.project);
      this.db.prepare("INSERT INTO council_messages (group_id, author, body, kind, at) VALUES (?, ?, ?, 'leave', ?)").run(g.id, input.project, `${this.name(input.project)} deja el grupo${why}`, now());
      // The last one out closes it: nobody would ever speak in it again.
      if (!g.members.some((m) => !m.leftAt && m.project !== input.project) && g.status !== 'closed')
        this.db.prepare("UPDATE council_groups SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ?").run(now(), input.project, g.id);
      return this.group(g.id);
    });
  }

  /** The group is done: what was decided and what each takes with it (the minutes). */
  closeGroup(input: { groupId: number; by: string; minutes?: unknown }): Group {
    const minutes = typeof input.minutes === 'string' ? input.minutes.trim() : '';
    if (input.by !== HUMAN && !minutes) throw new BusError('falta el acta (minutes): qué se ha decidido y qué se lleva cada proyecto');
    if (minutes.length > COUNCIL_LIMITS.minutesChars) throw new BusError(`minutes: como mucho ${COUNCIL_LIMITS.minutesChars} caracteres`);
    return this.tx(() => {
      const g = this.group(input.groupId);
      if (g.status === 'closed') throw new BusError(`el grupo ${g.id} ya está cerrado`);
      if (input.by !== HUMAN) this.member(g, input.by);
      this.db.prepare("UPDATE council_groups SET status = 'closed', closed_at = ?, closed_by = ?, minutes = ? WHERE id = ?").run(now(), input.by, minutes || null, g.id);
      this.db
        .prepare("INSERT INTO council_messages (group_id, author, body, kind, at) VALUES (?, ?, ?, 'close', ?)")
        .run(g.id, input.by, `${input.by === HUMAN ? 'La persona' : this.name(input.by)} cierra el grupo.${minutes ? `\n\nActa:\n\n${minutes}` : ''}`, now());
      return this.group(g.id);
    });
  }

  setMember(groupId: number, project: string, fields: { conversation?: number; introduced?: boolean; delivered?: number }) {
    if (fields.conversation !== undefined) this.db.prepare('UPDATE council_members SET conversation = ? WHERE group_id = ? AND project = ?').run(fields.conversation, groupId, project);
    if (fields.introduced !== undefined) this.db.prepare('UPDATE council_members SET introduced = ? WHERE group_id = ? AND project = ?').run(fields.introduced ? 1 : 0, groupId, project);
    if (fields.delivered !== undefined) this.db.prepare('UPDATE council_members SET delivered = MAX(delivered, ?) WHERE group_id = ? AND project = ?').run(fields.delivered, groupId, project);
  }

  /** What waits on the person: topics to let out, groups at their limit. */
  waiting(): number {
    const topics = Number(this.db.prepare("SELECT COUNT(*) AS n FROM council_topics WHERE status = 'pending'").get()!.n);
    const groups = Number(this.db.prepare("SELECT COUNT(*) AS n FROM council_groups WHERE status = 'held'").get()!.n);
    return topics + groups;
  }

  /** The minutes of a closed group, as a document for a brain. */
  minutesDocument(groupId: number): { name: string; text: string } {
    const g = this.group(groupId);
    if (g.status !== 'closed') throw new BusError('el grupo aún no está cerrado');
    const t = this.topic(g.topicId);
    const slug = g.title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || `grupo-${g.id}`;
    const lines = [
      `# ${g.title}`,
      '',
      `Grupo G${g.id} del Consejo de Foreman, del ${g.createdAt.slice(0, 10)} al ${(g.closedAt ?? '').slice(0, 10)}. Con: ${g.members.map((m) => this.name(m.project)).join(', ')}.`,
      '',
      '## La pregunta',
      '',
      `${this.name(t.author)}: ${t.body}`,
      '',
      '## Acta',
      '',
      g.minutes ?? '(Cerrado sin acta.)',
      '',
      '## La conversación',
      '',
      ...this.messages(g.id).map((m) => `- **${this.name(m.author)}** (${m.at.slice(0, 16).replace('T', ' ')}): ${m.body.replace(/\n+/g, ' ')}`),
    ];
    return { name: `consejo-g${g.id}-${slug}.md`, text: lines.join('\n') };
  }
}

// ── What goes into the Chats ──────────────────────────────────────────

/** A project as the Council's pump needs it: its board (to write in its Chat) and its Chat (to wake it). */
export type CouncilSeat = {
  id: string;
  name: string;
  bus: Bus;
  config: Config;
  /** The agent that answers its Chat (the first planner), or null if it has none. */
  chatAgent: () => string | null;
  /** Something new in its Chat: answer it now rather than in the next round. */
  poke: () => void;
};

/** Haiku picks who a topic may concern. Returns the ids to ask, or null to ask everyone. */
export type Triage = (topic: Topic, candidates: CouncilProject[], author: string) => Promise<{ ask: string[]; why: Record<string, string> } | null>;

/** What a project is about, for the triage and for the others: its agents and what they do. */
export function aboutProject(config: Config): string {
  const lines = config.agents.slice(0, 12).map((a) => `- ${a.name}: ${clip(a.description.replace(/\s+/g, ' '), 200)}`);
  return clip(lines.join('\n'), 2400);
}

/** A tool's full name, in code marks (the Chat shows these notes as Markdown, where __ is bold). */
const tool = (config: Config, name: string) => `\`mcp__${config.mcpName}__${name}\``;

/** The Council's side in `serve`: every few seconds it moves topics and groups along. */
export class Council {
  readonly store: CouncilStore;
  private seats: () => CouncilSeat[];
  private triage: Triage;
  private triaging = new Set<number>();
  private onChange: () => void;
  version = 0;

  constructor(store: CouncilStore, seats: () => CouncilSeat[], triage: Triage, onChange: () => void = () => {}) {
    this.store = store;
    this.seats = seats;
    this.triage = triage;
    this.onChange = onChange;
  }

  private changed() {
    this.version++;
    this.onChange();
  }

  /** The projects served now, into the Council's file (the MCP servers read who can be asked). */
  sync() {
    // Only projects with a Chat (a planner) can hear anything.
    this.store.syncProjects(this.seats().filter((s) => s.chatAgent()).map((s) => ({ id: s.id, name: s.name, about: aboutProject(s.config) })));
  }

  private seat(id: string): CouncilSeat | null {
    return this.seats().find((s) => s.id === id) ?? null;
  }

  /** A note in a project's Chat: in its conversation if it still exists, or in a new one. */
  private post(seat: CouncilSeat, conversation: number | null, title: string, body: string, wake: boolean): number | null {
    const agent = seat.chatAgent();
    if (!agent) return null;
    let id = conversation;
    if (id != null) {
      try {
        seat.bus.chatConversation(id);
      } catch {
        id = null;
      }
    }
    if (id == null) id = seat.bus.startChat({ agent, title, body, author: FOREMAN, via: wake ? 'council' : 'council-note' }).id;
    else seat.bus.addChat({ conversationId: id, author: FOREMAN, via: wake ? 'council' : 'council-note', body });
    seat.poke();
    return id;
  }

  private pumps = 0;

  /** Every few seconds: triage, deliver, close rounds, carry messages. Never throws. */
  pump() {
    try {
      // Once a minute, who is in the Council again: a project's agents (and so what it is about) change.
      if (++this.pumps % 30 === 0) this.sync();
      this.step();
    } catch (e) {
      console.error('foreman: consejo:', e);
    }
  }

  /** One topic, one member: what goes wrong with it is logged and doesn't stop the rest. */
  private safely(what: string, f: () => void) {
    try {
      f();
    } catch (e) {
      console.error(`foreman: consejo (${what}):`, e);
    }
  }

  private step() {
    let moved = false;
    // A triage cut short (a restart while Haiku answered): it goes again.
    for (const t of this.store.inTriage()) if (!this.triaging.has(t.id)) this.store.setTopicStatus(t.id, 'open');
    // Topics let out: who may they concern?
    for (const t of this.store.toTriage()) {
      if (this.triaging.has(t.id)) continue;
      moved = true;
      this.safely(`tema ${t.id}`, () => this.startTriage(t));
    }
    // Questions not yet in the Chats they go to.
    for (const t of this.store.asking()) {
      this.safely(`tema ${t.id}`, () => {
        for (const a of t.answers.filter((x) => x.answer === 'asked' && x.conversation == null)) {
          const seat = this.seat(a.project);
          if (!seat) continue;
          const c = this.post(seat, null, `Consejo: ${t.title}`, this.questionText(t, seat), true);
          if (c != null) this.store.setAnswerConversation(t.id, a.project, c);
          else this.store.skipAnswer(t.id, a.project, 'No tiene Chat.');
          moved = true;
        }
        const fresh = this.store.topic(t.id);
        const done = !fresh.answers.some((a) => a.answer === 'asked');
        if (done || (fresh.closesAt && fresh.closesAt <= new Date().toISOString())) {
          this.store.closeRound(t.id);
          moved = true;
        }
      });
    }
    // The author hears how it ended, when nobody raised a hand or the person kept it in.
    for (const t of this.store.untold()) {
      const seat = this.seat(t.author);
      if (!seat) continue;
      this.safely(`tema ${t.id}`, () => {
        const text =
          t.status === 'rejected'
            ? `La persona no ha dejado salir tu tema del Consejo T${t.id} «${t.title}». No lo vuelvas a plantear igual; si hace falta, pregúntale por qué.`
            : `Nadie más ha levantado la mano en el tema del Consejo T${t.id} «${t.title}».\n\n${this.answersText(t)}\n\nSigue por tu cuenta.`;
        this.post(seat, t.conversation, `Consejo: ${t.title}`, text, t.status === 'nobody');
        this.store.markTold(t.id);
        moved = true;
      });
    }
    // Groups: introductions, then every message to those who didn't write it.
    for (const g of this.store.liveGroups()) {
      for (const m of g.members.filter((x) => !x.leftAt)) {
        const seat = this.seat(m.project);
        if (!seat) continue;
        this.safely(`grupo ${g.id}, ${m.project}`, () => {
          const messages = this.store.messages(g.id, m.introduced ? m.delivered : 0);
          const last = messages.length ? messages[messages.length - 1].id : m.delivered;
          if (!m.introduced) {
            const c = this.post(seat, m.conversation, `Grupo: ${g.title}`, this.introText(g, seat, messages), g.status !== 'closed');
            if (c == null) return;
            this.store.setMember(g.id, m.project, { conversation: c, introduced: true, delivered: last });
            moved = true;
            return;
          }
          const theirs = messages.filter((x) => x.author !== m.project);
          if (theirs.length) {
            // Only what others say wakes it; a join, a leave or the close are notes for its next turn.
            const wake = theirs.some((x) => x.kind === 'say' || x.kind === 'extend') && g.status !== 'closed';
            const c = this.post(seat, m.conversation, `Grupo: ${g.title}`, this.messagesText(g, theirs, seat), wake);
            // Not posted (it has no Chat now): kept for when it can be.
            if (c == null) return;
            if (c !== m.conversation) this.store.setMember(g.id, m.project, { conversation: c });
            moved = true;
          }
          if (last > m.delivered) this.store.setMember(g.id, m.project, { delivered: last });
        });
      }
    }
    if (moved) this.changed();
  }

  private startTriage(t: Topic) {
    this.triaging.add(t.id);
    this.store.setTopicStatus(t.id, 'triage');
    const candidates = this.store.projects().filter((p) => p.id !== t.author);
    const everyone = candidates.map((p) => p.id);
    const go = (ask: string[], why: Record<string, string>) => {
      try {
        const skipped = candidates.filter((p) => !ask.includes(p.id)).map((p) => ({ project: p.id, why: why[p.id] || 'Según su descripción, no le toca.' }));
        this.store.startRound(t.id, ask, skipped);
        if (!ask.length) this.store.closeRound(t.id);
        this.changed();
      } catch (e) {
        // Back to «open» on the next pump (the recovery at the top of step), and tried again.
        console.error(`foreman: consejo (tema ${t.id}):`, e);
      } finally {
        this.triaging.delete(t.id);
      }
    };
    if (candidates.length <= COUNCIL_LIMITS.triageAbove) return go(everyone, {});
    let asked: Promise<Awaited<ReturnType<Triage>>>;
    try {
      asked = this.triage(t, candidates, t.author);
    } catch {
      return go(everyone, {});
    }
    // Haiku failing or answering nonsense means asking everyone, never a topic left hanging.
    asked
      .then((r) => r, () => null)
      .then((r) => go(r ? r.ask.filter((id) => candidates.some((p) => p.id === id)) : everyone, r?.why ?? {}))
      .catch(() => {});
  }

  private who(id: string) {
    return id === HUMAN ? 'la persona' : this.store.name(id);
  }

  private questionText(t: Topic, seat: CouncilSeat): string {
    return [
      `${t.author === HUMAN ? 'La persona plantea' : `${this.who(t.author)} plantea`} un tema en el Consejo de proyectos (tema T${t.id}):`,
      '',
      `**${t.title}**`,
      '',
      t.body,
      '',
      `Mira si le toca a tu proyecto (${seat.name}) y contesta una sola vez con ${tool(seat.config, 'council_reply')} (topic_id ${t.id}):`,
      '- «interest»: os afecta o os interesa estar en la conversación; di por qué en una línea.',
      '- «contribute»: tenéis algo que aportar (algo ya hecho, una experiencia, un dato); dilo en una nota corta.',
      '- «pass»: no os toca. Es lo normal; no hace falta explicarlo.',
      '',
      'Si levantas la mano, se forma un grupo con quien preguntó y los demás que la levanten, y la conversación sigue allí. Aquí no hables con la persona: contesta y termina tu turno con una línea de lo que has contestado.',
    ].join('\n');
  }

  private answersText(t: Topic): string {
    const label: Record<Answer, string> = { asked: 'sin contestar', interest: 'le interesa', contribute: 'tiene algo que aportar', pass: 'pasa', skipped: 'no le toca', silent: 'no contestó' };
    return t.answers.map((a) => `- ${this.who(a.project)}: ${label[a.answer]}${a.note && a.answer !== 'skipped' ? `. ${a.note}` : ''}`).join('\n');
  }

  private introText(g: Group, seat: CouncilSeat, before: { author: string; body: string; kind: string }[]): string {
    const t = this.store.topic(g.topicId);
    const members = g.members.filter((m) => !m.leftAt).map((m) => `${this.who(m.project)}${m.project === t.author ? ' (preguntó)' : ''}`);
    const me = g.members.find((m) => m.project === seat.id);
    const why = me?.invitedBy ? `${this.who(me.invitedBy)} ha invitado a tu proyecto al grupo G${g.id} del Consejo.` : t.author === seat.id ? `Tu tema del Consejo T${t.id} ha formado el grupo G${g.id}.` : `Levantaste la mano en el tema T${t.id}: ya estás en el grupo G${g.id}.`;
    return [
      why,
      '',
      `**${g.title}** · con ${members.join(', ')}. La persona lo lee todo y puede escribir.`,
      '',
      `La pregunta (${this.who(t.author)}): ${t.body}`,
      '',
      'Lo que contestó cada uno:',
      this.answersText(t),
      ...(before.length ? ['', 'Lo que se ha dicho hasta ahora:', ...before.map((m) => `- ${this.who(m.author)}: ${m.body}`)] : []),
      '',
      `Cómo se habla aquí: escribe al grupo con ${tool(seat.config, 'council_say')} (group_id ${g.id}); les llega a los demás en su Chat. ` +
        'Al grano, y solo cuando tengas algo que añadir: no contestes por cortesía, y si no te toca hablar, termina tu turno sin escribir. ' +
        'Nadie manda en otro proyecto: lo que acordéis, cada uno lo lleva a su tablero (create_ticket). ' +
        `Cuando esté resuelto, ciérralo con ${tool(seat.config, 'council_close')} y el acta: qué se ha decidido y qué se lleva cada proyecto.`,
      g.status === 'closed' ? '\nEl grupo ya está cerrado: es solo para que lo sepas.' : '',
    ].join('\n');
  }

  private messagesText(g: Group, messages: CouncilMessage[], seat: CouncilSeat): string {
    // Who speaks, capitalised at the start of a line; what happens (a join, the close), as it is: it can span lines.
    const speaker = (id: string) => (id === HUMAN ? 'La persona' : this.who(id));
    const lines = messages.map((m) => (m.kind === 'say' ? `**${speaker(m.author)}:** ${m.body}` : m.body));
    const tail =
      g.status === 'closed'
        ? 'El grupo está cerrado. Si te toca algo del acta, llévalo a tu tablero.'
        : g.status === 'held'
          ? 'El grupo ha llegado a su límite de mensajes y espera a la persona: no escribas en él hasta que te llegue algo.'
          : `Contesta con ${tool(seat.config, 'council_say')} (group_id ${g.id}) solo si tienes algo que añadir.`;
    return `Grupo G${g.id} «${g.title}» del Consejo:\n\n${lines.join('\n\n')}\n\n${tail}`;
  }
}

/** The prompt Haiku answers to pick who a topic may concern. */
export function triagePrompt(t: Topic, candidates: CouncilProject[], authorName: string): string {
  return [
    'Eres el filtro del Consejo de Foreman: los orquestadores de varios proyectos se plantean temas entre ellos. Decide a qué proyectos les puede tocar este tema.',
    'Ante la duda, inclúyelo: es peor dejar fuera a quien le toca que preguntar de más. Deja fuera solo lo que claramente no tiene nada que ver.',
    '',
    `Plantea: ${authorName}`,
    `Título: ${t.title}`,
    `Planteamiento: ${clip(t.body, 3000)}`,
    '',
    'Los proyectos:',
    ...candidates.map((p) => `### ${p.id} (${p.name})\n${p.about || '(sin descripción)'}`),
    '',
    'Responde solo con JSON, sin nada más: {"ask": ["id", …], "why": {"id que dejas fuera": "por qué, en pocas palabras"}}',
  ].join('\n');
}

export function parseTriage(text: string | null): { ask: string[]; why: Record<string, string> } | null {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (!Array.isArray(j.ask)) return null;
    const why: Record<string, string> = {};
    for (const [k, v] of Object.entries(j.why ?? {})) if (typeof v === 'string') why[k] = clip(v, 200);
    return { ask: j.ask.map(String), why };
  } catch {
    return null;
  }
}
