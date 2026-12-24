// Tests the Claude Code plugin's MCP bridge exactly as Claude Code runs it: a child process over stdio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.js';
import { seed, DEMO, DEMO_PASSWORD } from '../seed.js';

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin', 'mcp', 'bridge.mjs');
let app, base, dir, proc;
let buf = '', id = 0;
const waiters = {};
const rpc = (method, params) => new Promise(r => { const n = ++id; waiters[n] = r; proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
const call = async (name, args = {}) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { isError: r.isError, data: JSON.parse(r.content[0].text) }; };
const post = (p, body, t) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(body) }).then(r => r.json());

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'carelive-plugin-'));
  seed(join(dir, 'db'));
  app = createApp({ dbFile: join(dir, 'db') });
  base = `http://localhost:${await app.listen(0, '127.0.0.1')}`;
  proc = spawn(process.execPath, [BRIDGE], { env: { ...process.env, CARELIVE_URL: base, CARELIVE_HOME: join(dir, 'home'), CARELIVE_CLIENT_NAME: 'Claude Code' } });
  proc.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters[m.id]?.(m); } });
});
after(async () => { proc.stdin.end(); await app.close(); app.db.close(); rmSync(dir, { recursive: true, force: true }); });

test('plugin bridge: sign in with a code, then use CareLive tools', async () => {
  const init = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2' } })).result;
  assert.equal(init.serverInfo.name, 'carelive');
  // An agent can answer without opening the skill, so the safety rules have to arrive in every chat.
  for (const rule of [/never name or suggest a medicine/i, /aspirin/, /call 911 now/, /wait for the person's yes/]) assert.match(init.instructions, rule);
  const names = (await rpc('tools/list', {})).result.tools.map(t => t.name);
  assert.ok(names.includes('carelive_sign_in') && names.includes('record_medication_administration') && names.includes('log_symptom'));

  assert.equal((await call('get_care_overview')).data.error, 'NOT_SIGNED_IN');
  const start = (await call('carelive_sign_in')).data;
  assert.equal(start.status, 'waiting_for_approval');
  assert.match(start.open_this_link, /\/connect\?code=[A-Z]{4}-[A-Z]{4}$/);

  const session = (await post('/api/login', { email: DEMO.helper, password: DEMO_PASSWORD })).token;
  await post('/api/device/' + start.code, { approve: true, scopes: 'read write' }, session);
  const done = (await call('carelive_sign_in')).data;
  assert.equal(done.status, 'signed_in');
  assert.equal(done.user.name, 'Ben');
  assert.equal(statSync(done.saved_to).mode & 0o777, 0o600, 'credentials readable by the owner only');

  const dose = (await call('get_medication_administration', { medication: 'donepezil' })).data;
  assert.match(dose.dose.note, /earlier than the usual 08:00/);

  // Disconnecting in the app makes the bridge ask to sign in again.
  const me = await fetch(base + '/api/me', { headers: { authorization: 'Bearer ' + session } }).then(r => r.json());
  await fetch(base + '/api/agents/' + me.agents[0].id, { method: 'DELETE', headers: { authorization: 'Bearer ' + session } });
  const after = await call('get_on_duty');
  assert.equal(after.data.error, 'NOT_SIGNED_IN');
  assert.equal((await call('carelive_auth_status')).data.signed_in, false);
});
