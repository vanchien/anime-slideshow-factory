import { app, BrowserWindow, session } from 'electron'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { APP_NAME } from '../shared/types'
import { createAppContext } from './context'
import { createElectronSecretStore } from './electron-secrets'
import { createMuseBrowser } from './muse-browser'
import { createOpenAiKeyBrowser } from './openai-browser'
import { registerIpc } from './ipc'
import { activateBundledRuntime, bundledTool } from './bundled-runtime'
import { createNodeProbe, locateWindowsTool } from './probe'
import { createWindowsCredentialStore } from './wincred'

let mainWindow: BrowserWindow | null = null

const debugPort = process.env.REMOTE_DEBUGGING_PORT
if (debugPort && /^\d{2,5}$/.test(debugPort)) {
  app.commandLine.appendSwitch('remote-debugging-port', debugPort)
}

const userDataOverride = process.env.ASF_USER_DATA
app.setPath(
  'userData',
  userDataOverride && isAbsolute(userDataOverride) ? userDataOverride : join(app.getPath('appData'), APP_NAME),
)

function noteCrash(kind: string, error: unknown): void {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    const message = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error)
    appendFileSync(join(dir, 'crash.log'), `${new Date().toISOString()} ${kind} ${message}\n`)
  } catch {
    // The crash log itself cannot be written.
  }
}

process.on('uncaughtException', (error) => noteCrash('uncaughtException', error))
process.on('unhandledRejection', (error) => noteCrash('unhandledRejection', error))

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {

  const openWindow = () => {
    const devUrl = process.env.ELECTRON_RENDERER_URL
    const window = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 1100,
      minHeight: 720,
      show: false,
      backgroundColor: '#101114',
      autoHideMenuBar: true,
      title: APP_NAME,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (devUrl && url.startsWith(devUrl)) return
      if (url.startsWith('file://')) return
      event.preventDefault()
    })
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.show()
    })
    window.webContents.on('did-fail-load', (_event, code, desc) => {
      noteCrash('did-fail-load', `${code} ${desc}`)
      if (!window.isDestroyed()) window.show()
    })
    setTimeout(() => {
      if (!window.isDestroyed() && !window.isVisible()) window.show()
    }, 2500)
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = null
    })

    if (devUrl) void window.loadURL(devUrl)
    else void window.loadFile(join(__dirname, '../renderer/index.html'))

    mainWindow = window
  }

  void app.whenReady().then(async () => {
    activateBundledRuntime()
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false)
    })
    if (app.isPackaged) {
      session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data: blob:",
            ],
          },
        })
      })
    }

    const userData = app.getPath('userData')
    const runtimeFile = join(userData, 'runtime.json')
    let previousCleanShutdown: boolean | null = null
    try {
      const previous = JSON.parse(readFileSync(runtimeFile, 'utf8')) as { cleanShutdown?: boolean }
      previousCleanShutdown = previous.cleanShutdown === true
    } catch {
      previousCleanShutdown = null
    }
    const bootedAt = new Date().toISOString()
    writeFileSync(runtimeFile, JSON.stringify({ bootedAt, cleanShutdown: false }))
    try {
      const ctx = await createAppContext({
        databasePath: join(userData, 'asf.sqlite'),
        logFilePath: join(userData, 'logs', 'app.log'),
        dataDir: userData,
        secretStore: createWindowsCredentialStore(
          createElectronSecretStore(join(userData, 'secrets')),
        ),
        probe: createNodeProbe(),
        locateTool: async (name) => bundledTool(name) ?? locateWindowsTool(name),
        detectTools: true,
        autoStartJobs: true,
        muse: createMuseBrowser(),
        openaiBrowser: createOpenAiKeyBrowser(),
        routingPath: join(app.getAppPath(), 'config', 'image_routing.json'),
        voiceScriptPath: join(app.getAppPath(), 'scripts', 'openvoice_v2.py'),
        voiceFemaleCatalogPath: join(app.getAppPath(), 'config', 'voicevox_female_speakers.json'),
        voiceAudiobookCandidatesPath: join(app.getAppPath(), 'config', 'voicevox_audiobook_candidates.json'),
        voiceLibrariesPath: join(app.getAppPath(), 'config', 'voicevox_voice_libraries.json'),
        host: {
          electron: process.versions.electron ?? null,
          userData,
          execPath: process.execPath,
          previousCleanShutdown,
        },
      })
      if (previousCleanShutdown === false) {
        ctx.logger.warn('app', 'Phiên trước không đóng sạch. Job đang chạy đã được đưa lại hàng đợi.')
      }
      registerIpc(ctx)
      void ctx.voiceBootstrap.ensureRunning().then((result) => {
        if (!result.ok) ctx.logger.warn('voice-bootstrap', result.error.message)
        else ctx.logger.info('voice-bootstrap', result.data.detail)
      })
      void ctx.japaneseVoice.startEngine().then((result) => {
        if (!result.ok) ctx.logger.warn('japanese-voice', result.error.message)
        else ctx.logger.info('japanese-voice', result.data.detail)
      })
      app.on('will-quit', () => {
        try {
          writeFileSync(runtimeFile, JSON.stringify({ bootedAt, cleanShutdown: true }))
        } catch {
          // A failed marker leaves the next launch in recovery mode.
        }
        ctx.dispose()
      })
    } catch (error) {
      const { dialog } = await import('electron')
      const message = error instanceof Error ? error.message : 'Không mở được cơ sở dữ liệu.'
      dialog.showErrorBox(APP_NAME, message)
      app.quit()
      return
    }

    openWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openWindow()
    })
  })

  app.on('second-instance', () => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) {
        openWindow()
        return
      }
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    } catch (error) {
      noteCrash('second-instance', error)
      try {
        openWindow()
      } catch (again) {
        noteCrash('second-instance-reopen', again)
      }
    }
  })

  app.on('window-all-closed', () => {
    mainWindow = null
    if (process.platform !== 'darwin') app.quit()
  })
}
