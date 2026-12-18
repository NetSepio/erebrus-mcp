import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { GatewayError } from "../client/gateway.js";
import { mapError } from "../util/errors.js";
import { toolError, toolResult } from "../util/result.js";
import type { ToolContext } from "./context.js";

/**
 * Org and network ids go into a URL path. encodeURIComponent leaves "." and
 * ".." alone, the path allowlist reads the raw string, and `new URL` resolves
 * dot segments afterwards, so ".." would leave the intended route. UUIDs pass.
 */
const PATH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function pathId(field: "org_id" | "network_id", value: string): string {
  if (!PATH_ID.test(value)) {
    throw new GatewayError(
      `${field} is not a valid id: use letters, digits, "_" or "-", starting with a letter or digit, at most 128 characters`,
      400,
      null,
    );
  }
  return value;
}

/**
 * The gateway answers 404 {"error":"not found"} on every network route when
 * private networks are switched off or not deployed. Other errors pass through.
 */
function mapNetworkError(e: unknown, notEnabled: string): CallToolResult {
  if (e instanceof GatewayError && e.status === 404) {
    return toolError(notEnabled, { status: e.status, body: e.body });
  }
  return mapError(e);
}

export function registerNetworkTools(ctx: ToolContext): void {
  const { server, client } = ctx;

  server.registerTool(
    "list_networks",
    {
      title: "List private networks",
      description:
        "List networks in the caller's org (GET /api/v2/orgs/{orgId}/networks). " +
        "Returns id, name, dns_label, status, and policy_version only. " +
        "Needs a gateway with private networks enabled.",
      inputSchema: {
        org_id: z.string().optional().describe("Org id; defaults to EREBRUS_DEFAULT_ORG_ID"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ org_id }) => {
      try {
        const id = pathId("org_id", client.resolveOrgId(org_id));
        const raw = await client.request<unknown>({
          path: `/api/v2/orgs/${encodeURIComponent(id)}/networks`,
          method: "GET",
          auth: "bearer",
        });
        return toolResult({ org_id: id, networks: projectNetworks(raw) });
      } catch (e) {
        return mapNetworkError(e, "Private networks are not enabled on this gateway.");
      }
    },
  );

  server.registerTool(
    "list_services",
    {
      title: "List network services",
      description:
        "List services on one network (GET /api/v2/orgs/{orgId}/networks/{networkId}/services). " +
        "Returns id, member_id (the member that hosts the service), name, dns_label, " +
        "dns_name as the gateway gives it, protocol, port, and visibility. " +
        "Loopback is never returned as a remote address. " +
        "Needs a gateway with private networks enabled.",
      inputSchema: {
        org_id: z.string().optional().describe("Org id; defaults to EREBRUS_DEFAULT_ORG_ID"),
        network_id: z.string().min(1),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ org_id, network_id }) => {
      try {
        const id = pathId("org_id", client.resolveOrgId(org_id));
        const networkId = pathId("network_id", network_id);
        const raw = await client.request<unknown>({
          path: `/api/v2/orgs/${encodeURIComponent(id)}/networks/${encodeURIComponent(networkId)}/services`,
          method: "GET",
          auth: "bearer",
        });
        return toolResult({
          org_id: id,
          network_id: networkId,
          services: projectServices(raw),
        });
      } catch (e) {
        // The same 404 also covers a network that does not exist or that the
        // caller cannot see; the gateway does not tell the three apart.
        return mapNetworkError(
          e,
          "Private networks are not enabled on this gateway, or this network does not exist or is not visible to this account.",
        );
      }
    },
  );
}

interface ListedNetwork {
  id: string;
  name: string;
  dns_label: string;
  status: string;
  policy_version: number;
}

interface ListedService {
  id: string;
  member_id?: string;
  name: string;
  dns_label: string;
  dns_name?: string;
  protocol: string;
  port: number;
  visibility: string;
}

function projectNetworks(raw: unknown): ListedNetwork[] {
  const out: ListedNetwork[] = [];
  for (const row of networkRows(raw)) {
    const rec = asRecord(row);
    if (!rec) continue;
    const id = text(rec.id);
    const name = text(rec.name);
    const dnsLabel = text(rec.dns_label);
    const status = text(rec.status);
    const policyVersion = integer(rec.policy_version);
    if (!id || !name || !dnsLabel || !status || policyVersion === undefined) continue;
    out.push({
      id,
      name,
      dns_label: dnsLabel,
      status,
      policy_version: policyVersion,
    });
  }
  return out;
}

function projectServices(raw: unknown): ListedService[] {
  const out: ListedService[] = [];
  // GET .../services answers with a bare array of services.
  for (const row of Array.isArray(raw) ? raw : []) {
    const rec = asRecord(row);
    if (!rec) continue;
    const id = text(rec.id);
    const name = text(rec.name);
    const dnsLabel = text(rec.dns_label);
    const protocol = text(rec.protocol);
    const port = integer(rec.port);
    const visibility = text(rec.visibility);
    if (!id || !name || !dnsLabel || !protocol || port === undefined || !visibility) continue;
    const memberId = text(rec.member_id);
    // The gateway builds the DNS name; it is passed through, not rebuilt here.
    const dnsName = text(rec.dns_name);
    const service: ListedService = {
      id,
      ...(memberId ? { member_id: memberId } : {}),
      name,
      dns_label: dnsLabel,
      ...(dnsName ? { dns_name: dnsName } : {}),
      protocol,
      port,
      visibility,
    };
    // Endpoint, config, and key fields are not copied. 127.0.0.1 is not a remote address.
    if (JSON.stringify(service).includes("127.0.0.1")) continue;
    out.push(service);
  }
  return out;
}

function networkRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const rec = asRecord(raw);
  if (!rec) return [];
  if (Array.isArray(rec.networks)) return rec.networks;
  if (Array.isArray(rec.items)) return rec.items;
  return [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function integer(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  return value;
}
