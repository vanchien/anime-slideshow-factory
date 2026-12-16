import { randomUUID } from 'node:crypto'
import { validateId } from '../shared/validate'
import { isRenderProgress, renderProgress, type RenderProgress } from '../shared/video-render'
import type { HealthReport, JobRecord, JobStatus, Result, ToolCheck } from '../shared/types'
import type { AppDatabase } from './db'
import type { Logger } from './logger'
import type { EnvironmentProbe } from './probe'
import type { SettingsService } from './settings'

interface JobRow {
  id: string
  type: string
  status: JobStatus
  project_id: string | null
  result_json: string | null
  error_code: string | null
  error_message: string | null
  created_at: string
  updated_at: string
  started_at: string | null
  finished_at: string | null
  wait_code: string | null
}

const JOB_COLUMNS = `id, type, status, project_id, result_json, error_code, error_message,
  created_at, updated_at, started_at, finished_at, wait_code`

const RENDER_JOBS = new Set(['scene.render', 'chapter.render', 'episode.render', 'chapter.concat'])

function parseRender(json: string | null): RenderProgress | null {
  if (!json) return null
  try {
    const value = JSON.parse(json) as unknown
    return isRenderProgress(value) ? value : null
  } catch {
    return null
  }
}

function parseReport(json: string | null): HealthReport | null {
  if (!json) return null
  try {
    const value = JSON.parse(json) as HealthReport
    if (!value || !Array.isArray(value.checks)) return null
    return {
      checks: value.checks,
      readyForRender: Boolean(value.readyForRender),
    }
  } catch {
    return null
  }
}

function mapJob(row: JobRow): JobRecord {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    projectId: row.project_id,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    result: parseReport(row.result_json),
    render: parseRender(row.result_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    waitCode: row.wait_code,
  }
}

export function readJob(db: AppDatabase, id: string): JobRecord | null {
  const row = db.get<JobRow>(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`, id)
  return row ? mapJob(row) : null
}

export interface JobService {
  list(): JobRecord[]
  get(id: string): JobRecord | null
  enqueueHealthcheck(): JobRecord
  cancel(id: unknown): Result<JobRecord>
  settle(): Promise<void>
}

export function createJobService(input: {
  db: AppDatabase
  logger: Logger
  settings: SettingsService
  probe: EnvironmentProbe
  autoStart: boolean
  runImage: (jobId: string) => Promise<void>
  runVoice: (jobId: string) => Promise<void>
  runScene: (jobId: string) => Promise<void>
}): JobService {
  const { db, logger, settings, probe, autoStart } = input
  let chain: Promise<void> = Promise.resolve()

  const byId = (id: string) => db.get<JobRow>(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`, id)

  const claim = (): JobRow | null =>
    db.transaction(() => {
      const row = db.get<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM jobs
         WHERE status = 'queued' AND COALESCE(wait_code, '') = ''
         ORDER BY created_at ASC LIMIT 1`,
      )
      if (!row) return null
      const now = new Date().toISOString()
      const updated = db.run(
        `UPDATE jobs SET status = 'running', started_at = ?, updated_at = ?
         WHERE id = ? AND status = 'queued'`,
        now,
        now,
        row.id,
      )
      if (updated.changes !== 1) return null
      return { ...row, status: 'running', started_at: now, updated_at: now }
    })

  const finish = (
    id: string,
    status: 'succeeded' | 'failed',
    report: HealthReport | null,
    errorCode: string | null,
    errorMessage: string | null,
  ) => {
    const now = new Date().toISOString()
    db.run(
      `UPDATE jobs
       SET status = ?, result_json = ?, error_code = ?, error_message = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND status = 'running'`,
      status,
      report ? JSON.stringify(report) : null,
      errorCode,
      errorMessage,
      now,
      now,
      id,
    )
  }

  const runHealth = async (): Promise<HealthReport> => {
    const current = settings.get()
    const checks: ToolCheck[] = []
    const commands: Array<[ToolCheck['name'], string, string[]]> = [
      ['ffmpeg', current.ffmpegPath, ['-version']],
      ['ffprobe', current.ffprobePath, ['-version']],
      ['python', current.pythonPath, ['--version']],
    ]
    for (const [name, command, args] of commands) {
      const result = await probe.run(command, args)
      checks.push({
        name,
        ok: result.ok,
        output: result.output || (result.ok ? 'ok' : 'Không chạy được.'),
      })
    }
    const voice = await probe.httpGet(`${current.voicevoxUrl}/version`, 3000)
    checks.push({
      name: 'voicevox',
      ok: voice.ok,
      output: voice.output || (voice.ok ? 'ok' : 'Không kết nối được.'),
    })
    const readyForRender = checks.filter((item) => item.name !== 'voicevox').every((item) => item.ok)
    return { checks, readyForRender }
  }

  const pump = async () => {
    for (;;) {
      const job = claim()
      if (!job) return
      logger.info('jobs', 'job started', { id: job.id, type: job.type })
      try {
        if (job.type === 'image.generate') {
          await input.runImage(job.id)
          continue
        }
        if (job.type === 'voice.synthesize') {
          try {
            await input.runVoice(job.id)
          } catch (error) {
            const message = error instanceof Error ? error.message : 'unknown'
            finish(job.id, 'failed', null, 'internal', 'Không tạo được audio.')
            logger.error('jobs', 'voice crashed', { id: job.id, message })
          }
          continue
        }
        if (RENDER_JOBS.has(job.type)) {
          try {
            await input.runScene(job.id)
          } catch (error) {
            const message = error instanceof Error ? error.message : 'unknown'
            finish(job.id, 'failed', null, 'internal', 'Không render được cảnh.')
            logger.error('jobs', 'render crashed', { id: job.id, message })
          }
          continue
        }
        if (job.type !== 'system.healthcheck') {
          finish(job.id, 'failed', null, 'unsupported', 'Loại job này chưa được nối.')
          continue
        }
        const report = await runHealth()
        if (report.readyForRender) {
          finish(job.id, 'succeeded', report, null, null)
          logger.info('jobs', 'healthcheck finished', { id: job.id, readyForRender: true })
        } else {
          const missing = report.checks
            .filter((item) => item.name !== 'voicevox' && !item.ok)
            .map((item) => item.name)
            .join(', ')
          finish(job.id, 'failed', report, 'tool_failed', `Công cụ chưa sẵn sàng: ${missing}.`)
          logger.warn('jobs', 'healthcheck missing tools', { id: job.id, missing })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown'
        finish(job.id, 'failed', null, 'internal', 'Không chạy được kiểm tra môi trường.')
        logger.error('jobs', 'healthcheck crashed', { id: job.id, message })
      }
    }
  }

  const kick = () => {
    chain = chain.then(pump).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'unknown'
      logger.error('jobs', 'queue stopped', { message })
    })
  }

  return {
    list() {
      return db
        .all<JobRow>(`SELECT ${JOB_COLUMNS} FROM jobs ORDER BY created_at DESC LIMIT 100`)
        .map(mapJob)
    },
    get(id) {
      return readJob(db, id)
    },
    enqueueHealthcheck() {
      const now = new Date().toISOString()
      const id = `job_${randomUUID()}`
      db.run(
        `INSERT INTO jobs (
          id, type, status, project_id, payload_json, result_json, error_code, error_message,
          created_at, updated_at, started_at, finished_at
        ) VALUES (?, 'system.healthcheck', 'queued', NULL, '{}', NULL, NULL, NULL, ?, ?, NULL, NULL)`,
        id,
        now,
        now,
      )
      logger.info('jobs', 'healthcheck queued', { id })
      if (autoStart) kick()
      const row = byId(id)
      if (!row) throw new Error('Không tạo được job.')
      return mapJob(row)
    },
    cancel(id) {
      const parsed = validateId(id, 'Job')
      if (!parsed.ok) return parsed
      const now = new Date().toISOString()
      const current = byId(parsed.data)
      if (!current) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy job.' } }
      const runningRender = current.status === 'running' && RENDER_JOBS.has(current.type)
      if (current.status !== 'queued' && !runningRender) {
        return {
          ok: false,
          error: { code: 'conflict', message: 'Chỉ hủy được job đang chờ hoặc render đang chạy.' },
        }
      }
      const previous = parseRender(current.result_json)
      const nextRender = RENDER_JOBS.has(current.type)
        ? renderProgress({ ...(previous ?? { state: 'Cancelled' }), state: 'Cancelled', ffmpegError: 'Đã hủy.' })
        : null
      const updated = db.run(
        `UPDATE jobs SET status = 'cancelled', error_code = 'cancelled', error_message = ?,
         result_json = COALESCE(?, result_json), finished_at = ?, updated_at = ?
         WHERE id = ? AND status = ?`,
        runningRender ? 'Đã hủy render đang chạy.' : 'Đã hủy khi đang chờ.',
        nextRender ? JSON.stringify(nextRender) : null,
        now,
        now,
        parsed.data,
        current.status,
      )
      const row = byId(parsed.data)
      if (!row) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy job.' } }
      if (updated.changes !== 1) {
        return {
          ok: false,
          error: { code: 'conflict', message: 'Job đã đổi trạng thái.' },
        }
      }
      logger.info('jobs', 'job cancelled', { id: parsed.data })
      return { ok: true, data: mapJob(row) }
    },
    settle() {
      kick()
      return chain
    },
  }
}
