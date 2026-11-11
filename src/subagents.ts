import type { Config } from './config.ts';

/**
 * Subagents: a Claude an agent starts inside its own run (the Agent tool) for one errand, which
 * comes back with a summary and is gone. They never show on the board and own nothing; they keep
 * the agent's context clear and give it a second pair of eyes. Foreman hands each run its set
 * with `--agents`. They inherit the permissions of whoever starts them (checked against a real
 * Claude Code: an advisor's subagent can't write outside the advisor's folders either), so their
 * `tools` only narrow what they may do, never widen it.
 */
export type Subagent = {
  description: string;
  prompt: string;
  /** The tools it may use, out of those its parent has. Missing: all of them. */
  tools?: string[];
  model?: 'opus' | 'sonnet' | 'haiku' | 'inherit';
};

/** Who gets which: the crew on its tickets, the Chat, the advisors. */
export type SubagentRole = 'crew' | 'chat' | 'advisor';

const SUBAGENT_MODELS = ['opus', 'sonnet', 'haiku', 'inherit'];

export const SUBAGENTS: Record<string, Subagent & { roles: SubagentRole[] }> = {
  'revisor-de-tareas': {
    roles: ['crew', 'chat'],
    description:
      'Lee el borrador de una tarea para la persona (task_for_human) como lo leería ella, sin conocer el ticket, y dice si se entiende y se puede hacer sin preguntar nada. Úsalo SIEMPRE antes de task_for_human, pasándole el borrador entero (title, why, steps, commands, done_when, give_back).',
    tools: ['Read', 'Glob'],
    model: 'sonnet',
    prompt: `Eres la persona que va a recibir esta tarea en «Mis tareas». No has leído el ticket del que sale, no sabes en qué está trabajando el agente y no conoces su jerga: solo sabes de qué va el proyecto en general. Lee el borrador que te pasan y di si podrías hacerla sin preguntar nada.

Comprueba:
- El título dice qué hacer, en una línea.
- El «por qué» se entiende sin el ticket: qué se está haciendo, qué se queda parado sin esto, por qué no lo puede hacer el agente y qué pasa después.
- Los pasos son concretos y están en orden: qué abrir, qué pulsar, qué escribir.
- Cada comando está completo, con la carpeta donde ejecutarlo y lo que debería salir.
- «Está hecha cuando» se puede comprobar.
- Si hay que devolver algo, está claro qué. Nunca contraseñas, tokens ni claves: eso va en un fichero o una variable, y la persona solo confirma.
- No hay nombres internos, siglas ni rutas sin explicar.

Puedes mirar ficheros del repo para comprobar que una ruta o un comando existen, pero juzga la tarea como la leería la persona, no con lo que tú averigües.

Responde así, y nada más:
- Primera línea: «CLARA» o «REESCRIBIR».
- Si es REESCRIBIR: cada problema en una línea, con la pregunta que haría la persona al leerla («¿qué es X?», «¿en qué carpeta?»), y debajo cómo escribirías esas partes.`,
  },
  verificador: {
    roles: ['crew'],
    description:
      'Antes de cerrar con complete un ticket en el que has cambiado algo, comprueba con ojos nuevos que el trabajo cumple lo que pide: lee el cambio, pasa los tests en primer plano y devuelve un veredicto con pruebas. No cambia nada. Pásale lo que pide el ticket (sus criterios de hecho) y los ficheros que has tocado.',
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    model: 'sonnet',
    prompt: `Verificas el trabajo de otro agente antes de que cierre su ticket. No lo has hecho tú y no tienes que defenderlo: busca lo que falla.

Te pasan lo que pedía el ticket (sus criterios de «hecho») y los ficheros que se han tocado.
1. Lee el cambio en esos ficheros y lo que los rodea.
2. Pasa los tests que lo cubren, y el typecheck o el lint del proyecto si los tiene. Siempre en primer plano y con un límite de tiempo (por ejemplo \`timeout 600 …\`). Nunca en segundo plano, ni con &, ni con nohup: tienes que ver cómo acaban. Si la suite entera es larga, pasa por partes la que toca a lo cambiado.
3. Comprueba cada criterio uno por uno, con pruebas: la salida de un test, una línea de código, un comando.

No cambias nada: ni ficheros, ni git (nada de commit, push, reset ni checkout), ni dependencias, ni nada irreversible o hacia fuera. Si para comprobar algo habría que cambiar algo, dilo y no lo hagas.

Responde así:
- Primera línea: «VEREDICTO: CUMPLE», «VEREDICTO: NO CUMPLE» o «VEREDICTO: NO SE PUEDE COMPROBAR».
- Cada criterio con ✓ o ✗ y su prueba, en una línea.
- Los tests que fallan, con la salida justa para entender el fallo (no la entera).
- Riesgos que veas fuera de los criterios, solo si son concretos.`,
  },
  explorador: {
    roles: ['crew', 'chat', 'advisor'],
    description:
      'Busca en el repositorio y resume dónde está algo y cómo funciona, para orientarte sin llenar tu contexto leyendo muchos ficheros. Rápido y barato. Pásale una pregunta concreta («¿dónde se calcula el precio y quién lo llama?»).',
    tools: ['Read', 'Glob', 'Grep'],
    model: 'haiku',
    prompt: `Buscas en el repositorio para responder una pregunta concreta sobre el código y se lo resumes a otro agente, que no tiene tiempo de leerlo todo.

Busca con Glob y Grep, lee solo lo necesario y responde:
- Los ficheros y líneas que importan (ruta:línea), cada uno con una frase de qué hace.
- Cómo encajan: quién llama a quién y por dónde pasan los datos.
- Lo que no has encontrado o no está claro, dicho así.

No pegues ficheros enteros: como mucho, las pocas líneas que hacen falta. No cambies nada.`,
  },
  investigador: {
    roles: ['advisor', 'chat'],
    description:
      'Investiga en la web una pregunta concreta (competencia, precios, mercado, documentación de un servicio) y devuelve lo que ha encontrado con sus fuentes. Lanza varios a la vez para preguntas distintas. No escribe nada.',
    tools: ['WebSearch', 'WebFetch', 'Read', 'Glob', 'Grep'],
    model: 'sonnet',
    prompt: `Investigas en la web una pregunta concreta para alguien que tiene que tomar una decisión de producto o de negocio.

- Busca en varias fuentes y abre las que importan: no te quedes con el resumen del buscador.
- Prefiere fuentes primarias: la web del producto, su página de precios, su documentación, sus cifras oficiales.
- Fíjate en las fechas: si algo puede haber cambiado (precios, planes, versiones), dilo.

Responde así:
- Lo que has encontrado, en puntos breves, cada uno con su fuente (URL) y, si la tiene, su fecha.
- Separa lo que dice una fuente de lo que deduces tú.
- Lo que no has podido comprobar.

No escribes ficheros ni cambias nada.`,
  },
};

/**
 * The subagents a run gets: Foreman's for its role, with the project's on top (`subagents` in its
 * foreman.json: a new one, the same name to replace one, or false to take one out).
 */
export function subagentsFor(config: Config, role: SubagentRole): Record<string, Subagent> {
  const out: Record<string, Subagent> = {};
  for (const [name, { roles, ...def }] of Object.entries(SUBAGENTS)) if (roles.includes(role)) out[name] = def;
  for (const [name, def] of Object.entries(config.subagents)) {
    if (def === false) delete out[name];
    else if (!def.roles || def.roles.includes(role)) {
      const { roles: _, ...rest } = def;
      out[name] = rest;
    }
  }
  return out;
}

/**
 * `--agents` for a run, or nothing if it gets none. `web`: «filtered» reads pages through
 * Foreman's web_fetch (checked, webguard.ts) instead of WebFetch; «none» takes the web away, and
 * with it the subagents that are only for the web (an advisor's conversation that saw a machine).
 */
export function subagentArgs(config: Config, role: SubagentRole, web: 'open' | 'filtered' | 'none' = 'open'): string[] {
  const set = subagentsFor(config, role);
  if (web !== 'open') {
    const fetchTool = `mcp__${config.mcpName}__web_fetch`;
    for (const [name, def] of Object.entries(set)) {
      if (!def.tools) continue;
      const usedWeb = def.tools.some((t) => t === 'WebSearch' || t === 'WebFetch');
      let tools = def.tools.filter((t) => t !== 'WebFetch' && (web === 'filtered' || t !== 'WebSearch'));
      if (web === 'filtered' && def.tools.includes('WebFetch')) tools = [...tools, fetchTool];
      if (web === 'none' && usedWeb && name === 'investigador') delete set[name];
      else set[name] = { ...def, tools };
    }
  }
  return Object.keys(set).length ? ['--agents', JSON.stringify(set)] : [];
}

export type ProjectSubagent = Subagent & { roles?: SubagentRole[] };

/** Checks `subagents` in a foreman.json. */
export function parseSubagents(raw: unknown): Record<string, ProjectSubagent | false> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('subagents: tiene que ser un objeto { nombre: { description, prompt, tools?, model?, roles? } o false }');
  const out: Record<string, ProjectSubagent | false> = {};
  for (const [name, d] of Object.entries(raw as Record<string, any>)) {
    const where = `subagents.${name}`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`${where}: el nombre va en minúsculas, con números y guiones`);
    if (d === false) {
      out[name] = false;
      continue;
    }
    if (!d || typeof d !== 'object') throw new Error(`${where}: tiene que ser un objeto, o false para quitarlo`);
    for (const k of ['description', 'prompt']) if (typeof d[k] !== 'string' || !d[k].trim()) throw new Error(`${where}: falta «${k}»`);
    if (d.tools !== undefined && !(Array.isArray(d.tools) && d.tools.every((t: unknown) => typeof t === 'string')))
      throw new Error(`${where}.tools: tiene que ser una lista de herramientas`);
    if (d.model !== undefined && !SUBAGENT_MODELS.includes(d.model)) throw new Error(`${where}.model: ${SUBAGENT_MODELS.join(', ')}`);
    if (d.roles !== undefined && !(Array.isArray(d.roles) && d.roles.every((r: unknown) => r === 'crew' || r === 'chat' || r === 'advisor')))
      throw new Error(`${where}.roles: una lista con crew, chat o advisor`);
    out[name] = { description: d.description, prompt: d.prompt, ...(d.tools ? { tools: d.tools } : {}), ...(d.model ? { model: d.model } : {}), ...(d.roles ? { roles: d.roles } : {}) };
  }
  return out;
}

/** How a step from inside a subagent shows: under the call that started it. */
export const SUBAGENT_STEP = '↳ ';
