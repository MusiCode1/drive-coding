/** Add native file viewer links to sanitized Markdown. */
import {
  buildFileViewHref,
  fileLinkOrigins,
  localFileUri,
  readLocalFileFromProxyHref,
} from "$lib/util/file-view-url"
import type { Action } from "svelte/action"
import { findFilePathMatches, resolveFileUri } from "$lib/util/file-path-links"

export type FileLinkParams = {
  /** נגזר משינוי הטקסט — מפעיל enhance מחדש אחרי החלפת {@html} */
  text: string
  /** ה-cwd של הסשן, לפתרון נתיבים יחסיים. null → יחסיים לא מלונקקים */
  cwd: string | null
  /** aria-label/title לכפתור */
  label: string
  /**
   * 🔴 true → רק נתיבים **אבסולוטיים** (`/abs/x.md`, `file:///…`) מלונקקים;
   * יחסיים מדולגים גם כש-`cwd` קיים. זה המצב בבועת-**הסוכן**: שם נתיב יחסי
   * הוא מקור ה-false-positives, והדלקתו ממתינה ל-`fs-stat` (אימות-קיום).
   * ברירת-מחדל false = התנהגות בועת-המשתמש (יחסי נפתר מול ה-cwd).
   */
  absoluteOnly?: boolean
  /** Default true. false → action does not linkify at all. */
  enabled?: boolean
}

/** צמתים שבתוכם לא מלנקקים: בלוק-קוד וקישור קיים. inline <code> כן — שם נתיבים באמת נכתבים. */
function isSkipped(node: Node): boolean {
  let el = node.parentElement
  while (el !== null) {
    if (
      el.tagName === "PRE" ||
      el.tagName === "A" ||
      el.dataset["fileLink"] !== undefined ||
      el.dataset["remoteSrc"] !== undefined
    ) {
      return true
    }
    el = el.parentElement
  }
  return false
}

/** אבסולוטי = `file://…` מפורש, או נתיב שמתחיל ב-`/`. `~/…` אינו אבסולוטי לצורך זה. */
function isAbsoluteToken(raw: string): boolean {
  return /^file:\/\//i.test(raw) || raw.startsWith("/")
}

function resolveViewUri(raw: string, cwd: string | null): string | null {
  const resolved = resolveFileUri(raw, cwd)
  if (resolved === null) return null
  return localFileUri(/^file:\/\//i.test(raw) ? resolved : resolved.slice("file://".length))
}

function setFileLink(anchor: HTMLAnchorElement, uri: string): void {
  anchor.href = buildFileViewHref(uri)
  anchor.target = "_blank"
  anchor.rel = "noopener noreferrer"
}

function enhance(node: HTMLElement, p: FileLinkParams): void {
  if (p.enabled === false) return
  const origins = fileLinkOrigins(new URL(node.ownerDocument.URL))
  for (const anchor of node.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (anchor.querySelector("img, audio, video, [data-remote-src]")) continue
    const uri = readLocalFileFromProxyHref(anchor.getAttribute("href") ?? "", origins)
    if (uri !== null) setFileLink(anchor, uri)
  }

  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  const targets: Text[] = []
  let cur: Node | null = walker.nextNode()
  while (cur !== null) {
    if (cur.textContent !== null && cur.textContent.length > 0 && !isSkipped(cur)) {
      targets.push(cur as Text)
    }
    cur = walker.nextNode()
  }

  for (const textNode of targets) {
    const text = textNode.textContent ?? ""
    const matches = findFilePathMatches(text).filter(
      (m) =>
        (p.absoluteOnly !== true || isAbsoluteToken(m.raw)) &&
        resolveViewUri(m.raw, p.cwd) !== null,
    )
    if (matches.length === 0) continue

    const frag = document.createDocumentFragment()
    let cursor = 0
    for (const m of matches) {
      if (m.start > cursor) frag.append(text.slice(cursor, m.start))
      const uri = resolveViewUri(m.raw, p.cwd)
      if (uri === null) {
        frag.append(m.raw)
      } else {
        const anchor = document.createElement("a")
        setFileLink(anchor, uri)
        anchor.className = "file-link"
        anchor.dataset["fileLink"] = uri
        anchor.title = p.label
        anchor.setAttribute("aria-label", p.label)
        anchor.textContent = m.raw
        frag.append(anchor)
      }
      cursor = m.end
    }
    if (cursor < text.length) frag.append(text.slice(cursor))
    textNode.replaceWith(frag)
  }
}

export const enhanceFileLinks: Action<HTMLElement, FileLinkParams> = (node, params) => {
  enhance(node, params)

  return {
    update(next) {
      for (const anchor of node.querySelectorAll<HTMLAnchorElement>("a[data-file-link]")) {
        const uri = resolveViewUri(anchor.textContent ?? "", next.cwd)
        if (uri === null || next.enabled === false) {
          anchor.replaceWith(anchor.textContent ?? "")
          continue
        }
        anchor.dataset["fileLink"] = uri
        setFileLink(anchor, uri)
      }
      enhance(node, next)
    },
  }
}
