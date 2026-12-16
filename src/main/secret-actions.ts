import { validateOpenAiKey } from '../shared/validate'
import type { Result } from '../shared/types'
import type { Logger } from './logger'
import type { SecretStore } from './secrets'

export function storeOpenAiKey(
  secrets: SecretStore,
  logger: Logger,
  key: unknown,
): Result<{ stored: true }> {
  const parsed = validateOpenAiKey(key)
  if (!parsed.ok) return parsed
  try {
    secrets.set('openai', parsed.data)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown'
    logger.error('secrets', 'cannot store openai key', { message })
    return {
      ok: false,
      error: {
        code: 'secret_unavailable',
        message: 'Không lưu được API key bằng mã hóa hệ điều hành.',
      },
    }
  }
  logger.info('secrets', 'OpenAI key stored')
  return { ok: true, data: { stored: true } }
}

export function clearOpenAiKey(secrets: SecretStore, logger: Logger): Result<{ stored: false }> {
  secrets.clear('openai')
  logger.info('secrets', 'OpenAI key cleared')
  return { ok: true, data: { stored: false } }
}
