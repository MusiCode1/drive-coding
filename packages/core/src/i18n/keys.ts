/**
 * MessageKey — מקור האמת היחיד לכל מחרוזות ה-UI.
 *
 * הוספת מחרוזת חדשה:
 *   1. הוסף את המפתח לבלוק `// ─── <domain> ───` המתאים למטה.
 *      אם אין בלוק מתאים, הוסף בלוק חדש **בסוף** האיחוד (union).
 *   2. הוסף את התרגום ב-catalogs/he.ts (חובה) וב-catalogs/en.ts
 *      (פלייסולדר מספיק) — באותו בלוק דומיין.
 *   3. השתמש באמצעות `t("your.key")`.
 *
 * לעולם אל תשלב עברית (או כל טקסט UI אחר) ישירות בקוד. סקריפט ה-lint
 * `scripts/lint-no-hebrew-in-code.sh` אוכף זאת.
 *
 * ─── עיצוב תוספתי בטוח למקביליות ───
 * שני slices שמוסיפים מפתחות נוחתים בבלוקים שונים → git auto-merge.
 */

export type Locale = "he" | "en"

export const LOCALES: readonly Locale[] = ["he", "en"]

export type MessageKey =
  // ─── connect ─── (slice 0)
  | "connect.title"
  | "connect.subtitle"
  | "connect.cli.label"
  // slice cli-availability: מצב טעינה + fallback ב-dropdown הספקים
  | "connect.cli.loading"
  | "connect.cli.showAll"
  // slice cli-availability (re-scope): תווית ל-option disabled בדropdown (לא מותקן)
  | "connect.cli.notInstalled"
  // slice cli-specs-hot-reload: refresh button label next to the CLI dropdown
  | "connect.cli.refresh"
  | "connect.cwd.label"
  | "connect.cwd.placeholder"
  | "connect.cwd.outsideProjectRoots"
  | "connect.submit"
  | "connect.submitting"
  | "connect.error.prefix"
  // ─── chat ─── (slice 0.5 + slice 2)
  | "chat.bubble.user"
  | "chat.bubble.thought"
  | "chat.bubble.agent"
  // ─── compact-activity ─── (slice compact-activity)
  | "chat.activityGroup.tools"
  | "chat.activityGroup.thoughts"
  | "chat.activityGroup.expand"
  | "chat.activityGroup.collapse"
  | "chat.empty"
  | "chat.error.dismiss"
  | "chat.prompt.placeholder"
  | "chat.send"
  | "chat.disconnect"
  | "chat.audioToggle"
  // ─── voice picker ─── (slice 9 — voice selection)
  | "chat.voicePicker.label"
  | "chat.voicePicker.loading"
  | "chat.voicePicker.error"
  // ─── mic ─── (slice 3)
  | "mic.error.permission"
  | "mic.error.notFound"
  | "mic.error.transcribe"
  | "mic.error.generic"
  // ─── mic retry ─── (slice sessions-inline)
  | "mic.retry"
  // ─── mic permission UX ─── (slice mic-permission-indication)
  | "mic.hint.needsAllow"
  // ─── voice-mode ─── (slice 3)
  | "voiceMode.status.idle"
  | "voiceMode.status.recording"
  | "voiceMode.status.transcribing"
  | "voiceMode.status.thinking"
  | "voiceMode.status.speaking"
  | "voiceMode.status.cancelling"
  | "voiceMode.status.requesting"
  // ─── tool-bubble ─── (slice 4)
  | "chat.tool.status.pending"
  | "chat.tool.status.in_progress"
  | "chat.tool.status.completed"
  | "chat.tool.status.failed"
  | "chat.tool.args"
  | "chat.tool.result"
  | "chat.tool.loading_narration"
  // ─── slice 16 (ACP content) ───
  | "chat.tool.raw"
  | "chat.tool.locations"
  | "chat.tool.content"
  | "chat.tool.terminal"
  | "chat.tool.diff.added"
  | "chat.tool.diff.removed"
  // ─── subagent-bubble ─── (slice subagent-transcript-render)
  | "chat.subagent.status.pending"
  | "chat.subagent.status.in_progress"
  | "chat.subagent.status.completed"
  | "chat.subagent.status.failed"
  | "chat.subagent.status.unknown"
  | "chat.subagent.prompt"
  | "chat.subagent.summary"
  | "chat.subagent.transcript"
  // ─── audio-cues ─── (slice 6)
  // ─── car-mode ─── (slice 7)
  // ─── sessions ─── (slice 8)
  | "sessions.loadButton"
  | "sessions.loading"
  | "sessions.label"
  | "sessions.startNew"
  | "sessions.error"
  // ─── sessions-refresh ─── (ui-polish-batch · C11)
  | "sessions.refresh"
  // ─── settings ─── (slice 9)
  | "settings.title"
  | "settings.beUrl.label"
  | "settings.beUrl.help"
  | "settings.beUrl.invalid"
  | "settings.beUrl.saved"
  | "settings.scopePolicy.title"
  | "settings.scopePolicy.message"
  | "settings.scopePolicy.update"
  | "settings.scopePolicy.close"
  | "settings.scopePolicy.option.ask"
  | "settings.scopePolicy.option.allow"
  | "settings.scopePolicy.option.deny"
  | "settings.scopePolicy.loading"
  | "settings.scopePolicy.saving"
  | "settings.scopePolicy.error"
  | "settings.scopePolicy.note"
  | "settings.back"
  // ─── recordings ─── (slice 10)
  // ─── agent-options ─── (slice 23)
  | "agentOptions.title"
  | "agentOptions.model.label"
  | "agentOptions.model.other"
  | "agentOptions.agent.label"
  | "agentOptions.mode.label"
  | "configName.agent"
  | "configName.mode"
  | "configName.sessionMode"
  | "configName.approvalPreset"
  | "configName.model"
  | "configName.effort"
  | "configName.reasoningEffort"
  // ─── smart-scroll ─── (redesign-7)
  | "chat.jumpDown"
  // ─── modals ─── (redesign-6)
  | "modal.sessions.title"
  | "modal.sessions.refresh"
  | "modal.sessions.new"
  | "modal.sessions.loading"
  | "modal.sessions.error"
  | "modal.sessions.empty"
  | "modal.folder.title"
  | "modal.folder.pick"
  | "modal.folder.up"
  | "modal.folder.loading"
  | "modal.folder.error"
  | "modal.folder.showHidden"
  | "modal.close"
  // ─── record-footer ─── (redesign-4)
  | "record.tab.record"
  | "record.tab.type"
  | "record.tab.live"
  | "record.tab.hide"
  | "record.status.idle"
  | "record.send"
  | "record.placeholder"
  | "record.reconnect"
  | "record.reconnecting"
  | "record.reconnectAttempt"
  // ─── live ─── (slice live-ears)
  | "live.toggle.open"
  | "live.toggle.close"
  // ─── live-silence-cost ───
  | "live.toggle.pause"
  | "live.toggle.resume"
  | "live.status.connecting"
  | "live.ear.listening"
  | "live.transcript.user"
  | "live.transcript.assistant"
  | "live.error.connect"
  | "live.error.noApiKey"
  | "live.error.vadLoad"
  | "mic.stop"
  | "mic.discard"
  // ─── speakable (slice tts-speakable-text) — מה שנאמר במקום קוד/קישור ───
  | "speakable.codeBlock"
  | "speakable.link"
  | "speakable.image"
  // ─── settings-redesign ─── (redesign-3)
  | "settings.connection"
  | "settings.voiceSpeech"
  | "settings.folder.label"
  | "settings.folder.pick"
  | "settings.model.label"
  | "settings.session.label"
  | "settings.voice.label"
  | "settings.toggle.speakThoughts"
  | "settings.toggle.narrateTools"
  | "settings.toggle.translateThoughts"
  | "settings.toggle.carMode"
  | "settings.reset"
  | "settings.saveOpen"
  | "settings.version"
  // ─── language ─── (rtl-ltr-bidi)
  | "settings.language.label"
  | "settings.language.he"
  | "settings.language.en"
  // ─── layout/header ─── (redesign-2)
  | "header.menu"
  | "header.settings"
  | "header.connected"
  | "header.disconnect"
  | "header.audioOn"
  | "header.audioOff"
  | "sidebar.collapse"
  | "sidebar.agentOptions"
  | "sidebar.sessions"
  // ─── compact-activity ─── (slice compact-activity)
  | "sidebar.display"
  | "sidebar.refresh"
  | "sidebar.newSession"
  // ─── sessions filter ─── (slice sessions-search-filter)
  | "sidebar.sessionsSearch"
  | "sidebar.sessionsFilterAll"
  | "sidebar.sessionsFilterCwd"
  | "sidebar.sessionsNoMatches"
  // ─── cli-name-in-chat ─── (slice cli-name-in-chat)
  | "sidebar.runningOn"
  | "sheet.handle"
  // ─── bubble-play ─── (msr-v2)
  | "bubble.play"
  | "bubble.stop"
  // ─── bubble-copy ─── (ui-polish-batch · C3)
  | "bubble.copy"
  | "bubble.copied"
  // ─── model-status ─── (msr-v2)
  | "modelStatus.waiting"
  | "modelStatus.thinking"
  | "modelStatus.responding"
  | "modelStatus.callingTool"
  | "modelStatus.pendingTts"
  | "modelStatus.speaking"
  // ─── theme ─── (palettes-expansion)
  | "settings.theme.label"
  | "settings.theme.ember"
  | "settings.theme.forest"
  | "settings.theme.plum"
  | "settings.theme.teal"
  | "settings.theme.midnight"
  | "settings.theme.rose"
  | "settings.theme.slate"
  | "settings.theme.daylight"
  // ─── active-agents ─── (slice active-agents-widget)
  | "connect.agents.title"
  | "connect.agents.empty"
  | "connect.agents.refresh"
  | "connect.agents.reconnect"
  | "connect.agents.kill"
  | "connect.agents.killConfirm"
  | "connect.agents.inUse"
  // ─── reconnect-ws-takeover Commit 2 ─── (panel takeover-affordance)
  | "connect.agents.takeOver"
  | "connect.agents.takeOverConfirm"
  | "connect.agents.noSession"
  // ─── agent-busy-indicator ─── (slice agent-busy-indicator)
  | "connect.agents.working"
  // ─── agent-last-message-ui ─── (slice agent-last-message-ui)
  | "connect.agents.lastMessage"
  // ─── agent-tree-display ─── (slice agent-tree-display)
  | "connect.agents.subAgentsOf"
  | "connect.agents.childCount"
  | "connect.agents.watcherCount"
  | "connect.agents.openedBy"
  // ─── מסך / wake-lock ─── (slice-wake-lock)
  | "settings.screen.label"
  | "settings.toggle.keepScreenOn"
  // ─── תצוגת צ'אט ─── (chat-render-polish → display-toggle-consistency)
  | "settings.chatDisplay"
  | "settings.toggle.showThoughts"
  | "settings.toggle.showTools"
  | "settings.toggle.compactActivity"
  // ─── Enter toggle ─── (slice-enter-toggle)
  | "settings.toggle.enterToSend"
  // slice msg-media — התווית אומרת את הסיכון, לא רק את הפיצ'ר
  | "settings.toggle.autoLoadRemoteImages"
  // ─── content-viewer ─── (slice content-viewer)
  | "contentViewer.title"
  | "contentViewer.expand"
  | "contentViewer.close"
  // ─── fs-file-proxy — file viewer (Commit 1) ───
  | "contentViewer.download"
  | "plan.file.view"
  // ─── TTS provider ─── (V4a-gemini-tts-pcm-playback)
  | "settings.ttsProvider.label"
  | "settings.ttsProvider.elevenlabs"
  | "settings.ttsProvider.gemini"
  // ─── TTS model ─── (tts-model-choice)
  | "settings.ttsModel.label"
  | "settings.ttsModel.eleven_v3"
  | "settings.ttsModel.eleven_v4"
  | "settings.ttsModel.eleven_v4_turbo"
  | "settings.ttsModel.gemini_3_1_flash_tts_preview"
  | "settings.ttsModel.gemini_3_8_flash_tts"
  | "settings.ttsModel.gemini_3_8_flash_lite_tts"
  // ─── session transport ─── (slice transport-polish C4)
  | "settings.sessionTransport.label"
  | "settings.sessionTransport.ws"
  | "settings.sessionTransport.http"
  // ─── image-attach tray ─── (slice-image-paste)
  | "attach.addImage"
  | "attach.remove"
  // ─── image-paste replay (§11) — placeholder for non-text ContentBlocks ───
  // chat.content.attachedFile: param-less (label raw from data, no interpolation needed)
  | "chat.content.attachedFile"
  | "chat.content.loadRemoteImage"
  | "chat.content.unsupported"
  // ─── recent-projects ─── (slice connect-recent-projects)
  | "connect.recent.title"
  | "connect.recent.empty"
  | "connect.recent.refresh"
  // ─── recent-projects controls ─── (slice recent-projects-controls)
  | "connect.recent.remove"
  | "connect.recent.collapse"
  | "connect.recent.expand"
  // ─── leave-running (slice leave-running-background) ───
  | "session.titleLabel" // slice session-title-manual: editable session title in options panel
  | "session.fieldsLabel" // slice session-memory: read-only agent fields in options panel
  | "session.fieldsEmpty"
  // ─── scope-policy-per-caller ───
  | "session.scopePolicy.title"
  | "session.scopePolicy.message"
  | "session.scopePolicy.update"
  | "session.scopePolicy.close"
  | "session.scopePolicy.option.inherit"
  | "session.scopePolicy.sourceLabel"
  | "session.scopePolicy.source.agent"
  | "session.scopePolicy.source.override"
  | "session.scopePolicy.source.env"
  | "session.scopePolicy.source.default"
  | "session.scopePolicy.loading"
  | "session.scopePolicy.saving"
  | "session.scopePolicy.error"
  | "session.scopePolicy.empty"
  | "session.scopePolicy.retry"
  | "session.scopePolicy.note"
  | "session.leaveRunning" // תווית כפתור "צא — השאר רץ" (חדש)
  | "session.closeSession" // title כפתור הכיבוי-המלא (Power) — מבדיל מ-leaveRunning
  | "session.leaveWarning.title"
  | "session.leaveWarning.body" // "הריצה תיעצר ברגע שתגיע בקשת-הרשאה..."
  | "session.leaveWarning.confirm"
  | "session.leaveWarning.cancel"
  | "session.leaveWarning.dontShowAgain"
  // ─── playbackControls ─── (slice B1-controls-ui)
  | "playbackControls.stopRun"
  | "playbackControls.stopRun.thinking"
  | "playbackControls.stopRun.responding"
  | "playbackControls.stopRun.callingTool"
  | "playbackControls.stopPlayback"
  | "playbackControls.pause"
  | "playbackControls.resume"
  | "playbackControls.prev"
  | "playbackControls.next"
  | "playbackControls.dock"
  | "playbackControls.interrupted"
  // ─── thinking-tokens ─── (slice FEAT-thinking-live)
  | "agentOptions.thinking.label" // תווית הפקד "חשיבה" / "Thinking"
  | "agentOptions.thinking.off" // ערך כבוי
  | "agentOptions.thinking.low" // ערך נמוך (4000)
  | "agentOptions.thinking.medium" // ערך בינוני (8000)
  | "agentOptions.thinking.high" // ערך גבוה (16000)
  // ─── gemini voice picker ─── (V4b-gemini-voice-picker)
  | "settings.geminiVoice.label"
  | "settings.liveVoice.label"
  | "settings.geminiVoice.desc.Zephyr"
  | "settings.geminiVoice.desc.Puck"
  | "settings.geminiVoice.desc.Charon"
  | "settings.geminiVoice.desc.Kore"
  | "settings.geminiVoice.desc.Fenrir"
  | "settings.geminiVoice.desc.Leda"
  | "settings.geminiVoice.desc.Orus"
  | "settings.geminiVoice.desc.Aoede"
  | "settings.geminiVoice.desc.Callirrhoe"
  | "settings.geminiVoice.desc.Autonoe"
  | "settings.geminiVoice.desc.Enceladus"
  | "settings.geminiVoice.desc.Iapetus"
  | "settings.geminiVoice.desc.Umbriel"
  | "settings.geminiVoice.desc.Algieba"
  | "settings.geminiVoice.desc.Despina"
  | "settings.geminiVoice.desc.Erinome"
  | "settings.geminiVoice.desc.Algenib"
  | "settings.geminiVoice.desc.Rasalgethi"
  | "settings.geminiVoice.desc.Laomedeia"
  | "settings.geminiVoice.desc.Achernar"
  | "settings.geminiVoice.desc.Alnilam"
  | "settings.geminiVoice.desc.Schedar"
  | "settings.geminiVoice.desc.Gacrux"
  | "settings.geminiVoice.desc.Pulcherrima"
  | "settings.geminiVoice.desc.Achird"
  | "settings.geminiVoice.desc.Zubenelgenubi"
  | "settings.geminiVoice.desc.Vindemiatrix"
  | "settings.geminiVoice.desc.Sadachbia"
  | "settings.geminiVoice.desc.Sadaltager"
  | "settings.geminiVoice.desc.Sulafat"
  // ─── tts-provider-availability ─── (slice tts-provider-availability)
  | "settings.ttsProvider.unavailable"
  | "settings.ttsProvider.fallbackNotice"
  | "settings.ttsProvider.allUnavailable"
  // ─── tts-status-ui ─── (slice tts-status-ui)
  | "settings.ttsStatus.title"
  | "settings.ttsStatus.loading"
  | "settings.ttsStatus.reason.quota"
  | "settings.ttsStatus.reason.noKey"
  | "settings.ttsStatus.reason.forbidden"
  | "settings.ttsStatus.reason.error"
  | "settings.ttsStatus.quota.label"
  | "settings.ttsStatus.quota.exhausted"
  | "settings.ttsStatus.quota.used"
  | "settings.ttsStatus.quota.limitLabel"
  | "settings.ttsStatus.quota.overage"
  | "settings.ttsStatus.usage.label"
  | "settings.ttsStatus.usage.elevenlabs"
  | "settings.ttsStatus.usage.gemini"
  | "settings.ttsStatus.usage.cache"
  | "settings.ttsStatus.usage.cost"
  | "settings.ttsStatus.usage.notAvailable"
  | "settings.ttsStatus.refresh"
  // ─── ui-session-polish ─── (slice ui-session-polish)
  | "session.copyId"
  | "modal.loading.session"
  // ─── app-title ─── (slice app-title-build-env)
  | "appTitle.settings"
  | "appTitle.sessions"
  // ─── slash commands ─── (slice-slash-commands)
  | "slash.commandsList"
  // ─── session budget meter ─── (slice session-budget-meter)
  | "sessionBudget.trigger"
  | "sessionBudget.title"
  | "sessionBudget.context.heading"
  | "sessionBudget.context.cost"
  | "sessionBudget.quota.heading"
  | "sessionBudget.quota.loading"
  | "sessionBudget.quota.unavailable"
  | "sessionBudget.quota.used"
  | "sessionBudget.quota.of"
  | "sessionBudget.quota.resetsIn"
  // ─── token usage persistence ─── (slice token-usage-persistence)
  | "sessionBudget.context.compactions"
  | "sessionBudget.context.sumHeld"
  | "settings.tokenUsage.title"
  | "settings.tokenUsage.loading"
  | "settings.tokenUsage.refresh"
  | "settings.tokenUsage.error"
  | "settings.tokenUsage.empty"
  | "settings.tokenUsage.compactions"
  | "settings.tokenUsage.sumHeld"
  // ─── plan ─── (slice plan-todo-list)
  | "plan.title"
  | "plan.status.pending"
  | "plan.status.in_progress"
  | "plan.status.completed"
  | "plan.openMarkdown"
  | "plan.file.label"
  // ─── projectPrompt ─── (slice project-system-prompt)
  | "projectPrompt.label"
  | "projectPrompt.placeholder"
  | "projectPrompt.hint"
  // ─── projectPrompt capability warning ─── (slice systemprompt-capability)
  | "projectPrompt.unsupported"
  // ─── panel resize handle ─── (slice connect-panel-resize)
  | "connect.panel.resizeHandle"
  // ─── machine-stats ─── (slice-be-machine-stats)
  | "connect.machine.memory"
  | "connect.machine.cpu"
  | "connect.machine.label"
  // ─── session delete ─── (slice session-delete)
  | "session.delete"
  | "session.deleteConfirm"
  // ─── permission ─── (slice-permission-ui-basic)
  | "permission.title"
  | "permission.allowOnce"
  | "permission.allowAlways"
  | "permission.reject"
  | "permission.pending"
  // ─── elicitation ─── (slice-elicitation-ui)
  | "elicitation.accept"
  | "elicitation.decline"
  | "elicitation.cancel"
  | "elicitation.required"
  // ─── auth guidance ─── (slice auth-guidance)
  | "authGuidance.heading"
  | "authGuidance.envVar.setLabel"
  | "authGuidance.envVar.linkLabel"
  // ─── reconnect takeover ─── (slice reconnect-ws-takeover)
  | "session.openedElsewhere"
  // ─── reconnect-ws-takeover Commit 3 ─── (טבעת-חיבור פר-סשן, ActiveProcessesPanel)
  | "connect.agents.connected"
  | "connect.agents.disconnected"
  // ─── gemini directing (קצב/טון) ─── (slice-gemini-tts-directing)
  | "settings.geminiPace.label"
  | "settings.geminiPace.verySlow"
  | "settings.geminiPace.slow"
  | "settings.geminiPace.normal"
  | "settings.geminiPace.fast"
  | "settings.geminiPace.veryFast"
  | "settings.geminiTone.label"
  | "settings.geminiTone.neutral"
  | "settings.geminiTone.calm"
  | "settings.geminiTone.energetic"
  | "settings.geminiTone.formal"
  | "settings.geminiTone.casual"
  // ─── ownership-truth (slice ownership-truth C5) ───
  | "session.heldByOtherTransport"
  // ─── liveness (slice liveness C4) ───
  | "session.reconnecting"
  | "session.cloudflareBlocked"
  | "session.turnStalled"
  | "session.cloudflareRefresh"
  | "session.gone"
  // ─── session-url (slice session-url C2) ───
  | "sessionUrl.resolving"
  | "sessionUrl.notFound.title"
  | "sessionUrl.notFound.body"
  | "sessionUrl.notFound.back"
  | "sessionUrl.takeover.title"
  | "sessionUrl.takeover.body"
  | "sessionUrl.takeover.confirm"
  | "sessionUrl.takeover.cancel"
  | "sessionUrl.busy.title"
  | "sessionUrl.busy.body"
  | "sessionUrl.busy.back"
  // ─── sidebar-resize ───
  | "sidebar.resizeHandle"
  // ─── cwd-path-combo ───
  | "connect.cwd.combo.toggle"
  | "connect.cwd.combo.sessionCount"
  | "connect.cwd.combo.searchPlaceholder"
  | "connect.cwd.combo.empty"
  | "connect.cwd.combo.loadError"
  // ─── tool output (tool-render-fidelity) ───
  | "chat.tool.output.exitCode"
  | "chat.tool.output.stderr"
  | "chat.tool.output.empty"
  // ─── notifications ─── (slice notify-local)
  | "notify.permission.title"
  | "notify.permission.body"
  | "notify.elicitation.title"
  | "notify.elicitation.body"
  | "notify.turnEnd.title"
  | "notify.turnEnd.body"
  | "settings.notifications.title"
  | "settings.toggle.notifications"
  | "settings.notifications.blocked"
  | "settings.notifications.quietHint"
  | "settings.notifications.retry"
  // ─── dictate ─── (slice dictate-to-input)
  | "dictate.start"
  | "dictate.stop"
  | "dictate.listening"
  | "dictate.error.permission"
  | "dictate.error.notFound"
  | "dictate.error.transcribe"
  | "dictate.error.generic"
  | "dictate.transcribing"
  | "dictate.requesting"
  // ─── pending-capture ─── (slice voice-pending-persistence)
  | "pendingCapture.retry"
  | "pendingCapture.dismiss"
  | "pendingCapture.restored"
  // ─── session-memo ─── (slice session-memo-pad)
  | "sessionMemo.title"
  | "sessionMemo.open"
  | "sessionMemo.minimize"
  | "sessionMemo.placeholder"
  | "settings.toggle.sessionMemo"
  // ─── usage ─── (slice usage-per-cli)
  | "usage.page.title"
  | "usage.page.loading"
  | "usage.page.refresh"
  | "usage.page.error"
  | "usage.page.empty"
  | "usage.page.link"
  | "usage.clis.cardTitle"
  | "usage.clis.noUsageReport"
  | "usage.clis.lastSeenPrefix"
  | "usage.clis.lastSeenSuffix"
  | "usage.clis.costMixed"
  | "usage.clis.col.cli"
  | "usage.clis.col.projects"
  | "usage.clis.col.sessions"
  | "usage.clis.col.turns"
  | "usage.clis.col.peakHeld"
  | "usage.clis.col.sumHeld"
  | "usage.clis.col.compactions"
  | "usage.clis.col.cost"
  | "usage.clis.col.activity"
  // ─── deep-link ─── (slice deep-link-new-session)
  | "deepLink.new.starting"
  | "deepLink.error.title"
  | "deepLink.error.unknownCli"
  | "deepLink.error.homeDir"
  | "deepLink.error.back"
  // ─── mic device ─── (slice mic-device-selection)
  | "settings.inputDevice.label"
  | "settings.inputDevice.default"
  | "settings.inputDevice.grantLabels"
  | "settings.inputDevice.missing"
  | "settings.inputDevice.single"
  | "settings.inputDevice.refresh"
  // ─── drive-message ─── (slice agent-message-envelope-ui)
  | "driveMessage.agent.label"
  | "driveMessage.envelope.partial"
  | "driveMessage.context.summary"
  | "driveMessage.showSource"
  | "driveMessage.system.alert"
  | "driveMessage.system.turnEndedSuffix"
  | "driveMessage.system.turnEndedError"
  | "driveMessage.system.stallSuspected"
  | "driveMessage.system.silentPrefix"
  | "driveMessage.system.silentSuffix"
  | "driveMessage.system.quoteSection"
  | "driveMessage.system.quoteTruncated"
  | "driveMessage.system.openChat"
  | "driveMessage.system.details"
  | "driveMessage.system.detail.eventKind"
  | "driveMessage.system.detail.subjectId"
  | "driveMessage.system.detail.at"
  | "driveMessage.system.detail.stopReason"
  | "driveMessage.system.detail.silentMs"
  | "driveMessage.system.detail.error"
  // ─── scope-prompt ─── (slice scope-prompt-detail)
  | "scopePrompt.title"
  | "scopePrompt.caller"
  | "scopePrompt.target"
  | "scopePrompt.action"
  | "scopePrompt.watched"
  | "scopePrompt.subscribeGrant"
  | "scopePrompt.messageGrant"
  | "scopePrompt.allowAlways"
  | "scopePrompt.verb.subscribe"
  | "scopePrompt.verb.detach"
  | "scopePrompt.verb.close"
  | "scopePrompt.verb.patch"
  | "scopePrompt.verb.reply"
  | "scopePrompt.verb.send"
  | "scopePrompt.verb.unknown"
  | "scopePrompt.expiresIn"
  | "scopePrompt.seconds"
  | "scopePrompt.expired"
  // ─── agent-voice ─── (slice codex-voice-poc — the agent's native Live)
  | "agentVoice.useNative"
  | "agentVoice.useNativeShort"
  | "agentVoice.defaultVoice"
  | "agentVoice.preview"
  | "agentVoice.stopPreview"
  | "agentVoice.previewFailed"
  | "voice.bubble.you"
  | "voice.bubble.voice"
  | "voice.handoff.label"
  | "voice.handoff.context"
  | "agentVoice.connecting"
  | "agentVoice.live"
  | "agentVoice.error"
  | "agentVoice.instructions"
  | "agentVoice.permissionSpeech"

/**
 * MessageValue — מחרוזת או פונקציה להודעות ממופרמטרות.
 * שלב 1: מחרוזות ליטרליות בלבד. אם נזדקק לפרמטרים בהמשך, נשנה ל:
 *   string | ((params: Record<string, string | number>) => string)
 */
export type MessageValue = string

export type Catalog = Record<MessageKey, MessageValue>
