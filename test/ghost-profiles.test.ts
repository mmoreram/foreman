import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bus } from '../src/bus.ts';
import { loadConfig } from '../src/config.ts';
import { GhostProfiles, profileToType } from '../src/ghost-profiles.ts';
import { GhostStore } from '../src/ghosts.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'foreman-profiles-'));
  const path = join(dir, 'foreman.json');
  writeFileSync(path, JSON.stringify({ db: 'bus.db', root: dir, planners: ['lead'], agents: [{ id: 'lead', name: 'Lead', description: 'x', prompt: 'x' }] }));
  const config = loadConfig(path);
  return { config, bus: new Bus(config) };
}

const person = (name: string) => ({ name, age: 70, bio: 'Vive sola.', quirk: 'Lee despacio.' });

test('perfiles: crear, editar y borrar', () => {
  const { bus } = setup();
  const profiles = new GhostProfiles(bus);
  const p = profiles.create({ name: 'Mayor', description: 'Jubilada', limitations: ['baja-vision', 'x'] as any });
  assert.deepEqual([p.name, p.description, p.limitations, p.device, p.patience, p.proposed], ['Mayor', 'Jubilada', ['baja-vision'], 'desktop', 30, false]);
  assert.throws(() => profiles.create({ name: ' ' }), /ponle un nombre al perfil/);
  assert.equal(profiles.list().length, 1);
  profiles.remove(p.id);
  assert.equal(profiles.list().length, 0);
});

test('perfiles: «móvil viejo» implica móvil y red lenta, y «poca paciencia» la baja', () => {
  const { bus } = setup();
  const profiles = new GhostProfiles(bus);
  const p = profiles.create({ name: 'Con un móvil viejo', limitations: ['movil-viejo'] });
  assert.deepEqual([...p.limitations].sort(), ['movil', 'movil-viejo', 'red-lenta']);
  assert.deepEqual([p.device, p.network], ['mobile', 'slow']);
  const { profile } = profiles.update(p.id, { limitations: ['movil-viejo', 'poca-paciencia'] });
  assert.equal(profile.patience, 12);
  // Unticked, the fields go back.
  const plain = profiles.update(p.id, { limitations: [] }).profile;
  assert.deepEqual([plain.device, plain.network], ['desktop', 'normal']);
});

test('perfiles: cambiar quién es vacía la reserva; los objetivos no', () => {
  const { bus } = setup();
  const profiles = new GhostProfiles(bus);
  const p = profiles.create({ name: 'Mayor', description: 'Jubilada', goals: [{ goal: 'Pedir cita', success: 'Ve la cita' }] });
  profiles.addPeople(p.id, [person('Rosa'), person('Pilar')]);
  let r = profiles.update(p.id, { goals: [{ goal: 'Ver recetas', success: 'Ve sus recetas' }] });
  assert.deepEqual([r.peopleCleared, r.profile.people.length], [false, 2]);
  r = profiles.update(p.id, { description: 'Jubilada' });
  assert.deepEqual([r.peopleCleared, r.profile.people.length], [false, 2], 'lo mismo no cuenta como cambio');
  r = profiles.update(p.id, { description: 'Otra' });
  assert.deepEqual([r.peopleCleared, r.profile.people.length], [true, 0]);
});

test('perfiles: de perfil a tipo de una tanda', () => {
  const { bus } = setup();
  const profiles = new GhostProfiles(bus);
  const p = profiles.create({ name: 'Mayor', description: 'Jubilada que vive sola', limitations: ['baja-vision'], limits: 'No oye bien', goals: [{ goal: 'Pedir cita', success: 'Ve la cita' }] });
  const t = profileToType(p, 3, null);
  assert.deepEqual([t.name, t.count, t.profileId, t.who, t.knows, t.patterns], ['Mayor', 3, p.id, 'Jubilada que vive sola', '', '']);
  assert.deepEqual(t.goals, p.goals);
  assert.deepEqual(t.limitations, ['baja-vision']);
  assert.match(t.limits, /No oye bien/);
  assert.match(t.limits, /200 %|ve mal/i);
  assert.deepEqual(t.people, []);
  const own = [{ goal: 'Pagar', success: 'Ve «Pagado»' }];
  assert.deepEqual(profileToType(p, 1, own).goals, own);
});

test('perfiles: la tabla aparece en una base de datos de antes', () => {
  const { bus, config } = setup();
  const store = new GhostStore(bus);
  store.create({ title: 'Vieja', note: '', total: 1, status: 'draft' });
  bus.db.exec('DROP TABLE ghost_profiles');
  const again = new Bus(config);
  assert.deepEqual(new GhostProfiles(again).list(), []);
  assert.deepEqual(new GhostStore(again).list().map((s) => s.title), ['Vieja']);
});

test('perfiles: cambiar quién es vacía la reserva aunque se quite a alguien a la vez', () => {
  const { bus } = setup();
  const profiles = new GhostProfiles(bus);
  const p = profiles.create({ name: 'Mayor', description: 'Jubilada' });
  profiles.addPeople(p.id, [person('Rosa'), person('Pilar'), person('Juana')]);
  const r = profiles.update(p.id, { description: 'Otra', people: [person('Rosa'), person('Pilar')] });
  assert.deepEqual([r.peopleCleared, r.profile.people.length], [true, 0]);
  // Without an identity change, removing someone is kept.
  profiles.addPeople(p.id, [person('Ana'), person('Eva')]);
  const kept = profiles.update(p.id, { people: [person('Ana')] });
  assert.deepEqual([kept.peopleCleared, kept.profile.people.map((x) => x.name)], [false, ['Ana']]);
});
