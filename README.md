# CareLive

[![tests](https://github.com/VirajVelur/CareLive/actions/workflows/test.yml/badge.svg)](https://github.com/VirajVelur/CareLive/actions/workflows/test.yml)

**One shared record that helps a whole family care for someone, by app or by SI.**

When several people look after the same person, each one only knows part of what happened. CareLive shows everyone the same doses, symptoms, appointments and shifts, so a dose is less likely to be missed or given twice. You can tap a button in the app, or just tell your SI assistant what happened.

[![Watch the CareLive video (3:35)](docs/images/video.jpg)](https://drive.google.com/file/d/1QJazD8eeerj_IBte7hILeCMJdGuTbrvO/view)

*Watch the video (3:35). No sign-in needed.*

<p>
  <img src="docs/images/today.png" width="240" alt="The Today page: Metformin is marked as given by Asha at 6:32 AM, with later doses below">
  <img src="docs/images/log-symptoms.png" width="240" alt="Logging a symptom from a list that fits the patient's diagnosis, with an Emergency? Call 911 button at the bottom">
  <img src="docs/images/symptom-history.png" width="240" alt="Symptom history showing that dizziness came back three times">
</p>

*All people and health details shown here are made up.*

## What it does

- **Doses:** see what is due, who gave it and when. The same scheduled dose can't be recorded twice, and a dose too soon after the last one is stopped unless a person confirms it.
- **Symptoms:** log from a list that fits the patient's diagnosis, see what keeps coming back, and get general guidance on when to call the doctor or 911.
- **The team:** shifts, appointments, refill warnings, and a calendar feed for Apple or Google Calendar.
- **SI assistants:** 14 tools over [MCP](https://modelcontextprotocol.io), an open standard for connecting SI to apps. CareLive has been tested with Claude.

## Try it

You need [Node.js](https://nodejs.org) 22.13 or newer. There is nothing else to install.

```bash
git clone https://github.com/VirajVelur/CareLive.git
cd CareLive/server
npm run seed   # fills in demo data
npm start      # runs CareLive at http://localhost:4100
```

Open <http://localhost:4100> and sign in as `asha@example.com` with the password `carelive-demo-2026`. To see the other side, sign in as `ben@example.com` in a private window with the same password. Give a dose as Asha and watch it change on Ben's screen.

**iPhone app:** with the server running, open `ios/CareLive.xcodeproj` in Xcode and press Run.

**Claude Code:** with the server running, add the plugin and then say "Connect me to CareLive."

```bash
claude plugin marketplace add VirajVelur/CareLive
claude plugin install carelive@carelive
```

The [setup guide](docs/setup.md) covers real iPhones, other SI assistants, settings and common problems.

## How it works

```mermaid
flowchart LR
  A[Web app] --> S
  B[iPhone app] --> S
  C[SI assistant] -->|MCP| S
  S[CareLive server<br>safety checks] --> D[(Shared record)]
```

The SI handles the conversation. The server runs the safety checks, and they are the same for every person, app and SI. Instructions to an SI are only requests, so the checks that protect a patient are in code that can be tested.

## What's in this repo

| Folder | What's there |
|---|---|
| [`server/`](server) | The shared record, safety checks, web app and MCP server |
| [`ios/`](ios) | The iPhone app |
| [`plugin/`](plugin) | The Claude Code plugin |
| [`docs/`](docs) | Setup, how it works, the tools, safety and testing |

## Testing

```bash
cd server
npm test
```

The 11 automated tests also run on GitHub after every push. [Testing](docs/testing.md) has the results of trying CareLive with an SI, including what went wrong.

## Where it stands

CareLive is a prototype. No real families have used it yet, a clinician hasn't reviewed the symptom guidance, and it isn't ready for real medical data. It gives general guidance, not medical advice. In an emergency, call 911. See [safety and limits](docs/safety.md).

Claude Code helped write and test the code.
