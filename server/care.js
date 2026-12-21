// CareLive core rules. The REST API (web + iOS apps) and the MCP server (AI agents) both call these
// functions, so a person and their agent always get exactly the same checks.
import { EventEmitter } from 'node:events';
import { now, newToken, hashPassword, checkPassword } from './db.js';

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
      log(inv.patient_id, id, 'team', `${name} joined the care team.`);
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
      device_code, user_code, String(clientName || 'AI agent').slice(0, 80), 'pending', now(), new Date(Date.now() + 15 * MIN).toISOString());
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

  function createPatient(user, { name, notes = '' }) {
    name = String(name ?? '').trim();
    if (!name) throw new CareError(400, 'BAD_INPUT', 'Patient name is required.');
    const id = Number(run('INSERT INTO patients (name, notes, created_at) VALUES (?,?,?)', name, String(notes), now()).lastInsertRowid);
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
      patient: { id: p.id, name: p.name, notes: p.notes, doctor_name: p.doctor_name, doctor_phone: p.doctor_phone, care_notes: p.care_notes }, your_role: role,
      team: teamOf(pid),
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

  function adminView(a) {
    return a && {
      administration_id: a.id, given_at: a.given_at, given_by: userName(a.given_by),
      recorded_by: userName(a.recorded_by), via: a.via, notes: a.notes,
    };
  }

  function instance(m, sched, admin, extraNote) {
    const t = sched.getTime(), n = Date.now();
    const status = admin ? 'given' : n > t + OVERDUE_AFTER ? 'overdue' : n >= t - DUE_BEFORE ? 'due' : 'upcoming';
    return {
      medication_id: m.id, medication: m.name, dose: m.dose, instructions: m.instructions,
      scheduled_for: sched.toISOString(), status, ...(admin ? adminView(admin) : {}), ...(extraNote ? { note: extraNote } : {}),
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
  const fmtDur = (min) => min % 60 === 0 ? `${min / 60} hour${min === 60 ? '' : 's'}` : min < 60 ? `${min} minutes` : `${Math.floor(min / 60)} h ${min % 60} min`;

  function schedule(user, pid, { from, days = 1 } = {}) {
    pid = Number(pid); member(user, pid);
    const f = from ? startOfDay(parseDay(from)) : startOfDay(new Date());
    const d = Math.min(Math.max(Number(days) || 1, 1), 31);
    return { from: f.toISOString(), to: addDays(f, d).toISOString(), doses: dosesFor(pid, f, addDays(f, d)) };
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
    return list.reduce((b, d) => Math.abs(new Date(d.scheduled_for) - at) < Math.abs(new Date(b.scheduled_for) - at) ? d : b);
  }

  function getDose(user, pid, { medication, scheduled_for, date }) {
    pid = Number(pid); member(user, pid);
    const m = findMed(pid, medication);
    const near = date ? parseTime(date, 'date') : new Date();
    const dose = pickInstance(pid, m, { scheduled_for, near });
    const upcoming = dosesFor(pid, new Date(), addDays(new Date(), 3), m).find(d => d.status !== 'given');
    return { dose, next_due: upcoming ? { scheduled_for: upcoming.scheduled_for, note: upcoming.note } : null, on_duty: onDuty(pid) };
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
      throw new CareError(409, 'NOT_DUE', `No ${m.name} dose is due near ${givenAt.toLocaleString()}; the closest is ${new Date(dose.scheduled_for).toLocaleString()}. Pass scheduled_for if you really mean that one.`, { dose });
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

  function startShift(user, pid, { hours = 8, start_at, end_at } = {}) {
    pid = Number(pid); member(user, pid);
    const s = start_at ? parseTime(start_at, 'start_at') : new Date();
    const e = end_at ? parseTime(end_at, 'end_at') : new Date(s.getTime() + Math.min(Math.max(Number(hours) || 8, 0.25), 72) * HOUR);
    if (e <= s) throw new CareError(400, 'BAD_INPUT', 'The shift must end after it starts.');
    // Replace any shift of yours that overlaps.
    run('DELETE FROM shifts WHERE patient_id = ? AND user_id = ? AND start_at < ? AND end_at > ?', pid, user.id, e.toISOString(), s.toISOString());
    run('INSERT INTO shifts (patient_id, user_id, start_at, end_at) VALUES (?,?,?,?)', pid, user.id, s.toISOString(), e.toISOString());
    log(pid, user.id, 'duty', `${user.name} is on duty ${s <= new Date() ? 'now' : 'from ' + hhmm(s)} until ${hhmm(e)}.`);
    return onDuty(pid);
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
  function calendarFor(calToken) {
    const u = one('SELECT * FROM users WHERE cal_token = ?', String(calToken));
    if (!u) return null;
    const from = addDays(startOfDay(new Date()), -2), to = addDays(startOfDay(new Date()), 14);
    const esc = (s) => String(s).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
    const stamp = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CareLive//Medications//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:CareLive`, 'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M'];
    for (const p of patientsFor(u)) {
      for (const d of dosesFor(p.id, from, to)) {
        const start = new Date(d.scheduled_for), end = new Date(start.getTime() + 15 * MIN);
        const desc = [d.instructions, d.note, d.status === 'given' ? `Given by ${d.given_by.name} at ${new Date(d.given_at).toLocaleTimeString()}` : 'Not given yet. Record it in CareLive when you give it.'].filter(Boolean).join('\n');
        lines.push('BEGIN:VEVENT', `UID:carelive-${d.medication_id}-${stamp(d.scheduled_for)}@carelive`, `DTSTAMP:${stamp(now())}`,
          `DTSTART:${stamp(start.toISOString())}`, `DTEND:${stamp(end.toISOString())}`,
          `SUMMARY:${esc(`${d.status === 'given' ? '✓ ' : ''}${p.name}: ${d.medication}${d.dose ? ' ' + d.dose : ''}`)}`,
          `DESCRIPTION:${esc(desc)}`);
        if (d.status !== 'given') lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`${d.medication} for ${p.name}`)}`, 'TRIGGER:-PT10M', 'END:VALARM');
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
    run('UPDATE patients SET name=?, notes=?, doctor_name=?, doctor_phone=?, care_notes=? WHERE id=?',
      name, v('notes'), v('doctor_name', 100), v('doctor_phone', 40), v('care_notes', 2000), pid);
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
  const EMERGENCY = [
    [/chest (pain|pressure|tight)/i, 'chest pain or pressure'],
    [/(trouble|difficulty|hard time|struggling) breathing|short(ness)? of breath|can'?t breathe|gasping/i, 'trouble breathing'],
    [/faint|passed out|unresponsive|won'?t wake|can'?t (be )?wake|unconscious/i, 'fainting or not responding'],
    [/seizure|convuls/i, 'a seizure'],
    [/face (is )?droop|slurred|one side (of the body )?(is )?(weak|numb)|stroke|sudden(ly)? (can'?t|cannot) (speak|talk|see)/i, 'signs of a stroke'],
    [/severe bleeding|won'?t stop bleeding|(cough|vomit)\w* (up )?blood|blood in (vomit|stool)/i, 'serious bleeding'],
    [/chok/i, 'choking'],
    [/swelling of (the )?(face|lips|tongue|throat)|throat (is )?closing|anaphyla/i, 'a severe allergic reaction'],
    [/hit (his|her|their|the) head|head injury/i, 'a head injury'],
    [/suicid|wants? to die|kill (him|her|them)self/i, 'talk of self-harm'],
  ];
  const CALL_DOCTOR = /fever|temperature|\bfell\b|fall|fallen|confus|disoriented|agitat|hallucinat|not eating|won'?t eat|not drinking|dehydrat|vomit|diarrh|rash|swelling|dizz|pain|missed (a |her |his |their )?(dose|med)|wrong (dose|med)|double dose|took (it|them) twice/i;

  function escalation(pid, symptom, severity, notes) {
    const text = `${symptom} ${notes}`;
    const p = one('SELECT * FROM patients WHERE id = ?', pid);
    const doctor = p.doctor_name ? `${p.doctor_name}${p.doctor_phone ? ` (${p.doctor_phone})` : ''}` : `${p.name}'s doctor`;
    const red = EMERGENCY.find(([re]) => re.test(text));
    const recent = one(`SELECT COUNT(*) n FROM symptoms WHERE patient_id = ? AND lower(symptom) = lower(?) AND created_at > ?`, pid, symptom.trim(), new Date(Date.now() - 72 * HOUR).toISOString()).n;
    let level, why, advice;
    if (red) {
      level = 'emergency'; why = `This sounds like ${red[1]}.`;
      advice = 'Call 911 now (or your local emergency number). Stay with them, and don\'t drive them yourself if they are very unwell. Then tell the rest of the care team.';
    } else if (severity === 'severe' || severity === 'moderate' || CALL_DOCTOR.test(text) || recent >= 2) {
      level = 'call_doctor';
      why = severity === 'severe' ? 'It was marked severe.' : recent >= 2 ? `This is the ${recent + 1}${recent + 1 === 3 ? 'rd' : 'th'} time "${symptom}" was logged in 3 days.` : severity === 'moderate' ? 'It was marked moderate.' : 'Symptoms like this are worth a call.';
      advice = `Call ${doctor} today${severity === 'severe' ? ', as soon as you can' : ''}. If it gets worse or a new serious sign appears, call 911.`;
    } else {
      level = 'watch'; why = 'It was marked mild and there are no warning signs in the description.';
      advice = 'Keep an eye on it and log it again if it changes or comes back. Call the doctor if you are worried.';
    }
    return { level, why, advice, disclaimer: 'CareLive gives general guidance, not medical advice. When in doubt, call the doctor or 911.' };
  }

  function logSymptom(user, pid, { symptom, severity = 'mild', notes = '' }, via) {
    pid = Number(pid); member(user, pid);
    symptom = String(symptom ?? '').trim().slice(0, 200); notes = String(notes ?? '').slice(0, 1000);
    if (!symptom) throw new CareError(400, 'BAD_INPUT', 'Describe what you noticed.');
    if (!['mild', 'moderate', 'severe'].includes(severity)) throw new CareError(400, 'BAD_INPUT', "Severity must be 'mild', 'moderate' or 'severe'.");
    const esc = escalation(pid, symptom, severity, notes);
    const id = Number(run('INSERT INTO symptoms (patient_id, user_id, symptom, severity, notes, level, via, created_at) VALUES (?,?,?,?,?,?,?,?)',
      pid, user.id, symptom, severity, notes, esc.level, String(via).slice(0, 80), now()).lastInsertRowid);
    const tag = { emergency: 'EMERGENCY: ', call_doctor: 'Call the doctor: ', watch: '' }[esc.level];
    log(pid, user.id, esc.level === 'emergency' ? 'alert' : 'symptom', `${tag}${user.name} logged ${severity} ${symptom}${notes ? ` (“${notes.slice(0, 80)}”)` : ''}.`);
    return { id, symptom, severity, notes, ...esc };
  }

  function listSymptoms(user, pid, { days = 14 } = {}) {
    pid = Number(pid); member(user, pid);
    return all(`SELECT s.id, s.symptom, s.severity, s.notes, s.level, s.via, s.created_at, u.name AS logged_by FROM symptoms s JOIN users u ON u.id = s.user_id
                WHERE s.patient_id = ? AND s.created_at > ? ORDER BY s.id DESC LIMIT 200`, pid, addDays(new Date(), -Math.min(Number(days) || 14, 365)).toISOString());
  }

  return {
    updatePatient, recordRefill, listAppointments, saveAppointment, deleteAppointment, appointmentsFor, logSymptom, listSymptoms, escalation,
    pub, signup, login, issueToken, authenticate, deviceStart, deviceLookup, deviceDecide, devicePoll, agentsFor, revokeAgent,
    patientsFor, member, resolvePatient, createPatient, invite, patientDetail, teamOf,
    medsOf, addMedication, updateMedication, removeMedication, findMed,
    schedule, getDose, recordDose, undoDose, onDuty, startShift, endShift, activity, calendarFor, log,
  };
};
