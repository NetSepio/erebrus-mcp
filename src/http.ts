/**
 * Streamable HTTP MCP transport (stateful sessions).
 * Each MCP session gets its own SessionStore so auth_wallet/email login sticks.
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "./config.js";
import { createErebrusServer, VERSION } from "./server.js";
import { SessionStore } from "./session.js";

interface SessionEntry {
  transport: StreamableHTTPServerTransport;
}

/** Bind addresses whose /healthz may stay unauthenticated. Not a whole 127/8. */
const LOOPBACK_HTTP_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackHttpHost(host: string): boolean {
  return LOOPBACK_HTTP_HOSTS.has(host.trim().toLowerCase());
}

/** Shortest MCP_AUTH_TOKEN HTTP mode accepts, counted after trimming. */
export const MIN_HTTP_AUTH_TOKEN_LENGTH = 16;

/**
 * HTTP must not open a socket without a token, or with one short enough to
 * guess. Callers run this before listen. Returns the trimmed token so the
 * check and the comparison cannot disagree.
 */
export function requireHttpAuthToken(cfg: Config): string {
  const token = cfg.mcpAuthToken?.trim() ?? "";
  if (!token) {
    throw new Error("HTTP mode requires MCP_AUTH_TOKEN (generate one with: openssl rand -hex 32)");
  }
  if (token.length < MIN_HTTP_AUTH_TOKEN_LENGTH) {
    throw new Error(
      `HTTP mode requires MCP_AUTH_TOKEN of at least ${MIN_HTTP_AUTH_TOKEN_LENGTH} characters (generate one with: openssl rand -hex 32)`,
    );
  }
  return token;
}

/**
 * Constant-time token comparison. Both sides are hashed first, so the compared
 * buffers always have one length and the timing says nothing about the token,
 * its length included.
 */
export function tokensMatch(presented: string, expected: string): boolean {
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function presentedBearer(authorization: string | undefined): string {
  const hdr = authorization ?? "";
  return hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
}

export async function startHttpServer(cfg: Config): Promise<void> {
  // Before the app exists, so a missing token cannot listen on any host.
  const mcpAuth = requireHttpAuthToken(cfg);
  // The SDK host check applies only for loopback and is not the security boundary.
  const app = createMcpExpressApp({ host: cfg.httpHost });
  const transports: Record<string, SessionEntry> = {};

  app.use("/mcp", (req, res, next) => {
    if (!tokensMatch(presentedBearer(req.headers.authorization), mcpAuth)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  });

  const healthzNeedsToken = !isLoopbackHttpHost(cfg.httpHost);
  app.get("/healthz", (req, res) => {
    if (healthzNeedsToken && !tokensMatch(presentedBearer(req.headers.authorization), mcpAuth)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    res.json({ status: "ok", service: "erebrus-mcp", version: VERSION });
  });

  const mcpPostHandler = async (req: import("express").Request, res: import("express").Response) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    try {
      if (sessionId && transports[sessionId]) {
        await transports[sessionId].transport.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        const sessionStore = new SessionStore(cfg.bearerToken, cfg.apiKey);
        const server = createErebrusServer(cfg, sessionStore);

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            transports[sid] = { transport };
          },
        });

        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid && transports[sid]) {
            delete transports[sid];
          }
        };

        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: No valid session ID provided" },
        id: null,
      });
    } catch (error) {
      console.error("[erebrus-mcp http]", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  };

  app.post("/mcp", mcpPostHandler);

  app.get("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports[sessionId]) {
      res.status(400).send("Invalid or missing session ID");
      return;
    }
    await transports[sessionId].transport.handleRequest(req, res);
  });

  app.delete("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports[sessionId]) {
      res.status(400).send("Invalid or missing session ID");
      return;
    }
    await transports[sessionId].transport.handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    const server = app.listen(cfg.httpPort, cfg.httpHost, (err?: Error) => {
      if (err) reject(err);
      else resolve();
    });
    server.on("error", reject);
  });

  console.error(
    `[erebrus-mcp] HTTP listening on http://${cfg.httpHost}:${cfg.httpPort}/mcp (v${VERSION}) [MCP_AUTH_TOKEN required]`,
  );
  if (isLoopbackHttpHost(cfg.httpHost)) {
    console.error(
      "[erebrus-mcp] Listening on loopback only. Inside a container, set MCP_HOST=0.0.0.0 and publish the port on 127.0.0.1.",
    );
  }

  const shutdown = async () => {
    for (const sid of Object.keys(transports)) {
      try {
        await transports[sid].transport.close();
      } catch {
        /* ignore */
      }
      delete transports[sid];
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
