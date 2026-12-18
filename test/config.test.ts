import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import {
  MIN_HTTP_AUTH_TOKEN_LENGTH,
  isLoopbackHttpHost,
  requireHttpAuthToken,
  startHttpServer,
  tokensMatch,
} from "../src/http.js";

/** Long enough for HTTP mode. Not a secret: nothing listens in these tests. */
const TEST_TOKEN = "test-token-0123456789";

test("defaults HTTP to loopback with the token unset", () => {
  const cfg = loadConfig({});
  assert.equal(cfg.httpHost, "127.0.0.1");
  assert.equal(cfg.httpPort, 3100);
  assert.equal(cfg.mcpAuthToken, undefined);
  assert.equal(loadConfig({ MCP_HOST: "" }).httpHost, "127.0.0.1");
  assert.equal(loadConfig({ MCP_HOST: "   " }).httpHost, "127.0.0.1");
});

test("an empty MCP_AUTH_TOKEN stays unset", () => {
  assert.equal(loadConfig({ MCP_AUTH_TOKEN: "" }).mcpAuthToken, undefined);
  assert.equal(loadConfig({ MCP_AUTH_TOKEN: "   " }).mcpAuthToken, undefined);
  assert.equal(loadConfig({ MCP_AUTH_TOKEN: TEST_TOKEN }).mcpAuthToken, TEST_TOKEN);
});

test("an explicit MCP_HOST overrides the host", () => {
  assert.equal(loadConfig({ MCP_HOST: "192.0.2.10" }).httpHost, "192.0.2.10");
  assert.equal(loadConfig({ MCP_HOST: "0.0.0.0" }).httpHost, "0.0.0.0");
});

test("HTTP start rejects a missing token without listening", async () => {
  const cfg = loadConfig({});
  assert.equal(cfg.httpHost, "127.0.0.1");
  assert.equal(cfg.mcpAuthToken, undefined);
  // The guard throws before listen. This must not open a socket.
  await assert.rejects(() => startHttpServer(cfg), /MCP_AUTH_TOKEN/);
  await assert.rejects(() => startHttpServer(loadConfig({ MCP_AUTH_TOKEN: "  " })), /MCP_AUTH_TOKEN/);
});

test("HTTP start rejects a short token without listening", async () => {
  assert.equal(MIN_HTTP_AUTH_TOKEN_LENGTH, 16);
  for (const short of ["secret", "replace-me", "a".repeat(15), `  ${"a".repeat(15)}  `]) {
    const cfg = loadConfig({ MCP_AUTH_TOKEN: short });
    assert.throws(() => requireHttpAuthToken(cfg), /at least 16 characters/);
    assert.throws(() => requireHttpAuthToken(cfg), /openssl rand -hex 32/);
    // The guard throws before listen. This must not open a socket.
    await assert.rejects(() => startHttpServer(cfg), /at least 16 characters/);
  }
  assert.throws(() => requireHttpAuthToken(loadConfig({})), /openssl rand -hex 32/);
  // The length is counted after trimming, and the trimmed token is what is compared.
  assert.equal(requireHttpAuthToken(loadConfig({ MCP_AUTH_TOKEN: "a".repeat(16) })), "a".repeat(16));
  assert.equal(requireHttpAuthToken(loadConfig({ MCP_AUTH_TOKEN: `  ${TEST_TOKEN}  ` })), TEST_TOKEN);
});

test("the token comparison accepts only the exact token", () => {
  assert.equal(tokensMatch(TEST_TOKEN, TEST_TOKEN), true);
  assert.equal(tokensMatch("", TEST_TOKEN), false);
  assert.equal(tokensMatch(TEST_TOKEN.slice(0, -1), TEST_TOKEN), false);
  assert.equal(tokensMatch(`${TEST_TOKEN}x`, TEST_TOKEN), false);
  assert.equal(tokensMatch(TEST_TOKEN.toUpperCase(), TEST_TOKEN), false);
});

test("healthz auth follows the bind, not the whole loopback range", () => {
  assert.equal(isLoopbackHttpHost("127.0.0.1"), true);
  assert.equal(isLoopbackHttpHost("::1"), true);
  assert.equal(isLoopbackHttpHost("localhost"), true);
  assert.equal(isLoopbackHttpHost("LocalHost"), true);
  assert.equal(isLoopbackHttpHost("0.0.0.0"), false);
  assert.equal(isLoopbackHttpHost("127.0.0.2"), false);
});
