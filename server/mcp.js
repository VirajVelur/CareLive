// CareLive MCP server: a Model Context Protocol endpoint (Streamable HTTP, JSON responses) at POST /mcp.
// Every tool runs as the signed-in caregiver, through the same rules as the apps (see care.js).
import { CareError } from './care.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const patientArg = { patient: { type: 'string', description: 'Patient id or name. Leave out if you care for only one person.' } };
const ro = { readOnlyHint: true, openWorldHint: false };

export const TOOLS = [
  {
    name: 'list_patients',
    title: 'List patients',
    description: 'List the people the signed-in caregiver is on the care team for, with their role.',
    inputSchema: { type: 'object', properties: {} },
    annotations: ro,
  },
  {
    name: 'get_care_overview',
    title: 'Care overview',
    description: "One patient's care team (and who is on duty now), medications with schedules and supply, and today's doses with who gave each one.",
    inputSchema: { type: 'object', properties: { ...patientArg } },
    annotations: ro,
  },
  {
    name: 'get_medication_calendar',
    title: 'Get medication calendar',
    description: 'Every scheduled dose in a date range, each with its status (given, due, overdue, upcoming) and, if given, who gave it and when. Notes explain doses that moved from their usual time.',
    inputSchema: { type: 'object', properties: { ...patientArg,
      from: { type: 'string', description: 'First day, YYYY-MM-DD. Default today.' },
      days: { type: 'integer', minimum: 1, maximum: 31, description: 'How many days. Default 1.' } } },
    annotations: ro,
  },
  {
    name: 'sync_medication_calendar',
    title: 'Sync medication calendar',
    description: "Get what's needed to put the medication schedule on the caregiver's own calendar: a subscription link that Google Calendar and Apple Calendar keep in sync (with 10-minute reminders), plus the next week of doses as events, for agents that add events through their own calendar tools.",
    inputSchema: { type: 'object', properties: { ...patientArg,
      days: { type: 'integer', minimum: 1, maximum: 14, description: 'Days of events to return. Default 7.' } } },
    annotations: ro,
  },
  {
    name: 'get_medication_administration',
    title: 'Check one dose',
    description: 'Check a single dose: was it given, by whom and when. Picks the dose closest to now (or to `date`) unless `scheduled_for` names one exactly. Always call this before giving or recording a dose.',
    inputSchema: { type: 'object', properties: { ...patientArg,
      medication: { type: 'string', description: 'Medication name or id.' },
      scheduled_for: { type: 'string', description: 'Exact scheduled time (ISO), from the calendar.' },
      date: { type: 'string', description: 'A time to look near, ISO or HH:MM today. Default now.' } } },
    annotations: ro,
  },
  {
    name: 'record_medication_administration',
    title: 'Record a dose as given',
    description: "Record that a dose was given. By default the signed-in caregiver gave it, just now. Refuses if that dose was already given (and says by whom), so a patient is never double-dosed. Only call this after the person confirms they actually gave it, and say back which scheduled dose (its local time) you are recording first; get_medication_administration lists open_doses when there is more than one.",
    inputSchema: { type: 'object', properties: { ...patientArg,
      medication: { type: 'string', description: 'Medication name or id.' },
      scheduled_for: { type: 'string', description: 'Exact scheduled time (ISO) of the dose, if known.' },
      given_at: { type: 'string', description: 'When it was given, ISO or HH:MM today. Default now.' },
      given_by_email: { type: 'string', description: 'Only if someone else on the team gave it.' },
      notes: { type: 'string', description: 'Optional note, e.g. "taken with breakfast".' },
      confirm_early: { type: 'boolean', description: 'Only after a TOO_SOON refusal, when the person confirms the extra dose really was given.' } },
      required: ['medication'] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'get_on_duty',
    title: "Who's on duty",
    description: 'Who is looking after the patient right now, and until when.',
    inputSchema: { type: 'object', properties: { ...patientArg } },
    annotations: ro,
  },
  {
    name: 'set_on_duty',
    title: 'Start or end my shift',
    description: 'Start a duty shift for the signed-in caregiver (default 8 hours from now) or end the current one.',
    inputSchema: { type: 'object', properties: { ...patientArg,
      action: { type: 'string', enum: ['start', 'end', 'drop'], description: "start (now, or later with start_at), end the current one, or drop a planned shift by shift_id." },
      hours: { type: 'number', description: 'Shift length when starting. Default 8.' },
      start_at: { type: 'string', description: 'ISO time to plan a future shift.' },
      shift_id: { type: 'integer', description: 'For drop.' } },
      required: ['action'] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'log_symptom',
    title: 'Log a symptom',
    description: "Log something the caregiver noticed about the patient (pain, confusion, a fall, fever…). The whole team sees it. Returns CareLive's escalation level, 'watch', 'call_doctor' or 'emergency', with advice and the doctor's number. Always tell the person the advice; for 'emergency', tell them to call 911 first, before anything else.",
    inputSchema: { type: 'object', properties: { ...patientArg,
      symptom: { type: 'string', description: 'Short description in the caregiver\'s words, e.g. "more confused than usual".' },
      severity: { type: 'string', enum: ['mild', 'moderate', 'severe'], description: "The caregiver's own judgement. Ask if unsure." },
      notes: { type: 'string', description: 'Details: what helped, temperature, etc.' },
      noticed_at: { type: 'string', description: 'When it started, as an ISO 8601 time, if the caregiver said. Leave out for now.' },
      entries: { type: 'array', description: 'Several symptoms at once instead of symptom/severity: [{ code (from the patient\'s symptom checklist) or symptom, severity, notes, noticed_at }].', items: { type: 'object' } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_symptoms',
    title: 'Symptom log',
    description: 'Symptoms the team logged recently, newest first, with when each one started and the escalation level given at the time. Useful before a doctor visit.',
    inputSchema: { type: 'object', properties: { ...patientArg, days: { type: 'integer', minimum: 1, maximum: 365, description: 'Default 14.' } } },
    annotations: ro,
  },
  {
    name: 'get_appointments',
    title: 'Appointments',
    description: 'Upcoming doctor visits and other appointments, with who is taking the patient.',
    inputSchema: { type: 'object', properties: { ...patientArg,
      from: { type: 'string', description: 'First day, YYYY-MM-DD. Default today.' },
      days: { type: 'integer', minimum: 1, maximum: 366, description: 'Default 60.' } } },
    annotations: ro,
  },
  {
    name: 'save_appointment',
    title: 'Add or change an appointment',
    description: 'Add an appointment, or change one by id (e.g. to say who is taking the patient). Ask the person to confirm the details first.',
    inputSchema: { type: 'object', properties: { ...patientArg,
      id: { type: 'integer', description: 'Only when changing an existing appointment.' },
      title: { type: 'string', description: 'e.g. "Neurologist: Dr. Rao".' },
      starts_at: { type: 'string', description: 'ISO 8601 date and time.' },
      duration_min: { type: 'integer' },
      location: { type: 'string' },
      notes: { type: 'string', description: 'e.g. questions to ask, bring the medication list.' },
      escort_email: { type: 'string', description: 'Care team member taking the patient.' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'record_refill',
    title: 'Record a refill',
    description: 'Add picked-up doses to a medication\'s supply so CareLive can warn before it runs out.',
    inputSchema: { type: 'object', properties: { ...patientArg,
      medication: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 1000, description: 'Doses picked up.' } },
      required: ['medication', 'count'] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'get_recent_activity',
    title: 'Recent activity',
    description: "The care team's recent activity: doses given, shifts, medication changes, refill warnings.",
    inputSchema: { type: 'object', properties: { ...patientArg, limit: { type: 'integer', minimum: 1, maximum: 100 } } },
    annotations: ro,
  },
];

const WRITE_TOOLS = new Set(['record_medication_administration', 'set_on_duty', 'log_symptom', 'save_appointment', 'record_refill']);

export const INSTRUCTIONS = `CareLive keeps one shared medication record for a patient's whole care team.
You act as the signed-in caregiver. Before anyone gives a dose, check it with get_medication_administration so nobody double-doses.
Only record a dose after the person confirms they gave it. If log_symptom returns 'emergency', tell the person to call 911 before anything else. Pass on CareLive's advice as written: never tell anyone to give, hold, skip or add a dose, or to take any medicine (aspirin included); that is for the doctor, pharmacist or 911.
Times are ISO 8601; show them to people in their local time.`;

export function makeMcpHandler(care, getBase) {
  async function callTool(auth, name, args = {}) {
    const tool = TOOLS.find(t => t.name === name);
    if (!tool) throw new CareError(400, 'UNKNOWN_TOOL', `Unknown tool ${name}.`);
    if (!auth) throw new CareError(401, 'NOT_SIGNED_IN', 'Not signed in to CareLive. Run the carelive_sign_in tool (Claude Code plugin) or connect with a CareLive token.');
    if (WRITE_TOOLS.has(name) && !auth.scopes.includes('write'))
      throw new CareError(403, 'READ_ONLY', 'This agent was given read-only access. Ask the person to reconnect it with permission to record doses.');
    const u = auth.user;
    const via = auth.kind === 'agent' ? `agent:${auth.client_name}` : 'app';
    const pid = () => care.resolvePatient(u, args.patient);
    switch (name) {
      case 'list_patients': return { patients: care.patientsFor(u) };
      case 'get_care_overview': { const id = pid(); return { ...care.patientDetail(u, id), today: care.schedule(u, id, {}).doses, symptoms_last_2_days: care.listSymptoms(u, id, { days: 2 }) }; }
      case 'get_medication_calendar': return care.schedule(u, pid(), { from: args.from, days: args.days });
      case 'sync_medication_calendar': {
        const id = pid();
        const baseUrl = getBase();
        const https = `${baseUrl}/cal/${u.cal_token}.ics`;
        const { doses } = care.schedule(u, id, { days: Math.min(Number(args.days) || 7, 14) });
        return {
          subscribe_url: https,
          webcal_url: https.replace(/^https?:/, 'webcal:'),
          how_to: {
            google_calendar: 'calendar.google.com → Other calendars → + → From URL → paste subscribe_url. Google refreshes subscribed calendars every few hours.',
            apple_calendar: 'Open webcal_url on the iPhone or Mac, or Calendar → File → New Calendar Subscription.',
            note: baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1') ? 'This server is on localhost, so Google cannot reach the link until CareLive runs on a public address. Apple Calendar on this Mac can.' : undefined,
          },
          reminder_minutes_before: 10,
          events: doses.filter(d => d.status !== 'given').map(d => ({
            title: `${d.medication}${d.dose ? ' ' + d.dose : ''}`, start: d.scheduled_for, duration_minutes: 15,
            description: [d.instructions, d.note].filter(Boolean).join(' '), reminder_minutes_before: 10,
            id: `carelive-${d.medication_id}-${d.scheduled_for}`,
          })),
        };
      }
      case 'get_medication_administration': return care.getDose(u, pid(), args);
      case 'record_medication_administration': return care.recordDose(u, pid(), args, via);
      case 'get_on_duty': { const id = pid(); return { on_duty: care.onDuty(id), upcoming: care.listShifts(u, id).shifts, team: care.teamOf(id) }; }
      case 'set_on_duty': { const id = pid(); if (args.action === 'drop') return care.dropShift(u, id, args.shift_id); return { on_duty: args.action === 'end' ? care.endShift(u, id) : care.startShift(u, id, { hours: args.hours, start_at: args.start_at }) }; }
      case 'log_symptom': return care.logSymptom(u, pid(), args, via);
      case 'get_symptoms': return { symptoms: care.listSymptoms(u, pid(), args) };
      case 'get_appointments': return { appointments: care.listAppointments(u, pid(), args) };
      case 'save_appointment': { const { id, patient, ...b } = args; return care.saveAppointment(u, pid(), b, id); }
      case 'record_refill': return care.recordRefill(u, pid(), args);
      case 'get_recent_activity': return { activity: care.activity(u, pid(), args.limit) };
    }
  }

  // Handle one JSON-RPC message. Returns a response object, or null for notifications.
  async function handle(msg, auth) {
    const { id, method, params = {} } = msg ?? {};
    const isNote = id === undefined || id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id, result });
    const fail = (code, message) => (isNote ? null : { jsonrpc: '2.0', id, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return fail(-32600, 'Invalid request');
    switch (method) {
      case 'initialize': {
        const want = params.protocolVersion;
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'carelive', title: 'CareLive', version: '0.1.0' },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        try {
          const data = await callTool(auth, params.name, params.arguments || {});
          return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: false });
        } catch (e) {
          if (!(e instanceof CareError)) { console.error(e); return ok({ content: [{ type: 'text', text: 'CareLive server error.' }], isError: true }); }
          const data = { error: e.code, message: e.message, ...e.extra };
          return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError: true });
        }
      }
      default:
        if (method.startsWith('notifications/')) return null;
        return fail(-32601, `Method not found: ${method}`);
    }
  }

  return { handle };
}
