// End-to-end test: replays the session 5 demo against a real running server,
// with two caregivers' agents talking to CareLive over MCP. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { seed, DEMO, DEMO_PASSWORD } from '../seed.js';

let app, base, dir;
const api = async (path, { method = 'GET', token, body } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
};
let rpcId = 0;
const mcp = async (token, method, params) => {
  const r = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return (await r.json());
};
const tool = async (token, name, args = {}) => {
  const res = (await mcp(token, 'tools/call', { name, arguments: args })).result;
  return { isError: res.isError, data: JSON.parse(res.content[0].text) };
};

// Sign an agent in the way the plugin does: device code, then the person approves it in the app.
async function connectAgent(email, clientName, scopes = 'read write') {
  const start = (await api('/api/device/start', { method: 'POST', body: { client_name: clientName } })).data;
  assert.equal((await api('/api/device/poll', { method: 'POST', body: { device_code: start.device_code } })).data.status, 'pending');
  const session = (await api('/api/login', { method: 'POST', body: { email, password: DEMO_PASSWORD } })).data.token;
  assert.equal((await api(`/api/device/${start.user_code}`, { token: session })).data.client_name, clientName);
  await api(`/api/device/${start.user_code}`, { method: 'POST', token: session, body: { approve: true, scopes } });
  const done = (await api('/api/device/poll', { method: 'POST', body: { device_code: start.device_code } })).data;
  assert.equal(done.status, 'approved');
  return { agent: done.token, session };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'carelive-test-'));
  const file = join(dir, 'test.db');
  seed(file);
  app = createApp({ dbFile: file });
  base = `http://localhost:${await app.listen(0, '127.0.0.1')}`;
});
after(async () => { await app.close(); app.db.close(); rmSync(dir, { recursive: true, force: true }); });

test('MCP handshake and tool list work without signing in', async () => {
  const init = await mcp(null, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'carelive');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const names = (await mcp(null, 'tools/list', {})).result.tools.map(t => t.name);
  for (const n of ['get_medication_calendar', 'sync_medication_calendar', 'get_medication_administration', 'record_medication_administration'])
    assert.ok(names.includes(n), n);
  const anon = await tool(null, 'list_patients');
  assert.equal(anon.isError, true);
  assert.equal(anon.data.error, 'NOT_SIGNED_IN');
});

test('the session 5 demo: two caregivers, one early dose, no double-dosing', async () => {
  const asha = await connectAgent(DEMO.lead, 'Claude Duet (Asha)');
  const ben = await connectAgent(DEMO.helper, 'Claude Duet (Ben)');

  // 1. Asha's agent sees today's Donepezil is due an hour early, because yesterday's was given early.
  const cal = await tool(asha.agent, 'get_medication_calendar', {});
  const done = cal.data.doses.find(d => d.medication === 'Donepezil' && d.status !== 'given' && !d.projected);
  assert.ok(done, 'a pending Donepezil dose today');
  assert.match(done.note, /1 hour earlier than the usual 08:00/);
  assert.equal(new Date(done.scheduled_for).getHours(), 7);

  // 2. It checks: not given yet.
  const check = await tool(asha.agent, 'get_medication_administration', { medication: 'donepezil', scheduled_for: done.scheduled_for });
  assert.notEqual(check.data.dose.status, 'given');

  // 3. Asha gives it; her agent records it.
  const rec = await tool(asha.agent, 'record_medication_administration', { medication: 'Donepezil', scheduled_for: done.scheduled_for });
  assert.equal(rec.isError, false, JSON.stringify(rec.data));
  assert.equal(rec.data.recorded.given_by.name, 'Asha');
  assert.equal(rec.data.recorded.via, 'agent:Claude Duet (Asha)');
  assert.deepEqual(rec.data.warnings, []);                 // Asha is on duty: no warning

  // 4. Ben's agent is asked "was it already given?" and answers with who and when.
  const benCheck = await tool(ben.agent, 'get_medication_administration', { medication: 'Donepezil', scheduled_for: done.scheduled_for });
  assert.equal(benCheck.data.dose.status, 'given');
  assert.equal(benCheck.data.dose.given_by.name, 'Asha');

  // 5. If Ben's agent tried to record it too, CareLive refuses: no double dose.
  const dup = await tool(ben.agent, 'record_medication_administration', { medication: 'Donepezil', scheduled_for: done.scheduled_for });
  assert.equal(dup.isError, true);
  assert.equal(dup.data.error, 'ALREADY_GIVEN');
  assert.match(dup.data.message, /already given by Asha/);

  // 6. Ben sees it in the shared activity feed too, from the app side.
  const feed = (await api('/api/patients/1/activity', { token: ben.session })).data.activity;
  assert.match(feed[0].message, /Asha gave Donepezil 10 mg .* via Claude Duet \(Asha\)/);
});

test('recording when someone else is on duty warns; low supply warns', async () => {
  const ben = await connectAgent(DEMO.helper, 'Claude Code');
  const today = (await tool(ben.agent, 'get_medication_calendar', {})).data.doses;
  const met = today.find(d => d.medication === 'Metformin' && d.status !== 'given');
  const r = await tool(ben.agent, 'record_medication_administration', { medication: 'metformin', scheduled_for: met.scheduled_for });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.ok(r.data.warnings.some(w => /Asha is on duty right now, not Ben/.test(w)));
  assert.ok(r.data.warnings.some(w => /days? of Metformin left/.test(w)));
});

test('read-only agents cannot record; strangers cannot see the patient', async () => {
  const ro = await connectAgent(DEMO.lead, 'Read-only helper', 'read');
  const r = await tool(ro.agent, 'record_medication_administration', { medication: 'Lisinopril' });
  assert.equal(r.data.error, 'READ_ONLY');
  const stranger = (await api('/api/signup', { method: 'POST', body: { name: 'Eve', email: 'eve@example.com', password: 'longpassword' } })).data.token;
  assert.equal((await api('/api/patients/1', { token: stranger })).status, 403);
  assert.equal((await tool(stranger, 'get_care_overview', { patient: '1' })).data.error, 'NOT_ON_TEAM');
});

test('calendar sync gives a working .ics subscription with reminders', async () => {
  const { agent } = await connectAgent(DEMO.lead, 'Claude Code');
  const sync = (await tool(agent, 'sync_medication_calendar', {})).data;
  assert.match(sync.webcal_url, /^webcal:/);
  assert.ok(sync.events.length > 0);
  const ics = await api(new URL(sync.subscribe_url).pathname);
  assert.equal(ics.status, 200);
  assert.match(ics.data, /BEGIN:VCALENDAR[\s\S]*BEGIN:VEVENT[\s\S]*TRIGGER:-PT10M/);
  assert.ok(ics.data.split('\r\n').every(l => Buffer.byteLength(l) <= 75), 'lines folded');
});

test('apps: sign up, add a patient and medication, give and undo a dose', async () => {
  const t = (await api('/api/signup', { method: 'POST', body: { name: 'Kim', email: 'kim@example.com', password: 'longpassword' } })).data.token;
  const p = (await api('/api/patients', { method: 'POST', token: t, body: { name: 'Dad' } })).data.patient;
  const bad = await api(`/api/patients/${p.id}/medications`, { method: 'POST', token: t, body: { name: 'X', schedule_type: 'fixed', times: ['25:00'] } });
  assert.equal(bad.status, 400);
  const m = (await api(`/api/patients/${p.id}/medications`, { method: 'POST', token: t, body: { name: 'Vitamin D', dose: '1000 IU', schedule_type: 'fixed', times: ['00:00', '23:59'] } })).data;
  assert.equal(m.schedule_text, 'Every day at 00:00 and 23:59');
  const day = (await api(`/api/patients/${p.id}/schedule`, { token: t })).data.doses;
  assert.equal(day.length, 2);
  const first = day[0];
  const g = await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: t, body: { medication_id: m.id, scheduled_for: first.scheduled_for } });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  assert.equal((await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: t, body: { medication_id: m.id, scheduled_for: first.scheduled_for } })).status, 409);
  assert.equal((await api(`/api/doses/${g.data.recorded.administration_id}`, { method: 'DELETE', token: t })).status, 200);
  assert.equal((await api(`/api/patients/${p.id}/schedule`, { token: t })).data.doses[0].status === 'given', false);
});
