import type { ComponentChildren, VNode } from 'preact';
import { useState } from 'preact/hooks';

/**
 * Small Markdown renderer for what agents write: headings, lists, tables, code, quotes,
 * bold, italic, inline code, links, and images and videos of the project («![…](ruta)», served by
 * /api/media). It builds VNodes, never HTML strings, so text from
 * agents can't inject markup.
 */
export function Markdown({ text, link }: { text: string; link?: (href: string) => string | null }) {
  // Rendering is synchronous, so the resolver only lives for this call.
  localLink = link ?? null;
  try {
    return <div class="md">{blocks(text.replace(/\r\n?/g, '\n').split('\n'))}</div>;
  } finally {
    localLink = null;
  }
}

/** Turns a link the page understands (another spec, say) into a panel address. */
let localLink: ((href: string) => string | null) | null = null;

const isFence = (l: string) => /^\s*(```|~~~)/.test(l);
const heading = (l: string) => l.match(/^(#{1,6})\s+(.*)$/);
const bullet = (l: string) => l.match(/^(\s*)[-*+]\s+(.*)$/);
const numbered = (l: string) => l.match(/^(\s*)\d+[.)]\s+(.*)$/);
const isRule = (l: string) => /^\s*([-*_])(\s*\1){2,}\s*$/.test(l);
const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function blocks(lines: string[]): VNode[] {
  const out: VNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (isFence(line)) {
      const fence = line.trim().slice(0, 3);
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i++]);
      i++;
      out.push(<pre class="md-code"><code>{code.join('\n')}</code></pre>);
      continue;
    }
    const h = heading(line);
    if (h) {
      const Tag = `h${Math.min(6, h[1].length + 2)}` as 'h3';
      out.push(<Tag>{inline(h[2])}</Tag>);
      i++;
      continue;
    }
    if (isRule(line)) {
      out.push(<hr />);
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(
        <div class="md-table">
          <table>
            <thead><tr>{head.map((c) => <th>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr>{head.map((_, k) => <td>{inline(r[k] ?? '')}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(<blockquote>{blocks(quoted)}</blockquote>);
      continue;
    }
    if (bullet(line) || numbered(line)) {
      const ordered = !bullet(line);
      // Levels are measured from the list's first line, whatever its indent: a nested list that
      // still starts indented once its parent's indent is taken off is a list too. (Measuring from
      // column 0 refused its first item and never moved on: the panel hung on such a message.)
      const base = (ordered ? numbered(line) : bullet(line))![1].length;
      const indentOf = (l: string) => l.match(/^\s*/)![0].length;
      const items: string[][] = [];
      while (i < lines.length) {
        const m = ordered ? numbered(lines[i]) : bullet(lines[i]);
        if (m && m[1].length <= base + 1) items.push([m[2]]);
        else if (items.length && lines[i].trim() && indentOf(lines[i]) > base) items[items.length - 1].push(lines[i].slice(Math.min(indentOf(lines[i]), base + 2)));
        // A blank line inside an item, when what follows still belongs to it.
        else if (items.length && !lines[i].trim() && i + 1 < lines.length && lines[i + 1].trim() && indentOf(lines[i + 1]) > base + 1) items[items.length - 1].push('');
        else break;
        i++;
      }
      const lis = items.map((item) => <li>{item.length === 1 ? inline(item[0]) : [inline(item[0]), ...blocks(item.slice(1))]}</li>);
      out.push(ordered ? <ol>{lis}</ol> : <ul>{lis}</ul>);
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !isFence(lines[i]) &&
      !heading(lines[i]) &&
      !bullet(lines[i]) &&
      !numbered(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    )
      para.push(lines[i++]);
    // Whatever no rule took still moves on, as text: a line must never be read twice.
    if (!para.length) para.push(lines[i++]);
    out.push(<p>{para.flatMap((l, k) => (k ? [<br />, ...inline(l)] : inline(l)))}</p>);
  }
  return out;
}

const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/** Only web and mail links. Repo paths (docs/x.md) mean nothing in the panel, so they stay as text. */
function safeHref(url: string): string | null {
  return /^(https?:|mailto:)/i.test(url) ? url : null;
}

// «![alt](path)», and the HTML agents sometimes write instead (<video src="…">, <img src="…" alt="…">):
// of the tag only its src (and alt) are taken, and it goes through the same checks. HTML itself is never rendered.
const MEDIA = /!\[([^\]]*)\]\(([^)\s]+)\)|<(?:video|img|source)\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>(?:\s*<\/video>)?/gi;
const altOf = (tag: string) => tag.match(/\b(?:alt|title)=["']([^"']*)["']/i)?.[1] ?? '';
const VIDEO = /\.(mp4|m4v|mov|webm)$/i;
const MEDIA_FILE = /\.(png|jpe?g|gif|webp|mp4|m4v|mov|webm)$/i;
/** The project's base in the panel (/p/<id>), where /api/media lives; none at the root. */
const projectBase = () => location.pathname.match(/^\/p\/[a-z0-9-]+(?=\/|$)/)?.[0] ?? null;

/**
 * An image or a video of the project, inside the text. A web address isn't loaded (it would tell
 * a site who reads it): it stays a link. If the file can't be shown, its path says so.
 */
function Media(props: { alt: string; src: string }) {
  const [failed, setFailed] = useState(false);
  const base = projectBase();
  if (/^https?:/i.test(props.src))
    return (
      <a href={props.src} target="_blank" rel="noopener noreferrer">
        {props.alt || props.src}
      </a>
    );
  if (!base || failed) return <span class="md-path" title={failed ? 'No se puede enseñar: no existe, no es una imagen o un vídeo, o está fuera del proyecto' : props.src}>{props.alt ? `${props.alt} (${props.src})` : props.src}</span>;
  const src = `${base}/api/media?path=${encodeURIComponent(props.src)}`;
  return VIDEO.test(props.src) ? (
    <video class="md-video" src={src} controls playsInline preload="metadata" title={props.alt || props.src} onError={() => setFailed(true)} />
  ) : (
    <a class="md-img" href={src} target="_blank" rel="noopener" title={props.alt || props.src}>
      <img src={src} alt={props.alt} loading="lazy" onError={() => setFailed(true)} />
    </a>
  );
}

function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(MEDIA)) {
    if (m.index! > last) out.push(...inlineText(text.slice(last, m.index)));
    out.push(m[2] !== undefined ? <Media alt={m[1]} src={m[2]} /> : <Media alt={altOf(m[0])} src={m[3]} />);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(...inlineText(text.slice(last)));
  return out;
}

function inlineText(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(...refs(text.slice(last, m.index)));
    last = m.index! + m[0].length;
    if (m[2] !== undefined) out.push(<code>{m[2]}</code>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<strong>{inline(m[3] ?? m[4])}</strong>);
    else if (m[5] !== undefined || m[6] !== undefined) out.push(<em>{inline(m[5] ?? m[6])}</em>);
    else if (m[7] !== undefined) {
      // An address of the panel itself (#/chat/c/3): it only moves within the panel, in this tab.
      const local = /^#\/[\w/-]+$/.test(m[8]) ? m[8] : localLink?.(m[8]);
      // A link to an image or a video of the project opens it (in another tab), checked by /api/media.
      const media = !local && !safeHref(m[8]) && MEDIA_FILE.test(m[8]) && projectBase() ? `${projectBase()}/api/media?path=${encodeURIComponent(m[8])}` : null;
      const href = local ? null : (media ?? safeHref(m[8]));
      out.push(
        local ? (
          <a href={local}>{inline(m[7])}</a>
        ) : href ? (
          <a href={href} target="_blank" rel="noopener noreferrer">{inline(m[7])}</a>
        ) : (
          <span class="md-path" title={m[8]}>{inline(m[7])}</span>
        ),
      );
    } else if (m[9] !== undefined) out.push(<a href={m[9]} target="_blank" rel="noopener noreferrer">{m[9]}</a>);
  }
  if (last < text.length) out.push(...refs(text.slice(last)));
  return out;
}

/** «#12» in what agents write: a ticket, shown in the same colour as everywhere else. */
function refs(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(/(?<![\w&#/])#\d+\b/g)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(<span class="ref">{m[0]}</span>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
