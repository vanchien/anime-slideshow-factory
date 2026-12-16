import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spentFor } from './budget'
import type { AppDatabase } from './db'
import { createImageDownloader } from './image-files'
import { validateImageBytes } from './image-files'
import { createOpenAiImageGenerator } from './image-generator'
import { loadImageRouting } from './load-routing'
import type { Logger } from './logger'
import type { MuseBrowserPort } from './muse-port'
import { checkOpenAiConnection, checkOpenAiImageModel } from './openai-account'
import {
  createIdleOpenAiKeyBrowser,
  OPENAI_API_KEYS_URL,
  type OpenAiKeyBrowser,
} from './openai-browser'
import type { OpenAiHttp } from './openai-http'
import { clearOpenAiKey, storeOpenAiKey } from './secret-actions'
import type { SecretStore } from './secrets'
import type { SettingsService } from './settings'
import {
  classifyMuseSession,
  maskSecret,
  museAdapter,
  openAiAdapter,
  resolveMuseSignalRules,
  type ImageProviderMode,
  type MuseAccountView,
  type MuseLoginStatus,
  type OpenAiAccountView,
  type OpenAiCheck,
  type ProviderDesk,
  type ProviderHistoryItem,
} from '../shared/provider-rules'
import type { Result } from '../shared/types'

export interface ProviderService {
  get(): ProviderDesk
  setOpenAiKey(key: unknown): Result<{ stored: true; keyMask: string }>
  clearOpenAiKey(): Result<{ stored: false }>
  saveOpenAiConfig(input: unknown): Result<OpenAiAccountView>
  saveImageProviderMode(mode: unknown): Result<ProviderDesk>
  testOpenAiConnection(): Promise<Result<OpenAiCheck>>
  testOpenAiImageApi(): Promise<Result<OpenAiCheck>>
  testOpenAiImageGeneration(): Promise<Result<OpenAiCheck>>
  openOpenAiKeyPage(): Promise<Result<{ url: string }>>
  importOpenAiKeyFromClipboard(): Result<{ stored: true; keyMask: string }>
  saveMuseSignals(input: unknown): Result<MuseAccountView>
  openMuseLogin(): Promise<Result<MuseAccountView>>
  reopenMuseLogin(): Promise<Result<MuseAccountView>>
  checkMuseLogin(options?: { show?: boolean }): Promise<Result<MuseAccountView>>
  clearMuseSession(): Promise<Result<MuseAccountView>>
}

export function createProviderService(input: {
  db: AppDatabase
  settings: SettingsService
  secrets: SecretStore
  logger: Logger
  openai: OpenAiHttp
  muse: MuseBrowserPort
  openaiBrowser?: OpenAiKeyBrowser
  readClipboard?: () => string
}): ProviderService {
  const { db, settings, secrets, logger, openai, muse } = input
  const openaiBrowser = input.openaiBrowser ?? createIdleOpenAiKeyBrowser()
  const readClipboard =
    input.readClipboard ??
    (() => {
      // Lazy Electron import so Vitest can load this module without a display.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { clipboard } = require('electron') as { clipboard: { readText: () => string } }
      return clipboard.readText()
    })

  const record = (provider: 'openai' | 'muse', kind: string, code: string, message: string, ok: boolean) => {
    db.run(
      `INSERT INTO provider_events (id, provider, kind, ok, code, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      `pev_${randomUUID()}`,
      provider,
      kind,
      ok ? 1 : 0,
      code,
      message.slice(0, 300),
      new Date().toISOString(),
    )
  }

  const history = (): ProviderHistoryItem[] => {
    const events = db.all<{
      id: string
      provider: 'openai' | 'muse'
      kind: string
      code: string | null
      message: string
      created_at: string
    }>(
      `SELECT id, provider, kind, code, message, created_at
       FROM provider_events ORDER BY created_at DESC LIMIT 40`,
    )
    const ledger = db.all<{
      id: string
      provider: 'openai' | 'muse'
      amount: number
      unit: string
      reason: string
      created_at: string
    }>(
      `SELECT id, provider, amount, unit, reason, created_at
       FROM budget_ledger ORDER BY created_at DESC LIMIT 40`,
    )
    return [...events.map((row) => ({
      id: row.id,
      provider: row.provider,
      kind: row.kind,
      amount: null,
      unit: null,
      code: row.code,
      message: row.message,
      createdAt: row.created_at,
    })), ...ledger.map((row) => ({
      id: row.id,
      provider: row.provider,
      kind: 'usage',
      amount: row.amount,
      unit: row.unit,
      code: null,
      message: row.reason,
      createdAt: row.created_at,
    }))].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40)
  }

  const openAiView = (): OpenAiAccountView => {
    const current = settings.get()
    const stored = secrets.has('openai')
    const key = stored ? secrets.read('openai') : null
    return {
      keyStored: stored,
      keyMask: key ? maskSecret(key) : null,
      store: stored ? secrets.location() : 'none',
      model: current.openaiImageModel,
      quality: current.openaiImageQuality,
      unitPriceUsd: current.openaiImagePriceUsd,
      spentUsd: spentFor(db, 'openai'),
      capabilities: openAiAdapter.capabilities(),
      imageGenerationWired: false,
    }
  }

  let lastLiveMuse: MuseAccountView | null = null

  const museView = (status: MuseLoginStatus, detail: string): MuseAccountView => {
    const current = settings.get()
    return {
      loginUrl: current.museLoginUrl,
      loggedInText: current.museLoggedInText,
      loggedOutText: current.museLoggedOutText,
      status,
      detail,
      capabilities: museAdapter.capabilities(),
      imageGenerationSupported: true,
    }
  }

  const rememberLiveMuse = (view: MuseAccountView): MuseAccountView => {
    lastLiveMuse = view
    return view
  }

  const rememberedMuse = (): MuseAccountView => {
    const current = settings.get()
    if (lastLiveMuse) {
      return {
        ...lastLiveMuse,
        loginUrl: current.museLoginUrl,
        loggedInText: current.museLoggedInText,
        loggedOutText: current.museLoggedOutText,
      }
    }
    if (current.museLastLoggedInAt) {
      return museView(
        'logged_in',
        `Đã kết nối (phiên ${current.museLastLoggedInAt}). Muse tạo ảnh trên trình duyệt theo thứ tự cảnh khi Create Video chạy.`,
      )
    }
    return museView(
      'login_required',
      'Chưa kết nối Muse. Bấm «Mở trang đăng nhập Muse», đăng nhập, rồi «Kiểm tra đăng nhập».',
    )
  }

  const runMuseCheck = async (options?: { show?: boolean }): Promise<Result<MuseAccountView>> => {
    try {
      const current = settings.get()
      const rules = resolveMuseSignalRules({
        loggedInText: current.museLoggedInText,
        loggedOutText: current.museLoggedOutText,
      })
      if (rules.usedDefaults) {
        settings.update({
          museLoggedInText: rules.loggedInText,
          museLoggedOutText: rules.loggedOutText,
        })
      }
      const show = options?.show === true
      const hadSession =
        current.museLastLoggedInAt.length > 0 || lastLiveMuse?.status === 'logged_in'
      await muse.open(current.museLoginUrl || 'https://muse.ai/', { show })
      const inspection = await muse.inspect({
        loggedInText: rules.loggedInText,
        loggedOutText: rules.loggedOutText,
      })
      const classified = classifyMuseSession({
        loaded: inspection.loaded,
        loggedInSignal: inspection.loggedInSignal,
        loggedOutSignal: inspection.loggedOutSignal,
        hasLoggedInRule: true,
        hasLoggedOutRule: true,
        hadSession,
      })
      let detail = classified.detail
      if (classified.status === 'logged_in' && !classified.inconclusive) {
        const marker = inspection.matchedIn || rules.loggedInText || 'Connected'
        detail = `ĐÃ KẾT NỐI với Muse. Thấy chữ “${marker}” trên trang.`
        settings.update({ museLastLoggedInAt: new Date().toISOString() })
      } else if (classified.status === 'logged_in' && classified.inconclusive) {
        detail = `${classified.detail} Sẽ tự xác nhận khi trang Muse ổn định — không báo mất kết nối.`
      } else if (classified.status === 'session_expired') {
        // Only reached when the page explicitly shows logout/login chrome.
        detail = `${classified.detail} Bấm «Mở trang đăng nhập Muse» rồi đăng nhập — ứng dụng sẽ tự nhận.`
      } else if (classified.status === 'login_required') {
        detail = `${classified.detail} Đăng nhập xong không cần bấm gì thêm nếu đang mở cửa sổ Muse.`
      }
      const view = rememberLiveMuse(museView(classified.status, detail))
      // Avoid flooding history with inconclusive poll noise.
      if (!classified.inconclusive) {
        record('muse', 'browser.login', classified.status, detail, classified.status === 'logged_in')
      }
      logger.info('providers', 'muse login checked', {
        status: classified.status,
        matchedIn: inspection.matchedIn ?? '',
        matchedOut: inspection.matchedOut ?? '',
        inconclusive: Boolean(classified.inconclusive),
        show,
      })
      return { ok: true, data: view }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      logger.error('providers', 'muse login check failed', { message })
      const fallback = rememberLiveMuse(
        museView(
          'login_required',
          `Không kiểm tra được Muse (${message}). Bấm «Mở trang đăng nhập Muse» rồi thử lại.`,
        ),
      )
      return { ok: true, data: fallback }
    }
  }

  const requireKey = (): Result<string> => {
    const key = secrets.read('openai')
    if (!key) {
      return { ok: false, error: { code: 'validation', message: 'Chưa có API key OpenAI.' } }
    }
    return { ok: true, data: key }
  }

  const finishOpenAi = (kind: string, check: OpenAiCheck): Result<OpenAiCheck> => {
    record('openai', kind, check.code, check.message, check.code === 'ok')
    logger.info('providers', 'openai check finished', { kind, code: check.code })
    return { ok: true, data: check }
  }

  const desk = (): ProviderDesk => {
    const current = settings.get()
    return {
      openai: openAiView(),
      muse: rememberedMuse(),
      history: history(),
      imageProviderMode: (current.imageProviderMode ?? 'openai_then_muse') as ImageProviderMode,
    }
  }

  return {
    get() {
      return desk()
    },
    setOpenAiKey(key) {
      const stored = storeOpenAiKey(secrets, logger, key)
      if (!stored.ok) return stored
      const mask = openAiView().keyMask ?? '••••'
      return { ok: true, data: { stored: true, keyMask: mask } }
    },
    clearOpenAiKey() {
      return clearOpenAiKey(secrets, logger)
    },
    saveOpenAiConfig(payload) {
      const saved = settings.update(payload)
      if (!saved.ok) return saved
      logger.info('providers', 'openai config saved', {
        model: saved.data.settings.openaiImageModel,
        quality: saved.data.settings.openaiImageQuality,
      })
      return { ok: true, data: openAiView() }
    },
    saveImageProviderMode(mode) {
      const saved = settings.update({ imageProviderMode: mode })
      if (!saved.ok) return saved
      logger.info('providers', 'image provider mode saved', { mode: saved.data.settings.imageProviderMode })
      return { ok: true, data: desk() }
    },
    async testOpenAiConnection() {
      const key = requireKey()
      if (!key.ok) return key
      const check = await checkOpenAiConnection(openai, key.data)
      return finishOpenAi('account.test', check)
    },
    async testOpenAiImageApi() {
      const key = requireKey()
      if (!key.ok) return key
      const current = settings.get()
      const check = await checkOpenAiImageModel(openai, key.data, current.openaiImageModel, current.openaiImageQuality)
      return finishOpenAi('image.api', check)
    },
    async testOpenAiImageGeneration() {
      const key = requireKey()
      if (!key.ok) return key
      const current = settings.get()
      const routing = loadImageRouting(null)
      const generator = createOpenAiImageGenerator(routing)
      const path = '/v1/images/generations'
      logger.info('providers', 'openai real image generation test', {
        model: current.openaiImageModel,
        quality: current.openaiImageQuality,
        size: routing.openai.size,
      })
      const generated = await generator.generate({
        prompt:
          'Simple flat test illustration of a blue circle on white background, no text, no watermark, 16:9 composition.',
        model: current.openaiImageModel,
        quality: current.openaiImageQuality,
        apiKey: key.data,
        size: routing.openai.size,
        estimatedCost: current.openaiImagePriceUsd,
      })
      if (!generated.ok) {
        const check: OpenAiCheck = {
          code: generated.code,
          message: `Tạo ảnh thật thất bại: ${generated.message}`,
          path,
          generationRequested: true,
          imageSaved: false,
          imagePath: null,
          imageBytes: null,
        }
        return finishOpenAi('image.generate', check)
      }
      const dir = join(current.dataDir, 'provider-tests', 'openai')
      mkdirSync(dir, { recursive: true })
      const target = join(dir, `probe-${Date.now()}.png`)
      const download = createImageDownloader()
      const saved = await download.save({
        targetPath: target,
        bytes: generated.image.bytes,
        url: generated.image.url,
        timeoutMs: routing.download.timeoutMs,
        maxBytes: routing.download.maxBytes,
      })
      if (!saved.ok) {
        const check: OpenAiCheck = {
          code: 'download',
          message: `API trả ảnh nhưng không lưu được file: ${saved.message}`,
          path,
          generationRequested: true,
          imageSaved: false,
          imagePath: null,
          imageBytes: null,
        }
        return finishOpenAi('image.generate', check)
      }
      const { readFileSync } = await import('node:fs')
      const bytes = new Uint8Array(readFileSync(target))
      if (!validateImageBytes(bytes, routing.validation.minBytes)) {
        const check: OpenAiCheck = {
          code: 'invalid_image',
          message: 'File ảnh thử không vượt kiểm tra PNG/JPEG/WEBP.',
          path,
          generationRequested: true,
          imageSaved: false,
          imagePath: target,
          imageBytes: bytes.byteLength,
        }
        return finishOpenAi('image.generate', check)
      }
      const check: OpenAiCheck = {
        code: 'ok',
        message: `Đã tạo và lưu ảnh thử thật (${bytes.byteLength} bytes). Model ${current.openaiImageModel}.`,
        path,
        generationRequested: true,
        imageSaved: true,
        imagePath: target,
        imageBytes: bytes.byteLength,
      }
      return finishOpenAi('image.generate', check)
    },
    async openOpenAiKeyPage() {
      await openaiBrowser.openApiKeysPage()
      logger.info('providers', 'openai api keys page opened', { url: OPENAI_API_KEYS_URL })
      return { ok: true, data: { url: OPENAI_API_KEYS_URL } }
    },
    importOpenAiKeyFromClipboard() {
      let raw = ''
      try {
        raw = readClipboard().trim()
      } catch {
        return { ok: false, error: { code: 'unavailable', message: 'Không đọc được clipboard.' } }
      }
      // Accept a bare key or text that contains a sk-... token the user copied from the official page.
      const match = raw.match(/\b(sk-[A-Za-z0-9_-]{16,})\b/)
      const key = match?.[1] ?? raw
      const stored = storeOpenAiKey(secrets, logger, key)
      if (!stored.ok) {
        return {
          ok: false,
          error: {
            code: 'validation',
            message:
              'Clipboard không có API key hợp lệ. Hãy Create new secret key trên platform.openai.com, Copy, rồi bấm Dán key từ clipboard.',
          },
        }
      }
      const mask = openAiView().keyMask ?? '••••'
      logger.info('providers', 'openai key imported from clipboard')
      return { ok: true, data: { stored: true, keyMask: mask } }
    },
    saveMuseSignals(payload) {
      const saved = settings.update(payload)
      if (!saved.ok) return saved
      logger.info('providers', 'muse signals saved')
      return { ok: true, data: rememberedMuse() }
    },
    async openMuseLogin() {
      const current = settings.get()
      await muse.open(current.museLoginUrl, { show: true })
      logger.info('providers', 'muse login window opened')
      // Auto-detect if the profile is already logged in.
      return runMuseCheck({ show: false })
    },
    async reopenMuseLogin() {
      const current = settings.get()
      await muse.reopen(current.museLoginUrl, { show: true })
      logger.info('providers', 'muse login window reopened')
      return runMuseCheck({ show: false })
    },
    async checkMuseLogin(options) {
      return runMuseCheck({ show: options?.show === true })
    },
    async clearMuseSession() {
      await muse.clearLocalSession()
      settings.update({ museLastLoggedInAt: '' })
      lastLiveMuse = null
      logger.info('providers', 'muse local session cleared')
      return {
        ok: true,
        data: rememberLiveMuse(
          museView(
            'login_required',
            'Đã xóa session Muse của ứng dụng. Cookie trình duyệt cá nhân không bị đụng tới.',
          ),
        ),
      }
    },
  }
}
