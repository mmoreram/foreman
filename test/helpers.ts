import type { Bus, NewTicket } from '../src/bus.ts';

/** A valid ticket with the standard parts filled in; tests override what they care about. */
export function ticket(bus: Bus, input: Partial<NewTicket> & Pick<NewTicket, 'from' | 'to'>) {
  return bus.createTicket({ title: 'Tarea', why: 'Porque sí', doneWhen: ['Hecho'], ...input });
}
