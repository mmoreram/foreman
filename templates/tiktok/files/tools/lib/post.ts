// A post is a folder: accounts/<account>/posts/<id>/post.md plus its images/. post.md starts with a
// flat frontmatter (key: value per line) that the tools read and update; the rest is Markdown for
// the agents. The format is in docs/formato.md.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ACCOUNTS = path.join(ROOT, 'accounts');

export const STATUSES = ['draft', 'verifying', 'design', 'qa', 'pending_approval', 'scheduled', 'published', 'failed', 'discarded'] as const;
export type PostStatus = (typeof STATUSES)[number];

export interface Post {
  dir: string;
  meta: Record<string, string>;
  body: string;
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

export function readPost(dir: string): Post {
  const file = path.join(dir, 'post.md');
  if (!existsSync(file)) throw new Error(`No existe ${path.relative(ROOT, file)}`);
  const text = readFileSync(file, 'utf8');
  const match = text.match(FRONTMATTER);
  const meta: Record<string, string> = {};
  for (const line of (match?.[1] ?? '').split('\n')) {
    const at = line.indexOf(':');
    if (at > 0) meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { dir, meta, body: match ? text.slice(match[0].length) : text };
}

// Only the keys passed change; the rest of the file stays as it is.
export function updatePost(post: Post, changes: Record<string, string | null>): Post {
  const meta = { ...post.meta };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete meta[key];
    else meta[key] = value.replace(/\n/g, ' ');
  }
  const head = Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join('\n');
  writeFileSync(path.join(post.dir, 'post.md'), `---\n${head}\n---\n${post.body}`);
  return { ...post, meta };
}

// The text under "## Caption", up to the next second-level heading.
export function caption(post: Post): string {
  const match = post.body.match(/^## Caption[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
  if (!match) throw new Error('El post no tiene sección «## Caption»');
  return match[1].trim();
}

// The images that get published: images/*.jpg in name order (01.jpg, 02.jpg…).
export function images(post: Post): string[] {
  const dir = path.join(post.dir, 'images');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.jpe?g$/i.test(f))
    .sort()
    .map((f) => path.join(dir, f));
}

export function accountDir(account: string): string {
  const dir = path.join(ACCOUNTS, account);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(account) || !existsSync(dir)) throw new Error(`No existe la cuenta «${account}» en accounts/`);
  return dir;
}

export function postDirs(account: string): string[] {
  const dir = path.join(accountDir(account), 'posts');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, 'post.md')))
    .map((d) => path.join(dir, d.name))
    .sort();
}

// A post path given on the command line: absolute, relative to the cwd or relative to the repo.
export function resolvePostDir(arg: string): string {
  for (const candidate of [path.resolve(arg), path.resolve(ROOT, arg)]) {
    const dir = candidate.endsWith('post.md') ? path.dirname(candidate) : candidate;
    if (existsSync(path.join(dir, 'post.md'))) return dir;
  }
  throw new Error(`No encuentro ningún post en «${arg}»`);
}
