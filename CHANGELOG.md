# Changelog

## 0.3.0 — HTTP auth, tunnel ingress, private networks

### TL;DR

- **Breaking:** HTTP mode needs `MCP_AUTH_TOKEN`, at least 16 characters, and
  exits without it. stdio is unchanged and still takes no token.
- **Breaking:** HTTP binds `127.0.0.1` by default and the Docker image no longer
  sets `MCP_HOST=0.0.0.0`. A container needs `MCP_HOST=0.0.0.0` with the port
  published on `127.0.0.1`.
- A connection that arrives over the tunnel is rejected before any other route
  rule can accept it.
- `list_networks` and `list_services` read private networks, on a gateway that
  has them enabled.
- This is also the first release to carry the agent egress work listed under
  the next heading.

### Breaking

- **HTTP mode requires `MCP_AUTH_TOKEN` and exits otherwise.** It used to
  listen with no token at all. The token is trimmed, has to be at least 16
  characters, and the process stops with a fatal message that names
  `openssl rand -hex 32` before it opens a socket. `/healthz` needs the same
  token whenever the bind is not loopback.
- **The default bind host is `127.0.0.1`, and the Docker image no longer sets
  `MCP_HOST=0.0.0.0`.** A published port cannot reach a loopback bind inside a
  container, so HTTP in a container needs `MCP_HOST=0.0.0.0` and the port
  published on `127.0.0.1`, never on `0.0.0.0`. `docker-compose.yml` now sets
  that host for its own service and keeps the `127.0.0.1:3100:3100` mapping;
  a `docker run` has to pass `-e MCP_HOST=0.0.0.0` itself. On a loopback bind
  the process says so in one line at start.

### Added

- **`list_networks`** and **`list_services`**, both read-only. They return
  display fields only: no endpoints, keys or tokens. `list_services` reads
  `GET /api/v2/orgs/{org}/networks/{network}/services` and passes the gateway's
  own DNS name through instead of building one. Both need a gateway with
  private networks enabled; a 404 from one that has them off comes back as an
  error that says so, not as a bare "not found".

### Changed

- README and `docker-compose.yml` generate the token with
  `openssl rand -hex 32` instead of showing a fixed example value, which was
  both too short for the new minimum and the same on every install.
  `.env.example` says how to generate one and ships no value.

### Security

- **Tunnel-originated connections to the agent host are rejected.** The
  sing-box route rejects everything that arrives on the WireGuard endpoint
  ahead of the peer bypass and the loopback direct rule, so neither can accept
  tunnel ingress. The one exception is an explicit share, which is the only
  rule ahead of the reject.
- **A share names one IPv4 host.** The peer of a share is parsed as `a.b.c.d`
  or `a.b.c.d/32`. Any other prefix length, IPv6, a short form such as `0/0`,
  and octets with leading zeros are refused. A comparison against the literal
  `0.0.0.0/0` is not enough: `0/0` and `0.0.0.0/00` walk past it.
- **The HTTP token is compared in constant time**, on `/mcp` and `/healthz`:
  both sides are hashed with SHA-256 and compared with `timingSafeEqual`.
- **Org and network ids are checked before they go into a URL path.**
  `encodeURIComponent` leaves `..` alone and URL parsing resolves it after the
  path allowlist has run, so an id of `..` would reach a different route. The
  network tools accept `[A-Za-z0-9][A-Za-z0-9_-]{0,127}` and nothing else.

### Not yet

- No tool requests a service share. The gateway has no endpoint for one, so
  nothing here claims to file a request that a human will confirm.

## Unreleased — agent egress

### TL;DR

- An agent can now get an actual egress, not just an account:
  `vpn_egress_start` provisions a client, runs the tunnel here and hands back a
  loopback proxy URL — verified by reading the egress IP through it first.
- `vpn_egress_stop` deletes the provisioned client as well as killing the
  tunnel, and the same cleanup runs if this process exits or is killed.
- `vpn_regions_list` says where an egress can come out.
- Both dependencies are current, nine advisories are gone, and CI runs the
  tests and blocks on a high or critical one.

### Added

- **`src/egress/`** — the runtime behind those tools:
  - `keys.ts` — WireGuard X25519 keys with no dependency, pinned to the
    RFC 7748 §6.1 vector. WireGuard wants raw 32-byte scalars in standard
    base64 and Node exports DER, PEM or JWK base64url, which is the kind of
    mismatch that yields a key the node accepts and a tunnel that never carries
    a packet.
  - `config.ts` — the proxy-mode sing-box config, ported from the Flutter
    client's `SingboxConfigBuilder.build(..., useSystemTunnel: false)`. Two
    implementations of one config is a real risk — a drifted copy leaks the
    agent's own IP, the exact failure this feature exists to prevent — so
    `test/egress_config.test.ts` holds this one to the same contract the Dart
    test asserts: endpoint graph, DNS graph, exactly one direct bypass, MTU,
    loopback-only inbound, no TUN.
  - `supervisor.ts` — spawns sing-box, waits until the proxy actually accepts a
    connection, and kills the child on parent exit, SIGINT, SIGTERM and SIGHUP.
    Ports come from the OS, never a fixed 10808, which the desktop app may be
    using.
  - `registry.ts` — live sessions, the concurrency cap, and an orphan sweep for
    a sing-box left by a previous run. A recorded pid is checked against its
    command line before anything is killed: pids are recycled, and killing a
    stranger's process is worse than leaving a tunnel up.
  - `binary.ts` — finds sing-box (explicit path, cache dir, PATH) and otherwise
    fails with the three ways to fix it. It does not download: an unverified
    binary that proxies all of an agent's traffic is worse than an error, and
    the Docker image already ships one.
  - `probe.ts` — one HTTPS GET through the proxy over HTTP `CONNECT`, which is
    how the hostname reaches the tunnel instead of the agent's own resolver.
- **`vpn_regions_list`** from the gateway's new `GET /api/v2/regions`.
- **Tests** — `node --test` with no new dependency: keys against the RFC
  vector, the config contract, the supervisor's readiness and cleanup, the
  session cap and orphan sweep, and the path allowlist.

### Changed

- Every gateway request carries `X-Erebrus-Client: mcp`, so agent traffic is
  separable in gateway metrics from the first request rather than after the
  first abuse report.
- The path allowlist admits `/api/v2/regions` and `/api/v2/bootstrap`. Missing
  entries fail as a 403 from this client, which reads exactly like a gateway
  permission problem and sends the reader the wrong way.
- README documents the egress tools with an observer table: the destination
  sees the node's IP, the node operator sees this host's IP, and anything with
  root on this machine sees everything. It is not anonymity and the README does
  not say it is.

### Security

- **Both production dependencies moved up, clearing nine advisories.**
  `@modelcontextprotocol/sdk` ^1.30.0 -> ^1.32.2 and `zod` ^3.25 -> ^4.6.7.
  Eight of the nine arrived through the SDK — one critical (`proxy-addr` trusting
  IPv4-mapped IPv6 addresses), three more high ones (the SDK's own OAuth client
  could send credentials to a server the authorization flow chose, experimental
  tasks were not tied to the session that created them, `body-parser` and
  `fast-uri`), and four moderate (`hono`, `@hono/node-server`, `ip-address`,
  `qs`). The zod advisory needed the major bump, because every 3.x release can
  be made to exhaust memory on an oversized collection; the SDK accepts
  `^3.25 || ^4.0`, so there is still one deduplicated copy in the tree.
  The migration needed no code change: all 44 tools still publish object
  schemas, and `minLength`, `enum`, `format: email` and the integer bounds all
  survive into the generated JSON Schema.
- **CI runs the tests and fails on a high or critical advisory.** The workflow
  typechecked, built and smoke-imported the server but never ran `npm test`, so
  the suite was only ever green on whoever's machine last ran it. It now runs
  the tests and `npm audit --omit=dev --audit-level=high`. Moderate findings
  stay visible in the log rather than blocking, since npm audit has no
  reachability analysis and would otherwise fail unrelated pull requests.

### Not yet

- `two_hop` is accepted by `vpn_egress_start` and refused with a reason: it
  mirrors the client's two-hop endpoint graph, which lands with T2 in
  erebrus-vpn. A guessed copy would silently degrade to single-hop, with no
  visible symptom.
- `erebrus_fetch` (the tool most agents will reach for) and the USDC payment
  tools are next, in that order.
- Byte counters in `vpn_egress_status` need sing-box's Clash API, which means
  another loopback listener; left out until that is worth its surface.
- An org API key cannot start an egress: the gateway serves the client config
  only on the user route, so an agent with `X-Api-Key` alone cannot fetch a
  credential bundle. That is a gateway gap, flagged for the gateway work.
