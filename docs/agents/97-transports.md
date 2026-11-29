---
id: transports
title: Transports — HTTP, SSE, MCP, WebSocket
summary: When to use REST, agent events SSE, Streamable HTTP MCP, or browser WebSockets.
read_when:
  - You need server push for turn events but HTTP alone is stateless
  - You integrate via MCP Streamable HTTP at /api/mcp
  - You wonder why /ws/agent is not in the OpenAPI spec
tags: [transports]
surface: [http, mcp]
stability: stable
routes:
  - GET /api/mcp
  - POST /api/mcp
  - DELETE /api/mcp
  - POST /api/agents/:id/subscribe
  - DELETE /api/agents/:id/connection
  - GET /api/agents/:agentId/terminal
  - POST /api/agents/:agentId/terminal
  - DELETE /api/terminals/:id
mcp_tools:
  - session_subscribe
docs_version: 1.10.6
updated: 2026-11-29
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

## MCP Streamable HTTP — `/api/mcp`

One registration handles **`POST`**, **`GET`**, and **`DELETE`** on the same path (`http-mcp.ts:346`).

- Stateless transport per request (`http-mcp.ts:358-370`).
- Optional caller identity via **`X-Drive-Coding-Agent`** (`http-mcp.ts:347-356`).
- **`MCP_HTTP=0`** — route not mounted → **`404`** (`http-mcp.test.ts:203-206`, `http-mcp.ts:341-344`).

Prefer MCP for **`session_*`** tools when your CLI already speaks MCP; prefer HTTP RPC when mirroring the FE (`50-rpc`).

## WebSocket (browser FE)

**`/ws/agent/:id`** and **`/ws/echo`** exist for the drive-first PWA (`boot/ws.ts:96`, `boot/ws.ts:103`). They are **intentionally omitted** from `openapi.json` and from `routes:` here — coding agents on the same host should use HTTP/MCP, not impersonate the browser WS client.

## Standalone terminal

The terminal is disabled by default. When enabled, it requires Linux, Bun, tmux,
an approved workspace root, an HTTPS origin and a verified Cloudflare Access user.
The shell is scoped to that user and the agent's Git worktree. For directories
outside Git, it is scoped to the agent's resolved working directory.

| Route | Success |
|---|---|
| `GET /api/agents/:agentId/terminal` | `200` with `state` of `available`, `running`, or `ended`. A running shell also includes a `terminal` descriptor. |
| `POST /api/agents/:agentId/terminal` | `200` with `{ id, machine, cwd }` for the existing or newly opened shell. |
| `DELETE /api/terminals/:id` | `204` after the owner ends the shell. |

The browser uses `/ws/terminal/:id` for terminal input, resizing and output. It
connects independently of the chat transport. The server allows one interactive
connection per shell and keeps the shell available for reconnection after a drop.

## DELETE /api/agents/:id/connection

Releases the selected viewer connection and ends its SSE stream if present. The
agent, session host, and other viewers stay active (`boot/ws.ts`, `connection.ts`).

| Status | When | Anchor |
|--------|------|--------|
| `404` | No connection registry for agent | `connection.ts:25` |
| `403` | Viewer detach denied by scope policy | `boot/ws.ts` |
| `204` | Viewer released or connection id absent or unknown | `connection.ts` |
