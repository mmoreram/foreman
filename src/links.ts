import { BusError } from './bus.ts';
import { artifactId } from './artifacts.ts';

/**
 * Links on the panel's top bar (specs/enlaces.md): a title, the colour of the button's border and
 * where it goes, opened in a new tab. The Chat (or any planner) puts them and takes them off when
 * the person asks; the person changes them in Configuración → Enlaces. Unlike the Comandos they
 * run nothing, so they need no approval. Kept in the project's settings, like the buttons.
 */

export type BarLink = {
  /** Lowercase, digits and «-». */
  id: string;
  label: string;
  url: string;
  /** The border's colour, #rrggbb; null: the panel's line colour. */
  color: string | null;
  /** Its image (a logo, an icon), the file's name in the project's links folder; null: none. */
  image?: string | null;
  /** Shows only the image; the title stays as its tooltip. */
  imageOnly?: boolean;
  by: string;
  at: string;
};

export const LINK_LIMITS = { links: 8, label: 24, url: 2000, imageBytes: 512 * 1024 };

/** The images a link takes (no SVG: it can carry scripts), by their first bytes. */
export function linkImageType(b: Buffer): { type: string; ext: string } | null {
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return { type: 'image/png', ext: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (b.toString('latin1', 0, 4) === 'GIF8') return { type: 'image/gif', ext: 'gif' };
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  return null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function checkLinkUrl(raw: unknown): string {
  const url = text(raw);
  if (!url) throw new BusError('falta «url», adónde lleva');
  if (url.length > LINK_LIMITS.url) throw new BusError(`«url» como mucho ${LINK_LIMITS.url} caracteres`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BusError(`«url» no es una dirección completa (con https://): ${url}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new BusError('«url» tiene que ser http o https');
  return u.toString();
}

function checkColor(raw: unknown): string | null {
  const c = text(raw);
  if (!c) return null;
  if (!/^#[0-9a-f]{6}$/i.test(c)) throw new BusError(`«color» como #rrggbb (por ejemplo #3987e5): ${c}`);
  return c.toLowerCase();
}

/** Adds one, or changes the one with that id (only what's passed). */
export function upsertLink(list: BarLink[], raw: Record<string, unknown>, by: string, now = new Date().toISOString()): { list: BarLink[]; link: BarLink; added: boolean } {
  const id = text(raw.id);
  const i = id ? list.findIndex((x) => x.id === id) : -1;
  if (id && i < 0 && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new BusError('«id» en minúsculas, cifras y «-»');
  const old = i < 0 ? null : list[i];
  const label = raw.label === undefined ? (old?.label ?? '') : text(raw.label);
  if (!label) throw new BusError('falta «label», lo que pone el botón');
  if (label.length > LINK_LIMITS.label) throw new BusError(`«label» como mucho ${LINK_LIMITS.label} caracteres: es un botón de la barra`);
  const url = raw.url === undefined && old ? old.url : checkLinkUrl(raw.url);
  const color = raw.color === undefined ? (old?.color ?? null) : checkColor(raw.color);
  const imageOnly = raw.imageOnly === undefined ? (old?.imageOnly ?? false) : raw.imageOnly === true || raw.imageOnly === 'true';
  if (!old && list.length >= LINK_LIMITS.links) throw new BusError(`como mucho ${LINK_LIMITS.links} enlaces: quita alguno antes`);
  const link: BarLink = old ? { ...old, label, url, color, imageOnly } : { id: id || artifactId(label, list.map((x) => x.id)), label, url, color, image: null, imageOnly, by, at: now };
  const next = [...list];
  if (old) next[i] = link;
  else next.push(link);
  return { list: next, link, added: !old };
}

export const linkLine = (l: BarLink) => `«${l.id}» ${l.label} → ${l.url}${l.color ? ` · borde ${l.color}` : ''}${l.image ? ` · con imagen${l.imageOnly ? ' (solo la imagen)' : ''}` : ''} (de ${l.by})`;
