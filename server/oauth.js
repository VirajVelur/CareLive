// OAuth 2.1 for the MCP endpoint, as the MCP authorization spec describes:
// protected-resource metadata → authorization-server metadata → dynamic client registration →
// authorization code with PKCE (S256), where the person approves in the CareLive web app → tokens.
// This is what lets cloud agents such as Claude Duet connect to CareLive as a custom connector.
import { createHash } from 'node:crypto';
import { CareError } from './care.js';
import { now, newToken } from './db.js';

const ACCESS_TTL = 3600;             // seconds
const CODE_TTL = 5 * 60e3;           // ms

export function makeOAuth(db, getBase) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const oauthErr = (status, error, description) => new CareError(status, error, description, { error, error_description: description });

  const resourceMetadata = () => ({
    resource: `${getBase()}/mcp`,
    authorization_servers: [getBase()],
    scopes_supported: ['read', 'write'],
    bearer_methods_supported: ['header'],
    resource_name: 'CareLive',
  });

  const serverMetadata = () => ({
    issuer: getBase(),
    authorization_endpoint: `${getBase()}/oauth/authorize`,
    token_endpoint: `${getBase()}/oauth/token`,
    registration_endpoint: `${getBase()}/oauth/register`,
    revocation_endpoint: `${getBase()}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'write'],
  });

  // Redirects must be HTTPS, or http on this machine (for local tools).
  const okRedirect = (u) => {
    try { const x = new URL(u); return x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname)) || /^[a-z][a-z0-9+.-]*:$/.test(x.protocol) && !['http:', 'javascript:', 'data:', 'file:'].includes(x.protocol); }
    catch { return false; }
  };

  function register(body) {
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!uris.length || !uris.every(okRedirect)) throw oauthErr(400, 'invalid_redirect_uri', 'redirect_uris must be https URLs (or http://localhost).');
    const client_name = String(body.client_name || 'SI agent').slice(0, 80);
    const client_id = 'cl_' + newToken(16);
    run('INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?,?,?,?)', client_id, client_name, JSON.stringify(uris), now());
    return { client_id, client_name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_id_issued_at: Math.floor(Date.now() / 1000) };
  }

  // Checks an authorization request. Errors here are shown to the person, never redirected.
  function checkRequest(q) {
    const c = one('SELECT * FROM oauth_clients WHERE client_id = ?', String(q.client_id ?? ''));
    if (!c) throw new CareError(400, 'invalid_client', 'This agent is not registered with CareLive. Try connecting it again.');
    if (!JSON.parse(c.redirect_uris).includes(q.redirect_uri)) throw new CareError(400, 'invalid_request', "The agent's return address doesn't match what it registered.");
    if (q.response_type !== 'code') throw new CareError(400, 'unsupported_response_type', 'Only response_type=code is supported.');
    if (!q.code_challenge || q.code_challenge_method !== 'S256') throw new CareError(400, 'invalid_request', 'PKCE with S256 is required.');
    return { client_name: c.client_name, redirect_host: new URL(q.redirect_uri).host || q.redirect_uri, requested_scope: String(q.scope || 'read write') };
  }

  function decide(user, q, approve, scopes) {
    checkRequest(q);
    const back = new URL(q.redirect_uri);
    if (q.state) back.searchParams.set('state', q.state);
    if (!approve) { back.searchParams.set('error', 'access_denied'); return { redirect: back.toString() }; }
    const scope = scopes === 'read' || !String(q.scope || 'read write').includes('write') ? 'read' : 'read write';
    const code = newToken(24);
    run('INSERT INTO oauth_codes (code, client_id, user_id, redirect_uri, code_challenge, scopes, expires_at) VALUES (?,?,?,?,?,?,?)',
      code, q.client_id, user.id, q.redirect_uri, q.code_challenge, scope, new Date(Date.now() + CODE_TTL).toISOString());
    back.searchParams.set('code', code);
    back.searchParams.set('iss', getBase());
    return { redirect: back.toString() };
  }

  function issue(clientId, userId, scopes) {
    const c = one('SELECT * FROM oauth_clients WHERE client_id = ?', clientId);
    run("DELETE FROM tokens WHERE oauth_client_id = ? AND user_id = ? AND expires_at < ?", clientId, userId, now());
    const access = newToken();
    run(`INSERT INTO tokens (token, user_id, kind, client_name, scopes, created_at, expires_at, oauth_client_id) VALUES (?,?,'agent',?,?,?,?,?)`,
      access, userId, c.client_name, scopes, now(), new Date(Date.now() + ACCESS_TTL * 1000).toISOString(), clientId);
    const refresh = 'rt_' + newToken(32);
    run('INSERT INTO oauth_refresh (token, client_id, user_id, scopes, created_at) VALUES (?,?,?,?,?)', refresh, clientId, userId, scopes, now());
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope: scopes };
  }

  function token(b) {
    if (b.grant_type === 'authorization_code') {
      const c = one('SELECT * FROM oauth_codes WHERE code = ?', String(b.code ?? ''));
      if (c) run('DELETE FROM oauth_codes WHERE code = ?', c.code);            // one use only
      if (!c || new Date(c.expires_at) < new Date()) throw oauthErr(400, 'invalid_grant', 'The code is wrong, used or expired.');
      if (b.client_id && b.client_id !== c.client_id) throw oauthErr(400, 'invalid_grant', 'The code was issued to another client.');
      if (b.redirect_uri && b.redirect_uri !== c.redirect_uri) throw oauthErr(400, 'invalid_grant', 'redirect_uri does not match.');
      const verifier = String(b.code_verifier ?? '');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (verifier.length < 43 || challenge !== c.code_challenge) throw oauthErr(400, 'invalid_grant', 'PKCE check failed.');
      return issue(c.client_id, c.user_id, c.scopes);
    }
    if (b.grant_type === 'refresh_token') {
      const r = one('SELECT * FROM oauth_refresh WHERE token = ?', String(b.refresh_token ?? ''));
      if (!r || (b.client_id && b.client_id !== r.client_id)) throw oauthErr(400, 'invalid_grant', 'Unknown refresh token.');
      run('DELETE FROM oauth_refresh WHERE token = ?', r.token);           // rotate
      return issue(r.client_id, r.user_id, r.scopes);
    }
    throw oauthErr(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }

  function revoke(b) {
    const t = String(b.token ?? '');
    const r = one('SELECT * FROM oauth_refresh WHERE token = ?', t);
    if (r) { run('DELETE FROM oauth_refresh WHERE client_id = ? AND user_id = ?', r.client_id, r.user_id); run('DELETE FROM tokens WHERE oauth_client_id = ? AND user_id = ?', r.client_id, r.user_id); }
    else run('DELETE FROM tokens WHERE token = ? AND oauth_client_id IS NOT NULL', t);
    return {};
  }

  return { resourceMetadata, serverMetadata, register, checkRequest, decide, token, revoke };
}
