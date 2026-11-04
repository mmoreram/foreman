import { BusError } from './bus.ts';

/**
 * Forms: when an agent needs several things from the person, or things with a shape (one of a
 * few options, a date, a number), it describes the fields and the panel draws them. Used by a
 * ticket question (ask_human), a task (task_for_human) and a Chat answer (chat_form). Never for
 * secrets: those go in a task that has the person put them in the project's .env themselves.
 */

export const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'email', 'url', 'boolean', 'select', 'multiselect'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type FormValue = string | number | boolean | string[];
export type FormField = {
  /** What the agent gets the answer under: lowercase, digits and «_». */
  id: string;
  label: string;
  type: FieldType;
  help: string;
  required: boolean;
  /** For select and multiselect. */
  options: string[];
  default: FormValue | null;
  placeholder: string;
};
export type Form = { title: string; submit: string; fields: FormField[] };
export type FormAnswers = Record<string, FormValue | null>;

export const FORM_LIMITS = { fields: 25, options: 40, text: 5000 };

/** What gives away a field asking for a secret. */
const SECRET = /contraseñ|password|passwd|secret|token|api[\s_-]?key|private[\s_-]?key|clave (de api|privada|secreta)|credencial|\bpin\b|cvv|tarjeta/i;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Checks what an agent sends and fills in the defaults. Throws a BusError the agent can act on. */
export function normalizeForm(raw: unknown): Form {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BusError('«form» tiene que ser un objeto con «fields»');
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.fields) || !o.fields.length) throw new BusError('«form.fields»: hace falta al menos un campo');
  if (o.fields.length > FORM_LIMITS.fields) throw new BusError(`como mucho ${FORM_LIMITS.fields} campos por formulario: si son más, divídelo`);
  const seen = new Set<string>();
  const fields = o.fields.map((f, i): FormField => {
    const where = `form.fields[${i}]`;
    if (!f || typeof f !== 'object') throw new BusError(`${where}: tiene que ser un objeto`);
    const field = f as Record<string, unknown>;
    const id = text(field.id);
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(id)) throw new BusError(`${where}: «id» en minúsculas, cifras y «_», empezando por letra (por ejemplo «fecha_inicio»)`);
    if (seen.has(id)) throw new BusError(`${where}: el id «${id}» está repetido`);
    seen.add(id);
    const label = text(field.label);
    if (!label) throw new BusError(`${where}: falta «label», lo que ve la persona`);
    const type = (text(field.type) || 'text') as FieldType;
    if (!FIELD_TYPES.includes(type)) throw new BusError(`${where}: «type» tiene que ser uno de ${FIELD_TYPES.join(', ')}`);
    const help = text(field.help);
    if (SECRET.test(`${id} ${label} ${help}`))
      throw new BusError(
        `${where}: los formularios no piden secretos (contraseñas, claves, tokens, tarjetas). Ponle una tarea con task_for_human para que lo guarde ella misma donde haga falta (el .env, por ejemplo) y dile solo dónde.`,
      );
    let options: string[] = [];
    if (type === 'select' || type === 'multiselect') {
      if (!Array.isArray(field.options)) throw new BusError(`${where}: «options» es obligatorio en ${type}`);
      options = [...new Set(field.options.map(text).filter(Boolean))];
      if (options.length < 2) throw new BusError(`${where}: «options» necesita al menos dos opciones`);
      if (options.length > FORM_LIMITS.options) throw new BusError(`${where}: como mucho ${FORM_LIMITS.options} opciones`);
    }
    const out: FormField = { id, label, type, help, required: type === 'boolean' ? false : field.required !== false, options, default: null, placeholder: text(field.placeholder) };
    if (field.default != null) {
      try {
        out.default = checkValue(out, field.default);
      } catch (e) {
        throw new BusError(`${where}: «default» no vale: ${(e as Error).message}`);
      }
    }
    return out;
  });
  return { title: text(o.title), submit: text(o.submit) || 'Enviar', fields };
}

/** One value the person sent, checked against its field. Empty is null. */
function checkValue(f: FormField, v: unknown): FormValue | null {
  if (v == null) return null;
  switch (f.type) {
    case 'boolean':
      if (typeof v === 'boolean') return v;
      if (v === 'true' || v === 'false') return v === 'true';
      throw new BusError('tiene que ser sí o no');
    case 'number': {
      if (typeof v === 'string' && !v.trim()) return null;
      const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n)) throw new BusError('tiene que ser un número');
      return n;
    }
    case 'multiselect': {
      const list = (Array.isArray(v) ? v : [v]).map(text).filter(Boolean);
      const bad = list.find((x) => !f.options.includes(x));
      if (bad) throw new BusError(`«${bad}» no es una de las opciones`);
      return list.length ? [...new Set(list)] : null;
    }
    default: {
      if (typeof v !== 'string' && typeof v !== 'number') throw new BusError('tiene que ser un texto');
      const s = String(v).trim();
      if (!s) return null;
      if (s.length > FORM_LIMITS.text) throw new BusError(`como mucho ${FORM_LIMITS.text} caracteres`);
      if (f.type === 'select' && !f.options.includes(s)) throw new BusError(`«${s}» no es una de las opciones`);
      if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new BusError('tiene que ser una fecha (AAAA-MM-DD)');
      if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new BusError('no parece un email');
      if (f.type === 'url' && !/^https?:\/\/\S+$/i.test(s)) throw new BusError('tiene que ser una URL que empiece por http:// o https://');
      if (f.type !== 'textarea' && s.includes('\n')) throw new BusError('tiene que ir en una línea');
      return s;
    }
  }
}

/** What the person sent, checked: every field, required ones filled. */
export function checkAnswers(form: Form, raw: unknown): FormAnswers {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BusError('faltan las respuestas del formulario');
  const values = raw as Record<string, unknown>;
  const out: FormAnswers = {};
  for (const f of form.fields) {
    let v: FormValue | null;
    try {
      v = checkValue(f, values[f.id]);
    } catch (e) {
      throw new BusError(`«${f.label}»: ${(e as Error).message}`);
    }
    if (f.type === 'boolean' && v === null) v = false;
    if (f.required && v === null) throw new BusError(`«${f.label}» es obligatorio`);
    out[f.id] = v;
  }
  return out;
}

const show = (v: FormValue | null) => (v === null ? '—' : v === true ? 'Sí' : v === false ? 'No' : Array.isArray(v) ? v.join(', ') : String(v));

/**
 * The answers as the agent reads them: one line per field, with its id so it can tell them
 * apart, and the values as JSON at the end for when it needs them exactly.
 */
export function formatAnswers(form: Form, answers: FormAnswers, note = ''): string {
  const head = form.title ? `Respuestas al formulario «${form.title}»:` : 'Respuestas al formulario:';
  const lines = form.fields.map((f) => {
    const v = show(answers[f.id] ?? null);
    return f.type === 'textarea' && v.includes('\n') ? `- **${f.label}** (\`${f.id}\`):\n\n  ${v.replace(/\n/g, '\n  ')}` : `- **${f.label}** (\`${f.id}\`): ${v}`;
  });
  const json = '```json\n' + JSON.stringify(answers) + '\n```';
  return [head, '', ...lines, '', json, ...(note.trim() ? ['', note.trim()] : [])].join('\n');
}

/** The JSON Schema of «form», for the MCP tools. */
export const FORM_SCHEMA = {
  type: 'object',
  description:
    'Un formulario para que la persona te dé varios datos, o datos con forma (una de varias opciones, fechas, cantidades), de una vez. ' +
    'Úsalo solo cuando hacen falta dos o más datos o elegir entre opciones conocidas; para una sola pregunta, escríbela sin formulario. ' +
    'Cada campo tiene que poder contestarse sin abrir nada más: pon en «help» lo que haga falta saber. Nunca pidas secretos (contraseñas, claves, tokens, tarjetas): para eso, task_for_human. ' +
    'Te llegan las respuestas campo a campo, con su id, y al final un JSON con todas.',
  properties: {
    title: { type: 'string', description: 'Título corto del formulario (opcional).' },
    submit: { type: 'string', description: 'Texto del botón de enviar (opcional; por defecto «Enviar»).' },
    fields: {
      type: 'array',
      description: `Los campos, en orden (como mucho ${FORM_LIMITS.fields}).`,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Identificador: minúsculas, cifras y «_» (p. ej. «fecha_inicio»).' },
          label: { type: 'string', description: 'Lo que ve la persona.' },
          type: {
            type: 'string',
            enum: [...FIELD_TYPES],
            description: 'text (una línea), textarea (varias), number, date (AAAA-MM-DD), email, url, boolean (sí/no), select (una de options), multiselect (varias de options).',
          },
          help: { type: 'string', description: 'Ayuda bajo el campo: qué poner, para qué lo quieres, un ejemplo.' },
          required: { type: 'boolean', description: 'Por defecto true. Un boolean nunca es obligatorio (sin marcar es «no»).' },
          options: { type: 'array', items: { type: 'string' }, description: 'Para select y multiselect: las opciones (al menos dos).' },
          default: { description: 'Valor inicial (opcional), del tipo del campo; para multiselect, una lista.' },
          placeholder: { type: 'string', description: 'Ejemplo dentro del campo vacío (opcional).' },
        },
        required: ['id', 'label', 'type'],
      },
    },
  },
  required: ['fields'],
};
