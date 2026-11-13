import { useEffect, useState } from 'preact/hooks';
import { Markdown } from './markdown.tsx';
import { api, Chip, STATUS_LABEL, type Loop, type LoopData, type LoopMeasure, type LoopMetric, type LoopTicket, type LoopTurn, type State } from './shared.tsx';

const STATUS: Record<Loop['status'], string> = { active: 'En marcha', paused: 'En pausa', done: 'Terminado', stopped: 'Parado' };
const DECISION = { work: 'Trabajar', wait: 'Esperar', done: 'Encargo cumplido' } as const;

const when = (iso: string) =>
  new Date(iso).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * The loop: a standing order the bus works on by itself, within a budget. The code decides when
 * there is room (shown as «Ahora»), the planner decides what to do in each turn (the diary).
 */
export function LoopView(props: { state: State; version: number; open: (id: number) => void }) {
  const [data, setData] = useState<LoopData | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The gate's reason changes with the clock too («vuelve a mirar a las…»).
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    api<LoopData>('/api/loop').then(setData, (e) => setError((e as Error).message));
  }, [props.version, tick]);

  const act = async (action: 'pause' | 'resume' | 'stop' | 'now') => {
    if (action === 'stop' && !confirm('¿Parar el loop? Se cierra el turno abierto, si lo hay. Los tickets de trabajo siguen su curso.')) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/loop/action', { action });
      setData(await api<LoopData>('/api/loop'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <main class="loop"><p class="meta">{error || 'Cargando…'}</p></main>;
  const { loop } = data;
  const agent = data.agent && <Chip id={data.agent} />;

  return (
    <main class="loop">
      <p class="meta loop-intro">
        El loop avanza solo en el encargo que le dejes. Foreman decide cuándo hay presupuesto; en cada turno, {agent} decide qué hacer, y lo
        apunta en el diario. Nunca despliega.
      </p>
      {!loop || editing ? (
        <LoopForm
          loop={loop}
          onSaved={(d) => (setData(d), setEditing(false))}
          onCancel={loop ? () => setEditing(false) : undefined}
        />
      ) : (
        <section class={`loop-card loop-${loop.status}`}>
          <div class="loop-head">
            <span class={`loop-status loop-${loop.status}`}>{STATUS[loop.status]}</span>
            <span class="meta">encargo desde el {when(loop.createdAt)}</span>
          </div>
          <div class="loop-goal">
            <Markdown text={loop.goal} />
          </div>
          {loop.status === 'active' ? (
            <p class={`loop-now ${data.gate.open ? 'is-open' : ''}`}>
              <strong>Ahora:</strong> {data.gate.why}
            </p>
          ) : (
            loop.reason && (
              <p class="loop-now">
                <strong>{loop.status === 'paused' && loop.pausedBy === 'bus' ? 'Se ha pausado solo:' : 'Motivo:'}</strong> {loop.reason}
              </p>
            )
          )}
          <Budget data={data} loop={loop} />
          {loop.metric && <MetricView metric={loop.metric} measures={data.measures ?? []} />}
          <dl class="loop-terms">
            <dt>Cumplido cuando</dt>
            <dd>
              {loop.doneWhen ? (
                <Markdown text={loop.doneWhen} />
              ) : loop.metric ? (
                <span class="meta">al llegar a la meta: Foreman lo ve solo y lo da por terminado</span>
              ) : (
                <span class="meta">lo juzga {agent}</span>
              )}
            </dd>
            <dt>Límites</dt>
            <dd>{loop.limits ? <Markdown text={loop.limits} /> : <span class="meta">ninguno aparte de no desplegar</span>}</dd>
            <dt>Por turno</dt>
            <dd>
              hasta {loop.ticketsPerTurn} {loop.ticketsPerTurn === 1 ? 'ticket' : 'tickets'}
              {loop.endsOn && <> · termina el {new Date(`${loop.endsOn}T12:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}</>}
            </dd>
          </dl>
          {error && <p class="error">{error}</p>}
          <div class="actions">
            {loop.status === 'active' && (
              <>
                <button disabled={busy || data.gate.open} onClick={() => act('now')} title="Se salta las esperas, no el presupuesto">
                  Turno ahora
                </button>
                <button disabled={busy} onClick={() => act('pause')}>Pausar</button>
              </>
            )}
            {loop.status !== 'active' && (
              <button class="primary" disabled={busy} onClick={() => act('resume')}>
                {loop.status === 'paused' ? 'Reanudar' : 'Volver a activar'}
              </button>
            )}
            <button disabled={busy} onClick={() => setEditing(true)}>Editar el encargo</button>
            {loop.status !== 'stopped' && loop.status !== 'done' && (
              <button class="danger" disabled={busy} onClick={() => act('stop')}>Parar</button>
            )}
          </div>
        </section>
      )}
      {data.turns.length > 0 && (
        <>
          <h2 class="loop-diary-title">Diario</h2>
          <ol class="loop-turns">
            {data.turns.map((t) => (
              <Turn turn={t} key={t.id} open={props.open} />
            ))}
          </ol>
        </>
      )}
    </main>
  );
}

const show = (v: number, unit: string) => `${String(Math.round(v * 1000) / 1000).replace('.', ',')}${unit ? ` ${unit}` : ''}`;

/** The goal as a number: where it is, the target, and how it has moved (oldest to newest). */
function MetricView(props: { metric: LoopMetric; measures: LoopMeasure[] }) {
  const m = props.metric;
  const ok = props.measures.filter((x) => x.ok && x.value !== null).reverse();
  const last = props.measures[0];
  const goal = `${m.better === 'lower' ? '≤' : '≥'} ${show(m.target, m.unit)}`;
  const values = [...ok.map((x) => x.value!), m.target];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const W = 240;
  const H = 44;
  const y = (v: number) => (hi === lo ? H / 2 : H - 4 - ((v - lo) / (hi - lo)) * (H - 8));
  const x = (i: number) => (ok.length < 2 ? W / 2 : 4 + (i * (W - 8)) / (ok.length - 1));
  const reachedNow = last?.ok && last.value !== null && (m.better === 'lower' ? last.value <= m.target : last.value >= m.target);
  return (
    <div class="loop-metric">
      <div>
        <span class="meta">{m.name}</span>
        <strong class={`loop-metric-value ${reachedNow ? 'is-reached' : ''}`}>{last?.ok && last.value !== null ? show(last.value, m.unit) : '—'}</strong>
        <span class="meta">meta {goal}</span>
      </div>
      {ok.length > 1 && (
        <svg class="loop-spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Evolución de ${m.name}: ${ok.map((o) => show(o.value!, m.unit)).join(', ')}`}>
          <line x1="0" x2={W} y1={y(m.target)} y2={y(m.target)} class="loop-spark-target" />
          <polyline points={ok.map((o, i) => `${x(i)},${y(o.value!)}`).join(' ')} class="loop-spark-line" />
          {ok.map((o, i) => (
            <circle key={o.id} cx={x(i)} cy={y(o.value!)} r={i === ok.length - 1 ? 3 : 2} class="loop-spark-dot">
              <title>
                {when(o.at)}: {show(o.value!, m.unit)}
              </title>
            </circle>
          ))}
        </svg>
      )}
      <p class="meta">
        <code>{m.command}</code>
        {last ? <> · medido {when(last.at)}</> : ' · se mide antes del próximo turno'}
      </p>
      {last && !last.ok && (
        <details class="loop-metric-error">
          <summary class="error">La última medida ha fallado</summary>
          <pre class="check-output">{last.output || '(sin salida)'}</pre>
        </details>
      )}
    </div>
  );
}

/** The two plan windows against what the loop allows itself. */
function Budget(props: { data: LoopData; loop: Loop }) {
  const { quota, weekPace } = props.data;
  const pct = (w: { utilization: number } | null | undefined) => (w ? Math.round(w.utilization * 100) : null);
  const five = pct(quota?.fiveHour);
  const week = pct(quota?.sevenDay);
  const bar = (label: string, used: number | null, limit: number | null, limitLabel: string) => (
    <div class="loop-meter">
      <span>{label}</span>
      <span class="loop-bar" role="img" aria-label={`${label}: ${used ?? '?'} %, ${limitLabel} ${limit ?? '?'} %`}>
        {used !== null && <i class={limit !== null && used >= limit ? 'over' : ''} style={{ width: `${Math.min(100, used)}%` }} />}
        {limit !== null && <b style={{ left: `${limit}%` }} />}
      </span>
      <span class="meta">
        {used === null ? 'sin datos' : `${used} %`} · {limitLabel} {limit === null ? '—' : `${limit} %`}
      </span>
    </div>
  );
  return (
    <div class="loop-budget">
      {bar('Ventana de 5 h', five, props.loop.fiveHourPercent, 'tope')}
      {bar('Semana', week, weekPace, 'ritmo hasta hoy')}
    </div>
  );
}

function Turn(props: { turn: LoopTurn; open: (id: number) => void }) {
  const { turn } = props;
  const link = (t: LoopTicket) => (
    <button class="link" onClick={() => props.open(t.id)} key={t.id}>
      <span class="ref">#{t.id}</span> {t.title}
    </button>
  );
  const pending = !turn.decision;
  const label = turn.decision
    ? DECISION[turn.decision]
    : turn.turn?.status === 'waiting'
      ? 'Te pregunta'
      : turn.turn?.status === 'done'
        ? 'Cerrado sin decidir'
        : 'Decidiendo…';
  return (
    <li class={`loop-turn decision-${turn.decision ?? (turn.turn?.status === 'waiting' ? 'ask' : 'pending')}`}>
      <div class="loop-turn-head">
        <span class="loop-decision">{label}</span>
        <button class="link meta" onClick={() => props.open(turn.ticketId)}>
          {when(turn.openedAt)} · turno <span class="ref">#{turn.ticketId}</span>
        </button>
        {(turn.fiveHour !== null || turn.sevenDay !== null) && (
          <span class="meta">
            · 5 h {turn.fiveHour ?? '?'} % · semana {turn.sevenDay ?? '?'} %
          </span>
        )}
      </div>
      {turn.reason && <div class="loop-reason"><Markdown text={turn.reason} /></div>}
      {pending && turn.turn?.status === 'waiting' && (
        <p class="meta">
          Necesita una decisión tuya: <button class="link" onClick={() => props.open(turn.ticketId)}>abre el turno</button>.
        </p>
      )}
      {turn.tickets.length > 0 && (
        <ul class="loop-tickets">
          {turn.tickets.map((t) => (
            <li key={t.id}>
              <span class={`badge status-${t.status}`}>{t.status === 'done' ? (t.outcome === 'done' ? 'hecho' : t.outcome) : STATUS_LABEL[t.status]}</span>{' '}
              {link(t)} <Chip id={t.owner} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function LoopForm(props: { loop: Loop | null; onSaved: (d: LoopData) => void; onCancel?: () => void }) {
  const l = props.loop;
  const [goal, setGoal] = useState(l?.goal ?? '');
  const [doneWhen, setDoneWhen] = useState(l?.doneWhen ?? '');
  const [limits, setLimits] = useState(l?.limits ?? '');
  const [endsOn, setEndsOn] = useState(l?.endsOn ?? '');
  const [fiveHourPercent, setFive] = useState(l?.fiveHourPercent ?? 60);
  const [ticketsPerTurn, setPerTurn] = useState(l?.ticketsPerTurn ?? 3);
  const [measured, setMeasured] = useState(!!l?.metric);
  const [metric, setMetric] = useState<LoopMetric>(l?.metric ?? { name: '', command: '', target: 0, better: 'lower', unit: '' });
  const [target, setTarget] = useState(l?.metric ? String(l.metric.target).replace('.', ',') : '');
  const setM = (patch: Partial<LoopMetric>) => setMetric((m) => ({ ...m, ...patch }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/loop', { goal, doneWhen, limits, endsOn: endsOn || null, fiveHourPercent, ticketsPerTurn, metric: measured ? { ...metric, target } : null });
      props.onSaved(await api<LoopData>('/api/loop'));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="loop-form" onSubmit={save}>
      <h2>{l ? 'Editar el encargo' : 'Dejar un encargo'}</h2>
      <label>
        Objetivo
        <textarea
          rows={3}
          required
          value={goal}
          placeholder="Termina la fase 2 de PLAN.md. / Ve tachando TODO.md por orden."
          onInput={(e) => setGoal(e.currentTarget.value)}
        />
      </label>
      <label>
        <span>
          Cumplido cuando <span class="meta">(opcional)</span>
        </span>
        <textarea rows={2} value={doneWhen} placeholder="Todos los puntos de la fase 2 hechos y los tests en verde." onInput={(e) => setDoneWhen(e.currentTarget.value)} />
      </label>
      <label>
        <span>
          Límites <span class="meta">(opcional; desplegar nunca puede)</span>
        </span>
        <textarea rows={2} value={limits} placeholder="No toques la facturación. Pregúntame antes de cambiar el diseño del panel." onInput={(e) => setLimits(e.currentTarget.value)} />
      </label>
      <fieldset class="loop-metric-form">
        <label class="check">
          <input type="checkbox" checked={measured} onChange={(e) => setMeasured(e.currentTarget.checked)} /> Con un objetivo medible
        </label>
        <p class="meta">
          Un comando que imprime un número (cuenta el último). Foreman lo pasa antes de cada turno, el planificador ve cómo va, y el loop termina solo al llegar a la
          meta.
        </p>
        {measured && (
          <>
            <div class="loop-form-row">
              <label>
                Qué se mide
                <input value={metric.name} placeholder="Tiempo de carga" onInput={(e) => setM({ name: e.currentTarget.value })} />
              </label>
              <label>
                Hay que
                <select value={metric.better} onChange={(e) => setM({ better: e.currentTarget.value as LoopMetric['better'] })}>
                  <option value="lower">bajarlo hasta</option>
                  <option value="higher">subirlo hasta</option>
                </select>
              </label>
              <label>
                Meta
                <span class="loop-input-unit">
                  <input inputMode="decimal" value={target} placeholder="1" onInput={(e) => setTarget(e.currentTarget.value)} />
                  <input class="loop-unit" value={metric.unit} placeholder="s" aria-label="Unidad" onInput={(e) => setM({ unit: e.currentTarget.value })} />
                </span>
              </label>
            </div>
            <label>
              Comando
              <input class="mono" value={metric.command} placeholder="npm run -s bench:carga" onInput={(e) => setM({ command: e.currentTarget.value })} />
              <span class="meta">Se ejecuta con bash en la raíz del proyecto, con 5 minutos como mucho.</span>
            </label>
          </>
        )}
      </fieldset>
      <div class="loop-form-row">
        <label>
          Tope de la ventana de 5 h
          <span class="loop-input-unit">
            <input type="number" min={10} max={90} step={5} value={fiveHourPercent} onInput={(e) => setFive(Number(e.currentTarget.value))} /> %
          </span>
        </label>
        <label>
          Tickets por turno
          <input type="number" min={1} max={10} value={ticketsPerTurn} onInput={(e) => setPerTurn(Number(e.currentTarget.value))} />
        </label>
        <label>
          <span>
            Termina el <span class="meta">(opcional)</span>
          </span>
          <input type="date" value={endsOn} onInput={(e) => setEndsOn(e.currentTarget.value)} />
        </label>
      </div>
      <p class="meta">
        La semana se reparte por días: el loop no pasa del ritmo que toca hasta hoy, para no quedarse sin cuota a mitad de semana. Entre turnos
        pasan al menos 15 minutos, y un turno nuevo espera a que se cierren los tickets del anterior.
      </p>
      {error && <p class="error">{error}</p>}
      <div class="actions">
        <button class="primary" disabled={busy || !goal.trim() || (measured && (!metric.command.trim() || !target.trim()))}>
          {l ? 'Guardar y activar' : 'Activar el loop'}
        </button>
        {props.onCancel && (
          <button type="button" onClick={props.onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  );
}
