import { useEffect, useState } from 'preact/hooks';
import type { Form, FormAnswers, FormField, FormValue } from './shared.tsx';

/**
 * Forms agents ask the person to fill in: on a ticket question, a task or a Chat answer. The
 * server checks them again (src/forms.ts); here it's only so the person sees what's missing.
 */

type Values = Record<string, FormValue>;

const initial = (f: FormField): FormValue => f.default ?? (f.type === 'boolean' ? false : f.type === 'multiselect' ? [] : '');
const empty = (v: FormValue) => v === '' || (Array.isArray(v) && !v.length);

/** The values being filled in, what's still missing, and a reset when the form changes. */
export function useForm(form: Form | null | undefined, key: unknown) {
  const make = () => Object.fromEntries((form?.fields ?? []).map((f) => [f.id, initial(f)]));
  const [values, setValues] = useState<Values>(make);
  useEffect(() => setValues(make()), [key]);
  const missing = (form?.fields ?? []).filter((f) => f.required && empty(values[f.id] ?? '')).map((f) => f.label);
  return { values, set: (id: string, v: FormValue) => setValues((old) => ({ ...old, [id]: v })), missing };
}

/** «Falta: …», for a button's title. */
export const missingText = (missing: string[]) => (missing.length ? `Falta: ${missing.join(', ')}` : '');

export function FormFields(props: { form: Form; values: Values; set: (id: string, v: FormValue) => void; disabled?: boolean }) {
  const { form } = props;
  return (
    <div class="form-fields">
      {form.title && <h4 class="form-title">{form.title}</h4>}
      {form.fields.map((f) => (
        <Field field={f} value={props.values[f.id] ?? initial(f)} set={(v) => props.set(f.id, v)} disabled={props.disabled} key={f.id} />
      ))}
    </div>
  );
}

function Field(props: { field: FormField; value: FormValue; set: (v: FormValue) => void; disabled?: boolean }) {
  const { field: f, value, set, disabled } = props;
  const id = `form-${f.id}`;
  const label = (
    <span class="form-label">
      {f.label}
      {f.required && <span class="form-required" aria-label="obligatorio"> *</span>}
    </span>
  );
  const help = f.help && <span class="form-help">{f.help}</span>;
  if (f.type === 'boolean')
    return (
      <label class="form-field form-check" for={id}>
        <span class="form-check-row">
          <input id={id} type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => set(e.currentTarget.checked)} />
          {label}
        </span>
        {help}
      </label>
    );
  if (f.type === 'multiselect') {
    const list = Array.isArray(value) ? value : [];
    return (
      <fieldset class="form-field" disabled={disabled}>
        <legend>{label}</legend>
        {help}
        <div class="form-choices">
          {f.options.map((o) => (
            <label class="form-choice" key={o}>
              <input type="checkbox" checked={list.includes(o)} onChange={(e) => set(e.currentTarget.checked ? [...list, o] : list.filter((x) => x !== o))} />
              {o}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (f.type === 'select' && f.options.length <= 5)
    return (
      <fieldset class="form-field" disabled={disabled}>
        <legend>{label}</legend>
        {help}
        <div class="form-choices">
          {f.options.map((o) => (
            <label class="form-choice" key={o}>
              <input type="radio" name={id} checked={value === o} onChange={() => set(o)} />
              {o}
            </label>
          ))}
        </div>
      </fieldset>
    );
  const str = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return (
    <label class="form-field" for={id}>
      {label}
      {help}
      {f.type === 'select' ? (
        <select id={id} value={str} disabled={disabled} onChange={(e) => set(e.currentTarget.value)}>
          <option value="">Elige…</option>
          {f.options.map((o) => (
            <option value={o} key={o}>
              {o}
            </option>
          ))}
        </select>
      ) : f.type === 'textarea' ? (
        <textarea id={id} rows={3} value={str} placeholder={f.placeholder} disabled={disabled} onInput={(e) => set(e.currentTarget.value)} />
      ) : (
        <input
          id={id}
          type={f.type === 'text' ? 'text' : f.type}
          inputMode={f.type === 'number' ? 'decimal' : undefined}
          step={f.type === 'number' ? 'any' : undefined}
          value={str}
          placeholder={f.placeholder}
          disabled={disabled}
          autocomplete="off"
          onInput={(e) => set(e.currentTarget.value)}
        />
      )}
    </label>
  );
}

const show = (v: FormValue | null | undefined) =>
  v == null || v === '' ? '—' : v === true ? 'Sí' : v === false ? 'No' : Array.isArray(v) ? v.join(', ') || '—' : String(v);

/** A form already sent: what was answered, read-only. */
export function FormAnswersView(props: { form: Form; answers: FormAnswers }) {
  return (
    <div class="form-answers">
      {props.form.title && <h4 class="form-title">{props.form.title}</h4>}
      <dl>
        {props.form.fields.map((f) => (
          <div key={f.id}>
            <dt>{f.label}</dt>
            <dd>{show(props.answers[f.id])}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** What the person wrote after a form's answers (formatAnswers puts it after the JSON). */
export const answerNote = (body: string) => {
  const end = body.lastIndexOf('\n```');
  return end < 0 ? '' : body.slice(end + 4).trim();
};

/** A message with a form's answers, for people: without the JSON that is there for the agent. */
export const withoutJson = (body: string) =>
  body.startsWith('Respuestas al formulario') ? body.replace(/\n```json\n[^\n]*\n```/, '').replace(/ \(`[a-z0-9_]+`\):/g, ':') : body;
