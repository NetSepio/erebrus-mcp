# erebrus-mcp

MCP server so **agents** can onboard onto [Erebrus](https://erebrus.io): authenticate (wallet or email), create orgs, mint API keys and node registration tokens, run nodes (via install plan + registration token), provision VPN clients, and use Drop — against the public gateway API.

### Transports

| Transport | When to use |
|-----------|-------------|
| **stdio** (default) | Most agents/IDEs — Grok, Cursor, Claude Code spawn the process |
| **HTTP** (local) | Allowed — agent or tooling connects to a local MCP URL (`/mcp`) |

Both share the same tools and session auth (wallet/email). You do **not** need a remote hosted MCP for agents; local stdio or local HTTP is enough. Dockerfile/compose ship the binary for packaging (`stdio` by default; pass `--http` for a local HTTP listener). stdio does not use `MCP_AUTH_TOKEN`. HTTP refuses to start without it (at least 16 characters) and binds `127.0.0.1` unless `MCP_HOST` is set.

**Not exposed:** admin, leaderboard/rank/perks/social, deep firewall rule editing, billing webhooks.

## Quick start (stdio — default)

```bash
# from npm (once published)
npx -y @netsepio/erebrus-mcp

# from clone
npm install && npm run build && node dist/index.js
```

### Grok

```toml
# ~/.grok/config.toml
[mcp_servers.erebrus]
command = "npx"
args = ["-y", "@netsepio/erebrus-mcp"]
env = { EREBRUS_GATEWAY_URL = "https://gateway.erebrus.io" }
```

Or pin a local build:

```toml
[mcp_servers.erebrus]
command = "node"
args = ["/absolute/path/to/erebrus-mcp/dist/index.js"]
env = { EREBRUS_GATEWAY_URL = "https://gateway.erebrus.io" }
```

### Cursor / Claude Code

```json
{
  "mcpServers": {
    "erebrus": {
      "command": "npx",
      "args": ["-y", "@netsepio/erebrus-mcp"],
      "env": {
        "EREBRUS_GATEWAY_URL": "https://gateway.erebrus.io"
      }
    }
  }
}
```

Agents authenticate with tools (wallet or email). No env token required for interactive use.

## Local HTTP (optional)

Agents may run the MCP as a **local HTTP** server and connect with a URL transport. HTTP **requires** `MCP_AUTH_TOKEN` (at least 16 characters) and refuses to listen without it. The default bind is loopback (`127.0.0.1`). stdio does not require the token.

```bash
# Generate a token once and keep it: clients send it as the Bearer token.
# There is no default, and anything shorter than 16 characters is refused.
export MCP_AUTH_TOKEN="$(openssl rand -hex 32)"

# from clone
npm run build
node dist/index.js --http
# or: MCP_TRANSPORT=http MCP_PORT=3100 node dist/index.js

# Docker image, HTTP mode. The host port is loopback, not 0.0.0.0.
# MCP_HOST=0.0.0.0 is the container network namespace only, so the published
# port can reach the process. It is not the image default: without it the
# process binds loopback inside the container and the published port reaches
# nothing. /healthz then requires the same Bearer token, because that bind is
# not loopback. `-e MCP_AUTH_TOKEN` passes the exported token through.
docker run --rm -p 127.0.0.1:3100:3100 \
  -e EREBRUS_GATEWAY_URL=https://gateway.erebrus.io \
  -e MCP_AUTH_TOKEN \
  -e MCP_HOST=0.0.0.0 \
  ghcr.io/netsepio/erebrus-mcp:latest \
  --http

# Compose, HTTP mode, from a clone. The compose file already sets
# MCP_HOST=0.0.0.0 inside the container and publishes 127.0.0.1:3100 only.
MCP_TRANSPORT=http docker compose up
```

- Endpoint: `http://127.0.0.1:3100/mcp`  
- Health: `http://127.0.0.1:3100/healthz` (open on a loopback bind; the same Bearer token is required when `MCP_HOST` is not `127.0.0.1`, `::1`, or `localhost`, which includes both container recipes above)  
- Required for HTTP: `MCP_AUTH_TOKEN`, at least 16 characters → clients send `Authorization: Bearer <token>`  

Example Grok remote-style config against **localhost**:

```toml
[mcp_servers.erebrus_http]
url = "http://127.0.0.1:3100/mcp"
headers = { Authorization = "Bearer <MCP_AUTH_TOKEN>" }
```

Session auth to the **Erebrus gateway** is still via wallet/email tools (or optional `EREBRUS_BEARER_TOKEN`). `MCP_AUTH_TOKEN` locks the HTTP listener. It is not used for stdio.

Optional env (see [`.env.example`](./.env.example)):

| Env | Use |
|-----|-----|
| `EREBRUS_GATEWAY_URL` | Gateway base (default `https://gateway.erebrus.io`) |
| `EREBRUS_BEARER_TOKEN` | Optional pre-seeded user PASETO (CI/operators only) |
| `EREBRUS_API_KEY` | Org API key — today only `/api/v2/org/*` (VPN clients + usage) |
| `EREBRUS_DEFAULT_ORG_ID` | Default `org_id` when tools omit it |
| `EREBRUS_SINGBOX_PATH` | sing-box binary for agent egress (the Docker image bakes one in) |
| `EREBRUS_EGRESS_MAX_SESSIONS` | Concurrent egress tunnels, default 2 |

## Auth model

Agents **log in via tools**, not a pre-shared MCP secret:

| Flow | Tools |
|------|--------|
| Wallet | `auth_wallet_challenge` → sign message → `auth_wallet_complete` |
| Email OTP | `auth_email_login_start` → read code → `auth_email_login_verify` |
| Import | `auth_import_token` (existing PASETO) |
| Status | `auth_status`, `auth_methods`, `auth_logout` |

Successful login stores a **user PASETO in the MCP session** for that process.  
`EREBRUS_BEARER_TOKEN` is an **optional env fallback** only.

| Credential | Source | Use |
|------------|--------|-----|
| Session PASETO | auth tools | Orgs, keys, node tokens, VPN, Drop |
| Env PASETO | `EREBRUS_BEARER_TOKEN` | Fallback if no session login |
| Org API key | `EREBRUS_API_KEY` | `/api/v2/org/*` only (VPN/usage) until gateway expands scopes |

**Agent responsibilities outside MCP:** wallet signing or reading email OTP; choosing a VPS and running the install command from `node_install_plan` with the registration token.

## Tool map

### Session / health
`gateway_health`, `whoami`, `auth_*`

### Orgs & keys
`org_create`, `org_list`, `org_get`, `org_entitlements`, `apikey_create`, `apikey_list`, `apikey_revoke`

### Nodes
`node_registration_token_create`, `org_nodes_list`, `org_node_get`, `operator_nodes_list`, `nodes_directory`, `node_install_plan`

### VPN
`vpn_client_list`, `vpn_client_create`, `vpn_client_get_config`, `vpn_client_delete`, `org_vpn_client_create`, `org_vpn_client_list`, `org_usage`

### Private networks
`list_networks`, `list_services`

Both are read-only and need a gateway with private networks enabled. On a gateway without them, the tools return an error that says so.

### Agent egress
`vpn_egress_start`, `vpn_egress_status`, `vpn_egress_stop`, `vpn_regions_list`

### Drop
`drop_nodes_list`, `drop_upload_reserve`, `drop_upload_content`, `drop_upload_status`, `drop_files_list`, `drop_file_get`, `drop_file_delete`, `drop_usage`, `org_drop_files`, `org_drop_usage`

## Agent egress

`vpn_egress_start` provisions a VPN client, runs the tunnel in this process and
returns a loopback proxy URL (`http://127.0.0.1:<port>`, also usable as
`socks5h://`). It verifies the tunnel before returning by reading the egress IP
through it, because an agent handed a proxy URL has no other way to know the
tunnel carries traffic. `vpn_egress_stop` tears the tunnel down **and** deletes
the provisioned client, so no peer slot is left held; the same cleanup runs if
this process exits.

Be precise about who sees what:

| Observer | What they see |
|-----|-----|
| The destination | the Erebrus node's egress IP, in the region asked for — this is what unlocks geofenced and IP-blocked content |
| The node operator | this host's IP, because this host dials the node. Two-hop closes that and is not implemented yet |
| The local machine | everything. This is a local process; anything with root on the agent host sees the traffic and the keys |

That is the whole claim. It is not anonymity.

Use `socks5h://` or an HTTP `CONNECT`-capable client, not a client that resolves
hostnames itself: a locally-resolved hostname tells the agent's own resolver
every site it visits while the agent believes it is tunnelled.

Needs a user session (the wallet/email login tools or `EREBRUS_BEARER_TOKEN`).
An org API key alone is not enough today: the gateway exposes the client config
only on the user route, so `vpn_egress_start` cannot fetch a credential bundle
with `X-Api-Key`.

## Suggested agent flow

1. `auth_methods` → wallet or email login tools  
2. `whoami` → `org_create` / `org_list`  
3. Optional `apikey_create` (store secret offline)  
4. `node_registration_token_create` → `node_install_plan` → run installer on the agent’s chosen VPS  
5. `vpn_client_create` + `vpn_client_get_config`  
6. Drop: `drop_nodes_list` → reserve → upload content  
7. Egress: `vpn_regions_list` → `vpn_egress_start` → use `proxy_url` → `vpn_egress_stop`  

## Develop

```bash
npm install
npm run typecheck
npm run build
npm run dev              # stdio
export MCP_AUTH_TOKEN="$(openssl rand -hex 32)"  # HTTP needs one, 16+ characters
node dist/index.js --http  # local HTTP on 127.0.0.1:3100
```

Requirements: Node.js ≥ 20.

## Docker image

CI publishes `ghcr.io/netsepio/erebrus-mcp` (GHCR). Default entrypoint is **stdio** and does not require `MCP_AUTH_TOKEN`. Pass `--http` for an HTTP listener; that mode requires the token (at least 16 characters) and binds loopback unless `MCP_HOST` is set, so in a container set `MCP_HOST=0.0.0.0` and publish the port on `127.0.0.1`.

```bash
docker pull ghcr.io/netsepio/erebrus-mcp:latest

# stdio (attach stdin/stdout)
docker run --rm -i \
  -e EREBRUS_GATEWAY_URL=https://gateway.erebrus.io \
  ghcr.io/netsepio/erebrus-mcp:latest

# local HTTP (token required, 16+ characters; host port on loopback)
# MCP_HOST=0.0.0.0 is inside the container only, so Docker can forward to it.
export MCP_AUTH_TOKEN="$(openssl rand -hex 32)"
docker run --rm -p 127.0.0.1:3100:3100 \
  -e EREBRUS_GATEWAY_URL=https://gateway.erebrus.io \
  -e MCP_AUTH_TOKEN \
  -e MCP_HOST=0.0.0.0 \
  ghcr.io/netsepio/erebrus-mcp:latest \
  --http
```

## Security

- HTTP requires `MCP_AUTH_TOKEN` (at least 16 characters, compared in constant time) and binds `127.0.0.1` unless `MCP_HOST` is set. Do not publish that port on `0.0.0.0`. `/healthz` requires the same token when the bind is not loopback.  
- HTTP client path allowlist blocks admin/rank/social/firewall-rules/referrals.  
- One-time secrets (`api_key`, `ere_reg_*`, PASETO) — store offline; avoid chat logs.  
- Drop upload via MCP is capped at ~15MB base64 payload.  
- Do not commit `.env` or long-lived tokens.  

## CI

- **CI** — typecheck + build on push/PR to `main`  
- **Docker** — build/push `ghcr.io/netsepio/erebrus-mcp` on `main` and version tags  
- **npm** — publish `@netsepio/erebrus-mcp` on `v*` tags when `NPM_TOKEN` is set  

## License

MIT (see [`LICENSE`](./LICENSE)).
