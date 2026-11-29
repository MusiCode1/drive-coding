// @vitest-environment jsdom
/**
 * enhance-file-links.test.ts — הרצה אמיתית של ה-action על DOM.
 *
 * §8ה: מה שנכתב לשער — מורץ. הפונקציה הטהורה נבדקת ב-file-path-links.test.ts;
 * כאן נבדק שהיא באמת מוזרקת ל-DOM ושהלחיצה מגיעה ל-callback.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { enhanceFileLinks, type FileLinkParams } from "./enhance-file-links"

const CWD = "/home/u/proj"

function mount(html: string, over: Partial<FileLinkParams> = {}) {
  const node = document.createElement("div")
  node.innerHTML = html
  document.body.append(node)
  const params: FileLinkParams = {
    text: node.textContent ?? "",
    cwd: CWD,
    label: "file",
    ...over,
  }
  const handle = enhanceFileLinks(node, params)
  return { node, handle, params }
}

beforeEach(() => {
  document.body.innerHTML = ""
})

describe("enhanceFileLinks", () => {
  it("הופך נתיב יחסי לכפתור עם URI פתור מול ה-cwd", () => {
    const { node } = mount("<p>ראה AGENTS.md בבקשה</p>")
    const btn = node.querySelector<HTMLElement>("[data-file-link]")
    expect(btn).not.toBeNull()
    expect(btn?.dataset["fileLink"]).toBe("file:///home/u/proj/AGENTS.md")
    expect(btn?.textContent).toBe("AGENTS.md")
    // הטקסט שמסביב נשמר
    expect(node.textContent).toBe("ראה AGENTS.md בבקשה")
  })

  it("updates the native href when the cwd changes", () => {
    const { node, handle, params } = mount("<p>./notes.md</p>", { cwd: "/tmp/first" })
    const link = node.querySelector<HTMLAnchorElement>("a[data-file-link]")
    handle?.update?.({ ...params, cwd: "/tmp/second" })
    expect(link?.href).toContain(encodeURIComponent("file:///tmp/second/notes.md"))
  })

  it("אינו נוגע בבלוק-קוד", () => {
    const { node } = mount("<pre><code>cat AGENTS.md</code></pre>")
    expect(node.querySelector("[data-file-link]")).toBeNull()
  })

  it("אינו נוגע בקישור קיים", () => {
    const { node } = mount('<p><a href="https://x/y">a.md</a></p>')
    expect(node.querySelector("[data-file-link]")).toBeNull()
  })

  it("בלי cwd — נתיב יחסי אינו מלונקק, אבסולוטי כן", () => {
    const { node } = mount("<p>a.md ו-/tmp/b.md</p>", { cwd: null })
    const links = [...node.querySelectorAll<HTMLElement>("[data-file-link]")]
    expect(links.map((l) => l.dataset["fileLink"])).toEqual(["file:///tmp/b.md"])
  })

  it("update אחרי החלפת {@html} מזריק מחדש, בלי כפילות", () => {
    const { node, handle, params } = mount("<p>a.md</p>")
    node.innerHTML = "<p>b.md ו-c.md</p>" // מדמה החלפת innerHTML ע"י Svelte
    handle?.update?.({ ...params, text: "b.md ו-c.md" })
    expect(node.querySelectorAll("[data-file-link]")).toHaveLength(2)
  })

  it("enabled:false — absolute path is not linkified", () => {
    const { node } = mount("<p>/tmp/a.md</p>", { enabled: false })
    expect(node.querySelector("[data-file-link]")).toBeNull()
  })

  // ─── slice msg-media (‏תיקון-פריוויו 3): ‏בועת-הסוכן ───
  // §1 ‏של פקודת-המשימה: "‏כשהסוכן מזכיר מסמך — ‏לחיצה פותחת אותו מרונדר, ‏לא כנתיב מת".
  // ‏בצד הסוכן: ‏אבסולוטי בלבד — ‏יחסי ממתין ל-fs-stat (‏אימות-קיום).
  it("agent bubble: absolute paths have a native destination", () => {
    const { node } = mount("<p>ראה /home/u/proj/AGENTS.md בבקשה</p>", {
      absoluteOnly: true,
    })
    const btn = node.querySelector<HTMLElement>("[data-file-link]")
    expect(btn).not.toBeNull()
    expect(btn?.dataset["fileLink"]).toBe("file:///home/u/proj/AGENTS.md")
    expect(btn?.getAttribute("href")).toContain(encodeURIComponent("file:///home/u/proj/AGENTS.md"))
  })

  it("agent bubble: file:/// מפורש → קישור", () => {
    const { node } = mount("<p>ראה file:///etc/notes.md</p>", { absoluteOnly: true })
    expect(node.querySelector("[data-file-link]")).not.toBeNull()
  })

  it("agent bubble: נתיב יחסי → לא קישור, גם כשיש cwd", () => {
    const { node } = mount("<p>ראה AGENTS.md וגם ./local.md ו-docs/x.md</p>", {
      absoluteOnly: true,
    })
    expect(node.querySelector("[data-file-link]")).toBeNull()
    expect(node.textContent).toContain("AGENTS.md")
  })

  it("user bubble (absoluteOnly לא מסופק): יחסי עדיין מלונקק — אין רגרסיה", () => {
    const { node } = mount("<p>ראה AGENTS.md בבקשה</p>")
    const btn = node.querySelector<HTMLElement>("[data-file-link]")
    expect(btn?.dataset["fileLink"]).toBe("file:///home/u/proj/AGENTS.md")
  })
})

it("upgrades old document anchors and leaves foreign links and media alone", () => {
  const old = "/api/fs/file?uri=file%3A%2F%2F%2Ftmp%2Fa.md"
  const { node } = mount(
    `<a href="${old}">doc</a><a href="https://foreign.example${old}">foreign</a><a href="${old}"><img src="${old}"></a>`,
  )
  const [doc, foreign, media] = node.querySelectorAll("a")
  expect(doc?.getAttribute("href")).toBe("/view/file?uri=file%3A%2F%2F%2Ftmp%2Fa.md")
  expect(doc?.target).toBe("_blank")
  expect(foreign?.getAttribute("href")).toBe(`https://foreign.example${old}`)
  expect(media?.getAttribute("href")).toBe(old)
  expect(media?.querySelector("img")?.getAttribute("src")).toBe(old)
})

it("provides native navigation for a detected file path", () => {
  const { node } = mount("<p>/tmp/a.md</p>")
  const link = node.querySelector<HTMLAnchorElement>("a[data-file-link]")
  expect(link?.getAttribute("href")).toBe("/view/file?uri=file%3A%2F%2F%2Ftmp%2Fa.md")
  expect(link?.target).toBe("_blank")
  expect(link?.rel).toBe("noopener noreferrer")
})
