#!/usr/bin/env node
// A fake Cloudflare WARP for the tests: `fake-warp.mjs cli|systemctl|sudo …`, its state in FAKE_WARP_STATE.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_WARP_STATE;
const st = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { service: true, connected: false, sudo: true, log: [] };
const save = () => writeFileSync(file, JSON.stringify(st));
let [mode, ...args] = process.argv.slice(2);
st.log.push(`${mode} ${args.join(' ')}`);
const out = (s, code = 0) => (save(), process.stdout.write(s + '\n'), process.exit(code));

if (mode === 'sudo') {
  if (args[0] !== '-n') out('sudo: only -n here', 1);
  args = args.slice(1);
  if (!st.sudo) out('sudo: a password is required', 1);
  if (args[0] === '-l') out(args.slice(1).join(' '));
  mode = 'systemctl';
  args = args.slice(1);
}
if (mode === 'systemctl') {
  const [action] = args;
  if (action === 'is-active') out(st.service ? 'active' : 'inactive', st.service ? 0 : 3);
  if (action === 'start') (st.service = true), out('');
  if (action === 'stop') (st.service = false), (st.connected = false), out('');
  out('unknown', 1);
}
if (mode === 'cli') {
  const [, action] = args; // --accept-tos <action>
  if (!st.service) out('Error communicating with daemon', 1);
  if (action === 'status') out(`Status update: ${st.connected ? 'Connected' : 'Disconnected'}`);
  if (action === 'connect') (st.connected = true), out('Success');
  if (action === 'disconnect') (st.connected = false), out('Success');
}
out('?', 1);
