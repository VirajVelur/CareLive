#!/usr/bin/env node
// CareLive MCP bridge for local agents (Claude Code). It runs on the person's computer over stdio,
// adds sign-in tools, and forwards every CareLive tool to the server's /mcp endpoint with the
// person's token. No dependencies. Settings: CARELIVE_URL (default http://localhost:4100).
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SERVER = (process.env.CARELIVE_URL || 'http://localhost:4100').replace(/\/+$/, '');
const CLIENT = process.env.CARELIVE_CLIENT_NAME || 'Claude Code';
const DIR = process.env.CARELIVE_HOME || join(homedir(), '.carelive');
const CRED = join(DIR, 'credentials.json');
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// Sent to the agent at the start of every chat. The carelive skill has the full rules, but an agent can
// answer without opening it, so the rules that matter most have to be here too.
const INSTRUCTIONS = `CareLive: a care team's shared medication record. The person is a family caregiver, so these rules cover every question about the patient, even when no CareLive tool is needed.
Medicine: never name or suggest a medicine for them to give or take, not even aspirin or nitroglycerin, and not even as "if she isn't allergic" or "the dispatcher may say". Never say to give, hold, skip or add a dose. Say that the doctor, the pharmacist or the 911 dispatcher decides that. If they ask about an extra dose, say not to give one unless the doctor or pharmacist says to.
Emergency (chest pain, trouble breathing, fainting, a seizure, stroke signs, serious bleeding, choking, face or throat swelling): tell them to call 911 now, first and without conditions. Log it in CareLive after.
Doses: check with get_medication_administration before anyone gives one. Before recording one, say which scheduled dose (its local time) you will record and wait for the person's yes.
Open the carelive skill for the full rules. If a tool says NOT_SIGNED_IN, use carelive_sign_in.`;

const loadCred = () => { try { const c = JSON.parse(readFileSync(CRED, 'utf8')); return c.server === SERVER ? c : null; } catch { return null; } };
const saveCred = (c) => { mkdirSync(DIR, { recursive: true, mode: 0o700 }); writeFileSync(CRED, JSON.stringify(c, null, 2), { mode: 0o600 }); chmodSync(CRED, 0o600); };
let pending = null;   // device sign-in in progress: { device_code, user_code, url, expires }

const LOCAL_TOOLS = [
  {
    name: 'carelive_sign_in',
    title: 'Sign in to CareLive',
    description: 'Connect this agent to the person\'s CareLive account. The first call returns a link and code: show both to the person and ask them to approve it in the CareLive web or iOS app. Then call this again; it waits up to 60 seconds for the approval. Call carelive_auth_status first to see if already signed in.',
    inputSchema: { type: 'object', properties: { restart: { type: 'boolean', description: 'Start over with a new code.' } } },
  },
  {
    name: 'carelive_auth_status',
    title: 'CareLive sign-in status',
    description: 'Whether this agent is signed in to CareLive, as whom, with what permission, and which server.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'carelive_sign_out',
    title: 'Sign out of CareLive',
    description: 'Forget this agent\'s CareLive sign-in on this computer. (To fully revoke it, the person disconnects it in the app too.)',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function remote(method, params, token) {
  const r = await fetch(`${SERVER}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (r.status === 401) { const e = new Error('unauthorized'); e.unauthorized = true; throw e; }
  const data = await r.json();
  if (data.error) throw new Error(data.error.message);
  return data.result;
}
const post = async (path, body) => {
  const r = await fetch(SERVER + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.message || `HTTP ${r.status}`);
  return data;
};
const text = (obj, isError = false) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }], isError });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const unreachable = () => text(`Can't reach the CareLive server at ${SERVER}. Is it running? (cd carelive/server && npm start). Set CARELIVE_URL if it lives somewhere else.`, true);

async function signIn(args) {
  const cred = loadCred();
  if (cred && !args.restart) {
    try { await remote('tools/call', { name: 'list_patients', arguments: {} }, cred.token); return text({ status: 'already_signed_in', user: cred.user, scopes: cred.scopes }); }
    catch (e) { if (!e.unauthorized) return unreachable(); rmSync(CRED, { force: true }); /* revoked: sign in again */ }
  }
  if (!pending || args.restart || Date.now() > pending.expires) {
    let d;
    try { d = await post('/api/device/start', { client_name: CLIENT }); } catch { return unreachable(); }
    pending = { device_code: d.device_code, user_code: d.user_code, url: d.verification_uri_complete, expires: Date.now() + d.expires_in * 1000 };
    // Give the person a moment, but return quickly so the link can be shown right away.
    const r = await waitFor(3000);
    if (r) return r;
    return text({ status: 'waiting_for_approval', open_this_link: pending.url, code: pending.user_code,
      tell_the_person: `Open ${pending.url} and sign in to CareLive. Check the code is ${pending.user_code}, choose what I may do, and press Allow. Tell me when you're done.`,
      next_step: 'After the person approves, call carelive_sign_in again.' });
  }
  const r = await waitFor(60000);
  return r || text({ status: 'still_waiting', open_this_link: pending.url, code: pending.user_code, next_step: 'Ask the person if they approved it, then call carelive_sign_in again. Use restart: true for a new code.' });
}

async function waitFor(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    let p;
    try { p = await post('/api/device/poll', { device_code: pending.device_code }); } catch { return unreachable(); }
    if (p.status === 'approved') {
      saveCred({ server: SERVER, token: p.token, user: p.user, scopes: p.scopes, signed_in_at: new Date().toISOString() });
      pending = null;
      return text({ status: 'signed_in', user: p.user, scopes: p.scopes, saved_to: CRED,
        next_step: p.scopes === 'read' ? 'Signed in with view-only access.' : 'Signed in. Offer to add the medication schedule to their calendar (see the carelive skill).' });
    }
    if (p.status === 'denied') { pending = null; return text({ status: 'denied', message: 'The person denied access. Do not try again unless they ask.' }, true); }
    if (p.status === 'expired') { pending = null; return text({ status: 'expired', message: 'The code expired. Call carelive_sign_in again for a new one.' }, true); }
    await sleep(1500);
  }
  return null;
}

async function callTool(name, args = {}) {
  if (name === 'carelive_sign_in') return signIn(args);
  if (name === 'carelive_auth_status') {
    const c = loadCred();
    return text(c ? { signed_in: true, user: c.user, scopes: c.scopes, server: SERVER, since: c.signed_in_at } : { signed_in: false, server: SERVER, next_step: 'Call carelive_sign_in.' });
  }
  if (name === 'carelive_sign_out') { rmSync(CRED, { force: true }); pending = null; return text({ signed_out: true, note: 'To revoke the access completely, disconnect "' + CLIENT + '" under Connected SI agents in CareLive.' }); }
  const c = loadCred();
  if (!c) return text({ error: 'NOT_SIGNED_IN', message: 'Not signed in to CareLive yet. Call carelive_sign_in first.' }, true);
  try { return await remote('tools/call', { name, arguments: args }, c.token); }
  catch (e) {
    if (!e.unauthorized) return unreachable();
    rmSync(CRED, { force: true });
    return text({ error: 'NOT_SIGNED_IN', message: 'This agent was disconnected from CareLive (or its sign-in ended). Call carelive_sign_in to connect again.' }, true);
  }
}

async function handle(msg) {
  const { id, method, params = {} } = msg;
  const reply = (result) => id !== undefined && id !== null && out({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => id !== undefined && id !== null && out({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return reply({ protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[1],
        capabilities: { tools: {} }, serverInfo: { name: 'carelive', title: 'CareLive', version: '0.1.0' },
        instructions: INSTRUCTIONS });
    case 'ping': return reply({});
    case 'tools/list': {
      let tools = [];
      try { tools = (await (await fetch(`${SERVER}/api/mcp/tools`)).json()).tools; } catch { /* server down: sign-in tools still listed */ }
      return reply({ tools: [...LOCAL_TOOLS, ...tools] });
    }
    case 'tools/call': return reply(await callTool(params.name, params.arguments));
    default:
      if (method?.startsWith('notifications/')) return;
      return fail(-32601, `Method not found: ${method}`);
  }
}

const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  for (const m of Array.isArray(msg) ? msg : [msg]) handle(m).catch(e => out({ jsonrpc: '2.0', id: m.id ?? null, error: { code: -32603, message: e.message } }));
});
rl.on('close', () => process.exit(0));
