import { BusError, FOREMAN, type Bus } from './bus.ts';
import type { VideoPluginId } from './video.ts';

/**
 * Permissions (specs/permisos.md): what an agent or the Chat asks the person to allow expressly,
 * and that only she grants. Each request shows as a notice in the panel with «Conceder» and
 * «Denegar»; nothing else decides it: not the supervisor, not an advisor, not the Council, not a
 * message that says she agreed. The server only takes the decision from the browser (server.ts).
 *
 * Some permissions are only a yes or no for the agent (`free`); others are Foreman's to carry out
 * when granted (`tiktok_publish_now`, and the same for YouTube and X): the agent never does it itself, so the grant is the act.
 * The handlers live in `serve` (`on`), the requests come from the MCP of each run.
 */

export type PermissionStatus = 'pending' | 'granted' | 'denied' | 'withdrawn';

/** What is asked: `free`, a yes or no the agent acts on; the rest, what Foreman does once granted. */
export type PermissionAction = 'free' | `${VideoPluginId}_publish_now` | 'videos_publish_now';

export type Permission = {
  id: number;
  action: PermissionAction;
  /** What it allows, in one line, as the person reads it in the notice. */
  title: string;
  /** Why, and what happens if she grants it. */
  detail: string;
  payload: Record<string, any>;
  agent: string | null;
  ticketId: number | null;
  /** The Chat message it was asked from (its conversation hears the answer). */
  chatMessageId: number | null;
  status: PermissionStatus;
  /** Why she denied it, or why the agent withdrew it. */
  note: string | null;
  /** What Foreman did when it was granted, in words. */
  result: string | null;
  requestedAt: string;
  decidedAt: string | null;
  updatedAt: string;
};

export const PERM = { title: 200, detail: 4000, note: 1000 };

const now = () => new Date().toISOString();
const toPermission = (r: Record<string, any>): Permission => ({
  id: Number(r.id),
  action: r.action,
  title: r.title,
  detail: r.detail ?? '',
  payload: r.payload ? JSON.parse(r.payload) : {},
  agent: r.agent ?? null,
  ticketId: r.ticket_id == null ? null : Number(r.ticket_id),
  chatMessageId: r.chat_message_id == null ? null : Number(r.chat_message_id),
  status: r.status,
  note: r.note ?? null,
  result: r.result ?? null,
  requestedAt: r.requested_at,
  decidedAt: r.decided_at ?? null,
  updatedAt: r.updated_at,
});

const STATUS: Record<PermissionStatus, string> = { pending: 'esperando a la persona', granted: 'concedido', denied: 'denegado', withdrawn: 'retirado' };

/** A permission in one line, for the agents. */
export function permissionLine(p: Permission): string {
  const why = p.status === 'denied' || p.status === 'withdrawn' ? (p.note ? `: «${p.note}»` : '') : p.status === 'granted' && p.result ? `: ${p.result}` : '';
  return `P${p.id} «${p.title}» — ${STATUS[p.status]}${why}`;
}

/** What Foreman does when a permission is granted: gives back what came of it, in words; throws to leave it pending. */
export type PermissionHandler = (p: Permission) => string;

/** The permissions of a project, in its database (permissions, in the SCHEMA of bus.ts). */
export class Permissions {
  private bus: Bus;
  private handlers = new Map<PermissionAction, PermissionHandler>();

  constructor(bus: Bus) {
    this.bus = bus;
  }

  private get db() {
    return this.bus.db;
  }

  /** What Foreman does (in `serve`) when one of these is granted. */
  on(action: PermissionAction, fn: PermissionHandler) {
    this.handlers.set(action, fn);
  }

  get(id: number): Permission | null {
    const r = this.db.prepare('SELECT * FROM permissions WHERE id = ?').get(id);
    return r ? toPermission(r) : null;
  }

  list(opts: { status?: PermissionStatus[]; limit?: number; ticketId?: number; agent?: string } = {}): Permission[] {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (opts.status?.length) where.push(`status IN (${opts.status.map(() => '?').join(', ')})`), values.push(...opts.status);
    if (opts.ticketId != null) where.push('ticket_id = ?'), values.push(opts.ticketId);
    if (opts.agent) where.push('agent = ?'), values.push(opts.agent);
    return this.db
      .prepare(`SELECT * FROM permissions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
      .all(...values, opts.limit ?? 100)
      .map(toPermission);
  }

  /** The ones waiting for the person, oldest first: the panel's notices. */
  pending(): Permission[] {
    return this.list({ status: ['pending'], limit: 200 }).reverse();
  }

  /**
   * Asks the person. From a ticket, the ticket waits for her answer (awaiting `permission`); from
   * the Chat, the answer reaches its conversation and wakes it.
   */
  request(input: { action?: PermissionAction; title: unknown; detail?: unknown; payload?: Record<string, unknown>; agent: string | null; ticketId: number | null; chatMessageId: number | null }): Permission {
    const action = input.action ?? 'free';
    const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
    const detail = typeof input.detail === 'string' ? input.detail.trim() : '';
    if (!title) throw new BusError('di qué quieres hacer, en una línea («title»): es lo que lee la persona en el aviso');
    if (title.length > PERM.title) throw new BusError(`«title» como mucho ${PERM.title} caracteres: el detalle va en «detail»`);
    if (detail.length > PERM.detail) throw new BusError(`«detail» como mucho ${PERM.detail} caracteres`);
    if (input.ticketId != null) {
      const t = this.bus.ticket(input.ticketId);
      if (t.status === 'done') throw new BusError(`el ticket #${t.id} ya está cerrado`);
    }
    const at = now();
    const id = Number(
      this.db
        .prepare('INSERT INTO permissions (action, title, detail, payload, agent, ticket_id, chat_message_id, status, requested_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(action, title, detail, JSON.stringify(input.payload ?? {}), input.agent, input.ticketId, input.chatMessageId, 'pending', at, at).lastInsertRowid,
    );
    if (input.ticketId != null) this.bus.awaitPermission(input.ticketId, `Pedido el permiso P${id} a la persona: «${title}». El ticket espera a que lo conceda o lo deniegue.`);
    return this.get(id)!;
  }

  /** The agent that asked takes it back (it no longer needs it). */
  withdraw(id: number, agent: string, reason: string): Permission {
    const p = this.get(id);
    if (!p) throw new BusError(`no existe el permiso P${id}`);
    if (p.agent !== agent) throw new BusError(`el permiso P${id} lo pidió «${p.agent ?? 'Foreman'}», no tú`);
    if (p.status !== 'pending') throw new BusError(`el permiso P${id} ya está ${STATUS[p.status]}`);
    const done = this.set(id, 'withdrawn', { note: reason.trim() || 'Ya no hace falta.' });
    if (done.ticketId != null) this.bus.permissionDecided(done.ticketId, `Retirado el permiso P${id} «${done.title}».`);
    return done;
  }

  /** Withdrawn by Foreman (what it was for went away: the video was cancelled or replaced). */
  drop(id: number, note: string) {
    const p = this.get(id);
    if (!p || p.status !== 'pending') return;
    this.set(id, 'withdrawn', { note });
    if (p.ticketId != null) this.bus.permissionDecided(p.ticketId, `Retirado el permiso P${id} «${p.title}»: ${note}`);
  }

  /**
   * The person decides: only from the panel (server.ts takes it only from the browser). Granting
   * one that Foreman carries out runs it first: if that fails, it stays pending and she sees why.
   */
  decide(id: number, grant: boolean, note = ''): Permission {
    const p = this.get(id);
    if (!p) throw new BusError(`no existe el permiso P${id}`);
    if (p.status !== 'pending') throw new BusError(`el permiso P${id} ya está ${STATUS[p.status]}: recarga`);
    const why = note.trim().slice(0, PERM.note);
    let result: string | null = null;
    if (grant) {
      const handler = this.handlers.get(p.action);
      if (p.action !== 'free' && !handler) throw new BusError('Foreman no sabe hacer esto ahora mismo: recarga');
      result = handler ? handler(p) : null;
    }
    const done = this.set(id, grant ? 'granted' : 'denied', { note: grant ? null : why || null, result, decided: true });
    this.tell(done);
    return done;
  }

  /** Whoever asked hears it: the ticket (which carries on), or the Chat's conversation (which answers). */
  private tell(p: Permission) {
    const body = grantedText(p);
    if (p.ticketId != null) {
      try {
        this.bus.permissionDecided(p.ticketId, body);
      } catch {}
    }
    const from = p.chatMessageId != null ? this.bus.chatMessage(p.chatMessageId) : null;
    if (from) this.bus.addChat({ conversationId: from.conversationId, author: FOREMAN, via: 'permission', body });
  }

  private set(id: number, status: PermissionStatus, fields: { note?: string | null; result?: string | null; decided?: boolean }): Permission {
    const at = now();
    const sets = ['status = ?', 'updated_at = ?'];
    const values: (string | null)[] = [status, at];
    if (fields.note !== undefined) sets.push('note = ?'), values.push(fields.note);
    if (fields.result !== undefined) sets.push('result = ?'), values.push(fields.result);
    if (fields.decided) sets.push('decided_at = ?'), values.push(at);
    this.db.prepare(`UPDATE permissions SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    return this.get(id)!;
  }
}

/** What the asker reads when she decides. */
function grantedText(p: Permission): string {
  if (p.status === 'granted')
    return `La persona ha concedido el permiso P${p.id}: «${p.title}».${p.result ? ` ${p.result}` : p.action === 'free' ? ' Puedes hacerlo, solo eso y como lo pediste.' : ''}`;
  return `La persona ha denegado el permiso P${p.id}: «${p.title}».${p.note ? ` Motivo: ${p.note}` : ''} No lo hagas.`;
}
