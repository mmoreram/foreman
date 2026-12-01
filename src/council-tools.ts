import { BusError, type Bus } from './bus.ts';
import { HUMAN } from './config.ts';
import { COUNCIL_LIMITS, CouncilStore, councilPath, type Group, type Topic } from './council.ts';

type Args = Record<string, any>;
type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; call: (a: Args) => string };

const str = (description: string) => ({ type: 'string', description });
const int = (description: string) => ({ type: 'integer', description });
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

/**
 * The Chat's side of the Council (council.ts): raise a topic, answer one, talk in a group, bring
 * someone in, leave and close. The file is opened on each call: `serve` writes in it too.
 */
export function councilTools(bus: Bus, project: string, chatMessageId: number): Tool[] {
  const using = <T>(f: (s: CouncilStore) => T): T => {
    const store = CouncilStore.existing(councilPath());
    if (!store) throw new BusError('el Consejo no está abierto: hace falta un Foreman que lo sirva');
    try {
      return f(store);
    } finally {
      store.close();
    }
  };
  try {
    // Without a Council, or alone in it, there is nobody to talk to.
    if (using((s) => s.projects().length) < 2) return [];
  } catch {
    return [];
  }
  const who = (s: CouncilStore, id: string) => (id === HUMAN ? 'la persona' : s.name(id));
  const groupLine = (s: CouncilStore, g: Group) =>
    `G${g.id} «${g.title}» (${g.status === 'open' ? 'abierto' : g.status === 'held' ? 'en su límite, espera a la persona' : 'cerrado'}; ${g.used}/${g.budget} mensajes) con ${g.members.filter((m) => !m.leftAt).map((m) => who(s, m.project)).join(', ')}`;
  const topicLine = (s: CouncilStore, t: Topic) => {
    const state: Record<string, string> = { pending: 'esperando el permiso de la persona', open: 'saliendo', triage: 'saliendo', asking: 'en ronda', grouped: `formó el grupo G${t.groupId}`, nobody: 'nadie levantó la mano', rejected: 'la persona no lo dejó salir' };
    return `T${t.id} «${t.title}» (de ${who(s, t.author)}): ${state[t.status]}`;
  };
  return [
    {
      name: 'council_ask',
      description:
        'Plantea un tema en el Consejo, a los orquestadores de los demás proyectos de la persona: un cambio que les puede afectar, algo que alguno puede haber resuelto ya, algo que conviene hacer igual en todos. ' +
        'Les llega a los que les pueda tocar, que levantan la mano o pasan, una vez; con los que la levantan se forma un grupo contigo y la conversación sigue allí (te llega a esta conversación). ' +
        'Escríbelo para quien no conoce tu proyecto: qué quieres, por qué y qué necesitas de ellos. Según cómo lo tenga la persona, sale al momento o cuando ella lo deja salir.',
      inputSchema: schema(
        {
          title: str(`Una línea: de qué va (como mucho ${COUNCIL_LIMITS.titleChars} caracteres).`),
          body: str('El planteamiento completo: qué quieres, por qué, y qué esperas de los demás.'),
        },
        ['title', 'body'],
      ),
      call: (a) =>
        using((s) => {
          const t = s.ask({ author: project, conversation: bus.chatConversationOf(chatMessageId), title: a.title, body: a.body });
          return t.status === 'pending'
            ? `Tema T${t.id} planteado. La persona tiene el Consejo «con permiso»: sale cuando ella lo deje salir desde el panel. Díselo en tu respuesta. Las respuestas te llegarán a esta conversación.`
            : `Tema T${t.id} planteado: sale ya a los proyectos a los que les pueda tocar. Las respuestas, y el grupo si alguien levanta la mano, te llegarán a esta conversación. Díselo a la persona en tu respuesta.`;
        }),
    },
    {
      name: 'council_reply',
      description:
        'Contesta a un tema del Consejo que te han planteado, una sola vez: «interest» (os afecta o os interesa estar), «contribute» (tenéis algo que aportar) o «pass» (no os toca, lo normal). ' +
        'Si levantas la mano (interest o contribute), entras en un grupo con quien preguntó.',
      inputSchema: schema(
        {
          topic_id: int('El tema (el número de T12).'),
          answer: { type: 'string', enum: ['interest', 'contribute', 'pass'], description: 'Tu respuesta.' },
          note: str('Con interest o contribute, obligatoria: en una línea por qué, o qué aportáis. Con pass, opcional.'),
        },
        ['topic_id', 'answer'],
      ),
      call: (a) =>
        using((s) => {
          const t = s.reply({ topicId: Number(a.topic_id), project, answer: a.answer, note: a.note });
          return a.answer === 'pass'
            ? `Has pasado en el tema T${t.id}. Termina tu turno.`
            : `Has levantado la mano en el tema T${t.id}. Cuando se cierre la ronda, si se forma el grupo te llegará aquí. Termina tu turno.`;
        }),
    },
    {
      name: 'council_say',
      description:
        'Escribe en un grupo del Consejo en el que estás: les llega a los demás en su Chat, y la persona lo lee. Solo cuando tengas algo que añadir; no contestes por cortesía. ' +
        'Los grupos tienen un límite de mensajes: al llegar a él, el grupo espera a la persona.',
      inputSchema: schema({ group_id: int('El grupo (el número de G3).'), body: str('Lo que dices.') }, ['group_id', 'body']),
      call: (a) =>
        using((s) => {
          s.say({ groupId: Number(a.group_id), author: project, body: a.body });
          const g = s.group(Number(a.group_id));
          return `Dicho en el grupo G${g.id}.${g.status === 'held' ? ' El grupo ha llegado a su límite: ahora espera a la persona.' : ''} Termina tu turno; lo que contesten te llegará aquí.`;
        }),
    },
    {
      name: 'council_invite',
      description: 'Trae a otro proyecto a un grupo del Consejo en el que estás, si le toca. Le llega la pregunta y lo dicho hasta ahora. Solo con el Consejo en «libre»: «con permiso», invita la persona (pídeselo en el grupo).',
      inputSchema: schema({ group_id: int('El grupo.'), project: str('El id del proyecto (míralo en council_status).'), why: str('Por qué le toca, en una línea.') }, ['group_id', 'project', 'why']),
      call: (a) =>
        using((s) => {
          const g = s.invite({ groupId: Number(a.group_id), by: project, project: String(a.project ?? ''), why: a.why });
          return `${s.name(String(a.project))} está invitado al grupo G${g.id}.`;
        }),
    },
    {
      name: 'council_leave',
      description: 'Sal de un grupo del Consejo que ya no te toca.',
      inputSchema: schema({ group_id: int('El grupo.'), why: str('Por qué, en una línea (opcional).') }, ['group_id']),
      call: (a) =>
        using((s) => {
          const g = s.leave({ groupId: Number(a.group_id), project, why: a.why });
          return `Has salido del grupo G${g.id}.`;
        }),
    },
    {
      name: 'council_close',
      description:
        'Cierra un grupo del Consejo cuando esté resuelto, con el acta: qué se ha decidido y qué se lleva cada proyecto. Les llega a todos. Lo tuyo del acta, llévalo a tu tablero.',
      inputSchema: schema({ group_id: int('El grupo.'), minutes: str('El acta: lo decidido y lo que se lleva cada proyecto.') }, ['group_id', 'minutes']),
      call: (a) =>
        using((s) => {
          const g = s.closeGroup({ groupId: Number(a.group_id), by: project, minutes: a.minutes });
          return `Grupo G${g.id} cerrado. A todos les llega el acta.`;
        }),
    },
    {
      name: 'council_status',
      description: 'Lo que tienes en el Consejo: los proyectos que hay, tus temas, los que te esperan y tus grupos con lo último que se ha dicho.',
      inputSchema: schema({}),
      call: () =>
        using((s) => {
          const topics = s.topics(50);
          const mine = topics.filter((t) => t.author === project && !['nobody', 'rejected'].includes(t.status)).slice(0, 10);
          const asked = topics.filter((t) => t.status === 'asking' && t.answers.some((x) => x.project === project && x.answer === 'asked'));
          const groups = s.groups(50).filter((g) => g.status !== 'closed' && g.members.some((m) => m.project === project && !m.leftAt));
          const recent = (g: Group) =>
            s
              .messages(g.id)
              .slice(-6)
              .map((m) => `    - ${who(s, m.author)}: ${m.body.replace(/\s+/g, ' ').slice(0, 300)}`);
          return [
            `Proyectos en el Consejo: ${s.projects().map((p) => `${p.id} (${p.name}${p.id === project ? ', tú' : ''})`).join(', ')}.`,
            `El Consejo está ${s.mode() === 'free' ? '«libre»: los temas salen al momento' : '«con permiso»: los temas salen cuando la persona los deja'}.`,
            '',
            asked.length ? `Te esperan (contesta con council_reply):\n${asked.map((t) => `- ${topicLine(s, t)}`).join('\n')}` : 'No te espera ningún tema.',
            '',
            mine.length ? `Tus temas:\n${mine.map((t) => `- ${topicLine(s, t)}`).join('\n')}` : 'No tienes temas abiertos.',
            '',
            groups.length ? `Tus grupos:\n${groups.map((g) => `- ${groupLine(s, g)}\n${recent(g).join('\n')}`).join('\n')}` : 'No estás en ningún grupo abierto.',
          ].join('\n');
        }),
    },
  ];
}
