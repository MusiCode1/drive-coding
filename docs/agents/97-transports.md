---
id: transports
title: Transports — HTTP, SSE, MCP, WebSocket
summary: Choose REST, SSE, MCP, or WebSocket, and manage subscriptions to agent events.
read_when:
  - You need server push for turn events but HTTP alone is stateless
  - You integrate via MCP Streamable HTTP at /api/mcp
  - You want to subscribe to an agent's events or stop receiving them
  - You want to receive session events or send RPC calls over WebSocket
tags: [transports]
surface: [http, mcp]
stability: stable
routes:
  - GET /api/mcp
  - POST /api/mcp
  - DELETE /api/mcp
  - POST /api/agents/:id/subscribe
  - DELETE /api/agents/:id/subscribe
  - DELETE /api/agents/:id/connection
  - DELETE /api/agents/:id/viewer
mcp_tools:
  - session_subscribe
  - agent_subscribe
  - agent_unsubscribe
docs_version: 1.19.0
updated: 2026-11-30
---

# Transports

expanded from `packages/backend/src/prompts/surface/capabilities.ts`; that file is the Tier-2 summary.

## Stateless HTTP

Plain request/response is the default agent surface. There is **no server→client push** on ordinary HTTP (`prompts/surface/capabilities.ts` — see Limits in the shrunk Tier-2 block). Poll **`session_state`**, use **`session_send`** wait semantics, or add a push channel below.

## SSE — turn and session events

**`GET /api/agents/:id/events`** is documented in `40-reading-output` (Server-Sent Events). Do not duplicate that stream format here.

## HTTP subscribe (agent events bus)

**`POST /api/agents/:id/subscribe`** registers another agent id to receive event notifications (`agent-events-http.ts:15-33`).

| Status | When | Anchor |
|--------|------|--------|
| `404` | Unknown target agent | `agent-events-http.ts:18` |
| `400` | Invalid JSON or body | `agent-events-http.ts:24`, `agent-events-http.ts:28` |
| `403` | Subscriber scope denied | `agent-events-http.ts` |
| `204` | Subscribed | `agent-events-http.ts` |

### The same bus over MCP — `session_subscribe`

`session_subscribe` `{ agent, subscriber?, includeLastAssistantText? }` registers `subscriber`
(default: your `X-Drive-Coding-Agent`) for the target `agent`'s events and returns
`{ ok: true, agent, subscriber }`. An unknown target, or no subscriber and no header, is an
error. Scoped writes are checked against the effective subscriber as described in
`60-identity-and-scopes`. Repeating the same options leaves the subscription unchanged.
New options update it.

Events arrive in the subscriber's own session as a system envelope (`45-render-contract`):
`<event-kind>turn-ended</event-kind>` when a turn ends — not that the task is done — and
`<event-kind>stall-suspected</event-kind>` when a turn looks stuck, a suspicion only. With
`includeLastAssistantText`, turn-ended carries a truncated preview of the agent's last reply.

MCP discovery also lists the alternate name `agent_subscribe` while the bus is enabled. Both names use the same subscription and scope checks.

### Stop receiving agent events

Send **`DELETE /api/agents/:id/subscribe`** with JSON `{ "subscriberAgentId": "<uuid>" }`.
The HTTP response is `204` for removal or an absent pair, `400` for an invalid body, or
`403` when scope denies the request.

Over MCP, call **`agent_unsubscribe`** with `{ agentId: "<watched>", subscriberAgentId: "<subscriber>" }`.
Omit `subscriberAgentId` to use the caller identity header. Success returns
`{ ok: true, agentId, subscriberAgentId }`. Invalid input, missing subscriber identity or denied scope
returns a tool error.

Both transports remove the same pair, including registrations made with `notifyOnDone`.
A repeated removal succeeds even after either agent closes. New events for that pair stop
after removal. An event already dispatched for delivery may still arrive.

## MCP Streamable HTTP — `/api/mcp`

One registration handles **`POST`**, **`GET`**, and **`DELETE`** on the same path (`http-mcp.ts:346`).

- Stateless transport per request (`http-mcp.ts:358-370`).
- Optional caller identity via **`X-Drive-Coding-Agent`** (`http-mcp.ts:347-356`).
- **`MCP_HTTP=0`** — route not mounted → **`404`** (`http-mcp.test.ts:203-206`, `http-mcp.ts:341-344`).

Prefer MCP for **`session_*`** tools when your CLI already speaks MCP; prefer HTTP RPC when mirroring the FE (`50-rpc`).

## WebSocket — session channel

Upgrade **`GET /ws/agent/:agentId?viewerId=…&epoch=…&snapshot=full|meta`**
to open a viewer. The legacy path **`/ws/session/:agentId`** accepts the same
requests, including the existing **`connectionId`** query. Provide a unique ID
and reuse it for that viewer's presence and detach requests. `epoch` and
`snapshot` are optional, and the default snapshot mode is `full`.

For HTTP events, presence, and detach, use the `viewerId` query parameter or the
`X-Drive-Coding-Viewer-Id` header. Legacy `connectionId` and `Acp-Connection-Id`
remain available. On successful SSE, a request with a canonical identity name
receives only `X-Drive-Coding-Viewer-Id` with its exact registered ID. Legacy-only
requests and requests without an identity receive only `Acp-Connection-Id`.
See [Reading output](40-reading-output.md#sse-live-stream) for legacy query
values with HTTP whitespace. A WebSocket client that can set headers may send
the canonical header. A legacy-only WS request uses the first `connectionId`
query value.
Legacy-only HTTP uses a nonempty header first, then a nonempty first query value.

When supplying a canonical ID, every supplied identity value must agree. Use a
nonempty ID that can be returned as an HTTP header. Comma-separated values,
control characters, and leading or trailing spaces in a query ID are invalid.
An invalid or conflicting ID returns HTTP **400** or WS **4400**.

- The server sends one JSON object `{event, id?, data}` per frame. The event
  names and the contents of the `data` string match the SSE stream in
  [Reading output](40-reading-output.md).
- Send RPC and reply as JSON-RPC requests
  `{jsonrpc:"2.0", id, method, params}`. Use a numeric `id` and method
  `_drive/rpc` or `_drive/reply`. Put the full body of the corresponding
  HTTP POST in `params`. The response is
  `{jsonrpc:"2.0", id, result:{status, body}}`. With a scoped caller, pass
  the scope header in the upgrade request.
  A `session/prompt` target mismatch returns `result.status: 409` with
  `result.body.code: "prompt_session_mismatch"` on the matching request ID.
  The socket stays open. A matching fire-and-forget prompt returns
  `result.status: 202` with `result.body: {version}`.
- **`POST /api/agents/:id/presence`** renews the viewer row. Send
  `X-Drive-Coding-Viewer-Id` with the viewer's ID. WS and SSE viewer rows use the same
  `HTTP_OWNER_TTL_MS`.
- Clients must send `$/ping` after opening the socket and at intervals
  shorter than 60 seconds. Each ping requests a `$/pong` and renews socket
  liveness only. The server checks every 20 seconds and terminates sockets
  whose last ping is more than 60 seconds old. The client sees `1006` even if
  it was still receiving session frames.
- Send `$/detach` to release the viewer. Ping, pong, and detach are JSON-RPC
  notifications.

SSE and WebSocket viewers can share one session and viewing epoch. The first
viewer after the group becomes empty starts a new epoch. If a supplied
`epoch` is older than the server's epoch, the connection closes with `4409`
before opening the session host.

| Close code | Meaning |
|---|---|
| `1000` | Viewer released, expired, or stream ended |
| `1006` | Abnormal closure, including server termination after missed pings |
| `4400` | Invalid viewer identity or snapshot mode |
| `4401` | Agent authentication is required |
| `4404` | Agent connection is missing |
| `4409` | Stale epoch |
| `4500` | Internal failure |

A session-host opening failure sends an `error` frame with the HTTP error body
encoded in `data` before closing with `4000 + HTTP status`. The `taken-over` event is
reserved for protocol compatibility. This server never emits it.

**`/ws/echo`** carries browser configuration notifications.

## DELETE /api/agents/:id/viewer

This request ends one viewer's SSE or WebSocket stream. The agent, session host,
pending requests, and other viewers stay active. The legacy
`DELETE /api/agents/:id/connection` applies the same scope check and detaches the
same registration.

| Status | When |
|--------|------|
| `204` | Viewer detached or ID absent or unknown |
| `400` | Invalid or conflicting viewer ID |
| `403` | Viewer detach denied by scope policy |
| `404` | No connection registry for agent |
