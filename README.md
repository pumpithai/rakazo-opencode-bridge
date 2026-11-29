# rakazo-opencode-bridge

MCP bridge that lets Rakazo (192.168.9.103) run the OpenCode CLI on ZENITH-DEV (192.168.10.215) as a tool, bypassing the anonymous free-tier HTTP limit.

## Run

```sh
npm install
export BRIDGE_TOKEN=...   # or use the EnvironmentFile
node server.js
```

The server binds `0.0.0.0:${PORT:-18140}` and serves MCP at `/mcp`.

Token and allow-list:

- `BRIDGE_TOKEN` (required) — shared secret, loaded from the systemd EnvironmentFile (`~/.config/rakazo-opencode-bridge/env`, mode 0600).
- `BRIDGE_ALLOW` (optional, default `127.0.0.1,::1,192.168.9.103`) — comma-separated allowed client IPs.
- `PORT` (optional, default `18140`).
- `MODEL` (optional in the tool call, default `opencode/big-pickle`).

### Free-tier note

The tool runs the OpenCode CLI, so it consumes OpenCode's free tier for the model it is given. The
default is `opencode/big-pickle` because `opencode/beam-free` was returning `Free usage limit reached`
at the time of writing; pass `model` explicitly when a different one has quota. A model with no quota
fails fast with the upstream error in the tool result (exit code 1).

## Test

Local smoke test (requires the service running):

```sh
scripts/smoke.sh
```

It initializes, lists tools, calls `opencode_run` with `Reply with exactly: BRIDGE_OK`, and asserts `BRIDGE_OK` appears.

## Register in Rakazo

Run on the Rakazo database host (coordinator step):

```sql
INSERT INTO mcp_servers (transport, endpoint, headers, enabled)
VALUES (
  'http',
  'http://192.168.10.215:18140/mcp',
  '{"Authorization": "Bearer <token>"}'::jsonb,
  true
);

-- attach to a bot (replace <bot_id> and <mcp_server_id>):
INSERT INTO bot_mcp_servers (bot_id, mcp_server_id)
VALUES (<bot_id>, <mcp_server_id>);
```

## Rollback

```sh
systemctl --user disable --now rakazo-opencode-bridge.service
rm ~/.config/systemd/user/rakazo-opencode-bridge.service
systemctl --user daemon-reload
rm ~/.config/rakazo-opencode-bridge/env
# remove DB rows:
# DELETE FROM bot_mcp_servers WHERE mcp_server_id = <id>;
# DELETE FROM mcp_servers WHERE endpoint = 'http://192.168.10.215:18140/mcp';
```

## Service

The systemd --user unit is `rakazo-opencode-bridge.service`. Install:

```sh
cp rakazo-opencode-bridge.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now rakazo-opencode-bridge.service
```
