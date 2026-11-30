---
id: ui-reference
title: UI reference — screens and controls
summary: Where chat settings, agent notes and fields, agent controls, and ACP session controls live in the web app.
read_when:
  - The user is asking where a setting lives or what a button on the screen does
  - You need to explain navigation between connect, chat, settings, and usage without opening frontend code
  - The user describes what they see and you must map it to the correct screen or control
tags: [ui]
surface: [ui]
stability: transitional
routes: []
docs_version: 1.19.0
updated: 2026-11-26
---

# UI reference

This page maps **what the user sees** in the drive-coding PWA. Labels below are the
**English** strings observed in the UI; the app is translated and copy may differ when
the user picks another **Interface language** (on Connect or in Settings).

The bare `/chat` route (no CLI or session id) is a thin guard that sends the user home
when no session is active — not a fifth main screen.

`/chat/<cliKind>/new` is a **deep link**, not a screen the user navigates to from inside
the app — see its own section below.

## Connect (`/`)

**When the user is here:** starting a new CLI session, reopening a recent folder, or
checking whether agents are already running on the machine.

**What you see**

- Title **Drive Coding** and subtitle **Connect to a CLI agent**.
- **Active agents** — heading with a **Refresh** control (↺), carrying a count when
  processes exist. A **Machine load** status line summarizes host memory and CPU (wording
  varies; treat as live telemetry, not a promise of exact values). Either **No active
  agents**, or one row per running agent. **Each row carries:**
  - a state tag (observed **Disconnected**), the CLI name, the folder, and **Last activity**;
  - **Reconnect** — **this is how a user returns to an agent that is already running**;
  - **Close agent** — closes the listed agent;
  - a shortened session id and a `pid:` label.

  Both buttons appear at desktop **and** mobile width. They exist only while a process is
  listed, so a machine with nothing running shows neither.
- **Recent folders** — collapsible list ( **Refresh**, **Collapse** / expand ). Each row
  shows the CLI display name, a short folder label, a relative time, and actions such as
  **Remove from list**. 🛑 **Tapping a row starts a new session** for that CLI and folder —
  it does **not** rejoin the session that ran there before (measured: a second agent is
  spawned, with a different session id). To rejoin a live agent, use **Reconnect** under
  **Active agents** above.
- **Interface language** — opens a picker (observed value: **English**).
- **CLI** — picker with **Refresh**; shows the selected provider (observed: **OpenCode**).
- **Working directory** — text field (shows a path placeholder until filled), plus
  **Browse…** and **Show recent folders**.
- Primary **Connect** button at the bottom.

**State notes:** Active agent count and machine-load numbers change continuously; describe
the section, not a specific reading from one visit.

## Deep link — new session (`/chat/<cliKind>/new?cwd=<path>`)

**When the user is here:** they opened a link that is meant to start a **new** session on
a given CLI and folder, skipping the Connect screen. This is a landing route, not a screen
with controls — the user sees a short status line and is moved on.

**What the user sees:** a one-line status while the session is created, then the Chat
screen for the new session. The deep-link URL itself is **replaced** in history, so the
browser Back button does not return to it (and cannot re-trigger a spawn).

**`cwd` handling**

| The link says | What happens |
|---|---|
| a path starting with `/` | used as-is |
| a relative path (`Projects/app`) | resolved against the user's home directory |
| `?cwd=` empty, or no `?cwd` at all | **no session is created** — the user lands on Connect to pick a folder |
| a percent-encoded path (`%2Fhome%2F…`) | rejected with a message; double-encoded paths are not accepted |

**CLI handling:** a `cliKind` that is not in the backend's registry produces an explicit
error on screen. The app does **not** silently fall back to a different CLI.

**If the folder does not exist** the spawn fails and the user stays on this route with the
backend's error text. That error currently names the CLI binary rather than the folder —
a known rough edge, not a sign the link was malformed.

## Chat (`/chat/<cliKind>/<sessionId>`)

**When the user is here:** conversing with an agent, switching models/modes, or managing
the current session alongside message history.

**Header (banner)**

- **Menu** on wide layouts. Despite the name it is **not** a navigation menu: it **toggles
  the session side panel**, and the first press **hides** it. Press it again to bring the
  panel back.
- App title **drive-coding**.
- While a session runs: a short working-directory label beside **Connected**, and
  **Session budget** (shows a percentage while context is tracked).

**Agent notes** are available when enabled in **Settings → Chat display**. The
same agent's notes and read-only fields follow it across ACP sessions. The note's
expanded or minimized state is remembered separately for each ACP session.

**Message area (center)**

- User messages and agent replies as stacked bubbles with **Copy** on user text; agent
  bubbles may offer **Expand** and **Copy** (observed after a short text reply).

**Footer / input dock (contentinfo)**

- Mode switches: **Record**, **Type**, **Live**, **Hidden** (one is pressed at a time;
  observed **Type** after choosing text entry on desktop, **Record** default on mobile
  width).
- **Microphone** and status such as **Microphone access is not granted yet. Tap to allow
  when prompted.** (headless/automation browsers stay in this idle mic state — behavior
  during an actual recording was **not** observed here.)
- In **Type** mode: **Add image**, **Dictate**, combobox **Type a prompt…**, **Send**,
  **Stop run** (enabled/disabled depends on turn state).
- In **Live** mode: the large **Live conversation** button, and beside it the voice settings:
  - a **Codex** chip (accessible name **Codex built-in Live**) — only when the session's agent
    is Codex; pressed = Live uses Codex's own voice instead of Gemini;
  - a voice chip (accessible name **Live conversation voice**) that opens a list of voices.
    With Codex each row shows accent and description and has **Play sample — <voice>**
    (turns into **Stop sample** while it plays); tapping a row picks that voice.
  - While Live is on: **Pause** / **Resume** and **Close live**; with Codex's voice the label
    reads **The agent's voice is on**.

**Side panel (session chrome)** — on desktop width, a **Collapse panel** handle and:

- **Machine load** (same family as Connect).
- **Title** text field.
- **Agent fields** (read-only, with **No agent fields** when empty).
- **Close agent** ends the running agent. **Leave — keep running** returns you
  to the connect screen and leaves the agent running. To detach a viewer from an
  API client, see [Transports](97-transports.md).
- **Settings** opens application settings.
- **Audio**: **Unmute audio** — the mute/unmute control for spoken output lives here, in
  the side panel, not in Settings.
- **Display** toggles: **Clean reading**, **Show thoughts by default**, **Show tools by
  default**.
- **Running on** — CLI name (observed: **OpenCode**).
- **Session options**
  - **Session Mode** button (observed: **build**) plus a help control titled **The default
    agent. Executes tools based on configured permissions.**
  - **Persona** picker when the provider offers an **Agent** configuration option.
  - **Model** button (observed: **OpenCode Zen/Big Pickle**).
- **Project system prompt** — multiline field with helper **Appended to the agent's default
  instructions. Takes effect from the next session.** Provider may show **This provider does
  not support a project system prompt.**
- **Sessions** list — **Refresh** starts again at the first page of the selected folder scope.
  The folder toggle switches between **All sessions** and **Current path only** when the
  current path and filtering are available. Paged lists filter by path on the server.
  **Search titles…** searches sessions already loaded. **Load more** appears when another
  page is available. If loading that page fails, the existing rows stay visible and
  **Load more** can retry the request.
- Session rows offer **Copy ACP session ID**. The delete action appears when the provider
  supports it and disappears if the provider reports that deletion is unsupported.
  Warm ACP v1 attachments without capability metadata use one legacy page with local
  path filtering and hide the delete action. When listing is unsupported, the panel
  shows a status message and **＋ New session** remains available while connected.

On **mobile width**, the same panel content sits behind **Drag to open** instead of staying
visible; the header **Menu** button may be absent in favor of that drag affordance.

## Settings (`/settings`)

**When the user is here:** changing language, theme, voice/TTS, chat defaults, transport,
or inspecting token/TTS status for the backend.

**Main column**

- Heading **Settings**.
- **Interface language** (picker; observed **English**).
- **Theme** (observed **🔥 Ember**).
- **Voice & Speech**
  - **TTS provider** (observed **ElevenLabs**).
  - **TTS Voice** / **Voice** (may show **Loading voices…** until voices load; once loaded
    it shows a human-readable voice name, e.g. a name plus a short style description).
  - Switches: **Speak model thoughts**, **Narrate tool actions**, **Translate thoughts to
    Hebrew** (observed on). **Car mode (Play on Bluetooth = record)** may appear **disabled**.
- **Microphone** — picker for the **input device** used for recording. Default option
  **System default**. **Refresh list** re-enumerates.
  - **The choice applies to every voice path**: push-to-talk recording, dictation, Live,
    and wake-word listening. There is no separate per-feature microphone.
  - **An explicit choice is sticky.** Plugging in a headset does **not** take over the
    microphone the user picked — that is the point of the setting. A newly connected
    device only becomes active if the user selects it.
  - If the selected device is unplugged the app falls back to the system default and
    shows **Selected device is not connected — using system default**. The preference is
    **kept**, so reconnecting the device restores it without the user re-picking.
  - A change takes effect on the **next** recording, not in the middle of one. Wake-word
    listening is continuous, so it restarts to apply the change.
  - Device **names** require microphone permission. Until then the picker shows
    **Allow access to see device names** and entries may be unnamed — the setting still
    works, only the labels are hidden.
  - When the platform exposes a single input (common on phones) the hint reads **Only one
    input source is exposed; routing is controlled by the OS** — there is nothing to pick,
    and routing is an OS-level choice.
- **TTS Status** — a **Refresh** button (it reads **Loading…** while fetching), **ElevenLabs quota**,
  **Usage (total since startup)** with **ElevenLabs** / **Gemini** rows (may show **—** while
  loading).
- **Context token usage** — **Refresh**, per-session rows (truncated ids with compaction
  summaries), link **View usage by CLI** → `/usage`.
- **Screen** — **Keep screen on** switch (observed on).
- **Notifications** — **Notify when tab is hidden**.
- **Chat display** switches: **Show thoughts by default**, **Show tools by default**,
  **Clean reading**, **Agent notes**, **Load remote images automatically — your browser
  will fetch any URL the agent emits, which can expose you**, **Enter sends message**.
- **Backend URL** — text field with helper **Leave empty in dev mode. In production
  (Cloudflare) enter the full BE URL.**
- **Session transport** — picker (observed **HTTP**).
- Footer **Version: v<semver> (<build id>)** — the running version, shown in-app.
  ⚠️ Read it off the screen; do not quote a version from this page.
- **Reset** and **Save & Open**.

**Side panel on `/settings` and `/usage`:** the same session sidebar chrome as Chat may
appear at desktop width ( **Collapse panel**, session list stub when no chat session is
focused — observed **No sessions** and disabled **＋ New session** ). Mobile uses **Drag to
open** for that panel. ⚠️ While that panel is closed the session list is **not rendered at
all**, so a mobile screenshot can read **No sessions** even when sessions exist — open the
panel before concluding the list is empty.

The **banner** described under Chat (**Menu**, app title, connection state) is present on
`/settings` and `/usage` too.

## Usage (`/usage`)

**When the user is here:** comparing token/context usage and TTS totals **by CLI**, linked
from Settings.

- Heading **Usage by CLI** with a **Refresh** control (it reads **Loading…** while data is
  being fetched).
- **TTS Status** block (same shape as Settings: quota + **Usage (total since startup)**).
- **Context usage by CLI** — a table with one row per CLI (observed **claude**, **codex**,
  **cursor**, **opencode**) and these columns:

  | Column | What it answers |
  |---|---|
  | **CLI** | which provider the row is about |
  | **Projects** · **Sessions** · **Turns** | how much has been run with it |
  | **Peak held** | the largest context held at one time |
  | **Sum held before compaction** | context accumulated before compactions |
  | **Compactions** | how many times context was compacted |
  | **Cost** | spend attributed to that CLI |
  | **Activity** | when it was last used |

  A cell may read **Provider does not report usage** — that is the provider withholding
  numbers, not a failure of this screen. The table renders identically at mobile width.

Same session side panel / **Drag to open** behavior as Settings.

## Answering common questions

| User question (examples) | Screen | Control / label |
|---|---|---|
| Where do I switch the model? | Chat | Side panel → **Session options** → **Model** |
| Where is session / permission mode? | Chat | Side panel → **Session options** → **Session Mode** |
| Where do I change language? | Settings or Connect | **Interface language** |
| Where is dark mode / colors? | Settings | **Theme** |
| Why is speech off or which voice? | Settings | **Voice & Speech** → **TTS provider**, **TTS Voice**, related switches |
| Where is token / context usage? | Settings | **Context token usage**; detail by CLI → **View usage by CLI** (**Usage** screen) |
| How do I type instead of voice? | Chat | Footer → **Type**, then **Type a prompt…** |
| How do I mute / unmute speech? | Chat | Side panel → **Unmute audio** (per session; the TTS switches in Settings are separate) |
| How do I get back to an agent that is still running? | Connect | **Active agents** → **Reconnect** on that row (**not** **Recent folders**, which starts a new session) |
| How do I stop a stuck process? | Connect | **Active agents** → **Close agent** on that row |
| How do I start from a recent project? | Connect | **Recent folders** row — note this **starts a new session** for that CLI + folder |
| How do I pick CLI or folder for new session? | Connect | **CLI**, **Working directory**, **Connect** |

## What this page does not cover

- Descriptions match the **application build shown in Settings** (observed **Version:
  v0.40.1 (b550ac6a)** at documentation time), not the `docs_version` of this markdown
  bundle.
- **Route paths** on this page (`/`, `/chat/...`, `/chat/<cliKind>/new`, `/settings`, `/usage`) are pinned by an
  automated coupling test; **control descriptions are not** — labels can change between
  releases without failing that test.
- Internal test routes (`/bt-test`, `/wake-word-test`, `/playlist-nav-chrome-test`) are
  intentionally omitted.
- Controls that depend on state (recording in progress, turn running, quotas loaded, desktop
  vs mobile layout) are labeled **state-dependent** above; this page does not guarantee
  every switch is visible in every state.
