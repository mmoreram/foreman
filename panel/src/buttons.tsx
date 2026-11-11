import { useEffect, useRef, useState } from 'preact/hooks';
import { api, Chip, duration, useDropdown, type PanelButton, type State } from './shared.tsx';

/**
 * Commands a planner put on the top bar (set_button), each running one command on this machine,
 * all under one «Comandos ▾» so they don't crowd the bar. One still to approve shows dashed and
 * opens what it would run; an approved one runs on click. The button itself says when one is
 * running, failed last time, or waits for your review.
 */
export function BarButtons(props: { state: State }) {
  const buttons = props.state.buttons ?? [];
  const menu = useDropdown('.commands-menu, .commands-button', 320);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [shown, setShown] = useState<{ id: string; left: number; top: number } | null>(null);
  const [error, setError] = useState('');
  // Runs pressed from this tab: their result opens when they finish.
  const pressed = useRef(new Map<string, string>());

  const show = (id: string) => {
    const r = menu.button.current?.getBoundingClientRect();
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
    const close = (e: MouseEvent) => !(e.target as Element).closest?.('.bar-result, .commands-button, .commands-menu') && setShown(null);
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
      show(b.id);
    }
  };

  const isRunning = (b: PanelButton) => !!b.lastRun && !b.lastRun.finishedAt;
  const isFailed = (b: PanelButton) => !!b.lastRun?.finishedAt && !b.lastRun.ok;
  const running = buttons.filter(isRunning);
  const failed = buttons.some((b) => !isRunning(b) && isFailed(b));
  const proposed = buttons.some((b) => b.status === 'proposed');
  const review = reviewing ? buttons.find((b) => b.id === reviewing) : null;
  const summary = [
    running.length ? `En marcha: ${running.map((b) => b.label).join(', ')}` : '',
    failed ? 'Alguno falló la última vez' : '',
    proposed ? 'Hay alguno propuesto por revisar' : '',
  ].filter(Boolean);
  return (
    <>
      <button
        ref={menu.button}
        class={`commands-button ${failed || error ? 'failed' : ''}`}
        aria-expanded={menu.open}
        aria-haspopup="menu"
        title={`Comandos del proyecto, los pone un planificador.${summary.length ? `\n${summary.join('\n')}` : ''}`}
        onClick={menu.toggle}
      >
        {running.length ? <span class="spinner" aria-label="un comando en marcha" /> : <PromptIcon />}
        <span class="commands-label">Comandos</span>
        {(failed || error) && !running.length ? (
          <span class="bar-button-fail" aria-label="alguno falló la última vez">
            !
          </span>
        ) : proposed ? (
          <span class="dot" aria-label="alguno por revisar" />
        ) : null}
        <span aria-hidden="true">▾</span>
      </button>
      {menu.open && (
        <div class="more-menu commands-menu" role="menu" style={menu.style}>
          {buttons.map((b) => {
            const on = isRunning(b);
            const bad = !on && isFailed(b);
            return (
              <button
                role="menuitem"
                class={`command ${b.status === 'proposed' ? 'proposed' : ''} ${bad ? 'failed' : ''}`}
                key={b.id}
                disabled={on}
                onClick={() => {
                  menu.setOpen(false);
                  if (b.status === 'proposed') setReviewing(b.id);
                  else if (bad && shown?.id !== b.id) show(b.id);
                  else press(b);
                }}
                title={b.status === 'proposed' ? `Propuesto por ${b.by}: revísalo antes de usarlo.` : `$ ${b.command}`}
              >
                <span class="command-name">
                  {on && <span class="spinner" aria-hidden="true" />}
                  {b.label}
                  {b.status === 'proposed' && <span class="bar-button-note">revisar</span>}
                  {bad && <span class="bar-button-note fail">falló: ver por qué</span>}
                  {on && <span class="bar-button-note">en marcha · {duration(b.lastRun!.startedAt, null)}</span>}
                </span>
                <span class="command-help">{b.help}</span>
              </button>
            );
          })}
        </div>
      )}
      {error && shown && !current?.lastRun?.finishedAt && (
        <div class="bar-result failed" role="status" style={{ left: `${shown.left}px`, top: `${shown.top}px` }}>
          <div class="bar-result-head">
            <strong>✗ {error}</strong>
            <button class="link" onClick={() => (setError(''), setShown(null))} aria-label="Cerrar">
              ×
            </button>
          </div>
        </div>
      )}
      {current?.lastRun?.finishedAt && shown && (
        <ButtonResult button={current} at={shown} close={() => setShown(null)} again={() => press(current)} />
      )}
      {review && <ButtonReview button={review} close={() => setReviewing(null)} />}
    </>
  );
}

/** A terminal prompt: what the commands run on. */
function PromptIcon() {
  return (
    <svg class="commands-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M3 4.5l3.5 3.5L3 11.5M8 12h5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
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
          <Chip id={b.by} /> propone este comando para el menú Comandos de la barra de arriba: {b.help}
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
    if (!confirm(`¿Quitar el comando «${b.label}»?`)) return;
    try {
      await api(`/api/buttons/${b.id}/remove`, {});
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section class="settings-card">
      <h2>Comandos</h2>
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
