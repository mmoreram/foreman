import { spawn } from 'node:child_process';
import type { Bus } from './bus.ts';
import { UsageMeter, type UsageContext } from './usage.ts';

/**
 * A conversation's context, for the Chat and the advisors: how full it is (from Claude Code's
 * stream-json), and compacting it by hand («/compact» to its session). See specs/panel.md.
 */
/** A model's context window when Claude Code doesn't say it: 1M for the «[1m]» ones, 200k otherwise. */
export function windowOf(model: string): number {
  return /\[1m\]/i.test(model) ? 1_000_000 : 200_000;
}

/**
 * What a stream-json event says about a conversation's context: the tokens a main-thread message
 * took (input, cache read and cache written: everything the model saw), the model's window (in the
 * result), and a compaction (compact_boundary: manual or automatic, tokens before and after).
 */
export function contextOf(event: any): { tokens: number | null; window: number | null; compacted: { trigger: 'manual' | 'auto'; before: number; after: number } | null } {
  const out = { tokens: null as number | null, window: null as number | null, compacted: null as { trigger: 'manual' | 'auto'; before: number; after: number } | null };
  if (event?.type === 'assistant' && !event.parent_tool_use_id && event.message?.usage) {
    const u = event.message.usage;
    out.tokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  }
  if (event?.type === 'result' && event.modelUsage && typeof event.modelUsage === 'object') {
    const windows = Object.values(event.modelUsage as Record<string, any>).map((m) => Number(m?.contextWindow)).filter((n) => n > 0);
    if (windows.length) out.window = Math.max(...windows);
  }
  if (event?.type === 'system' && event.subtype === 'compact_boundary') {
    const m = event.compact_metadata ?? {};
    out.compacted = { trigger: m.trigger === 'manual' ? 'manual' : 'auto', before: Number(m.pre_tokens) || 0, after: Number(m.post_tokens) || 0 };
  }
  return out;
}

/**
 * Compacts a conversation now: «/compact» to its session, as Claude Code does it, with no tools
 * and no MCP. Hears its compaction (and the plan's usage) and records its tokens. Resolves when done.
 */
export function compactSession(input: {
  bus: Bus;
  claudeBin: string;
  session: string;
  model: string;
  cwd: string;
  env?: Record<string, string>;
  usage: UsageContext;
  onCompacted: (c: { trigger: 'manual' | 'auto'; before: number; after: number }) => void;
}): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn(input.claudeBin, ['-p', '/compact', '--output-format', 'stream-json', '--verbose', '--resume', input.session, '--model', input.model, '--tools', '', '--strict-mcp-config'], {
      cwd: input.cwd,
      env: { ...process.env, ...input.env },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const meter = new UsageMeter();
    let pending = '';
    child.stdout!.on('data', (d: Buffer) => {
      pending += d;
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        try {
          const event = JSON.parse(line);
          meter.feed(event);
          if (event.type === 'rate_limit_event') input.bus.setQuota(event.rate_limit_info);
          const c = contextOf(event).compacted;
          if (c) input.onCompacted(c);
        } catch {}
      }
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), 5 * 60_000);
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      input.bus.recordUsage(input.usage, meter);
      resolve();
    };
    child.on('error', end);
    child.on('close', end);
  });
}
