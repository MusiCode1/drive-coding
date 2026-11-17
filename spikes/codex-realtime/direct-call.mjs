// Spike 2-direct: create a GPT-Live (Frameless Bidi / AVAS) WebRTC call against the ChatGPT backend
// exactly as codex does (codex-rs/codex-api/src/endpoint/realtime_call.rs, backend request shape),
// using the local Codex ChatGPT login. No codex process is involved. Tokens are never logged.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

export const BASES = ["https://chatgpt.com/backend-api/codex", "https://chatgpt.com/backend-api"];

export async function createCall({ sdp, session, base = BASES[0] }) {
  const auth = JSON.parse(readFileSync(`${homedir()}/.codex/auth.json`, "utf8")).tokens;
  const url = `${base}/realtime/calls?intent=quicksilver&architecture=avas`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${auth.access_token}`,
      "chatgpt-account-id": auth.account_id,
      "content-type": "application/json",
      originator: "codex_cli_rs",
      "openai-alpha": "quicksilver=v2",
    },
    body: JSON.stringify({ sdp, session }),
  });
  const body = await res.text();
  const location = res.headers.get("location") ?? "";
  const callId = location.split("?")[0].split("/").find((s) => s.startsWith("rtc_")) ?? null;
  return { status: res.status, ok: res.ok, url, sdp: res.ok ? body : null, error: res.ok ? null : body.slice(0, 600), callId };
}

export function frameless_session({ instructions, voice = "cove", model }) {
  const s = { instructions, audio: { output: { voice } }, delegation: { type: "client" } };
  if (model) s.model = model;
  return s;
}
