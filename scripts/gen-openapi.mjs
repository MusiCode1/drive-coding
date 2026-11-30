#!/usr/bin/env bun
// gen-openapi.mjs — derive docs/agents/openapi.json from ArkType + the live route surface.
// Run with bun only (§0). `--check` exits 1 when the file on disk is stale.

import fs from "node:fs"
import path from "node:path"
import { CreateAgentInputFull } from "../packages/backend/src/delivery/create-agent-input.ts"
import { PatchAgentInput } from "../packages/backend/src/delivery/http-agents.ts"
import {
  CONNECTION_ID_HEADER,
  VIEWER_ID_HEADER,
} from "../packages/backend/src/session-host/http/connection-id.ts"
import {
  CancelParams,
  DeleteSessionParams,
  ListSessionsParams,
  LoadSessionParams,
  NewSessionParams,
  PromptParams,
} from "../packages/backend/src/session-host/http/rpc.ts"
import { PUBLISHED_CONTRACT_VERSION } from "../packages/core/src/contract-version.ts"
import { AgentPublic } from "../packages/core/src/schemas/agent.ts"
import {
  AgentSubscribeBody,
  AgentUnsubscribeBody,
} from "../packages/core/src/schemas/agent-events.ts"
import {
  ScopePolicyPatchBodySchema,
  ScopePolicySnapshotSchema,
} from "../packages/core/src/schemas/scope-policy.ts"
import { LEGACY_RPC_METHODS, RPC_METHODS } from "../packages/core/src/session/rpc-methods.ts"
import { extractOperations } from "./lint-api-documented.mjs"

const OUT_OF_SCOPE = [
  ["get", "/*"],
  ["all", "/proxy/:provider/*"],
]

const CONTRACT_NONE_DESC =
  "No runtime schema validates this body (measured 2026-09-28). The shape below is descriptive, not enforced."

const root = process.cwd()
const check = process.argv.includes("--check")

function arkToJsonSchema(ark, name) {
  try {
    const full = ark.toJsonSchema()
    const { $schema: _s, ...rest } = full
    return rest
  } catch (e) {
    throw new Error(`toJsonSchema failed for ${name}: ${e.message}`)
  }
}

function pathParameters(routePath) {
  const params = []
  for (const part of routePath.split("/")) {
    if (part.startsWith(":")) {
      const name = part.slice(1)
      params.push({
        name,
        in: "path",
        required: true,
        schema: { type: "string" },
      })
    }
  }
  return params
}

function jsonResponse(description = "OK", status = "200") {
  return {
    [status]: {
      description,
      content: {
        "application/json": {
          schema: { type: "object" },
        },
      },
    },
  }
}

function jsonErrorResponse(description) {
  return {
    description,
    content: {
      "application/json": {
        schema: { type: "object" },
      },
    },
  }
}

function noContentResponse(description = "No Content") {
  return {
    204: { description },
  }
}

function requestBodyFromSchema(schemaRef, required = true) {
  return {
    required,
    content: {
      "application/json": {
        schema: schemaRef.startsWith("#") ? { $ref: schemaRef } : schemaRef,
      },
    },
  }
}

function contractNoneRequestBody(schema = { type: "object" }) {
  return {
    required: true,
    description: CONTRACT_NONE_DESC,
    content: {
      "application/json": {
        schema,
        "x-drive-coding-contract": "none",
      },
    },
  }
}

const agentListRow = arkToJsonSchema(AgentPublic, "AgentPublic")
agentListRow.properties.connectionCount.deprecated = true
agentListRow.required.push("viewerCount", "connectionCount")

const components = {
  schemas: {
    AgentListRow: agentListRow,
    CreateAgentInputFull: arkToJsonSchema(CreateAgentInputFull, "CreateAgentInputFull"),
    PatchAgentInput: arkToJsonSchema(PatchAgentInput, "PatchAgentInput"),
    AgentSubscribeBody: arkToJsonSchema(AgentSubscribeBody, "AgentSubscribeBody"),
    AgentUnsubscribeBody: arkToJsonSchema(AgentUnsubscribeBody, "AgentUnsubscribeBody"),
    RpcPromptParams: arkToJsonSchema(PromptParams, "PromptParams"),
    RpcCancelParams: arkToJsonSchema(CancelParams, "CancelParams"),
    RpcLoadSessionParams: arkToJsonSchema(LoadSessionParams, "LoadSessionParams"),
    RpcListSessionsParams: arkToJsonSchema(ListSessionsParams, "ListSessionsParams"),
    RpcNewSessionParams: arkToJsonSchema(NewSessionParams, "NewSessionParams"),
    RpcDeleteSessionParams: arkToJsonSchema(DeleteSessionParams, "DeleteSessionParams"),
    ScopePolicySnapshot: arkToJsonSchema(ScopePolicySnapshotSchema, "ScopePolicySnapshot"),
    ScopePolicyPatchBody: {
      ...arkToJsonSchema(ScopePolicyPatchBodySchema, "ScopePolicyPatchBody"),
      properties: {
        policies: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            message: { type: "string", enum: ["ask", "allow", "deny"] },
            update: { type: "string", enum: ["ask", "allow", "deny"] },
            close: { type: "string", enum: ["ask", "allow", "deny"] },
          },
        },
      },
      required: ["policies"],
      additionalProperties: false,
    },
  },
}

const listMethods = [
  RPC_METHODS.listSessions,
  ...Object.keys(LEGACY_RPC_METHODS).filter(
    (alias) => LEGACY_RPC_METHODS[alias] === RPC_METHODS.listSessions,
  ),
]
const rpcMethodEnum = [...new Set([...Object.values(RPC_METHODS), ...listMethods])]

const rpcRequestBody = {
  required: true,
  description:
    "The server validates list params for session/list and listSessions, accepts missing or null params, and ignores waitMs for these methods. The remaining RPC envelope has partial, descriptive schema coverage.",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: {
          method: { type: "string", enum: rpcMethodEnum },
        },
        required: ["method"],
        additionalProperties: true,
        if: { properties: { method: { enum: listMethods } } },
        // biome-ignore lint/suspicious/noThenProperty: JSON Schema conditional keyword.
        then: {
          properties: {
            params: {
              anyOf: [{ $ref: "#/components/schemas/RpcListSessionsParams" }, { type: "null" }],
            },
          },
        },
        else: {
          properties: {
            params: {
              anyOf: [
                { $ref: "#/components/schemas/RpcPromptParams" },
                { $ref: "#/components/schemas/RpcCancelParams" },
                { $ref: "#/components/schemas/RpcLoadSessionParams" },
                { $ref: "#/components/schemas/RpcNewSessionParams" },
                { $ref: "#/components/schemas/RpcDeleteSessionParams" },
                { type: "object", additionalProperties: true },
              ],
            },
            waitMs: { type: "integer", minimum: 1, maximum: 60000 },
          },
        },
      },
      "x-drive-coding-contract": "none",
    },
  },
}

const viewerIdentityParameters = [
  ...pathParameters("/api/agents/:id"),
  { name: "viewerId", in: "query", schema: { type: "string", minLength: 1 } },
  { name: VIEWER_ID_HEADER, in: "header", schema: { type: "string", minLength: 1 } },
  { name: "connectionId", in: "query", deprecated: true, schema: { type: "string" } },
  { name: CONNECTION_ID_HEADER, in: "header", deprecated: true, schema: { type: "string" } },
]
const viewerIdentityError = jsonErrorResponse("Invalid or conflicting viewer ID")
const viewerDetach = {
  parameters: viewerIdentityParameters,
  responses: {
    ...noContentResponse("Viewer detached or already absent"),
    400: viewerIdentityError,
    403: jsonErrorResponse("Viewer detach scope denied"),
    404: { description: "No connection registry for agent" },
  },
}

/** Per-operation overrides keyed by `method path`. */
const SPECIAL = {
  "get /api/agents": {
    responses: {
      200: {
        description: "Agents and their current viewer counts",
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["agents"],
              properties: {
                agents: { type: "array", items: { $ref: "#/components/schemas/AgentListRow" } },
              },
            },
          },
        },
      },
    },
  },
  "post /api/agents": {
    requestBody: requestBodyFromSchema("#/components/schemas/CreateAgentInputFull"),
    responses: {
      ...jsonResponse("Created", "201"),
      400: jsonErrorResponse("Invalid create input"),
      403: jsonErrorResponse("notifyOnDone subscriber scope denied"),
      500: jsonErrorResponse("Agent spawn failed"),
    },
  },
  "delete /api/agents": {
    responses: {
      200: {
        description: "Bulk close results. Scoped tokens select the caller's subtree.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["closed", "failed"],
              properties: {
                closed: { type: "array", items: { type: "string" } },
                failed: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["id", "error"],
                    properties: { id: { type: "string" }, error: { type: "string" } },
                  },
                },
                skipped: {
                  type: "array",
                  description: "Agents outside the selected subtree. Present for scoped tokens.",
                  items: {
                    type: "object",
                    required: ["id", "reason"],
                    properties: { id: { type: "string" }, reason: { const: "scope" } },
                  },
                },
              },
            },
          },
        },
      },
      403: jsonErrorResponse("Invalid scope token"),
    },
  },
  "delete /api/agents/:id": {
    responses: {
      ...noContentResponse("Agent removed"),
      404: jsonErrorResponse("Agent not found"),
    },
  },
  "patch /api/agents/:id": {
    requestBody: requestBodyFromSchema("#/components/schemas/PatchAgentInput"),
  },
  "post /api/agents/:id/subscribe": {
    requestBody: requestBodyFromSchema("#/components/schemas/AgentSubscribeBody"),
    responses: {
      ...noContentResponse("Subscription registered"),
      400: jsonErrorResponse("Invalid JSON or subscribe body"),
      403: jsonErrorResponse("Subscriber scope denied"),
      404: jsonErrorResponse("Agent not found"),
    },
  },
  "delete /api/agents/:id/subscribe": {
    requestBody: requestBodyFromSchema("#/components/schemas/AgentUnsubscribeBody"),
    responses: {
      ...noContentResponse("Subscription removed or already absent"),
      400: jsonErrorResponse("Invalid JSON or unsubscribe body"),
      403: jsonErrorResponse("Subscriber scope denied"),
    },
  },
  "post /api/agents/:id/rpc": {
    requestBody: rpcRequestBody,
    "x-drive-coding-contract": "none",
    description: CONTRACT_NONE_DESC,
    responses: {
      202: {
        description: "Accepted (fire-and-forget); returns host version for client sync",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: { version: { type: "integer" } },
              required: ["version"],
            },
          },
        },
      },
      200: {
        description:
          "Waited completion or method-specific JSON result. An ACP v1 prompt result includes ok: true, timedOut: false, messagesSince, and stopReason, including on refusal or limit. A wait timeout returns ok: false and timedOut: true while the turn continues.",
        content: {
          "application/json": {
            schema: { type: "object" },
          },
        },
      },
      400: jsonErrorResponse("Invalid JSON, params, method, or waitMs"),
      401: jsonErrorResponse("Agent authentication required (auth_required, with authMethods)"),
      404: jsonErrorResponse("Agent connection not found"),
      409: {
        description:
          "Session load while a turn is active or prompt target mismatch before dispatch",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                error: { type: "string" },
                code: { enum: ["session_busy", "prompt_session_mismatch"] },
              },
              required: ["error", "code"],
            },
          },
        },
      },
    },
  },
  "post /api/agents/:id/reply": {
    requestBody: contractNoneRequestBody({
      type: "object",
      properties: {
        kind: { type: "string" },
      },
      additionalProperties: true,
    }),
    "x-drive-coding-contract": "none",
    description: CONTRACT_NONE_DESC,
    responses: {
      ...jsonResponse("OK"),
      400: jsonErrorResponse("Unknown kind"),
      403: jsonErrorResponse("Scope self-approve denied"),
      404: jsonErrorResponse("Agent connection not found"),
    },
  },
  "get /api/docs": {
    responses: jsonResponse("Agent docs catalog with version block"),
  },
  "get /api/docs/:id": {
    responses: {
      200: {
        description: "Full markdown document including front matter",
        content: { "text/markdown": { schema: { type: "string" } } },
        headers: {
          "X-Drive-Coding-App-Version": { schema: { type: "string" } },
          "X-Drive-Coding-Docs-Version": { schema: { type: "string" } },
          "X-Drive-Coding-Route-Count": { schema: { type: "string" } },
          "X-Drive-Coding-Generated-At": { schema: { type: "string" } },
        },
      },
      404: jsonErrorResponse("Unknown document id"),
    },
  },
  "get /api/openapi.json": {
    responses: jsonResponse("OpenAPI spec with x-drive-coding extension"),
  },
  "get /api/agent-prompt": {
    responses: {
      200: {
        description: "Plain-text surface prompt",
        content: { "text/plain": { schema: { type: "string" } } },
      },
      400: {
        description: "Missing agent id",
        content: { "text/plain": { schema: { type: "string" } } },
      },
      404: {
        description: "Unknown agent",
        content: { "text/plain": { schema: { type: "string" } } },
      },
    },
  },
  "delete /api/projects": {
    responses: {
      ...noContentResponse("Project history cleared"),
      400: jsonErrorResponse("cwd required"),
    },
  },
  "get /api/sessions/:cliKind/:sessionId": {
    responses: {
      200: {
        description: "Session cwd and lastSeenAt from history store",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                cwd: { type: "string" },
                lastSeenAt: { type: "number" },
              },
              required: ["cwd", "lastSeenAt"],
            },
          },
        },
      },
      404: jsonErrorResponse("unknown session"),
    },
  },
  "get /api/fs/file": {
    responses: {
      200: {
        description: "Full file body",
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      206: {
        description: "Partial content (Range)",
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      400: jsonErrorResponse("Bad or missing uri"),
      403: jsonErrorResponse("Access denied"),
      404: jsonErrorResponse("File not found"),
      413: jsonErrorResponse("File too large"),
      415: jsonErrorResponse("Unsupported file type"),
      416: { description: "Range not satisfiable" },
    },
  },
  "get /api/fs/browse": {
    responses: {
      ...jsonResponse("Directory listing"),
      400: jsonErrorResponse("path query param is required"),
      403: jsonErrorResponse("Access denied"),
      404: jsonErrorResponse("Path not found"),
      500: jsonErrorResponse("Cannot read directory"),
    },
  },
  "get /api/recordings/:id": {
    responses: {
      200: {
        description: "Recording bytes",
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      404: jsonErrorResponse("Recording not found"),
    },
  },
  "delete /api/recordings/:id": {
    parameters: [
      { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
      {
        name: "X-Drive-Coding-Scope",
        in: "header",
        required: false,
        description:
          "The operator may omit the header, send a blank value, or send the master key.",
        schema: { type: "string" },
      },
    ],
    responses: {
      ...noContentResponse("Recording deleted or already absent"),
      400: jsonErrorResponse("Invalid recording UUID"),
      403: jsonErrorResponse("Recording deletion requires operator scope"),
      500: jsonErrorResponse("Could not delete recording"),
    },
  },
  "get /api/cli-logo/:cliId": {
    responses: {
      200: {
        description: "Logo bytes",
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      404: jsonErrorResponse("Unknown CLI or missing logo"),
      413: jsonErrorResponse("Logo file too large"),
      415: jsonErrorResponse("Unsupported logo file type"),
    },
  },
  "get /api/agents/:id/events": {
    parameters: [
      ...viewerIdentityParameters,
      { name: "epoch", in: "query", schema: { type: "number" } },
      { name: "snapshot", in: "query", schema: { enum: ["full", "meta"], default: "full" } },
    ],
    responses: {
      200: {
        description:
          "Server-Sent Events stream. Exactly one viewer identity header is returned. Requests with a canonical identity name use X-Drive-Coding-Viewer-Id. Legacy-only requests and requests without an identity use Acp-Connection-Id.",
        headers: {
          [VIEWER_ID_HEADER]: {
            description:
              "The only identity response header when the request supplies viewerId or X-Drive-Coding-Viewer-Id. Its value is the exact registered ID.",
            schema: { type: "string" },
          },
          [CONNECTION_ID_HEADER]: {
            description:
              "The only identity response header for legacy-only requests and requests without an identity. Reuse an original connectionId query value if HTTP header whitespace handling changes its representation.",
            deprecated: true,
            schema: { type: "string" },
          },
        },
        content: {
          "text/event-stream": {
            schema: { type: "string" },
          },
        },
      },
      400: jsonErrorResponse("Invalid snapshot mode or viewer identity"),
      401: jsonErrorResponse("Agent authentication required (auth_required, with authMethods)"),
      404: jsonErrorResponse("Agent connection not found"),
      409: jsonErrorResponse("Viewer epoch is older than the current ownership epoch"),
    },
  },
  "post /api/agents/:id/presence": {
    parameters: viewerIdentityParameters,
    responses: {
      200: {
        description: "Viewer heartbeat and runtime state. Agent may be null.",
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["ok", "agent", "machine"],
              properties: {
                ok: { const: true },
                agent: { type: ["object", "null"] },
                machine: { type: "object" },
              },
            },
          },
        },
      },
      400: viewerIdentityError,
    },
  },
  "post /api/recordings": {
    requestBody: contractNoneRequestBody({
      type: "object",
      properties: {
        audioBase64: { type: "string" },
        mimeType: { type: "string" },
      },
      required: ["audioBase64", "mimeType"],
    }),
    responses: {
      ...jsonResponse("Created", "201"),
      400: jsonErrorResponse("Invalid body or base64"),
    },
  },
  "post /api/client-log": {
    requestBody: contractNoneRequestBody({
      type: "object",
      properties: {
        entries: { type: "array", items: { type: "object" } },
      },
    }),
    responses: {
      ...noContentResponse("Log entries accepted"),
      400: jsonErrorResponse("Bad JSON or payload"),
      429: { description: "Rate limit exceeded" },
    },
  },
  "delete /api/agents/:id/viewer": viewerDetach,
  "delete /api/agents/:id/connection": { ...viewerDetach, deprecated: true },
  "get /api/scope-policy": {
    responses: {
      200: {
        description: "Scope action policy snapshot",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ScopePolicySnapshot" },
          },
        },
      },
    },
  },
  "patch /api/scope-policy": {
    requestBody: requestBodyFromSchema("#/components/schemas/ScopePolicyPatchBody"),
    responses: {
      200: {
        description: "Updated scope action policy snapshot",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ScopePolicySnapshot" },
          },
        },
      },
      400: jsonErrorResponse("Invalid JSON, policies shape, enum, or empty patch"),
    },
  },
  "post /api/voice/live/token": {
    requestBody: contractNoneRequestBody({
      type: "object",
      properties: {
        systemInstruction: { type: "string" },
        actions: { type: "array", items: { type: "string" } },
        model: { type: "string" },
        voiceName: { type: "string" },
      },
      required: ["systemInstruction", "actions"],
    }),
    responses: {
      ...jsonResponse("Live token"),
      400: jsonErrorResponse("Invalid JSON or body"),
      502: jsonErrorResponse("Token mint failed"),
      503: jsonErrorResponse("No Gemini API key on backend"),
    },
  },
}

function buildOperation(method, routePath) {
  const key = `${method} ${routePath}`
  const base = {
    operationId: key.replace(/[^a-zA-Z0-9]+/g, "_"),
    summary: `${method.toUpperCase()} ${routePath}`,
    parameters: pathParameters(routePath),
    responses: jsonResponse(),
    ...SPECIAL[key],
  }
  if (base.parameters?.length === 0) delete base.parameters
  return base
}

function buildPaths() {
  const { operations } = extractOperations(root)
  const inScope = operations.filter(
    (o) => !OUT_OF_SCOPE.some(([m, p]) => m === o.method && p === o.path),
  )
  const paths = {}
  for (const op of inScope) {
    if (!paths[op.path]) paths[op.path] = {}
    paths[op.path][op.method] = buildOperation(op.method, op.path)
  }
  return { paths, count: inScope.length }
}

const coreDocs = fs.readFileSync(path.join(root, "packages/core/src/docs/index.ts"), "utf8")
const docsVersion = coreDocs.match(/DOCS_VERSION\s*=\s*"([^"]+)"/)?.[1]
if (!docsVersion) {
  console.error("🔴 DOCS_VERSION not found")
  process.exit(1)
}

const { paths, count } = buildPaths()
const expectedOperationCount = 45
if (count !== expectedOperationCount) {
  console.error(`🔴 expected ${expectedOperationCount} documentable operations, got ${count}`)
  process.exit(1)
}

const spec = {
  openapi: "3.1.1",
  info: {
    title: "drive-coding HTTP API",
    version: PUBLISHED_CONTRACT_VERSION ?? docsVersion,
    description:
      "Documentable Hono routes on the drive-coding backend. Generated from code — run `bun scripts/gen-openapi.mjs` to refresh.",
  },
  paths,
  components,
}

const target = path.join(root, "docs/agents/openapi.json")
const serialized = `${JSON.stringify(spec, null, 2)}\n`

if (check) {
  if (!fs.existsSync(target)) process.exit(1)
  const onDisk = JSON.parse(fs.readFileSync(target, "utf8"))
  process.exit(JSON.stringify(onDisk) === JSON.stringify(spec) ? 0 : 1)
}
fs.writeFileSync(target, serialized)
console.log(`✅ docs/agents/openapi.json — ${count} operations`)
