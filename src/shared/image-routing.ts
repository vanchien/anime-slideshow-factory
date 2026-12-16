import type { MuseLoginStatus } from './provider-rules'

export interface ImageRoutingConfig {
  priority: ['openai', 'muse']
  retry: {
    maxAttempts: number
    backoffMs: number
    retryable: string[]
  }
  failover: {
    fromOpenAi: string[]
  }
  budget: {
    warningRatio: number
    museCreditUsd: number
    museImageCredits: number
  }
  openai: {
    size: string
  }
  muse: {
    imageGenerationSupported: boolean
  }
  download: {
    timeoutMs: number
    maxBytes: number
  }
  validation: {
    minBytes: number
  }
}

export const DEFAULT_IMAGE_ROUTING: ImageRoutingConfig = {
  priority: ['openai', 'muse'],
  retry: {
    maxAttempts: 2,
    backoffMs: 0,
    retryable: ['network', 'server', 'rate_limit', 'download', 'invalid_image'],
  },
  failover: {
    fromOpenAi: ['quota', 'billing', 'model_unavailable', 'invalid_key', 'missing_key'],
  },
  budget: {
    warningRatio: 0.8,
    museCreditUsd: 0,
    museImageCredits: 1,
  },
  openai: {
    size: '1024x1024',
  },
  muse: {
    imageGenerationSupported: true,
  },
  download: {
    timeoutMs: 20000,
    maxBytes: 15_000_000,
  },
  validation: {
    minBytes: 24,
  },
}

export type OpenAiStep = 'retry' | 'failover' | 'stop'

export function nextOpenAiStep(code: string, attempt: number, config: ImageRoutingConfig): OpenAiStep {
  const limit = config.retry.maxAttempts
  if (code === 'download' || code === 'invalid_image') {
    return attempt < limit ? 'retry' : 'stop'
  }
  if (config.retry.retryable.includes(code) && attempt < limit) return 'retry'
  if (config.failover.fromOpenAi.includes(code) || attempt >= limit) return 'failover'
  return attempt < limit ? 'retry' : 'failover'
}

export function museTakeover(input: {
  supports: boolean
  login: MuseLoginStatus
  budgetOk: boolean
}): { ok: true } | { ok: false; waitCode: string; message: string } {
  if (input.login !== 'logged_in') {
    const expired = input.login === 'session_expired'
    return {
      ok: false,
      waitCode: 'muse_login',
      message: expired
        ? 'Muse mất kết nối — cần đăng nhập lại. Job giữ WAITING_USER_LOGIN.'
        : 'Muse chưa kết nối — chưa đăng nhập. Job giữ WAITING_USER_LOGIN.',
    }
  }
  if (!input.supports) {
    return {
      ok: false,
      waitCode: 'muse_unsupported',
      message: 'Muse chưa hỗ trợ tác vụ tạo ảnh đã xác minh. Không failover được.',
    }
  }
  if (!input.budgetOk) {
    return {
      ok: false,
      waitCode: 'muse_budget',
      message: 'Muse đã đăng nhập nhưng không đủ ngân sách ảnh.',
    }
  }
  return { ok: true }
}

function numberIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return null
  return value
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length > 40)) return null
  return value
}

export function parseImageRouting(value: unknown): ImageRoutingConfig | null {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  const priority = source.priority
  if (!Array.isArray(priority) || priority.length !== 2 || priority[0] !== 'openai' || priority[1] !== 'muse') {
    return null
  }
  const retry = source.retry as Record<string, unknown> | undefined
  const failover = source.failover as Record<string, unknown> | undefined
  const budget = source.budget as Record<string, unknown> | undefined
  const openai = source.openai as Record<string, unknown> | undefined
  const muse = source.muse as Record<string, unknown> | undefined
  const download = source.download as Record<string, unknown> | undefined
  const validation = source.validation as Record<string, unknown> | undefined
  if (!retry || !failover || !budget || !openai || !muse || !download || !validation) return null
  const maxAttempts = numberIn(retry.maxAttempts, 1, 5)
  const backoffMs = numberIn(retry.backoffMs, 0, 10_000)
  const warningRatio = numberIn(budget.warningRatio, 0, 1)
  const museCreditUsd = numberIn(budget.museCreditUsd, 0, 1000)
  const museImageCredits = numberIn(budget.museImageCredits, 0, 1000)
  const timeoutMs = numberIn(download.timeoutMs, 1000, 120_000)
  const maxBytes = numberIn(download.maxBytes, 1000, 40_000_000)
  const minBytes = numberIn(validation.minBytes, 8, 1_000_000)
  const retryable = stringList(retry.retryable)
  const fromOpenAi = stringList(failover.fromOpenAi)
  if (
    maxAttempts === null ||
    backoffMs === null ||
    warningRatio === null ||
    museCreditUsd === null ||
    museImageCredits === null ||
    timeoutMs === null ||
    maxBytes === null ||
    minBytes === null ||
    !retryable ||
    !fromOpenAi ||
    typeof openai.size !== 'string' ||
    !/^\d{3,4}x\d{3,4}$/.test(openai.size) ||
    typeof muse.imageGenerationSupported !== 'boolean'
  ) {
    return null
  }
  return {
    priority: ['openai', 'muse'],
    retry: { maxAttempts, backoffMs, retryable },
    failover: { fromOpenAi },
    budget: { warningRatio, museCreditUsd, museImageCredits },
    openai: { size: openai.size },
    muse: { imageGenerationSupported: muse.imageGenerationSupported },
    download: { timeoutMs, maxBytes },
    validation: { minBytes },
  }
}
