// CareLive core rules. The REST API (web + iOS apps) and the MCP server (SI agents) both call these
// functions, so a person and their agent always get exactly the same checks.
import { EventEmitter } from 'node:events';
import { now, newToken, hashPassword, checkPassword } from './db.js';
import { CONDITIONS, checklistFor, findSymptom, catalog, medlinePlus, OTHER_NOTICE } from './conditions.js';

export const bus = new EventEmitter();
bus.setMaxListeners(0);

export class CareError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status; this.code = code; this.extra = extra;
  }
}

const HOUR = 3600e3, MIN = 60e3;
const OVERDUE_AFTER = 60 * MIN;   // a dose turns "overdue" an hour after its time
const DUE_BEFORE = 30 * MIN;      // and shows as "due" from half an hour before

export const Care = (db) => {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  // ---------- people and sign-in ----------
  const pub = (u) => u && ({ id: u.id, name: u.name, email: u.email });

  function signup({ name, email, password }) {
    name = String(name ?? '').trim(); email = String(email ?? '').trim().toLowerCase();
    if (!name) throw new CareError(400, 'BAD_INPUT', 'Name is required.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new CareError(400, 'BAD_INPUT', 'Enter a valid email.');
    if (String(password ?? '').length < 8) throw new CareError(400, 'BAD_INPUT', 'Password must be at least 8 characters.');
    if (one('SELECT id FROM users WHERE email = ?', email)) throw new CareError(409, 'EMAIL_TAKEN', 'An account with that email already exists.');
    const r = run('INSERT INTO users (name, email, pw_hash, cal_token, created_at) VALUES (?,?,?,?,?)',
      name, email, hashPassword(password), newToken(18), now());
    const id = Number(r.lastInsertRowid);
    // Join any care teams this email was invited to.
    for (const inv of all('SELECT * FROM invites WHERE email = ?', email)) {
      run('INSERT OR IGNORE INTO team (patient_id, user_id, role) VALUES (?,?,?)', inv.patient_id, id, inv.role);
      run('DELETE FROM invites WHERE patient_id = ? AND email = ?', inv.patient_id, email);
      // No email is sent, so CareLive cannot prove the address is theirs: ask the lead to check.
      log(inv.patient_id, id, 'team', `${name} joined the care team with the invite sent to ${email}. Team lead: make sure this is the person you invited.`);
    }
    return one('SELECT * FROM users WHERE id = ?', id);
  }

  function login({ email, password }) {
    const u = one('SELECT * FROM users WHERE email = ?', String(email ?? '').trim().toLowerCase());
    if (!u || !checkPassword(String(password ?? ''), u.pw_hash)) throw new CareError(401, 'BAD_LOGIN', 'Email or password is wrong.');
    return u;
  }

  function issueToken(userId, kind, clientName, scopes = 'read write') {
    const token = newToken();
    run('INSERT INTO tokens (token, user_id, kind, client_name, scopes, created_at) VALUES (?,?,?,?,?,?)',
      token, userId, kind, clientName, scopes, now());
    return token;
  }

  // Returns { user, kind, client_name, scopes } or null.
  function authenticate(token) {
    if (!token) return null;
    const t = one('SELECT * FROM tokens WHERE token = ?', token);
    if (!t) return null;
    if (t.expires_at && new Date(t.expires_at) < new Date()) return null;
    run('UPDATE tokens SET last_used_at = ? WHERE token = ?', now(), token);
    const user = one('SELECT * FROM users WHERE id = ?', t.user_id);
    return { user, kind: t.kind, client_name: t.client_name, scopes: t.scopes.split(' '), token };
  }

  // ---------- agent device sign-in ----------
  function deviceStart(clientName) {
    const alphabet = 'BCDFGHJKLMNPQRSTVWXZ';
    let user_code;
    do {
      user_code = Array.from({ length: 8 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
      user_code = user_code.slice(0, 4) + '-' + user_code.slice(4);
    } while (one('SELECT 1 FROM device_codes WHERE user_code = ?', user_code));
    const device_code = newToken();
    run('INSERT INTO device_codes (device_code, user_code, client_name, status, created_at, expires_at) VALUES (?,?,?,?,?,?)',
      device_code, user_code, String(clientName || 'SI agent').slice(0, 80), 'pending', now(), new Date(Date.now() + 15 * MIN).toISOString());
    return { device_code, user_code, expires_in: 900 };
  }

  function deviceLookup(userCode) {
    const d = one('SELECT * FROM device_codes WHERE user_code = ?', String(userCode ?? '').trim().toUpperCase());
    if (!d || new Date(d.expires_at) < new Date()) throw new CareError(404, 'CODE_NOT_FOUND', 'That code is wrong or has expired. Ask your agent for a new one.');
    if (d.status !== 'pending') throw new CareError(409, 'CODE_USED', 'That code has already been used.');
    return { user_code: d.user_code, client_name: d.client_name };
  }

  function deviceDecide(user, userCode, approve, scopes) {
    deviceLookup(userCode);
    if (!approve) { run("UPDATE device_codes SET status = 'denied' WHERE user_code = ?", userCode.toUpperCase()); return { status: 'denied' }; }
    const d = one('SELECT * FROM device_codes WHERE user_code = ?', userCode.toUpperCase());
    const scope = scopes === 'read' ? 'read' : 'read write';
    const token = issueToken(user.id, 'agent', d.client_name, scope);
    run("UPDATE device_codes SET status = 'approved', user_id = ?, token = ? WHERE device_code = ?", user.id, token, d.device_code);
    return { status: 'approved', client_name: d.client_name, scopes: scope };
  }

  function devicePoll(deviceCode) {
    const d = one('SELECT * FROM device_codes WHERE device_code = ?', String(deviceCode ?? ''));
    if (!d) throw new CareError(404, 'CODE_NOT_FOUND', 'Unknown device code.');
    if (d.status === 'pending' && new Date(d.expires_at) < new Date()) return { status: 'expired' };
    if (d.status === 'approved') {
      run("UPDATE device_codes SET status = 'collected' WHERE device_code = ?", deviceCode);
      const t = one('SELECT * FROM tokens WHERE token = ?', d.token);
      return { status: 'approved', token: d.token, scopes: t.scopes, user: pub(one('SELECT * FROM users WHERE id = ?', d.user_id)) };
    }
    return { status: d.status };
  }

  // Device-code agents (one token each) and OAuth agents (one row per client, however many tokens it has rotated through).
  const agentsFor = (user) => [
    ...all("SELECT token, client_name, scopes, created_at, last_used_at FROM tokens WHERE user_id = ? AND kind = 'agent' AND oauth_client_id IS NULL ORDER BY created_at DESC", user.id)
      .map(({ token, ...t }) => ({ ...t, id: token.slice(0, 8), method: 'code' })),
    ...all(`SELECT c.client_id, c.client_name, MAX(r.scopes) scopes, MIN(r.created_at) created_at,
              (SELECT MAX(last_used_at) FROM tokens t WHERE t.oauth_client_id = c.client_id AND t.user_id = r.user_id) last_used_at
            FROM oauth_refresh r JOIN oauth_clients c ON c.client_id = r.client_id WHERE r.user_id = ? GROUP BY c.client_id`, user.id)
      .map(({ client_id, ...t }) => ({ ...t, id: client_id, method: 'oauth' })),
  ];
  function revokeAgent(user, id) {
    id = String(id);
    let n = 0;
    if (id.startsWith('cl_')) {
      n += run('DELETE FROM oauth_refresh WHERE user_id = ? AND client_id = ?', user.id, id).changes;
      n += run('DELETE FROM tokens WHERE user_id = ? AND oauth_client_id = ?', user.id, id).changes;
    } else n = run("DELETE FROM tokens WHERE user_id = ? AND kind = 'agent' AND oauth_client_id IS NULL AND substr(token,1,8) = ?", user.id, id).changes;
    if (!n) throw new CareError(404, 'NOT_FOUND', 'No such connected agent.');
  }

  // ---------- patients and team ----------
  const patientsFor = (user) => all(`SELECT p.id, p.name, p.notes, t.role FROM patients p JOIN team t ON t.patient_id = p.id
                                    WHERE t.user_id = ? ORDER BY p.name`, user.id);

  function member(user, pid) {
    const row = one('SELECT role FROM team WHERE patient_id = ? AND user_id = ?', Number(pid), user.id);
    if (!row) throw new CareError(403, 'NOT_ON_TEAM', 'You are not on the care team for this person.');
    return row.role;
  }

  // For agents: accept a patient id or name, or nothing when the person cares for exactly one patient.
  function resolvePatient(user, ref) {
    const list = patientsFor(user);
    if (ref === undefined || ref === null || ref === '') {
      if (list.length === 1) return list[0].id;
      if (!list.length) throw new CareError(404, 'NO_PATIENTS', 'You are not on any care team yet.');
      throw new CareError(400, 'WHICH_PATIENT', `You care for several people; say which: ${list.map(p => `${p.name} (id ${p.id})`).join(', ')}.`);
    }
    const hit = list.find(p => String(p.id) === String(ref)) || list.find(p => p.name.toLowerCase().includes(String(ref).toLowerCase()));
    if (!hit) throw new CareError(404, 'NOT_ON_TEAM', `No patient matching "${ref}" on your care teams.`);
    return hit.id;
  }

  // Optional diagnoses, each with the sub-questions for that condition (stage, year symptoms started…).
  function cleanDiagnoses(list) {
    if (list === undefined || list === null) return undefined;
    if (typeof list === 'string') { try { list = JSON.parse(list || '[]'); } catch { throw new CareError(400, 'BAD_INPUT', 'diagnoses must be a list.'); } }
    if (!Array.isArray(list)) throw new CareError(400, 'BAD_INPUT', 'diagnoses must be a list.');
    if (list.length > 8) throw new CareError(400, 'BAD_INPUT', 'At most 8 diagnoses.');
    const out = [];
    for (const d of list) {
      const key = String(d?.condition ?? '');
      if (key !== 'other' && out.some(x => x.condition === key)) continue;
      if (key === 'other') {
        const name = String(d.name ?? '').trim().slice(0, 80);
        if (!name) throw new CareError(400, 'BAD_INPUT', 'Name the other diagnosis.');
        out.push({ condition: 'other', name }); continue;
      }
      const c = CONDITIONS[key];
      if (!c) throw new CareError(400, 'BAD_INPUT', `Unknown diagnosis "${key}". Use one of: ${Object.keys(CONDITIONS).join(', ')}, or "other" with a name.`);
      const clean = { condition: key };
      for (const f of c.details) {
        const v = d[f.key];
        if (v === undefined || v === null || v === '') continue;
        if (f.options && !f.options.includes(String(v))) throw new CareError(400, 'BAD_INPUT', `${c.name}: ${f.label} must be one of ${f.options.join(', ')}.`);
        if (f.type === 'year') {
          const y = Number(v);
          if (!(Number.isInteger(y) && y >= 1900 && y <= new Date().getFullYear())) throw new CareError(400, 'BAD_INPUT', `${c.name}: ${f.label} must be a year like 2021.`);
          clean[f.key] = y;
        } else clean[f.key] = String(v).trim().slice(0, 80);
      }
      out.push(clean);
    }
    return out;
  }
  const diagnosesOf = (pid) => JSON.parse(one('SELECT diagnoses FROM patients WHERE id = ?', pid)?.diagnoses || '[]');
  const diagView = (list) => list.map(d => {
    const c = CONDITIONS[d.condition];
    const extra = c ? c.details.filter(f => d[f.key] !== undefined).map(f => f.type === 'year' ? `since ${d[f.key]}` : d[f.key]) : [];
    return { ...d, name: c ? c.name : d.name, summary: [c ? c.name : d.name, ...extra].join(', ') };
  });

  function createPatient(user, { name, notes = '', diagnoses }) {
    name = String(name ?? '').trim();
    if (!name) throw new CareError(400, 'BAD_INPUT', 'Patient name is required.');
    const dx = cleanDiagnoses(diagnoses) || [];
    const id = Number(run('INSERT INTO patients (name, notes, diagnoses, created_at) VALUES (?,?,?,?)', name, String(notes), JSON.stringify(dx), now()).lastInsertRowid);
    run("INSERT INTO team (patient_id, user_id, role) VALUES (?,?,'lead')", id, user.id);
    log(id, user.id, 'team', `${user.name} started a care team for ${name}.`);
    return id;
  }

  function invite(user, pid, { email, role = 'caregiver' }) {
    if (member(user, pid) !== 'lead') throw new CareError(403, 'LEAD_ONLY', 'Only the team lead can add caregivers.');
    email = String(email ?? '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new CareError(400, 'BAD_INPUT', 'Enter a valid email.');
    role = role === 'lead' ? 'lead' : 'caregiver';
    const u = one('SELECT * FROM users WHERE email = ?', email);
    if (u) {
      run('INSERT OR IGNORE INTO team (patient_id, user_id, role) VALUES (?,?,?)', pid, u.id, role);
      log(pid, user.id, 'team', `${user.name} added ${u.name} to the care team.`);
      return { added: pub(u) };
    }
    run('INSERT OR REPLACE INTO invites (patient_id, email, role) VALUES (?,?,?)', pid, email, role);
    log(pid, user.id, 'team', `${user.name} invited ${email}; they join when they make an account.`);
    return { invited: email };
  }

  function teamOf(pid) {
    const duty = onDuty(pid);
    return all('SELECT u.id, u.name, u.email, t.role FROM team t JOIN users u ON u.id = t.user_id WHERE t.patient_id = ? ORDER BY t.role DESC, u.name', pid)
      .map(m => ({ ...m, on_duty: duty.some(d => d.user.id === m.id) }));
  }

  function patientDetail(user, pid) {
    pid = Number(pid);
    const role = member(user, pid);
    const p = one('SELECT * FROM patients WHERE id = ?', pid);
    return {
      patient: { id: p.id, name: p.name, notes: p.notes, doctor_name: p.doctor_name, doctor_phone: p.doctor_phone, care_notes: p.care_notes, diagnoses: diagView(JSON.parse(p.diagnoses || '[]')) }, your_role: role,
      team: teamOf(pid),
      upcoming_shifts: shiftsOf(pid, new Date(), addDays(new Date(), 7)).map(shiftView),
      invites: all('SELECT email, role FROM invites WHERE patient_id = ?', pid),
      on_duty: onDuty(pid),
      medications: medsOf(pid),
      next_appointment: appointmentsFor(pid, new Date(), addDays(new Date(), 60))[0] || null,
    };
  }

  // ---------- medications ----------
  const parseMed = (m) => m && ({
    id: m.id, name: m.name, dose: m.dose, instructions: m.instructions, schedule_type: m.schedule_type,
    times: JSON.parse(m.times), interval_hours: m.interval_hours, anchor_time: m.anchor_time, supply: m.supply,
    days_left: daysLeft(m), schedule_text: scheduleText(m),
  });
  const perDay = (m) => m.schedule_type === 'fixed' ? JSON.parse(m.times).length : 24 / m.interval_hours;
  const daysLeft = (m) => m.supply === null || m.supply === undefined ? null : Math.floor(m.supply / Math.max(perDay(m), 0.0001));
  const scheduleText = (m) => m.schedule_type === 'fixed'
    ? `Every day at ${JSON.parse(m.times).join(' and ')}`
    : `Every ${m.interval_hours} hours after the last dose (usually ${m.anchor_time})`;

  const medsOf = (pid) => all('SELECT * FROM medications WHERE patient_id = ? AND active = 1 ORDER BY name', pid).map(parseMed);
  const rawMed = (pid, mid) => one('SELECT * FROM medications WHERE id = ? AND patient_id = ? AND active = 1', Number(mid), pid);

  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  function validateMed(b, old = {}) {
    const m = { ...old, ...b };
    m.name = String(m.name ?? '').trim();
    if (!m.name) throw new CareError(400, 'BAD_INPUT', 'Medication name is required.');
    m.dose = String(m.dose ?? ''); m.instructions = String(m.instructions ?? '');
    if (m.schedule_type === 'fixed') {
      let times = Array.isArray(m.times) ? m.times : (typeof m.times === 'string' ? (m.times.startsWith('[') ? JSON.parse(m.times) : m.times.split(',')) : []);
      times = [...new Set(times.map(t => String(t).trim()).filter(Boolean))].sort();
      if (!times.length || !times.every(t => HHMM.test(t))) throw new CareError(400, 'BAD_INPUT', 'Give at least one time like 08:00 (24-hour).');
      m.times = JSON.stringify(times); m.interval_hours = null; m.anchor_time = null;
    } else if (m.schedule_type === 'interval') {
      const h = Number(m.interval_hours);
      if (!(h >= 1 && h <= 168)) throw new CareError(400, 'BAD_INPUT', 'Interval must be between 1 and 168 hours.');
      if (!HHMM.test(String(m.anchor_time ?? ''))) throw new CareError(400, 'BAD_INPUT', 'Give the usual time like 08:00.');
      m.interval_hours = h; m.times = '[]';
    } else throw new CareError(400, 'BAD_INPUT', "schedule_type must be 'fixed' or 'interval'.");
    m.supply = m.supply === '' || m.supply === null || m.supply === undefined ? null : Math.max(0, Math.floor(Number(m.supply)));
    if (Number.isNaN(m.supply)) throw new CareError(400, 'BAD_INPUT', 'Supply must be a number.');
    return m;
  }

  function addMedication(user, pid, body) {
    member(user, pid);
    const m = validateMed(body);
    const id = Number(run(`INSERT INTO medications (patient_id, name, dose, instructions, schedule_type, times, interval_hours, anchor_time, supply, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, pid, m.name, m.dose, m.instructions, m.schedule_type, m.times, m.interval_hours, m.anchor_time, m.supply, now()).lastInsertRowid);
    log(pid, user.id, 'med', `${user.name} added ${m.name}${m.dose ? ' ' + m.dose : ''}: ${scheduleText(m)}.`);
    return parseMed(rawMed(pid, id));
  }

  function updateMedication(user, pid, mid, body) {
    member(user, pid);
    const old = rawMed(pid, mid);
    if (!old) throw new CareError(404, 'NOT_FOUND', 'No such medication.');
    const m = validateMed(body, { ...old, times: JSON.parse(old.times) });
    run(`UPDATE medications SET name=?, dose=?, instructions=?, schedule_type=?, times=?, interval_hours=?, anchor_time=?, supply=? WHERE id=?`,
      m.name, m.dose, m.instructions, m.schedule_type, m.times, m.interval_hours, m.anchor_time, m.supply, old.id);
    log(pid, user.id, 'med', `${user.name} updated ${m.name}.`);
    return parseMed(rawMed(pid, mid));
  }

  function removeMedication(user, pid, mid) {
    member(user, pid);
    const old = rawMed(pid, mid);
    if (!old) throw new CareError(404, 'NOT_FOUND', 'No such medication.');
    run('UPDATE medications SET active = 0 WHERE id = ?', old.id);
    log(pid, user.id, 'med', `${user.name} stopped ${old.name}.`);
  }

  // Accept a medication id or (part of) its name.
  function findMed(pid, ref) {
    const meds = all('SELECT * FROM medications WHERE patient_id = ? AND active = 1', pid);
    if (ref === undefined || ref === null || ref === '') {
      if (meds.length === 1) return meds[0];
      throw new CareError(400, 'WHICH_MEDICATION', `Say which medication: ${meds.map(m => m.name).join(', ')}.`);
    }
    const s = String(ref).toLowerCase();
    const hits = meds.filter(m => String(m.id) === s || m.name.toLowerCase() === s);
    const loose = hits.length ? hits : meds.filter(m => m.name.toLowerCase().includes(s) || s.includes(m.name.toLowerCase()));
    if (loose.length === 1) return loose[0];
    if (!loose.length) throw new CareError(404, 'NOT_FOUND', `No medication matching "${ref}". Current ones: ${meds.map(m => m.name).join(', ') || 'none'}.`);
    throw new CareError(400, 'WHICH_MEDICATION', `"${ref}" matches several: ${loose.map(m => m.name).join(', ')}.`);
  }

  // ---------- the schedule: which doses fall in a time window, and their status ----------
  const localAt = (day, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const d = new Date(day); d.setHours(h, m, 0, 0); return d; };
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const hhmm = (d) => d.toTimeString().slice(0, 5);
  const userName = (id) => pub(one('SELECT * FROM users WHERE id = ?', id));
  // Times for people: agents read the UTC ISO times aloud, so every dose also carries local text.
  const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const local = (d) => new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  function adminView(a) {
    return a && {
      administration_id: a.id, given_at: a.given_at, given_local: local(a.given_at), given_by: userName(a.given_by),
      recorded_by: userName(a.recorded_by), via: a.via, notes: a.notes,
    };
  }

  function instance(m, sched, admin, extraNote) {
    const t = sched.getTime(), n = Date.now();
    const status = admin ? 'given' : n > t + OVERDUE_AFTER ? 'overdue' : n >= t - DUE_BEFORE ? 'due' : 'upcoming';
    return {
      medication_id: m.id, medication: m.name, dose: m.dose, instructions: m.instructions,
      scheduled_for: sched.toISOString(), scheduled_local: local(sched), status, ...(admin ? adminView(admin) : {}), ...(extraNote ? { note: extraNote } : {}),
    };
  }

  function dosesFor(pid, from, to, medFilter) {
    const meds = all('SELECT * FROM medications WHERE patient_id = ? AND active = 1', pid).filter(m => !medFilter || m.id === medFilter.id);
    const out = [];
    for (const m of meds) {
      const admins = all('SELECT * FROM administrations WHERE medication_id = ? ORDER BY given_at', m.id);
      if (m.schedule_type === 'fixed') {
        // No doses before the day the medication was added, unless one was actually recorded.
        const firstDay = m.created_at ? startOfDay(new Date(m.created_at)) : null;
        for (let day = startOfDay(from); day < to; day = addDays(day, 1)) {
          for (const t of JSON.parse(m.times)) {
            const s = localAt(day, t);
            if (s < from || s >= to) continue;
            const admin = admins.find(a => a.scheduled_for === s.toISOString());
            if (!admin && firstDay && day < firstDay) continue;
            out.push(instance(m, s, admin));
          }
        }
      } else {
        const ms = m.interval_hours * HOUR;
        for (const a of admins) {
          const s = new Date(a.scheduled_for);
          if (s >= from && s < to) out.push(instance(m, s, a));
        }
        const last = admins.at(-1);
        let next = last ? new Date(new Date(last.given_at).getTime() + ms) : localAt(startOfDay(new Date()), m.anchor_time);
        // Explain when the next dose moves away from the usual time because of when the last one was given.
        let k = 0;
        while (next < to && k++ < 500) {
          if (next >= from) {
            const usual = localAt(startOfDay(next), m.anchor_time);
            const diff = Math.round((next - usual) / MIN);
            const note = last && k === 1 && Math.abs(diff) >= 15 && Math.abs(diff) < 12 * 60
              ? `Due ${fmtDur(Math.abs(diff))} ${diff < 0 ? 'earlier' : 'later'} than the usual ${m.anchor_time}, because the last dose was given at ${hhmm(new Date(last.given_at))} on ${new Date(last.given_at).toDateString()}.`
              : undefined;
            const inst = instance(m, next, null, note);
            if (k > 1) inst.projected = true;   // depends on the earlier dose being given on time
            out.push(inst);
          }
          next = new Date(next.getTime() + ms);
        }
      }
    }
    return out.sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for) || a.medication.localeCompare(b.medication));
  }
  // The shortest normal time between two doses of a medication, in hours.
  function minGapHours(m) {
    if (m.schedule_type !== 'fixed') return m.interval_hours;
    const t = JSON.parse(m.times).map(x => { const [h, mm] = x.split(':').map(Number); return h * 60 + mm; }).sort((a, b) => a - b);
    if (t.length < 2) return 24;
    return Math.min(...t.map((v, i) => (i ? v - t[i - 1] : v + 1440 - t.at(-1)))) / 60;
  }
  const fmtDur = (min) => min % 60 === 0 ? `${min / 60} hour${min === 60 ? '' : 's'}` : min < 60 ? `${min} minutes` : `${Math.floor(min / 60)} h ${min % 60} min`;

  function schedule(user, pid, { from, days = 1 } = {}) {
    pid = Number(pid); member(user, pid);
    const f = from ? startOfDay(parseDay(from)) : startOfDay(new Date());
    const d = Math.min(Math.max(Number(days) || 1, 1), 31);
    const to = addDays(f, d), shifts = shiftsOf(pid, f, to);
    return { from: f.toISOString(), to: to.toISOString(), timezone: TZ, doses: dosesFor(pid, f, to).map(x => ({ ...x, on_duty: dutyAt(shifts, x.scheduled_for) })) };
  }

  function parseDay(s) {
    // 'YYYY-MM-DD' means that day in local time (new Date('YYYY-MM-DD') would be UTC midnight).
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
    const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
    if (Number.isNaN(d.getTime())) throw new CareError(400, 'BAD_INPUT', `Can't read the date "${s}". Use YYYY-MM-DD.`);
    return d;
  }

  function parseTime(s, label) {
    if (s === undefined || s === null || s === '') return null;
    if (HHMM.test(String(s))) return localAt(startOfDay(new Date()), String(s));
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new CareError(400, 'BAD_INPUT', `Can't read ${label} "${s}". Use an ISO time or HH:MM.`);
    return d;
  }

  // Find the one dose instance a person means: an exact scheduled time, or the one closest to `near`.
  function pickInstance(pid, m, { scheduled_for, near }) {
    const at = near || new Date();
    const list = dosesFor(pid, addDays(startOfDay(at), -1), addDays(startOfDay(at), 2), m).filter(d => !d.projected);
    if (scheduled_for) {
      const s = parseTime(scheduled_for, 'scheduled_for').toISOString();
      const hit = list.find(d => d.scheduled_for === s);
      if (!hit) throw new CareError(404, 'NO_SUCH_DOSE', `${m.name} has no dose scheduled at ${new Date(s).toLocaleString()}.`);
      return hit;
    }
    if (!list.length) throw new CareError(404, 'NO_SUCH_DOSE', `No ${m.name} doses near that time.`);
    // An earlier dose nobody recorded (given late) beats one that isn't due for hours: "I gave it an hour
    // ago" at 3 pm means the missed 8 am dose, not tonight's.
    const open = list.filter(d => d.status !== 'given' && new Date(d.scheduled_for) <= new Date(at.getTime() + 2 * HOUR) && new Date(d.scheduled_for) >= new Date(at.getTime() - 12 * HOUR));
    return (open.length ? open : list).reduce((b, d) => Math.abs(new Date(d.scheduled_for) - at) < Math.abs(new Date(b.scheduled_for) - at) ? d : b);
  }

  function getDose(user, pid, { medication, scheduled_for, date }) {
    pid = Number(pid); member(user, pid);
    const m = findMed(pid, medication);
    const near = date ? parseTime(date, 'date') : new Date();
    const dose = pickInstance(pid, m, { scheduled_for, near });
    const upcoming = dosesFor(pid, new Date(), addDays(new Date(), 3), m).find(d => d.status !== 'given');
    // Every dose of this medication from the last 12 hours that nobody has recorded, so an agent can ask which one was meant.
    const open_doses = dosesFor(pid, new Date(near.getTime() - 12 * HOUR), new Date(near.getTime() + 2 * HOUR), m).filter(d => d.status !== 'given' && !d.projected)
      .map(d => ({ scheduled_for: d.scheduled_for, scheduled_local: d.scheduled_local, status: d.status }));
    return { dose, open_doses, next_due: upcoming ? { scheduled_for: upcoming.scheduled_for, scheduled_local: upcoming.scheduled_local, note: upcoming.note } : null, on_duty: onDuty(pid), timezone: TZ };
  }

  function recordDose(user, pid, body, via) {
    pid = Number(pid); member(user, pid);
    const m = body.medication_id ? rawMed(pid, body.medication_id) : findMed(pid, body.medication);
    if (!m) throw new CareError(404, 'NOT_FOUND', 'No such medication.');
    const givenAt = parseTime(body.given_at, 'given_at') || new Date();
    if (givenAt.getTime() > Date.now() + 5 * MIN) throw new CareError(400, 'FUTURE', "A dose can't be recorded as given in the future.");
    let giver = user;
    if (body.given_by_email || body.given_by_user_id) {
      giver = body.given_by_user_id ? one('SELECT * FROM users WHERE id = ?', Number(body.given_by_user_id))
                                    : one('SELECT * FROM users WHERE email = ?', String(body.given_by_email).toLowerCase());
      if (!giver || !one('SELECT 1 FROM team WHERE patient_id = ? AND user_id = ?', pid, giver.id))
        throw new CareError(400, 'NOT_ON_TEAM', 'The person who gave it must be on the care team.');
    }
    const dose = pickInstance(pid, m, { scheduled_for: body.scheduled_for, near: givenAt });
    // The most important rule: never let a dose be recorded twice.
    if (dose.status === 'given') {
      throw new CareError(409, 'ALREADY_GIVEN',
        `${m.name} for ${new Date(dose.scheduled_for).toLocaleString()} was already given by ${dose.given_by.name} at ${new Date(dose.given_at).toLocaleString()}. Do not give it again.`,
        { dose });
    }
    if (!body.scheduled_for && new Date(dose.scheduled_for) - givenAt > 6 * HOUR) {
      throw new CareError(409, 'NOT_DUE', `No ${m.name} dose is due near ${local(givenAt)}; the closest is ${local(dose.scheduled_for)}. Pass scheduled_for if you really mean that one.`, { dose });
    }
    // The double-dose rule above is per scheduled dose. This one is per time since a dose was actually given:
    // two records less than half the usual gap apart are refused unless the person confirms it really happened.
    const gapH = minGapHours(m);
    const close = all('SELECT * FROM administrations WHERE medication_id = ? AND scheduled_for != ?', m.id, dose.scheduled_for)
      .find(a => Math.abs(new Date(a.given_at) - givenAt) < gapH * HOUR / 2);
    if (close && !body.confirm_early) {
      const mins = Math.round(Math.abs(new Date(close.given_at) - givenAt) / MIN);
      throw new CareError(409, 'TOO_SOON',
        `${m.name} was already given at ${local(close.given_at)} by ${userName(close.given_by).name}, ${fmtDur(mins)} ${new Date(close.given_at) <= givenAt ? 'before' : 'after'} this one. Doses are usually ${gapH} hours apart. Don't give another dose unless the doctor or pharmacist says to. If this dose really was given, record it again with confirm_early.`,
        { last_given: adminView(close) });
    }
    let r;
    try {
      r = run(`INSERT INTO administrations (patient_id, medication_id, scheduled_for, given_at, given_by, recorded_by, via, notes, created_at)
               VALUES (?,?,?,?,?,?,?,?,?)`, pid, m.id, dose.scheduled_for, givenAt.toISOString(), giver.id, user.id, String(via).slice(0, 80), String(body.notes ?? '').slice(0, 500), now());
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new CareError(409, 'ALREADY_GIVEN', `${m.name} for that time was just recorded by someone else.`);
      throw e;
    }
    const warnings = [];
    const off = Math.round((givenAt - new Date(dose.scheduled_for)) / MIN);
    if (Math.abs(off) >= 120)
      warnings.push(`Filed as the ${local(dose.scheduled_for)} dose, given ${fmtDur(Math.abs(off))} ${off > 0 ? 'late' : 'early'}. If a different dose was meant, undo this record and record it with that dose's time.`);
    if (close) warnings.push(`Recorded although another ${m.name} dose was given at ${local(close.given_at)}. Tell the doctor or pharmacist.`);
    const duty = onDuty(pid);
    if (duty.length && !duty.some(d => d.user.id === giver.id))
      warnings.push(`${duty.map(d => d.user.name).join(' and ')} ${duty.length > 1 ? 'are' : 'is'} on duty right now, not ${giver.name}. Recorded anyway; check in with them.`);
    if (m.supply !== null) {
      run('UPDATE medications SET supply = MAX(supply - 1, 0) WHERE id = ?', m.id);
      const left = daysLeft(rawMed(pid, m.id));
      if (left !== null && left <= 5) {
        warnings.push(`Only about ${left} day${left === 1 ? '' : 's'} of ${m.name} left. Time to refill.`);
        log(pid, null, 'refill', `Refill needed: about ${left} day${left === 1 ? '' : 's'} of ${m.name} left.`);
      }
    }
    const by = giver.id === user.id ? giver.name : `${giver.name} (recorded by ${user.name})`;
    log(pid, user.id, 'dose', `${by} gave ${m.name}${m.dose ? ' ' + m.dose : ''} at ${hhmm(givenAt)}${via.startsWith('agent') ? ` · via ${via.slice(6)}` : ''}.`);
    const saved = dosesFor(pid, addDays(startOfDay(new Date(dose.scheduled_for)), 0), addDays(startOfDay(new Date(dose.scheduled_for)), 1), m)
      .find(d => d.administration_id === Number(r.lastInsertRowid));
    return { recorded: saved, warnings };
  }

  function undoDose(user, adminId) {
    const a = one('SELECT * FROM administrations WHERE id = ?', Number(adminId));
    if (!a) throw new CareError(404, 'NOT_FOUND', 'No such dose record.');
    member(user, a.patient_id);
    if (a.recorded_by !== user.id && a.given_by !== user.id) throw new CareError(403, 'NOT_YOURS', 'Only the person who gave or recorded a dose can undo it.');
    run('DELETE FROM administrations WHERE id = ?', a.id);
    const m = one('SELECT * FROM medications WHERE id = ?', a.medication_id);
    if (m.supply !== null) run('UPDATE medications SET supply = supply + 1 WHERE id = ?', m.id);
    log(a.patient_id, user.id, 'undo', `${user.name} removed the ${m.name} record for ${hhmm(new Date(a.given_at))}.`);
  }

  // ---------- duty shifts ----------
  function onDuty(pid) {
    const t = now();
    return all('SELECT s.*, u.name, u.email FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.patient_id = ? AND s.start_at <= ? AND s.end_at > ? ORDER BY s.start_at', pid, t, t)
      .map(s => ({ shift_id: s.id, user: { id: s.user_id, name: s.name, email: s.email }, start_at: s.start_at, end_at: s.end_at }));
  }

  // Shifts that overlap a time window, and who is on duty at one moment. Doses belong to whoever is on duty
  // when they are due, so each person's calendar follows the shifts (see calendarFor).
  const shiftsOf = (pid, from, to) => all(`SELECT s.*, u.name, u.email FROM shifts s JOIN users u ON u.id = s.user_id
    WHERE s.patient_id = ? AND s.start_at < ? AND s.end_at > ? ORDER BY s.start_at`, pid, new Date(to).toISOString(), new Date(from).toISOString());
  const dutyAt = (shifts, iso) => shifts.filter(s => s.start_at <= iso && s.end_at > iso).map(s => ({ id: s.user_id, name: s.name }));
  const shiftView = (s) => ({ shift_id: s.id, user: { id: s.user_id, name: s.name, email: s.email }, start_at: s.start_at, end_at: s.end_at,
    start_local: local(s.start_at), end_local: local(s.end_at) });
  const span = (s, e) => `${local(s)} to ${sameDate(s, e) ? hhmmLocal(e) : local(e)}`;
  const sameDate = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const hhmmLocal = (d) => new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  function listShifts(user, pid, { days = 7 } = {}) {
    pid = Number(pid); member(user, pid);
    return { shifts: shiftsOf(pid, new Date(), addDays(new Date(), Math.min(Math.max(Number(days) || 7, 1), 31))).map(shiftView), timezone: TZ };
  }

  // Start a shift now, or schedule one later. The team lead can put someone else on a shift.
  function startShift(user, pid, { hours = 8, start_at, end_at, for_user_id, for_email } = {}) {
    pid = Number(pid); const role = member(user, pid);
    let who = user;
    if (for_user_id || for_email) {
      who = for_user_id ? one('SELECT * FROM users WHERE id = ?', Number(for_user_id)) : one('SELECT * FROM users WHERE email = ?', String(for_email).toLowerCase());
      if (!who || !one('SELECT 1 FROM team WHERE patient_id = ? AND user_id = ?', pid, who.id)) throw new CareError(400, 'NOT_ON_TEAM', 'That person is not on the care team.');
      if (who.id !== user.id && role !== 'lead') throw new CareError(403, 'LEAD_ONLY', 'Only the team lead can put someone else on a shift.');
    }
    const s = start_at ? parseTime(start_at, 'start_at') : new Date();
    const e = end_at ? parseTime(end_at, 'end_at') : new Date(s.getTime() + Math.min(Math.max(Number(hours) || 8, 0.25), 72) * HOUR);
    if (e <= s) throw new CareError(400, 'BAD_INPUT', 'The shift must end after it starts.');
    if (e < new Date()) throw new CareError(400, 'BAD_INPUT', 'That shift is already over.');
    if (s > addDays(new Date(), 60)) throw new CareError(400, 'BAD_INPUT', 'Shifts can be planned up to 60 days ahead.');
    // Replace any shift of theirs that overlaps.
    run('DELETE FROM shifts WHERE patient_id = ? AND user_id = ? AND start_at < ? AND end_at > ?', pid, who.id, e.toISOString(), s.toISOString());
    run('INSERT INTO shifts (patient_id, user_id, start_at, end_at) VALUES (?,?,?,?)', pid, who.id, s.toISOString(), e.toISOString());
    const by = who.id === user.id ? '' : ` (${user.name} set this)`;
    log(pid, user.id, 'duty', s <= new Date() ? `${who.name} is on duty now until ${hhmmLocal(e)}${by}.` : `${who.name} took the shift ${span(s, e)}${by}. Their calendar now has the doses in it.`);
    return onDuty(pid);
  }

  // Give up a shift (yours, or anyone's if you lead the team). One in progress ends now.
  function dropShift(user, pid, shiftId) {
    pid = Number(pid); const role = member(user, pid);
    const sh = one('SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.patient_id = ?', Number(shiftId), pid);
    if (!sh) throw new CareError(404, 'NOT_FOUND', 'No such shift.');
    if (sh.user_id !== user.id && role !== 'lead') throw new CareError(403, 'NOT_YOURS', 'Only the person on the shift or the team lead can remove it.');
    const t = now();
    if (sh.end_at <= t) throw new CareError(400, 'BAD_INPUT', 'That shift is already over.');
    if (sh.start_at <= t) run('UPDATE shifts SET end_at = ? WHERE id = ?', t, sh.id); else run('DELETE FROM shifts WHERE id = ?', sh.id);
    const from = sh.start_at > t ? new Date(sh.start_at) : new Date(), to = new Date(sh.end_at);
    const left = shiftsOf(pid, from, to);
    const uncovered = dosesFor(pid, from, to).filter(d => d.status !== 'given' && !dutyAt(left, d.scheduled_for).length).length;
    const what = sh.user_id === user.id ? `${sh.name} gave up the shift` : `${user.name} took ${sh.name} off the shift`;
    log(pid, user.id, 'duty', `${what} ${span(sh.start_at, sh.end_at)}.`
      + (uncovered ? ` ${uncovered} dose${uncovered === 1 ? ' has' : 's have'} nobody on duty now, so ${uncovered === 1 ? 'it shows' : 'they show'} on everyone's calendar.` : ''));
    return listShifts(user, pid);
  }

  function endShift(user, pid) {
    pid = Number(pid); member(user, pid);
    const t = now();
    const r = run('UPDATE shifts SET end_at = ? WHERE patient_id = ? AND user_id = ? AND start_at <= ? AND end_at > ?', t, pid, user.id, t, t);
    if (r.changes) log(pid, user.id, 'duty', `${user.name} is off duty.`);
    return onDuty(pid);
  }

  // ---------- activity feed ----------
  function log(pid, userId, kind, message) {
    const id = Number(run('INSERT INTO activity (patient_id, user_id, kind, message, created_at) VALUES (?,?,?,?,?)', pid, userId, kind, message, now()).lastInsertRowid);
    bus.emit('activity', { patient_id: pid, id, kind, message, created_at: now() });
  }
  const activity = (user, pid, limit = 30) => { member(user, Number(pid)); return all('SELECT id, kind, message, created_at FROM activity WHERE patient_id = ? ORDER BY id DESC LIMIT ?', Number(pid), Math.min(Number(limit) || 30, 200)); };

  // ---------- calendar feed (.ics) ----------
  // view 'mine' (default): doses due during your shifts, plus any with nobody on duty so they are never missed.
  // view 'team': every dose, labelled with who is on duty. Calendar apps refetch the feed, so when a shift
  // changes hands the doses move from one person's calendar to the other's on their own.
  function calendarFor(calToken, view = 'mine') {
    const u = one('SELECT * FROM users WHERE cal_token = ?', String(calToken));
    if (!u) return null;
    const from = addDays(startOfDay(new Date()), -2), to = addDays(startOfDay(new Date()), 14);
    const esc = (s) => String(s).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
    const stamp = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CareLive//Medications//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:${view === 'team' ? 'CareLive (whole team)' : 'CareLive'}`, 'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M'];
    for (const p of patientsFor(u)) {
      const shifts = shiftsOf(p.id, from, to);
      for (const d of dosesFor(p.id, from, to)) {
        const duty = dutyAt(shifts, d.scheduled_for), mine = duty.some(x => x.id === u.id);
        if (view !== 'team' && duty.length && !mine) continue;   // someone else's shift
        const start = new Date(d.scheduled_for), end = new Date(start.getTime() + 15 * MIN);
        const who = mine ? 'You are on duty for this dose.' : duty.length ? `On duty: ${duty.map(x => x.name).join(' and ')}.` : 'Nobody is on duty for this dose yet. Take the shift in CareLive, or make sure someone gives it.';
        const desc = [d.instructions, d.note, d.status === 'given' ? `Given by ${d.given_by.name} at ${hhmmLocal(d.given_at)}` : 'Not given yet. Record it in CareLive when you give it.', who].filter(Boolean).join('\n');
        const tag = d.status === 'given' ? '✓ ' : !duty.length ? 'No one on duty · ' : view === 'team' && !mine ? `${duty.map(x => x.name).join(', ')} · ` : '';
        lines.push('BEGIN:VEVENT', `UID:carelive-${d.medication_id}-${stamp(d.scheduled_for)}@carelive`, `DTSTAMP:${stamp(now())}`,
          `DTSTART:${stamp(start.toISOString())}`, `DTEND:${stamp(end.toISOString())}`,
          `SUMMARY:${esc(`${tag}${p.name}: ${d.medication}${d.dose ? ' ' + d.dose : ''}`)}`,
          `DESCRIPTION:${esc(desc)}`);
        if (d.status !== 'given' && (mine || !duty.length)) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`${d.medication} for ${p.name}`)}`, 'TRIGGER:-PT10M', 'END:VALARM');
        lines.push('END:VEVENT');
      }
      for (const a of appointmentsFor(p.id, from, addDays(from, 90))) {
        const start = new Date(a.starts_at), end = new Date(start.getTime() + a.duration_min * MIN);
        lines.push('BEGIN:VEVENT', `UID:carelive-appt-${a.id}@carelive`, `DTSTAMP:${stamp(now())}`,
          `DTSTART:${stamp(start.toISOString())}`, `DTEND:${stamp(end.toISOString())}`,
          `SUMMARY:${esc(`${p.name}: ${a.title}`)}`, ...(a.location ? [`LOCATION:${esc(a.location)}`] : []),
          `DESCRIPTION:${esc([a.notes, a.escort ? `${a.escort.name} is taking ${p.name}.` : 'Nobody has said they will take them yet.'].filter(Boolean).join('\n'))}`,
          'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(a.title)}`, 'TRIGGER:-P1D', 'END:VALARM',
          'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(a.title)}`, 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT');
      }
    }
    lines.push('END:VCALENDAR');
    // Fold long lines at 75 octets as the iCalendar format requires.
    return lines.map(l => { const out = []; let b = Buffer.from(l); while (b.length > 75) { let n = 75; while ((b[n] & 0xc0) === 0x80) n--; out.push(b.subarray(0, n).toString()); b = Buffer.concat([Buffer.from(' '), b.subarray(n)]); } out.push(b.toString()); return out.join('\r\n'); }).join('\r\n') + '\r\n';
  }

  // ---------- patient profile ----------
  function updatePatient(user, pid, b) {
    pid = Number(pid); member(user, pid);
    const p = one('SELECT * FROM patients WHERE id = ?', pid);
    const v = (k, max = 500) => b[k] === undefined ? p[k] : String(b[k]).trim().slice(0, max);
    const name = v('name', 100);
    if (!name) throw new CareError(400, 'BAD_INPUT', 'Name is required.');
    const dx = cleanDiagnoses(b.diagnoses);
    run('UPDATE patients SET name=?, notes=?, doctor_name=?, doctor_phone=?, care_notes=?, diagnoses=? WHERE id=?',
      name, v('notes'), v('doctor_name', 100), v('doctor_phone', 40), v('care_notes', 2000), dx ? JSON.stringify(dx) : p.diagnoses, pid);
    log(pid, user.id, 'team', `${user.name} updated ${name}'s care details.`);
    return patientDetail(user, pid);
  }

  // ---------- refills ----------
  function recordRefill(user, pid, { medication, medication_id, count }) {
    pid = Number(pid); member(user, pid);
    const m = medication_id ? rawMed(pid, medication_id) : findMed(pid, medication);
    if (!m) throw new CareError(404, 'NOT_FOUND', 'No such medication.');
    const n = Math.floor(Number(count));
    if (!(n > 0 && n <= 1000)) throw new CareError(400, 'BAD_INPUT', 'Give the number of doses picked up (1–1000).');
    run('UPDATE medications SET supply = COALESCE(supply, 0) + ? WHERE id = ?', n, m.id);
    const after = parseMed(rawMed(pid, m.id));
    log(pid, user.id, 'refill-done', `${user.name} picked up ${n} doses of ${m.name}; ${after.supply} on hand (about ${after.days_left} days).`);
    return after;
  }

  // ---------- appointments ----------
  const apptView = (a) => ({ id: a.id, title: a.title, starts_at: a.starts_at, duration_min: a.duration_min, location: a.location, notes: a.notes,
    escort: a.escort_id ? pub(one('SELECT * FROM users WHERE id = ?', a.escort_id)) : null });
  const appointmentsFor = (pid, from, to) => all('SELECT * FROM appointments WHERE patient_id = ? AND starts_at >= ? AND starts_at < ? ORDER BY starts_at', pid, from.toISOString(), to.toISOString()).map(apptView);

  function listAppointments(user, pid, { from, days = 30 } = {}) {
    pid = Number(pid); member(user, pid);
    const f = from ? startOfDay(parseDay(from)) : startOfDay(new Date());
    return appointmentsFor(pid, f, addDays(f, Math.min(Math.max(Number(days) || 30, 1), 366)));
  }

  function saveAppointment(user, pid, b, id) {
    pid = Number(pid); member(user, pid);
    const old = id ? one('SELECT * FROM appointments WHERE id = ? AND patient_id = ?', Number(id), pid) : null;
    if (id && !old) throw new CareError(404, 'NOT_FOUND', 'No such appointment.');
    const title = String(b.title ?? old?.title ?? '').trim().slice(0, 120);
    if (!title) throw new CareError(400, 'BAD_INPUT', 'Say what the appointment is.');
    const start = b.starts_at !== undefined ? parseTime(b.starts_at, 'starts_at') : old ? new Date(old.starts_at) : null;
    if (!start) throw new CareError(400, 'BAD_INPUT', 'Give a start time.');
    const dur = Math.min(Math.max(Math.round(Number(b.duration_min ?? old?.duration_min ?? 60)) || 60, 5), 24 * 60);
    let escort = b.escort_email !== undefined || b.escort_id !== undefined ? null : old?.escort_id ?? null;
    if (b.escort_id || b.escort_email) {
      const u = b.escort_id ? one('SELECT * FROM users WHERE id = ?', Number(b.escort_id)) : one('SELECT * FROM users WHERE email = ?', String(b.escort_email).toLowerCase());
      if (!u || !one('SELECT 1 FROM team WHERE patient_id = ? AND user_id = ?', pid, u.id)) throw new CareError(400, 'NOT_ON_TEAM', 'The person taking them must be on the care team.');
      escort = u.id;
    }
    const loc = String(b.location ?? old?.location ?? '').slice(0, 200), notes = String(b.notes ?? old?.notes ?? '').slice(0, 1000);
    let aid = old?.id;
    if (old) run('UPDATE appointments SET title=?, starts_at=?, duration_min=?, location=?, notes=?, escort_id=? WHERE id=?', title, start.toISOString(), dur, loc, notes, escort, old.id);
    else aid = Number(run('INSERT INTO appointments (patient_id, title, starts_at, duration_min, location, notes, escort_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      pid, title, start.toISOString(), dur, loc, notes, escort, user.id, now()).lastInsertRowid);
    const a = apptView(one('SELECT * FROM appointments WHERE id = ?', aid));
    log(pid, user.id, 'appt', `${user.name} ${old ? 'updated' : 'added'} ${title} on ${start.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${a.escort ? ` (${a.escort.name} is taking them)` : ''}.`);
    return a;
  }

  function deleteAppointment(user, pid, id) {
    pid = Number(pid); member(user, pid);
    const a = one('SELECT * FROM appointments WHERE id = ? AND patient_id = ?', Number(id), pid);
    if (!a) throw new CareError(404, 'NOT_FOUND', 'No such appointment.');
    run('DELETE FROM appointments WHERE id = ?', a.id);
    log(pid, user.id, 'appt', `${user.name} cancelled ${a.title}.`);
  }

  // ---------- symptoms and escalation ----------
  // General guidance only, written to err on the side of getting help. Not a diagnosis.
  // Free-text check for emergencies, used on "Other" symptoms and on every note. It errs on the side of 911.
  // It still only knows the wordings below, so the checklist (with the emergency signs listed first) is the
  // main way to log, and every answer says to call 911 if in doubt. See server/test/demo.test.js for the wordings it is tested on.
  const NEAR = '\\W+(?:\\w+\\W+){0,4}?';   // up to four words in between
  const EMERGENCY = [
    [new RegExp(`chest${NEAR}(pain|pressure|tight|hurt|squeez|crush|heav)|(pain|pressure|tight\\w*|squeez\\w*|crush\\w*|heav\\w*)${NEAR}chest|heart attack|elephant|sitting on (his|her|their|my) chest`, 'i'), 'chest pain or pressure'],
    [/(trouble|difficulty|hard time|struggling) breathing|short(ness)? of breath|can'?t (breathe|get (a |his |her |their )?breath|catch (his|her|their) breath)|gasping|not breathing|stopped breathing|turn(ing|ed)? blue|(lips|face) (is |are |look\w* |went |turned )?(blue|grey|gray)/i, 'trouble breathing'],
    [/faint|passed out|black(ed)? out|collaps|unresponsive|not responding|won'?t (wake|respond)|can'?t (be )?wake|unconscious|went limp/i, 'fainting or not responding'],
    [/seizure|convuls|having a fit|(shaking|jerking|twitching) (all over|uncontrollably|and (won'?t|can'?t) stop)|eyes (rolled|rolling|roll) back/i, 'a seizure'],
    [/droop|lopsided|slurr|garbled|one side (of (the|his|her|their) (body|face) )?(is |went |feels )?(weak|numb|limp)|can'?t (lift|raise|move) (his|her|their|one) (arm|leg)|stroke|sudden(ly)? (can'?t|cannot) (speak|talk|see|walk)|worst headache|sudden,? severe headache/i, 'signs of a stroke'],
    [/severe bleeding|bleeding (heavily|a lot|badly|everywhere|won'?t stop)|won'?t stop bleeding|(can'?t|won'?t) stop the bleeding|blood (everywhere|pouring|gushing|spurting)|soaked (through )?(in|with) blood|(cough|vomit|throw|threw|puk|spit)\w*( \w+)? (up )?blood|blood in (the |his |her |their )?(vomit|stool|poop)|black,? tarry/i, 'serious bleeding'],
    [/chok|grabb\w* (at )?(his|her|their) throat|can'?t (make (a|any) (sound|noise)|cough or speak)|something stuck in (his|her|their) throat/i, 'choking'],
    [new RegExp(`(swell\\w*|swollen|puff\\w*)${NEAR}(face|lips?|tongue|throat)|(face|lips?|tongue|throat)${NEAR}(swell|swollen|puff)|throat (is |feels )?(closing|tight)|anaphyla`, 'i'), 'a severe allergic reaction'],
    [/hit (his|her|their|the) head|head injury|(bump|bang)\w* (on )?(his|her|their|the) head|fell and hit/i, 'a head injury'],
    [/suicid|wants? to die|kill (him|her|them)sel(f|ves)|end (it all|(his|her|their) (own )?life)|(note|letter) (saying|to say) goodbye|goodbye (note|letter)|better off (dead|without)|hurt (him|her|them)sel(f|ves)|(doesn'?t|don'?t|does not|do not) want to (live|be here)/i, 'talk of self-harm'],
    [/overdos|took (all|the whole bottle|a handful)|swallowed (a bunch of|all|the) (pills|tablets)/i, 'a possible overdose'],
  ];
  const CALL_DOCTOR = /fever|temperature|\bfell\b|fall|fallen|confus|disoriented|agitat|hallucinat|not eating|won'?t eat|not drinking|dehydrat|vomit|diarrh|rash|swelling|dizz|pain|missed (a |her |his |their )?(dose|med)|wrong (dose|med)|double dose|took (it|them) twice/i;
  const RANK = { watch: 0, call_doctor: 1, emergency: 2 };
  const higher = (a, b) => (RANK[b] > RANK[a] ? b : a);
  const NINE11 = "Call 911 now (or your local emergency number). Stay with them, and don't drive them yourself if they are very unwell. Then tell the rest of the care team.";

  // item: a checklist entry from conditions.js, or null for free text ("Other").
  function escalation(pid, symptom, severity, notes, item = null, at = new Date()) {
    const p = one('SELECT * FROM patients WHERE id = ?', pid);
    const doctor = p.doctor_name ? `${p.doctor_name}${p.doctor_phone ? ` (${p.doctor_phone})` : ''}` : `${p.name}'s doctor`;
    const red = EMERGENCY.find(([re]) => re.test(item ? notes : `${symptom} ${notes}`));
    const recent = one(`SELECT COUNT(*) n FROM symptoms WHERE patient_id = ? AND lower(symptom) = lower(?) AND COALESCE(noticed_at, created_at) > ? AND COALESCE(noticed_at, created_at) <= ?`, pid, symptom.trim(), new Date(at - 72 * HOUR).toISOString(), at.toISOString()).n;
    const nth = `This is the ${recent + 1}${recent + 1 === 3 ? 'rd' : 'th'} time "${symptom}" was logged in 3 days.`;
    const base = { disclaimer: 'CareLive gives general guidance, not medical advice. When in doubt, call the doctor or 911.' };
    if (red) return { ...base, level: 'emergency', why: `${item ? 'The notes sound' : 'This sounds'} like ${red[1]}.`, advice: NINE11, ...(item ? { source: item.source } : {}) };

    if (item) {
      let level = item.level;
      if (severity === 'severe') level = higher(level, item.severe || 'call_doctor');
      if (severity === 'moderate' || recent >= 2) level = higher(level, 'call_doctor');
      let why, advice;
      if (level === 'emergency') {
        why = item.level === 'emergency' ? `“${item.label}” is an emergency warning sign.` : `“${item.label}”, marked severe, needs help right away.`;
        advice = item.level === 'emergency' ? item.advice : `Because it was marked severe, call 911 now. ${item.advice}`;
      } else if (level === 'call_doctor') {
        why = item.level === 'call_doctor' ? `${item.source.name} advises calling the doctor about this.` : recent >= 2 ? nth : `It was marked ${severity}.`;
        advice = item.level === 'call_doctor' ? `${item.advice} Doctor: ${doctor}. If it gets worse or a new serious sign appears, call 911.` : `Call ${doctor} today. If it gets worse or a new serious sign appears, call 911.`;
      } else {
        why = 'This is usually not urgent.';
        advice = `${item.advice} If you are worried, call the doctor.`;
      }
      return { ...base, level, why, advice, source: item.source };
    }

    if (severity === 'severe' || severity === 'moderate' || CALL_DOCTOR.test(`${symptom} ${notes}`) || recent >= 2) {
      const why = severity === 'severe' ? 'It was marked severe.' : recent >= 2 ? nth : severity === 'moderate' ? 'It was marked moderate.' : 'Symptoms like this are worth a call.';
      return { ...base, level: 'call_doctor', why, advice: `Call ${doctor} today${severity === 'severe' ? ', as soon as you can' : ''}. If it gets worse or a new serious sign appears, call 911.`, emergency_notice: OTHER_NOTICE };
    }
    return { ...base, level: 'watch', why: "It was marked mild and CareLive didn't spot a warning sign. It only checks for some words, so trust your judgement.",
      advice: 'Keep an eye on it and log it again if it changes or comes back. Call the doctor if you are worried.', emergency_notice: OTHER_NOTICE };
  }

  // The checklist the apps show for this patient: emergency signs first, then their diagnoses, then common ones.
  function symptomOptions(user, pid) {
    pid = Number(pid); member(user, pid);
    const dx = diagnosesOf(pid);
    return {
      diagnoses: diagView(dx),
      symptoms: checklistFor(dx).map(({ id, label, level, group, severe, source }) => ({ id, label, level, severe_level: severe || null, group, source })),
      other_notice: OTHER_NOTICE,
    };
  }

  // The National Library of Medicine's current page for each diagnosis (live, cached a day).
  async function conditionInfo(user, pid) {
    pid = Number(pid); member(user, pid);
    const dx = diagnosesOf(pid);
    return { conditions: await Promise.all(dx.map(async d => ({ condition: d.condition, name: CONDITIONS[d.condition]?.name || d.name, medlineplus: await medlinePlus(CONDITIONS[d.condition]?.icd10) }))) };
  }

  // Log one symptom ({ symptom, severity, notes }) or several at once ({ entries: [{ code | symptom, severity, notes }] }).
  // code is a checklist id from symptomOptions; leave it out (or 'other') and give `symptom` for anything else.
  function logSymptom(user, pid, body = {}, via) {
    pid = Number(pid); member(user, pid);
    const many = Array.isArray(body.entries);
    const raw = many ? body.entries : [{ code: body.code, symptom: body.symptom, severity: body.severity ?? 'mild', notes: body.notes ?? '', noticed_at: body.noticed_at }];
    if (!raw.length) throw new CareError(400, 'BAD_INPUT', 'Pick at least one symptom.');
    if (raw.length > 20) throw new CareError(400, 'BAD_INPUT', 'At most 20 symptoms at once.');
    const dx = diagnosesOf(pid);
    const clean = raw.map((e) => {
      const code = e?.code && e.code !== 'other' ? String(e.code) : '';
      const item = code ? findSymptom(code, dx) : null;
      if (code && !item) throw new CareError(400, 'BAD_INPUT', `Unknown symptom "${code}". Get the list from the symptom options.`);
      const symptom = item ? item.label : String(e?.symptom ?? '').trim().slice(0, 200);
      if (!symptom) throw new CareError(400, 'BAD_INPUT', code === '' && e?.code === 'other' ? 'Name the other symptom.' : 'Describe what you noticed.');
      const severity = e?.severity ?? (many ? undefined : 'mild');
      if (!['mild', 'moderate', 'severe'].includes(severity)) throw new CareError(400, 'BAD_INPUT', `Say how bad "${symptom}" is: 'mild', 'moderate' or 'severe'.`);
      // When it started. Optional; "now" if left out. A few minutes of clock difference is fine.
      const at = e?.noticed_at ? parseTime(e.noticed_at, 'noticed_at') : new Date();
      if (at > Date.now() + 5 * 60e3) throw new CareError(400, 'BAD_INPUT', 'The start time is in the future.');
      if (at < Date.now() - 366 * 24 * HOUR) throw new CareError(400, 'BAD_INPUT', 'The start time is more than a year ago.');
      return { code, item, symptom, severity, at, notes: String(e?.notes ?? '').slice(0, 1000) };
    });
    const results = clean.map(({ code, item, symptom, severity, notes, at }) => {
      const esc = escalation(pid, symptom, severity, notes, item, at);
      const id = Number(run('INSERT INTO symptoms (patient_id, user_id, symptom, severity, notes, level, via, code, noticed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        pid, user.id, symptom, severity, notes, esc.level, String(via).slice(0, 80), code, at.toISOString(), now()).lastInsertRowid);
      return { id, code: code || 'other', symptom, severity, notes, noticed_at: at.toISOString(), ...esc };
    });
    const worst = results.reduce((a, b) => (RANK[b.level] > RANK[a.level] ? b : a));
    const tag = { emergency: 'EMERGENCY: ', call_doctor: 'Call the doctor: ', watch: '' }[worst.level];
    const list = results.map(r => `${r.severity} ${r.symptom}${r.notes ? ` (“${r.notes.slice(0, 60)}”)` : ''}`).join('; ');
    log(pid, user.id, worst.level === 'emergency' ? 'alert' : 'symptom', `${tag}${user.name} logged ${list}.`);
    return { ...worst, entries: results };
  }

  function listSymptoms(user, pid, { days = 14 } = {}) {
    pid = Number(pid); member(user, pid);
    return all(`SELECT s.id, s.symptom, s.severity, s.notes, s.level, s.via, s.created_at, COALESCE(s.noticed_at, s.created_at) AS noticed_at, u.name AS logged_by FROM symptoms s JOIN users u ON u.id = s.user_id
                WHERE s.patient_id = ? AND COALESCE(s.noticed_at, s.created_at) > ? ORDER BY noticed_at DESC, s.id DESC LIMIT 200`, pid, addDays(new Date(), -Math.min(Number(days) || 14, 365)).toISOString());
  }

  return {
    updatePatient, recordRefill, listAppointments, saveAppointment, deleteAppointment, appointmentsFor, logSymptom, listSymptoms, escalation,
    symptomOptions, conditionInfo, conditions: catalog, listShifts, dropShift,
    pub, signup, login, issueToken, authenticate, deviceStart, deviceLookup, deviceDecide, devicePoll, agentsFor, revokeAgent,
    patientsFor, member, resolvePatient, createPatient, invite, patientDetail, teamOf,
    medsOf, addMedication, updateMedication, removeMedication, findMed,
    schedule, getDose, recordDose, undoDose, onDuty, startShift, endShift, activity, calendarFor, log,
  };
};
