// Image design: composes 1080x1920 (9:16) TikTok frames from a post's design.json with sharp. Text is
// drawn with bundled Google Fonts (OFL, in assets/fonts), so it is always sharp and spelled right.
//
//   tools/design <post folder>   renders design.json into images/01.jpg, 02.jpg…
//   tools/design info            fonts and templates
//
// design.json: { "font"?, "handle"?, "palette": { background, text, accent }, "slides": [Slide…] }.
// The format is in docs/formato.md.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions, type Sharp } from 'sharp';
import { resolvePostDir, ROOT } from './lib/post.ts';

export const WIDTH = 1080;
export const HEIGHT = 1920;
const PAD = 90;

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'fonts');

interface FontFace {
  file: string;
  // Pango family plus weight, e.g. "Inter Heavy".
  description: string;
}

export interface FontDefinition {
  id: string;
  label: string;
  heading: FontFace;
  body: FontFace;
}

const inter = (weight: string): FontFace => ({ file: 'Inter.ttf', description: `Inter ${weight}`.trim() });

export const FONTS: FontDefinition[] = [
  { id: 'inter', label: 'Inter', heading: inter('Heavy'), body: inter('') },
  {
    id: 'poppins',
    label: 'Poppins',
    heading: { file: 'Poppins-Bold.ttf', description: 'Poppins Bold' },
    body: { file: 'Poppins-Regular.ttf', description: 'Poppins' },
  },
  {
    id: 'montserrat',
    label: 'Montserrat',
    heading: { file: 'Montserrat.ttf', description: 'Montserrat Heavy' },
    body: { file: 'Montserrat.ttf', description: 'Montserrat' },
  },
  {
    id: 'space-grotesk',
    label: 'Space Grotesk',
    heading: { file: 'SpaceGrotesk.ttf', description: 'Space Grotesk Bold' },
    body: { file: 'SpaceGrotesk.ttf', description: 'Space Grotesk' },
  },
  {
    id: 'playfair',
    label: 'Playfair Display',
    heading: { file: 'PlayfairDisplay.ttf', description: 'Playfair Display Heavy' },
    body: { file: 'PlayfairDisplay.ttf', description: 'Playfair Display' },
  },
  {
    id: 'lora',
    label: 'Lora',
    heading: { file: 'Lora.ttf', description: 'Lora Bold' },
    body: { file: 'Lora.ttf', description: 'Lora' },
  },
  // Display faces: headings only, body text in Inter.
  { id: 'bebas', label: 'Bebas Neue', heading: { file: 'BebasNeue-Regular.ttf', description: 'Bebas Neue' }, body: inter('') },
  {
    id: 'dm-serif',
    label: 'DM Serif Display',
    heading: { file: 'DMSerifDisplay-Regular.ttf', description: 'DM Serif Display' },
    body: inter(''),
  },
];

export const DEFAULT_FONT = 'inter';
export const fontById = (id?: string | null) => FONTS.find((f) => f.id === id) ?? FONTS[0];

// ---- Colour ----

export interface Palette {
  background: string;
  text: string;
  accent: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

// Invalid colours fall back to safe ones, and text always gets at least 4.5:1 against the background.
export function safePalette(palette: Partial<Palette>): Palette {
  const background = HEX.test(palette.background ?? '') ? palette.background! : '#111111';
  let text = HEX.test(palette.text ?? '') ? palette.text! : '#ffffff';
  if (contrast(text, background) < 4.5) text = contrast('#ffffff', background) >= contrast('#111111', background) ? '#ffffff' : '#111111';
  let accent = HEX.test(palette.accent ?? '') ? palette.accent! : text;
  if (contrast(accent, background) < 2) accent = text;
  return { background, text, accent };
}

// ---- Text ----

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface TextBlock {
  input: Buffer;
  width: number;
  height: number;
}

async function textBlock(
  text: string,
  face: FontFace,
  size: number,
  color: string,
  width: number,
  align: 'left' | 'centre' = 'left',
  spacing = 0,
): Promise<TextBlock> {
  const image = sharp({
    text: {
      text: `<span foreground="${color}">${escape(text)}</span>`,
      font: `${face.description} ${size}`,
      fontfile: path.join(FONT_DIR, face.file),
      width,
      align,
      rgba: true,
      wrap: 'word',
      dpi: 72,
      spacing,
    },
  });
  const input = await image.png().toBuffer();
  const meta = await sharp(input).metadata();
  return { input, width: meta.width ?? 0, height: meta.height ?? 0 };
}

// Largest size (down to `min`) at which the text fits in the box.
async function fitText(
  text: string,
  face: FontFace,
  color: string,
  box: { width: number; height: number },
  sizes: { max: number; min: number },
  align: 'left' | 'centre' = 'left',
): Promise<TextBlock> {
  let block = await textBlock(text, face, sizes.max, color, box.width, align);
  for (let size = sizes.max - 6; block.height > box.height && size >= sizes.min; size -= 6) {
    block = await textBlock(text, face, size, color, box.width, align);
  }
  return block;
}

// ---- Images ----

function roundedMask(width: number, height: number, radius: number): Buffer {
  return Buffer.from(
    `<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );
}

async function roundedImage(image: Buffer, box: { width: number; height: number }, radius: number, fit: 'contain' | 'cover') {
  const resized = await sharp(image)
    .resize({ width: box.width, height: box.height, fit: fit === 'cover' ? 'cover' : 'inside' })
    .toBuffer({ resolveWithObject: true });
  const { width, height } = resized.info;
  const input = await sharp(resized.data)
    .ensureAlpha()
    .composite([{ input: roundedMask(width, height, radius), blend: 'dest-in' }])
    .png()
    .toBuffer();
  return { input, width, height };
}

// A phone-shaped frame around a screenshot.
async function phone(image: Buffer, maxHeight: number) {
  const bezel = 18;
  const screenHeight = maxHeight - bezel * 2;
  const screen = await roundedImage(image, { width: Math.round(screenHeight * 0.5), height: screenHeight }, 36, 'contain');
  const width = screen.width + bezel * 2;
  const height = screen.height + bezel * 2;
  const frame = Buffer.from(
    `<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="56" ry="56" fill="#0d0d0d"/></svg>`,
  );
  const input = await sharp(frame)
    .composite([{ input: screen.input, left: bezel, top: bezel }])
    .png()
    .toBuffer();
  return { input, width, height };
}

function canvas(background: string) {
  return sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background } });
}

const rect = (width: number, height: number, color: string, radius = 0) =>
  Buffer.from(`<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" fill="${color}"/></svg>`);

// ---- Templates ----

export const TEMPLATES = ['cover', 'phone', 'text', 'quote', 'image', 'original', 'svg'] as const;
export type Template = (typeof TEMPLATES)[number];

export interface Slide {
  template: Template;
  title?: string;
  subtitle?: string;
  body?: string[];
  quote?: string;
  attribution?: string;
  // Path of the photo or screenshot the slide uses, relative to the post folder (or to the repo).
  image?: string;
  // Only in "svg": the drawing to render, relative to the post folder. It covers the whole image.
  svg?: string;
  edit?: Partial<ImageEdit>;
}

export interface RenderInput {
  slide: Slide;
  // The slide's image, already edited, if it uses one.
  image: Buffer | null;
  palette: Palette;
  font: FontDefinition;
  handle: string | null;
  // "2/5" in carousels.
  position: string | null;
}

type Layer = OverlayOptions;

async function footer(input: RenderInput): Promise<Layer[]> {
  const parts = [input.handle ? `@${input.handle}` : '', input.position ?? ''].filter(Boolean).join('   ·   ');
  if (!parts) return [];
  const block = await textBlock(parts, input.font.body, 30, input.palette.text, WIDTH - PAD * 2);
  return [{ input: block.input, left: PAD, top: HEIGHT - PAD + 10 - block.height }];
}

async function renderCover(input: RenderInput): Promise<Layer[]> {
  const { slide, palette, font, image } = input;
  const layers: Layer[] = [{ input: rect(120, 14, palette.accent, 7), left: PAD, top: PAD }];
  const titleTop = PAD + 50;
  const titleBox = { width: WIDTH - PAD * 2, height: image ? 420 : 760 };
  const title = await fitText(slide.title ?? '', font.heading, palette.text, titleBox, { max: image ? 96 : 120, min: 54 });
  layers.push({ input: title.input, left: PAD, top: titleTop });
  let y = titleTop + title.height + 30;
  if (slide.subtitle) {
    const sub = await textBlock(slide.subtitle, font.body, 40, palette.text, WIDTH - PAD * 2);
    layers.push({ input: sub.input, left: PAD, top: y });
    y += sub.height + 40;
  }
  if (image) {
    const space = HEIGHT - PAD - 70 - y;
    if (space > 200) {
      const card = await roundedImage(image, { width: WIDTH - PAD * 2, height: space }, 28, 'cover');
      layers.push({ input: card.input, left: PAD, top: HEIGHT - PAD - 60 - card.height });
    }
  }
  return layers;
}

async function renderPhone(input: RenderInput): Promise<Layer[]> {
  const { slide, palette, font, image } = input;
  const layers: Layer[] = [];
  let y = PAD;
  if (slide.title) {
    const title = await fitText(slide.title, font.heading, palette.text, { width: WIDTH - PAD * 2, height: 260 }, { max: 76, min: 44 }, 'centre');
    layers.push({ input: title.input, left: Math.round((WIDTH - title.width) / 2), top: y });
    y += title.height + 50;
  }
  if (image) {
    const device = await phone(image, HEIGHT - y - PAD - 40);
    layers.push({ input: device.input, left: Math.round((WIDTH - device.width) / 2), top: y });
  }
  return layers;
}

async function renderText(input: RenderInput): Promise<Layer[]> {
  const { slide, palette, font } = input;
  const layers: Layer[] = [];
  let y = PAD + 20;
  if (slide.subtitle) {
    const label = await textBlock(slide.subtitle.toUpperCase(), font.body, 34, palette.accent, WIDTH - PAD * 2, 'left', 4);
    layers.push({ input: label.input, left: PAD, top: y });
    y += label.height + 30;
  }
  const title = await fitText(slide.title ?? '', font.heading, palette.text, { width: WIDTH - PAD * 2, height: 420 }, { max: 88, min: 50 });
  layers.push({ input: title.input, left: PAD, top: y });
  y += title.height + 50;
  for (const item of (slide.body ?? []).slice(0, 6)) {
    if (y > HEIGHT - PAD - 160) break;
    layers.push({ input: rect(20, 20, palette.accent, 10), left: PAD, top: y + 22 });
    const line = await textBlock(item, font.body, 54, palette.text, WIDTH - PAD * 2 - 48);
    layers.push({ input: line.input, left: PAD + 48, top: y });
    y += line.height + 40;
  }
  return layers;
}

async function renderQuote(input: RenderInput): Promise<Layer[]> {
  const { slide, palette, font } = input;
  const mark = await textBlock('“', font.heading, 260, palette.accent, 300);
  const quote = await fitText(slide.quote ?? slide.title ?? '', font.heading, palette.text, { width: WIDTH - PAD * 2, height: 700 }, { max: 80, min: 44 });
  const top = Math.max(PAD + 200, Math.round((HEIGHT - quote.height) / 2));
  const layers: Layer[] = [
    { input: mark.input, left: PAD - 10, top: top - 230 },
    { input: quote.input, left: PAD, top },
  ];
  if (slide.attribution) {
    const by = await textBlock(`— ${slide.attribution}`, font.body, 38, palette.text, WIDTH - PAD * 2);
    layers.push({ input: by.input, left: PAD, top: top + quote.height + 40 });
  }
  return layers;
}

async function renderImage(input: RenderInput): Promise<{ base: Sharp; layers: Layer[] }> {
  const { slide, font, image } = input;
  const base = image
    ? sharp(await sharp(image).resize({ width: WIDTH, height: HEIGHT, fit: 'cover' }).toBuffer())
    : canvas(input.palette.background);
  // Dark gradient at the bottom so white text always reads over the photo.
  const gradient = Buffer.from(
    `<svg width="${WIDTH}" height="${HEIGHT}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.82"/></linearGradient></defs><rect width="${WIDTH}" height="${HEIGHT}" fill="url(#g)"/></svg>`,
  );
  const layers: Layer[] = [{ input: gradient, left: 0, top: 0 }];
  let bottom = HEIGHT - PAD - 60;
  if (slide.subtitle) {
    const sub = await textBlock(slide.subtitle, font.body, 38, '#ffffff', WIDTH - PAD * 2);
    bottom -= sub.height;
    layers.push({ input: sub.input, left: PAD, top: bottom });
    bottom -= 24;
  }
  if (slide.title) {
    const title = await fitText(slide.title, font.heading, '#ffffff', { width: WIDTH - PAD * 2, height: 420 }, { max: 88, min: 50 });
    bottom -= title.height;
    layers.push({ input: title.input, left: PAD, top: bottom });
  }
  return { base, layers };
}

/** The part of the frame TikTok leaves clean: below its tabs, above its caption and buttons. */
export const SAFE_TOP = 260;
export const SAFE_BOTTOM = HEIGHT - 480;

const height = async (l: Layer) => (Buffer.isBuffer(l.input) ? ((await sharp(l.input as Buffer).metadata()).height ?? 0) : 0);

/** Moves the layers, all together, to the middle of the clean area (or its top, if they don't fit). */
async function centred(layers: Layer[]): Promise<Layer[]> {
  if (!layers.length) return layers;
  const spans = await Promise.all(layers.map(async (l) => ({ top: l.top ?? 0, bottom: (l.top ?? 0) + (await height(l)) })));
  const top = Math.min(...spans.map((x) => x.top));
  const bottom = Math.max(...spans.map((x) => x.bottom));
  const room = SAFE_BOTTOM - SAFE_TOP;
  const target = bottom - top >= room ? Math.max(PAD, SAFE_TOP - (bottom - top - room)) : SAFE_TOP + Math.round((room - (bottom - top)) / 2);
  const shift = target - top;
  return layers.map((l) => ({ ...l, top: (l.top ?? 0) + shift }));
}

export async function renderSlide(input: RenderInput): Promise<Buffer> {
  const { slide, palette } = input;
  if (slide.template === 'original' || slide.template === 'svg') {
    if (!input.image) throw new Error(`La plantilla "${slide.template}" necesita una imagen`);
    return sharp(input.image)
      .resize({ width: WIDTH, height: HEIGHT, fit: slide.template === 'svg' ? 'cover' : 'contain', background: palette.background })
      .flatten({ background: palette.background })
      .jpeg({ quality: 90 })
      .toBuffer();
  }

  let base = canvas(palette.background);
  let layers: Layer[];
  switch (slide.template) {
    case 'cover':
      layers = await renderCover(input);
      break;
    case 'phone':
      layers = await renderPhone(input);
      break;
    case 'text':
      layers = await renderText(input);
      break;
    case 'quote':
      layers = await renderQuote(input);
      break;
    case 'image': {
      const rendered = await renderImage(input);
      base = rendered.base;
      layers = rendered.layers;
      // The footer over a photo is white, like the title.
      input = { ...input, palette: { ...palette, text: '#ffffff' } };
      break;
    }
  }
  // TikTok covers the top (its tabs) and, above all, the bottom (the caption and buttons): what a
  // template stacks from the top goes to the middle of the clean area, with the footer under it.
  if (slide.template !== 'image') layers = await centred(layers);
  const foot = await footer(input);
  if (foot.length && slide.template !== 'image') {
    const bottom = Math.max(...(await Promise.all(layers.map(async (l) => (l.top ?? 0) + (await height(l))))));
    foot[0] = { ...foot[0], top: Math.min(SAFE_BOTTOM, bottom + 60) };
  }
  layers.push(...foot);
  const flat = await base.composite(layers).png().toBuffer();
  return sharp(flat).jpeg({ quality: 90 }).toBuffer();
}

// ---- Edits of an existing image: crop, flip, rotate ----

export interface ImageEdit {
  // Fractions of the image, 0–1.
  crop: { left: number; top: number; width: number; height: number } | null;
  flip: 'none' | 'horizontal' | 'vertical';
  rotate: '0' | '90' | '180' | '270';
}

export async function applyImageEdit(image: Buffer, edit: Partial<ImageEdit>): Promise<Buffer> {
  let out = await sharp(image).rotate().toBuffer();
  if (edit.rotate && edit.rotate !== '0') out = await sharp(out).rotate(Number(edit.rotate)).toBuffer();
  if (edit.flip === 'horizontal') out = await sharp(out).flop().toBuffer();
  if (edit.flip === 'vertical') out = await sharp(out).flip().toBuffer();
  if (edit.crop) {
    const { width = 0, height = 0 } = await sharp(out).metadata();
    const left = Math.max(0, Math.min(width - 1, Math.round(edit.crop.left * width)));
    const top = Math.max(0, Math.min(height - 1, Math.round(edit.crop.top * height)));
    const w = Math.max(1, Math.min(width - left, Math.round(edit.crop.width * width)));
    const h = Math.max(1, Math.min(height - top, Math.round(edit.crop.height * height)));
    out = await sharp(out).extract({ left, top, width: w, height: h }).toBuffer();
  }
  return out;
}

// ---- Command line ----

interface Design {
  font?: string;
  handle?: string | null;
  palette?: Partial<Palette>;
  slides: Slide[];
}

// A video of a few seconds per frame: 30 frames is already more than most need.
const MAX_SLIDES = 30;

function slideFile(postDir: string, file: string): string {
  for (const candidate of [path.resolve(postDir, file), path.resolve(ROOT, file)]) {
    if (!candidate.startsWith(ROOT + path.sep)) continue;
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`No encuentro la imagen «${file}» (relativa a la carpeta del post o al repositorio)`);
}

async function render(postDir: string): Promise<string[]> {
  const designFile = path.join(postDir, 'design.json');
  if (!existsSync(designFile)) throw new Error(`Falta ${path.relative(ROOT, designFile)}`);
  const design = JSON.parse(readFileSync(designFile, 'utf8')) as Design;
  if (!Array.isArray(design.slides) || !design.slides.length) throw new Error('design.json no tiene ninguna diapositiva');
  if (design.slides.length > MAX_SLIDES) throw new Error(`Un vídeo admite como máximo ${MAX_SLIDES} imágenes`);
  for (const [i, slide] of design.slides.entries()) {
    if (!TEMPLATES.includes(slide.template)) throw new Error(`Diapositiva ${i + 1}: plantilla desconocida «${slide.template}»`);
  }

  const palette = safePalette(design.palette ?? {});
  const font = fontById(design.font);
  const handle = design.handle?.replace(/^@/, '') || null;
  const total = design.slides.length;
  const outDir = path.join(postDir, 'images');
  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) if (/\.jpe?g$/i.test(f)) rmSync(path.join(outDir, f));

  const written: string[] = [];
  for (const [i, slide] of design.slides.entries()) {
    let image: Buffer | null = null;
    if (slide.template === 'svg') {
      if (!slide.svg) throw new Error(`Diapositiva ${i + 1}: la plantilla "svg" necesita "svg"`);
      image = await sharp(readFileSync(slideFile(postDir, slide.svg)), { density: 144 }).png().toBuffer();
    } else if (slide.image) {
      image = readFileSync(slideFile(postDir, slide.image));
      if (slide.edit) image = await applyImageEdit(image, slide.edit);
    }
    const out = await renderSlide({ slide, image, palette, font, handle, position: total > 1 ? `${i + 1}/${total}` : null });
    const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}.jpg`);
    writeFileSync(file, out);
    written.push(path.relative(ROOT, file));
  }
  return written;
}

const [command] = process.argv.slice(2);
try {
  if (!command || command === 'help' || command === '--help') {
    console.log('Uso: tools/design <carpeta del post> | info');
  } else if (command === 'info') {
    console.log(JSON.stringify({ size: `${WIDTH}x${HEIGHT}`, templates: TEMPLATES, fonts: FONTS.map((f) => ({ id: f.id, label: f.label })) }, null, 2));
  } else {
    const files = await render(resolvePostDir(command));
    console.log(files.join('\n'));
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
