import type { Config } from './config.ts';

export type Owner = { agent: string; pattern: string };

function toRegExp(glob: string): RegExp {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${re}$`);
}

/** The literal part before the first wildcard: the longer it is, the more specific the pattern. */
const specificity = (glob: string) => glob.split(/[*?]/)[0].length;

/** Who owns a repo path, by the most specific `owns` pattern that matches it. */
export function ownerOf(config: Config, path: string): Owner | null {
  const root = config.root.endsWith('/') ? config.root : `${config.root}/`;
  const clean = (path.startsWith(root) ? path.slice(root.length) : path).replace(/^\.?\//, '');
  let best: Owner | null = null;
  for (const agent of config.agents) {
    for (const pattern of agent.owns ?? []) {
      if (!toRegExp(pattern).test(clean)) continue;
      if (!best || specificity(pattern) > specificity(best.pattern)) best = { agent: agent.id, pattern };
    }
  }
  return best;
}

/** Repo paths mentioned in free text: anything with a slash, or a file name with an extension. */
export function pathsIn(text: string): string[] {
  const found = text.match(/[\w.@-]+(?:\/[\w.@*-]+)+\/?|\b[\w-]+\.(?:md|ts|tsx|js|mjs|json|css|html|php|tpl)\b/g) ?? [];
  return [...new Set(found.map((p) => p.replace(/[.,;:]+$/, '')).filter((p) => !p.includes('://')))];
}

/** Paths in a ticket that belong to someone other than the agent it's addressed to. */
export function misroutes(config: Config, to: string, text: string): { path: string; owner: Owner }[] {
  return pathsIn(text)
    .map((path) => ({ path, owner: ownerOf(config, path) }))
    .filter((m): m is { path: string; owner: Owner } => !!m.owner && m.owner.agent !== to);
}
