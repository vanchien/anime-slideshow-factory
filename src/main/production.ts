import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Result } from '../shared/types'
import type { VoiceStudioDesk } from '../shared/voice-studio'
import type { AppDatabase } from './db'
import type { ImageOrchestrator } from './image-orchestrator'
import type { JobService } from './jobs'
import type { Logger } from './logger'
import { copyOrConvertAudio, mergeNarrationWavs, safeAudioFileName } from './narration-audio'
import type { SceneLibrary } from './scene-library'
import {
  analyzeJapaneseScript,
  estimateImageCountFromAudioSeconds,
  estimateImageCountFromScript,
  MAX_IMAGES,
  type ProductionStage,
} from './script-analysis'
import type { StoryService } from './story'
import type { VoiceEngine } from './voice-engine'

export type ProductionStatus =
  | 'draft'
  | 'blocked'
  | 'ready'
  | 'running'
  | 'waiting_user_login'
  | 'waiting_budget'
  | 'completed'
  | 'failed'

export interface PipelineStageProgress {
  script: 'pending' | 'completed' | 'failed'
  narration: 'pending' | 'completed' | 'failed'
  images: {
    status: 'pending' | 'running' | 'waiting_user_login' | 'waiting_budget' | 'completed' | 'failed'
    done: number
    total: number
  }
  timeline: 'pending' | 'completed' | 'failed'
  render: 'pending' | 'completed' | 'failed'
}

export interface VideoProduction {
  id: string
  projectId: string
  episodeTitle: string
  japaneseScript: string
  narratorProfileId: string | null
  imageCount: number
  imageCountMode: 'auto' | 'manual'
  subtitlesEnabled: boolean
  subtitleStyle: 'cinematic_bold'
  status: ProductionStatus
  stage: ProductionStage | null
  progress: number
  totalScenes: number
  completedScenes: number
  failedScenes: number
  audioDurationMs: number
  episodeId: string | null
  outputPath: string | null
  message: string
  createdAt: string
  updatedAt: string
}

export interface ProductionDesk {
  production: VideoProduction | null
  narrator: {
    id: string
    name: string
    ready: boolean
    detail: string
    previewPath: string | null
  } | null
  blockers: string[]
  /** Blockers for audio-only export (script + narrator; no OpenAI/FFmpeg). */
  audioBlockers: string[]
  estimatedMinutes: number
  estimatedImages: number
  characterCount: number
  stageProgress: PipelineStageProgress | null
  canContinue: boolean
}

export interface ProductionService {
  get(projectId: unknown): Promise<Result<ProductionDesk>>
  save(input: unknown): Result<VideoProduction>
  start(projectId: unknown): Promise<Result<{ production: VideoProduction; blockers: string[] }>>
  startAudio(projectId: unknown): Promise<Result<{ production: VideoProduction; blockers: string[] }>>
  exportScript(input: unknown): Promise<Result<{ filePath: string }>>
  continueAfterLogin(projectId: unknown): Promise<Result<{ production: VideoProduction; blockers: string[] }>>
  resumeInterrupted(): void
}

export type AskSavePath = (input: {
  title: string
  defaultPath: string
  filters: Array<{ name: string; extensions: string[] }>
}) => Promise<string | null>

export function createProductionService(input: {
  db: AppDatabase
  logger: Logger
  dataDir: string
  voiceDesk: () => Promise<Result<VoiceStudioDesk>>
  story: StoryService
  voice: VoiceEngine
  images: ImageOrchestrator
  scenes: SceneLibrary
  jobs: JobService
  hasOpenAiKey: () => boolean
  askSavePath?: AskSavePath
  runFfmpeg?: (ffmpegPath: string, args: string[], cwd: string) => Promise<{ ok: boolean; output: string }>
}): ProductionService {
  const { db, logger } = input
  const running = new Set<string>()
  const audioOnly = new Set<string>()

  const askSavePath: AskSavePath =
    input.askSavePath ??
    (async (options) => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showSaveDialog(parent ?? undefined, {
        title: options.title,
        defaultPath: options.defaultPath,
        filters: options.filters,
      })
      if (result.canceled || !result.filePath) return null
      return result.filePath
    })

  const load = (projectId: string): VideoProduction | null => {
    const row = db.get<ProductionRow>(
      `SELECT * FROM video_productions WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1`,
      projectId,
    )
    return row ? mapProduction(row) : null
  }

  const loadById = (id: string): VideoProduction | null => {
    const row = db.get<ProductionRow>(`SELECT * FROM video_productions WHERE id = ?`, id)
    return row ? mapProduction(row) : null
  }

  const patch = (
    id: string,
    fields: Partial<{
      status: ProductionStatus
      stage: ProductionStage | null
      progress: number
      message: string
      totalScenes: number
      completedScenes: number
      failedScenes: number
      audioDurationMs: number
      imageCount: number
      episodeId: string | null
      outputPath: string | null
    }>,
  ) => {
    const now = new Date().toISOString()
    const current = loadById(id)
    if (!current) return null
    db.run(
      `UPDATE video_productions SET
        status = ?, stage = ?, progress = ?, message = ?,
        total_scenes = ?, completed_scenes = ?, failed_scenes = ?,
        audio_duration_ms = ?, image_count = ?, episode_id = ?, output_path = ?, updated_at = ?
       WHERE id = ?`,
      fields.status ?? current.status,
      fields.stage === undefined ? current.stage : fields.stage,
      fields.progress ?? current.progress,
      fields.message ?? current.message,
      fields.totalScenes ?? current.totalScenes,
      fields.completedScenes ?? current.completedScenes,
      fields.failedScenes ?? current.failedScenes,
      fields.audioDurationMs ?? current.audioDurationMs,
      fields.imageCount ?? current.imageCount,
      fields.episodeId === undefined ? current.episodeId : fields.episodeId,
      fields.outputPath === undefined ? current.outputPath : fields.outputPath,
      now,
      id,
    )
    return loadById(id)
  }

  const pickNarrator = (desk: VoiceStudioDesk) => {
    const defaultId = desk.config.defaultNarratorId?.trim()
    if (!defaultId) {
      return {
        id: '',
        name: 'Chưa chọn',
        ready: false,
        detail: 'Chưa xác nhận giọng mặc định. Mở Cài đặt → Người kể để nghe thử và Select as Default.',
        previewPath: null,
      }
    }
    const selected = desk.profiles.find((profile) => profile.id === defaultId) ?? null
    if (!selected) {
      return {
        id: defaultId,
        name: defaultId,
        ready: false,
        detail: 'Giọng mặc định đã lưu không còn trong thư viện. Hãy chọn lại. Không tự đổi sang giọng khác.',
        previewPath: null,
      }
    }
    const engine = desk.engines.find((item) => item.id === selected.engine)
    const saved = desk.config.voicevoxNarrator
    const speakerMissing =
      selected.engine === 'voicevox' &&
      saved &&
      selected.speakerId != null &&
      saved.styleId !== selected.speakerId
    const ready =
      !speakerMissing &&
      selected.approved &&
      selected.permissionConfirmed &&
      selected.samples.length > 0 &&
      engine?.status === 'ready'
    const detail = speakerMissing
      ? 'Giọng mặc định không khớp cấu hình đã lưu. Hãy chọn lại trong Settings → Người kể.'
      : !selected.permissionConfirmed
        ? 'Chưa xác nhận quyền sử dụng giọng.'
        : selected.samples.length === 0
          ? 'Chưa có mẫu giọng. Đây chưa phải giọng đọc dùng được.'
          : !selected.approved
            ? 'Hồ sơ chưa được duyệt làm người kể.'
            : engine?.status !== 'ready'
              ? engine?.detail || 'Engine giọng chưa sẵn sàng.'
              : saved?.credit
                ? `Người kể mặc định sẵn sàng. Credit: ${saved.credit}`
                : 'Người kể nữ tiếng Nhật đã sẵn sàng.'
    return {
      id: selected.id,
      name: selected.name,
      ready,
      detail,
      previewPath: selected.referenceAudioPaths[0] ?? saved?.previewPath ?? null,
      styleId: saved?.styleId ?? selected.speakerId,
      speakerName: saved?.speakerName ?? selected.speakerName?.split('/')[0]?.trim() ?? selected.name,
      styleName: saved?.styleName ?? selected.speakerName?.split('/')[1]?.trim() ?? 'ノーマル',
    }
  }

  const audioBlockersFor = (
    production: VideoProduction | null,
    narrator: ReturnType<typeof pickNarrator>,
  ) => {
    const blockers: string[] = []
    if (!production?.japaneseScript.trim()) blockers.push('Chưa có kịch bản tiếng Nhật.')
    if (!narrator) blockers.push('Chưa có hồ sơ giọng trong Thư viện giọng.')
    else if (!narrator.ready) blockers.push(narrator.detail)
    return blockers
  }

  const blockersFor = (
    production: VideoProduction | null,
    narrator: ReturnType<typeof pickNarrator>,
    requireImageKey = false,
  ) => {
    const blockers = audioBlockersFor(production, narrator)
    const settingsRow = db.get<{ value_json: string }>(`SELECT value_json FROM settings WHERE key = 'app'`)
    try {
      const parsed = settingsRow ? (JSON.parse(settingsRow.value_json) as { ffmpegPath?: string }) : null
      if (!parsed?.ffmpegPath?.trim()) blockers.push('Chưa có đường dẫn FFmpeg trong Cài đặt.')
    } catch {
      blockers.push('Chưa đọc được cấu hình FFmpeg.')
    }
    if (requireImageKey && !input.hasOpenAiKey()) {
      blockers.push('Chưa có API key OpenAI để tạo ảnh. Mở Cài đặt → Providers để lưu key.')
    }
    return blockers
  }

  const collectEpisodeVoicePaths = (episodeId: string) => {
    const scenes = db.all<{ id: string }>(
      'SELECT id FROM scenes WHERE episode_id = ? ORDER BY number ASC',
      episodeId,
    )
    const wavPaths: string[] = []
    for (const scene of scenes) {
      const take = db.get<{ status: string; wav_path: string | null }>(
        'SELECT status, wav_path FROM voice_takes WHERE scene_id = ?',
        scene.id,
      )
      if (!take || take.status !== 'succeeded' || !take.wav_path || !existsSync(take.wav_path)) {
        return { ok: false as const, scenes, wavPaths: [] as string[] }
      }
      wavPaths.push(take.wav_path)
    }
    return { ok: scenes.length > 0, scenes, wavPaths }
  }

  const finishAudioExport = async (productionId: string, episodeId: string) => {
    const production = loadById(productionId)
    if (!production) return
    patch(productionId, {
      stage: 'NARRATION_GENERATION',
      progress: 85,
      message: 'Đang ghép file audio lời kể…',
    })
    const collected = collectEpisodeVoicePaths(episodeId)
    if (!collected.ok || collected.wavPaths.length === 0) {
      patch(productionId, {
        status: 'failed',
        stage: 'FAILED',
        message: 'Chưa đủ voice.wav theo thứ tự cảnh để xuất audio.',
        progress: 100,
      })
      return
    }
    const exportDir = join(input.dataDir, 'exports', production.projectId)
    mkdirSync(exportDir, { recursive: true })
    const mergedPath = join(exportDir, 'narration_merged.wav')
    const merged = mergeNarrationWavs({ wavPaths: collected.wavPaths, outputPath: mergedPath })
    if (!merged.ok) {
      patch(productionId, { status: 'failed', stage: 'FAILED', message: merged.message, progress: 100 })
      return
    }
    const defaultName = safeAudioFileName(production.episodeTitle || 'narration', 'wav')
    const target = await askSavePath({
      title: 'Xuất file audio lời kể',
      defaultPath: defaultName,
      filters: [
        { name: 'WAV', extensions: ['wav'] },
        { name: 'MP3', extensions: ['mp3'] },
      ],
    })
    if (!target) {
      // Still keep the merged file under dataDir so the user can find it later.
      patch(productionId, {
        status: 'completed',
        stage: 'COMPLETED',
        progress: 100,
        audioDurationMs: merged.data.durationMs,
        outputPath: merged.data.filePath,
        message: `Đã tạo audio lời kể (${Math.round(merged.data.durationMs / 1000)}s). Bạn đã hủy hộp thoại lưu — file nằm tại: ${merged.data.filePath}`,
      })
      logger.info('production', 'audio export kept in dataDir', { id: productionId, path: merged.data.filePath })
      return
    }
    const settingsRow = db.get<{ value_json: string }>(`SELECT value_json FROM settings WHERE key = 'app'`)
    let ffmpegPath: string | null = null
    try {
      const parsed = settingsRow ? (JSON.parse(settingsRow.value_json) as { ffmpegPath?: string }) : null
      ffmpegPath = parsed?.ffmpegPath?.trim() || null
    } catch {
      ffmpegPath = null
    }
    const saved = await copyOrConvertAudio({
      sourceWav: merged.data.filePath,
      targetPath: target,
      ffmpegPath,
      runFfmpeg: input.runFfmpeg,
    })
    if (!saved.ok) {
      // Prefer keeping a usable WAV even when MP3 conversion fails.
      const fallback = join(dirname(target), `${basename(target).replace(/\.[^.]+$/, '') || 'narration'}.wav`)
      try {
        copyFileSync(merged.data.filePath, fallback)
        patch(productionId, {
          status: 'completed',
          stage: 'COMPLETED',
          progress: 100,
          audioDurationMs: merged.data.durationMs,
          outputPath: fallback,
          message: `${saved.message}`,
        })
        return
      } catch {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: saved.message,
          progress: 100,
          outputPath: merged.data.filePath,
        })
        return
      }
    }
    patch(productionId, {
      status: 'completed',
      stage: 'COMPLETED',
      progress: 100,
      audioDurationMs: merged.data.durationMs,
      outputPath: saved.filePath,
      message: `Đã xuất audio lời kể (${Math.round(merged.data.durationMs / 1000)}s): ${saved.filePath}`,
    })
    logger.info('production', 'audio export completed', { id: productionId, path: saved.filePath })
  }

  const USER_WAIT_CODES = new Set(['muse_login', 'budget_unconfigured', 'provider_budget', 'image_cap', 'total_budget', 'muse_budget'])

  const waitJobs = async (
    jobIds: string[],
    onTick?: () => void,
  ): Promise<
    | { ok: true }
    | { ok: false; waiting: true; waitCode: string; message: string }
    | { ok: false; waiting: false; message: string }
  > => {
    const unique = [...new Set(jobIds.filter(Boolean))]
    if (unique.length === 0) return { ok: true }
    for (;;) {
      await input.jobs.settle()
      onTick?.()
      const blocked = unique.map((id) => input.jobs.get(id)).find((job) => job && job.waitCode)
      if (blocked?.waitCode) {
        const waiting = USER_WAIT_CODES.has(blocked.waitCode) || blocked.waitCode === 'muse_unsupported'
        if (waiting) {
          return {
            ok: false,
            waiting: true,
            waitCode: blocked.waitCode,
            message: blocked.errorMessage || `Job đang chờ: ${blocked.waitCode}`,
          }
        }
        return { ok: false, waiting: false, message: blocked.errorMessage || `Job bị dừng: ${blocked.waitCode}` }
      }
      const failed = unique
        .map((id) => input.jobs.get(id))
        .find((job) => job && (job.status === 'failed' || job.status === 'cancelled'))
      if (failed) {
        return { ok: false, waiting: false, message: failed.errorMessage || `Job ${failed.status}` }
      }
      const pending = unique.filter((id) => {
        const job = input.jobs.get(id)
        return job && (job.status === 'queued' || job.status === 'running') && !job.waitCode
      })
      if (pending.length === 0) {
        const stillWaiting = unique.map((id) => input.jobs.get(id)).find((job) => job && job.waitCode)
        if (stillWaiting?.waitCode) {
          return {
            ok: false,
            waiting: true,
            waitCode: stillWaiting.waitCode,
            message: stillWaiting.errorMessage || stillWaiting.waitCode,
          }
        }
        return { ok: true }
      }
      await sleep(80)
    }
  }

  const parkProduction = (
    productionId: string,
    wait: { waitCode: string; message: string },
    imageDone: number,
    imageTotal: number,
  ) => {
    const isLogin = wait.waitCode === 'muse_login'
    const isBudget =
      wait.waitCode === 'budget_unconfigured' ||
      wait.waitCode === 'provider_budget' ||
      wait.waitCode === 'image_cap' ||
      wait.waitCode === 'total_budget'
    const status: ProductionStatus = isLogin ? 'waiting_user_login' : isBudget ? 'waiting_budget' : 'blocked'
    const stage: ProductionStage = isLogin ? 'WAITING_USER_LOGIN' : isBudget ? 'WAITING_BUDGET' : 'IMAGE_GENERATION'
    const progress = 55 + Math.round((imageDone / Math.max(1, imageTotal)) * 25)
    patch(productionId, {
      status,
      stage,
      progress: Math.min(85, progress),
      completedScenes: imageDone,
      message: isLogin
        ? `WAITING FOR MUSE LOGIN — ảnh ${imageDone}/${imageTotal}. ${wait.message}`
        : isBudget
          ? `OPENAI IMAGE BLOCKED (budget) — ảnh ${imageDone}/${imageTotal}. ${wait.message}`
          : `OPENAI IMAGE GENERATION FAILED — ảnh ${imageDone}/${imageTotal}. ${wait.message}`,
    })
  }

  const readAppSettings = () => {
    const current = db.get<{ value_json: string }>(`SELECT value_json FROM settings WHERE key = 'app'`)
    try {
      return current
        ? (JSON.parse(current.value_json) as {
            openaiMonthlyCapUsd?: number
            museMonthlyCapCredits?: number
            globalImageCap?: number
            openaiImagePriceUsd?: number
            imageProviderMode?: string
          })
        : null
    } catch {
      return null
    }
  }

  const imageProviderMode = () => {
    const mode = readAppSettings()?.imageProviderMode
    if (
      mode === 'muse_only' ||
      mode === 'muse_then_openai' ||
      mode === 'openai_only' ||
      mode === 'openai_then_muse'
    ) {
      return mode
    }
    return 'openai_then_muse'
  }

  const budgetReady = (): { ok: true } | { ok: false; message: string } => {
    try {
      const parsed = readAppSettings()
      const mode = imageProviderMode()
      const imageCap = Number(parsed?.globalImageCap ?? 0)
      if (imageCap <= 0) {
        return {
          ok: false,
          message: `Hạn mức ảnh toàn cục = ${imageCap}. Vào Cài đặt → Ngân sách và đặt global image cap > 0.`,
        }
      }
      if (mode === 'muse_only') {
        const museCap = Number(parsed?.museMonthlyCapCredits ?? 0)
        if (museCap <= 0) {
          return {
            ok: false,
            message: `Chế độ chỉ Muse cần hạn mức Muse credits > 0 (hiện ${museCap}).`,
          }
        }
        return { ok: true }
      }
      const price = Number(parsed?.openaiImagePriceUsd ?? 0)
      const openaiCap = Number(parsed?.openaiMonthlyCapUsd ?? 0)
      if (mode === 'muse_then_openai' && input.hasOpenAiKey() === false) {
        // Muse primary can run without OpenAI budget if Muse alone is configured.
        const museCap = Number(parsed?.museMonthlyCapCredits ?? 0)
        if (museCap > 0) return { ok: true }
      }
      if (price <= 0 || openaiCap <= 0) {
        return {
          ok: false,
          message: `Ngân sách OpenAI chưa cấu hình (đơn giá=${price}, hạn mức ảnh=${imageCap}, hạn mức OpenAI=${openaiCap}). Vào Cài đặt → Ngân sách và đặt các giá trị > 0.`,
        }
      }
      return { ok: true }
    } catch {
      return { ok: false, message: 'Không đọc được cấu hình ngân sách ảnh.' }
    }
  }

  const buildStageProgress = (production: VideoProduction | null): PipelineStageProgress | null => {
    if (!production) return null
    const episodeId = production.episodeId
    const sceneRows = episodeId
      ? db.all<{ id: string }>('SELECT id FROM scenes WHERE episode_id = ? ORDER BY number ASC', episodeId)
      : []
    const total = sceneRows.length || production.totalScenes
    const voiceDone = sceneRows.filter((row) => {
      const take = db.get<{ status: string; wav_path: string | null }>(
        'SELECT status, wav_path FROM voice_takes WHERE scene_id = ?',
        row.id,
      )
      return take?.status === 'succeeded' && take.wav_path && existsSync(take.wav_path)
    }).length
    const imageDone = sceneRows.filter((row) => {
      const asset = db.get<{ file_path: string }>(
        `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
        row.id,
      )
      return Boolean(asset?.file_path && existsSync(asset.file_path))
    }).length
    const waitingLogin = production.status === 'waiting_user_login' || production.stage === 'WAITING_USER_LOGIN'
    const waitingBudget = production.status === 'waiting_budget' || production.stage === 'WAITING_BUDGET'
    const scriptDone = Boolean(episodeId) || ['NARRATION_GENERATION', 'IMAGE_PLANNING', 'IMAGE_GENERATION', 'TIMELINE_SYNC', 'VIDEO_RENDER', 'COMPLETED'].includes(production.stage ?? '')
    const narrationDone = voiceDone > 0 && voiceDone >= total && total > 0
    const imagesCompleted = imageDone > 0 && imageDone >= total && total > 0
    const videoOutput =
      Boolean(production.outputPath) &&
      existsSync(production.outputPath!) &&
      production.outputPath!.toLowerCase().endsWith('.mp4')
    const audioOnlyDone =
      production.status === 'completed' &&
      Boolean(production.outputPath) &&
      /\.(wav|mp3)$/i.test(production.outputPath || '')
    const timelineDone = production.stage === 'VIDEO_RENDER' || videoOutput
    const renderDone = production.status === 'completed' && videoOutput
    const imagesRunning =
      !audioOnlyDone && (production.stage === 'IMAGE_GENERATION' || (production.status === 'running' && !audioOnly.has(production.id)))
    return {
      script: production.status === 'failed' && !scriptDone ? 'failed' : scriptDone ? 'completed' : 'pending',
      narration:
        production.status === 'failed' && scriptDone && !narrationDone
          ? 'failed'
          : narrationDone || audioOnlyDone
            ? 'completed'
            : 'pending',
      images: {
        status: waitingLogin
          ? 'waiting_user_login'
          : waitingBudget
            ? 'waiting_budget'
            : imagesCompleted
              ? 'completed'
              : audioOnlyDone
                ? 'pending'
                : imagesRunning
                  ? 'running'
                  : production.status === 'failed'
                    ? 'failed'
                    : 'pending',
        done: imageDone,
        total: total || production.imageCount || 0,
      },
      timeline: renderDone || timelineDone ? 'completed' : 'pending',
      render: renderDone ? 'completed' : 'pending',
    }
  }

  const finishFromImages = async (productionId: string, episodeId: string, imageSceneIds: string[]) => {
    patch(productionId, {
      status: 'running',
      stage: 'TIMELINE_SYNC',
      progress: 88,
      completedScenes: imageSceneIds.length,
      message: 'Đang đồng bộ timeline audio / ảnh / phụ đề…',
    })
    for (const sceneId of imageSceneIds) {
      const desk = input.scenes.desk(sceneId)
      if (!desk.ok) {
        patch(productionId, { status: 'failed', stage: 'FAILED', message: desk.error.message, progress: Math.min(90, 88) })
        return
      }
      const hasImage = desk.data.assets.some((asset) => asset.role === 'image' && existsSync(asset.filePath))
      const hasVoice = desk.data.assets.some((asset) => asset.role === 'voice' && existsSync(asset.filePath))
      if (!hasImage || !hasVoice) {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: `Cảnh ${sceneId} thiếu ảnh hoặc audio trên đĩa.`,
          progress: 90,
        })
        return
      }
    }

    patch(productionId, {
      stage: 'VIDEO_RENDER',
      progress: 92,
      message: 'Đang render MP4 bằng FFmpeg…',
    })
    const production = loadById(productionId)
    if (!production) return
    const render = input.scenes.renderEpisode(episodeId)
    if (!render.ok) {
      patch(productionId, { status: 'failed', stage: 'FAILED', message: render.error.message, progress: 92 })
      return
    }
    const renderWait = await waitJobs([render.data.jobId])
    if (!renderWait.ok) {
      patch(productionId, {
        status: 'failed',
        stage: 'FAILED',
        message: renderWait.message,
        progress: 95,
      })
      return
    }
    const renderJob = input.jobs.get(render.data.jobId)
    if (!renderJob || renderJob.status !== 'succeeded') {
      patch(productionId, {
        status: 'failed',
        stage: 'FAILED',
        message: renderJob?.errorMessage || 'Render video thất bại.',
        progress: 95,
      })
      return
    }
    const outputs = input.scenes.outputs(production.projectId)
    if (!outputs.ok) {
      patch(productionId, { status: 'failed', stage: 'FAILED', message: outputs.error.message, progress: 95 })
      return
    }
    const episodeOutput = outputs.data.find((item) => item.episodeId === episodeId && item.scope === 'episode')
    const outputPath =
      episodeOutput?.filePath ?? join(input.dataDir, 'library', production.projectId, 'EP01', 'episode.mp4')
    if (!existsSync(outputPath)) {
      patch(productionId, {
        status: 'failed',
        stage: 'FAILED',
        message: 'Render xong nhưng không tìm thấy file MP4 trên đĩa.',
        progress: 95,
      })
      return
    }
    patch(productionId, {
      status: 'completed',
      stage: 'COMPLETED',
      progress: 100,
      outputPath,
      message: `Hoàn tất. MP4: ${outputPath}`,
      completedScenes: imageSceneIds.length,
      failedScenes: 0,
    })
    logger.info('production', 'pipeline completed', { id: productionId, outputPath })
  }

  const runPipeline = async (productionId: string) => {
    if (running.has(productionId)) return
    running.add(productionId)
    try {
      const production = loadById(productionId)
      if (!production) return
      const deskResult = await input.voiceDesk()
      if (!deskResult.ok) {
        patch(productionId, { status: 'failed', stage: 'FAILED', message: deskResult.error.message, progress: 100 })
        return
      }
      const narrator = pickNarrator(deskResult.data)
      if (!narrator.ready || narrator.styleId == null) {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: narrator.detail || 'Giọng kể chưa sẵn sàng.',
          progress: 100,
        })
        return
      }

      // --- SCRIPT_ANALYSIS ---
      patch(productionId, {
        status: 'running',
        stage: 'SCRIPT_ANALYSIS',
        progress: 5,
        message: 'Đang phân tích kịch bản tiếng Nhật…',
      })
      const plannedCount =
        production.imageCountMode === 'manual'
          ? production.imageCount
          : estimateImageCountFromScript(production.japaneseScript)
      const analysis = analyzeJapaneseScript(production.japaneseScript, plannedCount)
      if (analysis.scenes.length === 0) {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: 'Không tách được cảnh từ kịch bản.',
          progress: 100,
        })
        return
      }

      const episodeNumber =
        (db.get<{ n: number }>('SELECT COALESCE(MAX(number), 0) AS n FROM episodes WHERE project_id = ?', production.projectId)
          ?.n ?? 0) + 1
      const episode = input.story.saveEpisode({
        projectId: production.projectId,
        number: episodeNumber,
        title: production.episodeTitle || `Tập ${episodeNumber}`,
        summary: `Auto production ${production.id}`,
      })
      if (!episode.ok) {
        patch(productionId, { status: 'failed', stage: 'FAILED', message: episode.error.message, progress: 100 })
        return
      }
      const episodeId = episode.data.id
      patch(productionId, { episodeId })

      const chapterMap = new Map<number, string>()
      for (const chapter of analysis.chapters) {
        const saved = input.story.saveChapter({
          projectId: production.projectId,
          episodeId,
          number: chapter.number,
          title: chapter.title,
          summary: chapter.summary,
        })
        if (!saved.ok) {
          patch(productionId, { status: 'failed', stage: 'FAILED', message: saved.error.message, progress: 100 })
          return
        }
        chapterMap.set(chapter.number, saved.data.id)
      }

      const characterIds = new Map<string, string>()
      for (const [name, reference] of Object.entries(analysis.characterRefs)) {
        const existingChar = db.get<{ id: string }>(
          'SELECT id FROM characters WHERE project_id = ? AND name = ? LIMIT 1',
          production.projectId,
          name,
        )
        if (existingChar) {
          characterIds.set(name, existingChar.id)
          continue
        }
        const saved = input.story.saveCharacter({
          projectId: production.projectId,
          name,
          age: '',
          gender: '',
          appearance: reference.slice(0, 200),
          hairColor: '',
          hairStyle: '',
          eyes: '',
          outfit: '',
          accessories: '',
          personality: '',
          voice: 'narration',
          referenceImages: [],
          negativePrompt: 'text, watermark, logo, deformed face',
          characterLock: true,
          debutEpisode: 1,
          exitEpisode: null,
        })
        if (saved.ok) characterIds.set(name, saved.data.id)
      }

      const sceneIds: string[] = []
      for (const scene of analysis.scenes) {
        const chapterId = chapterMap.get(scene.chapterNumber)
        if (!chapterId) continue
        const cast = scene.characters
          .map((name) => characterIds.get(name))
          .filter((id): id is string => Boolean(id))
          .map((characterId) => ({ characterId, outfit: '', hairColor: '' }))
        const saved = input.story.saveScene({
          projectId: production.projectId,
          episodeId,
          chapterId,
          number: scene.number,
          title: `Cảnh ${scene.number}`,
          content: scene.narrationText,
          setting: scene.location,
          timeLabel: scene.timeLabel,
          timeOrder: scene.number,
          cast,
          action: scene.action,
          emotion: scene.emotion,
          camera: scene.climax ? 'cận cảnh kịch tính' : 'trung cảnh',
          lighting: scene.timeLabel === '夜' || scene.timeLabel === '深夜' ? 'ánh sáng đêm' : 'ánh sáng tự nhiên',
          imagePrompt: scene.imagePrompt,
          negativePrompt: 'text, watermark, logo, subtitles, deformed hands, extra limbs',
          narration: scene.narrationText,
          continuity: [],
          props: [],
        })
        if (!saved.ok) {
          patch(productionId, { status: 'failed', stage: 'FAILED', message: saved.error.message, progress: 100 })
          return
        }
        sceneIds.push(saved.data.id)
      }

      patch(productionId, {
        stage: 'SCRIPT_ANALYSIS',
        progress: 15,
        totalScenes: sceneIds.length,
        completedScenes: 0,
        failedScenes: 0,
        imageCount: sceneIds.length,
        message: `Đã phân tích ${sceneIds.length} cảnh minh họa.`,
      })

      // --- NARRATION_GENERATION ---
      patch(productionId, {
        stage: 'NARRATION_GENERATION',
        progress: 20,
        message: 'Đang tạo narration VOICEVOX…',
      })
      const castSaved = input.voice.saveCast({
        projectId: production.projectId,
        styleId: narrator.styleId,
        speakerName: narrator.speakerName || narrator.name,
        styleName: narrator.styleName || 'ノーマル',
      })
      if (!castSaved.ok) {
        patch(productionId, { status: 'failed', stage: 'FAILED', message: castSaved.error.message, progress: 100 })
        return
      }

      const voiceJobIds: string[] = []
      for (let index = 0; index < sceneIds.length; index += 1) {
        const sceneId = sceneIds[index]
        const scene = analysis.scenes[index]
        if (!sceneId || !scene) continue
        const existing = db.get<{ status: string; wav_path: string | null }>(
          'SELECT status, wav_path FROM voice_takes WHERE scene_id = ?',
          sceneId,
        )
        if (existing?.status === 'succeeded' && existing.wav_path && existsSync(existing.wav_path)) {
          continue
        }
        const japanese = input.voice.saveJapanese({ sceneId, japanese: scene.narrationText })
        if (!japanese.ok) {
          patch(productionId, { status: 'failed', stage: 'FAILED', message: japanese.error.message, progress: 100 })
          return
        }
        const queued = input.voice.enqueue({ sceneId, confirm: true })
        if (!queued.ok) {
          patch(productionId, { status: 'failed', stage: 'FAILED', message: queued.error.message, progress: 100 })
          return
        }
        voiceJobIds.push(queued.data.jobId)
      }

      const voiceWait = await waitJobs(voiceJobIds, () => {
        const done = sceneIds.filter((sceneId) => {
          const take = db.get<{ status: string }>('SELECT status FROM voice_takes WHERE scene_id = ?', sceneId)
          return take?.status === 'succeeded'
        }).length
        patch(productionId, {
          completedScenes: done,
          progress: 20 + Math.round((done / Math.max(1, sceneIds.length)) * 25),
          message: `Narration ${done}/${sceneIds.length}`,
        })
      })
      if (!voiceWait.ok) {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: voiceWait.message,
          progress: 45,
        })
        return
      }

      const failedVoice = sceneIds.filter((sceneId) => {
        const take = db.get<{ status: string; error_message: string | null }>(
          'SELECT status, error_message FROM voice_takes WHERE scene_id = ?',
          sceneId,
        )
        return !take || take.status !== 'succeeded'
      })
      if (failedVoice.length > 0) {
        const first = db.get<{ error_message: string | null }>(
          'SELECT error_message FROM voice_takes WHERE scene_id = ?',
          failedVoice[0],
        )
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          failedScenes: failedVoice.length,
          message: first?.error_message || 'Một số đoạn narration tạo thất bại.',
          progress: 100,
        })
        return
      }

      const audioDurationMs = sceneIds.reduce((sum, sceneId) => {
        const take = db.get<{ duration_ms: number }>('SELECT duration_ms FROM voice_takes WHERE scene_id = ?', sceneId)
        return sum + (take?.duration_ms ?? 0)
      }, 0)

      if (audioOnly.has(productionId)) {
        audioOnly.delete(productionId)
        patch(productionId, {
          stage: 'NARRATION_GENERATION',
          progress: 70,
          audioDurationMs,
          episodeId,
          message: 'Narration xong — đang xuất file audio…',
        })
        await finishAudioExport(productionId, episodeId)
        return
      }

      // --- IMAGE_PLANNING ---
      patch(productionId, {
        stage: 'IMAGE_PLANNING',
        progress: 50,
        audioDurationMs,
        message: 'Đang tính số ảnh từ thời lượng narration…',
      })
      const audioSeconds = audioDurationMs / 1000
      const autoImages = estimateImageCountFromAudioSeconds(audioSeconds)
      // One real image per analyzed scene, ordered by scene.number (FIFO Muse / OpenAI).
      const imageSceneIds = sceneIds
      const avgSec = imageSceneIds.length > 0 ? audioSeconds / imageSceneIds.length : audioSeconds
      patch(productionId, {
        imageCount: imageSceneIds.length,
        audioDurationMs,
        totalScenes: imageSceneIds.length,
        message: `Kế hoạch ${imageSceneIds.length} ảnh theo thứ tự cảnh (audio ${Math.round(audioSeconds)}s, ~${Math.round(avgSec)}s/ảnh, công thức dài ~${autoImages} ảnh).`,
        progress: 55,
      })
      if (imageSceneIds.length > 0 && avgSec > 20) {
        logger.warn('production', 'scenes longer than slideshow cadence', {
          id: productionId,
          scenes: imageSceneIds.length,
          avgSec: Math.round(avgSec),
          suggested: autoImages,
        })
      }

      const mode = imageProviderMode()
      if (mode === 'openai_only' || mode === 'openai_then_muse') {
        if (!input.hasOpenAiKey()) {
          patch(productionId, {
            status: 'failed',
            stage: 'FAILED',
            message: 'Chưa có API key OpenAI để tạo ảnh. Không tạo ảnh giả.',
            progress: 55,
          })
          return
        }
      } else if (mode === 'muse_then_openai') {
        if (!input.hasOpenAiKey()) {
          // Muse browser can still run; OpenAI fallback sẽ bỏ qua nếu không có key.
          patch(productionId, {
            message: 'Không có OpenAI key — sẽ ưu tiên Muse trên trình duyệt theo thứ tự cảnh.',
          })
        }
      } else if (mode === 'muse_only') {
        patch(productionId, {
          message: 'Chế độ chỉ Muse — tạo ảnh tuần tự trên trình duyệt rồi download theo thứ tự cảnh.',
        })
      }
      const budget = budgetReady()
      if (!budget.ok) {
        parkProduction(productionId, { waitCode: 'budget_unconfigured', message: budget.message }, 0, imageSceneIds.length)
        return
      }

      // --- IMAGE_GENERATION ---
      // Jobs claim FIFO by created_at so Muse browser downloads stay in scene order.
      patch(productionId, {
        status: 'running',
        stage: 'IMAGE_GENERATION',
        progress: 58,
        completedScenes: 0,
        message:
          mode === 'muse_only' || mode === 'muse_then_openai'
            ? 'Đang tạo ảnh Muse trên trình duyệt theo thứ tự cảnh…'
            : 'Đang gọi provider tạo ảnh…',
      })
      const imageJobIds: string[] = []
      for (let index = 0; index < imageSceneIds.length; index += 1) {
        const sceneId = imageSceneIds[index]
        const plan = analysis.scenes[index]
        if (!sceneId || !plan) continue
        const existingImage = db.get<{ file_path: string }>(
          `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
          sceneId,
        )
        if (existingImage?.file_path && existsSync(existingImage.file_path)) continue
        const active = db.get<{ id: string; wait_code: string | null }>(
          `SELECT id, wait_code FROM jobs
           WHERE type = 'image.generate' AND project_id = ? AND status IN ('queued', 'running')
             AND payload_json LIKE ?
           ORDER BY created_at DESC LIMIT 1`,
          production.projectId,
          `%"sceneId":"${sceneId}"%`,
        )
        if (active) {
          imageJobIds.push(active.id)
          continue
        }
        const chapterId = chapterMap.get(plan.chapterNumber)
        const queued = input.images.enqueue({
          sceneId,
          chapterId: chapterId ?? undefined,
          prompt: plan.imagePrompt,
        })
        if (!queued.ok) {
          patch(productionId, { status: 'failed', stage: 'FAILED', message: queued.error.message, progress: 58 })
          return
        }
        imageJobIds.push(queued.data.job.id)
      }

      const imageWait = await waitJobs(imageJobIds, () => {
        const done = imageSceneIds.filter((sceneId) => {
          const asset = db.get<{ file_path: string }>(
            `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
            sceneId,
          )
          return Boolean(asset?.file_path && existsSync(asset.file_path))
        }).length
        patch(productionId, {
          status: 'running',
          stage: 'IMAGE_GENERATION',
          completedScenes: done,
          progress: 58 + Math.round((done / Math.max(1, imageSceneIds.length)) * 25),
          message: `Ảnh ${done}/${imageSceneIds.length}`,
        })
      })
      if (!imageWait.ok) {
        const done = imageSceneIds.filter((sceneId) => {
          const asset = db.get<{ file_path: string }>(
            `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
            sceneId,
          )
          return Boolean(asset?.file_path && existsSync(asset.file_path))
        }).length
        if (imageWait.waiting) {
          parkProduction(
            productionId,
            { waitCode: imageWait.waitCode, message: imageWait.message },
            done,
            imageSceneIds.length,
          )
          return
        }
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: `OPENAI IMAGE GENERATION FAILED — ${imageWait.message}`,
          completedScenes: done,
          progress: 58 + Math.round((done / Math.max(1, imageSceneIds.length)) * 25),
        })
        return
      }

      const failedImages = imageSceneIds.filter((sceneId) => {
        const asset = db.get<{ file_path: string }>(
          `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
          sceneId,
        )
        return !(asset?.file_path && existsSync(asset.file_path))
      })
      if (failedImages.length > 0) {
        const failedJob = db.get<{ error_message: string | null }>(
          `SELECT error_message FROM jobs WHERE type = 'image.generate' AND project_id = ? AND status = 'failed' ORDER BY updated_at DESC LIMIT 1`,
          production.projectId,
        )
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          failedScenes: failedImages.length,
          message: failedJob?.error_message || `Thiếu ${failedImages.length} ảnh. Không báo thành công khi chưa có ảnh.`,
          progress: 80,
        })
        return
      }

      await finishFromImages(productionId, episodeId, imageSceneIds)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Pipeline lỗi không xác định.'
      logger.error('production', message, { id: productionId })
      patch(productionId, { status: 'failed', stage: 'FAILED', message, progress: 90 })
    } finally {
      audioOnly.delete(productionId)
      running.delete(productionId)
    }
  }

  const continueImagesThenRender = async (productionId: string) => {
    if (running.has(productionId)) return
    running.add(productionId)
    try {
      const production = loadById(productionId)
      if (!production?.episodeId) {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: 'Không có episode để tiếp tục. Hãy chạy Tạo video lại.',
          progress: 50,
        })
        return
      }
      const budget = budgetReady()
      if (!budget.ok) {
        parkProduction(productionId, { waitCode: 'budget_unconfigured', message: budget.message }, 0, production.totalScenes)
        return
      }
      const sceneIds = db
        .all<{ id: string }>('SELECT id FROM scenes WHERE episode_id = ? ORDER BY number ASC', production.episodeId)
        .map((row) => row.id)
      if (sceneIds.length === 0) {
        patch(productionId, { status: 'failed', stage: 'FAILED', message: 'Episode không còn cảnh.', progress: 50 })
        return
      }
      const resumed = input.images.resumeWaiting(production.projectId)
      if (!resumed.ok) {
        patch(productionId, { status: 'failed', stage: 'FAILED', message: resumed.error.message, progress: 58 })
        return
      }

      const sceneHasImage = (sceneId: string) => {
        const asset = db.get<{ file_path: string }>(
          `SELECT file_path FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
          sceneId,
        )
        return Boolean(asset?.file_path && existsSync(asset.file_path))
      }

      // Re-attach outputs already downloaded (e.g. Muse WebP that previously failed PNG attach).
      for (const sceneId of sceneIds) {
        if (sceneHasImage(sceneId)) continue
        const output = db.get<{
          id: string
          image_path: string
          provider: string
          model: string | null
          prompt: string
          estimated_cost: number
          actual_cost: number
        }>(
          `SELECT id, image_path, provider, model, prompt, estimated_cost, actual_cost
           FROM image_outputs
           WHERE scene_id = ? AND image_path IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`,
          sceneId,
        )
        if (!output?.image_path || !existsSync(output.image_path)) continue
        const attached = await input.scenes.publishGeneratedImage({
          sceneId,
          sourcePath: output.image_path,
          outputId: output.id,
          provider: output.provider,
          model: output.model ?? output.provider,
          prompt: output.prompt,
          estimatedCost: output.estimated_cost,
          actualCost: output.actual_cost,
        })
        if (attached) {
          db.run(`UPDATE image_outputs SET status = 'saved' WHERE id = ?`, output.id)
          logger.info('production', 'reattached existing image output', { sceneId, outputId: output.id })
        }
      }

      const pendingJobs: string[] = db
        .all<{ id: string }>(
          `SELECT id FROM jobs
           WHERE type = 'image.generate' AND project_id = ? AND status IN ('queued', 'running')
           ORDER BY created_at ASC`,
          production.projectId,
        )
        .map((row) => row.id)

      for (const sceneId of sceneIds) {
        if (sceneHasImage(sceneId)) continue
        const active = db.get<{ id: string }>(
          `SELECT id FROM jobs
           WHERE type = 'image.generate' AND project_id = ? AND status IN ('queued', 'running')
             AND payload_json LIKE ?
           ORDER BY created_at DESC LIMIT 1`,
          production.projectId,
          `%"sceneId":"${sceneId}"%`,
        )
        if (active) {
          if (!pendingJobs.includes(active.id)) pendingJobs.push(active.id)
          continue
        }
        const plan = db.get<{ image_prompt: string | null; chapter_id: string | null }>(
          `SELECT image_prompt, chapter_id FROM scene_plans WHERE scene_id = ?`,
          sceneId,
        )
        const queued = input.images.enqueue({
          sceneId,
          chapterId: plan?.chapter_id ?? undefined,
          prompt: plan?.image_prompt?.trim() || `Anime slideshow still for scene ${sceneId}`,
        })
        if (!queued.ok) {
          patch(productionId, { status: 'failed', stage: 'FAILED', message: queued.error.message, progress: 58 })
          return
        }
        pendingJobs.push(queued.data.job.id)
      }

      patch(productionId, {
        status: 'running',
        stage: 'IMAGE_GENERATION',
        progress: 60,
        message: `Tiếp tục ${pendingJobs.length} job ảnh (giữ nguyên WAV đã tạo)…`,
      })
      const imageWait = await waitJobs(pendingJobs, () => {
        const done = sceneIds.filter((id) => sceneHasImage(id)).length
        patch(productionId, {
          status: 'running',
          stage: 'IMAGE_GENERATION',
          completedScenes: done,
          progress: 58 + Math.round((done / Math.max(1, sceneIds.length)) * 25),
          message: `Ảnh ${done}/${sceneIds.length}`,
        })
      })
      const done = sceneIds.filter((id) => sceneHasImage(id)).length
      if (!imageWait.ok) {
        if (imageWait.waiting) {
          parkProduction(productionId, { waitCode: imageWait.waitCode, message: imageWait.message }, done, sceneIds.length)
          return
        }
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: `OPENAI IMAGE GENERATION FAILED — ${imageWait.message}`,
          completedScenes: done,
          progress: 70,
        })
        return
      }
      if (done < sceneIds.length) {
        patch(productionId, {
          status: 'failed',
          stage: 'FAILED',
          message: `Vẫn thiếu ${sceneIds.length - done} ảnh sau khi tiếp tục.`,
          completedScenes: done,
          progress: 80,
        })
        return
      }
      await finishFromImages(productionId, production.episodeId, sceneIds)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không tiếp tục được pipeline.'
      logger.error('production', message, { id: productionId })
      patch(productionId, { status: 'failed', stage: 'FAILED', message, progress: 80 })
    } finally {
      running.delete(productionId)
    }
  }

  return {
    async get(projectId) {
      if (typeof projectId !== 'string' || !projectId) return failure('Thiếu dự án.')
      const project = db.get<{ id: string }>('SELECT id FROM projects WHERE id = ?', projectId)
      if (!project) return failure('Không tìm thấy dự án.', 'not_found')
      const deskResult = await input.voiceDesk()
      if (!deskResult.ok) return deskResult
      const production = load(projectId)
      const narrator = pickNarrator(deskResult.data)
      const script = production?.japaneseScript ?? ''
      const characterCount = Array.from(script).length
      const estimatedMinutes = characterCount === 0 ? 0 : Math.max(1, Math.round(characterCount / 300))
      const fromAudio =
        production && production.audioDurationMs > 0
          ? estimateImageCountFromAudioSeconds(production.audioDurationMs / 1000)
          : estimateImageCountFromScript(script)
      const estimatedImages =
        production?.imageCountMode === 'manual'
          ? production.imageCount
          : production?.status === 'completed' || production?.status === 'running'
            ? production.imageCount || fromAudio
            : fromAudio
      const stageProgress = buildStageProgress(production)
      const canContinue =
        production?.status === 'waiting_user_login' ||
        production?.status === 'waiting_budget' ||
        production?.stage === 'WAITING_USER_LOGIN' ||
        production?.stage === 'WAITING_BUDGET'
      return {
        ok: true as const,
        data: {
          production,
          narrator,
          blockers: blockersFor(production, narrator),
          audioBlockers: audioBlockersFor(production, narrator),
          estimatedMinutes,
          estimatedImages,
          characterCount,
          stageProgress,
          canContinue: Boolean(canContinue),
        },
      }
    },
    save(source) {
      const body = source && typeof source === 'object' && !Array.isArray(source) ? (source as Record<string, unknown>) : null
      if (!body || typeof body.projectId !== 'string') return failure('Thiếu dự án.')
      const project = db.get<{ id: string }>('SELECT id FROM projects WHERE id = ?', body.projectId)
      if (!project) return failure('Không tìm thấy dự án.', 'not_found')
      const episodeTitle = typeof body.episodeTitle === 'string' ? body.episodeTitle.trim() : 'Tập 1'
      const japaneseScript = typeof body.japaneseScript === 'string' ? body.japaneseScript : ''
      const narratorProfileId = typeof body.narratorProfileId === 'string' ? body.narratorProfileId : null
      const mode =
        body.imageCountMode === 'manual' ||
        (body.imageCountMode !== 'auto' && body.imageCount !== undefined && body.imageCount !== null && body.imageCount !== 'auto')
          ? 'manual'
          : 'auto'
      const imageCountRaw = Number(body.imageCount ?? estimateImageCountFromScript(japaneseScript))
      const imageCount =
        Number.isFinite(imageCountRaw) && imageCountRaw >= 1 && imageCountRaw <= MAX_IMAGES
          ? Math.round(imageCountRaw)
          : estimateImageCountFromScript(japaneseScript)
      const subtitlesEnabled = body.subtitlesEnabled === false ? 0 : 1
      const subtitleStyle = 'cinematic_bold'
      const existing = load(body.projectId)
      if (existing && (existing.status === 'running' || running.has(existing.id))) {
        return failure('Đang chạy pipeline. Hãy đợi hoàn tất trước khi lưu bản nháp mới.', 'validation')
      }
      const now = new Date().toISOString()
      const id = existing?.id ?? `prd_${randomUUID()}`
      const preservePipeline =
        existing &&
        (existing.status === 'waiting_user_login' ||
          existing.status === 'waiting_budget' ||
          existing.status === 'failed' ||
          existing.status === 'completed') &&
        existing.japaneseScript.trim() === japaneseScript.trim() &&
        Boolean(existing.episodeId)
      if (existing) {
        if (preservePipeline) {
          db.run(
            `UPDATE video_productions
             SET episode_title = ?, narrator_profile_id = ?, image_count = ?,
                 image_count_mode = ?, subtitles_enabled = ?, subtitle_style = ?, updated_at = ?
             WHERE id = ?`,
            episodeTitle || 'Tập 1',
            narratorProfileId,
            imageCount,
            mode,
            subtitlesEnabled,
            subtitleStyle,
            now,
            id,
          )
        } else {
          db.run(
            `UPDATE video_productions
             SET episode_title = ?, japanese_script = ?, narrator_profile_id = ?, image_count = ?,
                 image_count_mode = ?, subtitles_enabled = ?, subtitle_style = ?,
                 status = 'draft', stage = NULL, progress = 0, message = '',
                 total_scenes = 0, completed_scenes = 0, failed_scenes = 0,
                 audio_duration_ms = 0, episode_id = NULL, output_path = NULL, updated_at = ?
             WHERE id = ?`,
            episodeTitle || 'Tập 1',
            japaneseScript,
            narratorProfileId,
            imageCount,
            mode,
            subtitlesEnabled,
            subtitleStyle,
            now,
            id,
          )
        }
      } else {
        db.run(
          `INSERT INTO video_productions (
            id, project_id, episode_title, japanese_script, narrator_profile_id, image_count, image_count_mode,
            subtitles_enabled, subtitle_style, status, stage, progress, message,
            total_scenes, completed_scenes, failed_scenes, audio_duration_ms, episode_id, output_path,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, 0, '', 0, 0, 0, 0, NULL, NULL, ?, ?)`,
          id,
          body.projectId,
          episodeTitle || 'Tập 1',
          japaneseScript,
          narratorProfileId,
          imageCount,
          mode,
          subtitlesEnabled,
          subtitleStyle,
          now,
          now,
        )
      }
      logger.info('production', 'draft saved', { id, projectId: body.projectId })
      const saved = load(body.projectId)
      if (!saved) return failure('Không đọc lại được bản nháp.', 'internal')
      return { ok: true, data: saved }
    },
    async start(projectId) {
      if (typeof projectId !== 'string' || !projectId) return failure('Thiếu dự án.')
      const deskResult = await input.voiceDesk()
      if (!deskResult.ok) return deskResult
      const production = load(projectId)
      if (!production) return failure('Hãy lưu kịch bản trước khi tạo video.')
      if (production.status === 'running' || running.has(production.id)) {
        return {
          ok: true,
          data: { production, blockers: [] },
        }
      }
      if (production.status === 'waiting_user_login' || production.status === 'waiting_budget') {
        return this.continueAfterLogin(projectId)
      }
      const narrator = pickNarrator(deskResult.data)
      const blockers = blockersFor(production, narrator, true)
      const now = new Date().toISOString()
      if (blockers.length > 0) {
        db.run(
          `UPDATE video_productions SET status = 'blocked', stage = NULL, message = ?, updated_at = ? WHERE id = ?`,
          blockers.join(' '),
          now,
          production.id,
        )
        return {
          ok: true,
          data: {
            production: { ...production, status: 'blocked', message: blockers.join(' '), updatedAt: now },
            blockers,
          },
        }
      }
      // Reuse existing episode when narration WAV already succeeded — do not recreate audio.
      if (production.episodeId) {
        const scenes = db.all<{ id: string }>(
          'SELECT id FROM scenes WHERE episode_id = ? ORDER BY number ASC',
          production.episodeId,
        )
        const allVoiceReady =
          scenes.length > 0 &&
          scenes.every((row) => {
            const take = db.get<{ status: string; wav_path: string | null }>(
              'SELECT status, wav_path FROM voice_takes WHERE scene_id = ?',
              row.id,
            )
            return take?.status === 'succeeded' && take.wav_path && existsSync(take.wav_path)
          })
        if (allVoiceReady) {
          db.run(
            `UPDATE video_productions
             SET status = 'running', stage = 'IMAGE_GENERATION', progress = 55, message = ?,
                 failed_scenes = 0, output_path = NULL, updated_at = ?
             WHERE id = ?`,
            `Tái sử dụng ${scenes.length} WAV đã hoàn thành. Tiếp tục tạo ảnh…`,
            now,
            production.id,
          )
          const started = loadById(production.id)
          if (!started) return failure('Không cập nhật được trạng thái production.', 'internal')
          logger.info('production', 'pipeline continue from images', { id: production.id, scenes: scenes.length })
          void continueImagesThenRender(production.id)
          return { ok: true, data: { production: started, blockers: [] } }
        }
      }
      db.run(
        `UPDATE video_productions
         SET status = 'running', stage = 'SCRIPT_ANALYSIS', progress = 1, message = ?,
             total_scenes = 0, completed_scenes = 0, failed_scenes = 0, output_path = NULL, updated_at = ?
         WHERE id = ?`,
        'Bắt đầu pipeline tạo video…',
        now,
        production.id,
      )
      const started = loadById(production.id)
      if (!started) return failure('Không cập nhật được trạng thái production.', 'internal')
      logger.info('production', 'pipeline started', { id: production.id })
      void runPipeline(production.id)
      return { ok: true, data: { production: started, blockers: [] } }
    },
    async startAudio(projectId) {
      if (typeof projectId !== 'string' || !projectId) return failure('Thiếu dự án.')
      const deskResult = await input.voiceDesk()
      if (!deskResult.ok) return deskResult
      const production = load(projectId)
      if (!production) return failure('Hãy lưu kịch bản trước khi xuất audio.')
      if (production.status === 'running' || running.has(production.id)) {
        return { ok: true, data: { production, blockers: [] } }
      }
      const narrator = pickNarrator(deskResult.data)
      const blockers = audioBlockersFor(production, narrator)
      const now = new Date().toISOString()
      if (blockers.length > 0) {
        db.run(
          `UPDATE video_productions SET status = 'blocked', stage = NULL, message = ?, updated_at = ? WHERE id = ?`,
          blockers.join(' '),
          now,
          production.id,
        )
        return {
          ok: true,
          data: {
            production: { ...production, status: 'blocked', message: blockers.join(' '), updatedAt: now },
            blockers,
          },
        }
      }
      // Reuse existing episode voices when available — only merge + save dialog.
      if (production.episodeId) {
        const collected = collectEpisodeVoicePaths(production.episodeId)
        if (collected.ok && collected.wavPaths.length > 0) {
          db.run(
            `UPDATE video_productions
             SET status = 'running', stage = 'NARRATION_GENERATION', progress = 70, message = ?,
                 failed_scenes = 0, updated_at = ?
             WHERE id = ?`,
            `Tái sử dụng ${collected.wavPaths.length} đoạn voice — đang xuất audio…`,
            now,
            production.id,
          )
          const started = loadById(production.id)
          if (!started) return failure('Không cập nhật được trạng thái production.', 'internal')
          audioOnly.add(production.id)
          running.add(production.id)
          void (async () => {
            try {
              await finishAudioExport(production.id, production.episodeId!)
            } catch (error) {
              const message = error instanceof Error ? error.message : 'Không xuất được audio.'
              patch(production.id, { status: 'failed', stage: 'FAILED', message, progress: 100 })
            } finally {
              audioOnly.delete(production.id)
              running.delete(production.id)
            }
          })()
          return { ok: true, data: { production: started, blockers: [] } }
        }
      }
      audioOnly.add(production.id)
      db.run(
        `UPDATE video_productions
         SET status = 'running', stage = 'SCRIPT_ANALYSIS', progress = 1, message = ?,
             total_scenes = 0, completed_scenes = 0, failed_scenes = 0, output_path = NULL, updated_at = ?
         WHERE id = ?`,
        'Bắt đầu tạo giọng đọc và xuất audio…',
        now,
        production.id,
      )
      const started = loadById(production.id)
      if (!started) {
        audioOnly.delete(production.id)
        return failure('Không cập nhật được trạng thái production.', 'internal')
      }
      logger.info('production', 'audio export started', { id: production.id })
      void runPipeline(production.id)
      return { ok: true, data: { production: started, blockers: [] } }
    },
    async exportScript(source) {
      const body = source && typeof source === 'object' && !Array.isArray(source) ? (source as Record<string, unknown>) : null
      const projectId = typeof body?.projectId === 'string' ? body.projectId : ''
      const japaneseScript =
        typeof body?.japaneseScript === 'string'
          ? body.japaneseScript
          : projectId
            ? load(projectId)?.japaneseScript ?? ''
            : ''
      const episodeTitle =
        typeof body?.episodeTitle === 'string'
          ? body.episodeTitle
          : projectId
            ? load(projectId)?.episodeTitle ?? 'kịch-bản'
            : 'kịch-bản'
      if (!japaneseScript.trim()) return failure('Chưa có kịch bản để xuất.')
      const target = await askSavePath({
        title: 'Xuất kịch bản tiếng Nhật',
        defaultPath: safeAudioFileName(episodeTitle || 'kich-ban', 'txt'),
        filters: [{ name: 'Text', extensions: ['txt'] }],
      })
      if (!target) return failure('Đã hủy lưu kịch bản.')
      const filePath = target.toLowerCase().endsWith('.txt') ? target : `${target}.txt`
      writeFileSync(filePath, japaneseScript.replaceAll('\r\n', '\n'), 'utf8')
      logger.info('production', 'script exported', { projectId: projectId || null, filePath })
      return { ok: true, data: { filePath } }
    },
    async continueAfterLogin(projectId) {
      if (typeof projectId !== 'string' || !projectId) return failure('Thiếu dự án.')
      const production = load(projectId)
      if (!production) return failure('Không tìm thấy production.')
      if (production.status === 'running' || running.has(production.id)) {
        return { ok: true, data: { production, blockers: [] } }
      }
      const budget = budgetReady()
      if (!budget.ok && production.status !== 'waiting_user_login') {
        parkProduction(
          production.id,
          { waitCode: 'budget_unconfigured', message: budget.message },
          production.completedScenes,
          production.totalScenes,
        )
        const blocked = loadById(production.id)
        return { ok: true, data: { production: blocked ?? production, blockers: [budget.message] } }
      }
      const now = new Date().toISOString()
      db.run(
        `UPDATE video_productions
         SET status = 'running', stage = 'IMAGE_GENERATION', progress = 58, message = ?, updated_at = ?
         WHERE id = ?`,
        'Continue after login — chỉ chạy lại ảnh chưa xong, giữ WAV.',
        now,
        production.id,
      )
      const started = loadById(production.id)
      if (!started) return failure('Không cập nhật được trạng thái production.', 'internal')
      void continueImagesThenRender(production.id)
      return { ok: true, data: { production: started, blockers: [] } }
    },
    resumeInterrupted() {
      const rows = db.all<{ id: string; status: string }>(
        `SELECT id, status FROM video_productions WHERE status IN ('running', 'waiting_user_login', 'waiting_budget')`,
      )
      for (const row of rows) {
        if (row.status === 'waiting_user_login' || row.status === 'waiting_budget') {
          logger.info('production', 'kept waiting production', { id: row.id, status: row.status })
          continue
        }
        logger.info('production', 'resuming interrupted pipeline', { id: row.id })
        void continueImagesThenRender(row.id)
      }
    },
  }
}

interface ProductionRow {
  id: string
  project_id: string
  episode_title: string
  japanese_script: string
  narrator_profile_id: string | null
  image_count: number
  image_count_mode?: string
  subtitles_enabled?: number
  subtitle_style?: string
  status: string
  stage?: string | null
  progress?: number
  message: string
  total_scenes?: number
  completed_scenes?: number
  failed_scenes?: number
  audio_duration_ms?: number
  episode_id?: string | null
  output_path?: string | null
  created_at: string
  updated_at: string
}

function mapProduction(row: ProductionRow): VideoProduction {
  const status = normalizeStatus(row.status)
  return {
    id: row.id,
    projectId: row.project_id,
    episodeTitle: row.episode_title,
    japaneseScript: row.japanese_script,
    narratorProfileId: row.narrator_profile_id,
    imageCount: row.image_count,
    imageCountMode: row.image_count_mode === 'manual' ? 'manual' : 'auto',
    subtitlesEnabled: row.subtitles_enabled !== 0,
    subtitleStyle: 'cinematic_bold',
    status,
    stage: normalizeStage(row.stage),
    progress: Number(row.progress ?? 0),
    totalScenes: Number(row.total_scenes ?? 0),
    completedScenes: Number(row.completed_scenes ?? 0),
    failedScenes: Number(row.failed_scenes ?? 0),
    audioDurationMs: Number(row.audio_duration_ms ?? 0),
    episodeId: row.episode_id ?? null,
    outputPath: row.output_path ?? null,
    message: row.message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeStatus(value: string): ProductionStatus {
  if (
    value === 'blocked' ||
    value === 'ready' ||
    value === 'running' ||
    value === 'waiting_user_login' ||
    value === 'waiting_budget' ||
    value === 'completed' ||
    value === 'failed'
  ) {
    return value
  }
  return 'draft'
}

function normalizeStage(value: string | null | undefined): ProductionStage | null {
  if (!value) return null
  const allowed: ProductionStage[] = [
    'SCRIPT_ANALYSIS',
    'NARRATION_GENERATION',
    'IMAGE_PLANNING',
    'IMAGE_GENERATION',
    'TIMELINE_SYNC',
    'VIDEO_RENDER',
    'COMPLETED',
    'FAILED',
    'WAITING_USER_LOGIN',
    'WAITING_BUDGET',
  ]
  return allowed.includes(value as ProductionStage) ? (value as ProductionStage) : null
}

function failure(
  message: string,
  code: 'validation' | 'not_found' | 'internal' = 'validation',
): Result<never> {
  return { ok: false, error: { code, message } }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
