import { createPortal } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ago, api, Chip, duration, type PanelButton, type State } from './shared.tsx';

/**
 * Commands a planner put on the top bar (set_button), each running one command on this machine,
 * all under one «Comandos» so they don't crowd the bar. They open in a window in the middle of the
 * screen: each with what it does, the exact command, how it went last time and its button. One
 * still to approve opens what it would run. The button on the bar says when one is running,
 * failed last time, or waits for your review.
 */
export function BarButtons(props: { state: State }) {
  const buttons = props.state.buttons ?? [];
  const [open, setOpen] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  // A run that finished with the window closed: its result, as a note in the corner.
  const [toast, setToast] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Runs pressed from this tab: their result shows when they finish.
  const pressed = useRef(new Map<string, string>());
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    for (const b of buttons) {
      const at = pressed.current.get(b.id);
      if (at && b.lastRun?.startedAt === at && b.lastRun.finishedAt) {
        pressed.current.delete(b.id);
        if (!openRef.current) setToast(b.id);
      }
    }
  }, [buttons]);
  // A good result goes away by itself; a failure stays until it's closed.
  const current = toast ? buttons.find((b) => b.id === toast) : null;
  useEffect(() => {
    if (!current?.lastRun?.ok) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [current?.lastRun?.finishedAt]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !reviewing && setOpen(false);
    const away = () => setOpen(false);
    document.addEventListener('keydown', esc);
    addEventListener('hashchange', away);
    return () => (document.removeEventListener('keydown', esc), removeEventListener('hashchange', away));
  }, [open, reviewing]);

  if (!buttons.length) return null;

  const press = async (b: PanelButton) => {
    if (b.confirm && !confirm(`¿${b.label}?\n\n${b.help}`)) return;
    setErrors((e) => ({ ...e, [b.id]: '' }));
    setToast(null);
    try {
      const after = await api<PanelButton[]>(`/api/buttons/${b.id}/run`, {});
      const run = after.find((x) => x.id === b.id)?.lastRun;
      if (run) pressed.current.set(b.id, run.startedAt);
    } catch (e) {
      setErrors((x) => ({ ...x, [b.id]: (e as Error).message }));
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
        class={`commands-button ${failed ? 'failed' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Comandos del proyecto, los pone un planificador.${summary.length ? `\n${summary.join('\n')}` : ''}`}
        onClick={() => setOpen(!open)}
      >
        {running.length ? <span class="spinner" aria-label="un comando en marcha" /> : <PromptIcon />}
        <span class="commands-label">Comandos</span>
        {failed && !running.length ? (
          <span class="bar-button-fail" aria-label="alguno falló la última vez">
            !
          </span>
        ) : proposed ? (
          <span class="dot" aria-label="alguno por revisar" />
        ) : null}
      </button>
      {open &&
        createPortal(
          <div class="fb-modal-back" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div class="fb-modal commands-modal" role="dialog" aria-label="Comandos">
              <div class="fb-modal-head">
                <h2>
                  <PromptIcon /> Comandos
                </h2>
                <span class="meta">Los pone un planificador y se ejecutan en tu máquina, con tu usuario.</span>
                <button class="fb-modal-x" onClick={() => setOpen(false)} aria-label="Cerrar">
                  ×
                </button>
              </div>
              <div class="fb-modal-body">
                {buttons.map((b) => (
                  <CommandRow
                    key={b.id}
                    button={b}
                    error={errors[b.id] ?? ''}
                    running={isRunning(b)}
                    run={() => press(b)}
                    review={() => setReviewing(b.id)}
                  />
                ))}
              </div>
            </div>
          </div>,
          document.body,
        )}
      {current?.lastRun?.finishedAt && !open && createPortal(<ButtonResult button={current} close={() => setToast(null)} again={() => press(current)} />, document.body)}
      {review && createPortal(<ButtonReview button={review} close={() => setReviewing(null)} />, document.body)}
    </>
  );
}

/** One command in the window: what it does, what it runs, its button and how it went last time. */
function CommandRow(props: { button: PanelButton; error: string; running: boolean; run: () => void; review: () => void }) {
  const { button: b } = props;
  const run = b.lastRun;
  const done = run?.finishedAt ? run : null;
  const out = done?.output.trim() ?? '';
  return (
    <div class={`command-row ${b.status === 'proposed' ? 'proposed' : ''} ${done && !done.ok ? 'failed' : ''}`}>
      <div class="command-main">
        <span class="command-name">
          {b.label}
          {b.status === 'proposed' && <span class="st wait">Por revisar</span>}
          {props.running && <span class="st run">En marcha · {duration(run!.startedAt, null)}</span>}
        </span>
        <span class="command-help">{b.help}</span>
        <code class="command-cmd" title={b.cwd === '.' ? 'En la raíz del proyecto' : `En ${b.cwd}`}>
          $ {b.command}
        </code>
        {done && (
          <details class="command-last" open={!done.ok}>
            <summary>
              <span class={`st ${done.ok ? 'ok' : 'bad'}`}>{done.ok ? 'Bien' : done.timedOut ? 'Parado' : 'Falló'}</span>
              {done.ok ? 'la última vez' : done.timedOut ? `pasó de ${b.timeoutSeconds} s` : `código ${done.exitCode ?? '?'}`} · {duration(done.startedAt, done.finishedAt)} · {ago(done.finishedAt!)}
            </summary>
            {out ? <pre>{out}</pre> : <p class="meta">No escribió nada.</p>}
          </details>
        )}
        {props.error && <p class="error">{props.error}</p>}
      </div>
      {b.status === 'proposed' ? (
        <button onClick={props.review}>Revisar</button>
      ) : (
        <button class={done && !done.ok ? '' : 'primary'} disabled={props.running} onClick={props.run}>
          {props.running ? 'En marcha…' : done && !done.ok ? 'Reintentar' : 'Ejecutar'}
        </button>
      )}
    </div>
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

/** A command that finished with the window closed: a note in the top right corner. */
function ButtonResult(props: { button: PanelButton; close: () => void; again: () => void }) {
  const { button: b } = props;
  const run = b.lastRun!;
  const out = run.output.trim();
  return (
    <div class={`bar-result corner ${run.ok ? 'ok' : 'failed'}`} role="status">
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
