export interface MuseInspection {
  loaded: boolean
  loggedInSignal: boolean
  loggedOutSignal: boolean
  pageText?: string
  matchedIn?: string
  matchedOut?: string
}

export interface MuseOpenOptions {
  /** When false, load/inspect without focusing the Muse window (auto-connect). Default true. */
  show?: boolean
}

export type MuseGenerateResult =
  | { ok: true; bytes: Uint8Array; fileName: string }
  | { ok: false; code: string; message: string }

export interface MuseBrowserPort {
  open(url: string, options?: MuseOpenOptions): Promise<void>
  reopen(url: string, options?: MuseOpenOptions): Promise<void>
  inspect(signals: { loggedInText: string; loggedOutText: string }): Promise<MuseInspection>
  clearLocalSession(): Promise<void>
  /** Create one image in the Muse browser session and return downloaded bytes (FIFO / ordered). */
  generateImage(prompt: string): Promise<MuseGenerateResult>
}

export function createIdleMuseBrowser(): MuseBrowserPort {
  return {
    async open() {},
    async reopen() {},
    async inspect() {
      return { loaded: false, loggedInSignal: false, loggedOutSignal: false }
    },
    async clearLocalSession() {},
    async generateImage() {
      return { ok: false, code: 'unsupported', message: 'Muse browser không khả dụng trong môi trường này.' }
    },
  }
}
