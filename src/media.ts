import { closeSync, createReadStream, openSync, readSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { BusError } from './bus.ts';
import type { Config } from './config.ts';
import { secretsRoot } from './machines.ts';

/**
 * Images and videos of the project, shown inside what agents write (Markdown «![…](path)» in the
 * Chat, the advisors and tickets): which files may be shown, and serving them so a video can seek.
 * Only inside the project, never in .git, Foreman's data folder or the secrets; only images and
 * videos, recognised by their first bytes (never SVG or HTML, which can carry code).
 */

export const MEDIA_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.m4v', '.mov', '.webm'];

/** What a file is from its first bytes: an image or video type the panel shows, or null. */
export function sniffMedia(head: Buffer): string | null {
  if (head.length >= 8 && head.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 4 && head.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return head.toString('latin1', 8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  return null;
}

/** A file's first bytes. */
function head(file: string, n = 16): Buffer {
  const buf = Buffer.alloc(n);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buf, 0, n, 0);
  } finally {
    closeSync(fd);
  }
  return buf;
}

const inside = (root: string, p: string) => {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** A path an agent wrote (relative to the project's root, or absolute inside it), checked: the file and its type. */
export function resolveMedia(config: Config, path: string): { file: string; type: string; size: number } {
  const p = String(path ?? '').trim();
  if (!p) throw new BusError('falta la ruta');
  let real: string;
  try {
    real = realpathSync(resolve(config.root, p));
  } catch {
    throw new BusError(`no existe ${p}`);
  }
  const root = realpathSync(config.root);
  if (!inside(root, real)) throw new BusError(`${p} no está dentro del proyecto`);
  const data = (() => {
    try {
      return realpathSync(dirname(config.db));
    } catch {
      return resolve(dirname(config.db));
    }
  })();
  // Foreman's data folder, when it is inside the project (it can also be outside, even around it).
  if ((inside(root, data) && inside(data, real)) || relative(root, real).split(sep).includes('.git')) throw new BusError(`${p} está en una carpeta de Foreman o de git`);
  try {
    if (inside(realpathSync(secretsRoot()), real)) throw new BusError(`${p} no se enseña`);
  } catch (e) {
    if (e instanceof BusError) throw e;
  }
  if (!MEDIA_EXT.includes(extname(real).toLowerCase())) throw new BusError(`${p} no es una imagen ni un vídeo`);
  const st = statSync(real);
  if (!st.isFile()) throw new BusError(`${p} no es un fichero`);
  const type = sniffMedia(head(real));
  if (!type) throw new BusError(`${p} no es una imagen ni un vídeo que se pueda enseñar`);
  return { file: real, type, size: st.size };
}

/**
 * Sends a file, with ranges (what a video player asks for to seek): inline, or as a download with
 * its name. The type is the caller's (checked by the file's bytes when it matters).
 */
export function sendFile(req: IncomingMessage, res: ServerResponse, file: string, type: string, opts: { download?: string | null; maxAge?: number } = {}) {
  const size = statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  let start = 0;
  let end = size - 1;
  if (range) {
    if (range[1]) start = Number(range[1]);
    else if (range[2]) start = Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(Number(range[2]), size - 1);
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      return void res.end();
    }
  }
  res.writeHead(range ? 206 : 200, {
    'content-type': type,
    'content-length': String(end - start + 1),
    'accept-ranges': 'bytes',
    ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    'content-disposition': opts.download ? `attachment; filename*=UTF-8''${encodeURIComponent(opts.download)}` : 'inline',
    'cache-control': `private, max-age=${opts.maxAge ?? 300}`,
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') return void res.end();
  createReadStream(file, { start, end }).pipe(res);
}

/** For the prompts of the Chat, the agents and the advisors: how to show an image or a video of the project. */
export const MEDIA_RULE =
  'Para enseñar una imagen o un vídeo del proyecto dentro de lo que escribes, ponlo en Markdown: ![qué es](ruta/del/fichero) (ruta relativa a la raíz del proyecto, sin espacios). El panel lo enseña ahí mismo, con su reproductor si es un vídeo: PNG, JPEG, GIF, WebP, MP4, MOV o WebM. No escribas HTML (<video>, <img>): usa siempre esa forma. Un SVG o una web no se enseñan: genera antes una imagen.';
