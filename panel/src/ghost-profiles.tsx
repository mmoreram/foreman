import { useState } from 'preact/hooks';
import { api, SidePanel } from './shared.tsx';

/**
 * The project's ghost profiles (specs/fantasmas.md, *Perfiles y limitaciones*): its audience,
 * defined once, in the Fantasmas sidebar above the studies. Each opens its editor in the config
 * side panel; studies are made from the accepted ones (NewStudy, ghosts.tsx).
 */

export type LimitationId = string;
export type Limitation = { id: LimitationId; name: string; effect: string; where: 'navegador' | 'texto' };
type Goal = { goal: string; success: string };
type Persona = { name: string; age: number; bio: string; quirk: string };
export type Profile = {
  id: number;
  name: string;
  description: string;
  limitations: LimitationId[];
  limits: string;
  device: 'mobile' | 'desktop';
  network: 'normal' | 'slow';
  patience: number;
  language: string;
  model: 'haiku' | 'sonnet' | 'opus';
  goals: Goal[];
  people: Persona[];
  proposed: boolean;
};
export type ProfilesPayload = { profiles: Profile[]; limitations: Limitation[]; proposing: boolean; proposeError: string | null; peopleCleared?: boolean };

/** What would empty its pool of people (src/ghost-profiles.ts, IDENTITY_FIELDS). */
const IDENTITY: (keyof Profile)[] = ['description', 'limitations', 'limits', 'language'];

/** The sidebar section: the profiles, how to add one, and what to do with none. */
export function ProfilesSection(props: { data: ProfilesPayload | null; lastStudy: { id: number } | null; changed: (d: ProfilesPayload) => void; open: (id: number | 'new') => void }) {
  const { data } = props;
  const [adding, setAdding] = useState<'menu' | 'phrase' | null>(null);
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const call = async (label: string, path: string, body: unknown = {}) => {
    setBusy(label);
    setError('');
    try {
      props.changed(await api<ProfilesPayload>(path, body));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy('');
    }
  };
  if (!data) return null;
  const accepted = data.profiles.filter((p) => !p.proposed);
  return (
    <section class="ghost-profiles" aria-labelledby="ghost-profiles-title">
      <div class="ghost-profiles-head">
        <h2 id="ghost-profiles-title">Perfiles</h2>
        <button class="link" onClick={() => setAdding(adding ? null : 'menu')} aria-expanded={!!adding} aria-label="Añadir un perfil" title="Añadir un perfil">
          +
        </button>
      </div>
      {adding === 'menu' && (
        <div class="ghost-profiles-add">
          <button class="link" onClick={() => (setAdding(null), props.open('new'))}>
            Vacío
          </button>
          <button class="link" onClick={() => setAdding('phrase')}>
            A partir de una frase
          </button>
        </div>
      )}
      {adding === 'phrase' && (
        <form
          class="ghost-profiles-phrase"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!phrase.trim()) return;
            if (await call('frase', '/api/ghosts/profiles', { fromText: phrase })) (setPhrase(''), setAdding(null));
          }}
        >
          <input value={phrase} autoFocus placeholder="Una abuela que pide la compra desde el móvil" onInput={(e) => setPhrase(e.currentTarget.value)} aria-label="Describe el perfil" />
          <button class="primary" disabled={!phrase.trim() || !!busy}>
            {busy === 'frase' ? 'Escribiendo…' : 'Crear'}
          </button>
        </form>
      )}
      {data.proposing && (
        <p class="meta ghost-profiles-working">
          <span class="ghost-pulse" /> Opus está leyendo el proyecto para proponer los perfiles…
        </p>
      )}
      {data.proposeError && !data.proposing && <p class="error">{data.proposeError}</p>}
      {error && <p class="error">{error}</p>}
      {!data.profiles.length && !data.proposing && (
        <div class="ghost-profiles-empty">
          <p class="meta">Quién usa el producto: cada tanda elige de aquí sus fantasmas.</p>
          <button onClick={() => call('proponer', '/api/ghosts/profiles/propose')} disabled={!!busy}>
            Proponer perfiles
          </button>
          {props.lastStudy && (
            <button class="link" onClick={() => call('copiar', `/api/ghosts/profiles/from-study/${props.lastStudy!.id}`)} disabled={!!busy}>
              Copiar los de la tanda #{props.lastStudy.id}
            </button>
          )}
        </div>
      )}
      <ul>
        {data.profiles.map((p) => (
          <li key={p.id} class={p.proposed ? 'is-proposed' : ''}>
            <button class="ghost-profile-row" onClick={() => props.open(p.id)}>
              <span class="ghost-profile-name">{p.name}</span>
              {(p.proposed || browserTags(p, data.limitations).length > 0) && (
                <span class="ghost-profile-tags meta">{[...(p.proposed ? ['propuesto'] : []), ...browserTags(p, data.limitations)].join(' · ')}</span>
              )}
            </button>
            {p.proposed && (
              <span class="ghost-profile-decide">
                <button class="link" onClick={() => call('aceptar', `/api/ghosts/profiles/${p.id}/accept`)} disabled={!!busy}>
                  Aceptar
                </button>
                <button class="link danger" onClick={() => call('descartar', `/api/ghosts/profiles/${p.id}/remove`)} disabled={!!busy}>
                  Descartar
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {!!data.profiles.length && !accepted.length && <p class="meta">Acepta al menos uno para crear una tanda.</p>}
    </section>
  );
}

/** «móvil viejo» already says «móvil» and «red lenta»: those two aren't repeated. */
function browserTags(p: Profile, all: Limitation[]): string[] {
  const old = p.limitations.includes('movil-viejo');
  return all.filter((l) => l.where === 'navegador' && p.limitations.includes(l.id) && !(old && (l.id === 'movil' || l.id === 'red-lenta'))).map((l) => l.name.toLowerCase());
}

const BLANK: Omit<Profile, 'id'> = { name: '', description: '', limitations: [], limits: '', device: 'desktop', network: 'normal', patience: 30, language: 'es-ES', model: 'haiku', goals: [{ goal: '', success: '' }], people: [], proposed: false };

/** A profile's editor, in the config side panel. */
export function ProfileEditor(props: { profile: Profile | null; limitations: Limitation[]; close: () => void; saved: (d: ProfilesPayload) => void }) {
  const start = props.profile ?? { ...BLANK, id: 0 };
  const [p, setP] = useState<Profile>({ ...start, goals: start.goals.length ? start.goals : [{ goal: '', success: '' }] });
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Profile>) => setP({ ...p, ...patch });
  const has = (id: string) => p.limitations.includes(id);
  const old = has('movil-viejo');
  const toggle = (id: string, on: boolean) => {
    let next = on ? [...p.limitations, id] : p.limitations.filter((x) => x !== id);
    if (id === 'movil-viejo' && on) next = [...new Set([...next, 'movil', 'red-lenta'])];
    set({ limitations: next, ...(id === 'poca-paciencia' && on ? { patience: Math.min(p.patience, 12) } : {}) });
  };
  const identityChanged = !!props.profile && IDENTITY.some((k) => JSON.stringify(p[k]) !== JSON.stringify(props.profile![k]));
  const loses = identityChanged && (props.profile?.people.length ?? 0) > 0;
  const save = async () => {
    setBusy(true);
    setError('');
    const { id: _, people, proposed: __, ...fields } = p;
    const body = { ...fields, goals: p.goals.filter((g) => g.goal.trim()), ...(removed ? { people } : {}) };
    try {
      props.saved(await api<ProfilesPayload>(props.profile ? `/api/ghosts/profiles/${props.profile.id}/update` : '/api/ghosts/profiles', body));
      props.close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!props.profile || !confirm(`¿Borrar el perfil «${props.profile.name}»? Las tandas que lo usaron no cambian.`)) return;
    try {
      props.saved(await api<ProfilesPayload>(`/api/ghosts/profiles/${props.profile.id}/remove`, {}));
      props.close();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const group = (where: Limitation['where'], title: string) => (
    <fieldset class="ghost-limits">
      <legend>{title}</legend>
      {props.limitations
        .filter((l) => l.where === where)
        .map((l) => {
          const locked = old && (l.id === 'movil' || l.id === 'red-lenta');
          return (
            <label class="check" key={l.id}>
              <input type="checkbox" checked={has(l.id)} disabled={locked} onChange={(e) => toggle(l.id, e.currentTarget.checked)} />
              <span>
                {l.name}
                <span class="meta">{locked ? 'Va con «Móvil viejo».' : l.effect}</span>
              </span>
            </label>
          );
        })}
    </fieldset>
  );
  return (
    <SidePanel title={props.profile ? props.profile.name : 'Nuevo perfil'} close={props.close} config>
      <div class="ghost-form ghost-profile-form">
        <label>
          Nombre
          <input value={p.name} autoFocus={!props.profile} placeholder="Abuela que se apaña con el móvil" onInput={(e) => set({ name: e.currentTarget.value })} />
        </label>
        <label>
          Quién es
          <textarea rows={5} value={p.description} placeholder="Su vida, por qué llega al producto, qué sabe y qué no, cómo se comporta (lee o escanea, insiste o abandona, de qué desconfía)." onInput={(e) => set({ description: e.currentTarget.value })} />
        </label>
        {group('navegador', 'Limitaciones que el navegador hace reales')}
        {group('texto', 'Limitaciones que solo van en lo que se le cuenta')}
        <label>
          Otras limitaciones <span class="meta">(opcional)</span>
          <textarea rows={2} value={p.limits} placeholder="Por ejemplo: no distingue el rojo del verde; usa el móvil con una mano" onInput={(e) => set({ limits: e.currentTarget.value })} />
        </label>
        <fieldset>
          <legend>Objetivos habituales</legend>
          <p class="meta">Se usan cuando la tanda no dice qué probar.</p>
          {p.goals.map((g, i) => (
            <div class="ghost-goal-edit" key={i}>
              <input value={g.goal} placeholder="Lo que quiere hacer" aria-label="Lo que quiere hacer" onInput={(e) => set({ goals: p.goals.map((x, k) => (k === i ? { ...x, goal: e.currentTarget.value } : x)) })} />
              <input value={g.success} placeholder="Cómo se ve que lo logra" aria-label="Cómo se ve que lo logra" onInput={(e) => set({ goals: p.goals.map((x, k) => (k === i ? { ...x, success: e.currentTarget.value } : x)) })} />
              <button class="link" onClick={() => set({ goals: p.goals.filter((_, k) => k !== i) })} disabled={p.goals.length === 1} aria-label="Quitar el objetivo">
                ×
              </button>
            </div>
          ))}
          {p.goals.length < 5 && (
            <button class="link" onClick={() => set({ goals: [...p.goals, { goal: '', success: '' }] })}>
              + Otro objetivo
            </button>
          )}
        </fieldset>
        <div class="ghost-type-grid">
          <label>
            Paciencia (acciones)
            <input
              type="number"
              min={5}
              max={80}
              value={p.patience}
              onInput={(e) => {
                const patience = Number(e.currentTarget.value) || 30;
                set({ patience, ...(patience > 12 ? { limitations: p.limitations.filter((x) => x !== 'poca-paciencia') } : {}) });
              }}
            />
          </label>
          <label>
            Idioma
            <input value={p.language} onInput={(e) => set({ language: e.currentTarget.value })} />
          </label>
          <label>
            Modelo
            <select value={p.model} onChange={(e) => set({ model: e.currentTarget.value as Profile['model'] })}>
              <option value="haiku">Haiku</option>
              <option value="sonnet">Sonnet</option>
              <option value="opus">Opus</option>
            </select>
          </label>
        </div>
        {props.profile && (
          <fieldset>
            <legend>Sus personas</legend>
            {p.people.length ? (
              <ul class="ghost-profile-people">
                {p.people.map((x, i) => (
                  <li key={`${x.name}-${i}`}>
                    <span>
                      <strong>{x.name}</strong>, {x.age} años. <span class="meta">{x.bio}</span>
                    </span>
                    <button class="link danger" onClick={() => (set({ people: p.people.filter((_, k) => k !== i) }), setRemoved(true))} aria-label={`Quitar a ${x.name}`}>
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p class="meta">Aún ninguna: se crean la primera vez que una tanda las necesita, y las siguientes tandas sacan de aquí al azar.</p>
            )}
          </fieldset>
        )}
        {loses && <p class="ghost-callout wait">Has cambiado quién es: se crearán personas nuevas. Las tandas hechas no cambian.</p>}
        {error && <p class="error">{error}</p>}
        <div class="actions">
          <button class="primary" onClick={save} disabled={busy || !p.name.trim()}>
            {props.profile ? 'Guardar' : 'Crear el perfil'}
          </button>
          {props.profile && (
            <button class="link danger" onClick={remove}>
              Borrar perfil
            </button>
          )}
        </div>
      </div>
    </SidePanel>
  );
}
