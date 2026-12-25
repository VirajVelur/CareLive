# Server

The shared record, the safety checks, the web app and the MCP server. It has no dependencies beyond Node.js 22.13.

```bash
npm run seed   # erase the local database and add demo data
npm start      # http://localhost:4100
npm test
```

- `care.js`: every rule. Start here
- `server.js`: web requests and live updates
- `mcp.js`: tools for SI assistants
- `oauth.js`: sign-in for SI assistants
- `conditions.js`: diagnoses, symptom lists and sources
- `db.js`: database tables
- `public/`: the web app
- `test/`: automated tests

More: [setup](../docs/setup.md) and [how it works](../docs/how-it-works.md).
