import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fromEnv, loadConfig, type Config } from './config.ts';

/** A project the panel can switch to: its own foreman.json, bus, agents and repo. */
export type Project = { id: string; name: string; configPath: string; config: Config; mcpCommand: string[] };

/** One line of the registry: where a project's foreman.json is. */
export type ProjectEntry = { id?: string; name?: string; config: string };

/** Projects registered on this machine. Per person, not per repo: it holds paths to other repos. */
export function registryPath(): string {
  const given = fromEnv('PROJECTS');
  if (given) return given;
  // Where it was before Foreman had its name, while it is still there.
  const legacy = join(homedir(), '.config', 'agent-bus', 'projects.json');
  const current = join(homedir(), '.config', 'foreman', 'projects.json');
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

export function readRegistry(path = registryPath()): ProjectEntry[] {
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return (Array.isArray(raw.projects) ? raw.projects : []).filter((p: ProjectEntry) => typeof p?.config === 'string');
}

function writeRegistry(entries: ProjectEntry[], path = registryPath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ projects: entries }, null, 2) + '\n');
}

/** Registers a project by its foreman.json (or agent-bus.json); checks the config loads first. Returns its id. */
export function addProject(configPath: string, name?: string, path = registryPath()): string {
  const file = resolve(configPath);
  const config = loadConfig(file);
  const entries = readRegistry(path).filter((e) => resolve(e.config) !== file);
  const id = uniqueId(slug(name ?? config.name), entries.map((e) => e.id ?? ''));
  writeRegistry([...entries, { id, ...(name ? { name } : {}), config: file }], path);
  return id;
}

export const PROJECT_NAME_LIMIT = 60;

/**
 * Renames a registered project: the name goes on its registry line, which wins over the one in
 * its foreman.json, so the project's files stay as they are. Its id (its address, /p/<id>/)
 * doesn't change. An empty name takes it off, back to its foreman.json's. Returns the name it
 * goes by now, or null if it isn't in the registry.
 */
export function renameProject(configPath: string, name: string, path = registryPath()): string | null {
  const file = resolve(configPath);
  const entries = readRegistry(path);
  const entry = entries.find((e) => resolve(e.config) === file);
  if (!entry) return null;
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, PROJECT_NAME_LIMIT);
  if (clean) entry.name = clean;
  else delete entry.name;
  writeRegistry(entries, path);
  return clean || loadConfig(file).name;
}

/** Removes a project from the registry by id. Its bus and its files stay where they are. */
export function removeProject(id: string, path = registryPath()): boolean {
  const entries = readRegistry(path);
  const rest = entries.filter((e) => e.id !== id);
  if (rest.length === entries.length) return false;
  writeRegistry(rest, path);
  return true;
}

/**
 * Deletes what Foreman keeps for a project, never its code: its data folder (`.foreman/` or the
 * old `.agent-bus/`, inside the project: tickets, conversations, logs, attachments) or, when the
 * database lives anywhere else, only the database files; its foreman.json; and its secrets
 * folder (`secrets`, given by the caller). Returns what it deleted.
 */
export function purgeProjectData(config: Config, configPath: string, secrets: string): string[] {
  const gone: string[] = [];
  const drop = (path: string) => {
    if (!existsSync(path)) return;
    rmSync(path, { recursive: true, force: true });
    gone.push(path);
  };
  const root = resolve(config.root);
  const data = dirname(resolve(config.db));
  const inside = (path: string) => {
    const rel = relative(root, path);
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
  };
  if (['.foreman', '.agent-bus'].includes(basename(data)) && inside(data)) drop(data);
  else for (const suffix of ['', '-wal', '-shm']) drop(`${resolve(config.db)}${suffix}`);
  drop(resolve(configPath));
  drop(secrets);
  return gone;
}

/**
 * The project of `--config` first (its port is the panel's), then the registered ones. A
 * registered project whose config doesn't load is left out with a warning, not fatal. Without
 * `--config`, only the registered ones, which may be none: the panel then starts on «Nuevo proyecto».
 */
export function loadProjects(mainConfig: string | null, mcpFor: (configPath: string) => string[], path = registryPath()): Project[] {
  const main = mainConfig && resolve(mainConfig);
  const registered = readRegistry(path);
  const entries: ProjectEntry[] = main
    ? [registered.find((e) => resolve(e.config) === main) ?? { config: main }, ...registered.filter((e) => resolve(e.config) !== main)]
    : registered;
  const projects: Project[] = [];
  for (const e of entries) {
    try {
      projects.push(openEntry(e, mcpFor, projects.map((p) => p.id)));
    } catch (err) {
      if (resolve(e.config) === main) throw err;
      console.error(`foreman: me salto el proyecto ${e.id ?? e.config}: ${(err as Error).message}`);
    }
  }
  return projects;
}

/** A project from its registry line, with an id none of `taken` has. Throws if its config doesn't load. */
export function openEntry(e: ProjectEntry, mcpFor: (configPath: string) => string[], taken: string[]): Project {
  const configPath = resolve(e.config);
  const config = loadConfig(configPath);
  const name = e.name ?? config.name;
  return { id: uniqueId(slug(e.id ?? name), taken), name, configPath, config, mcpCommand: mcpFor(configPath) };
}

/** The registry line of the project whose config is `configPath`, if it is registered. */
export function registered(configPath: string, path = registryPath()): ProjectEntry | null {
  return readRegistry(path).find((e) => resolve(e.config) === resolve(configPath)) ?? null;
}

function slug(s: string): string {
  return (
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'proyecto'
  );
}

function uniqueId(base: string, taken: string[]): string {
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}
