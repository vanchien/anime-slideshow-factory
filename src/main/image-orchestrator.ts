import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ImageRoutingConfig } from '../shared/image-routing'
import { museTakeover, nextOpenAiStep } from '../shared/image-routing'
import type { MuseLoginStatus } from '../shared/provider-rules'
import type {
  ImageAttemptRecord,
  ImageEnqueue,
  ImageOutputRecord,
  JobRecord,
  ProviderHealth,
  Result,
} from '../shared/types'
import { validateId } from '../shared/validate'
import {
  assessBudget,
  commitReservation,
  releaseJobReservations,
  releaseReservation,
  reserveBudget,
} from './budget-reserve'
import type { AppDatabase } from './db'
import type { ImageDownloader } from './image-files'
import { readImage, removeImage, validateImageBytes } from './image-files'
import type { ImageGenerator } from './image-generator'
import { readJob } from './jobs'
import type { Logger } from './logger'
import type { SecretStore } from './secrets'
import type { SettingsService } from './settings'

interface ImagePayload {
  sceneId: string
  projectId: string
  episodeId: string | null
  chapterId: string | null
  prompt: string
  promptHash: string
}

export interface ImageOrchestrator {
  enqueue(input: unknown): Result<ImageEnqueue>
  run(jobId: string): Promise<void>
  recoverInterrupted(): number
  health(): ProviderHealth[]
  listOutputs(): ImageOutputRecord[]
  listAttempts(): ImageAttemptRecord[]
  resume(id: unknown): Result<JobRecord>
  resumeWaiting(projectId: unknown): Result<{ jobIds: string[] }>
}

export function createImageOrchestrator(input: {
  db: AppDatabase
  settings: SettingsService
  secrets: SecretStore
  logger: Logger
  config: ImageRoutingConfig
  openai: ImageGenerator
  muse: ImageGenerator
  download: ImageDownloader
  museSession: () => MuseLoginStatus
  autoStart: boolean
  schedule: () => void
  imageLocked?: (sceneId: string) => boolean
  publishImage?: (input: {
    sceneId: string
    sourcePath: string
    outputId: string
    provider: 'openai' | 'muse'
    model: string
    prompt: string
    estimatedCost: number
    actualCost: number
  }) => void | boolean | Promise<void | boolean>
}): ImageOrchestrator {
  const { db, settings, secrets, logger, config, openai, muse, download, museSession, autoStart, schedule } = input

  const monthStart = () => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
  }

  const museSupports = () => config.muse.imageGenerationSupported && muse.supportsImageGeneration()

  const recordAttempt = (
    jobId: string,
    provider: 'openai' | 'muse',
    attempt: number,
    code: string,
    message: string,
    estimated: number | null,
    actual: number | null,
  ) => {
    db.run(
      `INSERT INTO image_attempts (
        id, job_id, provider, attempt, code, message, estimated_cost, actual_cost, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      `iat_${randomUUID()}`,
      jobId,
      provider,
      attempt,
      code,
      message.slice(0, 300),
      estimated,
      actual,
      new Date().toISOString(),
    )
  }

  const park = (jobId: string, waitCode: string, message: string) => {
    const now = new Date().toISOString()
    db.run(
      `UPDATE jobs
       SET status = 'queued', wait_code = ?, error_code = ?, error_message = ?,
           started_at = NULL, finished_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'running'`,
      waitCode,
      waitCode,
      message,
      now,
      jobId,
    )
    logger.info('images', 'image job waiting', { id: jobId, waitCode })
  }

  const fail = (jobId: string, code: string, message: string) => {
    const now = new Date().toISOString()
    db.run(
      `UPDATE jobs
       SET status = 'failed', error_code = ?, error_message = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND status = 'running'`,
      code,
      message,
      now,
      now,
      jobId,
    )
  }

  const payloadOf = (jobId: string): ImagePayload | null => {
    const row = db.get<{ payload_json: string }>('SELECT payload_json FROM jobs WHERE id = ?', jobId)
    if (!row) return null
    try {
      const value = JSON.parse(row.payload_json) as ImagePayload
      if (!value?.sceneId || !value.prompt || !value.projectId) return null
      return value
    } catch {
      return null
    }
  }

  const budgetOk = (provider: 'openai' | 'muse', amount: number, cap: number) =>
    assessBudget(db, {
      jobId: 'assess',
      provider,
      amount,
      unit: provider === 'openai' ? 'USD' : 'credit',
      monthStart: monthStart(),
      providerCap: cap,
      totalCapUsd: settings.get().totalMonthlyCapUsd,
      imageCap: settings.get().globalImageCap,
      museCreditUsd: config.budget.museCreditUsd,
      warningRatio: config.budget.warningRatio,
    }).ok

  return {
    health() {
      const current = settings.get()
      const login = museSession()
      const openaiAmount = current.openaiImagePriceUsd
      const museAmount = config.budget.museImageCredits
      const openaiBudget = budgetOk('openai', openaiAmount, current.openaiMonthlyCapUsd)
      const museBudget = budgetOk('muse', museAmount, current.museMonthlyCapCredits)
      const openaiReady = Boolean(secrets.read('openai')) && openaiBudget
      const supports = museSupports()
      const museReady = login === 'logged_in' && supports && museBudget
      return [
        {
          provider: 'openai',
          available: openaiReady,
          supports: openai.supportsImageGeneration(),
          login: null,
          warning: false,
          reason: openaiReady ? 'ok' : secrets.read('openai') ? 'budget' : 'missing_key',
        },
        {
          provider: 'muse',
          available: museReady,
          supports,
          login,
          warning: false,
          reason: museReady ? 'ok' : login !== 'logged_in' ? login : !supports ? 'unsupported' : 'budget',
        },
      ]
    },
    listOutputs() {
      return db
        .all<{
          id: string
          job_id: string
          project_id: string
          episode_id: string | null
          chapter_id: string | null
          scene_id: string
          provider: 'openai' | 'muse'
          model: string
          prompt: string
          image_path: string
          estimated_cost: number
          actual_cost: number
          created_at: string
          status: string
        }>(
          `SELECT id, job_id, project_id, episode_id, chapter_id, scene_id, provider, model, prompt,
                  image_path, estimated_cost, actual_cost, created_at, status
           FROM image_outputs ORDER BY created_at DESC LIMIT 50`,
        )
        .map((row) => ({
          id: row.id,
          jobId: row.job_id,
          projectId: row.project_id,
          episodeId: row.episode_id,
          chapterId: row.chapter_id,
          sceneId: row.scene_id,
          provider: row.provider,
          model: row.model,
          prompt: row.prompt,
          imagePath: row.image_path,
          estimatedCost: row.estimated_cost,
          actualCost: row.actual_cost,
          createdAt: row.created_at,
          status: row.status,
        }))
    },
    listAttempts() {
      return db
        .all<{
          id: string
          job_id: string
          provider: 'openai' | 'muse'
          attempt: number
          code: string
          message: string
          estimated_cost: number | null
          actual_cost: number | null
          created_at: string
        }>(
          `SELECT id, job_id, provider, attempt, code, message, estimated_cost, actual_cost, created_at
           FROM image_attempts ORDER BY created_at DESC LIMIT 50`,
        )
        .map((row) => ({
          id: row.id,
          jobId: row.job_id,
          provider: row.provider,
          attempt: row.attempt,
          code: row.code,
          message: row.message,
          estimatedCost: row.estimated_cost,
          actualCost: row.actual_cost,
          createdAt: row.created_at,
        }))
    },
    enqueue(raw) {
      const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      if (typeof source.prompt !== 'string' || source.prompt.trim().length === 0 || source.prompt.trim().length > 2000) {
        return { ok: false, error: { code: 'validation', message: 'Prompt cần từ 1 đến 2000 ký tự.' } }
      }
      let chapterId: string | null = null
      if (source.chapterId !== undefined && source.chapterId !== null && source.chapterId !== '') {
        const chapter = validateId(source.chapterId, 'Chapter')
        if (!chapter.ok) return chapter
        chapterId = chapter.data
      }
      const scene = db.get<{ project_id: string; episode_id: string | null }>(
        'SELECT project_id, episode_id FROM scenes WHERE id = ?',
        sceneId.data,
      )
      if (!scene) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      if (input.imageLocked?.(sceneId.data)) {
        return { ok: false, error: { code: 'conflict', message: 'Ảnh đã khóa. Mở khóa trước khi tạo lại.' } }
      }
      const prompt = source.prompt.trim()
      const promptHash = createHash('sha256').update(prompt).digest('hex')
      const dedupeKey = `${sceneId.data}:${promptHash}`
      const existing = db.get<{ id: string; status: string }>(
        `SELECT id, status FROM jobs
         WHERE dedupe_key = ? AND status IN ('queued', 'running', 'succeeded')
         ORDER BY created_at ASC LIMIT 1`,
        dedupeKey,
      )
      if (existing) {
        if (existing.status === 'succeeded') {
          const asset = db.get<{ file_path: string }>(
            `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
            sceneId.data,
          )
          // Succeeded job without an attached scene PNG must not block a fresh generate.
          if (!(asset?.file_path && existsSync(asset.file_path))) {
            // fall through to enqueue a new job
          } else {
            const job = readJob(db, existing.id)
            if (!job) return { ok: false, error: { code: 'internal', message: 'Không đọc được job trùng.' } }
            return { ok: true, data: { job, deduped: true } }
          }
        } else {
          const job = readJob(db, existing.id)
          if (!job) return { ok: false, error: { code: 'internal', message: 'Không đọc được job trùng.' } }
          return { ok: true, data: { job, deduped: true } }
        }
      }
      const now = new Date().toISOString()
      const id = `job_${randomUUID()}`
      const payload: ImagePayload = {
        sceneId: sceneId.data,
        projectId: scene.project_id,
        episodeId: scene.episode_id,
        chapterId,
        prompt,
        promptHash,
      }
      db.run(
        `INSERT INTO jobs (
          id, type, status, project_id, payload_json, result_json, error_code, error_message,
          created_at, updated_at, started_at, finished_at, wait_code, dedupe_key
        ) VALUES (?, 'image.generate', 'queued', ?, ?, NULL, NULL, NULL, ?, ?, NULL, NULL, NULL, ?)`,
        id,
        scene.project_id,
        JSON.stringify(payload),
        now,
        now,
        dedupeKey,
      )
      logger.info('images', 'image job queued', { id, sceneId: sceneId.data })
      if (autoStart) schedule()
      const job = readJob(db, id)
      if (!job) return { ok: false, error: { code: 'internal', message: 'Không tạo được job ảnh.' } }
      return { ok: true, data: { job, deduped: false } }
    },
    async run(jobId) {
      const currentJob = readJob(db, jobId)
      if (!currentJob || currentJob.status !== 'running') return
      const payload = payloadOf(jobId)
      if (!payload) {
        fail(jobId, 'validation', 'Payload ảnh không hợp lệ.')
        return
      }
      if (input.imageLocked?.(payload.sceneId)) {
        fail(jobId, 'image_locked', 'Ảnh đã khóa. Không ghi đè.')
        return
      }
      let held: string | null = null
      const releaseHeld = () => {
        if (!held) return
        releaseReservation(db, held)
        held = null
      }
      const current = settings.get()
      const saveImage = async (
        provider: 'openai' | 'muse',
        attempt: number,
        estimated: number,
        image: { model: string; actualCost: number; bytes?: Uint8Array; url?: string },
      ) => {
        const target = join(current.dataDir, 'images', payload.projectId, `${payload.sceneId}-${jobId}.png`)
        const saved = await download.save({
          targetPath: target,
          bytes: image.bytes,
          url: image.url,
          timeoutMs: config.download.timeoutMs,
          maxBytes: config.download.maxBytes,
        })
        if (!saved.ok) return { ok: false as const, code: 'download', message: saved.message, target }
        let bytes: Uint8Array
        try {
          bytes = readImage(target)
        } catch {
          return { ok: false as const, code: 'download', message: 'Không đọc được file ảnh đã tải.', target }
        }
        if (!validateImageBytes(bytes, config.validation.minBytes)) {
          removeImage(target)
          return { ok: false as const, code: 'invalid_image', message: 'File tải về không phải ảnh PNG, JPEG hoặc WEBP.', target }
        }
        const actual = image.actualCost > 0 ? image.actualCost : estimated
        if (held) commitReservation(db, held, actual, `${provider} image`)
        held = null
        const now = new Date().toISOString()
        const outputId = `img_${randomUUID()}`
        db.run(
          `INSERT INTO image_outputs (
            id, job_id, project_id, episode_id, chapter_id, scene_id, provider, model, prompt,
            image_path, estimated_cost, actual_cost, created_at, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'saved')`,
          outputId,
          jobId,
          payload.projectId,
          payload.episodeId,
          payload.chapterId,
          payload.sceneId,
          provider,
          image.model,
          payload.prompt,
          target,
          estimated,
          actual,
          now,
        )
        try {
          const published = await input.publishImage?.({
            sceneId: payload.sceneId,
            sourcePath: target,
            outputId,
            provider,
            model: image.model,
            prompt: payload.prompt,
            estimatedCost: estimated,
            actualCost: actual,
          })
          if (published === false) {
            db.run(`UPDATE image_outputs SET status = 'publish_failed' WHERE id = ?`, outputId)
            return { ok: false as const, code: 'download', message: 'Không gắn được ảnh PNG vào cảnh.', target }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'unknown'
          logger.warn('images', 'scene image publish failed', { id: jobId, message })
          db.run(`UPDATE image_outputs SET status = 'publish_failed' WHERE id = ?`, outputId)
          return { ok: false as const, code: 'download', message: `Không gắn được ảnh vào cảnh: ${message}`, target }
        }
        db.run(
          `INSERT INTO assets (id, project_id, scene_id, kind, file_path, created_at)
           VALUES (?, ?, ?, 'image', ?, ?)`,
          `ast_${randomUUID()}`,
          payload.projectId,
          payload.sceneId,
          target,
          now,
        )
        recordAttempt(jobId, provider, attempt, 'ok', 'Đã lưu ảnh.', estimated, actual)
        db.run(
          `UPDATE jobs
           SET status = 'succeeded', error_code = NULL, error_message = NULL, wait_code = NULL,
               result_json = ?, finished_at = ?, updated_at = ?
           WHERE id = ? AND status = 'running'`,
          JSON.stringify({ outputId, provider, imagePath: target }),
          now,
          now,
          jobId,
        )
        logger.info('images', 'image saved', { id: jobId, provider })
        return { ok: true as const }
      }

      const reserveFor = (provider: 'openai' | 'muse', amount: number) => {
        const decision = reserveBudget(db, {
          jobId,
          provider,
          amount,
          unit: provider === 'openai' ? 'USD' : 'credit',
          monthStart: monthStart(),
          providerCap: provider === 'openai' ? current.openaiMonthlyCapUsd : current.museMonthlyCapCredits,
          totalCapUsd: current.totalMonthlyCapUsd,
          imageCap: current.globalImageCap,
          museCreditUsd: config.budget.museCreditUsd,
          warningRatio: config.budget.warningRatio,
        })
        if (decision.ok) {
          held = decision.reservationId
          if (decision.warning) logger.warn('images', 'budget warning', { id: jobId, provider })
        }
        return decision
      }

      const runOpenAi = async (): Promise<
        | { outcome: 'saved' }
        | { outcome: 'parked' }
        | { outcome: 'failed'; code: string; message: string; allowFailover: boolean }
      > => {
        const openaiKey = secrets.read('openai')
        if (!openaiKey) {
          recordAttempt(jobId, 'openai', 1, 'missing_key', 'Chưa có API key OpenAI.', current.openaiImagePriceUsd, null)
          return {
            outcome: 'failed',
            code: 'missing_key',
            message: 'Chưa có API key OpenAI.',
            allowFailover: true,
          }
        }
        for (let attempt = 1; attempt <= config.retry.maxAttempts; attempt += 1) {
          const reserved = reserveFor('openai', current.openaiImagePriceUsd)
          if (!reserved.ok) {
            recordAttempt(jobId, 'openai', attempt, reserved.waitCode, reserved.message, current.openaiImagePriceUsd, null)
            logger.warn('images', 'openai budget blocked before API call', {
              id: jobId,
              waitCode: reserved.waitCode,
              price: current.openaiImagePriceUsd,
              mode: current.imageProviderMode,
            })
            park(
              jobId,
              reserved.waitCode,
              `${reserved.message} (OpenAI image API chưa được gọi. Vào Cài đặt → Ngân sách: đặt đơn giá ảnh > 0 và hạn mức ảnh > 0.)`,
            )
            return { outcome: 'parked' }
          }
          logger.info('images', 'openai image request', {
            id: jobId,
            model: current.openaiImageModel,
            quality: current.openaiImageQuality,
            size: config.openai.size,
            attempt,
            mode: current.imageProviderMode,
          })
          const generated = await openai.generate({
            prompt: payload.prompt,
            model: current.openaiImageModel,
            quality: current.openaiImageQuality,
            apiKey: openaiKey,
            size: config.openai.size,
            estimatedCost: current.openaiImagePriceUsd,
          })
          if (!generated.ok) {
            releaseHeld()
            recordAttempt(jobId, 'openai', attempt, generated.code, generated.message, current.openaiImagePriceUsd, null)
            const step = nextOpenAiStep(generated.code, attempt, config)
            if (step === 'retry') {
              if (config.retry.backoffMs > 0) await delay(config.retry.backoffMs)
              continue
            }
            return {
              outcome: 'failed',
              code: generated.code,
              message: generated.message,
              allowFailover: step === 'failover',
            }
          }
          const stored = await saveImage('openai', attempt, current.openaiImagePriceUsd, generated.image)
          if (stored.ok) return { outcome: 'saved' }
          releaseHeld()
          removeImage(stored.target)
          recordAttempt(jobId, 'openai', attempt, stored.code, stored.message, current.openaiImagePriceUsd, null)
          const step = nextOpenAiStep(stored.code, attempt, config)
          if (step === 'retry') {
            if (config.retry.backoffMs > 0) await delay(config.retry.backoffMs)
            continue
          }
          if (step === 'stop') {
            park(jobId, 'download_failed', stored.message)
            return { outcome: 'parked' }
          }
          return {
            outcome: 'failed',
            code: stored.code,
            message: stored.message,
            allowFailover: true,
          }
        }
        return {
          outcome: 'failed',
          code: 'openai_incomplete',
          message: 'OpenAI không hoàn thành và không còn lượt thử.',
          allowFailover: true,
        }
      }

      const runMuse = async (
        priorError?: string,
        options?: { parkOnFailure?: boolean },
      ): Promise<{ outcome: 'saved' } | { outcome: 'parked' } | { outcome: 'failed'; message: string }> => {
        const parkOnFailure = options?.parkOnFailure !== false
        const login = museSession()
        const museBudgetOk = budgetOk('muse', config.budget.museImageCredits, current.museMonthlyCapCredits)
        const takeover = museTakeover({ supports: museSupports(), login, budgetOk: museBudgetOk })
        if (!takeover.ok) {
          const prefix = priorError ? `${priorError} ` : ''
          const message = `${prefix}${takeover.message} Bấm Continue after login sau khi Muse sẵn sàng.`
          if (!parkOnFailure) return { outcome: 'failed', message }
          park(jobId, takeover.waitCode, message)
          return { outcome: 'parked' }
        }
        // Browser Muse: one prompt only. Retries spam Muse and create extra images.
        const reserved = reserveFor('muse', config.budget.museImageCredits)
        if (!reserved.ok) {
          if (!parkOnFailure) return { outcome: 'failed', message: reserved.message }
          park(jobId, 'muse_budget', reserved.message)
          return { outcome: 'parked' }
        }
        const generated = await muse.generate({
          prompt: payload.prompt,
          model: 'muse',
          quality: current.openaiImageQuality,
          apiKey: null,
          size: config.openai.size,
          estimatedCost: config.budget.museImageCredits,
        })
        if (!generated.ok) {
          releaseHeld()
          recordAttempt(jobId, 'muse', 1, generated.code, generated.message, config.budget.museImageCredits, null)
          if (!parkOnFailure) return { outcome: 'failed', message: generated.message }
          park(jobId, generated.code === 'unsupported' ? 'muse_unsupported' : 'muse_failed', generated.message)
          return { outcome: 'parked' }
        }
        const stored = await saveImage('muse', 1, config.budget.museImageCredits, generated.image)
        if (stored.ok) return { outcome: 'saved' }
        releaseHeld()
        removeImage(stored.target)
        recordAttempt(jobId, 'muse', 1, stored.code, stored.message, config.budget.museImageCredits, null)
        if (!parkOnFailure) return { outcome: 'failed', message: stored.message }
        park(jobId, 'download_failed', stored.message)
        return { outcome: 'parked' }
      }

      try {
        const mode = current.imageProviderMode ?? 'openai_then_muse'
        logger.info('images', 'provider mode', { id: jobId, mode })

        if (mode === 'openai_only') {
          const result = await runOpenAi()
          if (result.outcome === 'saved' || result.outcome === 'parked') return
          park(jobId, result.code, `OPENAI IMAGE GENERATION FAILED: ${result.message}`)
          return
        }

        if (mode === 'muse_only') {
          const result = await runMuse()
          if (result.outcome === 'saved' || result.outcome === 'parked') return
          park(jobId, 'muse_failed', result.message)
          return
        }

        if (mode === 'muse_then_openai') {
          let museNote = 'Muse không dùng được.'
          if (museSession() === 'logged_in' && museSupports()) {
            const first = await runMuse(undefined, { parkOnFailure: false })
            if (first.outcome === 'saved') return
            museNote = first.outcome === 'failed' ? first.message : 'Muse không hoàn thành.'
            logger.info('images', 'muse primary failed; falling back to OpenAI', { id: jobId, museNote })
          } else {
            museNote = `Muse chưa sẵn sàng (login=${museSession()}, supports=${museSupports()}).`
            logger.info('images', 'muse primary skipped; falling back to OpenAI', {
              id: jobId,
              login: museSession(),
              supports: museSupports(),
            })
          }
          if (!secrets.read('openai')) {
            park(jobId, 'muse_failed', `${museNote} Không có OpenAI key để dự phòng.`)
            return
          }
          const second = await runOpenAi()
          if (second.outcome === 'saved' || second.outcome === 'parked') return
          park(jobId, second.code, `${museNote} OpenAI lỗi: ${second.message}`)
          return
        }

        // Default: openai_then_muse
        const first = await runOpenAi()
        if (first.outcome === 'saved' || first.outcome === 'parked') return
        if (!first.allowFailover) {
          park(jobId, first.code, `OPENAI IMAGE GENERATION FAILED: ${first.message}`)
          return
        }
        const prior = `OpenAI lỗi [${first.code}]: ${first.message}`
        const second = await runMuse(prior)
        if (second.outcome === 'saved' || second.outcome === 'parked') return
        park(jobId, 'muse_failed', `${prior} ${second.message}`)
      } catch (error) {
        releaseHeld()
        const message = error instanceof Error ? error.message : 'unknown'
        logger.error('images', 'image job crashed', { id: jobId, message })
        park(jobId, 'internal', 'Job ảnh dừng vì lỗi nội bộ và được giữ trong hàng đợi.')
      }
    },
    recoverInterrupted() {
      const rows = db.all<{ id: string }>("SELECT id FROM jobs WHERE status = 'running'")
      const now = new Date().toISOString()
      for (const row of rows) {
        releaseJobReservations(db, row.id)
        db.run(
          `UPDATE jobs
           SET status = 'queued', wait_code = NULL, error_code = 'worker_stopped',
               error_message = 'Worker dừng giữa chừng. Job được đưa lại hàng đợi và khoản giữ ngân sách đã được nhả.',
               started_at = NULL, finished_at = NULL, updated_at = ?
           WHERE id = ? AND status = 'running'`,
          now,
          row.id,
        )
      }
      if (rows.length > 0) logger.warn('images', 'recovered interrupted jobs', { count: rows.length })
      return rows.length
    },
    resume(id) {
      const parsed = validateId(id, 'Job')
      if (!parsed.ok) return parsed
      const now = new Date().toISOString()
      const updated = db.run(
        `UPDATE jobs
         SET wait_code = NULL, error_code = NULL, error_message = NULL, updated_at = ?
         WHERE id = ? AND type = 'image.generate' AND status = 'queued' AND COALESCE(wait_code, '') != ''`,
        now,
        parsed.data,
      )
      const job = readJob(db, parsed.data)
      if (!job) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy job.' } }
      if (updated.changes !== 1) {
        return { ok: false, error: { code: 'conflict', message: 'Chỉ chạy lại job ảnh đang chờ điều kiện.' } }
      }
      logger.info('images', 'image job resumed', { id: parsed.data })
      if (autoStart) schedule()
      return { ok: true, data: readJob(db, parsed.data) ?? job }
    },
    resumeWaiting(projectId) {
      const project = validateId(projectId, 'Project')
      if (!project.ok) return project
      const rows = db.all<{ id: string }>(
        `SELECT id FROM jobs
         WHERE type = 'image.generate' AND project_id = ? AND status = 'queued' AND COALESCE(wait_code, '') != ''`,
        project.data,
      )
      const jobIds: string[] = []
      for (const row of rows) {
        const resumed = this.resume(row.id)
        if (resumed.ok) jobIds.push(row.id)
      }
      return { ok: true as const, data: { jobIds } }
    },
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
