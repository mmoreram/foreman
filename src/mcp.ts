import { FORM_SCHEMA } from './forms.ts';
import { BUTTON_LIMITS, type PanelButton } from './buttons.ts';
import { createInterface } from 'node:readline';
import { Bus, BusError, DEPLOY_STEPS, MAX_SCHEDULE_PREVIEW, STEP_STATUSES, type Schedule, type Status, type StepStatus } from './bus.ts';
import { formatLocal, nextOccurrence } from './schedule.ts';
import { fromEnv, type Config } from './config.ts';
import { ticketLine, ticketText } from './format.ts';
import { misroutes, ownerOf } from './routing.ts';

type Args = Record<string, any>;
type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call: (args: Args) => string;
};

const str = (description: string) => ({ type: 'string', description });
const int = (description: string) => ({ type: 'integer', description });
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/**
 * MCP server (stdio) the dispatcher gives every agent run. Who is calling comes from
 * FOREMAN_AGENT and the ticket being worked on from FOREMAN_TICKET (or their old names,
 * AGENT_BUS_*, from a dispatcher started before the rename). An interactive session without
 * them passes `as` to say which agent it is.
 */
/**
 * `waits`: whether the dispatcher that launched this server knows how to wake a ticket that waits
 * on others (wait_for, «after»). One started before they existed doesn't: it would leave the
 * ticket to the person and start an «after» ticket early, so they are left out until it restarts.
 */
export function tools(bus: Bus, env: { agent?: string; ticketId?: number; waits?: boolean; chatMessageId?: number }): Tool[] {
  const me = (a: Args): string => {
    const id = env.agent ?? a.as;
    if (!id) throw new BusError('falta «as»: di qué agente eres');
    if (!bus.config.agents.some((x) => x.id === id)) throw new BusError(`no existe el agente «${id}»`);
    return id;
  };
  const ticketId = (a: Args): number => {
    const id = a.ticket_id ?? env.ticketId;
    if (!id) throw new BusError('falta ticket_id');
    return Number(id);
  };
  const as = env.agent ? {} : { as: str('Tu id de agente (solo fuera del dispatcher).') };
  // Forms need a panel that draws them: left out, like the rest of what's new, until it restarts.
  const form = env.waits === false ? {} : { form: FORM_SCHEMA };
  const docsAgent = bus.config.docsAgent;
  const max = bus.config.limits.maxImagesPerMessage;
  const images = {
    type: 'array',
    items: { type: 'string' },
    description:
      `Imágenes del repo que se verán con el mensaje, en este orden (opcional): rutas relativas a la raíz. PNG, JPEG, GIF o WebP, ` +
      `hasta ${max} y 5 MB cada una. Foreman guarda una copia de cómo están ahora: la persona ve y aprueba exactamente eso.`,
  };
  // Deploys get a tool to mark their steps, and close with what's new.
  let deploying = false;
  // A loop turn closes with loop_decide.
  let turn = false;
  try {
    const current = env.ticketId ? bus.ticket(env.ticketId) : null;
    deploying = !!current?.deploy;
    turn = !!current?.loopTurn;
  } catch {}

  const list: Tool[] = [
    {
      name: 'list_agents',
      description: 'Lista los agentes del proyecto: id, nombre, de qué se encargan y qué rutas del repo son suyas.',
      inputSchema: schema({}),
      call: () =>
        bus.config.agents
          .map((a) => `${a.id} — ${a.name}: ${a.description}${a.owns?.length ? `\n  Rutas: ${a.owns.join(', ')}` : ''}`)
          .join('\n'),
    },
    {
      name: 'who_owns',
      description:
        'Dice de qué agente es cada ruta del repo. Úsalo antes de create_ticket si dudas a quién pedir algo, ' +
        'y antes de tocar un fichero que quizá no sea tuyo.',
      inputSchema: schema(
        { paths: { type: 'array', items: { type: 'string' }, description: 'Rutas relativas a la raíz del repo.' } },
        ['paths'],
      ),
      call: (a) =>
        (a.paths as string[])
          .map((p) => {
            const o = ownerOf(bus.config, p);
            return o ? `${p} → ${o.agent} (${o.pattern})` : `${p} → sin dueño declarado: decide por las descripciones de list_agents o pregunta a dev`;
          })
          .join('\n'),
    },
    {
      name: 'get_ticket',
      description: 'Lee un ticket con su conversación y sus subtickets. Sin ticket_id, el tuyo actual.',
      inputSchema: schema({ ticket_id: int('Número de ticket.') }),
      call: (a) => ticketText(bus, bus.ticket(ticketId(a))),
    },
    {
      name: 'list_tickets',
      description: 'Lista tickets, los más recientes primero.',
      inputSchema: schema({
        status: { type: 'string', enum: ['backlog', 'doing', 'waiting', 'done'] },
        owner: str('Id del agente responsable.'),
      }),
      call: (a) =>
        bus.tickets({ status: a.status as Status, owner: a.owner, limit: 50 }).map(ticketLine).join('\n') ||
        'No hay tickets.',
    },
    {
      name: 'create_ticket',
      description:
        'Pide a otro agente una dependencia del ticket que estás haciendo: crea un subticket del tuyo, con el estándar de ticket del contrato de Foreman. ' +
        'Solo la persona y los agentes planificadores abren tickets nuevos sin ticket padre. ' +
        'El otro agente no ve tu conversación: el ticket tiene que bastar para hacerlo sin preguntar. Admite Markdown. ' +
        'No esperes ni consultes: termina tu turno. Cuando el otro agente lo cierre, se te despertará en este mismo ticket con su resultado.',
      inputSchema: schema(
        {
          ...as,
          to: str('Para quién: id del agente que debe hacerlo (who_owns o list_agents).'),
          title: str('Qué: la tarea en una línea, empezando por un verbo («Mostrar las facetas de color como muestras»).'),
          why: str('Por qué: el problema o el objetivo, y para qué servirá.'),
          context: str('Contexto: lo que ya existe y puede usar (rutas de ficheros, funciones, datos, decisiones tomadas).'),
          done_when: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Hecho cuando (opcional): criterios comprobables para darlo por terminado, uno por elemento. ' +
              'Ponlos cuando haya algo concreto que comprobar; sin ellos, está hecho cuando esté hecho lo que pide el ticket.',
          },
          limits: str('Límites: lo que no debe tocar ni hacer (opcional).'),
          notes: str('Comentarios: cualquier otra cosa útil (opcional).'),
          priority: { type: 'string', enum: ['alta', 'normal', 'baja'], description: 'Por defecto, normal.' },
          images,
          ...(env.ticketId
            ? {}
            : { parent_id: int('El ticket tuyo en curso del que esto es una dependencia. Sin él, solo si eres planificador.') }),
          ...(env.waits === false
            ? {}
            : {
                after: {
                  type: 'array',
                  items: { type: 'integer' },
                  description:
                    'Tickets que tienen que cerrarse antes de que este empiece (opcional): se queda en Backlog hasta entonces y le llegan sus resultados. ' +
                    'Para ordenar trabajo que depende de otro que ya está en el tablero.',
                },
              }),
        },
        ['to', 'title', 'why'],
      ),
      call: (a) => {
        const t = bus.createTicket({
          from: me(a),
          to: a.to,
          title: a.title,
          why: a.why,
          context: a.context,
          doneWhen: a.done_when,
          limits: a.limits,
          notes: a.notes,
          priority: a.priority,
          repoImages: a.images,
          parentId: env.ticketId ?? a.parent_id ?? null,
          after: a.after,
          chatMessageId: env.chatMessageId ?? null,
        });
        const wrong = misroutes(bus.config, a.to, [a.title, a.why, a.context, ...(a.done_when ?? [])].join('\n'));
        const warning = wrong.length
          ? `\n\nOjo: el ticket menciona rutas de otros agentes: ${wrong.map((w) => `${w.path} (${w.owner.agent})`).join(', ')}. ` +
            `Si es solo contexto, no pasa nada. Si ese trabajo es de ellos, cierra este ticket con complete y ábreselo a quien toca.`
          : '';
        return `Creado ${ticketLine(t)}. Termina tu turno; te despertaremos con el resultado.${warning}`;
      },
    },
    ...(env.waits === false
      ? []
      : [
          {
            name: 'wait_for',
            description:
              'Tu ticket no puede seguir hasta que se cierren otros que ya están en el tablero (no subtickets tuyos: para pedir algo nuevo, create_ticket). ' +
              'El ticket se queda esperando sin molestar a nadie; cada vez que se cierra uno, su resultado llega aquí, y cuando se han cerrado todos ' +
              'se te despierta en este mismo ticket. No pidas a la persona que te avise: usa esto. Después termina tu turno.',
            inputSchema: schema(
              {
                ...as,
                tickets: { type: 'array', items: { type: 'integer' }, description: 'Los números de los tickets a los que esperas: [212, 213].' },
                reason: str('Qué necesitas de ellos para seguir, en una frase.'),
                ticket_id: int('Por defecto, tu ticket actual.'),
              },
              ['tickets', 'reason'],
            ),
            call: (a: Args) => {
              const t = bus.waitForTickets({ agent: me(a), ticketId: ticketId(a), tickets: a.tickets, reason: a.reason });
              return `Esperando a ${t.waitFor.map((id) => `#${id}`).join(', ')}. Termina tu turno ahora; te despertaremos cuando se cierren.`;
            },
          } satisfies Tool,
        ]),
    ...(env.waits === false
      ? []
      : [
          {
            name: 'check_back',
            description:
              'Has dejado algo en marcha fuera de tu ejecución (un import largo, un build, una descarga, una propagación de DNS) y tienes que revisarlo antes de seguir. ' +
              'El ticket duerme sin ocupar hueco y se te despierta en esta misma sesión pasados «minutes». Elige los minutos según lo que tarde (si tarda una hora, ' +
              'revisa cada 15 o 20 min). Al despertar, mira el log o el proceso: si no ha terminado, vuelve a llamarlo; si ha terminado, sigue con el ticket. ' +
              'Ojo: lo que lances en segundo plano normal muere al acabar tu ejecución; lánzalo con setsid nohup y su salida a un log. Después termina tu turno.',
            inputSchema: schema(
              {
                ...as,
                minutes: int(`Dentro de cuántos minutos revisar (${Bus.CHECK_BACK_MINUTES[0]}–${Bus.CHECK_BACK_MINUTES[1]}).`),
                reason: str('Qué vas a revisar y cómo: «el import de /tmp/catalog-import.log; si ha acabado, validar el resultado y cerrar».'),
                ticket_id: int('Por defecto, tu ticket actual.'),
              },
              ['minutes', 'reason'],
            ),
            call: (a: Args) => {
              const t = bus.checkBack({ agent: me(a), ticketId: ticketId(a), minutes: a.minutes, reason: a.reason });
              return `Te despierto a las ${formatLocal(Date.parse(t.wakeAt!), bus.config.timezone)}. Termina tu turno ahora.`;
            },
          } satisfies Tool,
        ]),
    {
      name: 'reply',
      description:
        'Escribe en un ticket: una nota de avance en el tuyo, o la respuesta a la pregunta de un subticket que abriste.',
      inputSchema: schema({ ...as, body: str('El mensaje.'), images, ticket_id: int('Por defecto, tu ticket actual.') }, ['body']),
      call: (a) => {
        bus.comment({ author: me(a), ticketId: ticketId(a), body: a.body, images: a.images });
        return 'Enviado.';
      },
    },
    {
      name: 'ask_human',
      description:
        'Pregunta o pide aprobación al humano. El ticket pasa a «Esperando a ti» en su panel. Para que haga algo él mismo (iniciar sesión, ejecutar un comando, pagar), usa task_for_human. ' +
        'Úsalo cuando tu forma de decidir dice que preguntes (la regla 4 de tu protocolo; sin él, antes de cualquier cosa irreversible o hacia fuera) ' +
        'y cuando te falte algo que solo esa persona sabe. Después termina tu turno: se te despertará con su respuesta.',
      inputSchema: schema(
        {
          ...as,
          question: str('La pregunta, con el contexto necesario para responderla sin abrir nada más.'),
          options: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Respuestas sugeridas, que salen como botones (opcional). Para aprobar algo: por ejemplo ["Aprobar", "Cambios", "Descartar"]. ' +
              'Si la persona escribe además un texto, te llega «opción» y el texto debajo. Con «form», no se usan.',
          },
          images,
          ...form,
          ticket_id: int('Por defecto, tu ticket actual.'),
        },
        ['question'],
      ),
      call: (a) => {
        bus.askHuman({ agent: me(a), ticketId: ticketId(a), question: a.question, options: a.options, images: a.images, form: a.form });
        return 'Pregunta enviada. Termina tu turno ahora.';
      },
    },
    ...(env.waits === false
      ? []
      : [
          {
            name: 'task_for_human',
            description:
              'Pon a la persona una tarea que solo puede hacer ella: iniciar sesión en algo, pagar o renovar, crear una cuenta o una clave, ejecutar algo en su máquina, ' +
              'comprobar algo físico. No es para decisiones ni aprobaciones (eso es ask_human). Le sale en «Mis tareas», separada del ticket, con botones «Hecho», ' +
              '«Necesito más información» y «No puedo hacerla». Escríbela para que la haga sin preguntarte nada: pasos numerados, cada comando exacto en «commands» ' +
              'con su carpeta y lo que debería salir, y cómo sabe que está hecha. Nunca le pidas que te pegue contraseñas, tokens ni claves: dile en qué fichero o ' +
              'variable ponerlos, y que solo confirme. Con blocking true (por defecto) tu ticket se para hasta que la cierre: termina tu turno y te despertaremos con su ' +
              'respuesta. Con blocking false sigues trabajando, y te llegará lo que diga cuando la cierre. Si te pregunta algo sobre ella, responde con task_reply.',
            inputSchema: schema(
              {
                ...as,
                title: str('Qué tiene que hacer, en una línea: «Inicia sesión en Firebase con tu cuenta».'),
                why: str('Por qué hace falta y qué desbloquea: lo que no puedes hacer tú.'),
                steps: { type: 'array', items: { type: 'string' }, description: 'Los pasos, en orden, uno por elemento, concretos (qué abrir, qué pulsar, qué escribir). Puedes usar Markdown.' },
                commands: {
                  type: 'array',
                  description: 'Los comandos que tiene que ejecutar, si los hay, en el orden de los pasos. Cada uno se le muestra con un botón para copiarlo.',
                  items: {
                    type: 'object',
                    properties: {
                      run: str('El comando exacto, listo para pegar. Varias líneas si hace falta.'),
                      where: str('Dónde ejecutarlo: la carpeta (ruta absoluta) o «en cualquier terminal».'),
                      expect: str('Qué debería salir si va bien, para que sepa que ha funcionado.'),
                    },
                    required: ['run'],
                    additionalProperties: false,
                  },
                },
                done_when: str('Cómo sabe la persona que ya está hecha: algo que pueda comprobar.'),
                give_back: str('Qué tiene que devolverte al cerrarla, si necesitas algo (p. ej. «pega la salida del último comando»). Nunca secretos. Vacío: nada. Si son varios datos, mejor «form».'),
                form: { ...FORM_SCHEMA, description: `Lo que tiene que rellenar para cerrarla como hecha (opcional): «Hecho» no se activa hasta que complete los campos obligatorios. ${FORM_SCHEMA.description}` },
                blocking: { type: 'boolean', description: 'true (por defecto): tu ticket no puede seguir sin ella y se para. false: puedes seguir mientras tanto.' },
                ticket_id: int('Por defecto, tu ticket actual.'),
              },
              ['title', 'why', 'steps', 'done_when'],
            ),
            call: (a: Args) => {
              const spec = { agent: me(a), title: a.title, why: a.why, steps: a.steps, commands: a.commands, doneWhen: a.done_when, giveBack: a.give_back, form: a.form };
              // From the Chat, outside any ticket: the answer comes back as a message of the person.
              if (env.chatMessageId && !a.ticket_id) {
                const task = bus.createChatTask({ ...spec, chatMessageId: env.chatMessageId });
                return `Tarea T${task.id} puesta en Mis tareas. Dile a la persona en tu respuesta que la tiene ahí; cuando la cierre, te llegará como un mensaje suyo en este chat.`;
              }
              const task = bus.createTask({ ...spec, ticketId: ticketId(a), blocking: a.blocking });
              return task.blocking
                ? `Tarea T${task.id} puesta. Tu ticket espera a que la haga: termina tu turno ahora; te despertaremos con su respuesta.`
                : `Tarea T${task.id} puesta. Puedes seguir con tu ticket; te llegará su respuesta cuando la cierre.`;
            },
          } satisfies Tool,
          ...(env.chatMessageId
            ? [
                {
                  name: 'chat_form',
                  description:
                    'Solo en el chat: añade un formulario a la respuesta que estás escribiendo, para que la persona te dé varios datos de una vez. ' +
                    'Le sale debajo de tu respuesta; cuando lo envía, te llega como un mensaje suyo con las respuestas campo a campo. ' +
                    'Uno por respuesta (si lo llamas otra vez, sustituye al anterior). Explica en tu respuesta para qué lo necesitas. ' +
                    'Para una sola pregunta, pregúntala sin formulario.',
                  inputSchema: schema({ ...as, form: FORM_SCHEMA }, ['form']),
                  call: (a: Args) => {
                    const f = bus.setChatForm(me(a), a.form);
                    return `Formulario de ${f.fields.length} ${f.fields.length === 1 ? 'campo' : 'campos'} listo: saldrá debajo de tu respuesta. Termina tu turno; te llegarán sus respuestas como un mensaje.`;
                  },
                } satisfies Tool,
              ]
            : []),
          {
            name: 'task_reply',
            description: 'Responde en el chat de una tarea que le pusiste a la persona, cuando te ha pedido más información. Contesta lo que pregunta, sin rodeos; si cambian los pasos, escríbelos enteros.',
            inputSchema: schema({ ...as, task_id: int('La tarea (el número de T12).'), body: str('La respuesta.') }, ['task_id', 'body']),
            call: (a: Args) => {
              const task = bus.replyToTask({ agent: me(a), taskId: Number(a.task_id), body: a.body });
              return task.blocking && task.status === 'open'
                ? 'Enviado. Tu ticket sigue esperando a que haga la tarea: termina tu turno.'
                : 'Enviado.';
            },
          } satisfies Tool,
          {
            name: 'task_cancel',
            description: 'Retira una tarea que le pusiste a la persona y aún no ha cerrado: has encontrado otro camino o ya no hace falta.',
            inputSchema: schema({ ...as, task_id: int('La tarea (el número de T12).'), reason: str('Por qué ya no hace falta.') }, ['task_id', 'reason']),
            call: (a: Args) => {
              bus.cancelTask({ agent: me(a), taskId: Number(a.task_id), reason: a.reason });
              return 'Tarea retirada.';
            },
          } satisfies Tool,
        ]),
    {
      name: 'ask_requester',
      description:
        'Pregunta al agente que te abrió el ticket (si lo abrió una persona, le llega al humano). Después termina tu turno.',
      inputSchema: schema({ ...as, question: str('La pregunta.'), images, ticket_id: int('Por defecto, tu ticket actual.') }, [
        'question',
      ]),
      call: (a) => {
        bus.askRequester({ agent: me(a), ticketId: ticketId(a), question: a.question, images: a.images });
        return 'Pregunta enviada. Termina tu turno ahora.';
      },
    },
    {
      name: 'reassign',
      description:
        'Pasa tu ticket al agente al que pertenece cuando no es de tu rol (usa who_owns para saberlo). ' +
        'Empieza de cero con él. Después termina tu turno sin hacer nada más del ticket.',
      inputSchema: schema(
        { ...as, to: str('Id del agente correcto.'), reason: str('Por qué es suyo, en una frase.'), ticket_id: int('Por defecto, tu ticket actual.') },
        ['to', 'reason'],
      ),
      call: (a) => {
        const t = bus.reassign({ agent: me(a), ticketId: ticketId(a), to: a.to, reason: a.reason });
        return t.status === 'waiting'
          ? 'Ya se ha reasignado demasiadas veces: se lo he pasado al humano. Termina tu turno.'
          : `Reasignado a «${t.owner}». Termina tu turno.`;
      },
    },
    {
      name: 'complete',
      description:
        `Cierra tu ticket con el estándar de cierre: resumen, ficheros, qué comprobaste y qué queda pendiente${docsAgent ? ` y qué cambia para ${bus.config.docsAudience} (docs)` : ''}. ` +
        'Quien te lo pidió continúa desde aquí. Usa outcome "failed" si no se pudo hacer, y explica por qué. Admite Markdown.',
      inputSchema: schema(
        {
          ...as,
          summary: str('Resumen: qué se ha hecho, en pocas frases.'),
          files: { type: 'array', items: { type: 'string' }, description: 'Ficheros creados o cambiados.' },
          verified: str('Comprobado: tests, typecheck, pruebas a mano y su resultado.'),
          pending: str('Pendiente: lo que queda o lo que tiene que hacer otro (opcional).'),
          ...(docsAgent
            ? {
                docs: str(
                  `Qué cambia para ${bus.config.docsAudience}: lo que ven, instalan o configuran, o «ninguno». ` +
                    `Obligatorio al cerrar como done un ticket sin padre; con un texto, Foreman abre solo un ticket de prioridad baja a «${docsAgent}».`,
                ),
              }
            : {}),
          ...(deploying
            ? {
                changes: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Novedades: lo nuevo que llega a producción con este deploy, una por elemento, en palabras de la persona (no técnicas), ' +
                    'sacadas de los tickets del contexto. Obligatorio al cerrar como done.',
                },
              }
            : {}),
          outcome: { type: 'string', enum: ['done', 'failed'] },
          images,
          ticket_id: int('Por defecto, tu ticket actual.'),
        },
        ['summary'],
      ),
      call: (a) => {
        bus.complete({
          agent: me(a),
          ticketId: ticketId(a),
          summary: a.summary,
          files: a.files,
          verified: a.verified,
          pending: a.pending,
          docs: a.docs,
          changes: a.changes,
          outcome: a.outcome,
          images: a.images,
        });
        return 'Ticket cerrado.';
      },
    },
  ];
  if (deploying)
    list.push({
      name: 'step',
      description:
        'Marca el paso del deploy en el que estás, para que la persona lo siga en directo: al empezarlo (running) y al acabarlo ' +
        `(done, failed o skipped, con una línea de detalle). Pasos, en orden: ${DEPLOY_STEPS.join(', ')}.`,
      inputSchema: schema(
        {
          title: str(`Título exacto del paso: ${DEPLOY_STEPS.join(', ')}.`),
          status: { type: 'string', enum: STEP_STATUSES },
          detail: str(
            'Una o dos líneas: qué ha pasado (el resumen «── check ──», la URL del preview, por qué se salta…). Si falla, el fallo tal cual: ' +
              'el comando y los tests o errores que fallan (si falla en Comprobaciones o Build, va al ticket que abre Foreman para arreglarlo). Admite Markdown.',
          ),
        },
        ['title', 'status'],
      ),
      call: (a) => {
        bus.step({ agent: me(a), ticketId: ticketId(a), title: a.title, status: a.status as StepStatus, detail: a.detail });
        return 'Anotado.';
      },
    });
  if (turn)
    list.push({
      name: 'loop_decide',
      description:
        'Cierra el turno del loop con tu decisión; Foreman la aplica y la apunta en el diario del loop. ' +
        'work: abre los tickets (como create_ticket, sin padre) y el siguiente turno llega cuando se cierren todos. ' +
        'wait: no hacer nada ahora y volver a mirar en wait_minutes. done: el encargo está cumplido y el loop se apaga. ' +
        'Si necesitas una decisión de la persona, usa ask_human en vez de esto.',
      inputSchema: schema(
        {
          decision: { type: 'string', enum: ['work', 'wait', 'done'] },
          reason: str('Por qué decides esto, en una o dos frases para la persona. Con done, el resumen de lo conseguido.'),
          tickets: {
            type: 'array',
            description: 'Con work: los tickets que abrir, con el estándar de ticket. Como mucho los que diga el turno.',
            items: {
              type: 'object',
              properties: {
                to: str('Para quién: id del agente (who_owns).'),
                title: str('Qué, empezando por un verbo.'),
                why: str('Por qué.'),
                context: str('Contexto (opcional).'),
                done_when: { type: 'array', items: { type: 'string' }, description: 'Hecho cuando (opcional).' },
                limits: str('Límites (opcional).'),
                notes: str('Comentarios (opcional).'),
                priority: { type: 'string', enum: ['alta', 'normal', 'baja'] },
              },
              required: ['to', 'title', 'why'],
              additionalProperties: false,
            },
          },
          wait_minutes: int('Con wait: cuánto esperar, de 15 a 1440. Por defecto, 60.'),
        },
        ['decision', 'reason'],
      ),
      call: (a) =>
        bus.loopDecide({
          agent: me(a),
          ticketId: ticketId(a),
          decision: a.decision,
          reason: a.reason,
          waitMinutes: a.wait_minutes,
          tickets: (a.tickets ?? []).map((x: Args) => ({
            to: x.to,
            title: x.title,
            why: x.why,
            context: x.context,
            doneWhen: x.done_when ?? [],
            limits: x.limits,
            notes: x.notes,
            priority: x.priority,
          })),
        }),
    });
  // The autopilot: only planners program tickets.
  if (bus.config.autopilot && (!env.agent || bus.config.planners.includes(env.agent))) {
    const tz = bus.config.timezone;
    const whenProps = {
      at: str(`Una sola vez: fecha y hora local (${tz}), "YYYY-MM-DDTHH:mm". Excluye repeat.`),
      repeat: {
        type: 'object',
        description:
          'Recurrente. Excluye at. freq: daily | weekly | monthly; every: cada N días/semanas/meses (1-12, por defecto 1); ' +
          'weekdays (obligatorio con weekly): mon..sun; month_days (obligatorio con monthly): 1..31 o -1 para el último día; ' +
          `times: horas locales "HH:mm" (de 1 a 6). Ejemplo, 3 veces por semana: {"freq":"weekly","weekdays":["mon","wed","fri"],"times":["09:00"]}.`,
        properties: {
          freq: { type: 'string', enum: ['daily', 'weekly', 'monthly'] },
          every: { type: 'integer' },
          weekdays: { type: 'array', items: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] } },
          month_days: { type: 'array', items: { type: 'integer' } },
          times: { type: 'array', items: { type: 'string' } },
        },
        required: ['freq', 'times'],
        additionalProperties: false,
      },
      starts_on: str('Con repeat: desde este día, "YYYY-MM-DD" (opcional).'),
      ends_on: str('Con repeat: hasta este día incluido, "YYYY-MM-DD" (opcional).'),
      skip_if_open: {
        type: 'boolean',
        description: 'Por defecto true: si el ticket de la ocurrencia anterior sigue abierto, esta se salta. false para tareas independientes entre sí.',
      },
      catch_up: {
        type: 'string',
        enum: ['once', 'skip'],
        description:
          `Si Foreman estaba parado o en pausa a la hora: "once" (por defecto) abre un solo ticket al volver si han pasado menos de ${bus.config.limits.scheduleCatchUpHours} h; ` +
          '"skip" se la salta salvo que llegue con menos de 10 minutos de retraso.',
      },
    };
    const templateProps = {
      to: str('Para quién: id del agente que hará cada ticket.'),
      title: str('Qué: la tarea en una línea, empezando por un verbo. Foreman le añade la fecha de cada ocurrencia.'),
      why: str('Por qué: el objetivo de la programación.'),
      context: str('Contexto (opcional).'),
      done_when: { type: 'array', items: { type: 'string' }, description: 'Hecho cuando (opcional).' },
      limits: str('Límites (opcional).'),
      notes: str('Comentarios (opcional).'),
      priority: { type: 'string', enum: ['alta', 'normal', 'baja'], description: 'Por defecto, normal.' },
      images: {
        type: 'array',
        items: { type: 'string' },
        description:
          `Imágenes de la programación (opcional): rutas del repo, en orden, con las reglas de images en create_ticket (como mucho ${bus.config.limits.maxImagesPerMessage}). ` +
          'Foreman las copia al programar; cada ticket que abra las lleva adjuntas y el panel las enseña en el calendario. En update_schedule sustituyen a las de antes; [] las quita.',
      },
      preview: str(
        `Vista previa (opcional): Markdown corto, como mucho ${MAX_SCHEDULE_PREVIEW} caracteres, que dice qué abrirá cada ocurrencia. ` +
          'Sale en el panel y en el apartado «Programado» de cada ticket. En update_schedule, "" lo quita.',
      ),
    };
    const line = (x: Schedule) => {
      const status = { active: 'activa', paused: `en pausa${x.pausedBy ? ` (la pausó ${x.pausedBy === 'human' ? 'la persona' : x.pausedBy})` : ''}`, finished: 'terminada', deleted: 'borrada' }[x.status];
      const last = x.lastTicketId ? (() => { try { return ticketLine(bus.ticket(x.lastTicketId!)); } catch { return `#${x.lastTicketId}`; } })() : 'ninguno';
      return `#${x.id} [${status}] → ${x.template.to}: ${x.template.title}\n  ${x.rule} (${tz})` +
        (x.nextRunAt ? `\n  Próxima: ${formatLocal(Date.parse(x.nextRunAt), tz)}` : '') +
        `\n  Último ticket: ${last}${x.skipIfOpen ? '' : ' · abre aunque el anterior siga abierto'}${x.catchUp === 'skip' ? ' · si se pierde, se salta' : ''}` +
        (x.template.images.length ? `\n  images: ${x.template.images.map((i) => `${i.source ?? i.name} (copia: ${i.path})`).join(', ')}` : '') +
        (x.template.preview ? `\n  preview:\n${x.template.preview.replace(/^/gm, '    ')}` : '');
    };
    const upcoming = (x: Schedule) => {
      const out: string[] = [];
      let t = x.nextRunAt ? Date.parse(x.nextRunAt) : null;
      while (t !== null && out.length < 3) {
        out.push(formatLocal(t, tz));
        t = nextOccurrence(x.when, tz, t, x.anchor);
      }
      return out.length ? `Próximas: ${out.join(' · ')}.` : 'No tiene más ocurrencias.';
    };
    list.push(
      {
        name: 'schedule_ticket',
        description:
          'Autopilot: programa un ticket para una fecha (at) o recurrente (repeat). Foreman lo abre solo a su hora, de tu parte. ' +
          'Úsalo solo cuando la persona lo pida, mira antes list_schedules para no duplicar y confírmale las próximas ocurrencias que te devuelve.',
        inputSchema: schema({ ...as, ...templateProps, ...whenProps }, ['to', 'title', 'why']),
        call: (a) => {
          const x = bus.createSchedule(a, me(a));
          return `Programación #${x.id}: ${x.rule} (${tz}). ${upcoming(x)}`;
        },
      },
      {
        name: 'list_schedules',
        description: 'Autopilot: las programaciones del proyecto, con su regla, la próxima ocurrencia, el último ticket que abrieron, y sus images y preview si los tienen.',
        inputSchema: schema({ ...as, include_finished: { type: 'boolean', description: 'Incluir también las terminadas.' } }),
        call: (a) => {
          me(a);
          return bus.schedules({ includeFinished: !!a.include_finished }).map(line).join('\n\n') || 'No hay programaciones.';
        },
      },
      {
        name: 'update_schedule',
        description:
          'Autopilot: cambia una programación. Solo cambia lo que pases; un cuándo nuevo cuenta desde ahora y no toca los tickets ya abiertos. ' +
          'paused: true la pausa, false la reanuda (no puedes reanudar una que pausó la persona).',
        inputSchema: schema(
          { ...as, id: int('Número de la programación.'), ...templateProps, ...whenProps, paused: { type: 'boolean', description: 'Pausar o reanudar.' } },
          ['id'],
        ),
        call: (a) => {
          const x = bus.updateSchedule(Number(a.id), a, me(a));
          return `${line(x)}\n${x.status === 'active' ? upcoming(x) : ''}`.trim();
        },
      },
      {
        name: 'delete_schedule',
        description: 'Autopilot: borra una programación. Deja de abrir tickets; su historial y sus tickets se quedan.',
        inputSchema: schema({ ...as, id: int('Número de la programación.'), reason: str('Por qué, en una frase.') }, ['id', 'reason']),
        call: (a) => {
          bus.deleteSchedule(Number(a.id), me(a), String(a.reason ?? ''));
          return `Programación #${a.id} borrada.`;
        },
      },
    );
  }
  // Buttons on the panel's top bar: only planners, and only with a panel that draws them.
  if (env.waits !== false && (!env.agent || bus.config.planners.includes(env.agent))) {
    const L = BUTTON_LIMITS;
    const describe = (b: PanelButton) => {
      const last = b.lastRun
        ? b.lastRun.finishedAt
          ? `\n  Última vez: ${b.lastRun.startedAt} · ${b.lastRun.ok ? 'bien' : b.lastRun.timedOut ? 'se pasó de tiempo' : `falló (código ${b.lastRun.exitCode ?? '—'})`}` +
            (b.lastRun.output.trim() ? `\n  Salida (el final):\n${b.lastRun.output.trim().split('\n').slice(-15).map((l) => `    ${l}`).join('\n')}` : '')
          : `\n  Ahora mismo en marcha desde ${b.lastRun.startedAt}`
        : '\n  Nunca se ha pulsado.';
      return `«${b.id}» [${b.status === 'approved' ? 'aprobado' : 'esperando a que la persona lo apruebe'}] «${b.label}»: ${b.help}\n  $ ${b.command}` +
        `${b.cwd !== '.' ? `\n  en ${b.cwd}` : ''}${b.confirm ? ' · pide confirmación' : ''} · ${b.timeoutSeconds} s como mucho${last}`;
    };
    list.push(
      {
        name: 'set_button',
        description:
          'Pone (o cambia) un botón en la barra de arriba del panel que, al pulsarlo la persona, ejecuta un comando en su máquina, en la raíz del proyecto: recargar el servidor local, regenerar algo, limpiar una caché. ' +
          'Solo cuando la persona lo pida, y mira antes list_buttons para no duplicar. El botón no funciona hasta que la persona lo aprueba en el panel, viendo el comando exacto; si cambias el comando o la carpeta, lo tiene que volver a aprobar. ' +
          'El comando corre con sh -c, sin terminal y sin nadie que conteste: nada interactivo, nada de sudo, nada que despliegue, publique o borre datos. ' +
          `Tiene que terminar (como mucho timeout_seconds): para arrancar algo que se queda en marcha, como un servidor, sepáralo con \`setsid nohup comando > /tmp/algo.log 2>&1 < /dev/null &\`; un «reload» típico para lo que haya y lo vuelve a lanzar así. ` +
          'Si es largo, mejor un script del repo y que el botón lo llame. Comprueba el comando tú antes de proponerlo, y dile a la persona que lo tiene que aprobar.',
        inputSchema: schema(
          {
            ...as,
            id: str('Identificador: minúsculas, cifras y «-» (p. ej. «recargar-servidor»). Con el id de uno que ya existe, lo cambia.'),
            label: str(`Lo que pone el botón, corto (como mucho ${L.label} caracteres), p. ej. «Recargar servidor».`),
            help: str('Qué hace, en una frase: la persona lo lee antes de aprobarlo y al pasar por encima.'),
            command: str('El comando, tal cual se escribiría en una terminal (sh -c).'),
            cwd: str('Carpeta en la que se ejecuta, relativa a la raíz del proyecto (opcional; por defecto la raíz).'),
            confirm: { type: 'boolean', description: 'true para que pregunte «¿Seguro?» antes de ejecutarlo (para lo que corta algo en marcha). Por defecto false.' },
            timeout_seconds: int(`Cuánto puede tardar como mucho, en segundos (1-${L.timeoutSeconds}; por defecto ${L.defaultTimeoutSeconds}). Pasado ese tiempo, Foreman lo para.`),
          },
          ['id'],
        ),
        call: (a) => {
          const b = bus.setButton(a, me(a));
          return `${describe(b)}\n\n${b.status === 'approved' ? 'Sigue aprobado: el comando no ha cambiado.' : 'Ya sale en la barra del panel, pendiente: dile a la persona que lo revise y lo apruebe ahí.'}`;
        },
      },
      {
        name: 'list_buttons',
        description: 'Los botones de la barra de arriba del panel: comando, si están aprobados, y qué pasó la última vez que se pulsaron (con el final de su salida, para ver por qué falló).',
        inputSchema: schema({ ...as }),
        call: (a) => {
          me(a);
          return bus.buttons().map(describe).join('\n\n') || 'No hay botones.';
        },
      },
      {
        name: 'remove_button',
        description: 'Quita un botón de la barra de arriba del panel.',
        inputSchema: schema({ ...as, id: str('El id del botón.') }, ['id']),
        call: (a) => {
          me(a);
          bus.removeButton(String(a.id ?? ''));
          return `Botón «${a.id}» quitado.`;
        },
      },
    );
  }
  return list;
}

export function serveMcp(config: Config) {
  const bus = new Bus(config);
  const env = {
    agent: fromEnv('AGENT') || undefined,
    ticketId: fromEnv('TICKET') ? Number(fromEnv('TICKET')) : undefined,
    // Set by the Chat: the message it is answering, whose report its tickets join.
    chatMessageId: process.env.FOREMAN_CHAT_MESSAGE ? Number(process.env.FOREMAN_CHAT_MESSAGE) : undefined,
    // Only a dispatcher from before the rename passes AGENT_BUS_*, and it predates waits too.
    waits: !(process.env.AGENT_BUS_AGENT && !process.env.FOREMAN_AGENT),
  };
  const list = tools(bus, env);
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\n');

  const handle = (req: { id?: number | string; method: string; params?: any }) => {
    switch (req.method) {
      case 'initialize':
        return {
          protocolVersion: req.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: config.mcpName, version: '0.1.0' },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: list.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
      case 'tools/call': {
        const tool = list.find((t) => t.name === req.params?.name);
        if (!tool) return { content: [{ type: 'text', text: `Herramienta desconocida: ${req.params?.name}` }], isError: true };
        try {
          return { content: [{ type: 'text', text: tool.call(req.params?.arguments ?? {}) }] };
        } catch (e) {
          const text = e instanceof BusError ? e.message : `Error interno: ${(e as Error).message}`;
          return { content: [{ type: 'text', text }], isError: true };
        }
      }
      default:
        throw Object.assign(new Error(`método desconocido: ${req.method}`), { code: -32601 });
    }
  };

  createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } });
    }
    if (req.id === undefined) return; // notification
    try {
      send({ jsonrpc: '2.0', id: req.id, result: handle(req) });
    } catch (e: any) {
      send({ jsonrpc: '2.0', id: req.id, error: { code: e.code ?? -32603, message: e.message } });
    }
  });
}
