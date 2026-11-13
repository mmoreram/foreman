import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findChrome } from '../src/browser.ts';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { tools } from '../src/mcp.ts';
import { ticket } from './helpers.ts';

test('navegador: solo lo tiene quien lleva browser, prueba una página y deja la captura en el ticket', { skip: !findChrome() && 'sin Chrome en esta máquina' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-browser-test-'));
  writeFileSync(
    join(dir, 'pagina.html'),
    `<html><head><title>Alta</title></head><body><input id="email" placeholder="Email"><button onclick="document.getElementById('ok').textContent='Hola, '+document.getElementById('email').value; fetch('nada.json')">Entrar</button><p id="ok"></p><script>console.error('cuidado')</script></body></html>`,
  );
  const path = join(dir, 'foreman.json');
  writeFileSync(
    path,
    JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }, { id: 'qa', name: 'QA', description: 'x', prompt: 'x', browser: true }] }),
  );
  const bus = new Bus(loadConfig(path));
  const t = ticket(bus, { from: 'human', to: 'qa' });
  assert.ok(!tools(bus, { agent: 'lead', ticketId: t.id }).some((x) => x.name === 'browse'));
  const browse = tools(bus, { agent: 'qa', ticketId: t.id }).find((x) => x.name === 'browse')!;
  const out = await browse.run!({
    url: `file://${join(dir, 'pagina.html')}`,
    steps: [
      { action: 'fill', target: 'text=Email', value: 'ana@x.es' },
      { action: 'click', target: 'text=Entrar' },
      { action: 'wait_for', target: 'text=Hola, ana@x.es' },
      { action: 'click', target: '#no-existe' },
      { action: 'click', target: 'text=Entrar' },
    ],
    screenshot_note: 'El alta después de entrar',
  });
  assert.match(out, /Página: Alta/);
  assert.match(out, /3\. ha aparecido «text=Hola, ana@x\.es»/);
  assert.match(out, /4\. ✗ no encuentro «#no-existe»[\s\S]*paro aquí/);
  assert.doesNotMatch(out, /^- 5\./m);
  assert.match(out, /console\.error: cuidado/);
  assert.match(out, /Texto visible:\n[\s\S]*Hola, ana@x\.es/);
  const note = bus.messages(t.id).find((m) => m.images.length)!;
  assert.match(note.body, /El alta después de entrar/);
  assert.ok(existsSync(note.images[0].path));
  await assert.rejects(browse.run!({ url: 'ftp://x' }), /http:\/\/, https:\/\/ o file:\/\//);
});
