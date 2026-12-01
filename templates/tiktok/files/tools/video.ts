// Video: turns a post's frames (images/01.jpg… made by tools/design) into the TikTok video,
// video/final.mp4: 1080x1920 at 30 fps, H.264 and AAC, with ffmpeg. How long each frame stays, its
// movement, the transitions and the music come from the post's video.json; without it, every frame
// stays 3 s with a slow zoom and a fade between them.
//
//   tools/video <post folder>   renders video/final.mp4
//   tools/video info            limits and movements
//
// video.json: { "slides"?: [{ "image", "seconds", "motion" }], "transition"?, "transitionSeconds"?,
// "music"?, "musicVolume"?, "musicStart"? }. The format is in docs/formato.md.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { images, readPost, resolvePostDir, ROOT } from './lib/post.ts';

export const WIDTH = 1080;
export const HEIGHT = 1920;
export const FPS = 30;
export const MOTIONS = ['zoom-in', 'zoom-out', 'left', 'right', 'none'] as const;
export type Motion = (typeof MOTIONS)[number];
const LIMITS = { slideMin: 0.8, slideMax: 15, totalMax: 180, transitionMax: 1.5 };

interface Slide {
  image: string;
  seconds?: number;
  motion?: Motion;
}
interface VideoSpec {
  slides?: Slide[];
  transition?: 'fade' | 'none';
  transitionSeconds?: number;
  music?: string | null;
  musicVolume?: number;
  musicStart?: number;
}

function inRepo(postDir: string, file: string): string {
  for (const candidate of [path.resolve(postDir, file), path.resolve(ROOT, file)]) {
    if (!candidate.startsWith(ROOT + path.sep)) continue;
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`No encuentro «${file}» (relativo a la carpeta del post o al repositorio)`);
}

function need(bin: string) {
  if (spawnSync(bin, ['-version'], { stdio: 'ignore' }).status !== 0) throw new Error(`Hace falta ${bin} (sudo apt install ffmpeg, o brew install ffmpeg)`);
}

// The movement of a frame, as ffmpeg's zoompan: on a frame scaled up first, so it doesn't shake.
function motionFilter(motion: Motion, frames: number): string {
  const s = `s=${WIDTH}x${HEIGHT}:fps=${FPS}:d=${frames}`;
  const step = (0.12 / frames).toFixed(6);
  switch (motion) {
    case 'zoom-in':
      return `zoompan=z='min(1+${step}*on,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':${s}`;
    case 'zoom-out':
      return `zoompan=z='max(1.12-${step}*on,1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':${s}`;
    case 'left':
      return `zoompan=z=1.1:x='(iw-iw/zoom)*(1-on/${frames})':y='ih/2-(ih/zoom/2)':${s}`;
    case 'right':
      return `zoompan=z=1.1:x='(iw-iw/zoom)*on/${frames}':y='ih/2-(ih/zoom/2)':${s}`;
    default:
      return `zoompan=z=1:${s}`;
  }
}

type Ready = { image: string; seconds: number; motion: Motion };

function spec(postDir: string): { slides: Ready[]; transition: 'fade' | 'none'; transitionSeconds: number; music: string | null; musicVolume: number; musicStart: number } {
  const file = path.join(postDir, 'video.json');
  const raw: VideoSpec = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const frames = images(readPost(postDir)).map((f) => path.relative(postDir, f));
  const given = raw.slides?.length ? raw.slides : frames.map((image, i) => ({ image, seconds: 3, motion: (i % 2 ? 'zoom-out' : 'zoom-in') as Motion }));
  if (!given.length) throw new Error('No hay imágenes: genera antes images/ con tools/design, o pon "slides" en video.json');
  const slides: Ready[] = given.map((s, i) => {
    const seconds = Number(s.seconds ?? 3);
    if (!(seconds >= LIMITS.slideMin && seconds <= LIMITS.slideMax)) throw new Error(`Imagen ${i + 1}: «seconds» entre ${LIMITS.slideMin} y ${LIMITS.slideMax}`);
    const motion = (s.motion ?? 'zoom-in') as Motion;
    if (!MOTIONS.includes(motion)) throw new Error(`Imagen ${i + 1}: «motion» tiene que ser ${MOTIONS.join(', ')}`);
    return { image: inRepo(postDir, s.image), seconds, motion };
  });
  const transition = raw.transition ?? 'fade';
  if (transition !== 'fade' && transition !== 'none') throw new Error('«transition»: fade o none');
  const transitionSeconds = transition === 'none' ? 0 : Math.min(Number(raw.transitionSeconds ?? 0.4), LIMITS.transitionMax);
  if (slides.some((s) => s.seconds <= transitionSeconds)) throw new Error('Cada imagen tiene que durar más que la transición');
  const music = raw.music ? inRepo(postDir, raw.music) : null;
  return { slides, transition, transitionSeconds, music, musicVolume: Number(raw.musicVolume ?? 0.8), musicStart: Number(raw.musicStart ?? 0) };
}

function render(postDir: string): { file: string; seconds: number; cover: string } {
  need('ffmpeg');
  need('ffprobe');
  const v = spec(postDir);
  const t = v.transitionSeconds;
  // With fades, each frame overlaps the next by the transition: the total is shorter by that much each time.
  const total = v.slides.reduce((n, s) => n + s.seconds, 0) - t * (v.slides.length - 1);
  if (total > LIMITS.totalMax) throw new Error(`El vídeo dura ${total.toFixed(1)} s (como mucho ${LIMITS.totalMax})`);
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
  for (const s of v.slides) args.push('-loop', '1', '-framerate', String(FPS), '-t', String(s.seconds), '-i', s.image);
  if (v.music) args.push('-ss', String(v.musicStart), '-i', v.music);
  else args.push('-f', 'lavfi', '-t', String(total), '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  const filters: string[] = [];
  v.slides.forEach((s, i) => {
    const frames = Math.round(s.seconds * FPS);
    filters.push(
      `[${i}:v]scale=${WIDTH * 2}:${HEIGHT * 2}:force_original_aspect_ratio=increase,crop=${WIDTH * 2}:${HEIGHT * 2},${motionFilter(s.motion, frames)},format=yuv420p,setsar=1,trim=duration=${s.seconds},setpts=PTS-STARTPTS[v${i}]`,
    );
  });
  let last = 'v0';
  let offset = v.slides[0].seconds;
  for (let i = 1; i < v.slides.length; i++) {
    const out = `x${i}`;
    if (t > 0) {
      filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${t}:offset=${(offset - t).toFixed(3)}[${out}]`);
      offset += v.slides[i].seconds - t;
    } else {
      filters.push(`[${last}][v${i}]concat=n=2:v=1:a=0[${out}]`);
      offset += v.slides[i].seconds;
    }
    last = out;
  }
  const audioIn = `${v.slides.length}:a`;
  filters.push(`[${audioIn}]atrim=duration=${total.toFixed(3)},volume=${v.music ? v.musicVolume : 1},afade=t=out:st=${Math.max(0, total - 1.5).toFixed(3)}:d=1.5,asetpts=PTS-STARTPTS[a]`);
  const outDir = path.join(postDir, 'video');
  mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'final.mp4');
  rmSync(file, { force: true });
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', `[${last}]`, '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-t', total.toFixed(3),
    file,
  );
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg no ha podido montar el vídeo:\n${(r.stderr || '').slice(-1500)}`);
  // What came out, checked: its size and how long it is.
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const info = JSON.parse(probe.stdout || '{}');
  const w = info.streams?.[0]?.width;
  const h = info.streams?.[0]?.height;
  if (w !== WIDTH || h !== HEIGHT) throw new Error(`El vídeo ha salido de ${w}×${h} en vez de ${WIDTH}×${HEIGHT}`);
  // Its cover, always with it (tools/cover → video/cover.jpg): the first frame, unless video.json says another.
  const cover = spawnSync(path.join(ROOT, 'tools', 'cover'), [postDir, '--default-image', 'images/01.jpg'], { encoding: 'utf8' });
  if (cover.status !== 0) throw new Error(`El vídeo está montado, pero no su miniatura (tools/cover):\n${(cover.stderr || cover.stdout || '').trim()}`);
  return { file: path.relative(ROOT, file), seconds: Number(info.format?.duration ?? total), cover: (cover.stdout || '').trim() };
}

const [command] = process.argv.slice(2);
try {
  if (!command || command === 'help' || command === '--help') {
    console.log('Uso: tools/video <carpeta del post> | info');
  } else if (command === 'info') {
    console.log(JSON.stringify({ size: `${WIDTH}x${HEIGHT}`, fps: FPS, motions: MOTIONS, limits: LIMITS }, null, 2));
  } else {
    const out = render(resolvePostDir(command));
    console.log(`${out.file} (${out.seconds.toFixed(1)} s)`);
    console.log(out.cover);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
