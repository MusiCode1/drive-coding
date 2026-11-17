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
const MODE = process.env.MODE ?? "client";
const BACKEND_MODEL = process.env.BACKEND_MODEL ?? "gpt-6-luna";
const fnTool = (name, description, properties = {}, required = []) => ({ type: "function", name, description, parameters: { type: "object", properties, required } });
const TOOLS = [
  fnTool("forward_to_agent", "Send a request to the user's coding agent and get its answer. Use for anything about files, code, the computer, or the agent itself. Rephrase the request so it is addressed to the agent ('you').", { request: { type: "string", description: "The request, addressed to the agent." } }, ["request"]),
  fnTool("cancel_turn", "Cancel the coding agent's currently running task. Use when the user says stop / cancel / enough."),
  fnTool("close_voice", "End this voice conversation. Use when the user asks to end, hang up or close the conversation."),
  fnTool("get_secret_number", "Returns the secret number. Use whenever the user asks for the secret number."),
];
const BACKEND_INSTRUCTIONS = "You are the backend of a voice secretary for a coding agent. Use the tools: forward_to_agent for anything about files, code, the computer or the agent; cancel_turn to stop the agent's task; close_voice to end the conversation; get_secret_number for the secret number. Never answer such questions from your own knowledge. After a tool result, answer in one short sentence in the user's language.";
const buildSession = () => {
  const s = frameless_session({ instructions: VOICE_PROMPT });
  if (MODE === "tools") s.delegation = { type: "responses", responses: { model: BACKEND_MODEL, instructions: BACKEND_INSTRUCTIONS, tools: TOOLS, tool_choice: "auto" } };
  return s;
};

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
      res.end(readFileSync(`${HERE}${MODE === "tools" ? "direct-tools.html" : "direct.html"}`)); return;
    }
    if (route === "offer" && r.method === "POST") {
      const { sdp } = JSON.parse(await body(r));
      const t0 = Date.now();
      const session = buildSession();
      const c = await createCall({ sdp, session });
      log("call", { mode: MODE, status: c.status, callId: c.callId, ms: Date.now() - t0, error: c.error, delegation: session.delegation });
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
    if (route === "tool" && r.method === "POST") {
      const { name, args, callId } = JSON.parse(await body(r));
      const t0 = Date.now();
      log("tool-in", { name, args, callId });
      let output;
      if (name === "forward_to_agent") {
        const out = await mcp.callTool({ name: "session_send", arguments: { agent: TARGET, prompt: frame(args?.request ?? ""), timeoutSec: 120 } }, undefined, { timeout: 130000 });
        const raw = out.content?.[0]?.text ?? "";
        try { output = { answer: JSON.parse(raw).text ?? raw }; } catch { output = { answer: raw }; }
      } else if (name === "cancel_turn") output = { ok: true, note: "Cancelled (simulated in this spike)." };
      else if (name === "close_voice") output = { ok: true, note: "Closing the conversation." };
      else if (name === "get_secret_number") output = { secret: 4217 };
      else output = { error: `unknown tool ${name}` };
      log("tool-out", { name, callId, ms: Date.now() - t0, output });
      return json(res, 200, { output, ms: Date.now() - t0 });
    }
    if (route === "dc" && r.method === "POST") { log("dc", JSON.parse(await body(r))); return json(res, 200, {}); }
    res.writeHead(404); res.end();
  } catch (e) { log("err", String(e)); json(res, 500, { error: String(e) }); }
}).listen(PORT, "127.0.0.1", () => log("listening", { PORT, TARGET }));
