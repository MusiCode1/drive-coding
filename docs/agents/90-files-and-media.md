---
id: files
title: Files, projects, and recordings
summary: Open local files in the standalone viewer, fetch file bytes, browse paths, and store audio recordings.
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

## File viewer links

Use **`{origin}/view/file?uri=…`** for links the user opens. Prefer **`PUBLIC_BASE_URL`**
when it is set. Pass one complete local `file://` URI in the `uri` query parameter,
encoded once for the query. The viewer fetches from the configured backend and
applies its file type, size, and access limits.

Use **`GET /api/fs/file?uri=…`** for file bytes and embedded media.
`buildFsFileUrl(origin, absolutePath)` builds this URL.

## GET /api/fs/file

Serves a local file from an encoded **`file://`** URI (or path resolved to absolute).

| Status | When | Anchor |
|--------|------|--------|
| `400` | Missing `uri`, remote URL, malformed/invalid uri, non-absolute path | `http-fs-file.ts:104`, `:112`, `:123`, `:128`, `:137` |
| `415` | Unsupported extension | `http-fs-file.ts:144` |
| `404` | Not found | `http-fs-file.ts:152`, `:171` |
| `403` | Access denied (allowed roots) | `http-fs-file.ts:161` |
| `413` | Over size cap | `http-fs-file.ts:179`, `:185` |
| `200` | Full file body | `http-fs-file.ts:230` |
| `206` | Partial content (audio + Range) | `http-fs-file-audio.ts:54-55` |
| `416` | Unsatisfiable Range | `http-fs-file-audio.ts:24-25` |

Audio extensions delegate to **`serveAudioFile`** (`http-fs-file.ts:181`); Range parsing is in `http-fs-file-range.ts` (parser only — responses are from `http-fs-file-audio.ts`).

## GET /api/fs/browse

Directory listing under an allowed root.

| Status | When | Anchor |
|--------|------|--------|
| `400` | Missing `path` query | `http-history.ts:182` |
| `404` | Path not found | `http-history.ts:192` |
| `403` | Access denied | `http-history.ts:204` |
| `500` | Cannot read directory | `http-history.ts:213` |
| `200` | `{ path, entries }` | `http-history.ts:238` |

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
