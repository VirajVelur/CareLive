# Claude Code plugin

Lets Claude Code read and update the CareLive record, after you approve it.

```bash
claude plugin marketplace add VirajVelur/CareLive
claude plugin install carelive@carelive
```

Start the [server](../server), then tell Claude "Connect me to CareLive."

- `mcp/bridge.mjs`: connects Claude Code to the server and handles sign-in
- `skills/carelive/`: how to use the record safely
- `skills/carelive-setup/`: first-time setup

More: [setup](../docs/setup.md#claude-code) and the [list of tools](../docs/mcp-tools.md).
