// tools/cover: the cover (thumbnail) of a post's video, always next to it: <post>/video/cover.jpg,
// a JPEG of 1080x1920 under 2 MB, which Foreman uploads with the video where the platform takes
// one. tools/video calls it when it finishes, so there is no video without its cover.
//   tools/cover <post folder>                    → video/cover.jpg, from what the post says (below)
//   tools/cover <post folder> --at <seconds>     → a frame of video/final.mp4
//   tools/cover <post folder> --image <path>     → an image (of the post or the repo), cut to 9:16
// What it is made from, in order: --image or --at; "cover" in video.json or chat.json (an image's
// path, or the second of the video as a number); --default-image (tools/video passes the first
// frame, images/01.jpg); a frame from the middle of the video.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 2 * 1024 * 1024;
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const [, v] = args.splice(i, 2);
  if (v === undefined) fail(`${name} necesita un valor`);
  return v;
};
const at = opt('--at');
const image = opt('--image');
const fallbackImage = opt('--default-image');
const postArg = args[0];
if (!postArg || postArg === '-h' || postArg === '--help') fail('Uso: tools/cover <carpeta del post> [--at segundos | --image ruta]');

const post = path.resolve(postArg);
if (!post.startsWith(ROOT + path.sep) || !existsSync(post)) fail(`No existe la carpeta del post dentro del repo: ${postArg}`);
const video = path.join(post, 'video', 'final.mp4');
const out = path.join(post, 'video', 'cover.jpg');

/** A path of the post or of the repo, never outside it. */
function inRepo(p: string): string {
  for (const candidate of [path.resolve(post, p), path.resolve(ROOT, p)]) if (candidate.startsWith(ROOT + path.sep) && existsSync(candidate)) return candidate;
  return fail(`No encuentro ${p} (ni en el post ni en el repo)`);
}

/** "cover" in the post's video.json or chat.json: an image's path, or a second of the video. */
function fromPost(): { image?: string; at?: number } | null {
  for (const name of ['video.json', 'chat.json']) {
    const file = path.join(post, name);
    if (!existsSync(file)) continue;
    let c: unknown;
    try {
      c = JSON.parse(readFileSync(file, 'utf8')).cover;
    } catch {
      continue;
    }
    if (typeof c === 'number') return { at: c };
    if (typeof c === 'string' && c.trim()) return { image: c.trim() };
  }
  return null;
}

function seconds(): number {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { encoding: 'utf8' });
  const s = Number((r.stdout || '').trim());
  if (r.status !== 0 || !Number.isFinite(s) || s <= 0) fail(`No puedo leer cuánto dura ${path.relative(ROOT, video)} (¿está ffprobe?)`);
  return s;
}

const said = fromPost();
let source: { image: string } | { at: number };
if (image) source = { image: inRepo(image) };
else if (at !== undefined) source = { at: Number(at) };
else if (said?.image) source = { image: inRepo(said.image) };
else if (said?.at !== undefined) source = { at: said.at };
else if (fallbackImage && existsSync(path.resolve(post, fallbackImage))) source = { image: path.resolve(post, fallbackImage) };
else source = { at: -1 };
if ('at' in source) {
  if (!existsSync(video)) fail(`Falta ${path.relative(ROOT, video)}: la miniatura sale del vídeo (o pásale --image)`);
  const total = seconds();
  if (source.at < 0) source = { at: total / 2 };
  if (!Number.isFinite(source.at) || source.at > total) fail(`--at tiene que ser un segundo del vídeo (dura ${total.toFixed(1)} s)`);
}

// Cut to 9:16 at 1080x1920 (filling it, never stretched), as a JPEG under 2 MB.
mkdirSync(path.dirname(out), { recursive: true });
const tmp = `${out}.tmp.jpg`;
const scale = 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1';
for (const q of [2, 4, 7, 10]) {
  const input = 'image' in source ? ['-i', source.image] : ['-ss', source.at.toFixed(3), '-i', video];
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-frames:v', '1', '-vf', scale, '-q:v', String(q), tmp], { encoding: 'utf8' });
  if (r.status !== 0) {
    rmSync(tmp, { force: true });
    fail(`ffmpeg no ha podido hacer la miniatura:\n${(r.stderr || '').slice(-800)}`);
  }
  if (statSync(tmp).size <= MAX_BYTES) break;
}
if (statSync(tmp).size > MAX_BYTES) {
  rmSync(tmp, { force: true });
  fail('La miniatura pasa de 2 MB incluso comprimida: usa una imagen más sencilla');
}
renameSync(tmp, out);
const from = 'image' in source ? `de ${path.relative(ROOT, source.image)}` : `del segundo ${source.at.toFixed(1)} del vídeo`;
console.log(`Miniatura: ${path.relative(ROOT, out)} (${from}, ${Math.round(statSync(out).size / 1024)} KB)`);
