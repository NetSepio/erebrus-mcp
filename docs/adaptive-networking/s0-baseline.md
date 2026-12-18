# S0 baseline

Notes only. No runtime change, no tag, and no publish. Code changes wait for section 16 approval.

## Revision

First fetch of `origin/main` was already `dbb88a1528b5d34113757688b5ee78e8a8769a9e` (`Merge pull request #1 from NetSepio/feat/zta-plan`, 2026-12-18). That commit is the merge named in the plan note, and it contains itself. Fetch did not move `origin/main`.

Local `main` at the start of this pass was `b9cf782d2083252aedfd43915ae3e616a7258d71`. Subjects from that commit to the fetched `origin/main`:

- `da809f10d59c1a4d1b41f95e4b915b9bafd5f983` feat: run agent egress tunnels and return a verified loopback proxy
- `4e64f51c8ea73652552fb4c7e4d27ebca7474b33` chore: move both dependencies off the advisory list and run the tests and audit in CI
- `dbb88a1528b5d34113757688b5ee78e8a8769a9e` Merge pull request #1 from NetSepio/feat/zta-plan

A later fetch, before these notes were committed, moved `origin/main` to `bfe2dc39f6ae3b1121581dece3bdde3e13187872` (`docs: remove zero-trust plan (kept in the private ops repo)`). That commit contains `dbb88a1`. The diff is the deletion of `docs/ZTA_PLAN.md` only. Runtime sources match the tree that was read and lab-tested. This branch was fast-forwarded to that tip before this commit. It was not reset.

## Published image and npm

GitHub Actions was not queried. `gh` is not installed, so it is not authenticated.

GHCR metadata only. The published image was not pulled and was not run.

| Tag | Index digest | `org.opencontainers.image.revision` | Created |
| --- | --- | --- | --- |
| `latest`, `main`, `sha-bfe2dc3` | `sha256:0ab6d2acbb9fb02af0a466cd52a71a4648ee186a55dc815a0cec592984c83a97` | `bfe2dc39f6ae3b1121581dece3bdde3e13187872` | 2026-12-18T00:45:55.553Z |
| `sha-dbb88a1` | `sha256:4e2e0e4ffafa8c767057e2ceaa7e7b4341564cebb8de4c405d9fff83d5ea0ea2` | `dbb88a1528b5d34113757688b5ee78e8a8769a9e` | 2026-12-18T00:27:35.954Z |

`latest` was built from current `main`, which contains the merge. Image config also sets `MCP_HOST=0.0.0.0` and `MCP_PORT=3100`. Workflow: `.github/workflows/docker.yml` pushes `ghcr.io/netsepio/erebrus-mcp:latest` on every push to `main`.

npm: `npm view @netsepio/erebrus-mcp` returned 404. No published version exists, so none exists after `v0.2.0`. The only git tag is `v0.2.0` (`829400668e3c230b3beb6618d728f25ef7d42f16`). `.github/workflows/npm-publish.yml` publishes on a `v*` tag.

## Code

HTTP defaults are in `src/config.ts`: port `3100` (`MCP_PORT` or `PORT`), host `MCP_HOST` or `0.0.0.0`, `MCP_AUTH_TOKEN` optional. An empty token is treated as unset. `src/http.ts` calls `listen` on that host and port, and skips the `/mcp` check when the token is unset. `/healthz` is not behind that check. `createMcpExpressApp()` is called with no host argument, so the SDK's localhost `Host` check is separate from the bind address. `Dockerfile` sets `MCP_HOST=0.0.0.0` and `MCP_PORT=3100`. `docker-compose.yml` publishes `3100:3100` and leaves the token empty. Compose was not started.

The agent tunnel config is `buildEgressConfig` in `src/egress/config.ts`. The mixed inbound listens on `127.0.0.1` only. There is no TUN. The WireGuard peer `allowed_ips` are `0.0.0.0/0` and `::/0`. Route rules are the peer bypass, DNS hijack, and `127.0.0.0/8` to `direct`. Final route is the WireGuard endpoint. The generated config has no reject rule and no allowlist of one service, port, and peer identity.

`README.md` and `src/egress/binary.ts` say the published image ships sing-box. The `Dockerfile` does not install it. `SINGBOX_VERSION` is `1.11.15`.

## Lab

Host: macOS 27.2.1, Darwin 27.2.0 arm64. Docker 29.8.2 (OrbStack). Host Node v26.15.0, npm 11.21.3. Unit tests were `npm test` in this worktree: 17 pass, 0 fail. Those tests do not open a non-loopback socket.

HTTP runtime used a local image built from this tree (`erebrus-mcp-s0-lab:local`), not the published image. The container was on a user-defined internal bridge with no published ports. `EREBRUS_GATEWAY_URL` pointed at a closed loopback port. No production credential was used.

Reproduced. The process logged that it was listening on `0.0.0.0:3100` with no token set. `/proc/net/tcp` showed `0.0.0.0:3100`. With `MCP_HOST` unset, resolved config was host `0.0.0.0`, port `3100`, token unset. An empty token logged the same open state. A second container on that bridge, presenting a localhost `Host` name, completed initialize and `tools/list` (44 tools) with no credential. A non-localhost `Host` was rejected with 403 by the SDK host check. With a fake token set, `/mcp` without the credential returned 401 and with it returned 200; `/healthz` stayed 200. The host had no listener on port 3100, and `127.0.0.1:3100` on the host did not connect. The lab bridge was reachable from this machine (OrbStack) and was not the LAN subnet (`en0` is `192.168.1.0/24`, IP forwarding 0). The containers, network, and local image were removed. The host still had no listener on 3100.

Tunnel runtime used sing-box 1.11.15 (static linux/arm64, `with_wireguard`) and a config produced by `buildEgressConfig`, with disposable keys, on the same kind of internal bridge and no published ports. It was not pointed at a real node. The handshake completed. Reproduced: a connection opened from the peer to the agent tunnel address was answered by a listener bound only to loopback on that port. sing-box logged an inbound connection and a direct outbound to `127.0.0.1` on that port. The generated config contained no reject rule. A connection aimed at the container bridge address was not delivered (it followed the final route back into the tunnel and timed out). Lab files, including key material, were deleted with the containers.

## Gaps

- Actions history was not read (`gh` missing).
- The published image was not executed. The HTTP lab was a local build of the same runtime tree.
- The image does not contain the sing-box binary the README describes, so the tunnel lab supplied the pinned upstream binary.
- `docker-compose.yml` would publish port 3100 on the host. It was not run.
- `npm audit` reports one critical advisory (`cross-spawn`, Windows). It was not changed.
- Section 16 is not approved. No fix is in this commit.
