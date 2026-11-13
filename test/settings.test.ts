import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';
import { agentForm, claudeMcpServers, removeAgent, saveAgent, setMcpServer, settingsView, testMcpServer } from '../src/settings.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRAPLING = { command: '/home/x/.local/bin/scrapling', args: ['mcp'] };

function project(file = 'foreman.json', extra: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'foreman-settings-'));
  const path = join(root, file);
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', name: 'Prueba', agents: ['p', 'q'].map((id) => ({ id, name: id.toUpperCase(), description: 'x', prompt: 'x' })), ...extra }, null, 2),
  );
  return { root, path };
}

test('configuración: añadir y quitar servidores MCP escribe el fichero y Foreman lo carga', () => {
  const { path } = project();
  setMcpServer(path, 'defaults', 'docs', { type: 'http', url: 'https://example.com/mcp' });
  setMcpServer(path, 'q', 'ScraplingServer', { ...SCRAPLING, env: { TOKEN: 'secreto' } });
  let config = loadConfig(path);
  assert.deepEqual(Object.keys(config.defaults.mcpServers!), ['docs']);
  assert.deepEqual(config.agents.find((a) => a.id === 'q')!.mcpServers, { ScraplingServer: { ...SCRAPLING, env: { TOKEN: 'secreto' } } });

  const view = settingsView(config, path);
  assert.equal(view.editable, true);
  assert.deepEqual(view.mcp.defaults, [{ name: 'docs', kind: 'http', target: 'https://example.com/mcp', env: [] }]);
  const q = view.mcp.agents.find((a) => a.id === 'q')!;
  assert.deepEqual(q.own, [{ name: 'ScraplingServer', kind: 'stdio', target: '/home/x/.local/bin/scrapling mcp', env: ['TOKEN'] }]);
  assert.deepEqual(q.effective, ['docs', 'ScraplingServer']);
  assert.doesNotMatch(JSON.stringify(view), /secreto/, 'los valores de env no salen del servidor');

  setMcpServer(path, 'q', 'ScraplingServer', null);
  setMcpServer(path, 'defaults', 'docs', null);
  config = loadConfig(path);
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(raw.defaults, undefined, 'sin servidores no deja un defaults vacío');
  assert.equal(raw.agents[1].mcpServers, undefined);
  assert.throws(() => setMcpServer(path, 'q', 'nada', null), /no está en q/);
  assert.throws(() => setMcpServer(path, 'nadie', 'x', SCRAPLING), /no existe el agente «nadie»/);
});

test('configuración: no escribe nada que Foreman no pueda cargar, ni toca un agent-bus.json', () => {
  const { path } = project();
  const before = readFileSync(path, 'utf8');
  assert.throws(() => setMcpServer(path, 'p', 'foreman', SCRAPLING), /es el servidor de Foreman/);
  assert.throws(() => setMcpServer(path, 'p', 'x', { command: '' }), /falta «command»/);
  assert.equal(readFileSync(path, 'utf8'), before);

  const old = project('agent-bus.json');
  const oldBefore = readFileSync(old.path, 'utf8');
  assert.equal(settingsView(loadConfig(old.path), old.path).editable, false);
  assert.throws(() => setMcpServer(old.path, 'p', 'ScraplingServer', SCRAPLING), /usa agent-bus\.json/);
  assert.equal(readFileSync(old.path, 'utf8'), oldBefore);
});

test('configuración: ofrece los MCP que ya tiene Claude Code, sin los de Foreman', () => {
  const { root, path } = project();
  const claudeDir = mkdtempSync(join(tmpdir(), 'foreman-claude-'));
  writeFileSync(
    join(claudeDir, '.claude.json'),
    JSON.stringify({
      mcpServers: { ScraplingServer: { type: 'stdio', ...SCRAPLING, env: {} }, foreman: { command: '/x/bin/foreman', args: ['mcp'] } },
      projects: { [root]: { mcpServers: { local: { command: 'local-mcp' }, 'otro-bus': { command: '/y/bin/agent-bus', args: ['mcp'] } } } },
    }),
  );
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'agent-bus': { command: 'x' }, remoto: { type: 'http', url: 'https://r.example/mcp' } } }));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  try {
    const known = claudeMcpServers(loadConfig(path));
    assert.deepEqual(
      known.map((k) => [k.name, k.from, k.target]),
      [
        ['ScraplingServer', 'Claude Code (usuario)', '/home/x/.local/bin/scrapling mcp'],
        ['local', 'Claude Code (este proyecto)', 'local-mcp'],
        ['remoto', '.mcp.json del proyecto', 'https://r.example/mcp'],
      ],
    );
    assert.deepEqual(known[0].server, SCRAPLING, 'sin el type ni el env vacíos');
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('configuración: «Probar» arranca el servidor y lista sus herramientas, o dice por qué no', async () => {
  const { root, path } = project();
  const foreman = { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', join(HERE, '../src/cli.ts'), 'mcp', '--config', path] };
  const ok = await testMcpServer(foreman, root);
  assert.ok(ok.ok && ok.tools.includes('create_ticket'), JSON.stringify(ok));

  const missing = await testMcpServer({ command: '/no/existe/mcp' }, root);
  assert.ok(!missing.ok && /No se puede lanzar/.test(missing.error));
  const exits = await testMcpServer({ command: 'sh', args: ['-c', 'echo roto >&2; exit 3'] }, root);
  assert.ok(!exits.ok && /código 3[\s\S]*roto/.test(exits.error), JSON.stringify(exits));
  const silent = await testMcpServer({ command: 'sleep', args: ['30'] }, root, 500);
  assert.ok(!silent.ok && /No ha respondido/.test(silent.error));
  const remote = await testMcpServer({ type: 'http', url: 'https://example.com/mcp' }, root);
  assert.ok(!remote.ok && /no se prueban/.test(remote.error));
});

test('agentes desde el panel: se cambian, se crean y se quitan en el foreman.json, sin tocar lo demás ni su id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-agents-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({
      planners: ['lead'],
      agents: [
        { id: 'lead', name: 'Lead', description: 'Planifica', prompt: 'x' },
        { id: 'deploy', name: 'Deploy', description: 'Despliega', prompt: 'Despliega en el servidor', allowedTools: ['Bash(npm:*)'], model: 'sonnet' },
      ],
    }),
  );
  const form = saveAgent(path, { id: 'deploy', name: 'Infraestructura', description: 'Prepara la infraestructura en el repo', prompt: 'Nunca entras en el servidor', owns: 'deploy/**\ninfra/**\n', canMessage: ['lead'], color: '#2f5f8a' }, []);
  assert.deepEqual([form.id, form.name, form.owns, form.canMessage], ['deploy', 'Infraestructura', ['deploy/**', 'infra/**'], ['lead']]);
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(raw.agents[1].allowedTools, ['Bash(npm:*)'], 'lo que el panel no edita, intacto');
  assert.equal(raw.agents[1].model, 'sonnet');
  assert.equal(loadConfig(path).agents[1].name, 'Infraestructura');

  assert.throws(() => saveAgent(path, { id: 'deploy', name: 'X', description: 'x', prompt: 'x', canMessage: ['nadie'] }, []), /no es un agente/);
  assert.throws(() => saveAgent(path, { id: 'deploy', name: 'X', description: 'x', prompt: 'x', owns: ['../fuera'] }, []), /sin espacios ni «\.\.»/);
  assert.throws(() => saveAgent(path, { name: 'X', description: '', prompt: 'x' }, []), /de qué se encarga/);

  const nuevo = saveAgent(path, { name: 'Seguridad', description: 'Audita', prompt: 'x' }, ['seguridad']);
  assert.equal(nuevo.id, 'seguridad-2', 'un id libre: ni de consejeros ni de máquinas');
  assert.deepEqual(agentForm(path, 'seguridad-2').canMessage, ['*']);

  assert.throws(() => removeAgent(path, 'lead', 0), /es planificador/);
  assert.throws(() => removeAgent(path, 'deploy', 2), /tiene 2 tickets abiertos/);
  removeAgent(path, 'seguridad-2', 0);
  assert.deepEqual(loadConfig(path).agents.map((a) => a.id), ['lead', 'deploy']);

  const legacy = join(dir, 'agent-bus.json');
  writeFileSync(legacy, readFileSync(path, 'utf8'));
  assert.throws(() => saveAgent(legacy, { id: 'deploy', name: 'X', description: 'x', prompt: 'x' }, []), /de antes de Foreman/);
});
