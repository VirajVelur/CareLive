// CareLive web server: REST API for the web and iOS apps, live updates, calendar feed,
// agent sign-in, and the MCP endpoint for AI agents. No dependencies: Node 22.13+ only.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { Care, CareError, bus } from './care.js';
import { makeMcpHandler, PROTOCOL_VERSIONS, TOOLS } from './mcp.js';
import { makeOAuth } from './oauth.js';

const here = dirname(fileURLToPath(import.meta.url));
const AGENT_WRITES = [
  ['POST', /^\/api\/patients\/\d+\/doses$/], ['POST', /^\/api\/patients\/\d+\/duty$/], ['DELETE', /^\/api\/patients\/\d+\/duty$/],
  ['DELETE', /^\/api\/patients\/\d+\/shifts\/\d+$/], ['POST', /^\/api\/patients\/\d+\/symptoms$/],
  ['POST', /^\/api\/patients\/\d+\/appointments$/], ['PUT', /^\/api\/patients\/\d+\/appointments\/\d+$/],
  ['POST', /^\/api\/patients\/\d+\/medications\/\d+\/refill$/],
];

export function createApp({ dbFile = process.env.CARELIVE_DB || join(here, 'data', 'carelive.db'), baseUrl } = {}) {
  const db = openDb(dbFile);
  const care = Care(db);
  let base = baseUrl;                                     // set once we know the port
  const mcpBase = () => base;
  const mcp = makeMcpHandler(care, mcpBase);
  const oauth = makeOAuth(db, mcpBase);

  const send = (res, status, body, headers = {}) => {
    const json = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(json);
  };
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 1e6) { reject(new CareError(413, 'TOO_BIG', 'Request too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      const text = Buffer.concat(chunks).toString();
      if (/application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '')) return resolve(Object.fromEntries(new URLSearchParams(text)));
      try { resolve(JSON.parse(text)); } catch { reject(new CareError(400, 'BAD_JSON', 'Body must be JSON.')); }
    });
    req.on('error', reject);
  });
  const bearer = (req) => (/^Bearer\s+(.+)$/i.exec(req.headers.authorization || '') || [])[1];

  // Routes: [method, pattern, handler(ctx)]. ctx = { req, res, params, body, auth, user, url }
  const routes = [];
  const route = (method, pattern, fn, { auth = true } = {}) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, fn, auth });
  };

  // --- accounts ---
  route('POST', '/api/signup', ({ body }) => {
    const u = care.signup(body);
    return { token: care.issueToken(u.id, 'session', String(body.client || 'web')), user: care.pub(u) };
  }, { auth: false });
  route('POST', '/api/login', ({ body }) => {
    const u = care.login(body);
    return { token: care.issueToken(u.id, 'session', String(body.client || 'web')), user: care.pub(u) };
  }, { auth: false });
  route('POST', '/api/logout', ({ auth }) => { db.prepare('DELETE FROM tokens WHERE token = ?').run(auth.token); return { ok: true }; });
  route('GET', '/api/me', ({ user }) => ({
    user: care.pub(user), patients: care.patientsFor(user), agents: care.agentsFor(user),
    calendar_url: `${mcpBase()}/cal/${user.cal_token}.ics`, team_calendar_url: `${mcpBase()}/cal/${user.cal_token}.ics?view=team`,
  }));

  // --- agent sign-in (device flow) ---
  route('POST', '/api/device/start', ({ body }) => {
    const d = care.deviceStart(body.client_name);
    return { ...d, verification_uri: `${mcpBase()}/connect`, verification_uri_complete: `${mcpBase()}/connect?code=${d.user_code}`, interval: 2 };
  }, { auth: false });
  route('POST', '/api/device/poll', ({ body }) => care.devicePoll(body.device_code), { auth: false });
  route('GET', '/api/device/:code', ({ params }) => care.deviceLookup(params.code));
  route('POST', '/api/device/:code', ({ user, params, body, auth }) => {
    if (auth.kind !== 'session') throw new CareError(403, 'SESSION_ONLY', 'Only a person signed in to the app can approve an agent.');
    return care.deviceDecide(user, params.code, !!body.approve, body.scopes);
  });
  route('DELETE', '/api/agents/:id', ({ user, params }) => { care.revokeAgent(user, params.id); return { ok: true }; });

  // --- patients and team ---
  route('GET', '/api/patients', ({ user }) => ({ patients: care.patientsFor(user) }));
  route('POST', '/api/patients', ({ user, body }) => care.patientDetail(user, care.createPatient(user, body)));
  route('GET', '/api/patients/:pid', ({ user, params }) => care.patientDetail(user, params.pid));
  route('POST', '/api/patients/:pid/team', ({ user, params, body }) => { care.member(user, +params.pid); return care.invite(user, +params.pid, body); });

  // --- medications ---
  route('POST', '/api/patients/:pid/medications', ({ user, params, body }) => care.addMedication(user, +params.pid, body));
  route('PUT', '/api/patients/:pid/medications/:mid', ({ user, params, body }) => care.updateMedication(user, +params.pid, params.mid, body));
  route('DELETE', '/api/patients/:pid/medications/:mid', ({ user, params }) => { care.removeMedication(user, +params.pid, params.mid); return { ok: true }; });

  // --- schedule and doses ---
  route('GET', '/api/patients/:pid/schedule', ({ user, params, url }) => care.schedule(user, params.pid, { from: url.searchParams.get('from') || undefined, days: url.searchParams.get('days') || 1 }));
  route('GET', '/api/patients/:pid/dose', ({ user, params, url }) => care.getDose(user, params.pid, Object.fromEntries(url.searchParams)));
  route('POST', '/api/patients/:pid/doses', ({ user, params, body, auth }) => care.recordDose(user, params.pid, body, auth.kind === 'agent' ? `agent:${auth.client_name}` : (auth.client_name || 'app')));
  route('DELETE', '/api/doses/:id', ({ user, params }) => { care.undoDose(user, params.id); return { ok: true }; });

  // --- duty ---
  route('POST', '/api/patients/:pid/duty', ({ user, params, body }) => ({ on_duty: care.startShift(user, params.pid, body) }));
  route('DELETE', '/api/patients/:pid/duty', ({ user, params }) => ({ on_duty: care.endShift(user, params.pid) }));
  route('GET', '/api/patients/:pid/shifts', ({ user, params, url }) => care.listShifts(user, params.pid, { days: url.searchParams.get('days') || 7 }));
  route('DELETE', '/api/patients/:pid/shifts/:sid', ({ user, params }) => care.dropShift(user, params.pid, params.sid));
  route('GET', '/api/conditions', () => ({ conditions: care.conditions() }), { auth: false });
  route('GET', '/api/patients/:pid/symptom-options', ({ user, params }) => care.symptomOptions(user, params.pid));
  route('GET', '/api/patients/:pid/condition-info', ({ user, params }) => care.conditionInfo(user, params.pid));

  // --- patient profile, refills ---
  route('PUT', '/api/patients/:pid', ({ user, params, body }) => care.updatePatient(user, params.pid, body));
  route('POST', '/api/patients/:pid/medications/:mid/refill', ({ user, params, body }) => care.recordRefill(user, params.pid, { medication_id: params.mid, count: body.count }));

  // --- appointments ---
  route('GET', '/api/patients/:pid/appointments', ({ user, params, url }) => ({ appointments: care.listAppointments(user, params.pid, { from: url.searchParams.get('from') || undefined, days: url.searchParams.get('days') || 60 }) }));
  route('POST', '/api/patients/:pid/appointments', ({ user, params, body }) => care.saveAppointment(user, params.pid, body));
  route('PUT', '/api/patients/:pid/appointments/:aid', ({ user, params, body }) => care.saveAppointment(user, params.pid, body, params.aid));
  route('DELETE', '/api/patients/:pid/appointments/:aid', ({ user, params }) => { care.deleteAppointment(user, params.pid, params.aid); return { ok: true }; });

  // --- symptoms ---
  route('GET', '/api/patients/:pid/symptoms', ({ user, params, url }) => ({ symptoms: care.listSymptoms(user, params.pid, { days: url.searchParams.get('days') || 14 }) }));
  route('POST', '/api/patients/:pid/symptoms', ({ user, params, body, auth }) => care.logSymptom(user, params.pid, body, auth.kind === 'agent' ? `agent:${auth.client_name}` : (auth.client_name || 'app')));

  // --- OAuth consent (called by the web app's approval screen) ---
  route('GET', '/api/oauth/request', ({ url }) => oauth.checkRequest(Object.fromEntries(url.searchParams)));
  route('POST', '/api/oauth/decide', ({ user, body, auth }) => {
    if (auth.kind !== 'session') throw new CareError(403, 'SESSION_ONLY', 'Only a person signed in to the app can approve an agent.');
    return oauth.decide(user, body.request || {}, !!body.approve, body.scopes);
  });

  // --- the MCP tool list, public, so the plugin can show tools before sign-in ---
  route('GET', '/api/mcp/tools', () => ({ tools: TOOLS }), { auth: false });

  // --- activity ---
  route('GET', '/api/patients/:pid/activity', ({ user, params, url }) => ({ activity: care.activity(user, params.pid, url.searchParams.get('limit')) }));

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    try {
      // OAuth 2.1 discovery and endpoints (open to any origin: agents call these from their own servers).
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version' };
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, POST, OPTIONS' }); return res.end(); }
      if (req.method === 'GET' && /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path)) return send(res, 200, oauth.resourceMetadata(), cors);
      if (req.method === 'GET' && /^\/\.well-known\/(oauth-authorization-server|openid-configuration)$/.test(path)) return send(res, 200, oauth.serverMetadata(), cors);
      if (req.method === 'POST' && path === '/oauth/register') return send(res, 201, oauth.register(await readBody(req)), cors);
      if (req.method === 'POST' && path === '/oauth/token') return send(res, 200, oauth.token(await readBody(req)), { ...cors, 'cache-control': 'no-store' });
      if (req.method === 'POST' && path === '/oauth/revoke') return send(res, 200, oauth.revoke(await readBody(req)), cors);

      // MCP endpoint (Streamable HTTP transport, JSON response mode, stateless). Requires a bearer token;
      // without one it answers 401 and points to the OAuth metadata, as the MCP spec says.
      if (path === '/mcp') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST for MCP.' }, { allow: 'POST', ...cors });
        const pv = req.headers['mcp-protocol-version'];
        if (pv && !PROTOCOL_VERSIONS.includes(pv)) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `Unsupported MCP protocol version ${pv}` } }, cors);
        const auth = care.authenticate(bearer(req));
        if (!auth) return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sign in to CareLive first.' } },
          { ...cors, 'www-authenticate': `Bearer resource_metadata="${mcpBase()}/.well-known/oauth-protected-resource", scope="read write"` });
        const body = await readBody(req);
        if (Array.isArray(body)) {
          const out = (await Promise.all(body.map(m => mcp.handle(m, auth)))).filter(Boolean);
          return out.length ? send(res, 200, out, cors) : (res.writeHead(202, cors), res.end());
        }
        const out = await mcp.handle(body, auth);
        return out ? send(res, 200, out, cors) : (res.writeHead(202, cors), res.end());
      }

      // Live updates (Server-Sent Events). EventSource can't send headers, so the token comes as ?token=.
      if (path === '/api/stream' && req.method === 'GET') {
        const auth = care.authenticate(url.searchParams.get('token'));
        if (!auth) return send(res, 401, { error: 'NOT_SIGNED_IN', message: 'Sign in first.' });
        const mine = () => new Set(care.patientsFor(auth.user).map(p => p.id));
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(': connected\n\n');
        const onAct = (a) => {
          if (!care.authenticate(url.searchParams.get('token'))) { bus.off('activity', onAct); clearInterval(ping); return res.end(); }   // disconnected: stop listening
          if (mine().has(a.patient_id)) res.write(`event: activity\ndata: ${JSON.stringify(a)}\n\n`);
        };
        bus.on('activity', onAct);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { bus.off('activity', onAct); clearInterval(ping); });
        return;
      }

      // Calendar subscription feed: /cal/<secret>.ics
      const cal = /^\/cal\/([\w-]+)\.ics$/.exec(path);
      if (cal && req.method === 'GET') {
        const ics = care.calendarFor(cal[1], url.searchParams.get('view') === 'team' ? 'team' : 'mine');
        if (!ics) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(ics);
      }

      if (path.startsWith('/api/')) {
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(path);
          if (!m) continue;
          const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          const auth = care.authenticate(bearer(req));
          if (r.auth && !auth) return send(res, 401, { error: 'NOT_SIGNED_IN', message: 'Sign in first.' });
          if (auth?.kind === 'agent' && req.method !== 'GET' && !auth.scopes.includes('write'))
            return send(res, 403, { error: 'READ_ONLY', message: 'This agent has read-only access.' });
          // "See and record doses" means exactly what the approval screen says: doses, shifts, symptoms,
          // appointments and refills. Medications, the patient profile, the team and other agents stay with people.
          if (auth?.kind === 'agent' && req.method !== 'GET' && !AGENT_WRITES.some(([m, re]) => m === req.method && re.test(path)))
            return send(res, 403, { error: 'PEOPLE_ONLY', message: 'Agents cannot do this. Ask the person to do it in the CareLive app.' });
          const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
          const out = await r.fn({ req, res, params, body, auth, user: auth?.user, url });
          return send(res, 200, out ?? { ok: true });
        }
        return send(res, 404, { error: 'NOT_FOUND', message: 'No such API route.' });
      }

      // Static web app. /connect is the agent-approval page inside the same app.
      if (req.method === 'GET' && path === '/oauth/authorize') {
        try { oauth.checkRequest(Object.fromEntries(url.searchParams)); }
        catch (e) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(`CareLive can't connect this agent: ${e.message}`); }
      }
      if (req.method === 'GET') {
        const file = ['/', '/connect', '/oauth/authorize'].includes(path) ? 'index.html' : path.slice(1);
        if (file.includes('..')) { res.writeHead(400); return res.end(); }
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
        try {
          const data = await readFile(join(here, 'public', file));
          res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
          return res.end(data);
        } catch { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
      }
      send(res, 404, { error: 'NOT_FOUND' });
    } catch (e) {
      if (e instanceof CareError) return send(res, e.status, { error: e.code, message: e.message, ...e.extra }, path.startsWith('/oauth/') ? { 'access-control-allow-origin': '*' } : {});
      console.error(e);
      send(res, 500, { error: 'SERVER_ERROR', message: 'Something went wrong on the server.' });
    }
  }

  const server = createServer(handle);
  return {
    server, care, db,
    listen(port = 4100, host = '0.0.0.0') {
      return new Promise((resolve) => server.listen(port, host, () => {
        const p = server.address().port;
        base = base || process.env.CARELIVE_PUBLIC_URL || `http://localhost:${p}`;
        resolve(p);
      }));
    },
    close() { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const port = await app.listen(Number(process.env.PORT) || 4100);
  console.log(`CareLive running at http://localhost:${port}  (MCP endpoint: http://localhost:${port}/mcp)`);
}
