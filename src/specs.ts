import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Config } from './config.ts';

/** A spec in the list: its path from the project root, with forward slashes. */
export type SpecFile = { path: string; title: string; size: number; modifiedAt: string };
export type Spec = SpecFile & { content: string };

const MAX_FILES = 2000;
const MAX_DEPTH = 8;
const MAX_BYTES = 2 * 1024 * 1024;

/** Every .md under the spec folders, sorted by path. Hidden folders and node_modules are skipped. */
export function listSpecs(config: Config): SpecFile[] {
  const out: SpecFile[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH) walk(full, depth + 1);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.md') && !seen.has(full)) {
        seen.add(full);
        const st = statSync(full);
        out.push({ path: toPath(config, full), title: titleOf(full, e.name), size: st.size, modifiedAt: st.mtime.toISOString() });
      }
    }
  };
  for (const dir of config.specs) walk(dir, 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * One spec by its path from the root, or null if it isn't a .md inside a spec folder (or inside
 * `folders`: an advisor's, which are the docs folder when the project has no specs).
 */
export function readSpec(config: Config, path: string, folders: string[] = config.specs): Spec | null {
  if (!path.toLowerCase().endsWith('.md')) return null;
  let real: string;
  try {
    real = realpathSync(resolve(config.root, path));
  } catch {
    return null;
  }
  // Through the real path, so neither «..» nor a symlink can reach outside the folders.
  const inside = folders.some((dir) => {
    try {
      const base = realpathSync(dir);
      return real.startsWith(base + sep);
    } catch {
      return false;
    }
  });
  if (!inside) return null;
  const st = statSync(real);
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  const content = readFileSync(real, 'utf8');
  const name = real.slice(real.lastIndexOf(sep) + 1);
  return { path: toPath(config, resolve(config.root, path)), title: titleFrom(content, name), size: st.size, modifiedAt: st.mtime.toISOString(), content };
}

const toPath = (config: Config, full: string) => relative(config.root, full).split(sep).join('/');

/** The first «# » heading, read from the start of the file only. */
function titleOf(file: string, name: string): string {
  const buf = Buffer.alloc(4096);
  const fd = openSync(file, 'r');
  try {
    return titleFrom(buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)), name);
  } finally {
    closeSync(fd);
  }
}

function titleFrom(text: string, name: string): string {
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (m) return m[1];
  }
  return name.replace(/\.md$/i, '');
}
