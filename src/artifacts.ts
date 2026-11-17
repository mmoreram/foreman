import { BusError } from './bus.ts';

/**
 * The project's artifacts (specs/artifacts.md): pages an agent published (a claude.ai artifact,
 * mostly) that belong to the project. Agents add them with a description and take them out when
 * they stop applying; the panel lists them in the side bar and opens them in a new tab (claude.ai
 * forbids being framed). Kept in the project's settings, like the top bar's buttons.
 */

export type Artifact = {
  /** Lowercase, digits and «-»: how agents and the panel refer to it. */
  id: string;
  url: string;
  title: string;
  /** What it is and what it's for: shown under the title and on hover. */
  description: string;
  by: string;
  at: string;
  updatedAt: string;
};

export const ARTIFACT_LIMITS = { artifacts: 60, title: 80, description: 400, url: 2000 };

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A readable id from the title, made unique against the ids already taken. */
export function artifactId(title: string, taken: string[]): string {
  const base =
    title
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'artifact';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export function checkUrl(raw: unknown): string {
  const url = text(raw);
  if (!url) throw new BusError('falta «url», la dirección del artifact');
  if (url.length > ARTIFACT_LIMITS.url) throw new BusError(`«url» como mucho ${ARTIFACT_LIMITS.url} caracteres`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BusError(`«url» no es una dirección: ${url}`);
  }
  if (u.protocol !== 'https:') throw new BusError('«url» tiene que ser https (la dirección pública del artifact, p. ej. https://claude.ai/artifact/…)');
  return u.toString();
}

/**
 * Adds one, or changes the one with the same url (or id): an agent that republishes it keeps a
 * single entry. Returns the new list and the entry.
 */
export function upsertArtifact(list: Artifact[], raw: Record<string, unknown>, by: string, now = new Date().toISOString()): { list: Artifact[]; artifact: Artifact; added: boolean } {
  const url = raw.url === undefined && raw.id ? null : checkUrl(raw.url);
  const i = list.findIndex((x) => (url && x.url === url) || (raw.id && x.id === text(raw.id)));
  const old = i < 0 ? null : list[i];
  if (!old && !url) throw new BusError(`no hay ningún artifact «${text(raw.id)}»`);
  const title = raw.title === undefined ? (old?.title ?? '') : text(raw.title);
  if (!title) throw new BusError('falta «title», un nombre corto para la lista');
  if (title.length > ARTIFACT_LIMITS.title) throw new BusError(`«title» como mucho ${ARTIFACT_LIMITS.title} caracteres: sale en la barra lateral`);
  const description = raw.description === undefined ? (old?.description ?? '') : text(raw.description);
  if (!description) throw new BusError('falta «description»: qué es y para qué sirve, en una o dos frases');
  if (description.length > ARTIFACT_LIMITS.description) throw new BusError(`«description» como mucho ${ARTIFACT_LIMITS.description} caracteres`);
  if (!old && list.length >= ARTIFACT_LIMITS.artifacts) throw new BusError(`como mucho ${ARTIFACT_LIMITS.artifacts} artifacts: quita los que ya no valgan con remove_artifact`);
  const artifact: Artifact = old
    ? { ...old, url: url ?? old.url, title, description, updatedAt: now }
    : { id: artifactId(title, list.map((x) => x.id)), url: url!, title, description, by, at: now, updatedAt: now };
  const next = [...list];
  if (old) next[i] = artifact;
  else next.unshift(artifact);
  return { list: next, artifact, added: !old };
}

/** Finds one by its id or its url. */
export function findArtifact(list: Artifact[], key: string): Artifact {
  const k = key.trim();
  let url: string | null = null;
  try {
    url = new URL(k).toString();
  } catch {}
  const a = list.find((x) => x.id === k || x.url === k || (url && x.url === url));
  if (!a) throw new BusError(`no hay ningún artifact «${k}»: mira list_artifacts`);
  return a;
}

export const artifactLine = (a: Artifact) => `«${a.id}» ${a.title} — ${a.url}\n  ${a.description}\n  (de ${a.by}, ${a.updatedAt.slice(0, 10)})`;
