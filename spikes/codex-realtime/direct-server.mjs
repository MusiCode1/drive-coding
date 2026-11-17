// Spike "option 2": GPT-Live with NO codex process at all.
//   browser ──WebRTC──> GPT-Live call created here against the ChatGPT backend (direct-call.mjs)
//   delegation.created (seen on the browser data channel) ──POST /delegate──> this server
//   ──drive-coding MCP session_send──> TARGET agent ──answer──> browser ──delegation.context.append──> voice
// Experiment only: it reuses the local Codex ChatGPT login outside Codex.
import { appendFileSync, readFileSync } from "node:fs";
import http from "node:http";
import { Client } from "../../packages/backend/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StreamableHTTPClientTransport } from "../../packages/backend/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js";
import { createCall, frameless_session } from "./direct-call.mjs";

const PORT = Number(process.env.PORT ?? 47922);
const TOKEN = process.env.TOKEN;
const TARGET = process.env.TARGET_AGENT;
const MCP_URL = process.env.DC_MCP_URL ?? "http://127.0.0.1:4002/api/mcp";
if (!TOKEN || !TARGET) throw new Error("TOKEN and TARGET_AGENT required");
const HERE = new URL(".", import.meta.url).pathname;
const LOG = `${HERE}direct-events.log`;
const log = (src, o) => appendFileSync(LOG, `${new Date().toISOString()} ${src} ${JSON.stringify(o)}\n`);
const VOICE_PROMPT = readFileSync(`${HERE}voice-prompt.txt`, "utf8");

const mcp = new Client({ name: "dc-spike-direct", version: "0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(MCP_URL)));
log("mcp", { connected: true, tools: (await mcp.listTools()).tools.map((t) => t.name).length });

const frame = (text) =>
  "The user is talking to you by voice, through a voice assistant that relays their words. " +
  "'You' and 'your agent' in the request mean YOU. Answer as yourself, in one or two short sentences, " +
  `in the user's language. The request: ${text}`;

const body = (r) => new Promise((res) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => res(b)); });
const json = (res, code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };

http.createServer(async (r, res) => {
  const p = (r.url ?? "").split("?")[0];
  if (!p.startsWith(`/${TOKEN}/`)) { res.writeHead(404); res.end(); return; }
  const route = p.slice(TOKEN.length + 2);
  if (route !== "dc") log("http", { method: r.method, route });
  try {
    if (route === "" && r.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(readFileSync(`${HERE}direct.html`)); return;
    }
    if (route === "offer" && r.method === "POST") {
      const { sdp } = JSON.parse(await body(r));
      const t0 = Date.now();
      const c = await createCall({ sdp, session: frameless_session({ instructions: VOICE_PROMPT }) });
      log("call", { status: c.status, callId: c.callId, ms: Date.now() - t0, error: c.error });
      return c.ok ? json(res, 200, { sdp: c.sdp, callId: c.callId }) : json(res, 502, { error: c.error ?? c.status });
    }
    if (route === "delegate" && r.method === "POST") {
      const { id, text } = JSON.parse(await body(r));
      const t0 = Date.now();
      log("delegate-in", { id, text });
      const out = await mcp.callTool({ name: "session_send", arguments: { agent: TARGET, prompt: frame(text), timeoutSec: 120 } }, undefined, { timeout: 130000 });
      const raw = out.content?.[0]?.text ?? "";
      let answer = raw;
      try { answer = JSON.parse(raw).text ?? raw; } catch {}
      log("delegate-out", { id, ms: Date.now() - t0, answer });
      return json(res, 200, { answer, ms: Date.now() - t0 });
    }
    if (route === "dc" && r.method === "POST") { log("dc", JSON.parse(await body(r))); return json(res, 200, {}); }
    res.writeHead(404); res.end();
  } catch (e) { log("err", String(e)); json(res, 500, { error: String(e) }); }
}).listen(PORT, "127.0.0.1", () => log("listening", { PORT, TARGET }));
