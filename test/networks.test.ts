import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GatewayClient } from "../src/client/gateway.js";
import { loadConfig } from "../src/config.js";
import { SessionStore } from "../src/session.js";
import { registerNetworkTools } from "../src/tools/networks.js";

interface FetchCall {
  url: string;
  method: string;
  body: RequestInit["body"] | undefined;
}

const ORG = "org-1";
const NETWORK = "net-1";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function withNetworkTools(
  handler: (url: string, init: RequestInit | undefined) => Response,
  run: (client: Client, calls: FetchCall[]) => Promise<void>,
): Promise<void> {
  const calls: FetchCall[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    calls.push({ url, method, body: init?.body });
    return handler(url, init);
  }) as typeof fetch;

  const cfg = loadConfig({
    EREBRUS_GATEWAY_URL: "https://gateway.test",
    EREBRUS_BEARER_TOKEN: "bearer-test",
    EREBRUS_DEFAULT_ORG_ID: ORG,
  });
  const session = new SessionStore(cfg.bearerToken, cfg.apiKey);
  const server = new McpServer({ name: "erebrus-mcp-test", version: "0.0.0" });
  registerNetworkTools({
    server,
    client: new GatewayClient(cfg, session),
    config: cfg,
    session,
  });
  const client = new Client({ name: "erebrus-mcp-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    await run(client, calls);
  } finally {
    globalThis.fetch = previous;
    await client.close();
    await server.close();
  }
}

function toolText(result: { content: { type: string; text?: string }[] }): string {
  const text = result.content.find((part) => part.type === "text")?.text;
  assert.equal(typeof text, "string");
  return text ?? "";
}

function toolJson(result: { content: { type: string; text?: string }[] }): unknown {
  return JSON.parse(toolText(result));
}

test("list_networks returns only the scoped fields and drops secrets", async () => {
  await withNetworkTools(
    (url) => {
      assert.equal(url, `https://gateway.test/api/v2/orgs/${ORG}/networks`);
      return jsonResponse([
        {
          id: "net-1",
          org_id: ORG,
          name: "Lab",
          dns_label: "lab",
          dns_name: "lab.erebrus.internal",
          node_peer_id: "peer-secret",
          cidr_v4: "100.64.0.0/24",
          status: "active",
          policy_version: 3,
          token: "network-token",
          api_key: "network-api-key",
          config: { private_key: "wg-private" },
        },
        { id: "skip-me" },
      ]);
    },
    async (client, calls) => {
      const result = await client.callTool({ name: "list_networks", arguments: {} });
      assert.equal(result.isError, false);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.method, "GET");
      assert.equal(calls[0]?.body, undefined);
      const payload = toolJson(result) as { org_id: string; networks: Record<string, unknown>[] };
      assert.deepEqual(payload, {
        org_id: ORG,
        networks: [
          {
            id: "net-1",
            name: "Lab",
            dns_label: "lab",
            status: "active",
            policy_version: 3,
          },
        ],
      });
      const text = JSON.stringify(payload);
      assert.equal(text.includes("network-token"), false);
      assert.equal(text.includes("network-api-key"), false);
      assert.equal(text.includes("wg-private"), false);
      assert.equal(text.includes("peer-secret"), false);
      assert.equal(text.includes("100.64.0.0/24"), false);
    },
  );
});

test("list_services reads the gateway's bare array and never returns 127.0.0.1", async () => {
  await withNetworkTools(
    (url) => {
      assert.equal(url, `https://gateway.test/api/v2/orgs/${ORG}/networks/${NETWORK}/services`);
      // The gateway's NetworkService rows, as a bare array.
      return jsonResponse([
        {
          id: "svc-1",
          network_id: NETWORK,
          member_id: "member-1",
          name: "api",
          dns_label: "api",
          dns_name: "api.lab.erebrus.internal",
          protocol: "tcp",
          port: 8443,
          endpoint: "127.0.0.1:8443",
          visibility: "shared",
          token: "service-token",
          config: { psk: "preshared-secret" },
        },
        {
          id: "svc-loop",
          network_id: NETWORK,
          member_id: "member-2",
          name: "127.0.0.1",
          dns_label: "loop",
          dns_name: "loop.lab.erebrus.internal",
          protocol: "tcp",
          port: 9,
          endpoint: "127.0.0.1:9",
          visibility: "granted",
        },
        { id: "skip-me" },
      ]);
    },
    async (client, calls) => {
      const result = await client.callTool({
        name: "list_services",
        arguments: { network_id: NETWORK },
      });
      assert.equal(result.isError, false);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.method, "GET");
      assert.equal(calls[0]?.body, undefined);
      const payload = toolJson(result) as { services: Record<string, unknown>[] };
      assert.deepEqual(payload, {
        org_id: ORG,
        network_id: NETWORK,
        services: [
          {
            id: "svc-1",
            member_id: "member-1",
            name: "api",
            dns_label: "api",
            dns_name: "api.lab.erebrus.internal",
            protocol: "tcp",
            port: 8443,
            visibility: "shared",
          },
        ],
      });
      const text = JSON.stringify(payload);
      assert.equal(text.includes("127.0.0.1"), false);
      assert.equal(text.includes("endpoint"), false);
      assert.equal(text.includes("service-token"), false);
      assert.equal(text.includes("preshared-secret"), false);
    },
  );
});

test("list_services passes the gateway's DNS name through and does not rebuild one", async () => {
  await withNetworkTools(
    () =>
      jsonResponse([
        {
          id: "svc-2",
          network_id: NETWORK,
          member_id: "member-1",
          name: "ssh",
          dns_label: "laptop",
          dns_name: "laptop.from-gateway.erebrus.internal",
          protocol: "tcp",
          port: 22,
          endpoint: "127.0.0.1:22",
          visibility: "granted",
        },
        {
          id: "svc-3",
          network_id: NETWORK,
          member_id: "member-1",
          name: "web",
          dns_label: "web",
          protocol: "tcp",
          port: 443,
          endpoint: "127.0.0.1:443",
          visibility: "granted",
        },
      ]),
    async (client) => {
      const result = await client.callTool({
        name: "list_services",
        arguments: { network_id: NETWORK },
      });
      const payload = toolJson(result) as { services: { id: string; dns_name?: string }[] };
      assert.equal(payload.services.length, 2);
      assert.equal(payload.services[0]?.dns_name, "laptop.from-gateway.erebrus.internal");
      // No name from the gateway means no name here, not a guessed one.
      assert.equal("dns_name" in (payload.services[1] ?? {}), false);
      assert.equal(JSON.stringify(payload).includes("127.0.0.1"), false);
    },
  );
});

test("list_services does not read a services key off a network object", async () => {
  await withNetworkTools(
    () =>
      jsonResponse({
        id: NETWORK,
        dns_label: "lab",
        services: [
          {
            id: "svc-1",
            name: "api",
            dns_label: "api",
            dns_name: "api.lab.erebrus.internal",
            protocol: "tcp",
            port: 8443,
            visibility: "shared",
          },
        ],
      }),
    async (client) => {
      const result = await client.callTool({
        name: "list_services",
        arguments: { network_id: NETWORK },
      });
      assert.equal(result.isError, false);
      assert.deepEqual(toolJson(result), { org_id: ORG, network_id: NETWORK, services: [] });
    },
  );
});

test("a 404 says private networks are not enabled on this gateway", async () => {
  await withNetworkTools(
    () => jsonResponse({ error: "not found" }, 404),
    async (client, calls) => {
      const networks = await client.callTool({ name: "list_networks", arguments: {} });
      assert.equal(networks.isError, true);
      assert.match(toolText(networks), /private networks are not enabled on this gateway/i);

      const services = await client.callTool({
        name: "list_services",
        arguments: { network_id: NETWORK },
      });
      assert.equal(services.isError, true);
      assert.match(toolText(services), /private networks are not enabled on this gateway/i);
      assert.equal(calls.length, 2);
    },
  );
});

test("other gateway errors are reported as they are", async () => {
  await withNetworkTools(
    () => jsonResponse({ error: "not a member of this org" }, 403),
    async (client) => {
      for (const call of [
        { name: "list_networks", arguments: {} },
        { name: "list_services", arguments: { network_id: NETWORK } },
      ]) {
        const result = await client.callTool(call);
        assert.equal(result.isError, true);
        const payload = toolJson(result) as { error: string; detail: { status: number } };
        assert.equal(payload.error, "not a member of this org");
        assert.equal(payload.detail.status, 403);
        assert.equal(/not enabled/i.test(toolText(result)), false);
      }
    },
  );
});

test("ids that would change the URL path are refused before any request", async () => {
  await withNetworkTools(
    () => {
      throw new Error("gateway must not be called");
    },
    async (client, calls) => {
      for (const bad of ["..", ".", "a/b", "", "%2e%2e", "a b", "-leading", "a".repeat(129)]) {
        const byOrg = await client.callTool({ name: "list_networks", arguments: { org_id: bad } });
        assert.equal(byOrg.isError, true, `list_networks org_id ${JSON.stringify(bad)}`);
        assert.match(toolText(byOrg), /org_id/);

        const servicesByOrg = await client.callTool({
          name: "list_services",
          arguments: { org_id: bad, network_id: NETWORK },
        });
        assert.equal(servicesByOrg.isError, true, `list_services org_id ${JSON.stringify(bad)}`);
        assert.match(toolText(servicesByOrg), /org_id/);

        const byNetwork = await client.callTool({
          name: "list_services",
          arguments: { network_id: bad },
        });
        assert.equal(byNetwork.isError, true, `list_services network_id ${JSON.stringify(bad)}`);
        assert.match(toolText(byNetwork), /network_id/);
      }
      assert.equal(calls.length, 0);
    },
  );
});

test("a UUID and a plain slug pass the id check", async () => {
  const org = "00000000-0000-4000-8000-000000000001";
  const network = "7f3c2a10-9b1d-4c5e-8f60-0123456789ab";
  await withNetworkTools(
    () => jsonResponse([]),
    async (client, calls) => {
      const result = await client.callTool({
        name: "list_services",
        arguments: { org_id: org, network_id: network },
      });
      assert.equal(result.isError, false);
      assert.equal(calls[0]?.url, `https://gateway.test/api/v2/orgs/${org}/networks/${network}/services`);
      const slug = await client.callTool({ name: "list_networks", arguments: { org_id: "org_1-a" } });
      assert.equal(slug.isError, false);
      assert.equal(calls[1]?.url, "https://gateway.test/api/v2/orgs/org_1-a/networks");
    },
  );
});

test("request_service_share is not registered", async () => {
  await withNetworkTools(
    () => {
      throw new Error("gateway must not be called");
    },
    async (client, calls) => {
      const listed = await client.listTools();
      assert.deepEqual(listed.tools.map((entry) => entry.name).sort(), ["list_networks", "list_services"]);
      assert.equal(calls.length, 0);
    },
  );
});
