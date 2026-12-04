# AGENTS.md — drive-coding

## Project

Voice-first hands-free interface for ACP-compatible CLI agents.
See the documentation map below. Start with `docs-for-llm/design-principles.md`.

## Where documentation lives — everything goes to `docs-for-llm/`, never to `docs/`

**Every brief, decision, walkthrough, plan and verification report is written to
`docs-for-llm/` and nowhere else.** Do not create a `docs/` directory in this repo.

`docs-for-llm/` is a **symlink to the dedicated shared documentation repo**.
All code worktrees use the same local documentation clone on `main`:

```
docs-for-llm  ->  <configured documentation clone>      (branch: main)
```

Two consequences that catch people out:

1. Writing there writes to *that* repo. It will **not** appear in `git status` here,
   and must be committed separately from the resolved documentation clone.
   Resolve it with `realpath docs-for-llm` before running Git. Do not create
   documentation branches or a separate documentation clone for each code slice.
2. `.gitignore` blocks both `/docs/` (line 38) and `/docs-for-llm` (line 41), so a stray
   `docs/` is silently ignored rather than committed — you will not get a warning. Both
   patterns are **root-anchored**, so a `packages/<pkg>/docs/` would not be swept up.

> **This repo has been public since 2026-08-16.** Anything that does reach a tracked
> file is published. `docs/` is reserved for future **human-facing** documentation
> (getting-started, architecture, configuration, troubleshooting) in the public repo.
> Until that exists, nothing goes into `docs/`.

## Long-term planning

`docs-for-llm/roadmap.md` is the **master long-term roadmap** — vision, work tracks, and
milestones — and the single source of truth above the specific roadmaps
(provider / voice / frontend). **Any non-immediate planning belongs there:** before
proposing or starting work that is not an immediate task, check it against
`docs-for-llm/roadmap.md`, and record new long-term plans inside it (or in a sub-roadmap it
links to).

## Stack

- TypeScript (ESM only, no CommonJS)
- Bun (Slice 1) + Node 22.5+ (Slice 2+)
- Hono (HTTP/WS)
- SvelteKit + adapter-static (frontend)
- ArkType (schemas), neverthrow (Result)
- Vitest (tests), Biome (lint+format)
- bun workspaces (**bun-only since 2026-07-19** — the old `pnpm` choice was forced by a
  vite plugin that didn't support bun at the time; that constraint has since lifted and
  the vite/sveltekit build is verified under bun. `pnpm-lock.yaml` removed.)

## Structure

- `packages/core/` — pure logic, no IO. Tests TDD.
- `packages/backend/` — Hono + adapters. Integration tests.
- `packages/frontend/` — SvelteKit drive-first PWA, clean 5-layer architecture
  (view-models / actions / engines / adapters / routes). Has its own `AGENTS.md`
  with five golden rules. Built fresh in 2026-05 as `frontend-v2/`, renamed to
  `frontend/` after the legacy code was deleted.

The legacy `packages/frontend/` (accumulated chaos, 989-line route) was deleted from
this `dev` branch on 2026-05-28. It still exists on the `main` branch for reference
and can be checked out there if needed.

The current slice roadmap is `docs-for-llm/frontend/slices.md`.

## Conventions

- Strict TS: `noUncheckedIndexedAccess`, `verbatimModuleSyntax`.
- Functional core / imperative shell — pure in core, IO in backend.
- `Result<T, E>` (neverthrow) for fallible ops in core; throw only in shell.
- ArkType for all schemas — runtime validation + type inference.
- No `any` — use `unknown` + ArkType to refine.
- No deep `null` — `T | undefined` or Option pattern.

### 🔴 A policy decision is not made until a linter enforces it

User decision, 2026-11-20: *every policy decision is recorded as a linter.* A rule that
lives only in prose — a size cap, an import boundary, a closed list of extension points,
"the FE does not report derived metadata" — is a wish. Text that forbids does not enforce.

⇒ **When a plan or brief states a policy, the same slice adds the check that fails on a
violation** (a script, a test, or a `size-budgets.json` entry), wired into a gate that
actually runs (`pre-commit`, `pre-push`, or the package test suite). Each check ships with
a **negative control** — a fixture that violates the rule and must turn the check red —
otherwise a green result may only mean "not checked" (see the next section, and
"green that means unchecked" below). Prior art: `acp-wire/src/browser-entry.test.ts`,
the import allowlist test of `session-host/session-switch.ts`, `lint-file-size.mjs`.

### 🔴 A fail-open path is not implemented until its silence is pinned

Fail-open is the right default for anything that must not block the user — hooks,
prompt injection, optional fetches. It is also the most dangerous shape we have:
**a broken fail-open path looks exactly like a healthy one that had nothing to do.**
Both are "exit 0, no output". Nothing goes red, so nothing gets looked at.

Three mechanisms were found dead on 2026-09-01, all the same shape: a scoped-write
escalation the child could answer itself, a watcher that never notified on the MCP
path, and a surface hook that reached one CLI out of three. None of them had a test,
and all three had been silently useless for days.

⇒ **Every fail-open path needs one of these before it counts as done:**

1. a test that asserts the silent branches (not just the happy one), or
2. a live probe whose result is written down with a date.

`packages/provider/hooks/cursor/inject-prompt.test.ts` is the reference shape:
five of its nine cases assert `exit 0 + empty stdout` — no agent id, backend down,
non-2xx, wrong content-type, empty body. The happy path was never the risk.

### 🔴 ‏ואדום-בבסיס אינו שלך — ‏חמישה שערים אדומים לפני שנגעת

‏**‏לפני שאתה מסיק ששברת משהו, ‏קרא את זה.** ‏נמדד על `edge @ 968c56ce`
‏ע"י שלושה סוכנים בלתי-תלויים, ‏ואומת שוב ב-11/10/2026:

| ‏השער | ‏מה הוא מחזיר על בסיס **‏נקי** |
|---|---|
| `bun run typecheck` | ‏🔴 ‏`rc=1` ‏— ‏**‏29 ‏שגיאות ב-10 ‏קבצים** |
| ‏סוויטת-הטסטים של ה-FE | ‏🔴 ‏**‏3 ‏סוויטות נופלות** (‏שורש: ‏`vi.mock` ‏של `tts-resolve` ‏מול `settings-persistence.ts` ‏⇒ ‏שרשרת-היבוא קורסת לפני שרץ טסט). ‏🛑 ‏**‏ובעץ טרי — ‏קודם `bunx svelte-kit sync`**, ‏ר' ‏מיד למטה |
| `npx tsc --build` | ‏`rc=0` ‏— ‏אבל ‏🛑 ‏**‏עיוור ל-`packages/frontend`**: ‏ה-`tsconfig.json` ‏בשורש מפנה ל-4 ‏חבילות בלי FE |
| `bunx biome check …/session-host-scope.ts` | ‏🔴 ‏`Found 2 errors` |
| `lint-file-size.mjs` ‏אחרי חילוץ **‏מוצלח** | ‏🔴 ‏`rc=1` ‏— ‏חסר `--update-baseline` |

‏🛑 **‏ו-"‏3 ‏סוויטות" ‏תקף רק בעץ מסונכרן.** ‏סקריפט-הטסט של ה-FE ‏הוא `vitest run` ‏**‏חשוף**
(`packages/frontend/package.json`), ‏ו-`.svelte-kit/` ‏**‏ב-gitignore** (`.gitignore:4`) ‏⇒ ‏בעץ
‏שנוצר ב-`git worktree add` ‏הוא **‏אינו קיים**. ‏⇒ ‏בעץ חדש, ‏לפני כל מדידת-בסיס:

```bash
bun install && bunx svelte-kit sync
```

‏⚠️ **‏מה נמדד ומה לא:** ‏שהסקריפט חשוף ושהתיקייה ב-gitignore — ‏**‏אומת**. ‏שבלי הצעד
‏**‏כל 190 ‏הקבצים נכשלים ב-collect** ‏— ‏נמדד ע"י אימות-בריף ‏(`scope-escalation-timeout`,
‏ממצא 5), ‏**‏ולא שוחזר עצמאית** ‏— ‏שלושת העצים הפעילים כבר מסונכרנים. ‏⇒ ‏מי שרואה
‏**‏את כל** ‏הסוויטות אדומות בעץ טרי: ‏זה הצעד החסר, ‏לא רגרסיה.

‏⇒ ‏**‏כל DoD ‏מול שער כזה הוא דלתא, ‏לא מוחלט.** ‏ושער-טיפוסים הוא **‏שתי
‏שכבות, ‏ושתיהן חובה**: ‏`npx tsc --build` ‏(`rc=0` ‏מוחלט) ‏**‏+**
‏`bun run typecheck:fe` ‏(‏סך ≤29 ‏*‏וגם*‏ ‏אפס בקבצים שנגעת — ‏ספירה לבדה אינה שער).

### 🛑 ‏וחמישה מנגנונים שמייצרים **‏"ירוק שמשמעותו לא-נבדק"**

| ‏המנגנון | ‏מה קורה |
|---|---|
| `cmd-a && cmd-b` | ‏`cmd-a` ‏נכשל ‏⇒ ‏**‏`cmd-b` ‏לא רץ** ‏והשער נעלם בשקט |
| `cmd \| tail` | ‏**‏הצינור בולע את ה-rc.** ‏נמדד: ‏`biome check <f>` ‏⇒ ‏`1`; ‏עם `\| tail -1` ‏⇒ ‏**‏`0`** |
| `tsc --build` ‏על FE | ‏אין פרויקט לבדוק ‏⇒ ‏ירוק חסר-משמעות |
| `lint:size` ‏בלי staging | ‏**‏אינרטי** ‏— ‏`rc=0` ‏ושקט. ‏`rc=2` ‏נגיש **‏רק** ‏כשקובץ-המקור ב-index (`:855`) |
| `vitest` ‏שלא עלה | ‏**‏`rc=1` ‏שמשמעותו "‏לא רץ"**, ‏לא "‏נכשל". ‏הסימן המבדיל: ‏שורת `Tests  N passed` ‏קיימת רק כשהריצה התרחשה |

‏🔑 ‏**‏ולכן, ‏בכל חילוץ:**

```bash
git add -- <קובצי-המקור> size-baseline.json   # 🛑 ‏שניהם באותו add, ‏נתיבים מפורשים
node scripts/lint-file-size.mjs               # ‏קרא את `fails`, ‏לא את ה-rc ‏כשלעצמו
node scripts/lint-file-size.mjs --update-baseline
node scripts/lint-file-size.mjs
```

‏⚠️ ‏`stale` ‏נבדק על `metric` ‏ו-must-shrink על `codeLines`. ‏ב-`.svelte`
‏ה-`metric` ‏הוא `scriptLines`, ‏ולכן **‏חילוץ markup ‏מחזיר `rc=0` ‏ישר** ‏ואין
‏`stale` ‏כלל. ‏**‏אל תקבע "‏צפוי rc=1" ‏— ‏קבע את התנאי.**

### ‏🔴 ‏ומה שאין לו שער בכלל: ‏**‏ערכי קטלוגי ה-i18n**

‏`lint:i18n` ‏בודק עברית **‏קשיחה בקוד** ‏ו**‏מחריג את `catalogs/`**
(`scripts/lint-no-hebrew-in-code.mjs:37`); ‏`typecheck` ‏בודק **‏מפתחות** ‏בלבד;
‏אין קובץ-טסט תחת `i18n/`. ‏⇒ ‏**‏כ-560 ‏ערכים בלי שום הגנה.**

‏נמצא בפועל 11/10: ‏`settings.inputDevice.label` ‏נכתב `מיקרофон` ‏עם
‏**‏U+043E ‏ו-U+0444 ‏קיריליים** ‏— ‏ומכיוון שקירילית היא LTR ‏בתוך מחרוזת RTL,
‏גם הכיווניות נשברה. ‏**‏מי שתפס: ‏המשתמש, ‏בעין, ‏על הפריוויו.**

🛑 **‏שרשרת-הגרסאות של משטח-הסוכן היא *‏חמישה*‏ ‏חפצים:** ‏front-matter ‏·
‏`DOCS_VERSION` ‏· ‏`index.json` ‏· ‏`llms.txt` ‏(‏שניהם ‏← ‏`bun run docs:index`) ‏·
‏ו-**‏`openapi.json`** ‏← ‏**‏`bun run docs:openapi`, ‏סקריפט נפרד.**

### 🔴 ‏ומה שמת כשסוכן נסגר — ‏cgroup, ‏לא זיכרון

‏**‏כל תהליך שמופעל מתוך תור של סוכן יושב ב-cgroup ‏של `dc-agent-<id>.service`.
‏כשה-unit ‏נעצר, ‏systemd ‏שולח SIGTERM ‏לכל הקבוצה.** ‏נמדד 11/10/2026:

```
systemd: dc-agent-….service: State 'final-sigterm' timed out. Killing.
```

‏⇒ ‏`vite build` ‏שרץ מתוך תור נהרג ב-**‏SIGTERM (143)**, ‏לא ב-OOM-kill (137),
‏**‏ובכל כמות זיכרון**. ‏אותה בנייה ב-tmux ‏הצליחה ב-67 ‏שניות כש-`available`
‏ירד עד **‏724MB**. ‏⚠️ ‏⛔ ‏ההסבר "‏נגמר הזיכרון" ‏נבדק ו**‏הופרך**.

‏ואותו מנגנון הפיל **‏ארבעה BE ‏של פריוויו** ‏כשהסוכנים שהקימו אותם נסגרו.
‏🔑 ‏ההבדל בין `404` ‏ל-`502` ‏הוא הראיה: ‏404 = ‏גם המנהרה מתה (‏רצה בתוך הסוכן);
‏502 = ‏המנהרה שרדה (‏הוקמה ב-`nohup`) ‏וה-BE ‏מת.

🛑 **‏ולכן: ‏בנייה · ‏BE ‏של פריוויו · ‏מנהרה · ‏סריקה ארוכה — ‏ב-tmux ‏או ב-`nohup`,
‏מחוץ ל-cgroup ‏של הסוכן.** ‏תנאי-קיום, ‏לא נוחות.

> **‏הגוף המלא** ‏— ‏כל המדידות, ‏הפקודות, ‏שש צורות ה-`gate-cannot-fail`
> ‏(‏14 ‏מתוך 14 ‏החוסמים בסבב ארבעת-הסלייסים היו מהמחלקה הזאת), ‏ומה שעדיין
> ‏**‏אינו מוסבר** ‏(‏`vite build` ‏נהרג ב-SIGTERM ‏ולא ב-OOM-kill) ‏—
> ‏`docs-for-llm/investigations/2026-10-11-gates-that-cannot-fail.md`.

## 🔴 `agent-session.svelte.ts` — ‏מהקובץ הזה **רק מסירים**

```json
// size-baseline.json — ‏עודכן אחרי סלייס agent-session-mechanical-split (28/09/2026)
"packages/frontend/src/lib/view-models/agent-session.svelte.ts":
  { "metric": 3445, "impurity": 78, "class": "scattered", "codeLines": 2124 }
// size-budgets.json — view-models budget: 400
```

**3,445 שורות מול תקציב 400 — פי 8.6**, עם `class: "scattered"` (‏הסיווג החמור
בסכימה). ‏הקובץ הבא אחריו ב-FE הוא 1,351 שורות.

‏הנתיב עד כאן: ‏**3,675 → 3,599 → 3,445**. ‏הירידה האחרונה (‏−154) ‏היא סלייס
`agent-session-mechanical-split`, ‏שהוציא 13 ‏גושים לתשעה מודולים
(`agent-session-{apply-config,bubble-append,capture-config,config-choice,delete,`
`drain-view-patches,quota-refresh,request-permission,session-end}.ts`).
‏🔑 **‏מה שהסלייס לימד:** ‏חילוץ מכני **‏אינו** ‏מוריד את מה שגודל-הגוש מבטיח.
‏319 ‏שורות-ברוטו עברו, ‏אבל ‏~165 ‏חזרו כשארית — ‏בלוקי `#…Deps()` (‏~110)
‏ועוטפים שנשארו במחלקה כדי לא לגעת בקריאות ובטסטים. ‏מי שמתכנן יעד-שורות
‏מסכימת גדלים ‏**‏יחטיא בפי-שניים**.

‏🟢 **אכיף היום**: `.githooks/pre-commit` מריץ `node scripts/lint-file-size.mjs`,
‏שהוא ratchet מונוטוני — ‏גדילה של קובץ-בסיס **מפילה את הקומיט**, ו-
‏`--update-baseline` *"refuses to raise any number"*.
‏⚠️ ‏**אין CI** — ‏`git commit --no-verify` עוקף. ‏האכיפה תלויה גם במשמעת.

### ‏🔴 ‏אכיפה: ‏`lint:size` ‏דורש **‏כיווץ**, ‏לא רק אי-גדילה

‏מאז 28/09 ‏הכלל אכיף אוטומטית. ‏קובץ ש-`metric > effectiveBudget` ‏**ונמצא
‏ב-staging של הקומיט** ‏חייב לרדת:

| סף | ערך |
|---|---|
| ‏ירידה ב**שורות-קוד** | ‏**≥15** |
| ‏(‏ירידה ב-`wc -l` ‏≥25) | ‏**‏fallback בלבד** — ‏לרשומת-baseline ישנה בלי `codeLines` |

### ‏🟢 ‏תוקן 29/09 — ‏**‏שינוי שאינו קוד אינו חוסם ואינו חייב מס**

‏עד 29/09 ‏הכלל נגזר מ-`wc -l`, ‏ולכן **‏תיקון הערה בקובץ חורג עלה 25 ‏שורות
‏חילוץ** — ‏וסוכן דילג על שיפור הערה במקום לשלם. ‏הכלל לימד את ההפך ממטרתו.

| ‏מה שונה | ‏כעת |
|---|---|
| ‏כלל הגדילה | ‏נשען על **`codeLines`**. ‏הערה / ‏JSDoc / ‏שורה ריקה — ‏חופשיים |
| ‏מס-החילוץ | ‏חל רק כש-`codeLines` ‏**‏השתנה**. ‏עריכת-הערה טהורה פטורה |
| ‏`metric` (`wc -l`) | ‏**‏מידע בלבד**, ‏לא בסיס-חסימה |

‏⚠️ **‏מגבלה מוצהרת של המדידה:** ‏ריפקטור ששומר `codeLines` ‏זהה נקרא
‏"‏לא-שינוי-קוד" ‏וחומק מהמס. ‏מקובל — ‏זיהוי מבוסס-diff ‏הוא מנגנון גדול
‏מהכלל עצמו. ‏`scripts/lint-file-size.test.mjs` ‏מקבע את שלושת המקרים, ‏והטסט
‏של הפטור נושא **‏שער-שפיות** ‏שמאמת שהכלל פעיל לפני שהוא בודק את הפטור.

### ‏🟢 ‏תוקן 30/09 — ‏הערת-תבנית ב-`.svelte`, ‏והמדידה שהיא שיברה

‏הפטור מ-29/09 ‏כיסה `//` ‏ו-`/* */` ‏בלבד. ‏`stripComments` ‏לא הכיר
‏`<!-- -->`, ‏ולכן **‏הערה בתבנית `.svelte` ‏נספרה כקוד** ‏וחייבה מס-חילוץ —
‏בדיוק ההפך מכוונת הכלל. ‏נוסף ענף html, ‏**‏מופעל לפי סיומת בלבד** ‏כדי
‏ש-`a < !--b` ‏ב-TS ‏לא ייגע.

‏🔴 **‏והתיקון חשף שהמספרים עצמם לא היו מדידה.** ‏הערות בעברית מכילות גרש
‏בודד (`ר'`). ‏בסטריפר הישן הוא **‏פתח מחרוזת** ‏ודה-סינכרן את זוגיות הגרשים
‏**‏לכל שאר הקובץ**; ‏שורות markup ‏אמיתיות נבלעו ונספרו כריקות.

| ‏קובץ | ‏baseline ‏ישן | ‏אמיתי |
|---|---|---|
| `ActiveProcessesPanel.svelte` | 229 | **‏663** |
| `TypeArea.svelte` | 277 | **‏439** |
| `routes/+page.svelte` | 145 | **‏307** |

‏**‏9 ‏מתוך 86 ‏קובצי `.svelte`** ‏הושפעו; ‏7 ‏קיבלו רה-בסיס כתיקון-מדידה
(`3907afc4`). ‏⇒ **‏כל מספר `codeLines` ‏של `.svelte` ‏שנרשם לפני 30/09 ‏חשוד**,
‏ואין להשוות אליו. ‏שלושה טסטים מקבעים את השלושה: ‏הערה אינה קוד · ‏גרש בהערה
‏אינו בולע markup · ‏`.ts` ‏אינו מושפע.

### ‏🛑 ‏מלכודת: ‏`size-baseline.json` ‏ורזולוציית-מיזוג

‏קובץ JSON ‏שכל ענף נוגע בו הוא **‏מגנט להתנגשויות**, ‏וההתנגשות **‏שקטה**:
‏ב-`f7d01bb2` ‏שני צדי המיזוג עדכנו את רשומת `agent-session.svelte.ts`, ‏והפתרון
‏בחר את המספר **‏הנמוך** (`codeLines` ‏2054 ‏מול 2055, ‏`metric` ‏3321 ‏מול 3330).

‏ה-baseline ‏תיאר גרסה שלא הייתה קיימת אחרי המיזוג, ‏ולכן **‏כל `git push`
‏ל-edge ‏נחסם על הפרש של שורה אחת** — ‏במשך ימים, ‏בלי שאיש יֵדע למה.
‏תוקן ב-`d297cc91`.

‏🔑 **‏איך מזהים:** ‏`code grew N → N+1` ‏על קובץ ש**‏לא נגעת בו**. ‏לפני שמניחים
‏"‏מישהו דחף עם `--no-verify`" — ‏`git log -- size-baseline.json` ‏ו-`git show`
‏על המיזוג האחרון. ‏נצרב: ‏הסקתי עקיפה מתסמין, ‏והאמת הייתה רזולוציה שגויה.

‏🔑 **‏למה שני מדדים:** ‏`countLines` ‏הוא `wc -l` — ‏סופר הערות ושורות ריקות.
‏בלי מדידת-קוד נפרדת, ‏מחיקת 25 ‏שורות הערה הייתה מספקת את הכלל **‏בלי לחלץ
‏דבר**. ‏`codeLines` ‏מחושב מ-`stripCommentsAndStrings`, ‏ונשמר ב-baseline.

‏**‏הכלל אינרטי כשאין staging** — ‏`bun run lint:size` ‏על עץ נקי, ‏ריצה ידנית
‏וסביבה בלי git אינם מושפעים.

### ‏ארבע שכבות — ‏רכה מוקדם, ‏קשה מאוחר

‏`lint:size` ‏מחזיר **‏שלושה** ‏קודים: ‏`0` ‏נקי · ‏`1` ‏חסימה · ‏`2` ‏must-shrink.
‏ההבחנה חיה **בסקריפט**, ‏לא ב-hook — ‏git ‏חוסם על כל קוד ≠ 0 ‏(‏נמדד), ‏ולכן
‏hook שמחזיר 2 ‏היה חוסם בדיוק כמו 1.

| שכבה | מה | חוסם? | שורד `--no-verify`? |
|---|---|---|---|
| ‏`bun run lint:size` | ‏`exit 2` | — | — |
| ‏`pre-commit` | ‏מתרגם 2→0 ‏ומדפיס | ❌ | ❌ |
| ‏**`post-commit`** | ‏מזכיר אחרי הקומיט | ❌ | ✅ |
| ‏`pre-push` | ‏חוסם — **‏must-shrink + ‏`tsc --build`** | ✅ | ❌ |
| ‏**`dod-check.sh check`** | ‏חוסם | ✅ | ✅ — **‏אינו hook** |

**‏למה `exit 2` ולא הודעה בלבד:** ‏סוכן בודק קוד-יציאה, ‏לא טקסט. ‏`exit 0`
‏פירושו "‏המשך" ‏והאזהרה נבלעת. ‏קוד ≠ 0 ‏נתפס גם בלי לקרוא.

**‏למה `post-commit`:** ‏`--no-verify` ‏מדלג על `pre-commit` ‏**‏כולו**, ‏כלומר מי
‏שעוקף חסימה מאבד גם את האזהרה. ‏`post-commit` **‏אינו מדולג** (‏נמדד 28/09),
‏ולכן התזכורת מגיעה גם אליו.

**‏למה הקומיט אינו היחידה הנכונה:** ‏ה-ratchet משווה מול baseline שמתעדכן אחרי
‏כל כיווץ. ‏סלייס שמחלץ בקומיט אחד ומוסיף גטרים בשני — ‏השני נכשל, ‏אף
‏שהסלייס בסך-הכול כיווץ. ‏לכן החסימה חיה ב-pre-push וב-dod-check, ‏שם היחידה
‏היא הענף/הסלייס.

‏עקיפה: ‏`--no-verify` ‏ב-commit וב-push. ‏⚠️ ‏אין CI. ‏**‏`dod-check` ‏הוא השער
‏היחיד שאינו ניתן לעקיפה בדגל** — ‏רק בכך שלא מריצים אותו, ‏וזה נראה בדוח.

### מס-החילוץ — ‏הכלל

**סלייס שנוגע בקובץ מחלץ ממנו חתיכה לוגית מאותו תחום שהוא עובד עליו.**
‏מי שנוגע בלוגיקת-איפוס מחלץ לוגיקת-איפוס; ‏מי שנוגע בפריימים מחלץ טיפול-פריימים.
‏החילוץ נעשה במקום שבו ממילא יש הקשר מלא — ‏וזה מה שהופך אותו לזול ולבטוח.

**מדד-הבחירה הוא צימוד, לא גודל:**

```bash
# כמה שדות פרטיים הבלוק נוגע בהם
sed -n '<start>,<end>p' <file> | grep -oE 'this\.#[a-zA-Z][a-zA-Z0-9_]*' | sort -u | wc -l
```

‏≤5 ⇒ ‏מועמד טוב. ‏20+ ⇒ ‏סלייס נפרד, לא מס-אגב.

‏`#cleanup` — ‏76 שורות, ‏**21** ‏שדות (‏לא לגעת אגב).

### מועמדים ידועים

‏🛑 **‏תוקן 28/09/2026 — ‏הגרסה הקודמת של הטבלה הכילה שלושה מספרים שגויים**,
‏שנמדדו בספירת-שורות בין כותרות במקום בהתאמת-סוגריים. ‏מי שתכנן לפיהם תכנן
‏על חילוץ שאינו קיים:

| ‏מה נכתב | ‏מה נמדד בפועל |
|---|---|
| ‏`#resetTurnTracking` — ‏106 שורות | ‏**7** (‏הטווח 501–607 ‏הוא ברובו הצהרות-שדה שאחריה) |
| ‏`constructor` — ‏263 שורות | ‏**26** |
| ‏`#cleanup` — ‏82 שורות | ‏**76** |

‏⚠️ ‏חתימות בקובץ הזה מכילות **‏טיפוסי-אובייקט מוטבעים**, ‏ולכן ספירת `{`/`}`
‏נאיבית נסגרת על ה-`},` ‏של הפרמטר ומחזירה גבול שגוי. ‏פרסר תקין חייב להתחיל
‏לספור רק כשעומק-הסוגריים-העגולים הוא 0.

| חתיכה | שורות | ‏שורות-קוד | צימוד (‏שדות פרטיים) |
|---|---|---|---|
| `#onSessionUpdate` | 272 | 213 | 15 |
| `#warmReconnect` | 140 | 99 | **24** |
| `switchSession` | 101 | 74 | 12 |
| `attach` | 87 | 70 | **21** |
| `#loadMockSession` | 78 | 62 | 7 |
| `#cleanup` | 76 | 46 | **21** |

‏ששתן = ‏**754 שורות**, ‏כ-22% ‏מהקובץ. ‏בקצב של אחת לסלייס זה נפרע בלי אף
‏סלייס-ריפקטור ייעודי.

‏🛑 **‏`#handleSubagentToolCallUpdate` ‏הוסר מהטבלה 28/09/2026 — ‏הוא כבר חולץ**
‏ל-`subagent-tool-nesting.ts`, ‏ומה שנשאר בקובץ הוא קריאה
(`agent-session.svelte.ts:3163`). ‏השורה הזאת הבטיחה חילוץ בן 50 ‏שורות שאינו קיים.

‏⚠️ **‏מה שסלייס `mechanical-split` ‏כבר לקח** (‏28/09) — ‏אין לתכנן עליהם שוב:
`#isValidChoice` · ‏`#appendUser{Image,Placeholder}` · ‏`#appendAgentPlaceholder` ·
`#drainViewPatches` · ‏`#doRefreshQuota` · ‏`#onRequestPermission` ·
`#applyConfigToClient` + ‏`applyConfigOption` · ‏`deleteSession` ·
`#captureSessionConfig` · ‏`onSessionEnd` + ‏`#endSessionScope`.

‏🔴 **‏ומה שנמדד כחסום:** ‏`#coldReconnect` (‏8 ‏שדות-גרעין), ‏`cancelTurn` (‏6)
‏ו-`#loadMockSession` (‏5+) ‏אינם ניתנים לחילוץ מכני — ‏אובייקט-`deps` ‏בגודל כזה
‏אינו חילוץ אלא העברת-המחלקה. ‏**‏כל שש החתיכות שנשארו בטבלה נוגעות ב-5+ ‏שדות-גרעין**
(‏נמדד: ‏`switchSession` ‏6, ‏`#cleanup` ‏~11, ‏והשאר יותר) — ‏כלומר הצעד הבא ששווה
‏משהו הוא **‏הכרעה ארכיטקטונית** (‏המרת `#` ‏ל-`private`, ‏שתפתח חילוץ אמיתי),
‏לא עוד סבב מכני.

‏"‏גרעין" = ‏22 ‏שדות פרטיים שש-‏6+ ‏חברים נוגעים בהם. ‏לשחזור:
`node /tmp/ms-block-ranges2.mjs` ‏אינו בריפו — ‏המדידה נעשתה בפרסר-AST חד-פעמי
‏(‏ר' ‏דוח `mechanical-split-avigail.md` ‏ב-`$BDS_REPORTS/drive-coding/`).

‏🔴 **‏גטר אינו שורה אחת.** ‏Biome ‏מרחיב כל גוף-פונקציה, ‏ולכן זוג get/set
‏עולה **‏6 שורות**. ‏מי שמחליף שדה בגטר-האצלה **‏מגדיל** ‏את הקובץ, ‏וה-ratchet
‏חוסם אותו כ-`fails` (‏exit 1), ‏לא כאזהרת must-shrink. ‏נמדד בסלייס
‏`session-scope-migration`: ‏9 ‏שדות ⇒ ‏+54 ‏שורות גטרים.

**הכרעת-משתמש 28/09:** *"בכל פעם שניגע שם, נוציא חתיכה לוגית בהתאם למה
שאנחנו מתעסקים איתו. ככה בסוף זה ייגמר."*

## Versioning — מספור גרסאות (טקס מיזוג)

> ה-bump קורה **בכל מיזוג ל-dev** (לא בכל commit) — חלק מטקס-המיזוג של מרדכי, אחרי calev GO + אישור משתמשת.

**מודל הגרסאות:**
- **`package.json` (root) = המספר הראשי** — הגרסה המוצגת ב-FE (`v{semver} ({git SHA})` בהגדרות). מקור-אמת יחיד לתצוגה.
- **`packages/release` = זהה ל-root תמיד** — זו החבילה המפורסמת ל-npm (`drive-coding`); מסונכרנת ל-root בכל bump.
- **`packages/{backend,core,frontend}` = גרסאות עצמאיות** — לכל אחת מונה משלה; עולה **רק כשהחבילה נגעה** במיזוג.

**בכל מיזוג, מרדכי מריץ** (אחרי ה-merge, לפני push):
```bash
# <level> לפי אופי ה-PR: patch (fix) · minor (feature) · major (breaking)
# [pkg...] = שמות החבילות תחת packages/ שנגעו במיזוג (backend/core/frontend)
node scripts/bump-version.mjs <level> [pkg...]
git commit -am "chore(release): vX.Y.Z"
git push origin dev
```
- ה-script מעלה את **root** ב-`<level>`, **מסנכרן `packages/release`** = root, **ומעלה כל `pkg` שנמסר** ב-`<level>`.
- רמת ה-bump: bug→`patch` · feature backward-compatible→`minor` · breaking (API/חוזה/התנהגות)→`major`.
- (`scripts/bump-version.mjs` נוצר ב-slice `cache-version`. עד שיוטמע — bump ידני באותו עיקרון.)

## Commands

```bash
bun install
bun run dev           # all packages
bun run test          # all tests
bun run typecheck     # tsc --build (core/backend/provider) + svelte-check (frontend)
bun run typecheck:fe  # frontend only — svelte-check
bun run lint          # Biome
bun run lint:i18n     # scripts/lint-no-hebrew-in-code.sh — blocks Hebrew in code
bun run format
bun run hooks:install # one-time: set core.hooksPath=.githooks (runs pre-commit lint)
```

> ⚠️ **The frontend is inside `typecheck` since 2026-08-31.** `tsconfig.json` at the root
> referenced only `core` and `backend`, so `tsc --build` never saw `packages/frontend` —
> it is checked by `svelte-check`, which nothing ran automatically. 63 type errors
> accumulated there unnoticed. `typecheck` now chains both; keep it that way.

### ‏🟢 ‏נוסף 29/09 — ‏`tsc --build` ‏הוא שער ב-`pre-push`

‏השורש references ‏היום **‏ארבעה**: ‏`core` ‏· ‏`backend` ‏· ‏`acp-wire` ‏· ‏**‏`provider`**.
‏האחרון נוסף בסלייס `typecheck-gate`, ‏וזה **‏לא** ‏שינוי-נוחות: ‏בלעדיו קבצי-הטסט
‏של `provider` ‏**‏אינם עוברים בדיקת-טיפוסים כלל**. ‏נמדד בבקרה — ‏שגיאה שהוזרקה
‏ל-`client.create-elicitation.test.ts` ‏נתפסה **‏עם** ‏ה-reference, ‏והחזירה `0` ‏שגיאות
‏**‏בלעדיו**, ‏על אותו קובץ שבור בדיוק.

‏🔴 **‏למה `tsc --build` ‏ולבדו.** ‏השער נולד מ-`bugs/archive/73` (‏elicitation ‏מת
‏שבוע בעוד `tsc` ‏מדפיס שתי שגיאות שאיש לא הריץ). ‏החצי השני של `bun run typecheck`
‏הוא `svelte-check` — ‏**‏36ש' ‏מול 12ש'**, ‏והוא בודק **‏רק את ה-FE**. ‏הבאג ישב
‏ב-`packages/provider`, ‏כלומר `svelte-check` ‏לא היה נוגע בו גם אילו רץ:
‏שלושה רבעים מהעלות עבור אפס כיסוי על הכשל שקרה בפועל. ‏`svelte-check` ‏נשאר ידני.

‏⚠️ ‏`pre-commit` ‏**‏לא** ‏השתנה — ‏קומיטים תכופים מ-push, ‏והנזק (‏קוד שבור שיוצא
‏החוצה) ‏מתגלה ב-push. ‏עקיפה: ‏`git push --no-verify`, ‏ואין CI.

> **Per-package commands** stay PM-agnostic via `node scripts/pm.mjs run-filter <pkg> <script>`
> (it detects bun from the user-agent), or directly as `bun run --filter <pkg> <script>`.
> The docs were swept to bun on 2026-08-16 — the only remaining `pnpm` mentions are in
> `scripts/pm.mjs` + its tests (where pnpm is one of four supported PMs) and in
> `package.json`'s `pnpm.overrides` key, which **bun does read** (it lands in `bun.lock`).

## Running & serving locally

⚠️ **HTTPS is mandatory** — the FE uses secure-context-only Web APIs
(`getUserMedia`, `AudioWorklet`). It works on `http://localhost` but NOT over plain
`http://` from any external host — use an HTTPS tunnel.

For the full build/serve flow (dev vs. production-like single-origin via
`FE_STATIC_DIR`), HTTPS tunneling, and Windows blockers/workarounds (onecli/bun,
opencode → use CLI=claude), see `docs-for-llm/running-locally.md`.

### Preview rules — showing the user a build to verify

> **Preview is a hard pre-merge gate.** מרדכי **never** merges anything before the
> **user has seen and OK'd a live preview** with their own eyes. calev GO (especially
> a static-only GO) is **not** a substitute — a green report never replaces the user
> looking at a running build. Every merge is preceded by: build → serve → user views →
> user approves → merge.

When an agent (calev runtime-gate, or any "look at this and confirm" moment) serves
the FE for the **user** to inspect, follow these rules:

1. **Preview = a production build, never HMR.** Do **not** hand the user the Vite dev
   server (`bun run dev` / HMR) as a "preview". Build first
   (`bun run --filter @drive-coding/frontend build`) and serve the built output
   (production-like single-origin via `FE_STATIC_DIR`, per `docs-for-llm/running-locally.md`).
   HMR is for the executor's own inner loop — it is **not** what we show the user.

2. **Where the agent runs decides the URL:**
   - **Agent runs on the user's own machine** → a `localhost` preview URL is enough
     (secure-context Web APIs work over `http://localhost`).
   - **Agent runs on a remote host** (e.g. the `cli-agents` box / `ufw`) → `localhost`
     is unreachable for the user, and plain `http://` breaks the secure-context APIs
     (`getUserMedia`, `AudioWorklet`). You **must** expose an **HTTPS tunnel** and give
     the user the tunnel URL. Use the **pico + `tuns`** HTTPS tunnel (see
     `docs-for-llm/running-locally.md` for the exact command). Never ask the user to open a
     plain-`http://` external address.

3. **Hand over a URL the user can actually open over HTTPS** — that is the deliverable
   of a preview, not a "it builds" report.

4. **Close the preview the moment the user approves.** The preview exists for the
   approval moment; once the user says "merge", nothing consumes it. Kill the BE and
   the tunnel (only PIDs you launched — other agents run here too). Closing it is part
   of the merge ritual, not an afterthought: an open preview holds a port, a tunnel,
   and **a worktree that cannot be removed while it lives** — which is the usual reason
   post-merge cleanup "didn't work". Merge is not done until preview + worktree +
   branch are all closed (method: `brief-driven-slices` → `workflow.md`
   §ניקוי-אחרי-מיזוג).

   > Measured 2026-08-31: worktrees had piled to **95**, about **50 of them merged and
   > clean** — leftovers. A one-off sweep took it back to 51. Use
   > `bun run worktrees:prune` (it refuses to remove a worktree with a live process
   > inside — `git worktree remove` does **not** check that).

> **TODO (after `ui-session-polish` is merged):** make the preview target
> **environment-variable driven** (localhost vs. tunnel, and the tunnel URL) so the
> serve flow is config-driven instead of decided ad-hoc per run. Tracked as a
> follow-up; document the env var here once implemented.

## Git hooks

After clone, run `bun run hooks:install` once. It sets `core.hooksPath=.githooks/`
so `.githooks/pre-commit` runs the i18n lint before every commit. To skip a
specific commit (rare): `git commit --no-verify`.

### Agent docs freshness (`pre-push`)

When the size ratchet passes (`lint-file-size.mjs` exit 0), `pre-push` also runs
`node scripts/lint-docs-fresh.mjs`. It compares the **push range** (stdin from
git, or `merge-base` with upstream, or unpushed commits on the branch) against
agent-docs surfaces: HTTP route registration, MCP tools, `_drive/*` extensions
(`extMethods` in `packages/provider/src/extensions/schema.ts` → a doc's `ext_methods:`),
render contract, new FE pages, config keys, `DOCS_VERSION` vs edited `docs/agents/*.md`,
and `99-known-issues.md` vs the private bug register.

**Before a release, run it over the whole release range** — a push only checks its own
commits, so a gap that built up across many pushes stays green push by push. Measured
2026-11-18: three MCP tools had been undocumented for two months, invisible to every push.

```bash
node scripts/lint-docs-fresh.mjs --range origin/dev..HEAD < /dev/null   # needs docs-for-llm/
```

The gate is **fail-open**: missing `docs-for-llm/`, a non-git tree, or an
unresolvable range exits 0 with no output. Any internal error also exits 0.

**Convention (not enforced):** when you edit an agent doc, bump `docs_version` on
that doc and raise `DOCS_VERSION` in `packages/core/src/docs/index.ts` in the
same push range. The linter only requires that *some* doc change in the range
pairs with a semver increase of `DOCS_VERSION`; it does not require the edited
file’s `docs_version` to match HEAD, only `<= DOCS_VERSION`.

There is **no CI**; hooks can be skipped with `git push --no-verify`.

## Worktrees

All worktrees live under **`<repo-root>/.worktrees/<name>/`** — a *sibling* of the
long-lived trees (`main/`, `dev/`, `edge/`), never a child of one. Branch names use the
`slice/` prefix; the worktree **directory omits it** (a slash would nest a subdir).
Create one with:

```bash
ROOT="$(git rev-parse --git-common-dir)/.."   # repo root, from any worktree
git worktree add "$ROOT/.worktrees/<name>" -b slice/<name> dev   # branch: slice/<name> | dir: .worktrees/<name>
```

🛑 **Anchor the path — never write a bare `.worktrees/`.** It resolves against your
cwd, so the same line run from inside `edge/` silently creates `edge/.worktrees/`
instead, and nothing warns you. Measured 2026-09-30: **34** worktrees in the right
place against **22** scattered — 16 under `edge/.worktrees/`, 6 under
`dev/.worktrees/`. Verified the same day: `git worktree add` **normalizes** the `..`
in `$ROOT`, so the registered path has no `.bare/..` in it. `git rev-parse` must run
from inside the repo — pass `-C <any-worktree>` from a script that may not be.

Cleanup after merge (worktrees pile up otherwise — we hit 34 at once):

```bash
bun run worktrees:prune                                    # dry-run vs. dev
bun run worktrees:prune -- --base integration/release-next # dry-run vs. an integration branch
bun run worktrees:prune -- --apply --delete-branches       # perform
```

**It is a dry-run unless you pass `--apply`.** It removes only worktrees that pass
all three checks: the ref is contained in a `--base`, the tree is clean, and **no
live process has its cwd inside** — that last one is the reason the script exists,
because `git worktree remove` does not check it. Removing a worktree out from under
a running BE takes its `FE_STATIC_DIR` with it. `--keep <name>` spares one by name.

On Windows there is no `/proc`, so the process check cannot run: `--apply` refuses
unless you also pass `--no-process-check`.

By hand, if you must: `git worktree remove "$ROOT/.worktrees/<name>"`,
`git branch -d slice/<name>`, `git worktree prune`.

Don't pollute the repo root with worktree directories. The long-lived trees there
(`main/`, `dev/`, `edge/`, plus the bare `.bare/`) are the exception, not the rule.
Any new branch for a slice / bugfix / experiment goes under `$ROOT/.worktrees/`.

After `cd "$ROOT/.worktrees/<name>"`, run `bun install && bun run hooks:install`.

## Ports

- **Backend**: defaults to `4000`. Override with `PORT=<n>` env var.
- **Frontend (Vite dev)**: OS-assigned (no fixed port). Vite prints the chosen
  port at startup. The proxy to `/api`, `/proxy`, `/ws` defaults to BE on 4000,
  override with `BE_PORT=<n>` env var passed to Vite.

### Session-host ownership TTL

- **`HTTP_OWNER_TTL_MS`** — how long an HTTP owner may go without a liveness
  signal (`POST /api/agents/:id/presence` → `touchOwner`) before the backend
  **releases ownership**. Default: `configDefault("httpOwnerTtlMs")` in
  `CONFIG_SPECS` (10 min). Expiry releases ownership
  and severs abandoned SSE streams — it does **not** destroy the session host,
  kill the agent, or reset `version`; the next connection is a continuation.
  Set it low (e.g. `HTTP_OWNER_TTL_MS=5000`) to exercise the path without a
  10-minute wait. The sweep interval itself is fixed at 30s.

### Config hot reload

- `packages/backend/src/config/runtime-config.ts` re-resolves `config.jsonc` +
  `secrets.json` while the process is live and applies only the keys in
  `HOT_KEYS`. Triggers: the file watcher, and `POST /api/reload-config`. Both go
  through `onConfigChange` — **do not add a second emitter**.
- 🔴 **Why the env snapshot exists.** The bin writes `envPatch` into
  `process.env` at boot. Precedence is `file < env < flag`, so calling
  `loadConfig({ env: process.env })` again rebuilds the env layer from those
  written-back values and the env layer beats the freshly edited file — a reload
  that silently does nothing. `captureConfigInputs` snapshots `process.env`
  *before* that write. There is a test pinning the broken behaviour.
- 🛑 **`applyReloadEffects` must never call `invalidateCache()`.**
  `invalidateCache` is what *emits* the config-change event, and the effects run
  from that event's listener — calling it there recurses forever.
- Adding a key to `HOT_KEYS` requires tracing it to a call site that re-reads it
  per request / per spawn / per session. A key captured in a module-level
  `const` or a closure will look reloadable and change nothing.
- A key that vanishes from the file is reverted to its boot-time environment
  value (or unset). Without that, deleting a leaked secret would leave it live
  until a restart — there is a regression test for exactly this.
- `HOT_KEYS` may only contain keys that some spec table can actually emit. A key
  read per use but absent from `CONFIG_SPECS`/`SECRET_SPECS` (e.g. `OPENCODE_ARGS`,
  `LOG_WIRE`) can never appear in an envPatch, so listing it is dead code that
  reads as a promise.
- The watcher only covers the directory containing `cli-specs.jsonc`. With
  `--config`/`--secrets` elsewhere, `POST /api/reload-config` is the only trigger.
- Tests that call `loadConfig` must pass `secrets` explicitly. Otherwise it
  falls back to the real `<stateDir>/secrets.json` and the machine's actual API
  keys leak into assertions.

### Running parallel worktrees

To run multiple BE+FE pairs simultaneously (e.g. two executor agents in two
worktrees), each pair gets its own port number. Convention: BE port 4000 for
the first worktree, 4001 for the second, etc.

```bash
# Worktree A — BE on 4000, FE Vite proxies → 4000 (default)
cd .worktrees/slice-X
PORT=4000 bun packages/backend/src/bin/drive-coding.ts --env-file ~/Projects/drive-coding/.env
bun run --filter @drive-coding/frontend dev
# (no env var needed — FE defaults to BE_PORT=4000)

# Worktree B — BE on 4001, FE Vite proxies → 4001
cd .worktrees/slice-Y
PORT=4001 bun packages/backend/src/bin/drive-coding.ts --env-file ~/Projects/drive-coding/.env
BE_PORT=4001 bun run --filter @drive-coding/frontend dev
```

Each worktree's FE will get a different OS-assigned Vite port — no conflict
on the FE side. Tunnels (if used) point at each FE's specific Vite port.

## Agent scopes — a guard rail, not a lock

Spawned agents carry a signed `DC_TOKEN` (env) / `X-Drive-Coding-Scope` (MCP header), and
write calls — `DELETE`/`PATCH /api/agents/:id`, `/reply`, `/rpc`, and the MCP `session_close`
/ `session_send` tools — are limited to the caller's own subtree. Anything outside it raises
a permission prompt on the caller's session. Entry point: `authorizeWrite()` in
`packages/backend/src/agent-scope.ts`.

> ⚠️ **This is not a security boundary, and it is not meant to become one.** A spawned agent
> runs as the same OS user as the backend, inherits its whole environment (`spawn-core.ts`
> builds the child env as `{ ...process.env }`, so `DC_MASTER_KEY` and `DC_SCOPE_SECRET` are
> readable by any child), can call the HTTP API with no header at all — `authorizeWrite()`
> returns `"allow"` when there is no token — and can edit the guard itself. The backend has
> no authentication of any kind.

What it *is* for: a confused agent pursuing an unrelated task should not close, prompt or
reconfigure a **stranger's** session by accident. That is the whole goal, and it is worth
having on its own.

**If you are reviewing this code: the bypasses above are known and accepted. Do not report
them as findings.** A real boundary needs a separate uid or container per agent, a secret
that never enters the child env, and an authenticated FE — a project, not a patch. Grep
`NOT_A_SECURITY_BOUNDARY` for the canonical statement in code.

## Backend needs API credentials — OneCLI is **one** way, not the only way

> ⛔ **Corrected 2026-08-26.** This section used to say *"Backend MUST run through
> OneCLI"* and *"do NOT start the BE with a plain `bun` command"*. **That is wrong,
> and it cost real time**: an agent went hunting for `onecli` — which **is not
> installed on this machine** — instead of using the mechanism that actually works.

The proxies at `/proxy/elevenlabs/*` and `/proxy/google/*` need
`ELEVENLABS_API_KEY` and `GEMINI_API_KEY` **in the environment**. *How* they get
there is open — the BE only ever reads `process.env`.

```bash
# ✅ env file — what the live deployment actually does
bun packages/backend/src/bin/drive-coding.ts --env-file ~/Projects/drive-coding/.env

# ✅ config file — voice.elevenLabsKey / voice.geminiKey in config.jsonc.
#    load-config maps them to ENV via buildEnvPatch, so child CLIs inherit them too.
bun packages/backend/src/bin/drive-coding.ts --config ~/.config/drive-coding/config.jsonc

# ✅ plain environment variables
ELEVENLABS_API_KEY=… GEMINI_API_KEY=… bun packages/backend/src/bin/drive-coding.ts

# ✅ OneCLI — still valid **on a machine where it is installed**
onecli run --agent voice-acp -- bun --watch src/server.ts
```

**Precedence** (`packages/backend/src/config/load-config.ts`):
config file < `process.env` < CLI flags. `--env-file` is applied first and is
**non-overriding** — a real env var beats it.

**On this machine (srv1812097)**: both deployments run under systemd
(`drive-coding-{main,dev}.service`) and use **`--env-file`**. `onecli` is absent.

**`PUBLIC_BASE_URL`** — the backend's public origin (`https://host`, no path). Set via
env, `--public-base-url`, or `publicBaseUrl` in `config.jsonc`. It is **automatically
unioned into effective CORS** even when omitted from `CORS_ORIGINS`, and drives the chat
URL that `session_open` returns. It is **not** `DRIVE_CODING_BASE` / `DC_BASE` — child
CLI processes still receive loopback for those.

### Running BE with CORS for deployed CF Pages FE

When connecting the deployed `https://drive-coding.pages.dev` FE to a local BE,
include the Pages origin in `CORS_ORIGINS`:

```bash
# Local BE serving both local and CF Pages FE (consistent with deploy/systemd/drive-coding-main.service)
CORS_ORIGINS="https://drive-coding.pages.dev,http://localhost:4000" \
  PORT=4000 bun packages/backend/src/bin/drive-coding.ts --env-file ~/Projects/drive-coding/.env
```

See `docs-for-llm/deploy-cf-pages.md` for full deploy instructions and known limitations
(mixed-content + Private Network Access).

Whichever mechanism you use, the BE needs the same two keys — `ELEVENLABS_API_KEY`
for `api.elevenlabs.io` and `GEMINI_API_KEY` for `generativelanguage.googleapis.com`.
Anthropic credentials are **deliberately not** injected (see
`~/.config/opencode/learnings.md` 2026-05-14, Anthropic balance drain).
Where OneCLI *is* installed, the `voice-acp` agent supplies those two as
`xi-api-key` / `x-goog-api-key`.

How to tell the BE is missing its keys: the FE shows `TTS failed: 401`
and the BE log shows `proxy upstream non-2xx` warnings (since the
observability commit `a76e7c1`).

## Wire tracing & recording (debug)

Two passive taps on the ACP pipe (`packages/backend/src/acp/connection-registry.ts`), both
**off by default**, neither alters the stream (each runs *after* the send/write).
Both live in `connection-registry` (`onFrame`) — **always-active for the full child lifetime**, surviving
FE disconnect/reconnect cycles (unlike the previous `ws-agent` location).
`bridge-manager.ts` was removed; `server.ts` notes the registry replaced that singleton.

- **`LOG_WIRE=acp`** — live wire summary to the BE stdout via pino (slice-wire-observability-bridge).
  Namespace: `backend.acp.wire.*` (CLI↔BE layer).
  `debug` → `{dir,type,id}`; `trace` → full decoded frame. Best for watching traffic
  inline with the rest of the BE log timeline.
- **`WIRE_RECORD=1`** — records **every raw frame** to
  `~/.config/drive-coding/wire-recordings/<agentId>-<ts>.jsonl` — one `{ts,dir,raw}` line
  per frame, a clean file per child lifetime (not per WS connection — slice wire-observability-bridge).
  Best for offline analysis of anomalies (empty chunks, duplicate ids) with `jq`. Works live too:
  `tail -f ~/.config/drive-coding/wire-recordings/*.jsonl | jq` — after daily compression,
  almost every `.jsonl` left in the directory is the live recording or a fresh one since
  the timer last ran, so this tail is more precise than before, not less.

### Compression (daily maintenance)

A daily timer at **05:15** runs `compress-wire-recordings.mjs --apply`: every **released**
`.jsonl` is compressed to `.jsonl.zst` (~25× smaller), released zero-byte files are deleted,
and **no retention caps** are enabled by default. The **live** recording stays an uncompressed
`.jsonl` — `tail -f` above keeps working unchanged.

An open file is **never** compressed: `zstd --rm` on a file still held by a process loses
frames silently **and frees no space** (the fd keeps the inode). Detection uses `/proc/*/fd`,
**not mtime** — the recorder is "always-active for the full child lifetime", so a file can
sit open for days with no writes and mtime would mislead exactly on the large ones.

For **historical** analysis across both compressed and live files:

```bash
# live tail — after compression, almost every .jsonl left is live or fresh since the timer
tail -f ~/.config/drive-coding/wire-recordings/*.jsonl | jq
# full history — -f passes through uncompressed files too. e.g. every thought-chunk text
# (we found claude sends them ALL empty — an upstream ACP-adapter issue, BE is transparent):
zstdcat -f ~/.config/drive-coding/wire-recordings/*.jsonl* \
  | jq -r 'select(.raw|fromjson|.params.update.sessionUpdate=="agent_thought_chunk") | (.raw|fromjson|.params.update.content.text)'
# fast grep on mixed archive
zstdgrep -h '"sessionUpdate":"agent_thought_chunk"' ~/.config/drive-coding/wire-recordings/*.jsonl*
```

The timer is **not installed automatically**. To install:

```bash
cp deploy/systemd/wire-rec-compress.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now wire-rec-compress.timer
```

Manual run (dry-run by default; `-- --apply` to perform):

```bash
bun run wire-rec:compress          # dry-run
bun run wire-rec:compress -- --apply
```

```bash
# record a session — Windows: bun direct (onecli can't spawn bun; TTS proxy unneeded here)
cd packages/backend
WIRE_RECORD=1 PORT=4000 bun src/server.ts
```

The recordings live outside the repo, so they never enter git.

## What NOT to do

- No secrets in code (`.env` is gitignored)
- No CommonJS (`require`, `module.exports`)
- No adapters in `core/` — they live in `backend/adapters/`
- No browser globals in `core/`

## Documentation map — which doc answers which question

This file is a **map**. It tells you *which* doc to open; the docs themselves hold
the detail. Open the right one before writing code.

| If you need… | Open | Status |
|--------------|------|--------|
Paths below starting with `docs-for-llm/` live in the **dedicated private documentation repo** (see the
section at the top) — they are not files in this repo, and are unreachable from a
public clone. Paths under `packages/` are real files here.

| If you need… | Open | Status |
|--------------|------|--------|
| **Code design rules** — layers, what an "engine" is, when to use `$effect` vs a method, state-machine pattern, primary-vs-derived VMs | `docs-for-llm/design-principles.md` §1-5 | **canonical** |
| **The 50 architectural decisions (D1-D50)** | `docs-for-llm/design-principles.md` §6 | **canonical** |
| **Config defaults** — product default of a `CONFIG_SPECS` key lives only there | `docs-for-llm/design-principles.md` §7 · `.cursor/rules/config-defaults.mdc` | **canonical** |
| **FE five golden rules** (the short, injected version) | `packages/frontend/AGENTS.md` | canonical (design-principles expands it) |
| **UX spec** — drive-first, colors, mic states, bubbles, car mode | `docs-for-llm/frontend-spec.md` | canonical |
| **FE↔BE protocol, schemas, ports** | `docs-for-llm/vnext-spec.md` | canonical (§8.5 slices is OBSOLETE) |
| **The current slice roadmap** | `docs-for-llm/frontend/slices.md` | **source of truth** for slice order |
| **Additive design** for shared files (parallel agent work) | `docs-for-llm/conventions/parallel-safe-code.md` | canonical — read BEFORE touching `context.ts`, `+layout.svelte`, `i18n/keys.ts`, `chat/+page.svelte` |
| **Per-slice rationale** (why the code looks the way it does) | `docs-for-llm/decisions/voice-acp.md` | living log (written by מרדכי) |
| **How to write a slice plan** (handoff to executor) | `docs-for-llm/plans/README.md` | canonical |
| **Planning history** — *how* we reached D1-D50, mental model, competitor/library research | `docs-for-llm/vnext-planning.md`, `docs-for-llm/vnext-research.md` | **historical** (not maintained) |
| **What drive-coding offers an agent at runtime** — connect, session lifecycle, what the chat UI renders from your output | `docs/agents/` — **run `bun run docs:list` first** | public, agent-facing |

> **Reading order for a new code task:** `design-principles.md` (rules) →
> `frontend/AGENTS.md` (FE golden rules) → the relevant spec (`frontend-spec.md` §X)
> → `parallel-safe-code.md` if you touch a shared file.

### Agent-facing docs (`docs/agents/`) — how to find them

**Work that touches the runtime surface an agent talks to: run `bun run docs:list`,
then read only the documents whose `read_when` matches your task.** The command prints
every document's path, `summary` and `read_when`; it reports `[missing front matter]`
rather than skipping a malformed file. `bun run lint:docs` is the gate over that
directory and runs in `pre-commit`.

These are **public** docs written for coding agents, not for maintainers — the private
planning notes stay in `docs-for-llm/`.

> **Three routing channels — all live.** An agent working *inside this repo* reads
> `docs/agents/` on disk (`bun run docs:list`). A **spawned child** without the repo
> should use **`docs_get`** (MCP tool), **`drive-coding://docs/<id>`** resources, or
> **`GET /api/docs`** / **`GET /api/docs/:id`** on the backend. Parent injection still
> delivers the same pointers via `prompts/surface/*` (CLI hook / `GET /api/agent-prompt` /
> `session_surface` MCP).

## עבודה עם מרדכי (planner)

If you hit any of these — **stop and ask מרדכי via the parent task**:
- Architectural decision not covered by D1-D50 (`design-principles.md §6`)
- Spec ambiguity that affects > 50 lines of code
- A library/tool failing in a way that suggests our stack choice was wrong
- A test infrastructure gap

Otherwise: decide reasonably, document in commit message, continue.
