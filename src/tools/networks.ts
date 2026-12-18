import { z } from "zod";
import { mapError } from "../util/errors.js";
import { toolResult } from "../util/result.js";
import type { ToolContext } from "./context.js";

/**
 * One concrete destination port. Not *, 0, a range, or a list.
 * The tool does not take a role.
 */
const sharePort = z
  .number()
  .int()
  .min(1)
  .max(65535)
  .describe("One port from 1 to 65535. Not a wildcard, range, or 0.");

const shareInput = z
  .strictObject({
    network_id: z.string().min(1),
    service_id: z.string().min(1),
    protocol: z.enum(["tcp", "udp"]),
    port: sharePort,
  })
  .describe("Share one service on one port. No role, no wildcard port.");

export function registerNetworkTools(ctx: ToolContext): void {
  const { server, client } = ctx;

  server.registerTool(
    "list_networks",
    {
      title: "List private networks",
      description:
        "List networks in the caller's org (GET /api/v2/orgs/{orgId}/networks). " +
        "Returns id, name, dns_label, status, and policy_version only.",
      inputSchema: {
        org_id: z.string().optional().describe("Org id; defaults to EREBRUS_DEFAULT_ORG_ID"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ org_id }) => {
      try {
        const id = client.resolveOrgId(org_id);
        const raw = await client.request<unknown>({
          path: `/api/v2/orgs/${encodeURIComponent(id)}/networks`,
          method: "GET",
          auth: "bearer",
        });
        return toolResult({ org_id: id, networks: projectNetworks(raw) });
      } catch (e) {
        return mapError(e);
      }
    },
  );

  server.registerTool(
    "list_services",
    {
      title: "List network services",
      description:
        "List services on one network (GET /api/v2/orgs/{orgId}/networks/{networkId}). " +
        "Returns id, name, dns_label, protocol, port, and visibility. " +
        "The DNS name is {dns_label}.{network dns_label}.erebrus.internal. " +
        "Loopback is never returned as a remote address.",
      inputSchema: {
        org_id: z.string().optional().describe("Org id; defaults to EREBRUS_DEFAULT_ORG_ID"),
        network_id: z.string().min(1),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ org_id, network_id }) => {
      try {
        const id = client.resolveOrgId(org_id);
        const raw = await client.request<unknown>({
          path: `/api/v2/orgs/${encodeURIComponent(id)}/networks/${encodeURIComponent(network_id)}`,
          method: "GET",
          auth: "bearer",
        });
        return toolResult({
          org_id: id,
          network_id,
          services: projectServices(raw),
        });
      } catch (e) {
        return mapError(e);
      }
    },
  );

  server.registerTool(
    "request_service_share",
    {
      title: "Request a service share",
      description:
        "Return a confirmation for one service, one protocol, and one port. " +
        "Does not create or change a grant, and does not take a role or a wildcard port. " +
        "A human confirms the grant on the server.",
      inputSchema: shareInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ network_id, service_id, protocol, port }) => {
      // A human confirms the grant on the server. This does not change grants
      // and does not call a mutating gateway route.
      return toolResult({
        status: "confirmation_required",
        network_id,
        service_id,
        protocol,
        port,
      });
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
  name: string;
  dns_label: string;
  protocol: string;
  port: number;
  visibility: string;
  dns_name: string;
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
  const networkLabel = networkDnsLabel(raw);
  const out: ListedService[] = [];
  for (const row of serviceRows(raw)) {
    const rec = asRecord(row);
    if (!rec) continue;
    const id = text(rec.id);
    const name = text(rec.name);
    const dnsLabel = text(rec.dns_label);
    const protocol = text(rec.protocol);
    const port = integer(rec.port);
    const visibility = text(rec.visibility);
    if (!id || !name || !dnsLabel || !protocol || port === undefined || !visibility || !networkLabel) {
      continue;
    }
    const dnsName = `${dnsLabel}.${networkLabel}.erebrus.internal`;
    const service: ListedService = {
      id,
      name,
      dns_label: dnsLabel,
      protocol,
      port,
      visibility,
      dns_name: dnsName,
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

function serviceRows(raw: unknown): unknown[] {
  const rec = asRecord(raw);
  if (!rec) return [];
  if (Array.isArray(rec.services)) return rec.services;
  const network = asRecord(rec.network);
  if (network && Array.isArray(network.services)) return network.services;
  const item = asRecord(rec.item);
  if (item && Array.isArray(item.services)) return item.services;
  return [];
}

function networkDnsLabel(raw: unknown): string {
  const rec = asRecord(raw);
  if (!rec) return "";
  return (
    text(rec.dns_label) ??
    text(asRecord(rec.network)?.dns_label) ??
    text(asRecord(rec.item)?.dns_label) ??
    ""
  );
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
