# How it works

CareLive is one server with one shared record. The web app, the iPhone app and SI assistants all go through the same rules.

```mermaid
flowchart TB
  W[Web app] -->|REST| R
  I[iPhone app] -->|REST| R
  P[Claude Code] -->|plugin| M
  O[Another SI] -->|OAuth + MCP| M
  subgraph Server
    R[server.js] --> C[care.js<br>rules]
    M[mcp.js] --> C
    C --> DB[(SQLite)]
  end
```

## The files

| File | Job |
|---|---|
| `server/server.js` | Web requests, sign-in, live updates and the calendar feed |
| `server/care.js` | Every rule: doses, shifts, symptoms, refills, appointments and permissions |
| `server/conditions.js` | Diagnoses and their symptom lists, with a source for each |
| `server/mcp.js` | The 14 tools an SI can use |
| `server/oauth.js` | Sign-in for other SI assistants |
| `server/db.js` | Database tables, password hashing and tokens |
| `server/public/index.html` | The whole web app |
| `ios/CareLive/` | The iPhone app, written in SwiftUI |
| `plugin/mcp/bridge.mjs` | Connects Claude Code to the server and signs it in |
| `plugin/skills/` | Instructions that teach the SI how to use CareLive |

## Recording a dose

1. The caregiver taps **Give now**, or tells the SI.
2. The server finds the scheduled dose. If no dose was named, it picks the one closest to the time given.
3. If that dose was already recorded, the server refuses and says who gave it and when.
4. If another dose of the same medicine was given less than half the usual gap ago, the server refuses unless a person confirms that it really happened.
5. The server saves who gave it, who recorded it, when, and how.
6. Everyone on the team who has the app open sees the change.

It also warns when the dose was at least 2 hours early or late, when someone else is on duty, and when 5 days of medicine or less are left.

## Medicine schedules

- **Fixed times**, such as 8:00 AM and 8:00 PM.
- **Every so many hours** after the last dose. If one dose is early, the next one moves too, and the app says why.

## Symptoms

The list depends on the patient's diagnosis, with emergency signs first. Each symptom gets one of three answers:

| Answer | When |
|---|---|
| Call 911 | An emergency sign on the list, or wording that sounds like one |
| Call the doctor | A symptom that needs a call, one marked moderate or severe, or the same one three times in 3 days |
| Keep watching | Everything else, with a note to call if you are worried |

The symptom lists cite sources such as MedlinePlus, the CDC and the National Institute on Aging.

## Who can do what

- People only see patients whose care team they are on.
- Each SI gets its own access, approved by a person, to either see only or to see and record.
- An SI can't change medicines, the patient's profile or the care team, and it can't approve another SI.
- Disconnecting an SI in the app ends its access right away.

## Rebuilding it

The server is the best place to start, because everything else depends on it.

1. Create the tables in `server/db.js`.
2. Write the rules in `server/care.js` as plain functions, separate from the web code.
3. Add the REST routes (`server/server.js`) and the MCP tools (`server/mcp.js`) on top of those same functions.
4. Run `npm test`. The tests in `server/test/` describe how it should behave.
5. Build the web and iPhone apps on the REST routes.
