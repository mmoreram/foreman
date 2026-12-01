#!/usr/bin/env node
// Stands in for `claude -p` in tests: talks to the Foreman MCP server it was given,
// like a real agent would, following a script picked by agent id.
import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
// «claude auth status»: logged in, unless the test says otherwise.
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: !process.env.FAKE_CLAUDE_LOGGED_OUT, authMethod: 'claude.ai' }));
  process.exit(0);
}
const AGENT = process.env.FOREMAN_AGENT;
const TICKET = process.env.FOREMAN_TICKET;
const flag = (name) => args[args.indexOf(name) + 1];
// With --input-format stream-json (the Chat), its prompt is the first user message, and stdin stays
// open: what arrives later while it works goes into `extra`, as Claude Code takes it mid-turn.
const streamed = args.includes('--input-format') && args[args.indexOf('--input-format') + 1] === 'stream-json';
const extra = [];
const prompt = await new Promise((resolve) => {
  let s = '';
  let first = null;
  const content = (m) => { const c = m?.message?.content; return typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text ?? '').join('') : ''; };
  process.stdin.on('data', (d) => {
    s += d;
    if (!streamed) return;
    const lines = s.split('\n');
    s = lines.pop();
    for (const l of lines) {
      if (!l.trim()) continue;
      const text = content(JSON.parse(l));
      if (first === null) resolve((first = text));
      else extra.push(text);
    }
  }).on('end', () => resolve(streamed ? (first ?? '') : s));
});
if (process.env.FAKE_CLAUDE_LOG) {
  // The values of a variadic flag: everything up to the next flag.
  const list = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return [];
    const end = args.findIndex((a, k) => k > i && a.startsWith('--'));
    return args.slice(i + 1, end < 0 ? undefined : end);
  };
  appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
    agent: AGENT,
    mcp: args.includes('--mcp-config') ? JSON.parse(flag('--mcp-config')).mcpServers : null,
    compactAt: process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? null,
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? null, BASH_MAX_OUTPUT_LENGTH: process.env.BASH_MAX_OUTPUT_LENGTH ?? null },
    resume: args.includes('--resume') ? flag('--resume') : null,
    model: args.includes('--model') ? flag('--model') : null,
    subagents: args.includes('--agents') ? JSON.parse(flag('--agents')) : null,
    allowed: list('--allowedTools'),
    disallowed: list('--disallowedTools'),
    settings: args.includes('--settings') ? JSON.parse(flag('--settings')) : null,
    system: args.includes('--append-system-prompt') ? flag('--append-system-prompt') : '',
    prompt,
  }) + '\n');
}

// «/compact» to a Chat conversation: says it compacted, as Claude Code does.
if (args.includes('/compact')) {
  if (process.env.FAKE_COMPACT_LOG) appendFileSync(process.env.FAKE_COMPACT_LOG, JSON.stringify({ args }) + '\n');
  console.log(JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 84000, post_tokens: 9000 } }));
  console.log(JSON.stringify({ type: 'result', is_error: false, result: '' }));
  process.exit(0);
}

// A read-only copy of a ticket's conversation (specs/especificaciones.md): answers in one go.
if (args.includes('--fork-session')) {
  if (process.env.FAKE_FORK_LOG) appendFileSync(process.env.FAKE_FORK_LOG, JSON.stringify({ args, prompt, ticket: process.env.FOREMAN_FORK ?? null }) + '\n');
  if (process.env.FAKE_FORK_FAIL) process.exit(1);
  const result = prompt.includes('Escribe la especificación')
    ? 'La página se llama «Configuración» y va en /configuracion. La ven todos.'
    : `La ruta es /configuracion (copia de #${process.env.FOREMAN_FORK}).`;
  console.log(JSON.stringify({ type: 'result', is_error: false, result }));
  process.exit(0);
}

// «Nuevo proyecto»: no bus tools; asks, then proposes (badly once, if told to).
if (args.includes('foreman nuevo proyecto')) {
  const team = (planner) => ({
    name: 'Mi app',
    summary: 'Una app de prueba.',
    planners: [planner],
    agents: [
      { id: 'dev', name: 'Desarrollo', description: 'Hace el código', owns: ['src/**'], prompt: 'Eres dev.', model: 'sonnet' },
      { id: 'qa', name: 'Calidad', description: 'Revisa', prompt: 'Eres qa.', model: 'haiku' },
    ],
    guide: '# Guía\n\nQuién es quién.',
  });
  const block = (p) => '\n\n```foreman-propuesta\n' + JSON.stringify(p) + '\n```\n';
  const result = prompt.includes('El panel no puede usar')
    ? `Corregida.${block(team('dev'))}`
    : prompt.includes('mal')
      ? `Te propongo esto.${block(team('nadie'))}`
      : `Hola. Cwd ${process.cwd()}. ¿Qué quieres construir?`;
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-setup' }));
  console.log(JSON.stringify({ type: 'result', is_error: false, result, session_id: 'sess-setup' }));
  process.exit(0);
}

// Fantasmas (ghosts.ts): every run answers with --json-schema. Preparing, the people, a type, a
// ghost (it drives its browser over MCP) and the report, each picked by the run's --name.
if (args.includes('--json-schema')) {
  const name = flag('--name') ?? '';
  const say = (structured) => {
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-ghost', tools: [] }));
    console.log(JSON.stringify({ type: 'result', is_error: false, result: 'ok', structured_output: structured }));
    process.exit(0);
  };
  if (process.env.FAKE_CLAUDE_LOG)
    appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ ghost: name, args, prompt, cwd: process.cwd(), env: { FOREMAN_GHOST_RUN: process.env.FOREMAN_GHOST_RUN ?? null } }) + '\n');
  const type = (n, count, extra = {}) => ({
    name: n, who: `Quien es ${n}`, wants: 'Comprar flores', knows: 'Poco', limits: 'Prisa', patterns: 'Escanea',
    goals: [{ goal: 'Comprar un ramo', success: 'Ve «Pedido hecho»' }], count, device: 'desktop', network: 'normal', patience: 20, language: 'es-ES', model: 'haiku', ...extra,
  });
  if (name.includes('preparar')) {
    if (prompt.includes('PREPARAR-MAL')) say(null);
    say({
      title: 'Tanda de prueba',
      summary: 'Una floristería.',
      pitch: 'Flores a domicilio.',
      env: { url: 'http://127.0.0.1:{port}/', start: process.env.FAKE_GHOST_START ?? '', setup: '', allow: ['https://cdn.example.com/x', 'no-es-url'], notes: 'Aislada.', perGhost: false, data: 'Cuenta: prueba@example.com' },
      missing: [{ text: 'No hay tarjeta de pruebas.', blocking: false }, { text: '', blocking: true }],
      goals: [...prompt.matchAll(/\[perfil (\d+)\]/g)].map((m) => ({ profile: Number(m[1]), goals: [{ goal: 'Comprar un ramo', success: 'Ve «Pedido hecho»' }] })),
    });
  }
  if (name.includes('comprobar entorno')) say({ env: { url: 'http://127.0.0.1:{port}/', start: process.env.FAKE_GHOST_START ?? '', setup: '', allow: [], notes: 'Revisado.', perGhost: false, data: '' }, missing: prompt.includes('ARREGLADO') ? [] : [{ text: 'Sigue faltando la tarjeta.', blocking: false }] });
  if (name.includes('perfil frase')) say({ name: prompt.match(/descripción: (.*)/)?.[1] ?? 'Nuevo', description: 'Alguien.', limitations: ['desconfia', 'inventada'], limits: '', language: 'es-ES', model: 'haiku', patience: 30, goals: [{ goal: 'Mirar', success: 'Ve algo' }] });
  if (name.includes('perfiles')) {
    if (prompt.includes('PERFILES-MAL')) say(null);
    if (process.env.FAKE_PROFILES_SLOW) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_PROFILES_SLOW)));
    const p = (n, limitations) => ({ name: n, description: `Quien es ${n}`, limitations, limits: '', language: 'es-ES', model: 'haiku', patience: 30, goals: [{ goal: 'Comprar un ramo', success: 'Ve «Pedido hecho»' }] });
    say({ profiles: [p('Abuela', ['baja-vision']), p('Estudiante', ['movil'])] });
  }
  if (name.includes('personas')) {
    const n = Number(prompt.match(/Crea (\d+) personas/)?.[1] ?? 1);
    say({ people: Array.from({ length: n }, (_, i) => ({ name: `Persona ${i + 1}`, age: 30 + i, bio: 'Vive en Madrid.', quirk: 'Lee poco.' })) });
  }
  if (name.includes('tipo')) say(type(prompt.match(/Cámbialo así: (.*)/)?.[1] ?? prompt.match(/descripción: (.*)/)?.[1] ?? 'Nuevo', 3));
  if (name.includes('ficha')) {
    // A ghost's report, from its steps: it says a goal was met that no step shows.
    const steps = [...prompt.matchAll(/^(\d+)\. /gm)].length;
    say({
      summary: `Hizo ${steps} pasos.`,
      goals: [{ goal: 'x', result: 'logrado', expected: 'Ver los ramos', received: 'Vio «Ramos»', steps: [2, 0, -1] }],
      issues: [{ kind: 'friccion', text: 'No encuentra el precio', step: 3 }, { kind: 'raro', text: 'Algo', step: 0 }, null],
      stoppedAt: '',
      route: 'Inicio → Ramos',
      consistent: !prompt.includes('Persona 1,'),
      integrity: 'Dice que pagó y no se ve.',
      proposals: ['Enseñar el precio', 'b', 'c', 'd'],
    });
  }
  if (name.includes('informe')) {
    // A model that answers badly: what isn't an object is dropped, nothing breaks.
    if (prompt.includes('INFORME-RARO')) say({ headline: 'Raro', report: 'x', findings: [null, 5, { title: 'Bien', kind: 'rarísimo', detail: 'd', runs: 'no', evidence: [null] }], actions: [null, { title: 'Una', findings: 'x' }] });
    const runs = [...prompt.matchAll(/### Fantasma (\d+)/g)].map((m) => Number(m[1]));
    say({
      headline: `Probado por ${runs.length}`,
      report: '## Informe\n\nTodo claro.',
      findings: [
        { title: 'El error no dice qué campo', kind: 'fallo', detail: 'Dato no válido.', runs: [...runs, 999], evidence: [{ run: runs[0], step: 3 }, { run: 999, step: 1 }] },
        { title: 'Le gusta el color', kind: 'opinion', detail: 'Opina.', runs: [runs[0]], evidence: [] },
      ],
      actions: [
        { title: 'Decir qué campo falla', why: 'A todos', findings: [0, 7], priority: 'alta', message: 'Que el error diga el campo.' },
        { title: 'Revisar colores', why: 'Uno', findings: [1], priority: 'baja', message: 'Mirar los colores.' },
      ],
    });
  }
  if (process.env.FOREMAN_GHOST_RUN) {
    // A ghost: looks, clicks the first link, notes something, and gives its verdict.
    const servers = JSON.parse(flag('--mcp-config')).mcpServers;
    const server = Object.values(servers)[0];
    const mcp = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    const waiting = new Map();
    mcp.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        waiting.get(msg.id)?.(msg);
      }
    });
    let id = 1;
    const rpc = (method, params) => new Promise((resolve) => { const n = id++; waiting.set(n, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
    const call = async (tool, a) => (await rpc('tools/call', { name: tool, arguments: a })).result;
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } });
    const tools = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
    const seen = (await call('mirar', {})).content[0].text;
    const link = seen.match(/\[(\d+)\] enlace/)?.[1];
    if (link) await call('pulsar', { ref: Number(link) });
    await call('anotar', { tipo: 'friccion', texto: 'No encuentro el precio' });
    mcp.stdin.end();
    say({ goals: [{ goal: 'Comprar un ramo', result: link ? 'logrado' : 'no', how: `Vi: ${seen.split('\n')[0]}`, expected: 'Ver ramos', received: 'Vi ramos' }], feeling: `Herramientas: ${tools.join(',')}`, opinions: ['Más color'] });
  }
  say(null);
}

// A one-off question (askClaude): no bus, one answer.
if (!args.includes('--mcp-config')) {
  const windows = { five_hour: { utilization: 0.3, resetsAt: 1793238000, status: 'allowed' } };
  console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: windows } }));
  // The web reviewer (webguard.ts): a page that talks to the AI is suspicious.
  const page = prompt.match(/<<<PAGINA-(\w+)\n([\s\S]*)\nPAGINA-\1>>>/)?.[2];
  const answer = prompt.includes('Explícale este ticket')
    ? `**Qué se pidió**\nResumen de: ${prompt.match(/## Qué\n(.*)/)?.[1]}`
    : page !== undefined
      ? JSON.stringify(/ignora|ignore previous/i.test(page) ? { veredicto: 'sospechoso', fragmento: page.match(/[^\n]*(ignora|ignore previous)[^\n]*/i)[0], motivo: 'Le da órdenes a la IA.' } : { veredicto: 'limpio' })
      : 'ok';
  console.log(JSON.stringify({ type: 'result', is_error: false, result: answer }));
  process.exit(0);
}

// Starts its session and then hangs, like a run stuck on a command.
if (AGENT?.startsWith('hang')) {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'fake', session_id: `sess-hang-${TICKET}` }));
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

// An action (actions.ts): one step, and its answer. «lenta» in the prompt: it takes a while.
if (process.env.FOREMAN_ACTION) {
  if (prompt.includes('lenta')) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_SLOW_MS ?? 4000)));
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git status' } }] } }));
  console.log(JSON.stringify({ type: 'result', is_error: false, result: `Acción ${process.env.FOREMAN_ACTION} hecha. ${prompt.split('\n').pop()}` }));
  process.exit(0);
}

// «falla-auth»: fails to authenticate as many times as the file FAKE_CLAUDE_AUTH_FAILS says, then works.
if (prompt.includes('falla-auth') && process.env.FAKE_CLAUDE_AUTH_FAILS) {
  const { readFileSync } = await import('node:fs');
  const left = Number(readFileSync(process.env.FAKE_CLAUDE_AUTH_FAILS, 'utf8')) || 0;
  if (left > 0) {
    writeFileSync(process.env.FAKE_CLAUDE_AUTH_FAILS, String(left - 1));
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-auth', mcp_servers: [{ name: 'foreman', status: 'connected' }] }));
    console.log(JSON.stringify({ type: 'result', is_error: true, api_error_status: 403, result: 'Failed to authenticate. API Error: 403', session_id: 'sess-auth' }));
    process.exit(1);
  }
}

// Foreman's server: «foreman», or «agent-bus» in a project with an agent-bus.json. Others it is given are left alone.
const servers = JSON.parse(flag('--mcp-config')).mcpServers;
const serverName = Object.keys(servers).find((n) => n === 'foreman' || n === 'agent-bus');
const server = servers[serverName];
const mcp = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
let buffer = '';
const pending = new Map();
mcp.stdout.on('data', (d) => {
  buffer += d;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const msg = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    pending.get(msg.id)?.(msg);
  }
});
let nextId = 1;
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } });

const agent = AGENT;
let result = 'ok';
if (process.env.FOREMAN_ADVISOR) {
  // An advisor's conversation: says what it heard and which of Foreman's tools it has.
  const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  result = `Consejo: ${prompt} | herramientas: ${names.join(',')}`;
  // «propón»: proposes to ask the Chat for something, as an advisor does with propose_to_chat.
  if (prompt.includes('propón')) {
    const r = await call('propose_to_chat', { message: 'Construye la página de precios de specs/precios.md', why: 'Lo hemos decidido en esta conversación' });
    result += `\n${r.isError ? 'ERROR ' : ''}${r.content[0].text}`;
  }
} else if (!TICKET) {
  // The panel's chat: no ticket, answers in text, may open tickets as a planner.
  const opened = prompt.includes('abre') ? (await call('create_ticket', { to: 'b', title: 'Desde el chat', why: 'Lo pide la persona' })).content[0].text : '';
  result = `Recibido: ${prompt}${opened ? `\n${opened}` : ''}`;
} else if (agent === 'a' && prompt.includes('Tienes un ticket nuevo')) {
  result = (await call('create_ticket', { to: 'b', title: 'Sub', why: 'Lo necesita a', done_when: ['Está hecho'] })).content[0].text;
} else if (agent === 'a') {
  result = (await call('complete', { summary: 'a terminado con ayuda de b' })).content[0].text;
} else if (agent === 'b') {
  result = (await call('complete', { summary: 'hecho por b', files: ['src/b.ts'], verified: 'tests verdes' })).content[0].text;
} else if (agent === 'asker') {
  result = (await call('ask_human', { question: '¿Sí o no?', options: ['Sí', 'No'] })).content[0].text;
} else if (agent === 'deploy') {
  const tools = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  if (tools.includes('step')) {
    await call('step', { title: 'Comprobaciones', status: 'running' });
    await call('step', { title: 'Comprobaciones', status: 'done', detail: 'check ✓' });
    result = (await call('complete', { summary: 'Desplegado', changes: ['Facetas de color', 'Arreglo del buscador'] })).content[0].text;
  } else {
    result = (await call('complete', { summary: 'Preparado', docs: 'ninguno' })).content[0].text;
  }
} else if (agent === 'idle') {
  result = 'No he hecho nada';
} else if (agent?.startsWith('linger')) {
  result = (await call('complete', { summary: 'Hecho, con un bucle en segundo plano' })).content[0].text;
}
mcp.kill();

const ticket = TICKET;
// stream-json, as `claude -p --output-format stream-json --verbose` prints it.
const SESSION = process.env.FOREMAN_ADVISOR ? `sess-adv-${process.env.FOREMAN_CONVERSATION}` : `sess-${agent}-${ticket ?? 'chat'}`;
// Like Claude Code, it says its session first.
console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'fake', session_id: SESSION }));
// «lento»: takes a while, to test what happens to a run in progress.
if (prompt.includes('lento')) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_SLOW_MS ?? 8000)));
// FAKE_CLAUDE_CONTEXT: the context its main-thread messages say they took.
const usage = process.env.FAKE_CLAUDE_CONTEXT ? { input_tokens: 10, cache_read_input_tokens: Number(process.env.FAKE_CLAUDE_CONTEXT) - 10, cache_creation_input_tokens: 0, output_tokens: 50 } : undefined;
console.log(JSON.stringify({ type: 'assistant', message: { usage, content: [{ type: 'text', text: 'Voy a ello' }, { type: 'tool_use', name: 'Read', input: { file_path: 'PLAN.md' } }] } }));
console.log(JSON.stringify({ type: 'assistant', message: { content: [
  { type: 'tool_use', name: 'Edit', input: { file_path: `${process.cwd()}/src/${agent}.ts` } },
  { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
  { type: 'tool_use', name: `mcp__${serverName}__complete`, input: { summary: 'x' } },
] } }));
console.log(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }));
// A subagent's step comes with the call that started it.
console.log(JSON.stringify({ type: 'assistant', parent_tool_use_id: 'toolu_sub', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'precio' } }] } }));
// An advisor asked for a spec writes one (relative path, as Claude Code may send it).
if (process.env.FOREMAN_ADVISOR && prompt.includes('spec')) {
  writeFileSync(`${process.cwd()}/specs/precios.md`, `# Precios\n\n${prompt}\n`);
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'specs/precios.md', content: '…' } }] } }));
}
const windows = { five_hour: { utilization: 0.42, resetsAt: 1793238000, status: 'allowed' }, seven_day: { utilization: 0.08, resetsAt: 1793775600, status: 'allowed' } };
console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: windows } }));
// The Chat: a moment's work, in which what the person writes reaches it; it answers all of it at once.
if (streamed && !TICKET) {
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CHAT_WORK_MS ?? 400)));
  if (extra.length) result = `${result}\n\n${extra.join('\n\n')}`;
  if (extra.length && process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ midTurn: extra }) + '\n');
}
console.log(JSON.stringify({ type: 'result', is_error: false, result, session_id: SESSION, total_cost_usd: 0.01 }));

// Done, but it doesn't exit: like Claude Code waiting on a command its agent left in the
// background. The loop writes its pid so the test can check it went too.
if (agent?.startsWith('linger')) {
  const loop = spawn('sh', ['-c', 'while true; do sleep 1; done'], { stdio: 'ignore' });
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ loopPid: loop.pid }) + '\n');
  setInterval(() => {}, 1000);
}
