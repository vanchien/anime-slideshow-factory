import { BrowserWindow } from 'electron'

export const OPENAI_API_KEYS_URL = 'https://platform.openai.com/api-keys'

const PARTITION = 'persist:asf-openai'

function browserPreferences(): Electron.WebPreferences {
  return {
    partition: PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  }
}

export interface OpenAiKeyBrowser {
  openApiKeysPage(): Promise<void>
}

/** Opens the official OpenAI API keys page. Does not scrape secrets from the page. */
export function createOpenAiKeyBrowser(): OpenAiKeyBrowser {
  let windowRef: BrowserWindow | null = null

  const guard = (contents: Electron.WebContents, owner: BrowserWindow | null) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (!url.startsWith('https://')) return { action: 'deny' }
      try {
        const host = new URL(url).hostname
        if (!host.endsWith('openai.com') && host !== 'auth0.openai.com') return { action: 'deny' }
      } catch {
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: owner ?? undefined,
          webPreferences: browserPreferences(),
        },
      }
    })
    contents.on('will-navigate', (event, url) => {
      if (url === 'about:blank') return
      try {
        const host = new URL(url).hostname
        if (url.startsWith('https://') && (host.endsWith('openai.com') || host === 'auth0.openai.com')) return
      } catch {
        // fall through
      }
      event.preventDefault()
    })
  }

  return {
    async openApiKeysPage() {
      if (!windowRef || windowRef.isDestroyed()) {
        windowRef = new BrowserWindow({
          width: 1100,
          height: 800,
          title: 'OpenAI API keys',
          autoHideMenuBar: true,
          webPreferences: browserPreferences(),
        })
        guard(windowRef.webContents, windowRef)
        windowRef.on('closed', () => {
          windowRef = null
        })
      }
      if (windowRef.webContents.getURL() !== OPENAI_API_KEYS_URL) {
        await windowRef.loadURL(OPENAI_API_KEYS_URL)
      }
      windowRef.show()
      windowRef.focus()
    },
  }
}

export function createIdleOpenAiKeyBrowser(): OpenAiKeyBrowser {
  return {
    async openApiKeysPage() {
      // no-op outside Electron
    },
  }
}
