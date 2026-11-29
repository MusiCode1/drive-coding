---
id: files
title: Files, projects, and recordings
summary: Browse project paths, serve file bytes to the browser, and store short audio recordings.
read_when:
  - You need a clickable file:// link the user can open in the chat UI
  - You want to list project roots or browse a directory through the backend
  - You are uploading or fetching a voice recording id for playback
tags: [files, output]
surface: [http]
stability: stable
routes:
  - GET /api/fs/browse
  - GET /api/fs/file
  - GET /api/projects
  - DELETE /api/projects
  - GET /api/sessions/:cliKind/:sessionId
  - GET /api/recordings/:id
  - POST /api/recordings
docs_version: 1.10.6
updated: 2026-11-29
---

# Files, projects, and recordings

For **what the chat UI renders** from your markdown, see `45-render-contract`. This doc covers **how to obtain bytes and URLs** through the backend.

## File proxy links

`buildFsFileUrl(origin, absolutePath)` builds **`GET /api/fs/file?uri=…`** (`prompts/surface/runtime.ts:47-51`).

Use the user's **`PUBLIC_BASE_URL`** when present for links they click in a browser (`runtime.ts:121-122`).

## GET /api/fs/file

Serves a file from a percent-encoded `file://` URI or an absolute path. Encode the path components when creating a file URI, then encode that URI as the `uri` query value. In split mode the backend forwards project file requests to the configured project file service. Backend-owned files are served from the configured local roots.

| Status | When |
|---|---|
| `200` | Full file body |
| `206` | Audio byte range. Includes `Content-Range` |
| `400` | Missing or malformed URI or invalid path |
| `403` | Path or file access denied |
| `404` | File not found |
| `413` | Request or file exceeds the permitted size |
| `415` | File type or object is unsupported |
| `416` | Unsatisfiable Range. Includes `Content-Range: bytes */<size>` |
| `503` | Split file service unavailable or at its concurrency limit |
| `504` | Split file service timed out before sending response headers |

Audio supports `bytes=start-end` and `bytes=start-`. A suffix range is unsupported. If a transfer fails after headers have been sent, the body terminates.

## GET /api/fs/browse

Lists directory entries. Set `showHidden=true` to include hidden entries. In split mode, `GET /api/options` can advertise the available project roots. The returned `path` then stays under the configured root name so callers can use it for navigation and session creation.

| Status | When |
|---|---|
| `200` | `{ path, entries }` |
| `400` | Missing or invalid `path` |
| `403` | Access denied |
| `404` | Directory not found |
| `413` | Directory listing exceeds the split response limit |
| `415` | Requested object is not a directory supported by the split service |
| `500` | Directory could not be read |
| `503` | Split file service unavailable or at its concurrency limit |
| `504` | Split file service timed out |

## Projects

| Route | Status | Anchor |
|-------|--------|--------|
| `GET /api/projects` | `200` | `http-history.ts:33` |
| `DELETE /api/projects` | `400` without `cwd` | `http-history.ts:42` |
| `DELETE /api/projects` | `204` empty | `http-history.ts:44` |

## Session lookup (history)

Resolves a session’s working directory from the SQLite history store — used by the chat UI when opening a deep link with no live agent holder.

| Route | Status | When | Anchor |
|-------|--------|------|--------|
| `GET /api/sessions/:cliKind/:sessionId` | `200` | `{ cwd, lastSeenAt }` | `http-session-lookup.ts` |
| `GET /api/sessions/:cliKind/:sessionId` | `404` | `{ error: "unknown session" }` | `http-session-lookup.ts` |

## Recordings

| Route | Status | When | Anchor |
|-------|--------|------|--------|
| `GET /api/recordings/:id` | `404` | Unknown id | `http-history.ts:59` |
| `GET /api/recordings/:id` | `200` | Audio bytes | `http-history.ts:62-64` |
| `POST /api/recordings` | `400` | Invalid JSON / missing fields / bad base64 | `http-history.ts:88-104` |
| `POST /api/recordings` | `201` | `{ id }` | `http-history.ts:108` |
