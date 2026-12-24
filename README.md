# CareLive

[![tests](../../actions/workflows/test.yml/badge.svg)](../../actions/workflows/test.yml)

One shared care record for a patient's whole care team: every dose, who gave it, and when; who's on duty; symptoms and when to call the doctor; appointments and who's taking the patient.
People use the **web app** or **iOS app**; their **AI agents** (Claude Code with the plugin, Claude Duet and other cloud agents through OAuth) use the same record through **MCP**.

It covers every block on the session 5 exit ticket, plus a few that came out of the needs finding:

| Block | What's here |
|---|---|
| Web server | `server/`: accounts and sign-in, care teams, medication schedules, dose records (who, when, recorded how), duty shifts, activity feed with live updates, refills and low-supply warnings, symptom log with escalation, appointments with an escort, `.ics` calendar feed for Google/Apple Calendar |
| MCP server | `POST /mcp` on the same server, 14 tools, each running as the signed-in caregiver |
| Agent sign-in | Two ways, both approved by the person: a device code (Claude Code plugin), and **OAuth 2.1 with PKCE and dynamic client registration** (the standard MCP flow that Claude Duet and other cloud agents use) |
| iOS app | `ios/`: SwiftUI. Today's doses with give/undo and who gave each one, shifts, medications and refills, **Health** tab (symptom logger with start times and history, 911 / call-the-doctor advice, appointments, tap to call the doctor), on-phone dose and appointment reminders, team, calendar subscribe, approve AI agents. Updates live |
| CareLive plugin | `plugin/`: installable in Claude Code. MCP bridge with agent sign-in, plus two skills (`carelive`, `carelive-setup`) |

No packages to install. The server needs **Node 22.13 or newer** (it uses Node's built-in SQLite).

## Run it

```bash
cd server
npm run seed     # demo data: Margaret (patient), Asha (on duty) and Ben (caregivers)
npm start        # http://localhost:4100
```

Demo logins: `asha@example.com` and `ben@example.com`, password `carelive-demo-2026` (made-up test accounts; remove the hint from the login screens before real use).

```bash
npm test         # 11 tests: the session 5 demo over MCP, OAuth, escalation, the plugin bridge…
```

GitHub Actions runs the tests on every push (`.github/workflows/test.yml`).

### iOS app

Open `ios/CareLive.xcodeproj` in Xcode and run on a simulator. It talks to `http://localhost:4100`.
On a real iPhone, open **Server** on the sign-in screen and enter your Mac's address, like `http://192.168.1.20:4100`.

### The plugin in Claude Code

```bash
claude plugin marketplace add /path/to/carelive
claude plugin install carelive@carelive
```

Then ask Claude: "Connect me to CareLive." It shows a link and a code; open the link, check the code, choose **See and record doses** or **Only see**, and press **Allow**. Claude finishes signing in by itself and offers to put the medication schedule on your calendar.

To try it without installing: `claude --plugin-dir ./plugin`.
If the server isn't on `localhost:4100`, set `CARELIVE_URL` before starting Claude.

### Claude Duet and other cloud agents

Run the server on a public HTTPS address (set `CARELIVE_PUBLIC_URL`), then add a custom connector with the address `https://your-server/mcp`. The agent finds the sign-in server on its own (`/.well-known/oauth-protected-resource`), registers, and sends the person to a CareLive consent page. Access tokens last an hour and refresh; disconnecting the agent in the app cuts it off at once.

## MCP tools

| Tool | Does |
|---|---|
| `get_medication_calendar` | Every dose in a date range: status, who gave it, when, and why a time moved |
| `sync_medication_calendar` | Calendar subscription link (Google/Apple) plus events with 10-minute reminders |
| `get_medication_administration` | Check one dose: given or not, by whom, when |
| `record_medication_administration` | Record a dose as given (user, time). Refuses a second record of the same dose |
| `get_care_overview`, `list_patients` | Team, who's on duty, medications, today |
| `get_on_duty`, `set_on_duty` | Who is looking after the patient; start or end your shift |
| `get_recent_activity` | Team activity and refill warnings |
| `log_symptom`, `get_symptoms` | Log what someone noticed; returns **watch**, **call the doctor** (with the doctor's number) or **call 911** |
| `get_appointments`, `save_appointment` | Doctor visits, and who's taking the patient. They appear in the calendar feed with reminders |
| `record_refill` | Add picked-up doses to the supply count |

The plugin adds `carelive_sign_in`, `carelive_auth_status` and `carelive_sign_out`.

## Rules the server enforces (for apps and agents alike)

- You only see patients whose care team you're on.
- A dose can be recorded once. A second attempt gets `ALREADY_GIVEN` with who gave it and when.
- Recording while someone else is on duty works, but warns.
- "Every N hours" medications move with the last dose, and say why (the "an hour early today" case).
- Agents get their own tokens, approved by the person, read-only or read-and-record, and can be disconnected any time.
- Supply counts down with each dose and warns at 5 days left.
- Symptoms escalate by simple, visible rules: red-flag words (chest pain, trouble breathing, stroke signs, seizure…) mean **call 911**; a fall, fever, new confusion, a moderate or severe symptom, or the same symptom three times in three days mean **call the doctor**. Every answer says it's general guidance, not medical advice.
- Read-only agents can't record anything: doses, symptoms, appointments or refills.

## Before real patients use it

- Run it on a public HTTPS address (needed for Google Calendar and for Claude Duet, which only reaches remote MCP servers).
- Have a clinician review the escalation rules and wording.
- Push notifications from the server (the iOS reminders are local to each phone today).
- Timezones: the prototype uses the server's timezone for schedules.
- Patient-data law: see the research brief. A family-bought app is usually outside HIPAA, but the FTC Health Breach Notification Rule and state laws (like Washington's My Health My Data Act) can apply.
