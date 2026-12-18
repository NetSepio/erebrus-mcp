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

test("list_services uses the network DNS name and never returns 127.0.0.1", async () => {
  await withNetworkTools(
    (url) => {
      assert.equal(url, `https://gateway.test/api/v2/orgs/${ORG}/networks/${NETWORK}`);
      return jsonResponse({
        id: NETWORK,
        name: "Lab",
        dns_label: "lab",
        status: "active",
        policy_version: 4,
        node_peer_id: "peer-secret",
        config: { psk: "preshared-secret" },
        services: [
          {
            id: "svc-1",
            name: "api",
            dns_label: "api",
            protocol: "tcp",
            port: 8443,
            visibility: "shared",
            endpoint: "127.0.0.1:8443",
            address: "127.0.0.1",
            token: "service-token",
            member_id: "member-1",
          },
          {
            id: "svc-loop",
            name: "127.0.0.1",
            dns_label: "loop",
            protocol: "tcp",
            port: 9,
            visibility: "granted",
            endpoint: "127.0.0.1:9",
          },
        ],
      });
    },
    async (client, calls) => {
      const result = await client.callTool({
        name: "list_services",
        arguments: { network_id: NETWORK },
      });
      assert.equal(result.isError, false);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.method, "GET");
      const payload = toolJson(result) as { services: Record<string, unknown>[] };
      assert.deepEqual(payload, {
        org_id: ORG,
        network_id: NETWORK,
        services: [
          {
            id: "svc-1",
            name: "api",
            dns_label: "api",
            protocol: "tcp",
            port: 8443,
            visibility: "shared",
            dns_name: "api.lab.erebrus.internal",
          },
        ],
      });
      const text = JSON.stringify(payload);
      assert.equal(text.includes("127.0.0.1"), false);
      assert.equal(text.includes("service-token"), false);
      assert.equal(text.includes("preshared-secret"), false);
      assert.equal(text.includes("peer-secret"), false);
      assert.equal(text.includes("member-1"), false);
    },
  );
});

test("list_services reads services nested under the network object", async () => {
  await withNetworkTools(
    () =>
      jsonResponse({
        network: { id: NETWORK, dns_label: "lab", name: "Lab" },
        services: [
          {
            id: "svc-2",
            name: "ssh",
            dns_label: "laptop",
            protocol: "tcp",
            port: 22,
            visibility: "granted",
            endpoint: "127.0.0.1:22",
          },
        ],
      }),
    async (client) => {
      const result = await client.callTool({
        name: "list_services",
        arguments: { network_id: NETWORK },
      });
      const payload = toolJson(result) as { services: { dns_name: string }[] };
      assert.equal(payload.services[0]?.dns_name, "laptop.lab.erebrus.internal");
      assert.equal(JSON.stringify(payload).includes("127.0.0.1"), false);
    },
  );
});

test("request_service_share confirms and does not call the gateway", async () => {
  await withNetworkTools(
    () => {
      throw new Error("gateway must not be called");
    },
    async (client, calls) => {
      const listed = await client.listTools();
      const tool = listed.tools.find((entry) => entry.name === "request_service_share");
      assert.ok(tool);
      assert.equal(tool.inputSchema.properties && "role" in tool.inputSchema.properties, false);
      assert.equal(tool.inputSchema.additionalProperties, false);

      const result = await client.callTool({
        name: "request_service_share",
        arguments: {
          network_id: NETWORK,
          service_id: "svc-1",
          protocol: "tcp",
          port: 8443,
        },
      });
      assert.equal(result.isError, false);
      assert.equal(calls.length, 0);
      assert.deepEqual(toolJson(result), {
        status: "confirmation_required",
        network_id: NETWORK,
        service_id: "svc-1",
        protocol: "tcp",
        port: 8443,
      });
    },
  );
});

test("request_service_share rejects a role and a wildcard port", async () => {
  await withNetworkTools(
    () => {
      throw new Error("gateway must not be called");
    },
    async (client, calls) => {
      const roleResult = await client.callTool({
        name: "request_service_share",
        arguments: {
          network_id: NETWORK,
          service_id: "svc-1",
          protocol: "tcp",
          port: 443,
          role: "owner",
        },
      });
      assert.equal(roleResult.isError, true);
      assert.match(toolText(roleResult), /unrecognized key: "role"/i);

      for (const port of [0, "*", "1-80", "any"]) {
        const rejected = await client.callTool({
          name: "request_service_share",
          arguments: {
            network_id: NETWORK,
            service_id: "svc-1",
            protocol: "tcp",
            port,
          },
        });
        assert.equal(rejected.isError, true);
        assert.match(toolText(rejected), /port/i);
      }
      assert.equal(calls.length, 0);
    },
  );
});
