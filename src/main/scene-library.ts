import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { nativeImage } from 'electron'
import {
  SCENE_FILE_NAME,
  audioExtension,
  isPng,
  renderGaps,
  sceneFolderName,
  type RenderGap,
  type SceneAssetRecord,
  type SceneDesk,
  type SceneRole,
} from '../shared/scene-files'
import type { Result } from '../shared/types'
import type { RenderOutputRecord } from '../shared/video-render'
import { validateId } from '../shared/validate'
import type { AppDatabase } from './db'
import { createTimelineRenderer } from './render-timeline'
import type { Logger } from './logger'
import { ensurePngBytes } from './png-convert'
import type { SettingsService } from './settings'

export type FfmpegRunner = (
  command: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
) => Promise<{ ok: boolean; output: string }>

export interface SceneLibrary {
  list(): SceneAssetRecord[]
  desk(sceneId: unknown): Result<SceneDesk>
  savePrompt(input: unknown): Result<{ sceneId: string }>
  importImage(input: unknown): Result<{ id: string }>
  setImageLock(input: unknown): Result<{ id: string; locked: boolean }>
  importAudio(input: unknown): Result<{ id: string }>
  check(sceneId: unknown): Result<{ ready: boolean; blocking: RenderGap[]; optional: RenderGap[] }>
  render(sceneId: unknown): Result<{ jobId: string; deduped: boolean }>
  renderChapter(chapterId: unknown, mix?: unknown): Result<{ jobId: string; deduped: boolean }>
  renderEpisode(episodeId: unknown, mix?: unknown): Result<{ jobId: string; deduped: boolean }>
  concatChapters(episodeId: unknown, mix?: unknown): Result<{ jobId: string; deduped: boolean }>
  enqueue(input: unknown): Result<{ jobId: string; deduped: boolean }>
  outputs(projectId: unknown): Result<RenderOutputRecord[]>
  image(sceneId: unknown): Result<{ assetId: string; base64: string }>
  imageLocked(sceneId: string): boolean
  publishGeneratedImage(input: {
    sceneId: string
    sourcePath: string
    outputId: string
    provider: string
    model: string
    prompt: string
    estimatedCost: number
    actualCost: number
  }): Promise<boolean>
  publishVoice(input: {
    sceneId: string
    wavPath: string
    srtPath: string
    assPath: string
    narration: string
  }): void
  runRender(jobId: string): Promise<void>
}

export function createFfmpegRunner(): FfmpegRunner {
  return (command, args, cwd, signal) =>
    new Promise((resolveRun) => {
      if (signal?.aborted) {
        resolveRun({ ok: false, output: 'Đã hủy.' })
        return
      }
      const child = spawn(command, args, { cwd, shell: false, windowsHide: true })
      let output = ''
      let settled = false
      const finish = (result: { ok: boolean; output: string }) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolveRun(result)
      }
      const onAbort = () => {
        child.kill()
      }
      signal?.addEventListener('abort', onAbort)
      const timer = setTimeout(() => {
        child.kill()
        finish({ ok: false, output: output || 'Hết thời gian chờ FFmpeg.' })
      }, 900000)
      child.stdout.on('data', (chunk: Buffer) => {
        output = `${output}${chunk.toString()}`.slice(-800)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        output = `${output}${chunk.toString()}`.slice(-800)
      })
      child.on('error', (error) => {
        finish({ ok: false, output: error.message })
      })
      child.on('close', (code) => {
        finish({ ok: code === 0 && !signal?.aborted, output: signal?.aborted ? output || 'Đã hủy.' : output })
      })
    })
}

export function createSceneLibrary(input: {
  db: AppDatabase
  logger: Logger
  dataDir: string
  settings: SettingsService
  ffmpeg?: FfmpegRunner
  autoStart: boolean
  schedule: () => void
}): SceneLibrary {
  const { db, logger, dataDir, settings, autoStart, schedule } = input
  const ffmpeg = input.ffmpeg ?? createFfmpegRunner()
  const root = join(dataDir, 'library')

  const placeOf = (sceneId: string) => {
    const row = db.get<{
      id: string
      project_id: string
      project_name: string
      title: string
      scene_number: number
      episode_number: number | null
      chapter_number: number | null
      image_prompt: string | null
      negative_prompt: string | null
      narration: string | null
      content: string | null
      cast_json: string | null
      japanese_text: string | null
      episode_id: string | null
      chapter_id: string | null
    }>(
      `SELECT s.id, s.project_id, pr.name AS project_name, s.title, s.number AS scene_number, s.episode_id,
              e.number AS episode_number, p.chapter_id, c.number AS chapter_number,
              p.image_prompt, p.negative_prompt, p.narration, p.content, p.cast_json, n.japanese_text
       FROM scenes s
       JOIN projects pr ON pr.id = s.project_id
       LEFT JOIN episodes e ON e.id = s.episode_id
       LEFT JOIN scene_plans p ON p.scene_id = s.id
       LEFT JOIN chapters c ON c.id = p.chapter_id
       LEFT JOIN scene_narrations n ON n.scene_id = s.id
       WHERE s.id = ?`,
      sceneId,
    )
    if (!row) return null
    const relative = sceneFolderName(row.episode_number ?? 0, row.chapter_number ?? 0, row.scene_number)
    return { ...row, relative, folder: join(root, row.project_id, relative) }
  }

  const rowsFor = (sceneId: string): SceneAssetRecord[] =>
    db
      .all<{
        id: string
        project_id: string
        scene_id: string
        role: SceneRole
        file_path: string
        locked: number
        source: string
        updated_at: string
      }>(
        `SELECT id, project_id, scene_id, role, file_path, locked, source, updated_at
         FROM scene_assets WHERE scene_id = ? ORDER BY role`,
        sceneId,
      )
      .map(mapAsset)

  const upsert = (
    sceneId: string,
    projectId: string,
    role: SceneRole,
    filePath: string,
    source: string,
    mediaId: string | null,
  ): { id: string; locked: boolean } => {
    const existing = db.get<{ id: string; locked: number }>(
      'SELECT id, locked FROM scene_assets WHERE scene_id = ? AND role = ?',
      sceneId,
      role,
    )
    const now = new Date().toISOString()
    if (existing) {
      db.run(
        `UPDATE scene_assets
         SET file_path = ?, source = ?, media_id = ?, updated_at = ?
         WHERE id = ?`,
        filePath,
        source,
        mediaId,
        now,
        existing.id,
      )
      return { id: existing.id, locked: existing.locked === 1 }
    }
    const id = `sca_${randomUUID()}`
    db.run(
      `INSERT INTO scene_assets (
        id, project_id, scene_id, role, file_path, locked, source, media_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      id,
      projectId,
      sceneId,
      role,
      filePath,
      source,
      mediaId,
      now,
    )
    return { id, locked: false }
  }

  const writeSceneJson = (sceneId: string) => {
    const place = placeOf(sceneId)
    if (!place) return
    mkdirSync(place.folder, { recursive: true })
    const target = join(place.folder, SCENE_FILE_NAME.scene_json)
    upsert(sceneId, place.project_id, 'scene_json', target, 'generated', null)
    const assets = Object.fromEntries(rowsFor(sceneId).map((asset) => [asset.role, asset.id]))
    const body = {
      sceneId: place.id,
      projectId: place.project_id,
      episodeId: place.episode_id,
      chapterId: place.chapter_id,
      folder: place.relative,
      title: place.title,
      content: place.content ?? '',
      imagePrompt: place.image_prompt ?? '',
      negativePrompt: place.negative_prompt ?? '',
      narration: place.narration ?? '',
      japaneseNarration: place.japanese_text ?? '',
      assetIds: assets,
    }
    writeFileSync(target, JSON.stringify(body, null, 2), 'utf8')
  }

  const syncDocuments = (sceneId: string) => {
    const place = placeOf(sceneId)
    if (!place) return null
    mkdirSync(place.folder, { recursive: true })
    const narrationPath = join(place.folder, SCENE_FILE_NAME.narration)
    const japanese = place.japanese_text?.trim() ?? ''
    if (japanese) {
      writeFileSync(narrationPath, japanese, 'utf8')
      upsert(sceneId, place.project_id, 'narration', narrationPath, 'manual', null)
    }
    // Heal missing metadata so render is not blocked after manual/reattach image.png.
    const imagePath = join(place.folder, SCENE_FILE_NAME.image)
    const metaPath = join(place.folder, SCENE_FILE_NAME.image_metadata)
    if (existsSync(imagePath) && !existsSync(metaPath)) {
      const imageAsset = db.get<{ id: string; media_id: string | null }>(
        `SELECT id, media_id FROM scene_assets WHERE scene_id = ? AND role = 'image'`,
        sceneId,
      )
      writeMetadata(place.folder, {
        assetId: imageAsset?.id ?? null,
        sceneId,
        imageOutputId: imageAsset?.media_id ?? null,
        source: 'generated',
        provider: 'unknown',
        model: 'unknown',
        prompt: place.image_prompt ?? '',
        estimatedCost: 0,
        actualCost: 0,
        locked: false,
        file: SCENE_FILE_NAME.image,
        healed: true,
      })
      upsert(sceneId, place.project_id, 'image_metadata', metaPath, 'generated', imageAsset?.media_id ?? null)
    }
    writeSceneJson(sceneId)
    return place
  }

  const gapsFor = (sceneId: string) => {
    const place = placeOf(sceneId)
    const present: Partial<Record<SceneRole, boolean>> = {}
    if (place) {
      for (const asset of rowsFor(sceneId)) present[asset.role] = asset.exists
    }
    const cueCount = db.get<{ total: number }>('SELECT COUNT(*) AS total FROM subtitle_cues WHERE scene_id = ?', sceneId)
    return renderGaps({
      hasJapanese: Boolean(place?.japanese_text?.trim()),
      hasCues: Number(cueCount?.total ?? 0) > 0,
      present,
    })
  }

  const timeline = createTimelineRenderer({
    db,
    logger,
    ffmpeg,
    settings,
    autoStart,
    schedule,
    root,
    placeOf,
    syncDocuments,
    gapsFor,
    rowsFor,
    upsertVideo: (sceneId, projectId, filePath, jobId) => upsert(sceneId, projectId, 'video', filePath, 'generated', jobId),
    writeSceneJson,
  })

  return {
    list() {
      return db
        .all<{
          id: string
          project_id: string
          scene_id: string
          role: SceneRole
          file_path: string
          locked: number
          source: string
          updated_at: string
        }>(
          `SELECT id, project_id, scene_id, role, file_path, locked, source, updated_at
           FROM scene_assets ORDER BY project_id, scene_id, role`,
        )
        .map(mapAsset)
    },
    desk(sceneId) {
      const parsed = validateId(sceneId, 'Cảnh')
      if (!parsed.ok) return parsed
      const place = syncDocuments(parsed.data)
      if (!place) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      const cast = parseCast(place.cast_json)
      const characters = cast.flatMap((member) => {
        const character = db.get<{
          id: string
          name: string
          outfit: string
          hair_color: string
          reference_images: string
        }>('SELECT id, name, outfit, hair_color, reference_images FROM characters WHERE id = ? AND project_id = ?', member.characterId, place.project_id)
        if (!character) return []
        return [
          {
            id: character.id,
            name: character.name,
            outfit: member.outfit || character.outfit,
            hairColor: member.hairColor || character.hair_color,
            referenceImages: parseStringList(character.reference_images),
          },
        ]
      })
      const cues = db
        .all<{ start_ms: number; end_ms: number; text: string }>(
          'SELECT start_ms, end_ms, text FROM subtitle_cues WHERE scene_id = ? ORDER BY cue_index',
          parsed.data,
        )
        .map((cue) => ({ startMs: cue.start_ms, endMs: cue.end_ms, text: cue.text }))
      const gaps = gapsFor(parsed.data)
      const jobs = db
        .all<{ id: string; type: string; status: string; error_message: string | null; payload_json: string }>(
          `SELECT id, type, status, error_message, payload_json
           FROM jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 40`,
          place.project_id,
        )
        .filter((job) => payloadScene(job.payload_json) === parsed.data)
        .slice(0, 8)
        .map((job) => ({ id: job.id, type: job.type, status: job.status, errorMessage: job.error_message }))
      return {
        ok: true,
        data: {
          sceneId: place.id,
          projectId: place.project_id,
          projectName: place.project_name,
          title: place.title,
          folder: `${place.project_name}/${place.relative}`,
          imagePrompt: place.image_prompt ?? '',
          negativePrompt: place.negative_prompt ?? '',
          sourceNarration: place.narration ?? '',
          japanese: place.japanese_text ?? '',
          characters,
          cues,
          assets: rowsFor(parsed.data),
          blocking: gaps.blocking,
          optional: gaps.optional,
          jobs,
        },
      }
    },
    savePrompt(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      if (!placeOf(sceneId.data)) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      const imagePrompt = longText(source.imagePrompt, 'Image prompt', 4000)
      const negativePrompt = longText(source.negativePrompt, 'Negative prompt', 1000)
      if (!imagePrompt.ok) return imagePrompt
      if (!negativePrompt.ok) return negativePrompt
      const now = new Date().toISOString()
      const updated = db.run(
        'UPDATE scene_plans SET image_prompt = ?, negative_prompt = ?, updated_at = ? WHERE scene_id = ?',
        imagePrompt.data,
        negativePrompt.data,
        now,
        sceneId.data,
      )
      if (updated.changes !== 1) {
        return { ok: false, error: { code: 'not_found', message: 'Cảnh chưa có kế hoạch để lưu prompt.' } }
      }
      writeSceneJson(sceneId.data)
      return { ok: true, data: { sceneId: sceneId.data } }
    },
    importImage(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      const place = placeOf(sceneId.data)
      if (!place) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      if (this.imageLocked(sceneId.data)) {
        return { ok: false, error: { code: 'conflict', message: 'Ảnh đã khóa. Mở khóa trước khi thay.' } }
      }
      const bytes = decodeBytes(source.base64)
      if (!bytes || !isPng(bytes)) {
        return { ok: false, error: { code: 'validation', message: 'Chỉ nhận file PNG để lưu thành image.png.' } }
      }
      if (bytes.byteLength > 15_000_000) {
        return { ok: false, error: { code: 'validation', message: 'Ảnh lớn hơn 15 MB.' } }
      }
      mkdirSync(place.folder, { recursive: true })
      const target = join(place.folder, SCENE_FILE_NAME.image)
      writeFileSync(target, bytes)
      const saved = upsert(sceneId.data, place.project_id, 'image', target, 'manual', null)
      writeMetadata(place.folder, {
        assetId: saved.id,
        sceneId: sceneId.data,
        source: 'manual',
        provider: null,
        model: null,
        prompt: place.image_prompt ?? '',
        estimatedCost: null,
        actualCost: null,
        locked: false,
        file: SCENE_FILE_NAME.image,
      })
      const metaPath = join(place.folder, SCENE_FILE_NAME.image_metadata)
      upsert(sceneId.data, place.project_id, 'image_metadata', metaPath, 'manual', null)
      writeSceneJson(sceneId.data)
      return { ok: true, data: { id: saved.id } }
    },
    setImageLock(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      const asset = db.get<{ id: string }>('SELECT id FROM scene_assets WHERE scene_id = ? AND role = ?', sceneId.data, 'image')
      if (!asset) return { ok: false, error: { code: 'not_found', message: 'Cảnh chưa có ảnh để khóa.' } }
      const locked = source.locked === true
      db.run('UPDATE scene_assets SET locked = ?, updated_at = ? WHERE id = ?', locked ? 1 : 0, new Date().toISOString(), asset.id)
      const place = placeOf(sceneId.data)
      if (place && existsSync(join(place.folder, SCENE_FILE_NAME.image_metadata))) {
        const current = readJson(join(place.folder, SCENE_FILE_NAME.image_metadata))
        writeMetadata(place.folder, { ...current, locked, assetId: asset.id, sceneId: sceneId.data })
      }
      return { ok: true, data: { id: asset.id, locked } }
    },
    importAudio(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      const role = source.role === 'music' || source.role === 'sfx' ? source.role : null
      if (!role) return { ok: false, error: { code: 'validation', message: 'Chỉ nhận nhạc nền hoặc hiệu ứng.' } }
      const place = placeOf(sceneId.data)
      if (!place) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      const bytes = decodeBytes(source.base64)
      const extension = bytes ? audioExtension(bytes) : null
      if (!bytes || !extension) {
        return { ok: false, error: { code: 'validation', message: 'Chỉ nhận WAV hoặc MP3.' } }
      }
      mkdirSync(place.folder, { recursive: true })
      const fileName = `${role === 'music' ? 'background' : 'effect'}.${extension}`
      const target = join(place.folder, fileName)
      writeFileSync(target, bytes)
      const saved = upsert(sceneId.data, place.project_id, role, target, 'manual', null)
      writeSceneJson(sceneId.data)
      return { ok: true, data: { id: saved.id } }
    },
    image(sceneId) {
      const parsed = validateId(sceneId, 'Cảnh')
      if (!parsed.ok) return parsed
      const asset = db.get<{ id: string; file_path: string }>(
        'SELECT id, file_path FROM scene_assets WHERE scene_id = ? AND role = ?',
        parsed.data,
        'image',
      )
      if (!asset || !existsSync(asset.file_path)) {
        return { ok: false, error: { code: 'not_found', message: 'Cảnh chưa có image.png.' } }
      }
      const bytes = readFileSync(asset.file_path)
      if (bytes.byteLength > 15_000_000) {
        return { ok: false, error: { code: 'validation', message: 'Ảnh lớn hơn 15 MB.' } }
      }
      return { ok: true, data: { assetId: asset.id, base64: Buffer.from(bytes).toString('base64') } }
    },
    check(sceneId) {
      const parsed = validateId(sceneId, 'Cảnh')
      if (!parsed.ok) return parsed
      if (!syncDocuments(parsed.data)) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      const gaps = gapsFor(parsed.data)
      return { ok: true, data: { ready: gaps.blocking.length === 0, ...gaps } }
    },
    render(sceneId) {
      return timeline.queueScene(sceneId)
    },
    renderChapter(chapterId, mix) {
      return timeline.queueChapter(chapterId, mix)
    },
    renderEpisode(episodeId, mix) {
      return timeline.queueEpisode(episodeId, mix, false)
    },
    concatChapters(episodeId, mix) {
      return timeline.queueEpisode(episodeId, mix, true)
    },
    enqueue(raw) {
      const source = record(raw)
      if (!source) return invalid()
      if (source.scope === 'scene') return timeline.queueScene(source.id, source.mix)
      if (source.scope === 'chapter') return timeline.queueChapter(source.id, source.mix)
      if (source.scope === 'episode') return timeline.queueEpisode(source.id, source.mix, false)
      if (source.scope === 'concat') return timeline.queueEpisode(source.id, source.mix, true)
      return invalid()
    },
    outputs(projectId) {
      return timeline.outputs(projectId)
    },
    imageLocked(sceneId) {
      const row = db.get<{ locked: number }>(
        'SELECT locked FROM scene_assets WHERE scene_id = ? AND role = ?',
        sceneId,
        'image',
      )
      return row?.locked === 1
    },
    async publishGeneratedImage(info) {
      if (this.imageLocked(info.sceneId)) {
        logger.info('scenes', 'locked image kept', { sceneId: info.sceneId })
        return true
      }
      const place = placeOf(info.sceneId)
      if (!place || !existsSync(info.sourcePath)) {
        logger.warn('scenes', 'generated image publish skipped (missing place/source)', {
          sceneId: info.sceneId,
          sourcePath: info.sourcePath,
        })
        return false
      }
      const raw = readFileSync(info.sourcePath)
      let pngBytes: Buffer | null = isPng(raw) ? raw : null
      if (!pngBytes) {
        try {
          const converted = nativeImage.createFromBuffer(raw).toPNG()
          if (converted.byteLength && isPng(converted)) pngBytes = Buffer.from(converted)
        } catch {
          pngBytes = null
        }
      }
      if (!pngBytes) {
        pngBytes = await ensurePngBytes(raw)
      }
      if (!pngBytes || !isPng(pngBytes)) {
        logger.warn('scenes', 'generated image not convertible to PNG', {
          sceneId: info.sceneId,
          bytes: raw.byteLength,
          head: Buffer.from(raw.subarray(0, 12)).toString('hex'),
        })
        return false
      }
      mkdirSync(place.folder, { recursive: true })
      const target = join(place.folder, SCENE_FILE_NAME.image)
      writeFileSync(target, pngBytes)
      // Keep the job output file as real PNG too (Muse often saves WebP under a .png name).
      if (info.sourcePath !== target) {
        try {
          writeFileSync(info.sourcePath, pngBytes)
        } catch {
          // Source may be read-only; scene asset is what matters for video.
        }
      }
      const saved = upsert(info.sceneId, place.project_id, 'image', target, 'generated', info.outputId)
      writeMetadata(place.folder, {
        assetId: saved.id,
        sceneId: info.sceneId,
        imageOutputId: info.outputId,
        source: 'generated',
        provider: info.provider,
        model: info.model,
        prompt: info.prompt,
        estimatedCost: info.estimatedCost,
        actualCost: info.actualCost,
        locked: false,
        file: SCENE_FILE_NAME.image,
      })
      upsert(info.sceneId, place.project_id, 'image_metadata', join(place.folder, SCENE_FILE_NAME.image_metadata), 'generated', info.outputId)
      writeSceneJson(info.sceneId)
      return true
    },
    publishVoice(info) {
      const place = placeOf(info.sceneId)
      if (!place) return
      mkdirSync(place.folder, { recursive: true })
      if (existsSync(info.wavPath)) {
        const target = join(place.folder, SCENE_FILE_NAME.voice)
        copyFileSync(info.wavPath, target)
        upsert(info.sceneId, place.project_id, 'voice', target, 'generated', info.sceneId)
      }
      if (existsSync(info.srtPath)) {
        const target = join(place.folder, SCENE_FILE_NAME.srt)
        copyFileSync(info.srtPath, target)
        upsert(info.sceneId, place.project_id, 'srt', target, 'generated', null)
      }
      if (existsSync(info.assPath)) {
        const target = join(place.folder, SCENE_FILE_NAME.ass)
        copyFileSync(info.assPath, target)
        upsert(info.sceneId, place.project_id, 'ass', target, 'generated', null)
      }
      if (info.narration.trim()) {
        const target = join(place.folder, SCENE_FILE_NAME.narration)
        writeFileSync(target, info.narration.trim(), 'utf8')
        upsert(info.sceneId, place.project_id, 'narration', target, 'manual', null)
      }
      writeSceneJson(info.sceneId)
    },
    async runRender(jobId) {
      await timeline.run(jobId)
    },
  }
}

function mapAsset(row: {
  id: string
  project_id: string
  scene_id: string
  role: SceneRole
  file_path: string
  locked: number
  source: string
  updated_at: string
}): SceneAssetRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    sceneId: row.scene_id,
    role: row.role,
    filePath: row.file_path,
    fileName: row.file_path.split(/[\\/]/).pop() ?? row.file_path,
    exists: existsSync(row.file_path),
    locked: row.locked === 1,
    source: row.source,
    updatedAt: row.updated_at,
  }
}

function writeMetadata(folder: string, body: Record<string, unknown>) {
  writeFileSync(join(folder, SCENE_FILE_NAME.image_metadata), JSON.stringify(body, null, 2), 'utf8')
}

function readJson(filePath: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function parseCast(json: string | null): Array<{ characterId: string; outfit: string; hairColor: string }> {
  if (!json) return []
  try {
    const value = JSON.parse(json) as unknown
    if (!Array.isArray(value)) return []
    return value.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as { characterId?: unknown; outfit?: unknown; hairColor?: unknown }
      if (typeof row.characterId !== 'string') return []
      return [{ characterId: row.characterId, outfit: typeof row.outfit === 'string' ? row.outfit : '', hairColor: typeof row.hairColor === 'string' ? row.hairColor : '' }]
    })
  } catch {
    return []
  }
}

function parseStringList(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function payloadScene(json: string | null): string | null {
  if (!json) return null
  try {
    const value = JSON.parse(json) as { sceneId?: unknown }
    return typeof value.sceneId === 'string' ? value.sceneId : null
  } catch {
    return null
  }
}

function decodeBytes(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 20_000_000) return null
  try {
    return new Uint8Array(Buffer.from(value, 'base64'))
  } catch {
    return null
  }
}

function record(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  return input as Record<string, unknown>
}

function invalid(): Result<never> {
  return { ok: false, error: { code: 'validation', message: 'Dữ liệu không hợp lệ.' } }
}

function longText(value: unknown, label: string, max: number): Result<string> {
  if (typeof value !== 'string' || value.length > max) {
    return { ok: false, error: { code: 'validation', message: `${label} không hợp lệ.` } }
  }
  return { ok: true, data: value }
}
