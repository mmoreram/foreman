import { useEffect, useRef, useState } from 'preact/hooks';
import { api, Chip, duration, type PanelButton, type State } from './shared.tsx';

/**
 * Buttons a planner put on the top bar (set_button): each runs one command on this machine. One
 * still to approve shows dashed and opens what it would run; an approved one runs on click.
 */
export function BarButtons(props: { state: State }) {
  const buttons = props.state.buttons ?? [];
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [shown, setShown] = useState<{ id: string; left: number; top: number } | null>(null);
  const [error, setError] = useState('');
  const refs = useRef(new Map<string, HTMLElement>());
  // Runs pressed from this tab: their result opens when they finish.
  const pressed = useRef(new Map<string, string>());

  const show = (id: string) => {
    const r = refs.current.get(id)?.getBoundingClientRect();
    if (r) setShown({ id, left: Math.max(8, Math.min(r.left, window.innerWidth - 428)), top: r.bottom + 6 });
  };
  useEffect(() => {
    for (const b of buttons) {
      const at = pressed.current.get(b.id);
      if (at && b.lastRun?.startedAt === at && b.lastRun.finishedAt) {
        pressed.current.delete(b.id);
        show(b.id);
      }
    }
  }, [buttons]);
  // A good result goes away by itself; a failure stays until it's closed.
  const current = shown && buttons.find((b) => b.id === shown.id);
  useEffect(() => {
    if (!current?.lastRun?.ok) return;
    const t = setTimeout(() => setShown(null), 6000);
    return () => clearTimeout(t);
  }, [current?.lastRun?.finishedAt]);
  useEffect(() => {
    if (!shown) return;
    const close = (e: MouseEvent) => !(e.target as Element).closest?.('.bar-result, .bar-button') && setShown(null);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setShown(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [shown?.id]);

  if (!buttons.length) return null;

  const press = async (b: PanelButton) => {
    if (b.confirm && !confirm(`¿${b.label}?\n\n${b.help}`)) return;
    setError('');
    setShown(null);
    try {
      const after = await api<PanelButton[]>(`/api/buttons/${b.id}/run`, {});
      const run = after.find((x) => x.id === b.id)?.lastRun;
      if (run) pressed.current.set(b.id, run.startedAt);
    } catch (e) {
      setError(`${b.label}: ${(e as Error).message}`);
    }
  };

  const review = reviewing ? buttons.find((b) => b.id === reviewing) : null;
  return (
    <>
      {buttons.map((b) => {
        const running = !!b.lastRun && !b.lastRun.finishedAt;
        const failed = b.lastRun?.finishedAt && !b.lastRun.ok;
        if (b.status === 'proposed')
          return (
            <button class="bar-button proposed" key={b.id} onClick={() => setReviewing(b.id)} title={`${b.help}\n\nPropuesto por ${b.by}: revísalo antes de usarlo.`}>
              {b.label}
              <span class="bar-button-note">revisar</span>
            </button>
          );
        return (
          <button
            class={`bar-button ${failed ? 'failed' : ''}`}
            key={b.id}
            ref={(el) => {
              if (el) refs.current.set(b.id, el);
              else refs.current.delete(b.id);
            }}
            disabled={running}
            onClick={() => (failed && shown?.id !== b.id ? show(b.id) : press(b))}
            title={running ? `En marcha desde hace ${duration(b.lastRun!.startedAt, null)}` : `${b.help}\n\n$ ${b.command}${failed ? '\n\nFalló la última vez: pulsa para ver por qué.' : ''}`}
          >
            {running && <span class="spinner" aria-hidden="true" />}
            {b.label}
            {failed && !running && (
              <span class="bar-button-fail" aria-label="falló la última vez">
                !
              </span>
            )}
          </button>
        );
      })}
      {error && (
        <span class="badge warn" title={error}>
          {error}
        </span>
      )}
      {current?.lastRun?.finishedAt && shown && (
        <ButtonResult button={current} at={shown} close={() => setShown(null)} again={() => press(current)} />
      )}
      {review && <ButtonReview button={review} close={() => setReviewing(null)} />}
    </>
  );
}

function ButtonResult(props: { button: PanelButton; at: { left: number; top: number }; close: () => void; again: () => void }) {
  const { button: b } = props;
  const run = b.lastRun!;
  const out = run.output.trim();
  return (
    <div class={`bar-result ${run.ok ? 'ok' : 'failed'}`} role="status" style={{ left: `${props.at.left}px`, top: `${props.at.top}px` }}>
      <div class="bar-result-head">
        <strong>
          {run.ok ? '✓' : '✗'} {b.label}
        </strong>
        <span class="meta">
          {run.ok ? 'hecho' : run.timedOut ? `parado: pasó de ${b.timeoutSeconds} s` : `falló${run.exitCode != null ? ` (código ${run.exitCode})` : ''}`} · {duration(run.startedAt, run.finishedAt)}
        </span>
        <button class="link" onClick={props.close} aria-label="Cerrar">
          ×
        </button>
      </div>
      {out ? (
        run.ok ? (
          <details>
            <summary class="meta">Salida</summary>
            <pre>{out}</pre>
          </details>
        ) : (
          <pre>{out}</pre>
        )
      ) : (
        <p class="meta">No escribió nada.</p>
      )}
      {!run.ok && (
        <div class="actions">
          <button onClick={props.again}>Volver a ejecutar</button>
        </div>
      )}
    </div>
  );
}

function ButtonReview(props: { button: PanelButton; close: () => void }) {
  const { button: b } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (what: 'approve' | 'remove') => {
    setBusy(true);
    setError('');
    try {
      await api(`/api/buttons/${b.id}/${what}`, {});
      props.close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div class="modal" onClick={(e) => e.target === e.currentTarget && props.close()}>
      <form class="button-review" onSubmit={(e) => (e.preventDefault(), act('approve'))}>
        <h2>Botón «{b.label}»</h2>
        <p>
          <Chip id={b.by} /> propone este botón para la barra de arriba: {b.help}
        </p>
        <p class="meta">Cada vez que lo pulses, Foreman ejecutará este comando en tu máquina, con tu usuario, en {b.cwd === '.' ? 'la raíz del proyecto' : <code>{b.cwd}</code>}:</p>
        <pre class="button-command">{b.command}</pre>
        <p class="meta">
          Como mucho {b.timeoutSeconds} s{b.confirm ? ' · te preguntará antes de ejecutarlo' : ''}. Apruébalo solo si entiendes lo que hace; si el agente lo cambia, tendrás que aprobarlo otra vez.
        </p>
        {error && <p class="error">{error}</p>}
        <div class="actions">
          <button type="button" onClick={props.close} disabled={busy}>
            Ahora no
          </button>
          <button type="button" onClick={() => act('remove')} disabled={busy}>
            Rechazar
          </button>
          <button class="primary" type="submit" disabled={busy}>
            Aprobar
          </button>
        </div>
      </form>
    </div>
  );
}

/** For Configuración: every button, with its command, and a way to take it off the bar. */
export function ButtonsSettings(props: { state: State }) {
  const buttons = props.state.buttons ?? [];
  const [error, setError] = useState('');
  const remove = async (b: PanelButton) => {
    if (!confirm(`¿Quitar el botón «${b.label}» de la barra?`)) return;
    try {
      await api(`/api/buttons/${b.id}/remove`, {});
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section class="settings-card">
      <h2>Botones de la barra</h2>
      <p class="meta">Los propone un planificador cuando se lo pides (por ejemplo, «pon un botón para recargar el servidor»). Cada uno ejecuta un comando en tu máquina, y no funciona hasta que lo apruebas.</p>
      {!buttons.length && <p class="meta">Ninguno todavía.</p>}
      {buttons.map((b) => (
        <div class="button-setting" key={b.id}>
          <div class="button-setting-head">
            <strong>{b.label}</strong>
            <span class={`badge ${b.status === 'approved' ? '' : 'warn'}`}>{b.status === 'approved' ? 'aprobado' : 'sin aprobar'}</span>
            <span class="meta">
              de <Chip id={b.by} />
            </span>
            <button class="link" onClick={() => remove(b)}>
              Quitar
            </button>
          </div>
          <p class="meta">{b.help}</p>
          <pre class="button-command">
            {b.cwd !== '.' ? `cd ${b.cwd} && ` : ''}
            {b.command}
          </pre>
        </div>
      ))}
      {error && <p class="error">{error}</p>}
    </section>
  );
}
