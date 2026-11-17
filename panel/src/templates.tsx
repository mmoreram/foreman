import { useEffect, useState } from 'preact/hooks';
import { api } from './shared.tsx';

/**
 * Templates in «Nuevo proyecto» (src/templates.ts, specs/plantillas.md): a project already thought
 * out, created from a few answers. Next to the form, the team it brings and what it will write.
 */

type Question = { id: string; label: string; placeholder?: string; help?: string; default?: string; type?: 'text' | 'number'; max?: number; min?: number };
type Template = {
  id: string;
  name: string;
  description: string;
  team: string;
  questions: Question[];
  agents: { id: string; name: string; description: string; model: string | null; planner: boolean }[];
  plugins: string[];
};
type Plan = { folder: string; name: string; files: { path: string; exists: boolean }[] };

const PLUGIN_NAME: Record<string, string> = { instagram: 'Instagram' };

/** How to start a new project: a template, or the assistant (explaining it). */
export function StartChoice(props: { folder: string; busy: boolean; start: () => void }) {
  const [list, setList] = useState<Template[] | null>(null);
  const [picked, setPicked] = useState<Template | null>(null);
  useEffect(() => {
    api<Template[]>('/api/templates').then(setList, () => setList([]));
  }, []);
  if (picked) return <TemplateForm template={picked} folder={props.folder} back={() => setPicked(null)} />;
  return (
    <div class="tpl-choice">
      <h3>¿Cómo empiezas?</h3>
      <div class="tpl-cards">
        {(list ?? []).map((t) => (
          <button class="tpl-card" key={t.id} onClick={() => setPicked(t)}>
            <strong>{t.name}</strong>
            <span>{t.description}</span>
            <span class="meta">Equipo: {t.team}</span>
          </button>
        ))}
        <button class="tpl-card other" disabled={props.busy} onClick={props.start}>
          <strong>Otra cosa: explícamelo</strong>
          <span>Hablas con un asistente de Claude Code, con tu misma suscripción. Lee la carpeta, te hace unas preguntas y te propone el equipo. Nada se escribe hasta que lo crees.</span>
        </button>
      </div>
      {list === null && <p class="meta">Cargando las plantillas…</p>}
    </div>
  );
}

function TemplateForm(props: { template: Template; folder: string; back: () => void }) {
  const t = props.template;
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(t.questions.map((q) => [q.id, q.default ?? ''])));
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planError, setPlanError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = t.questions.every((q) => (answers[q.id] ?? '').trim());
  // What it will write, once every answer is there (and again when one changes).
  useEffect(() => {
    if (!ready) return setPlan(null), setPlanError('');
    const timer = setTimeout(() => {
      api<Plan>('/api/template/plan', { template: t.id, folder: props.folder, answers }).then(
        (p) => (setPlan(p), setPlanError('')),
        (e) => (setPlan(null), setPlanError((e as Error).message)),
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [JSON.stringify(answers)]);
  const create = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ id: string; conversation: number | null }>('/api/template/create', { template: t.id, folder: props.folder, answers });
      location.href = `/p/${r.id}/#/chat${r.conversation ? `/c/${r.conversation}` : ''}`;
    } catch (x) {
      setError((x as Error).message);
      setBusy(false);
    }
  };
  const kept = plan?.files.filter((f) => f.exists) ?? [];
  const added = plan?.files.filter((f) => !f.exists) ?? [];
  return (
    <div class="tpl-form">
      <button class="link" onClick={props.back}>
        ← Otra forma de empezar
      </button>
      <h3>{t.name}</h3>
      <p class="meta">{t.description}</p>
      <div class="tpl-grid">
        <form onSubmit={create} class="tpl-questions">
          {t.questions.map((q) => (
            <label key={q.id}>
              {q.label}
              <input
                type={q.type === 'number' ? 'number' : 'text'}
                min={q.min}
                max={q.type === 'number' ? q.max : undefined}
                maxLength={q.type === 'number' ? undefined : q.max}
                placeholder={q.placeholder}
                value={answers[q.id] ?? ''}
                onInput={(e) => setAnswers({ ...answers, [q.id]: (e.target as HTMLInputElement).value })}
              />
              {q.help && <span class="meta">{q.help}</span>}
            </label>
          ))}
          <p class="meta">Lo demás (el tono, los temas, el estilo visual) lo completas con el planificador en su primera conversación del Chat, que se abre al crear el proyecto.</p>
          {planError && <p class="error">{planError}</p>}
          {error && <p class="error">{error}</p>}
          <button class="primary" disabled={busy || !ready || !plan}>
            {busy ? 'Creando…' : 'Crear el proyecto'}
          </button>
        </form>
        <aside class="tpl-preview">
          <h4>El equipo</h4>
          <ul class="newp-agents">
            {t.agents.map((a) => (
              <li key={a.id}>
                <span class="newp-agent-head">
                  <strong>{a.name}</strong>
                  {a.planner && <span class="meta">planificador</span>}
                  {a.model && <span class="meta">· {a.model}</span>}
                </span>
                <span class="meta">{a.description}</span>
              </li>
            ))}
          </ul>
          {t.plugins.length > 0 && (
            <p class="meta">
              Plugins: {t.plugins.map((p) => PLUGIN_NAME[p] ?? p).join(', ')}. La cuenta se conecta después, en Configuración → Plugins.
            </p>
          )}
          <h4>Lo que se crea</h4>
          {!plan ? (
            <p class="meta">Responde a todo para verlo.</p>
          ) : (
            <>
              <p class="meta">
                En <code>{plan.folder}</code>: <code>foreman.json</code> y {added.length} {added.length === 1 ? 'fichero' : 'ficheros'}
                {kept.length ? `; ${kept.length} ya ${kept.length === 1 ? 'existe y se deja' : 'existen y se dejan'} como ${kept.length === 1 ? 'está' : 'están'}` : ''}.
              </p>
              <details>
                <summary>Ver la lista</summary>
                <ul class="tpl-files">
                  {plan.files
                    .filter((f) => !f.path.includes('/assets/fonts/'))
                    .map((f) => (
                      <li key={f.path} class={f.exists ? 'kept' : ''}>
                        <code>{f.path}</code>
                        {f.exists && <span class="meta"> · ya está, no se toca</span>}
                      </li>
                    ))}
                  <li>
                    <code>tools/assets/fonts/</code> <span class="meta">· las tipografías de la herramienta de diseño</span>
                  </li>
                </ul>
              </details>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
