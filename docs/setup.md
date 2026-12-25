# Setup

## Server and web app

You need [Node.js](https://nodejs.org) 22.13 or newer, because CareLive uses Node's built-in SQLite database. There are no packages to install.

```bash
git clone https://github.com/VirajVelur/CareLive.git
cd CareLive/server
npm run seed
npm start
```

Open <http://localhost:4100>.

`npm run seed` **erases the local database** and fills it with made-up people: Margaret (the patient), and Asha and Ben (her caregivers).

| Demo account | Password |
|---|---|
| `asha@example.com` | `carelive-demo-2026` |
| `ben@example.com` | `carelive-demo-2026` |

To start with an empty record, skip the seed step and create an account on the sign-in page.

### Settings

All of these are optional environment variables.

| Name | What it does | Default |
|---|---|---|
| `PORT` | Port the server uses | `4100` |
| `CARELIVE_DB` | Where the database file is saved | `server/data/carelive.db` |
| `CARELIVE_PUBLIC_URL` | The server's public address, used in sign-in and calendar links | `http://localhost:4100` |
| `CARELIVE_OFFLINE` | Set to `1` to skip looking up MedlinePlus pages | off |

## iPhone app

You need a Mac with Xcode. The app runs on iOS 17 or newer.

1. Start the server.
2. Open `ios/CareLive.xcodeproj`.
3. Pick an iPhone simulator and press **Run**.
4. Sign in with a demo account.

On a real iPhone, choose your own team under **Signing & Capabilities** first. Keep the phone and the Mac on the same Wi-Fi. On the sign-in screen, open **Server** and enter the Mac's address, such as `http://192.168.1.20:4100`.

## Claude Code

Start the server, then run:

```bash
claude plugin marketplace add VirajVelur/CareLive
claude plugin install carelive@carelive
```

1. Start Claude Code and say "Connect me to CareLive."
2. Open the link it gives you and sign in.
3. Check that the code matches.
4. Choose **See and record doses** or **Only see**, then press **Allow**.

You can try the plugin from a copy of this repo without installing it: `claude --plugin-dir ./plugin`.

If your server isn't at `http://localhost:4100`, set `CARELIVE_URL` before you start Claude Code.

## Another SI assistant

CareLive uses the standard way for MCP apps to sign in (OAuth 2.1 with PKCE and dynamic client registration), so an SI that supports remote MCP servers should be able to connect. Only Claude has been tested.

1. Run the server at a public HTTPS address and set `CARELIVE_PUBLIC_URL` to it.
2. In the SI's settings, add a custom connector with the address `https://your-server/mcp`.
3. Sign in to CareLive when it asks, and choose what the SI may do.

Only use made-up data. Read [safety and limits](safety.md) before you put CareLive on a public address.

## Common problems

| Problem | Try this |
|---|---|
| `No such built-in module: node:sqlite` | Update Node.js to 22.13 or newer |
| The port is already in use | Start with `PORT=4200 npm start`, then use that address in the app and plugin |
| The iPhone can't reach the server | Use the Mac's network address, not `localhost`, and check that both are on the same Wi-Fi |
| Google Calendar can't load the feed | It needs a public address. Apple Calendar on the same Mac works with `localhost` |
| The SI says it isn't signed in | Say "Connect me to CareLive" |
