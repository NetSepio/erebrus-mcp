# S0 fix design

The fix is implemented in the following commit. Device/lab re-proof of the running process is recorded from unit tests. Do not tag, publish to npm, or push this branch. `.github/workflows/docker.yml` pushes `ghcr.io/netsepio/erebrus-mcp:latest` on every push to `main`.

## HTTP

Intended behavior:

- HTTP mode refuses to start when `MCP_AUTH_TOKEN` is unset or empty. The process exits non-zero and does not listen.
- The default bind is loopback. `MCP_HOST` is honored only when the operator sets it.
- The SDK localhost `Host` check is not the security boundary. `createMcpExpressApp()` must be given the real bind host, or an allowlist that matches it.
- When the operator sets a non-loopback host, the token still applies to `/mcp`. `/healthz` must not be an unauthenticated control-plane path on that interface.
- `Dockerfile` must not force `MCP_HOST=0.0.0.0`. `docker-compose.yml` must not publish `3100` on all host interfaces by default. A published binding, if kept for an explicit HTTP run, is loopback on the host and still requires the token.
- stdio stays the default and does not gain this token requirement.

## Agent tunnel

Intended behavior, on every network, not only a public route:

- Unsolicited connections that arrive from the WireGuard endpoint are rejected by default.
- Sharing stays off until one explicit authorization names one service, one port, and one peer identity. No wildcard address, no second port, and no second identity in that authorization.
- The mixed inbound stays on `127.0.0.1`. It is not part of the share, and it is not reachable from the tunnel.
- The existing `127.0.0.0/8` direct rule must not apply to traffic whose ingress is the WireGuard endpoint. Agent-originated proxy traffic may still use that rule. The peer handshake bypass stays a single direct rule.
- The reject is ingress-scoped and is ordered ahead of the loopback direct rule. The sing-box 1.11.15 field name is confirmed against that binary at implementation time. There is no TUN.

## Release gate

No version bump, `v*` tag, npm publish, or release until an S0 gate passes. This branch is not pushed as part of the design.

## Test plan

Unit tests that do not need a running process are in the implementation commit. Device/lab re-proof of the running process is recorded from those unit tests.

- `loadConfig` defaults: HTTP host loopback, port 3100, token unset. An empty token stays unset. An explicit `MCP_HOST` overrides the host.
- The HTTP start path returns or exits before `listen` when the token is missing. A test must not bind a non-loopback address on the host.
- With the token set and the default host, a second container on an isolated bridge with no published ports cannot connect. Loopback inside the server container can, and a missing credential is rejected.
- With the token and an explicit non-loopback host, the second container can reach `/mcp` only with the credential. `/healthz` on that interface is not an open control-plane path.
- `buildEgressConfig` still has one loopback mixed inbound and no TUN. It also has an ingress reject for the WireGuard endpoint, and the loopback direct rule does not cover that ingress. The default share list is empty.
- One explicit share adds a single allow for the named port and the named peer identity, and no other inbound accept.
- Isolated bridge, no published ports, disposable keys, sing-box 1.11.15, not a real node: after the handshake, a peer-originated connection to the agent tunnel address and to loopback is refused or dropped. Agent-originated use of the loopback proxy still matches the current outbound contract.
- Existing unit tests stay green, aside from assertions updated for the new route rule.
- The fix commit does not change `package.json` version, does not add a tag, and does not edit the docker workflow into a publish of this branch.
