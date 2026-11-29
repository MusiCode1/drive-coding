/**
 * vendor.d.ts — type declarations for dependencies without bundled .d.ts files.
 *
 * @musicode1/codex-acp is built with esbuild (no tsc --declaration).
 * This ambient module declaration satisfies TypeScript when the backend build
 * transitively typechecks provider/src/providers/codex/connect-in-process.ts.
 */

declare module "@musicode1/codex-acp/lib" {
  import type { Readable, Writable } from "node:stream"

  export interface StartAcpServerOptions {
    codexPath?: string
    env?: Record<string, string>
    config?: unknown
    modelProvider?: string
    defaultAuthRequest?: unknown
  }

  export function startAcpServer(
    readable?: Readable,
    writable?: Writable,
    opts?: StartAcpServerOptions,
  ): void
}

/**
 * Minimal Bun globals declaration.
 * We avoid `types: ["bun"]` because bun-types declares `onmessage: never`
 * which pollutes globalThis and breaks @types/node's fetch types.
 */
declare namespace Bun {
  export class Terminal {
    constructor(opts?: {
      cols?: number
      rows?: number
      name?: string
      data?: (terminal: Terminal, data: Uint8Array) => void
      drain?: (terminal: Terminal) => void
    })
    write(data: string | Uint8Array): void
    resize(cols: number, rows: number): void
    close(): void
    setRawMode(raw: boolean): void
    ref(): void
    unref(): void
  }

  export function which(cmd: string): string | null

  export function file(path: string | URL): import("node:buffer").Blob
}

declare var Bun: {
  Terminal: typeof Bun.Terminal
  which: typeof Bun.which
  file: typeof Bun.file
  spawn: (
    cmd: string[],
    opts?: {
      cwd?: string
      env?: Record<string, string>
      terminal?:
        | Bun.Terminal
        | {
            cols?: number
            rows?: number
            data?: (t: Bun.Terminal, d: Uint8Array) => void
            drain?: (t: Bun.Terminal) => void
          }
    },
  ) => { terminal: Bun.Terminal | null; exited: Promise<number>; kill: (code?: number) => void }
}
