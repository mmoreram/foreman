import { readFileSync, writeFileSync } from 'node:fs';

export type TodoItem = {
  /** The item's first line without the checkbox, whitespace collapsed. Links a ticket to its item. */
  key: string;
  /** Full text, with any indented continuation lines. Markdown. */
  text: string;
  done: boolean;
  line: number;
};

export type TodoSection = { title: string; line: number; items: TodoItem[] };

/** A link from a ticket to the TODO.md item it was opened for. */
export type TodoRef = { key: string; section: string };

const ITEM = /^(\s*)- \[([ xX])\] (.*)$/;
const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Sections (## headings) and their checkbox items. Text before the first heading is ignored. */
export function parseTodo(markdown: string): TodoSection[] {
  const sections: TodoSection[] = [];
  let item: TodoItem | null = null;
  markdown.split('\n').forEach((raw, i) => {
    const heading = raw.match(/^##\s+(.*)$/);
    if (heading) {
      sections.push({ title: heading[1].trim(), line: i + 1, items: [] });
      item = null;
      return;
    }
    const m = raw.match(ITEM);
    const section = sections[sections.length - 1];
    if (m && section) {
      item = { key: normalize(m[3]), text: m[3].trim(), done: m[2] !== ' ', line: i + 1 };
      section.items.push(item);
    } else if (item && /^\s+\S/.test(raw) && !/^\s*[-*] /.test(raw)) {
      item.text += '\n' + raw.trim();
    } else if (!raw.trim()) {
      item = null;
    }
  });
  return sections;
}

export function readTodo(path: string): TodoSection[] {
  try {
    return parseTodo(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
}

export function findTodo(sections: TodoSection[], key: string): { section: TodoSection; item: TodoItem } | null {
  for (const section of sections) {
    const item = section.items.find((it) => it.key === key);
    if (item) return { section, item };
  }
  return null;
}

/**
 * Ticks the unchecked item whose first line is `key`. Only touches that one line, so edits to
 * the rest of the file are safe. Returns false if the item isn't there (its text changed).
 */
export function markTodoDone(path: string, key: string): boolean {
  let markdown: string;
  try {
    markdown = readFileSync(path, 'utf8');
  } catch {
    return false;
  }
  const lines = markdown.split('\n');
  const i = lines.findIndex((l) => {
    const m = l.match(ITEM);
    return !!m && m[2] === ' ' && normalize(m[3]) === key;
  });
  if (i < 0) return false;
  lines[i] = lines[i].replace('- [ ]', '- [x]');
  writeFileSync(path, lines.join('\n'));
  return true;
}
