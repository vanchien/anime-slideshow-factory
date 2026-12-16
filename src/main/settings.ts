import { defaultSettings, validateSettingsPatch } from '../shared/validate'
import type { AppSettings, Result, SettingsEnvelope, SettingsPatch } from '../shared/types'
import type { AppDatabase } from './db'
import type { Logger } from './logger'
import type { SecretStore } from './secrets'

const SETTING_KEYS: Array<keyof AppSettings> = [
  'theme',
  'ffmpegPath',
  'ffprobePath',
  'pythonPath',
  'voicevoxUrl',
  'gptSovitsUrl',
  'openaiMonthlyCapUsd',
  'museMonthlyCapCredits',
  'totalMonthlyCapUsd',
  'globalImageCap',
  'openaiImageModel',
  'openaiImageQuality',
  'openaiImagePriceUsd',
  'imageProviderMode',
  'museLoginUrl',
  'museLoggedInText',
  'museLoggedOutText',
  'museLastLoggedInAt',
  'dataDir',
]

export interface SettingsService {
  get(): AppSettings
  envelope(): SettingsEnvelope
  update(input: unknown): Result<SettingsEnvelope>
  detectTools(force: boolean): Promise<SettingsEnvelope>
}

export function createSettingsService(
  db: AppDatabase,
  logger: Logger,
  secrets: SecretStore,
  dataDir: string,
  locateTool: (name: string) => Promise<string | null>,
): SettingsService {
  const persist = (settings: AppSettings) => {
    db.run(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES ('app', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      JSON.stringify(settings),
      new Date().toISOString(),
    )
  }

  const normalize = (value: unknown): AppSettings => {
    const next = defaultSettings(dataDir)
    if (typeof value !== 'object' || value === null) return next
    const source = value as Record<string, unknown>
    for (const key of SETTING_KEYS) {
      if (key === 'dataDir' || !(key in source)) continue
      const parsed = validateSettingsPatch({ [key]: source[key] })
      if (parsed.ok) Object.assign(next, parsed.data)
    }
    next.dataDir = dataDir
    return next
  }

  const read = (): AppSettings => {
    const row = db.get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'app'")
    if (!row) {
      const initial = defaultSettings(dataDir)
      persist(initial)
      return initial
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(row.value_json)
    } catch {
      const initial = defaultSettings(dataDir)
      persist(initial)
      return initial
    }
    const settings = normalize(parsed)
    const source = parsed as Record<string, unknown>
    const unknown = Object.keys(source).filter(
      (key) => !SETTING_KEYS.includes(key as keyof AppSettings),
    )
    if (unknown.length > 0 || source.dataDir !== dataDir) persist(settings)
    return settings
  }

  const envelope = (): SettingsEnvelope => ({
    settings: read(),
    openaiKeyStored: secrets.has('openai'),
  })

  return {
    get: read,
    envelope,
    update(input) {
      const parsed = validateSettingsPatch(input)
      if (!parsed.ok) return parsed
      const next: AppSettings = { ...read(), ...parsed.data, dataDir }
      persist(next)
      logger.info('settings', 'settings saved')
      return { ok: true, data: envelope() }
    },
    async detectTools(force) {
      const current = read()
      const next: AppSettings = { ...current }
      const fields: Array<['ffmpegPath' | 'ffprobePath' | 'pythonPath', string]> = [
        ['ffmpegPath', 'ffmpeg'],
        ['ffprobePath', 'ffprobe'],
        ['pythonPath', 'python'],
      ]
      for (const [field, bare] of fields) {
        const custom = current[field] !== bare && /[\\/]/.test(current[field])
        if (!force && custom) continue
        const found = await locateTool(bare)
        if (found) next[field] = found
      }
      persist({ ...next, dataDir })
      logger.info('settings', 'tool paths updated', {
        ffmpegPath: next.ffmpegPath,
        ffprobePath: next.ffprobePath,
        pythonPath: next.pythonPath,
      })
      return envelope()
    },
  }
}
