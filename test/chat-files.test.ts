import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus, CHAT_FILES } from '../src/bus.ts';
import { filesNote } from '../src/chat.ts';
import { loadConfig } from '../src/config.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-chatfiles-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }] }));
  return new Bus(loadConfig(path));
}

test('chat: los adjuntos se guardan junto a la base de datos, el agente sabe dónde están y se van con la conversación', () => {
  const bus = setup();
  const pdf = { name: '../informe final.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 hola') };
  const png = { name: 'captura.png', type: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
  // Only files, no text: it still goes, titled after the first.
  const c = bus.startChat({ agent: 'lead', body: '', files: [pdf, png] });
  assert.equal(c.title, 'informe final.pdf');
  const m = bus.chat(c.id)[0];
  assert.deepEqual(m.files.map((f) => [f.name, f.type, f.size]), [['informe final.pdf', 'application/pdf', 13], ['captura.png', 'image/png', 4]]);
  assert.ok(m.files[0].path.startsWith(bus.chatFilesDir(c.id)), 'dentro de su carpeta, aunque el nombre intente salir');
  assert.match(m.files[0].path, /\/\d+-1-informe_final\.pdf$/);
  assert.equal(readFileSync(bus.chatFile(m.id, 1).path).length, 4);
  assert.throws(() => bus.chatFile(m.id, 5), /no existe ese adjunto/);
  const note = filesNote(m.files);
  assert.match(note, /La persona adjunta 2 ficheros\. Ábrelos con Read/);
  assert.ok(note.includes(`- informe final.pdf (application/pdf, 1 KB): ${m.files[0].path}`));
  assert.equal(filesNote([]), '');
  // Limits.
  const big = { name: 'enorme.bin', type: '', data: Buffer.alloc(CHAT_FILES.bytes + 1) };
  assert.throws(() => bus.addChat({ conversationId: c.id, author: 'human', body: 'x', files: [big] }), /pasa de 25 MB/);
  assert.throws(() => bus.addChat({ conversationId: c.id, author: 'human', body: 'x', files: Array.from({ length: 11 }, () => png) }), /como mucho 10/);
  assert.throws(() => bus.addChat({ conversationId: c.id, author: 'human', body: ' ' }), /vacío/);
  bus.removeChat(c.id);
  assert.ok(!existsSync(bus.chatFilesDir(c.id)));
});
