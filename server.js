import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const PORT = Number(process.env.PORT || 18140);
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN || "";
const ALLOW = (process.env.BRIDGE_ALLOW || "127.0.0.1,::1,192.168.9.103")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const MAX_BODY = 1024 * 1024;
const DEFAULT_MODEL = "opencode/big-pickle";
const DEFAULT_CWD = "/srv/zenith-dev/ZENITH";
const DEFAULT_TIMEOUT = 300;
const MAX_OUTPUT = 20000;

function normalizeIp(ip) {
  if (!ip) return "";
  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

function isAllowed(ip) {
  return ALLOW.includes(normalizeIp(ip));
}

function checkAuth(req) {
  const h = req.headers["authorization"] || "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m || !BRIDGE_TOKEN) return false;
  const a = Buffer.from(m[1].trim());
  const b = Buffer.from(BRIDGE_TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function runOpencode(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      const childEnv = { ...process.env };
      delete childEnv.BRIDGE_TOKEN; // the bridge secret must not reach the spawned agent
      child = spawn("opencode", args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: -1, output: String(e), killed: false });
      return;
    }
    let out = "";
    let err = "";
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 5000).unref();
    }, timeoutMs);
    timer.unref();
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, output: String(e), killed });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const combined = err ? (out ? out + "\n" + err : err) : out;
      resolve({ code: killed ? (code ?? -1) : (code ?? -1), output: combined, killed });
    });
  });
}

function buildServer() {
  const server = new McpServer({ name: "rakazo-opencode-bridge", version: "1.0.0" });
  server.registerTool(
    "opencode_run",
    {
      description: "Run the OpenCode CLI on ZENITH-DEV and return its output.",
      inputSchema: {
        prompt: z.string(),
        model: z.string().optional().default(DEFAULT_MODEL),
        cwd: z.string().optional().default(DEFAULT_CWD),
        timeout_seconds: z.number().optional().default(DEFAULT_TIMEOUT),
      },
    },
    async ({ prompt, model, cwd, timeout_seconds }) => {
      const start = Date.now();
      const timeoutMs = Math.max(1, Number(timeout_seconds || DEFAULT_TIMEOUT)) * 1000;
      const { code, output } = await runOpencode(
        ["run", "-m", model, prompt],
        cwd || DEFAULT_CWD,
        timeoutMs
      );
      const duration = (Date.now() - start) / 1000;
      const text = String(output || "").trim().slice(0, MAX_OUTPUT);
      const body = `exit_code: ${code}\nduration_seconds: ${duration.toFixed(2)}\n\n${text}`;
      return { content: [{ type: "text", text: body }] };
    }
  );
  return server;
}

const httpServer = http.createServer(async (req, res) => {
  const remote = req.socket.remoteAddress;
  if (!isAllowed(remote)) {
    res.statusCode = 403;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end("Forbidden");
    return;
  }

  let url;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    res.statusCode = 400;
    res.end("Bad request");
    return;
  }
  if (url.pathname !== "/mcp") {
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end("Not found");
    return;
  }

  if (!checkAuth(req)) {
    res.statusCode = 401;
    res.setHeader("www-authenticate", "Bearer");
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end("Unauthorized");
    return;
  }

  if (req.method === "POST") {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    try {
      for await (const c of req) {
        size += c.length;
        if (size <= MAX_BODY) chunks.push(c);
        else tooLarge = true;
      }
    } catch {
      res.statusCode = 400;
      res.end("Bad request");
      return;
    }
    if (tooLarge) {
      res.statusCode = 413;
      res.end("Payload too large");
      return;
    }
    const bodyBuf = Buffer.concat(chunks);
    let parsed;
    if (bodyBuf.length) {
      try { parsed = JSON.parse(bodyBuf.toString("utf8")); } catch { parsed = undefined; }
    }
    const mcpServer = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch (e) {
      console.error("mcp error:", e && e.message ? e.message : e);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null }));
      }
    } finally {
      res.on("close", () => {
        try { transport.close(); } catch {}
        try { mcpServer.close(); } catch {}
      });
    }
  } else if (req.method === "GET" || req.method === "DELETE") {
    res.statusCode = 405;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
  } else {
    res.statusCode = 405;
    res.end();
  }
});

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`rakazo-opencode-bridge listening on 0.0.0.0:${PORT}`);
});

function shutdown() {
  httpServer.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
