import type { AppSettings, Result, SettingsPatch, ThemeName } from './types'

export function fail(message: string): Result<never> {
  return { ok: false, error: { code: 'validation', message } }
}

export function validateProjectDraft(input: {
  name: unknown
  idea: unknown
}): Result<{ name: string; idea: string }> {
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    return fail('Nhập tên project.')
  }
  const name = input.name.trim()
  if (name.length > 80) return fail('Tên project tối đa 80 ký tự.')
  if (typeof input.idea !== 'string') return fail('Ý tưởng không hợp lệ.')
  const idea = input.idea.trim()
  if (idea.length > 4000) return fail('Ý tưởng tối đa 4000 ký tự.')
  return { ok: true, data: { name, idea } }
}

export function validateId(id: unknown, label: string): Result<string> {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(id)) {
    return fail(`${label} không hợp lệ.`)
  }
  return { ok: true, data: id }
}

export function validateOpenAiKey(key: unknown): Result<string> {
  if (typeof key !== 'string') return fail('API key không hợp lệ.')
  const trimmed = key.trim()
  if (/\s/.test(trimmed) || trimmed.length < 20 || trimmed.length > 200) {
    return fail('API key cần từ 20 đến 200 ký tự và không chứa khoảng trắng.')
  }
  return { ok: true, data: trimmed }
}

function toolPath(value: unknown, label: string): Result<string> {
  if (typeof value !== 'string') return fail(`${label} không hợp lệ.`)
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 260 || /[\r\n\0]/.test(trimmed)) {
    return fail(`${label} không hợp lệ.`)
  }
  return { ok: true, data: trimmed }
}

function cap(value: unknown, label: string): Result<number> {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    return fail(`${label} phải là số từ 0 đến 1000000.`)
  }
  return { ok: true, data: Math.round(value * 100) / 100 }
}

function loopbackHttpUrl(value: unknown, label: string, examplePort: string): Result<string> {
  if (typeof value !== 'string') return fail(`URL ${label} không hợp lệ.`)
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return fail(`URL ${label} không hợp lệ.`)
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'http:' || !loopback || url.username || url.password) {
    return fail(`${label} chỉ nhận http://127.0.0.1 hoặc http://localhost.`)
  }
  if (!url.port) return fail(`Nhập cổng ${label}, ví dụ :${examplePort}.`)
  url.search = ''
  url.hash = ''
  url.pathname = ''
  return { ok: true, data: url.origin }
}

function voicevoxUrl(value: unknown): Result<string> {
  return loopbackHttpUrl(value, 'VOICEVOX', '50021')
}

function gptSovitsUrl(value: unknown): Result<string> {
  return loopbackHttpUrl(value, 'GPT-SoVITS', '9880')
}

function optionalText(value: unknown, label: string, max: number): Result<string> {
  if (typeof value !== 'string') return fail(`${label} không hợp lệ.`)
  const trimmed = value.trim()
  if (trimmed.length > max || /[\r\n\0]/.test(value)) return fail(`${label} tối đa ${max} ký tự.`)
  return { ok: true, data: trimmed }
}

function httpsPage(value: unknown, label: string): Result<string> {
  if (typeof value !== 'string') return fail(`${label} không hợp lệ.`)
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return fail(`${label} không hợp lệ.`)
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) {
    return fail(`${label} phải là địa chỉ https công khai, không kèm mật khẩu.`)
  }
  url.hash = ''
  return { ok: true, data: url.toString() }
}

function imageModel(value: unknown): Result<string> {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(value.trim())) {
    return fail('Tên model chỉ gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang.')
  }
  return { ok: true, data: value.trim() }
}

function imageQuality(value: unknown): Result<'high' | 'medium' | 'low'> {
  if (value !== 'high' && value !== 'medium' && value !== 'low') {
    return fail('Chất lượng chỉ nhận high, medium hoặc low.')
  }
  return { ok: true, data: value }
}

function theme(value: unknown): Result<ThemeName> {
  if (value !== 'dark' && value !== 'light') return fail('Giao diện chỉ nhận dark hoặc light.')
  return { ok: true, data: value }
}

export function validateSettingsPatch(input: unknown): Result<SettingsPatch> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return fail('Cấu hình không hợp lệ.')
  }
  const source = input as Record<string, unknown>
  const patch: SettingsPatch = {}
  if ('theme' in source) {
    const parsed = theme(source.theme)
    if (!parsed.ok) return parsed
    patch.theme = parsed.data
  }
  if ('ffmpegPath' in source) {
    const parsed = toolPath(source.ffmpegPath, 'Đường dẫn FFmpeg')
    if (!parsed.ok) return parsed
    patch.ffmpegPath = parsed.data
  }
  if ('ffprobePath' in source) {
    const parsed = toolPath(source.ffprobePath, 'Đường dẫn FFprobe')
    if (!parsed.ok) return parsed
    patch.ffprobePath = parsed.data
  }
  if ('pythonPath' in source) {
    const parsed = toolPath(source.pythonPath, 'Đường dẫn Python')
    if (!parsed.ok) return parsed
    patch.pythonPath = parsed.data
  }
  if ('voicevoxUrl' in source) {
    const parsed = voicevoxUrl(source.voicevoxUrl)
    if (!parsed.ok) return parsed
    patch.voicevoxUrl = parsed.data
  }
  if ('gptSovitsUrl' in source) {
    const parsed = gptSovitsUrl(source.gptSovitsUrl)
    if (!parsed.ok) return parsed
    patch.gptSovitsUrl = parsed.data
  }
  if ('openaiMonthlyCapUsd' in source) {
    const parsed = cap(source.openaiMonthlyCapUsd, 'Hạn mức OpenAI')
    if (!parsed.ok) return parsed
    patch.openaiMonthlyCapUsd = parsed.data
  }
  if ('museMonthlyCapCredits' in source) {
    const parsed = cap(source.museMonthlyCapCredits, 'Hạn mức Muse')
    if (!parsed.ok) return parsed
    patch.museMonthlyCapCredits = parsed.data
  }
  if ('totalMonthlyCapUsd' in source) {
    const parsed = cap(source.totalMonthlyCapUsd, 'Tổng ngân sách tháng')
    if (!parsed.ok) return parsed
    patch.totalMonthlyCapUsd = parsed.data
  }
  if ('globalImageCap' in source) {
    const parsed = cap(source.globalImageCap, 'Hạn mức ảnh')
    if (!parsed.ok) return parsed
    patch.globalImageCap = parsed.data
  }
  if ('openaiImageModel' in source) {
    const parsed = imageModel(source.openaiImageModel)
    if (!parsed.ok) return parsed
    patch.openaiImageModel = parsed.data
  }
  if ('openaiImageQuality' in source) {
    const parsed = imageQuality(source.openaiImageQuality)
    if (!parsed.ok) return parsed
    patch.openaiImageQuality = parsed.data
  }
  if ('openaiImagePriceUsd' in source) {
    const parsed = cap(source.openaiImagePriceUsd, 'Đơn giá ảnh OpenAI')
    if (!parsed.ok) return parsed
    patch.openaiImagePriceUsd = parsed.data
  }
  if ('imageProviderMode' in source) {
    const mode = source.imageProviderMode
    if (
      mode !== 'openai_then_muse' &&
      mode !== 'muse_then_openai' &&
      mode !== 'openai_only' &&
      mode !== 'muse_only'
    ) {
      return fail('Chế độ ưu tiên provider ảnh không hợp lệ.')
    }
    patch.imageProviderMode = mode
  }
  if ('museLoginUrl' in source) {
    const parsed = httpsPage(source.museLoginUrl, 'URL Muse')
    if (!parsed.ok) return parsed
    patch.museLoginUrl = parsed.data
  }
  if ('museLoggedInText' in source) {
    const parsed = optionalText(source.museLoggedInText, 'Tín hiệu đã đăng nhập', 120)
    if (!parsed.ok) return parsed
    patch.museLoggedInText = parsed.data
  }
  if ('museLoggedOutText' in source) {
    const parsed = optionalText(source.museLoggedOutText, 'Tín hiệu chưa đăng nhập', 120)
    if (!parsed.ok) return parsed
    patch.museLoggedOutText = parsed.data
  }
  if ('museLastLoggedInAt' in source) {
    const parsed = optionalText(source.museLastLoggedInAt, 'Mốc đăng nhập Muse', 40)
    if (!parsed.ok) return parsed
    patch.museLastLoggedInAt = parsed.data
  }
  return { ok: true, data: patch }
}

export function defaultSettings(dataDir: string): AppSettings {
  return {
    theme: 'dark',
    ffmpegPath: 'ffmpeg',
    ffprobePath: 'ffprobe',
    pythonPath: 'python',
    voicevoxUrl: 'http://127.0.0.1:50021',
    gptSovitsUrl: 'http://127.0.0.1:9880',
    openaiMonthlyCapUsd: 0,
    museMonthlyCapCredits: 0,
    totalMonthlyCapUsd: 0,
    globalImageCap: 0,
    openaiImageModel: 'gpt-image-1',
    openaiImageQuality: 'high',
    openaiImagePriceUsd: 0,
    imageProviderMode: 'openai_then_muse',
    museLoginUrl: 'https://muse.ai',
    museLoggedInText: 'Connected',
    museLoggedOutText: 'Log in or create an account',
    museLastLoggedInAt: '',
    dataDir,
  }
}
