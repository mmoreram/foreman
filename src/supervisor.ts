import type { Bus, SupervisorAction, SupervisorCandidate } from './bus.ts';

/**
 * The supervisor (specs/supervisor.md): every few minutes it looks at what is stopped in a project
 * and keeps it flowing. First with code, which is free: tickets waiting on others already closed,
 * and tickets in «doing» that nothing will wake, are let go (Bus.supervisorTidy). Then, with Haiku
 * and only for those: tickets waiting on the person that only need «seguir» are sent on
 * (Bus.supervisorContinue); the rest are left to her, noted so they aren't asked about again.
 *
 * It decides nothing of substance: no choice between real alternatives, nothing irreversible or
 * outward, no data only the person has. The brakes on spending (the runs limit, repeated cuts)
 * stay hers, and so do deploys, machine permissions and forms.
 */

export const SUPERVISOR_LIMITS = {
  /** How often it goes round. */
  everyMs: 10 * 60_000,
  /** The first round, after a start: once what a restart cut has resumed. */
  firstMs: 2 * 60_000,
  /** Haiku calls in one round, at most (the rest wait for the next). */
  judgedPerRound: 6,
};

export type Verdict = { continue: boolean; reply: string; why: string };
/** Asks Haiku (no tools) and returns its text, or null. */
export type Ask = (prompt: string) => Promise<string | null>;
export type SupervisorRound = { at: string; tidied: number; continued: number; left: number };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

/** What Haiku reads to decide whether a ticket only needs «seguir». */
export function verdictPrompt(c: SupervisorCandidate): string {
  const t = c.ticket;
  const ask = c.ask;
  return [
    'Eres el supervisor de un tablero de tickets entre agentes de IA. Un ticket está parado esperando a la persona. Decide si lo único que hace falta es decirle al agente que siga, sin que la persona decida nada.',
    '',
    'Solo es «seguir» si:',
    '- lo que se pide es continuar, confirmar lo que el propio agente propone como obvio, o cerrar con lo ya hecho;',
    '- no hay que elegir entre alternativas reales con consecuencias distintas;',
    '- no es irreversible ni hacia fuera: desplegar, publicar, borrar datos, escribir a alguien, gastar dinero, tocar producción, pagar, dar de alta algo;',
    '- no hace falta un dato, una cuenta, una prueba o un gusto que solo tiene la persona;',
    '- no es un error que necesite que alguien lo investigue o lo arregle a mano.',
    'Ante la duda, no es «seguir»: es de la persona.',
    '',
    `Ticket #${t.id}: ${t.title}`,
    `Agente: ${t.owner}`,
    '',
    `${ask.kind === 'instructions' ? 'Instrucciones que le ha escrito el planificador a la persona' : `Lo que pregunta (${ask.author === 'system' ? 'el sistema, porque el agente se paró' : ask.author})`}:`,
    clip(ask.body, 4000),
    ...(c.question && c.question.id !== ask.id ? ['', 'La pregunta original:', clip(c.question.body, 2000)] : []),
    ...(c.question?.options?.length ? ['', `Opciones: ${c.question.options.map((o) => `«${o}»`).join(', ')}`] : []),
    ...(c.lastResult ? ['', 'Lo último que entregó:', clip(c.lastResult, 1500)] : []),
    '',
    'Responde solo con JSON, sin nada más:',
    '{"continue": true|false, "reply": "si continue: lo que se le dice al agente, en español, corto y concreto (si hay opciones, exactamente una de ellas)", "why": "por qué, en una frase"}',
  ].join('\n');
}

export function parseVerdict(text: string | null, options: string[] | null): Verdict | null {
  const m = text?.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const why = typeof j.why === 'string' ? clip(j.why.trim(), 240) : '';
    if (j.continue !== true) return { continue: false, reply: '', why: why || 'Necesita algo de la persona.' };
    let reply = typeof j.reply === 'string' ? j.reply.trim() : '';
    // With options, it must be one of them, as written: anything else, the person decides.
    if (options?.length) {
      const hit = options.find((o) => o.trim().toLowerCase() === reply.toLowerCase());
      if (!hit) return { continue: false, reply: '', why: 'Hay que elegir entre opciones.' };
      reply = hit;
    }
    if (!reply) return null;
    return { continue: true, reply: clip(reply, 1000), why: why || 'Solo hacía falta seguir.' };
  } catch {
    return null;
  }
}

export class Supervisor {
  private bus: Bus;
  private running: () => Set<number>;
  private ask: Ask;
  private onChange: () => void;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  last: SupervisorRound | null = null;
  /** Foreman is about to restart: no new round. */
  hold = false;

  constructor(bus: Bus, running: () => Set<number>, ask: Ask, onChange: () => void = () => {}) {
    this.bus = bus;
    this.running = running;
    this.ask = ask;
    this.onChange = onChange;
  }

  start() {
    if (this.timer) return;
    const go = () => void this.round().catch((e) => console.error('foreman: supervisor:', e));
    this.timer = setTimeout(() => {
      go();
      this.timer = setInterval(go, SUPERVISOR_LIMITS.everyMs);
      this.timer.unref?.();
    }, SUPERVISOR_LIMITS.firstMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer), clearInterval(this.timer);
    this.timer = null;
  }

  /** One round: tidy with code, then judge with Haiku what may only need «seguir». */
  async round(): Promise<SupervisorRound | null> {
    if (this.busy || this.hold || !this.bus.supervisorOn()) return null;
    this.busy = true;
    try {
      const tidied: SupervisorAction[] = this.bus.supervisorTidy(this.running());
      let continued = 0;
      let left = 0;
      for (const c of this.bus.supervisorCandidates().slice(0, SUPERVISOR_LIMITS.judgedPerRound)) {
        let verdict: Verdict | null = null;
        try {
          verdict = parseVerdict(await this.ask(verdictPrompt(c)), c.question?.options ?? null);
        } catch {}
        // No answer from Haiku: it tries again next round.
        if (!verdict) continue;
        if (verdict.continue && this.bus.supervisorContinue({ ticketId: c.ticket.id, ref: c.ask.id, body: verdict.reply, why: verdict.why })) continued++;
        else if (!verdict.continue) {
          this.bus.supervisorLeave({ ticketId: c.ticket.id, ref: c.ask.id, why: verdict.why });
          left++;
        }
      }
      this.last = { at: new Date().toISOString(), tidied: tidied.length, continued, left };
      if (tidied.length || continued || left) this.onChange();
      return this.last;
    } finally {
      this.busy = false;
    }
  }
}
