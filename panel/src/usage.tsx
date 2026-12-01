import { useEffect, useMemo, useState } from 'preact/hooks';
import { PEOPLE, SidePanel, url } from './shared.tsx';

/**
 * «Uso de la IA» (specs/uso.md): every call to Claude, its tokens, and what it would have cost
 * through the API instead of the subscription. In a project (#/usage) and for every project at
 * once at the root (#/uso), where the prices per model are set.
 */

type Tokens = { input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; webSearch: number };
type Price = { input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; webSearch?: number };
type Prices = { currency: 'USD'; models: Record<string, Price>; updatedAt: string | null };
export type UsageData = {
  since: string | null;
  totals: { today: number; week: number; month: number; all: number };
  tokens: Tokens & { calls: number };
  days: { date: string; usd: number; byModel: Record<string, number>; tokens: number }[];
  byModel: (Tokens & { model: string; usd: number; basis: string })[];
  bySource: { source: string; usd: number }[];
  byAgent: { agent: string; usd: number; tokens: number }[];
  topTickets: { ticketId: number; usd: number; tokens: number; title?: string }[];
  estimated: number;
  /** At the root: each project. */
  projects?: { id: string; name: string; totals: UsageData['totals']; tokens: (Tokens & { calls: number }) | null; days: Record<string, number>; dayTokens?: Record<string, number> }[];
  prices?: Prices;
  /** Images made with Gemini in the period (real money, unlike the plan): a project's by model, the root's by project. */
  images?: { images: number; usd: number; byModel?: Record<string, { images: number; usd: number }>; projects?: { id: string; name: string; images: number; usd: number }[] } | null;
};

const usd = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 });
const usdShort = (v: number) => (v >= 1000 ? `${(v / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} mil $` : v >= 100 ? `${Math.round(v)} $` : usd.format(v));
export const tok = (n: number) => (n >= 1e9 ? `${(n / 1e9).toLocaleString('es-ES', { maximumFractionDigits: 1 })} mil M` : n >= 1e6 ? `${(n / 1e6).toLocaleString('es-ES', { maximumFractionDigits: 1 })} M` : n >= 1e3 ? `${Math.round(n / 1e3).toLocaleString('es-ES')} mil` : String(n));
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });

/** Fixed order for the families (validated palette, specs/panel.md): the colour follows the model, never its rank. */
const FAMILIES: [RegExp, string, string][] = [
  [/opus/, 'Opus', 'var(--series-1)'],
  [/sonnet/, 'Sonnet', 'var(--series-2)'],
  [/haiku/, 'Haiku', 'var(--series-3)'],
  [/fable|mythos/, 'Fable', 'var(--series-4)'],
];
const OTHER_COLOR = 'var(--series-5)';
const PROJECT_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)'];
const modelName = (m: string) => m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1').replace(/^./, (c) => c.toUpperCase());
const modelColor = (m: string) => FAMILIES.find(([re]) => re.test(m))?.[2] ?? OTHER_COLOR;

const SOURCE: Record<string, string> = {
  ticket: 'Tickets',
  chat: 'Chat',
  advisor: 'Consejeros',
  action: 'Acciones',
  ghost: 'Fantasmas',
  ask: 'Preguntas sueltas (Haiku)',
  setup: 'Nuevo proyecto',
};

export function UsageView(props: { root?: boolean; version?: number }) {
  const [data, setData] = useState<UsageData | null>(null);
  const [error, setError] = useState('');
  const [range, setRange] = useState<30 | 90 | 365>(90);
  const [editing, setEditing] = useState(false);
  const path = props.root ? '/api/usage' : url('/api/usage');
  const load = () =>
    fetch(`${path}?days=${range}`)
      .then((r) => r.json())
      .then((d) => (d.error ? setError(d.error) : (setData(d), setError(''))), () => setError('No llego al servidor de Foreman.'));
  useEffect(() => void load(), [range, props.version]);
  if (error) return <div class="fb-view usage"><p class="error">{error}</p></div>;
  if (!data) return <div class="fb-view usage"><p class="meta">Cargando…</p></div>;

  const cacheShare = data.tokens.cacheRead / Math.max(1, data.tokens.input + data.tokens.cacheRead + data.tokens.cacheWrite5m + data.tokens.cacheWrite1h);
  const allTokens = data.tokens.input + data.tokens.output + data.tokens.cacheRead + data.tokens.cacheWrite5m + data.tokens.cacheWrite1h;
  const series = props.root && data.projects && data.projects.length > 1
    ? data.projects.map((p, i) => ({ key: p.id || 'foreman', label: p.name, color: PROJECT_COLORS[i] ?? OTHER_COLOR, value: (d: UsageData['days'][number]) => p.days[d.date] ?? 0 }))
    : modelSeries(data);
  return (
    <div class="fb-view usage">
      <section class="usage-intro">
        <p>
          Lo que habrías pagado <b>por API</b> por las llamadas de Foreman a Claude. Con la suscripción no pagas esto: sirve para saber cuánto uso le das a la IA y en qué.
        </p>
        <p class="meta">
          {data.since ? `Desde el ${new Date(data.since).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })}. ` : ''}
          Precio de lista que calcula Claude Code en cada llamada{data.prices && Object.keys(data.prices.models).length ? `, salvo ${Object.keys(data.prices.models).map(modelName).join(', ')}, con tu precio` : ''}.{' '}
          {props.root ? (
            <button class="link" onClick={() => setEditing(true)}>
              Precios por modelo
            </button>
          ) : (
            <a href="/#/uso">Precios por modelo</a>
          )}
        </p>
      </section>

      <section class="usage-kpis" aria-label="Coste equivalente por API">
        <Kpi label="Hoy" value={data.totals.today} />
        <Kpi label="7 días" value={data.totals.week} />
        <Kpi label="30 días" value={data.totals.month} />
        <Kpi label="Total" value={data.totals.all} sub={`${tok(allTokens)} tokens · ${data.tokens.calls.toLocaleString('es-ES')} llamadas · ${Math.round(cacheShare * 100)} % de la entrada, leída de caché`} />
      </section>

      <section class="usage-card usage-chart-card">
        <div class="usage-head">
          <h2>Coste por día</h2>
          <div class="seg" role="tablist" aria-label="Periodo">
            {([30, 90, 365] as const).map((r) => (
              <button role="tab" aria-selected={range === r} class={range === r ? 'on' : ''} onClick={() => setRange(r)} key={r}>
                {r === 365 ? '1 año' : `${r} días`}
              </button>
            ))}
          </div>
        </div>
        <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />
        <DailyBars days={data.days} series={series} />
      </section>

      {data.images && (
        <section class="usage-card usage-images">
          <h2>Imágenes con Gemini</h2>
          <p class="meta">
            Esto sí es dinero de verdad: Google cobra cada imagen a tu clave de la API (no tiene nivel gratuito para imágenes). En los últimos {range === 365 ? '365' : range} días,{' '}
            <strong>{data.images.images.toLocaleString('es-ES')} {data.images.images === 1 ? 'imagen' : 'imágenes'}</strong>, unos <strong>{usd.format(data.images.usd)}</strong> según la lista de precios de Google.
          </p>
          <table class="usage-table">
            <thead>
              <tr>
                <th>{data.images.projects ? 'Proyecto' : 'Modelo'}</th>
                <th class="n">Imágenes</th>
                <th class="r">Coste</th>
              </tr>
            </thead>
            <tbody>
              {(data.images.projects ?? Object.entries(data.images.byModel ?? {}).map(([id, v]) => ({ id, name: id, ...v }))).map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td class="n">{r.images.toLocaleString('es-ES')}</td>
                  <td class="r">{usd.format(r.usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <div class="usage-grid">
        <section class="usage-card">
          <h2>Por modelo</h2>
          <table class="usage-table">
            <thead>
              <tr>
                <th>Modelo</th>
                <th>Entrada</th>
                <th>Salida</th>
                <th>Caché</th>
                <th class="r">Coste</th>
              </tr>
            </thead>
            <tbody>
              {data.byModel.map((m) => (
                <tr key={m.model} title={`Escritura de caché: ${tok(m.cacheWrite5m)} (5 min) y ${tok(m.cacheWrite1h)} (1 h) · lectura: ${tok(m.cacheRead)}${m.webSearch ? ` · ${m.webSearch} búsquedas web` : ''} · precio: ${m.basis}`}>
                  <td>
                    <span class="usage-key" style={{ background: modelColor(m.model) }} />
                    {modelName(m.model)}
                  </td>
                  <td class="n">{tok(m.input)}</td>
                  <td class="n">{tok(m.output)}</td>
                  <td class="n">{tok(m.cacheRead + m.cacheWrite5m + m.cacheWrite1h)}</td>
                  <td class="r">{usd.format(m.usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section class="usage-card">
          <h2>Por origen</h2>
          <HBars items={data.bySource.map((s) => ({ label: SOURCE[s.source] ?? s.source, value: s.usd }))} />
        </section>
        {props.root && data.projects ? (
          <section class="usage-card">
            <h2>Por proyecto</h2>
            <HBars items={data.projects.filter((p) => p.totals.all > 0).sort((a, b) => b.totals.all - a.totals.all).map((p) => ({ label: p.name, value: p.totals.all, href: p.id ? `/p/${p.id}/#/usage` : undefined }))} />
          </section>
        ) : (
          <section class="usage-card">
            <h2>Por agente</h2>
            <HBars items={data.byAgent.map((a) => ({ label: PEOPLE.get(a.agent)?.name ?? a.agent, value: a.usd }))} max={8} />
          </section>
        )}
      </div>

      {!props.root && !!data.topTickets.length && (
        <section class="usage-card">
          <h2>Los tickets que más han gastado</h2>
          <ol class="usage-tickets">
            {data.topTickets.map((t) => (
              <li key={t.ticketId}>
                <a href={`#/usage/t/${t.ticketId}`}>
                  <span class="id">#{t.ticketId}</span>
                  <span class="t">{t.title || 'Ticket archivado'}</span>
                  <span class="meta">{tok(t.tokens)} tokens</span>
                  <b>{usd.format(t.usd)}</b>
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}

      {data.estimated > 0 && (
        <p class="meta">
          {data.estimated === 1 ? 'Una llamada se cortó' : `${data.estimated} llamadas se cortaron`} antes de que Claude Code diera su coste: van con el precio de referencia de su modelo.
        </p>
      )}
      {editing && data.prices && <PriceEditor prices={data.prices} models={data.byModel.map((m) => m.model)} close={() => setEditing(false)} saved={() => (setEditing(false), load())} />}
    </div>
  );
}

function modelSeries(data: UsageData) {
  const models = data.byModel.map((m) => m.model);
  return models.map((m) => ({ key: m, label: modelName(m), color: modelColor(m), value: (d: UsageData['days'][number]) => d.byModel[m] ?? 0 }));
}

function Kpi(props: { label: string; value: number; sub?: string }) {
  return (
    <div class="usage-kpi">
      <span class="lab">{props.label}</span>
      <b>{usd.format(props.value)}</b>
      {props.sub && <span class="meta">{props.sub}</span>}
    </div>
  );
}

function Legend(props: { items: { label: string; color: string }[] }) {
  if (props.items.length < 2) return null;
  return (
    <div class="usage-legend">
      {props.items.map((i) => (
        <span key={i.label}>
          <i style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

type Series = { key: string; label: string; color: string; value: (d: UsageData['days'][number]) => number };

/** Each day a stacked bar, by model (or by project at the root); hover for the day's figures. */
function DailyBars(props: { days: UsageData['days']; series: Series[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1000;
  const H = 240;
  const top = 12;
  const bottom = 26;
  const left = 56;
  const days = props.days;
  const max = useMemo(() => Math.max(0.01, ...days.map((d) => d.usd)), [days]);
  const nice = niceMax(max);
  const plotW = W - left - 8;
  const slot = plotW / Math.max(1, days.length);
  const barW = Math.max(2, Math.min(28, slot - 2));
  const y = (v: number) => top + (H - top - bottom) * (1 - v / nice);
  const ticks = [0, nice / 2, nice];
  const every = Math.ceil(days.length / 8);
  const h = hover != null ? days[hover] : null;
  return (
    <div class="usage-bars">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Coste equivalente por API de cada día" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line class="grid" x1={left} x2={W - 8} y1={y(t)} y2={y(t)} />
            <text class="ax" x={left - 8} y={y(t) + 4} text-anchor="end">
              {usdShort(t)}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = left + i * slot + (slot - barW) / 2;
          let acc = 0;
          const segs = props.series.map((s) => {
            const v = s.value(d);
            const y0 = y(acc);
            acc += v;
            return { s, v, y0, y1: y(acc) };
          }).filter((g) => g.v > 0);
          return (
            <g key={d.date} onMouseEnter={() => setHover(i)}>
              <rect class="hit" x={left + i * slot} y={top} width={slot} height={H - top - bottom} />
              {segs.map((g, k) => {
                const hgt = Math.max(0, g.y0 - g.y1 - (k < segs.length - 1 ? 2 : 0));
                return <rect key={g.s.key} x={x} y={g.y1 + (k < segs.length - 1 ? 0 : 0)} width={barW} height={hgt} rx={k === segs.length - 1 ? Math.min(4, barW / 2) : 0} style={{ fill: g.s.color, opacity: hover == null || hover === i ? 1 : 0.45 }} />;
              })}
              {(i % every === 0 || i === days.length - 1) && (
                <text class="ax" x={left + i * slot + slot / 2} y={H - 8} text-anchor="middle">
                  {i === days.length - 1 ? 'hoy' : dayLabel(d.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {h && (
        <div class="usage-tip" style={{ left: `${((left + hover! * slot + slot / 2) / W) * 100}%` }} role="status">
          <b>{new Date(`${h.date}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^./, (c) => c.toUpperCase())}</b>
          {props.series
            .map((s) => ({ s, v: s.value(h) }))
            .filter((x) => x.v > 0)
            .map((x) => (
              <span key={x.s.key}>
                <i style={{ background: x.s.color }} />
                {x.s.label}
                <em>{usd.format(x.v)}</em>
              </span>
            ))}
          <span class="sum">
            Total<em>{usd.format(h.usd)}</em>
          </span>
          <span class="meta">{tok(h.tokens)} tokens</span>
        </div>
      )}
    </div>
  );
}

const niceMax = (v: number) => {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v) ?? v;
};

function HBars(props: { items: { label: string; value: number; href?: string }[]; max?: number }) {
  const n = props.max ?? 8;
  const items = props.items.length > n ? [...props.items.slice(0, n - 1), { label: 'Otros', value: props.items.slice(n - 1).reduce((a, b) => a + b.value, 0) }] : props.items;
  const top = Math.max(0.01, ...items.map((i) => i.value));
  if (!items.length) return <p class="meta">Nada todavía.</p>;
  return (
    <ul class="usage-hbars">
      {items.map((i) => (
        <li key={i.label}>
          <span class="l">{(i as { href?: string }).href ? <a href={(i as { href?: string }).href}>{i.label}</a> : i.label}</span>
          <span class="b">
            <i style={{ width: `${Math.max(1, (i.value / top) * 100)}%` }} />
          </span>
          <span class="v">{usd.format(i.value)}</span>
        </li>
      ))}
    </ul>
  );
}

const PRICE_FIELDS: [keyof Price, string][] = [
  ['input', 'Entrada'],
  ['output', 'Salida'],
  ['cacheWrite5m', 'Caché 5 min'],
  ['cacheWrite1h', 'Caché 1 h'],
  ['cacheRead', 'Lectura caché'],
];

/** Prices per model, in dollars per million tokens, for all of Foreman. Empty: Claude Code's list price. */
function PriceEditor(props: { prices: Prices; models: string[]; close: () => void; saved: () => void }) {
  const all = [...new Set([...props.models, ...Object.keys(props.prices.models)])];
  const [rows, setRows] = useState<Record<string, Record<string, string> | null>>(() =>
    Object.fromEntries(all.map((m) => [m, props.prices.models[m] ? Object.fromEntries(PRICE_FIELDS.map(([k]) => [k, String(props.prices.models[m][k])])) : null])),
  );
  const [extra, setExtra] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const models: Record<string, Price> = {};
      for (const [m, r] of Object.entries(rows)) {
        if (!r) continue;
        const p = Object.fromEntries(PRICE_FIELDS.map(([k]) => [k, Number(String(r[k] ?? '').replace(',', '.'))])) as Price;
        if (PRICE_FIELDS.some(([k]) => !Number.isFinite(p[k]) || String(r[k] ?? '').trim() === '')) throw new Error(`${modelName(m)}: rellena los cinco precios, o vuelve al de Claude Code`);
        models[m] = p;
      }
      const res = await fetch('/api/prices', { method: 'POST', headers: { 'content-type': 'application/json', 'x-foreman': '1' }, body: JSON.stringify({ models }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? res.statusText);
      props.saved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SidePanel title="Precios por modelo" close={props.close} config>
      <p class="meta">
        En dólares por millón de tokens. Valen para todos los proyectos y para todo el historial: cambiarlos recalcula lo anterior. Sin precio, Foreman usa el de lista que calcula Claude Code en cada llamada, que ya tiene en cuenta los tramos de contexto largo y el modo rápido; con precio, se multiplica tal cual.
      </p>
      <div class="price-list">
        {Object.entries(rows).map(([m, r]) => (
          <div class="price-row" key={m}>
            <div class="price-name">
              <span class="usage-key" style={{ background: modelColor(m) }} />
              <b>{modelName(m)}</b>
              <code>{m}</code>
              {r ? (
                <button class="link" onClick={() => setRows({ ...rows, [m]: null })}>
                  Usar el de Claude Code
                </button>
              ) : (
                <button class="link" onClick={() => setRows({ ...rows, [m]: Object.fromEntries(PRICE_FIELDS.map(([k]) => [k, ''])) })}>
                  Poner un precio
                </button>
              )}
            </div>
            {r ? (
              <div class="price-fields">
                {PRICE_FIELDS.map(([k, label]) => (
                  <label key={k}>
                    <span>{label}</span>
                    <input inputMode="decimal" value={r[k] ?? ''} onInput={(e) => setRows({ ...rows, [m]: { ...r, [k]: e.currentTarget.value } })} aria-label={`${modelName(m)}: ${label}`} />
                  </label>
                ))}
              </div>
            ) : (
              <p class="meta">Precio de Claude Code.</p>
            )}
          </div>
        ))}
      </div>
      <div class="price-add">
        <input placeholder="Otro modelo (su id, p. ej. claude-opus-5)" value={extra} onInput={(e) => setExtra(e.currentTarget.value.trim())} />
        <button disabled={!extra || extra in rows} onClick={() => (setRows({ ...rows, [extra]: Object.fromEntries(PRICE_FIELDS.map(([k]) => [k, ''])) }), setExtra(''))}>
          Añadir
        </button>
      </div>
      {error && <p class="error">{error}</p>}
      <div class="actions">
        <button onClick={props.close}>Cancelar</button>
        <button class="primary" disabled={busy} onClick={save}>
          Guardar
        </button>
      </div>
    </SidePanel>
  );
}
