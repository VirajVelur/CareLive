// End-to-end test: runs the main care story against a real running server,
// with two caregivers' agents talking to CareLive over MCP. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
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

test('MCP without a token gets 401 pointing to OAuth; the tool list is public', async () => {
  const r = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource"/);
  const names = (await api('/api/mcp/tools')).data.tools.map(t => t.name);
  for (const n of ['get_medication_calendar', 'sync_medication_calendar', 'get_medication_administration', 'record_medication_administration', 'log_symptom', 'save_appointment'])
    assert.ok(names.includes(n), n);
  const { agent } = await connectAgent(DEMO.lead, 'Claude Code');
  const init = await mcp(agent, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'carelive');
  assert.equal(init.result.protocolVersion, '2025-06-18');
});

test('two caregivers, one early dose, no double-dosing', async () => {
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
  assert.deepEqual(rec.data.warnings.filter(w => !/^Filed as/.test(w)), []);   // Asha is on duty: no duty warning (a late-dose note depends on the clock)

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
  // A medication added today has no doses on the days before it existed.
  const from = new Date(); from.setDate(from.getDate() - 3);
  const ymd = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
  const week = (await api(`/api/patients/${p.id}/schedule?from=${ymd}&days=4`, { token: t })).data.doses;
  assert.equal(week.length, 2, JSON.stringify(week.map(d => d.scheduled_for)));
  const first = day[0];
  const g = await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: t, body: { medication_id: m.id, scheduled_for: first.scheduled_for } });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  assert.equal((await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: t, body: { medication_id: m.id, scheduled_for: first.scheduled_for } })).status, 409);
  assert.equal((await api(`/api/doses/${g.data.recorded.administration_id}`, { method: 'DELETE', token: t })).status, 200);
  assert.equal((await api(`/api/patients/${p.id}/schedule`, { token: t })).data.doses[0].status === 'given', false);
});

test('OAuth 2.1 with PKCE: how Claude Duet would connect', async () => {
  const prm = (await api('/.well-known/oauth-protected-resource')).data;
  assert.equal(prm.resource, base + '/mcp');
  const meta = (await api('/.well-known/oauth-authorization-server')).data;
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  // 1. The agent registers itself.
  const reg = await fetch(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude Duet', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const bad = await fetch(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) });
  assert.equal(bad.status, 400);
  // 2. The person sees the consent screen in the web app and approves.
  const verifier = randomBytes(32).toString('base64url');
  const q = { response_type: 'code', client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'xyz', scope: 'read write' };
  const page = await fetch(base + '/oauth/authorize?' + new URLSearchParams(q));
  assert.equal(page.status, 200);
  const wrong = await fetch(base + '/oauth/authorize?' + new URLSearchParams({ ...q, redirect_uri: 'https://evil.example/cb' }));
  assert.equal(wrong.status, 400);
  const session = (await api('/api/login', { method: 'POST', body: { email: DEMO.helper, password: DEMO_PASSWORD } })).data.token;
  assert.equal((await api('/api/oauth/request?' + new URLSearchParams(q), { token: session })).data.client_name, 'Claude Duet');
  const { redirect } = (await api('/api/oauth/decide', { method: 'POST', token: session, body: { request: q, approve: true, scopes: 'read write' } })).data;
  const back = new URL(redirect);
  assert.equal(back.searchParams.get('state'), 'xyz');
  const code = back.searchParams.get('code');
  // 3. The agent swaps the code for tokens (form-encoded, as OAuth clients send it).
  const tok = (body) => fetch(meta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) }).then(async r => ({ status: r.status, data: await r.json() }));
  assert.equal((await tok({ grant_type: 'authorization_code', code, client_id, redirect_uri: q.redirect_uri, code_verifier: 'x'.repeat(43) })).status, 400, 'wrong verifier fails (and burns the code)');
  const again = (await api('/api/oauth/decide', { method: 'POST', token: session, body: { request: q, approve: true } })).data;
  const t1 = await tok({ grant_type: 'authorization_code', code: new URL(again.redirect).searchParams.get('code'), client_id, redirect_uri: q.redirect_uri, code_verifier: verifier });
  assert.equal(t1.status, 200, JSON.stringify(t1.data));
  assert.equal(t1.data.token_type, 'Bearer');
  // 4. It calls MCP as Ben.
  const who = await tool(t1.data.access_token, 'get_on_duty', {});
  assert.equal(who.isError, false);
  // 5. Refresh rotates; the old refresh token stops working.
  const t2 = await tok({ grant_type: 'refresh_token', refresh_token: t1.data.refresh_token, client_id });
  assert.equal(t2.status, 200);
  assert.equal((await tok({ grant_type: 'refresh_token', refresh_token: t1.data.refresh_token, client_id })).status, 400);
  // 6. It shows once under Connected agents, and disconnecting cuts it off.
  const agents = (await api('/api/me', { token: session })).data.agents.filter(a => a.client_name === 'Claude Duet');
  assert.equal(agents.length, 1);
  await api('/api/agents/' + agents[0].id, { method: 'DELETE', token: session });
  const cut = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t2.data.access_token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(cut.status, 401);
  // An agent can't approve agents.
  assert.equal((await api('/api/oauth/decide', { method: 'POST', token: t2.data.access_token, body: { request: q, approve: true } })).status, 401);
});

test('symptom log escalates: watch, call the doctor, emergency', async () => {
  const { agent } = await connectAgent(DEMO.helper, 'Claude Code');
  const mild = (await tool(agent, 'log_symptom', { symptom: 'tired', severity: 'mild' })).data;
  assert.equal(mild.level, 'watch');
  const fall = (await tool(agent, 'log_symptom', { symptom: 'She fell in the hallway', severity: 'mild', notes: 'Got up on her own' })).data;
  assert.equal(fall.level, 'call_doctor');
  assert.match(fall.advice, /Dr\. Rao \(neurology\) \(555-0142\)/);
  const third = await tool(agent, 'log_symptom', { symptom: 'tired', severity: 'mild' });
  assert.equal(third.data.level, 'watch');
  assert.equal((await tool(agent, 'log_symptom', { symptom: 'TIRED', severity: 'mild' })).data.level, 'call_doctor', 'third time in 3 days');
  const em = (await tool(agent, 'log_symptom', { symptom: 'Her face is drooping and speech is slurred', severity: 'moderate' })).data;
  assert.equal(em.level, 'emergency');
  assert.match(em.advice, /^Call 911 now/);
  const feed = (await tool(agent, 'get_recent_activity', {})).data.activity;
  assert.match(feed[0].message, /^EMERGENCY: Ben logged moderate/);
  assert.ok((await tool(agent, 'get_symptoms', {})).data.symptoms.length >= 5);
});

test('appointments and refills', async () => {
  const { agent } = await connectAgent(DEMO.lead, 'Claude Code');
  const list = (await tool(agent, 'get_appointments', {})).data.appointments;
  assert.equal(list[0].title, 'Neurologist: Dr. Rao');
  assert.equal(list[0].escort.name, 'Ben');
  const when = new Date(Date.now() + 5 * 86400e3).toISOString();
  const saved = (await tool(agent, 'save_appointment', { title: 'Blood test', starts_at: when, location: 'Lab' })).data;
  assert.equal(saved.escort, null);
  const changed = (await tool(agent, 'save_appointment', { id: saved.id, escort_email: DEMO.lead })).data;
  assert.equal(changed.escort.name, 'Asha');
  assert.equal(changed.title, 'Blood test');
  const ics = (await api(new URL((await tool(agent, 'sync_medication_calendar', {})).data.subscribe_url).pathname)).data;
  assert.match(ics, /SUMMARY:Margaret: Blood test/);
  const before = (await tool(agent, 'get_care_overview', {})).data.medications.find(m => m.name === 'Lisinopril').supply;
  const after = (await tool(agent, 'record_refill', { medication: 'lisinopril', count: 30 })).data;
  assert.equal(after.supply, before + 30);
});

test('emergency wording, agent limits, symptom checklist, diagnoses and shift calendars', async () => {
  const asha = await connectAgent('asha@example.com', 'Claude (Asha)');
  // Everyday descriptions of emergencies come back as emergencies, even when marked mild.
  for (const d of ['feels like an elephant is sitting on it', "she's throwing up blood", "he's grabbing his throat and can't make any sound", 'her face and lips swelled up', 'he wrote a note saying goodbye'])
    assert.equal((await tool(asha.agent, 'log_symptom', { symptom: d, severity: 'mild' })).data.level, 'emergency', d);
  // An agent token can't change medications or the team through the app's API.
  const p = (await tool(asha.agent, 'list_patients')).data.patients[0];
  assert.equal((await api(`/api/patients/${p.id}/team`, { method: 'POST', token: asha.agent, body: { email: 'x@example.com' } })).status, 403);
  assert.equal((await api(`/api/patients/${p.id}`, { method: 'PUT', token: asha.agent, body: { care_notes: 'x' } })).status, 403);
  // Diagnoses and the checklist.
  const sess = (await api('/api/login', { method: 'POST', body: { email: 'asha@example.com', password: 'carelive-demo-2026' } })).data.token;
  const up = await api(`/api/patients/${p.id}`, { method: 'PUT', token: sess, body: { diagnoses: [{ condition: 'alzheimers', stage: 'Moderate (middle stage)', onset_year: 2021 }] } });
  assert.equal(up.status, 200); assert.match(up.data.patient.diagnoses[0].summary, /Alzheimer's disease, Moderate/);
  const opts = (await api(`/api/patients/${p.id}/symptom-options`, { token: sess })).data;
  assert.ok(opts.symptoms.some(s => s.id === 'wander')); assert.equal(opts.symptoms[0].level, 'emergency');
  const many = (await api(`/api/patients/${p.id}/symptoms`, { method: 'POST', token: sess, body: { entries: [{ code: 'sundown', severity: 'mild' }, { code: 'fever', severity: 'mild', notes: '100.9F' }, { code: 'other', symptom: 'Itchy eyes', severity: 'mild' }] } })).data;
  assert.equal(many.entries.length, 3); assert.equal(many.level, 'call_doctor');
  assert.ok(many.entries[2].emergency_notice);
  // The log keeps when a symptom started, sorts by it, and won't take a time in the future.
  const began = new Date(Date.now() - 5 * 24 * 3600e3).toISOString();
  const late = (await api(`/api/patients/${p.id}/symptoms`, { method: 'POST', token: sess, body: { entries: [{ code: 'other', symptom: 'Hiccups', severity: 'mild', noticed_at: began }] } })).data;
  assert.equal(late.entries[0].noticed_at, began);
  const hist = (await api(`/api/patients/${p.id}/symptoms?days=7`, { token: sess })).data.symptoms;
  assert.equal(hist.at(-1).symptom, 'Hiccups');
  assert.ok(!(await api(`/api/patients/${p.id}/symptoms?days=3`, { token: sess })).data.symptoms.some(s => s.symptom === 'Hiccups'));
  assert.equal((await api(`/api/patients/${p.id}/symptoms`, { method: 'POST', token: sess, body: { entries: [{ code: 'other', symptom: 'Hiccups', severity: 'mild', noticed_at: new Date(Date.now() + 86400e3).toISOString() }] } })).status, 400);
  // A second dose minutes after the first is refused unless confirmed.
  const day = (await api(`/api/patients/${p.id}/schedule?days=2`, { token: sess })).data.doses.filter(d => d.medication === 'Metformin' && d.status !== 'given');
  const r1 = await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: sess, body: { medication: 'Metformin', scheduled_for: day[0].scheduled_for } });
  // An earlier test already gave Metformin minutes ago, so this is refused as too soon.
  assert.equal(r1.data.error, 'TOO_SOON', JSON.stringify(r1.data));
  const r2 = await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: sess, body: { medication: 'Metformin', scheduled_for: day[1].scheduled_for } });
  assert.equal(r2.data.error, 'TOO_SOON');
  assert.equal((await api(`/api/patients/${p.id}/doses`, { method: 'POST', token: sess, body: { medication: 'Metformin', scheduled_for: day[0].scheduled_for, confirm_early: true } })).status, 200);
  // Shift calendars: Ben's planned shift puts its doses on his calendar, not Asha's.
  const benS = (await api('/api/login', { method: 'POST', body: { email: 'ben@example.com', password: 'carelive-demo-2026' } })).data.token;
  const t = new Date(); t.setDate(t.getDate() + 2); t.setHours(7, 0, 0, 0);
  await api(`/api/patients/${p.id}/duty`, { method: 'POST', token: benS, body: { start_at: t.toISOString(), hours: 4 } });
  const cal = async (tok) => { const u = (await api('/api/me', { token: tok })).data.calendar_url; return (await fetch(u)).text(); };
  const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const eight = new Date(t); eight.setHours(8);
  assert.match(await cal(benS), new RegExp(`DTSTART:${stamp(eight)}`));
  assert.doesNotMatch(await cal(sess), new RegExp(`DTSTART:${stamp(eight)}`));
});
