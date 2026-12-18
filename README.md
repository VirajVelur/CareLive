# CareLive prototype

One shared medication record for a patient's whole care team: every dose, who gave it, and when.
People use the **web app** or **iOS app**; their **AI agents** (Claude Code now, Claude Duet later) use the same record through **MCP**.

This is the session 5 prototype. It covers every block on the exit ticket:

| Block | What's here |
|---|---|
| Web server | `server/`: accounts and sign-in, care teams, medication schedules, dose records (who, when, recorded how), duty shifts, activity feed with live updates, refill warnings, `.ics` calendar feed for Google/Apple Calendar |
| MCP server | `POST /mcp` on the same server, 9 tools, each running as the signed-in caregiver |
| iOS app | `ios/`: SwiftUI. Sign in, today's doses, give/undo a dose, see who gave each one, start/end your shift, edit medications (care parameters), team, calendar subscribe, approve AI agents |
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
npm test         # replays the session 5 demo end to end over MCP
```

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

The plugin adds `carelive_sign_in`, `carelive_auth_status` and `carelive_sign_out`.

## Rules the server enforces (for apps and agents alike)

- You only see patients whose care team you're on.
- A dose can be recorded once. A second attempt gets `ALREADY_GIVEN` with who gave it and when.
- Recording while someone else is on duty works, but warns.
- "Every N hours" medications move with the last dose, and say why (the "an hour early today" case).
- Agents get their own tokens, approved by the person, read-only or read-and-record, and can be disconnected any time.
- Supply counts down with each dose and warns at 5 days left.

## Before real patients use it

- Run it on a public HTTPS address (needed for Google Calendar and for Claude Duet, which only reaches remote MCP servers).
- Add OAuth for MCP so Duet and other cloud agents can sign in with the standard flow.
- Timezones: the prototype uses the server's timezone for schedules.
- Patient-data law: see the research brief. A family-bought app is usually outside HIPAA, but the FTC Health Breach Notification Rule and state laws (like Washington's My Health My Data Act) can apply.
