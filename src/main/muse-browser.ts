import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserView, BrowserWindow, ipcMain, session } from 'electron'
import { detectMuseSignalsFromText, resolveMuseSignalRules } from '../shared/provider-rules'
import { isPng } from '../shared/scene-files'
import type { MuseBrowserPort, MuseGenerateResult } from './muse-port'
import { ensurePngBytes } from './png-convert'

const PARTITION = 'persist:asf-muse'
const TOOLBAR_HEIGHT = 88
const CHANNELS_BOUND = Symbol.for('asf.museChromeIpc')

function browserPreferences(): Electron.WebPreferences {
  return {
    partition: PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  }
}

interface MuseTab {
  id: string
  view: BrowserView
}

const CHROME_HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; font: 13px/1.3 Segoe UI, sans-serif; background: #f3f4f6; color: #111; }
    .wrap { display: flex; flex-direction: column; height: 100%; gap: 6px; padding: 8px; }
    .tabs { display: flex; gap: 4px; overflow-x: auto; min-height: 28px; }
    .tab {
      border: 1px solid #d1d5db; background: #e5e7eb; border-radius: 8px 8px 0 0;
      padding: 4px 10px; max-width: 180px; cursor: pointer; display: flex; gap: 6px; align-items: center;
      white-space: nowrap;
    }
    .tab.active { background: #fff; border-bottom-color: #fff; }
    .tab span { overflow: hidden; text-overflow: ellipsis; }
    .tab button { border: 0; background: transparent; cursor: pointer; color: #6b7280; padding: 0 2px; }
    .row { display: flex; gap: 6px; align-items: center; }
    button.nav, button.go, button.new {
      border: 1px solid #d1d5db; background: #fff; border-radius: 8px; height: 32px; padding: 0 10px; cursor: pointer;
    }
    button.nav:disabled { opacity: 0.45; cursor: default; }
    button.new { background: #2563eb; color: #fff; border-color: #2563eb; font-weight: 600; }
    #url {
      flex: 1; height: 32px; border: 1px solid #d1d5db; border-radius: 8px; padding: 0 10px; background: #fff;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="tabs" id="tabs"></div>
    <div class="row">
      <button class="nav" id="back" title="Back">←</button>
      <button class="nav" id="forward" title="Forward">→</button>
      <button class="nav" id="reload" title="Reload">↻</button>
      <input id="url" type="text" spellcheck="false" placeholder="https://…" />
      <button class="go" id="go">Go</button>
      <button class="new" id="newTab">Tab mới</button>
    </div>
  </div>
  <script>
    const api = window.museChrome
    const urlInput = document.getElementById('url')
    const tabsEl = document.getElementById('tabs')
    const back = document.getElementById('back')
    const forward = document.getElementById('forward')
    const reload = document.getElementById('reload')
    const go = document.getElementById('go')
    const newTab = document.getElementById('newTab')

    function navigate() {
      const value = urlInput.value.trim()
      if (!value) return
      api.navigate(value)
    }

    go.addEventListener('click', navigate)
    urlInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') navigate()
    })
    back.addEventListener('click', () => api.back())
    forward.addEventListener('click', () => api.forward())
    reload.addEventListener('click', () => api.reload())
    newTab.addEventListener('click', () => api.newTab(''))

    api.onState((state) => {
      urlInput.value = state.url || ''
      back.disabled = !state.canGoBack
      forward.disabled = !state.canGoForward
      tabsEl.innerHTML = ''
      for (const tab of state.tabs) {
        const node = document.createElement('div')
        node.className = 'tab' + (tab.active ? ' active' : '')
        const label = document.createElement('span')
        label.textContent = tab.title || tab.url || 'Tab'
        label.title = tab.url
        label.addEventListener('click', () => api.selectTab(tab.id))
        const close = document.createElement('button')
        close.type = 'button'
        close.textContent = '×'
        close.addEventListener('click', (event) => {
          event.stopPropagation()
          api.closeTab(tab.id)
        })
        node.append(label, close)
        tabsEl.append(node)
      }
    })
  </script>
</body>
</html>`

function contentsAlive(contents: Electron.WebContents | null | undefined): contents is Electron.WebContents {
  try {
    return Boolean(contents && !contents.isDestroyed())
  } catch {
    return false
  }
}

function viewAlive(view: BrowserView | null | undefined): boolean {
  try {
    return Boolean(view && contentsAlive(view.webContents))
  } catch {
    return false
  }
}

function windowAlive(window: BrowserWindow | null | undefined): window is BrowserWindow {
  try {
    return Boolean(window && !window.isDestroyed())
  } catch {
    return false
  }
}

export function createMuseBrowser(): MuseBrowserPort {
  let shell: BrowserWindow | null = null
  let chrome: BrowserView | null = null
  let tabs: MuseTab[] = []
  let activeId: string | null = null
  let homeUrl = 'https://muse.ai'
  let downloadBound = false
  let generateChain: Promise<void> = Promise.resolve()
  type DownloadWaiter = {
    resolve: (value: { path: string; fileName: string }) => void
    reject: (error: Error) => void
    timer: NodeJS.Timeout
  }
  let downloadWaiter: DownloadWaiter | null = null

  const activeTab = () => tabs.find((tab) => tab.id === activeId) ?? null

  const bindDownloads = () => {
    if (downloadBound) return
    downloadBound = true
    const museSession = session.fromPartition(PARTITION)
    museSession.on('will-download', (_event, item) => {
      const fileName = item.getFilename() || `muse-${Date.now()}.png`
      const dir = join(tmpdir(), 'asf-muse-downloads')
      mkdirSync(dir, { recursive: true })
      const target = join(dir, `${Date.now()}-${fileName}`)
      item.setSavePath(target)
      item.once('done', (_evt, state) => {
        const waiter = downloadWaiter
        downloadWaiter = null
        if (!waiter) return
        clearTimeout(waiter.timer)
        if (state === 'completed') waiter.resolve({ path: target, fileName })
        else waiter.reject(new Error(`Tải ảnh Muse thất bại (${state}).`))
      })
    })
  }

  const waitDownload = (timeoutMs: number) =>
    new Promise<{ path: string; fileName: string }>((resolve, reject) => {
      if (downloadWaiter) {
        clearTimeout(downloadWaiter.timer)
        downloadWaiter.reject(new Error('Download Muse trước đó bị hủy.'))
      }
      const timer = setTimeout(() => {
        if (downloadWaiter?.timer === timer) downloadWaiter = null
        reject(new Error('Hết thời gian chờ download ảnh từ Muse.'))
      }, timeoutMs)
      downloadWaiter = { resolve, reject, timer }
    })

  const pushState = () => {
    if (!viewAlive(chrome)) return
    const tab = activeTab()
    const contents = tab?.view.webContents
    const state = {
      url: contentsAlive(contents) ? contents.getURL() : '',
      title: contentsAlive(contents) ? contents.getTitle() : '',
      canGoBack: Boolean(contentsAlive(contents) && contents.canGoBack()),
      canGoForward: Boolean(contentsAlive(contents) && contents.canGoForward()),
      tabs: tabs.map((item) => ({
        id: item.id,
        title: viewAlive(item.view) ? item.view.webContents.getTitle() || 'Tab' : 'Tab',
        url: viewAlive(item.view) ? item.view.webContents.getURL() : '',
        active: item.id === activeId,
      })),
    }
    try {
      chrome!.webContents.send('muse-chrome:state', state)
    } catch {
      // Chrome view may have been torn down mid-send.
    }
  }

  const layout = () => {
    if (!windowAlive(shell)) return
    const [width, height] = shell.getContentSize()
    if (viewAlive(chrome)) {
      chrome!.setBounds({ x: 0, y: 0, width, height: TOOLBAR_HEIGHT })
    }
    const tab = activeTab()
    for (const item of tabs) {
      if (!viewAlive(item.view)) continue
      if (item.id === tab?.id) {
        item.view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(100, height - TOOLBAR_HEIGHT) })
        item.view.setAutoResize({ width: true, height: true })
      } else {
        item.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
      }
    }
  }

  const showTab = (id: string) => {
    if (!windowAlive(shell)) return
    activeId = id
    for (const item of tabs) {
      if (!viewAlive(item.view)) continue
      if (item.id === id) shell.addBrowserView(item.view)
      else shell.removeBrowserView(item.view)
    }
    if (viewAlive(chrome)) {
      shell.setTopBrowserView(chrome!)
    }
    layout()
    pushState()
  }

  const attachTabListeners = (tab: MuseTab) => {
    const { webContents } = tab.view
    const refresh = () => {
      if (tab.id === activeId) pushState()
      else pushState()
    }
    webContents.on('did-navigate', refresh)
    webContents.on('did-navigate-in-page', refresh)
    webContents.on('page-title-updated', refresh)
    webContents.on('did-finish-load', refresh)
    webContents.setWindowOpenHandler(({ url }) => {
      if (!url.startsWith('https://')) return { action: 'deny' }
      void createTab(url)
      return { action: 'deny' }
    })
    webContents.on('will-navigate', (event, url) => {
      if (url.startsWith('https://') || url === 'about:blank') return
      event.preventDefault()
    })
  }

  const createTab = async (url: string) => {
    if (!windowAlive(shell)) return null
    const id = `tab_${randomUUID()}`
    const view = new BrowserView({ webPreferences: browserPreferences() })
    const tab: MuseTab = { id, view }
    tabs.push(tab)
    attachTabListeners(tab)
    shell.addBrowserView(view)
    const target = normalizeUrl(url) || homeUrl
    if (contentsAlive(view.webContents)) {
      await view.webContents.loadURL(target)
    }
    showTab(id)
    return tab
  }

  const closeTab = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id)
    if (index < 0) return
    const [removed] = tabs.splice(index, 1)
    if (removed && viewAlive(removed.view)) {
      shell?.removeBrowserView(removed.view)
      removed.view.webContents.close()
    }
    if (tabs.length === 0) {
      void createTab(homeUrl)
      return
    }
    if (activeId === id) {
      const next = tabs[Math.max(0, index - 1)] ?? tabs[0]
      if (next) showTab(next.id)
    } else {
      pushState()
    }
  }

  const ensureShell = async (url: string, options?: { forceReload?: boolean; show?: boolean }) => {
    homeUrl = url.startsWith('https://') ? url : homeUrl
    const show = options?.show !== false
    if (!windowAlive(shell)) {
      shell = new BrowserWindow({
        width: 1200,
        height: 860,
        title: 'Muse AI',
        autoHideMenuBar: true,
        backgroundColor: '#f3f4f6',
        show,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      chrome = new BrowserView({
        webPreferences: {
          preload: join(__dirname, '../preload/muse-chrome.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      shell.addBrowserView(chrome)
      if (contentsAlive(chrome.webContents)) {
        void chrome.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(CHROME_HTML)}`)
        chrome.webContents.on('did-finish-load', () => {
          if (viewAlive(chrome)) pushState()
        })
      }
      shell.on('resize', () => {
        if (windowAlive(shell)) layout()
      })
      shell.on('closed', () => {
        for (const tab of tabs) {
          try {
            if (viewAlive(tab.view)) tab.view.webContents.close()
          } catch {
            // Already gone.
          }
        }
        tabs = []
        activeId = null
        chrome = null
        shell = null
      })
      bindIpc()
      await createTab(homeUrl)
    } else {
      const tab = activeTab()
      if (tab && viewAlive(tab.view)) {
        const currentUrl = tab.view.webContents.getURL()
        const sameSite = currentUrl.startsWith('https://muse.ai') || currentUrl.startsWith(homeUrl)
        // Keep the already-logged-in dashboard; only reload when forced or not on Muse yet.
        if (options?.forceReload || !sameSite) {
          await tab.view.webContents.loadURL(homeUrl)
          await settle(tab.view.webContents)
        } else if (tab.view.webContents.isLoading()) {
          await settle(tab.view.webContents)
        }
      } else {
        await createTab(homeUrl)
      }
    }
    if (!windowAlive(shell)) return null
    if (show) {
      shell.show()
      shell.focus()
    }
    layout()
    pushState()
    return shell
  }

  const bindIpc = () => {
    const g = globalThis as typeof globalThis & { [CHANNELS_BOUND]?: boolean }
    if (g[CHANNELS_BOUND]) return
    g[CHANNELS_BOUND] = true

    ipcMain.handle('muse-chrome:navigate', async (_event, raw: unknown) => {
      const tab = activeTab()
      if (!tab || !viewAlive(tab.view)) return false
      const url = normalizeUrl(typeof raw === 'string' ? raw : '')
      if (!url) return false
      await tab.view.webContents.loadURL(url)
      pushState()
      return true
    })
    ipcMain.handle('muse-chrome:new-tab', async (_event, raw: unknown) => {
      const url = typeof raw === 'string' && raw.trim() ? normalizeUrl(raw) : homeUrl
      await createTab(url || homeUrl)
      return true
    })
    ipcMain.handle('muse-chrome:back', () => {
      const tab = activeTab()
      if (tab && viewAlive(tab.view) && tab.view.webContents.canGoBack()) tab.view.webContents.goBack()
      return true
    })
    ipcMain.handle('muse-chrome:forward', () => {
      const tab = activeTab()
      if (tab && viewAlive(tab.view) && tab.view.webContents.canGoForward()) {
        tab.view.webContents.goForward()
      }
      return true
    })
    ipcMain.handle('muse-chrome:reload', () => {
      const tab = activeTab()
      if (tab && viewAlive(tab.view)) tab.view.webContents.reload()
      return true
    })
    ipcMain.handle('muse-chrome:select-tab', (_event, id: unknown) => {
      if (typeof id === 'string') showTab(id)
      return true
    })
    ipcMain.handle('muse-chrome:close-tab', (_event, id: unknown) => {
      if (typeof id === 'string') closeTab(id)
      return true
    })
  }

  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  const settle = (contents: Electron.WebContents) =>
    new Promise<void>((resolve) => {
      if (!contentsAlive(contents) || !contents.isLoading()) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, 15000)
      contents.once('did-finish-load', () => {
        clearTimeout(timer)
        resolve()
      })
    })

  const readTabText = async (contents: Electron.WebContents) => {
    if (!contentsAlive(contents)) return ''
    try {
      return (await contents.executeJavaScript(
        `(() => {
          const body = document.body ? document.body.innerText : ''
          const title = document.title || ''
          return (title + '\\n' + body).slice(0, 24000)
        })()`,
        true,
      )) as string
    } catch {
      return ''
    }
  }

  const inspectOnce = async (signals: { loggedInText: string; loggedOutText: string }) => {
    let loaded = false
    let loggedInSignal = false
    let loggedOutSignal = false
    let matchedIn = ''
    let matchedOut = ''
    let pageText = ''
    const rules = resolveMuseSignalRules(signals)
    for (const tab of tabs) {
      if (!viewAlive(tab.view)) continue
      await settle(tab.view.webContents)
      if (!viewAlive(tab.view)) continue
      loaded = true
      const text = await readTabText(tab.view.webContents)
      pageText = text || pageText
      const detected = detectMuseSignalsFromText(text || '', rules)
      if (detected.loggedInSignal) {
        loggedInSignal = true
        matchedIn = detected.matchedIn || matchedIn
        loggedOutSignal = false
        break
      }
      if (detected.loggedOutSignal) {
        loggedOutSignal = true
        matchedOut = detected.matchedOut || matchedOut
      }
    }
    return { loaded, loggedInSignal, loggedOutSignal, pageText, matchedIn, matchedOut }
  }

  /** SPA pages often paint login chrome before session UI — retry before concluding. */
  const inspectStable = async (signals: { loggedInText: string; loggedOutText: string }) => {
    let last = await inspectOnce(signals)
    if (last.loggedInSignal || last.loggedOutSignal) return last
    for (const waitMs of [500, 900, 1400]) {
      await delay(waitMs)
      last = await inspectOnce(signals)
      if (last.loggedInSignal || last.loggedOutSignal) return last
    }
    return last
  }

  const listImageCandidates = async (contents: Electron.WebContents) => {
    if (!contentsAlive(contents)) return [] as Array<{ src: string; area: number }>
    try {
      const rows = (await contents.executeJavaScript(
        `(() => {
          const skip = /avatar|icon|emoji|logo|spinner|loading|profile|favicon/i
          return [...document.querySelectorAll('img')]
            .map((img) => {
              const src = img.currentSrc || img.src || ''
              const w = img.naturalWidth || img.width || 0
              const h = img.naturalHeight || img.height || 0
              return { src, w, h, area: w * h }
            })
            .filter((row) => row.src && row.area >= 200 * 200)
            .filter((row) => !skip.test(row.src))
            .filter((row) => row.src.startsWith('http') || row.src.startsWith('blob:') || row.src.startsWith('data:'))
            .sort((a, b) => b.area - a.area)
            .slice(0, 12)
        })()`,
        true,
      )) as Array<{ src: string; area: number }>
      return Array.isArray(rows) ? rows : []
    } catch {
      return []
    }
  }

  const bytesFromSrc = async (contents: Electron.WebContents, src: string): Promise<Buffer | null> => {
    if (!src) return null
    if (src.startsWith('data:')) {
      const base64 = src.split(',')[1]
      return base64 ? Buffer.from(base64, 'base64') : null
    }
    try {
      const museSession = session.fromPartition(PARTITION)
      const response = await museSession.fetch(src)
      if (response.ok) {
        const buf = Buffer.from(await response.arrayBuffer())
        if (buf.byteLength >= 24) return buf
      }
    } catch {
      // Fall through to in-page canvas / fetch.
    }
    if (!contentsAlive(contents)) return null
    try {
      const encoded = (await contents.executeJavaScript(
        `(async () => {
          const src = ${JSON.stringify(src)}
          const img = [...document.images].find((node) => (node.currentSrc || node.src) === src)
          if (img) {
            try {
              const canvas = document.createElement('canvas')
              canvas.width = img.naturalWidth || img.width
              canvas.height = img.naturalHeight || img.height
              const ctx = canvas.getContext('2d')
              if (ctx && canvas.width > 0 && canvas.height > 0) {
                ctx.drawImage(img, 0, 0)
                const dataUrl = canvas.toDataURL('image/png')
                return dataUrl.split(',')[1] || null
              }
            } catch {}
          }
          try {
            const res = await fetch(src, { credentials: 'include' })
            if (!res.ok) return null
            const buf = await res.arrayBuffer()
            const bytes = new Uint8Array(buf)
            let binary = ''
            for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
            return btoa(binary)
          } catch {
            return null
          }
        })()`,
        true,
      )) as string | null
      return encoded ? Buffer.from(encoded, 'base64') : null
    } catch {
      return null
    }
  }

  const submitPrompt = async (contents: Electron.WebContents, prompt: string) => {
    const compact = prompt.replace(/\s+/g, ' ').trim().slice(0, 500)
    const payload = JSON.stringify(
      [
        'Create exactly ONE image only. Do not create multiple variants or a grid.',
        'Single still frame, anime slideshow style, 16:9, no text, no watermark.',
        compact,
      ].join('\n'),
    )
    return (await contents.executeJavaScript(
      `(() => {
        const text = ${payload}
        const candidates = [
          ...document.querySelectorAll('[contenteditable="true"]'),
          ...document.querySelectorAll('textarea'),
          ...document.querySelectorAll('[role="textbox"]'),
          ...document.querySelectorAll('div[data-lexical-editor="true"]'),
        ]
        const box = candidates.find((el) => {
          const style = window.getComputedStyle(el)
          return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0
        })
        if (!box) return { ok: false, reason: 'no-input' }
        box.focus()
        if (box.getAttribute('contenteditable') === 'true' || box.isContentEditable) {
          box.textContent = text
          box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
        } else {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
          setter ? setter.call(box, text) : (box.value = text)
          box.dispatchEvent(new Event('input', { bubbles: true }))
          box.dispatchEvent(new Event('change', { bubbles: true }))
        }
        const buttons = [...document.querySelectorAll('button')]
        const send =
          buttons.find((btn) => /send|submit|gửi/i.test(btn.getAttribute('aria-label') || '')) ||
          buttons.find((btn) => /send|submit|gửi/i.test(btn.textContent || '')) ||
          [...buttons].reverse().find((btn) => btn.querySelector('svg') && !btn.disabled)
        if (send) {
          send.click()
          return { ok: true, via: 'button' }
        }
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
        return { ok: true, via: 'enter' }
      })()`,
      true,
    )) as { ok: boolean; reason?: string; via?: string }
  }

  const finishPng = async (
    contents: Electron.WebContents,
    bytes: Buffer,
    fileName: string,
  ): Promise<MuseGenerateResult> => {
    const png = isPng(bytes) ? bytes : await ensurePngBytes(bytes, contents)
    if (!png || png.byteLength < 24 || !isPng(png)) {
      return {
        ok: false,
        code: 'invalid_image',
        message: 'Muse trả ảnh nhưng không đổi sang PNG được (thường gặp WebP).',
      }
    }
    const safeName = fileName.toLowerCase().endsWith('.png') ? fileName : `${fileName.replace(/\.[^.]+$/, '') || 'muse'}.png`
    return { ok: true, bytes: new Uint8Array(png), fileName: safeName }
  }

  const runGenerate = async (prompt: string): Promise<MuseGenerateResult> => {
    bindDownloads()
    await ensureShell(homeUrl, { forceReload: false, show: true })
    const tab = activeTab()
    if (!tab || !viewAlive(tab.view)) {
      return { ok: false, code: 'muse_failed', message: 'Không có tab Muse để tạo ảnh.' }
    }
    const beforeRows = await listImageCandidates(tab.view.webContents)
    const beforeSrc = new Set(beforeRows.map((row) => row.src))
    const downloadBox: { value: { path: string; fileName: string } | null } = { value: null }
    void waitDownload(120_000)
      .then((value) => {
        downloadBox.value = value
      })
      .catch(() => {})
    const submitted = await submitPrompt(tab.view.webContents, prompt)
    if (!submitted?.ok) {
      return {
        ok: false,
        code: 'muse_failed',
        message: 'Không tìm thấy ô nhập trên Muse. Hãy mở trang chat Muse rồi thử lại.',
      }
    }
    const deadline = Date.now() + 120_000
    let stableHits = 0
    let lastNewSrc = ''
    while (Date.now() < deadline) {
      if (downloadBox.value) {
        try {
          const got = downloadBox.value
          downloadBox.value = null
          const bytes = readFileSync(got.path)
          rmSync(got.path, { force: true })
          if (bytes.byteLength >= 24) {
            return await finishPng(tab.view.webContents, bytes, got.fileName)
          }
        } catch {
          downloadBox.value = null
        }
      }
      const rows = await listImageCandidates(tab.view.webContents)
      const fresh = rows.filter((row) => !beforeSrc.has(row.src))
      if (fresh.length > 0) {
        const chosen = fresh[0]
        if (chosen && chosen.src === lastNewSrc) stableHits += 1
        else {
          lastNewSrc = chosen?.src ?? ''
          stableHits = 1
        }
        if (chosen && stableHits >= 2) {
          const bytes = await bytesFromSrc(tab.view.webContents, chosen.src)
          if (bytes && bytes.byteLength >= 24) {
            return await finishPng(tab.view.webContents, bytes, `muse-${Date.now()}.png`)
          }
        }
      }
      await delay(1500)
    }
    const finalRows = await listImageCandidates(tab.view.webContents)
    const leftover = finalRows.find((row) => !beforeSrc.has(row.src))
    if (leftover) {
      const bytes = await bytesFromSrc(tab.view.webContents, leftover.src)
      if (bytes && bytes.byteLength >= 24) {
        return await finishPng(tab.view.webContents, bytes, `muse-${Date.now()}.png`)
      }
    }
    return {
      ok: false,
      code: 'muse_failed',
      message: 'Muse không trả ảnh trong thời gian chờ (prompt đã gửi trên trình duyệt).',
    }
  }

  return {
    async open(url, options) {
      try {
        bindDownloads()
        await ensureShell(url, { forceReload: false, show: options?.show })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown'
        throw new Error(`Không mở được cửa sổ Muse: ${message}`)
      }
    },
    async reopen(url, options) {
      try {
        bindDownloads()
        await ensureShell(url, { forceReload: true, show: options?.show })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown'
        throw new Error(`Không mở lại được cửa sổ Muse: ${message}`)
      }
    },
    async inspect(signals) {
      try {
        if (!windowAlive(shell) || tabs.length === 0) {
          return { loaded: false, loggedInSignal: false, loggedOutSignal: false }
        }
        return await inspectStable(signals)
      } catch {
        return { loaded: false, loggedInSignal: false, loggedOutSignal: false }
      }
    },
    async clearLocalSession() {
      const museSession = session.fromPartition(PARTITION)
      await museSession.clearStorageData()
      await museSession.clearCache()
      for (const tab of tabs) {
        if (viewAlive(tab.view)) await tab.view.webContents.loadURL('about:blank')
      }
      pushState()
    },
    async generateImage(prompt) {
      const trimmed = prompt.trim()
      if (!trimmed) {
        return { ok: false, code: 'invalid_image', message: 'Prompt Muse trống.' }
      }
      let result: MuseGenerateResult = {
        ok: false,
        code: 'muse_failed',
        message: 'Muse generate chưa chạy.',
      }
      generateChain = generateChain.then(async () => {
        result = await runGenerate(trimmed)
      })
      await generateChain
      return result
    },
  }
}

function normalizeUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('https://')) return trimmed
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice('http://'.length)}`
  if (/^[a-z0-9.-]+\.[a-z]{2,}([/:?].*)?$/i.test(trimmed)) return `https://${trimmed}`
  return ''
}
