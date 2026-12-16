import { redactText } from './redact'

export type OpenAiAccountCode =
  | 'ok'
  | 'missing_key'
  | 'invalid_key'
  | 'billing'
  | 'quota'
  | 'rate_limit'
  | 'network'
  | 'server'
  | 'model_unavailable'

export type MuseLoginStatus = 'logged_in' | 'login_required' | 'session_expired'

export type ProviderCapability = 'account.test' | 'image.api' | 'browser.login'

export interface ProviderAdapter {
  readonly id: 'openai' | 'muse'
  readonly label: string
  capabilities(): readonly ProviderCapability[]
}

export const openAiAdapter: ProviderAdapter = {
  id: 'openai',
  label: 'OpenAI',
  capabilities: () => ['account.test', 'image.api'],
}

export const museAdapter: ProviderAdapter = {
  id: 'muse',
  label: 'Muse AI',
  capabilities: () => ['browser.login'],
}

export interface OpenAiErrorFields {
  type: string
  code: string
  message: string
}

export function readOpenAiError(body: string): OpenAiErrorFields {
  try {
    const parsed = JSON.parse(body) as { error?: { type?: unknown; code?: unknown; message?: unknown } }
    return {
      type: typeof parsed.error?.type === 'string' ? parsed.error.type : '',
      code: typeof parsed.error?.code === 'string' ? parsed.error.code : '',
      message: typeof parsed.error?.message === 'string' ? parsed.error.message : '',
    }
  } catch {
    return { type: '', code: '', message: '' }
  }
}

export function classifyOpenAiResponse(
  status: number,
  body: string,
): { code: OpenAiAccountCode; message: string } {
  const fields = readOpenAiError(body)
  const blob = `${fields.type} ${fields.code} ${fields.message}`.toLowerCase()
  const detail = fields.message ? ` ${redactText(fields.message).slice(0, 180)}` : ''

  if (status === 0 || blob.includes('fetch failed') || blob.includes('network')) {
    return { code: 'network', message: `Không kết nối được api.openai.com.${detail}` }
  }
  if (status === 401 || blob.includes('invalid_api_key') || blob.includes('incorrect api key')) {
    return { code: 'invalid_key', message: `API key bị từ chối. Đăng nhập ChatGPT trên web không thay key này.${detail}` }
  }
  if (blob.includes('insufficient_quota')) {
    return { code: 'quota', message: `OpenAI báo hết quota.${detail}` }
  }
  if (
    status === 402 ||
    blob.includes('billing') ||
    blob.includes('payment') ||
    blob.includes('hard_limit') ||
    blob.includes('insufficient_funds')
  ) {
    return { code: 'billing', message: `OpenAI báo lỗi thanh toán hoặc hạn mức billing.${detail}` }
  }
  if (status === 429) {
    return { code: 'rate_limit', message: `OpenAI giới hạn tần suất. Đây không phải lỗi hết quota.${detail}` }
  }
  if (status === 404) {
    return { code: 'model_unavailable', message: `Model không có trên key này.${detail}` }
  }
  if (status === 403) {
    return { code: 'model_unavailable', message: `Key không được phép dùng model này.${detail}` }
  }
  if (status >= 500) {
    return { code: 'server', message: `OpenAI trả lỗi máy chủ ${status}.${detail}` }
  }
  if (status === 200) {
    return { code: 'ok', message: 'OpenAI chấp nhận API key.' }
  }
  return { code: 'server', message: `OpenAI trả HTTP ${status}.${detail}` }
}

/** Built-in Muse.ai markers so users do not need to hand-configure UI text. */
export const MUSE_DEFAULT_LOGGED_IN_TEXT = 'Connected'
export const MUSE_DEFAULT_LOGGED_OUT_TEXT = 'Log in or create an account'
export const MUSE_BUILTIN_LOGGED_IN = [
  'Connected',
  'Log out',
  'Sign out',
  'New video',
  'Connected apps',
] as const
export const MUSE_BUILTIN_LOGGED_OUT = [
  'Log in or create an account',
  'Enter your code to log in',
  'Mobile number or email',
  'mobile phone number or email',
] as const

export function resolveMuseSignalRules(input: {
  loggedInText: string
  loggedOutText: string
}): { loggedInText: string; loggedOutText: string; usedDefaults: boolean } {
  const loggedInText = input.loggedInText.trim() || MUSE_DEFAULT_LOGGED_IN_TEXT
  const loggedOutText = input.loggedOutText.trim() || MUSE_DEFAULT_LOGGED_OUT_TEXT
  return {
    loggedInText,
    loggedOutText,
    usedDefaults: !input.loggedInText.trim() || !input.loggedOutText.trim(),
  }
}

function findMarker(text: string, markers: readonly string[]): string {
  const lower = text.toLowerCase()
  for (const marker of markers) {
    const needle = marker.trim()
    if (!needle) continue
    const target = needle.toLowerCase()
    // Avoid "Disconnected" matching "Connected", "Logout" still matches "Log out" via separate markers.
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    const pattern = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i')
    if (pattern.test(lower)) return marker
  }
  return ''
}

export function detectMuseSignalsFromText(
  pageText: string,
  rules: { loggedInText: string; loggedOutText: string },
): { loggedInSignal: boolean; loggedOutSignal: boolean; matchedIn: string; matchedOut: string } {
  const text = pageText || ''
  const customIn = rules.loggedInText.trim()
  const customOut = rules.loggedOutText.trim()
  const matchedIn =
    (customIn && findMarker(text, [customIn]) ? customIn : '') ||
    findMarker(text, MUSE_BUILTIN_LOGGED_IN)
  const matchedOut =
    (customOut && findMarker(text, [customOut]) ? customOut : '') ||
    findMarker(text, MUSE_BUILTIN_LOGGED_OUT)
  // Prefer logged-in markers when both families appear (header Log in link, etc.).
  if (matchedIn && matchedOut) {
    return { loggedInSignal: true, loggedOutSignal: false, matchedIn, matchedOut }
  }
  return {
    loggedInSignal: Boolean(matchedIn),
    loggedOutSignal: Boolean(matchedOut) && !matchedIn,
    matchedIn,
    matchedOut,
  }
}

export function classifyMuseSession(input: {
  loaded: boolean
  loggedInSignal: boolean
  loggedOutSignal: boolean
  hasLoggedInRule: boolean
  hasLoggedOutRule: boolean
  hadSession: boolean
}): { status: MuseLoginStatus; detail: string; inconclusive?: boolean } {
  if (!input.loaded) {
    // Avoid flapping to "mất kết nối" while the Muse window is still opening.
    if (input.hadSession) {
      return {
        status: 'logged_in',
        detail: 'Giữ phiên Muse trước đó — cửa sổ chưa tải xong để xác nhận lại.',
        inconclusive: true,
      }
    }
    return {
      status: 'login_required',
      detail: 'Chưa mở được trang Muse trong cửa sổ của ứng dụng. Bấm «Mở trang đăng nhập Muse».',
    }
  }
  if (input.loggedInSignal && input.loggedOutSignal) {
    return {
      status: 'login_required',
      detail: 'Cả hai tín hiệu đăng nhập / chưa đăng nhập cùng xuất hiện. Chỉnh lại câu chữ cho khác nhau.',
    }
  }
  if (input.loggedInSignal) {
    return {
      status: 'logged_in',
      detail: input.hasLoggedInRule
        ? 'Đã kết nối Muse — thấy tín hiệu đăng nhập trên trang.'
        : `Đã kết nối Muse — thấy chữ “${MUSE_DEFAULT_LOGGED_IN_TEXT}”.`,
    }
  }
  if (input.loggedOutSignal) {
    return input.hadSession
      ? {
          status: 'session_expired',
          detail: 'Mất kết nối — trang Muse đang yêu cầu đăng nhập lại (phiên trước đã hết).',
        }
      : {
          status: 'login_required',
          detail: 'Chưa kết nối — trang Muse đang hiện màn hình đăng nhập.',
        }
  }
  // No clear signal: SPA mid-load / wrong tab. Never demote a known session on silence alone.
  if (input.hadSession) {
    return {
      status: 'logged_in',
      detail: 'Giữ phiên Muse trước đó — trang chưa hiện tín hiệu rõ (đang tải hoặc đổi màn hình).',
      inconclusive: true,
    }
  }
  return {
    status: 'login_required',
    detail: 'Chưa kết nối — chưa thấy tín hiệu đăng nhập trên trang Muse.',
    inconclusive: true,
  }
}

export function maskSecret(value: string): string {
  if (value.length < 8) return '••••'
  return `••••${value.slice(-4)}`
}

export const MUSE_STATUS_LABEL: Record<MuseLoginStatus, string> = {
  logged_in: 'Đã kết nối',
  login_required: 'Chưa kết nối',
  session_expired: 'Mất kết nối',
}

export const MUSE_STATUS_HINT: Record<MuseLoginStatus, string> = {
  logged_in: 'Muse sẵn sàng: Create Video tạo ảnh trên trình duyệt và tải về theo thứ tự cảnh.',
  login_required: 'Đăng nhập trong cửa sổ Muse, rồi bấm Kiểm tra đăng nhập (nhận chữ Connected).',
  session_expired: 'Mở lại trang Muse và đăng nhập; rồi bấm Kiểm tra đăng nhập.',
}

export interface OpenAiCheck {
  code: OpenAiAccountCode | string
  message: string
  path: string
  generationRequested: boolean
  imageSaved?: boolean
  imagePath?: string | null
  imageBytes?: number | null
}

export interface ProviderHistoryItem {
  id: string
  provider: 'openai' | 'muse'
  kind: string
  amount: number | null
  unit: string | null
  code: string | null
  message: string
  createdAt: string
}

export interface OpenAiAccountView {
  keyStored: boolean
  keyMask: string | null
  store: 'credential-manager' | 'dpapi' | 'memory' | 'none'
  model: string
  quality: 'high' | 'medium' | 'low'
  unitPriceUsd: number
  spentUsd: number
  capabilities: readonly ProviderCapability[]
  imageGenerationWired: false
}

export interface MuseAccountView {
  loginUrl: string
  loggedInText: string
  loggedOutText: string
  status: MuseLoginStatus
  detail: string
  capabilities: readonly ProviderCapability[]
  imageGenerationSupported: boolean
}

export type ImageProviderMode = 'openai_then_muse' | 'muse_then_openai' | 'openai_only' | 'muse_only'

export const IMAGE_PROVIDER_MODE_LABEL: Record<ImageProviderMode, string> = {
  openai_then_muse: 'OpenAI ưu tiên → Muse dự phòng',
  muse_then_openai: 'Muse ưu tiên → OpenAI dự phòng',
  openai_only: 'Chỉ OpenAI',
  muse_only: 'Chỉ Muse',
}

export interface ProviderDesk {
  openai: OpenAiAccountView
  muse: MuseAccountView
  history: ProviderHistoryItem[]
  imageProviderMode: ImageProviderMode
}
