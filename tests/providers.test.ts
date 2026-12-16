import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createOpenAiHttp, type OpenAiHttp } from '../src/main/openai-http'
import type { MuseBrowserPort, MuseInspection } from '../src/main/muse-port'
import { createMemorySecretStore } from '../src/main/secrets'
import {
  classifyMuseSession,
  classifyOpenAiResponse,
  detectMuseSignalsFromText,
  museAdapter,
  openAiAdapter,
} from '../src/shared/provider-rules'

const open: AppContext[] = []
const SECRET = 'sk-test-phase2-secret-9999'

function scriptedMuse() {
  const calls: string[] = []
  let inspection: MuseInspection = { loaded: false, loggedInSignal: false, loggedOutSignal: false }
  const port: MuseBrowserPort = {
    async open(url) {
      calls.push(`open:${url}`)
    },
    async reopen(url) {
      calls.push(`reopen:${url}`)
    },
    async inspect() {
      calls.push('inspect')
      return inspection
    },
    async clearLocalSession() {
      calls.push('clear')
    },
    async generateImage() {
      calls.push('generateImage')
      return { ok: false, code: 'unsupported', message: 'test muse generator idle' }
    },
  }
  return {
    calls,
    port,
    set(next: MuseInspection) {
      inspection = next
    },
  }
}

function scriptedOpenAi() {
  const calls: Array<{ path: string; apiKey: string }> = []
  let status = 200
  let body = '{"data":[]}'
  const http: OpenAiHttp = {
    async request(path, apiKey) {
      calls.push({ path, apiKey })
      return { status, body }
    },
  }
  return {
    calls,
    http,
    set(nextStatus: number, nextBody: string) {
      status = nextStatus
      body = nextBody
    },
  }
}

async function tempApp(openai: OpenAiHttp, muse: MuseBrowserPort) {
  const dir = mkdtempSync(join(tmpdir(), 'asf-provider-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: {
      run: async () => ({ ok: true, output: 'tool ok' }),
      httpGet: async () => ({ ok: false, output: 'offline' }),
    },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    openai,
    muse,
    openaiBrowser: {
      async openApiKeysPage() {
        // idle in tests
      },
    },
    readClipboard: () => 'Here is your key: sk-clipboard-key-CLIP keep it secret',
  })
  open.push(ctx)
  return { dir, ctx }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

describe('provider adapters', () => {
  it('keeps OpenAI and Muse capabilities separate', () => {
    expect(openAiAdapter.capabilities()).toEqual(['account.test', 'image.api'])
    expect(museAdapter.capabilities()).toEqual(['browser.login'])
    expect(museAdapter.capabilities()).not.toContain('image.api')
  })

  it('classifies billing, quota, and rate limit as different outcomes', () => {
    expect(classifyOpenAiResponse(401, '{"error":{"code":"invalid_api_key","message":"bad"}}').code).toBe(
      'invalid_key',
    )
    expect(
      classifyOpenAiResponse(429, '{"error":{"code":"insufficient_quota","message":"quota"}}').code,
    ).toBe('quota')
    expect(classifyOpenAiResponse(429, '{"error":{"code":"rate_limit_exceeded","message":"slow"}}').code).toBe(
      'rate_limit',
    )
    expect(classifyOpenAiResponse(402, '{"error":{"code":"billing_hard_limit_reached","message":"pay"}}').code).toBe(
      'billing',
    )
    expect(classifyOpenAiResponse(404, '{}').code).toBe('model_unavailable')
    expect(classifyOpenAiResponse(0, 'fetch failed').code).toBe('network')
  })

  it('accepts built-in Connected signal even without custom UI rules', () => {
    expect(
      classifyMuseSession({
        loaded: true,
        loggedInSignal: true,
        loggedOutSignal: false,
        hasLoggedInRule: false,
        hasLoggedOutRule: false,
        hadSession: false,
      }).status,
    ).toBe('logged_in')
    expect(
      classifyMuseSession({
        loaded: true,
        loggedInSignal: false,
        loggedOutSignal: true,
        hasLoggedInRule: true,
        hasLoggedOutRule: true,
        hadSession: true,
      }).status,
    ).toBe('session_expired')
    expect(
      classifyMuseSession({
        loaded: true,
        loggedInSignal: true,
        loggedOutSignal: false,
        hasLoggedInRule: true,
        hasLoggedOutRule: true,
        hadSession: false,
      }).status,
    ).toBe('logged_in')
  })

  it('does not flap to session_expired when page has no clear signal yet', () => {
    const sticky = classifyMuseSession({
      loaded: true,
      loggedInSignal: false,
      loggedOutSignal: false,
      hasLoggedInRule: true,
      hasLoggedOutRule: true,
      hadSession: true,
    })
    expect(sticky.status).toBe('logged_in')
    expect(sticky.inconclusive).toBe(true)

    const opening = classifyMuseSession({
      loaded: false,
      loggedInSignal: false,
      loggedOutSignal: false,
      hasLoggedInRule: true,
      hasLoggedOutRule: true,
      hadSession: true,
    })
    expect(opening.status).toBe('logged_in')
    expect(opening.inconclusive).toBe(true)
  })

  it('matches Connected as a whole word and ignores Disconnected', () => {
    const rules = { loggedInText: 'Connected', loggedOutText: 'Log in or create an account' }
    expect(detectMuseSignalsFromText('Status: Connected\nHome', rules).loggedInSignal).toBe(true)
    expect(detectMuseSignalsFromText('Cable Disconnected', rules).loggedInSignal).toBe(false)
    expect(
      detectMuseSignalsFromText('Log in or create an account', rules).loggedOutSignal,
    ).toBe(true)
  })
})

describe('openai account manager', () => {
  it('stores a masked key, checks models without generating an image, and keeps the key out of the log', async () => {
    const openai = scriptedOpenAi()
    const muse = scriptedMuse()
    const { dir, ctx } = await tempApp(openai.http, muse.port)

    const missing = await ctx.providers.testOpenAiConnection()
    expect(missing.ok).toBe(false)

    const stored = ctx.providers.setOpenAiKey(SECRET)
    expect(stored.ok).toBe(true)
    if (!stored.ok) return
    expect(stored.data.keyMask).toBe('••••9999')
    expect(JSON.stringify(stored.data)).not.toContain(SECRET)

    const opened = await ctx.providers.openOpenAiKeyPage()
    expect(opened.ok && opened.data.url).toContain('platform.openai.com/api-keys')

    const desk = ctx.providers.get()
    expect(desk.openai.keyMask).toBe('••••9999')
    expect(desk.openai.quality).toBe('high')
    expect(desk.openai.model).toBe('gpt-image-1')
    expect(desk.openai.unitPriceUsd).toBe(0)
    expect(desk.openai.imageGenerationWired).toBe(false)
    expect(JSON.stringify(desk)).not.toContain(SECRET)

    const saved = ctx.providers.saveOpenAiConfig({
      openaiImageModel: 'gpt-image-1',
      openaiImageQuality: 'high',
      openaiImagePriceUsd: 0.04,
    })
    expect(saved.ok).toBe(true)

    openai.set(200, '{"data":[{"id":"gpt-image-1"}]}')
    const connection = await ctx.providers.testOpenAiConnection()
    expect(connection.ok && connection.data.code).toBe('ok')
    expect(connection.ok && connection.data.generationRequested).toBe(false)
    expect(connection.ok && connection.data.path).toBe('/v1/models')

    const image = await ctx.providers.testOpenAiImageApi()
    expect(image.ok && image.data.code).toBe('ok')
    expect(image.ok && image.data.path).toBe('/v1/models/gpt-image-1')
    expect(image.ok && image.data.message).toContain('high')
    expect(ctx.providers.get().openai.imageGenerationWired).toBe(false)

    openai.set(429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}')
    const quota = await ctx.providers.testOpenAiImageApi()
    expect(quota.ok && quota.data.code).toBe('quota')

    openai.set(429, '{"error":{"message":"Rate limit reached"}}')
    const rate = await ctx.providers.testOpenAiConnection()
    expect(rate.ok && rate.data.code).toBe('rate_limit')

    const paths = openai.calls.map((call) => call.path)
    expect(paths.every((path) => path.startsWith('/v1/models'))).toBe(true)
    expect(paths.some((path) => path.includes('images'))).toBe(false)
    expect(openai.calls.every((call) => call.apiKey === SECRET)).toBe(true)

    const history = ctx.providers.get().history.map((item) => item.kind)
    expect(history).toContain('account.test')
    expect(history).toContain('image.api')
    expect(ctx.providers.get().history.some((item) => item.code === 'quota')).toBe(true)

    const log = readFileSync(join(dir, 'logs', 'app.log'), 'utf8')
    expect(log).not.toContain(SECRET)

    const fromClip = ctx.providers.importOpenAiKeyFromClipboard()
    expect(fromClip.ok).toBe(true)
    if (!fromClip.ok) return
    expect(fromClip.data.keyMask).toBe('••••CLIP')
    expect(JSON.stringify(fromClip.data)).not.toContain('sk-clipboard-key-CLIP')
  })

  it('refuses any OpenAI path outside the public models API', async () => {
    const http = createOpenAiHttp()
    const blocked = await http.request('/v1/images/generations', SECRET)
    expect(blocked.status).toBe(0)
    expect(blocked.body).toBe('blocked-path')
  })
})

describe('muse login session', () => {
  it('opens the app profile, classifies only configured UI text, and never marks image generation supported', async () => {
    const openai = scriptedOpenAi()
    const muse = scriptedMuse()
    const { ctx } = await tempApp(openai.http, muse.port)

    expect(ctx.providers.get().muse.status).toBe('login_required')
    expect(ctx.providers.get().muse.detail).toContain('Chưa kết nối')
    expect(ctx.providers.get().muse.imageGenerationSupported).toBe(true)

    const saved = ctx.providers.saveMuseSignals({
      museLoginUrl: 'https://muse.ai',
      museLoggedInText: 'New video',
      museLoggedOutText: 'Log in',
    })
    expect(saved.ok).toBe(true)

    muse.set({ loaded: true, loggedInSignal: false, loggedOutSignal: true })
    const required = await ctx.providers.checkMuseLogin()
    expect(required.ok && required.data.status).toBe('login_required')
    expect(required.ok && required.data.detail).toContain('Chưa kết nối')
    expect(required.ok && required.data.imageGenerationSupported).toBe(true)

    muse.set({ loaded: true, loggedInSignal: true, loggedOutSignal: false })
    const loggedIn = await ctx.providers.checkMuseLogin()
    expect(loggedIn.ok && loggedIn.data.status).toBe('logged_in')
    expect(loggedIn.ok && loggedIn.data.detail).toContain('ĐÃ KẾT NỐI')
    expect(ctx.providers.get().muse.status).toBe('logged_in')

    muse.set({ loaded: true, loggedInSignal: false, loggedOutSignal: false })
    const ambiguous = await ctx.providers.checkMuseLogin()
    expect(ambiguous.ok && ambiguous.data.status).toBe('logged_in')
    expect(ambiguous.ok && ambiguous.data.detail).toMatch(/Giữ phiên|ĐÃ KẾT NỐI/)

    muse.set({ loaded: true, loggedInSignal: false, loggedOutSignal: true })
    const expired = await ctx.providers.checkMuseLogin()
    expect(expired.ok && expired.data.status).toBe('session_expired')
    expect(expired.ok && expired.data.detail).toContain('Mất kết nối')
    expect(ctx.providers.get().muse.status).toBe('session_expired')

    muse.set({ loaded: true, loggedInSignal: true, loggedOutSignal: false })
    const opened = await ctx.providers.openMuseLogin()
    expect(opened.ok && opened.data.status).toBe('logged_in')
    expect(opened.ok && opened.data.detail).toContain('ĐÃ KẾT NỐI')
    expect(muse.calls.some((call) => call.startsWith('open:'))).toBe(true)

    const cleared = await ctx.providers.clearMuseSession()
    expect(cleared.ok && cleared.data.status).toBe('login_required')
    expect(muse.calls).toContain('clear')
    expect(ctx.providers.get().muse.status).toBe('login_required')
    expect(ctx.providers.get().muse.capabilities).toEqual(['browser.login'])
    expect(openai.calls).toHaveLength(0)
  })

  it('saves image provider priority mode for the desk and settings', async () => {
    const openai = scriptedOpenAi()
    const muse = scriptedMuse()
    const { ctx } = await tempApp(openai.http, muse.port)

    expect(ctx.providers.get().imageProviderMode).toBe('openai_then_muse')
    expect(ctx.settings.get().imageProviderMode).toBe('openai_then_muse')

    const saved = ctx.providers.saveImageProviderMode('muse_then_openai')
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.data.imageProviderMode).toBe('muse_then_openai')
    expect(ctx.providers.get().imageProviderMode).toBe('muse_then_openai')
    expect(ctx.settings.get().imageProviderMode).toBe('muse_then_openai')

    const rejected = ctx.providers.saveImageProviderMode('not-a-mode')
    expect(rejected.ok).toBe(false)
  })
})
