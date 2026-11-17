import type { Attachment, Bus, Message, Ticket } from './bus.ts';
import { formatLocal } from './schedule.ts';

/** Where an agent finds the images of a message or a ticket: the copies, and where they came from. */
const imageList = (images: Attachment[]) =>
  images.map((a, i) => `${i + 1}. ${a.path}${a.source ? ` (copia de ${a.source})` : ` («${a.name}»)`}`).join('\n');

const STATUS: Record<Ticket['status'], string> = {
  backlog: 'Por hacer',
  doing: 'En marcha',
  waiting: 'Esperando al humano',
  done: 'Hecho',
};

export function ticketLine(t: Ticket): string {
  const outcome = t.outcome && t.outcome !== 'done' ? ` (${t.outcome})` : '';
  const priority = t.priority !== 'normal' ? ` [prioridad ${t.priority}]` : '';
  return `#${t.id} [${STATUS[t.status]}${outcome}]${priority} ${t.from} → ${t.owner}: ${t.title}`;
}

export function messageText(m: Message): string {
  const options = m.options ? `\nOpciones: ${m.options.join(' · ')}` : '';
  const images = m.images.length ? `\nImágenes (ábrelas con Read):\n${imageList(m.images)}` : '';
  // The supervisor (supervisor.ts) sends tickets on where the person would only have said «seguir».
  const who = m.author === 'supervisor' ? 'supervisor (el supervisor de Foreman, en lugar de la persona: solo hacía falta seguir)' : m.author;
  return `— ${who} (${m.kind}, ${m.createdAt}):\n${m.body}${options}${images}`;
}

/** The ticket's standard sections, in the order of docs/contract.md. */
export function specText(bus: Bus, t: Ticket): string {
  const name = (id: string) => (id === 'human' ? 'la persona' : `${id} (${bus.config.agents.find((a) => a.id === id)?.name ?? id})`);
  const sections: [string, string][] = [
    ['Qué', t.title],
    ['Para quién', `${name(t.owner)}, pedido por ${name(t.from)}`],
    ['Prioridad', t.priority],
  ];
  if (t.spec) {
    sections.push(['Por qué', t.spec.why]);
    if (t.spec.context) sections.push(['Contexto', t.spec.context]);
    sections.push([
      'Hecho cuando',
      t.spec.doneWhen.length ? t.spec.doneWhen.map((c) => `- ${c}`).join('\n') : 'Cuando esté hecho lo que pide el ticket.',
    ]);
    if (t.spec.limits) sections.push(['Límites', t.spec.limits]);
    if (t.spec.notes) sections.push(['Comentarios', t.spec.notes]);
  }
  if (t.body) sections.push(['Detalle', t.body]);
  if (t.attachments.length)
    sections.push([
      'Imágenes',
      `${t.from === 'human' ? 'La persona adjuntó' : `«${t.from}» adjuntó`} estas imágenes, en este orden. Ábrelas con Read antes de empezar:\n` +
        imageList(t.attachments),
    ]);
  if (t.schedule)
    sections.push([
      'Programado',
      `Lo abrió el autopilot: programación #${t.schedule.id} (${t.schedule.rule}). ` +
        `Esta ocurrencia es la del ${formatLocal(Date.parse(t.schedule.due), bus.config.timezone)} (${bus.config.timezone}): trabaja para esa fecha.` +
        (t.schedule.preview ? `\n\nVista previa de la programación (lo que la persona vio al programarla):\n${t.schedule.preview}` : ''),
    ]);
  if (t.todo)
    sections.push([
      'TODO.md',
      `Es la tarea «${t.todo.key}» de la sección «${t.todo.section}». Cuando cierres este ticket con complete (outcome done), Foreman marcará su casilla: no la marques tú.`,
    ]);
  return sections.map(([h, b]) => `## ${h}\n${b}`).join('\n\n');
}

/** A ticket as an agent reads it: header, standard sections, thread and subtickets. */
export function ticketText(bus: Bus, t: Ticket, messages = bus.messages(t.id)): string {
  const parts = [ticketLine(t)];
  if (t.parentId) parts.push(`Subticket de #${t.parentId}.`);
  parts.push('', specText(bus, t));
  // Working in parallel (specs/especificaciones.md): what it waits for, its specification, and questions to it.
  if (t.specWait.length) parts.push('', `Espera la especificación de ${t.specWait.map((n) => `#${n}`).join(', ')} para empezar.`);
  const waiters = bus.specWaiters(t.id);
  if (waiters.length && !t.contract)
    parts.push('', `**${waiters.map((w) => `#${w.id}`).join(', ')} ${waiters.length === 1 ? 'espera' : 'esperan'} tu especificación para empezar: publícala con publish_spec antes de nada.**`);
  const asked = bus.specQuestions({ to: t.id, status: 'pending' });
  if (asked.length)
    parts.push('', `**Preguntas sin contestar sobre tu ticket (contesta con answer_spec antes de nada):**\n${asked.map((q) => `- P${q.id}, de #${q.fromTicket}: ${q.questions.replace(/\n/g, ' ')}`).join('\n')}`);
  if (t.contract) parts.push('', `## Especificación (versión ${t.contract.version}${t.contract.readers.length ? `; la usan ${t.contract.readers.map((n) => `#${n}`).join(', ')}` : ''})\n${t.contract.text}`);
  if (messages.length) parts.push('\n## Conversación\n' + messages.map(messageText).join('\n\n'));
  const children = bus.children(t.id);
  if (children.length) parts.push('\n## Subtickets\n' + children.map(ticketLine).join('\n'));
  return parts.join('\n');
}
