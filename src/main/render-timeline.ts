import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  SCENE_FILE_NAME,
  buildSceneFfmpegArgs,
  chapterFolderName,
  episodeFolderName,
  isMp4,
} from '../shared/scene-files'
import { wavDurationMs } from '../shared/subtitles'
import type { Result } from '../shared/types'
import { validateId } from '../shared/validate'
import {
  RENDER_MIX_DEFAULT,
  buildJoinArgs,
  ffprobeArgs,
  parseRenderMix,
  renderProgress,
  videoMeetsSpec,
  type RenderMix,
  type RenderOutputRecord,
  type RenderProgress,
} from '../shared/video-render'
import type { AppDatabase } from './db'
import type { FfmpegRunner } from './scene-library'
import type { Logger } from './logger'
import type { SettingsService } from './settings'

interface Place {
  id: string
  project_id: string
  project_name: string
  title: string
  scene_number: number
  episode_number: number | null
  chapter_number: number | null
  episode_id: string | null
  relative: string
  folder: string
}

interface SceneSlot {
  id: string
  title: string
  number: number
  projectId: string
  projectName: string
  episodeNumber: number
  chapterNumber: number
  episodeId: string
  chapterId: string
}

interface ReadyClip {
  name: string
  duration: number
}

const RENDER_TYPES = ['scene.render', 'chapter.render', 'episode.render', 'chapter.concat']

export function createTimelineRenderer(input: {
  db: AppDatabase
  logger: Logger
  ffmpeg: FfmpegRunner
  settings: SettingsService
  autoStart: boolean
  schedule: () => void
  root: string
  placeOf: (sceneId: string) => Place | null
  syncDocuments: (sceneId: string) => Place | null
  gapsFor: (sceneId: string) => { blocking: { label: string }[] }
  rowsFor: (sceneId: string) => Array<{ role: string; exists: boolean; fileName: string }>
  upsertVideo: (sceneId: string, projectId: string, filePath: string, jobId: string) => { id: string }
  writeSceneJson: (sceneId: string) => void
}) {
  const { db, logger, ffmpeg, settings, autoStart, schedule, root } = input

  const jobCancelled = (jobId: string) =>
    db.get<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status === 'cancelled'

  const saveProgress = (jobId: string, progress: RenderProgress) => {
    db.run(
      `UPDATE jobs SET result_json = ?, updated_at = ? WHERE id = ? AND status = 'running'`,
      JSON.stringify(progress),
      new Date().toISOString(),
      jobId,
    )
  }

  const finish = (
    jobId: string,
    status: 'succeeded' | 'failed',
    progress: RenderProgress,
    code: string | null,
    message: string | null,
  ) => {
    if (jobCancelled(jobId)) return
    const now = new Date().toISOString()
    db.run(
      `UPDATE jobs SET status = ?, error_code = ?, error_message = ?, result_json = ?, finished_at = ?, updated_at = ?
       WHERE id = ? AND status = 'running'`,
      status,
      code,
      message,
      JSON.stringify(progress),
      now,
      now,
      jobId,
    )
  }

  const toolPaths = () => {
    const current = settings.get()
    const ffmpegPath = current.ffmpegPath.trim()
    const ffprobePath = current.ffprobePath.trim()
    if (!ffmpegPath || !ffprobePath) return null
    return { ffmpegPath, ffprobePath }
  }

  const runTool = async (jobId: string, command: string, args: string[], cwd: string) => {
    const controller = new AbortController()
    const timer = setInterval(() => {
      if (jobCancelled(jobId)) controller.abort()
    }, 200)
    try {
      return await ffmpeg(command, args, cwd, controller.signal)
    } finally {
      clearInterval(timer)
    }
  }

  const probeVideo = async (folder: string, fileName: string) => {
    const tools = toolPaths()
    if (!tools) return { ok: false as const, message: 'Chưa có đường dẫn FFmpeg hoặc FFprobe.', duration: 0, probe: null }
    const result = await ffmpeg(tools.ffprobePath, ffprobeArgs(fileName), folder)
    if (!result.ok) return { ok: false as const, message: clip(result.output) || 'FFprobe không đọc được video.', duration: 0, probe: null }
    let parsed: unknown
    try {
      parsed = JSON.parse(result.output)
    } catch {
      return { ok: false as const, message: 'FFprobe không trả JSON.', duration: 0, probe: null }
    }
    const spec = videoMeetsSpec(parsed)
    if (!spec.ok) return { ok: false as const, message: spec.message, duration: 0, probe: null }
    return { ok: true as const, message: '', duration: spec.duration, probe: parsed }
  }

  const renderSceneFile = async (jobId: string, sceneId: string, mix: RenderMix) => {
    if (jobCancelled(jobId)) return { ok: false as const, code: 'cancelled', message: 'Đã hủy.' }
    const place = input.syncDocuments(sceneId)
    if (!place) return { ok: false as const, code: 'not_found', message: 'Không tìm thấy cảnh.' }
    const gaps = input.gapsFor(sceneId)
    if (gaps.blocking.length > 0) {
      return {
        ok: false as const,
        code: 'missing_file',
        message: `Thiếu file trước khi render: ${gaps.blocking.map((item) => item.label).join(', ')}.`,
      }
    }
    const tools = toolPaths()
    if (!tools) return { ok: false as const, code: 'tool_failed', message: 'Chưa có đường dẫn FFmpeg hoặc FFprobe.' }
    const rows = input.rowsFor(sceneId)
    const music = rows.find((asset) => asset.role === 'music' && asset.exists)
    const sfx = rows.find((asset) => asset.role === 'sfx' && asset.exists)
    const ass = rows.find((asset) => asset.role === 'ass' && asset.exists)
    const wavPath = join(place.folder, SCENE_FILE_NAME.voice)
    const durationMs = existsSync(wavPath) ? wavDurationMs(readFileSync(wavPath)) : null
    const part = join(place.folder, 'scene.part.mp4')
    const durationSeconds = durationMs && durationMs > 0 ? durationMs / 1000 : null
    const args = buildSceneFfmpegArgs({
      burnAss: Boolean(ass),
      music: music ? music.fileName : null,
      sfx: sfx ? sfx.fileName : null,
      durationSeconds,
      fadeSeconds: mix.fadeSeconds,
      voiceVolume: mix.voiceVolume,
      musicVolume: mix.musicVolume,
      sfxVolume: mix.sfxVolume,
      panZoom: true,
      // loudnorm drifts duration on long WAVs — keep A/V/sub locked to voice length.
      normalize: false,
    })
    const encoded = await runTool(jobId, tools.ffmpegPath, args, place.folder)
    if (jobCancelled(jobId)) {
      if (existsSync(part)) unlinkSync(part)
      return { ok: false as const, code: 'cancelled', message: 'Đã hủy.' }
    }
    if (!encoded.ok || !existsSync(part)) {
      if (existsSync(part)) unlinkSync(part)
      return { ok: false as const, code: 'tool_failed', message: clip(encoded.output) || 'FFmpeg không xuất được video cảnh.' }
    }
    if (!isMp4(readFileSync(part))) {
      unlinkSync(part)
      return { ok: false as const, code: 'invalid_video', message: 'File xuất ra không phải MP4.' }
    }
    const probed = await probeVideo(place.folder, 'scene.part.mp4')
    if (!probed.ok) {
      if (existsSync(part)) unlinkSync(part)
      return { ok: false as const, code: 'invalid_video', message: probed.message }
    }
    if (durationSeconds && Math.abs(probed.duration - durationSeconds) > 0.35) {
      if (existsSync(part)) unlinkSync(part)
      return {
        ok: false as const,
        code: 'invalid_video',
        message: `Độ dài video (${probed.duration.toFixed(2)}s) lệch khỏi voice (${durationSeconds.toFixed(2)}s) — tránh thoại/sub lệch.`,
      }
    }
    const finalPath = join(place.folder, SCENE_FILE_NAME.video)
    if (existsSync(finalPath)) unlinkSync(finalPath)
    renameSync(part, finalPath)
    const saved = input.upsertVideo(sceneId, place.project_id, finalPath, jobId)
    input.writeSceneJson(sceneId)
    return {
      ok: true as const,
      assetId: saved.id,
      duration: probed.duration,
      display: `${place.project_name}/${place.relative}/${SCENE_FILE_NAME.video}`,
    }
  }

  const slotsOf = (chapterId: string): SceneSlot[] =>
    db
      .all<{
        id: string
        title: string
        number: number
        project_id: string
        project_name: string
        episode_number: number
        chapter_number: number
        episode_id: string
        chapter_id: string
      }>(
        `SELECT s.id, s.title, s.number, s.project_id, pr.name AS project_name,
                e.number AS episode_number, c.number AS chapter_number, e.id AS episode_id, c.id AS chapter_id
         FROM scenes s
         JOIN projects pr ON pr.id = s.project_id
         JOIN scene_plans p ON p.scene_id = s.id
         JOIN chapters c ON c.id = p.chapter_id
         JOIN episodes e ON e.id = c.episode_id
         WHERE p.chapter_id = ?
         ORDER BY s.number, s.title`,
        chapterId,
      )
      .map((row) => ({
        id: row.id,
        title: row.title,
        number: row.number,
        projectId: row.project_id,
        projectName: row.project_name,
        episodeNumber: row.episode_number,
        chapterNumber: row.chapter_number,
        episodeId: row.episode_id,
        chapterId: row.chapter_id,
      }))

  const chaptersOf = (episodeId: string) =>
    db.all<{ id: string; number: number; title: string; project_id: string; project_name: string; episode_number: number }>(
      `SELECT c.id, c.number, c.title, c.project_id, pr.name AS project_name, e.number AS episode_number
       FROM chapters c
       JOIN projects pr ON pr.id = c.project_id
       JOIN episodes e ON e.id = c.episode_id
       WHERE c.episode_id = ?
       ORDER BY c.number`,
      episodeId,
    )

  const prepareChapter = async (
    jobId: string,
    chapterId: string,
    mix: RenderMix,
    note: (label: string | null, done: number, total: number, lists: Lists) => void,
  ) => {
    const slots = slotsOf(chapterId)
    const lists: Lists = { completed: [], failed: [], kept: [], ffmpegError: null }
    const clips: ReadyClip[] = []
    if (slots.length === 0) {
      return { ok: false as const, code: 'validation', message: 'Chương chưa có cảnh.', lists, clips, place: null }
    }
    const first = slots[0]
    type SlotResult =
      | { kind: 'kept' | 'completed'; label: string; clip: ReadyClip }
      | { kind: 'failed'; label: string; message: string }
      | { kind: 'cancelled' }
    const results: Array<SlotResult | undefined> = new Array(slots.length)
    let cursor = 0
    // Long episodes: encode several scenes at once (order preserved when assembling clips).
    const workers = Math.min(4, Math.max(1, slots.length))
    const runOne = async () => {
      while (true) {
        if (jobCancelled(jobId)) return
        const index = cursor
        cursor += 1
        if (index >= slots.length) return
        const slot = slots[index]
        if (!slot) return
        const label = sceneLabel(slot.number, slot.title)
        note(label, index, slots.length, lists)
        const place = input.placeOf(slot.id)
        const videoPath = place ? join(place.folder, SCENE_FILE_NAME.video) : ''
        if (place && existsSync(videoPath)) {
          const probed = await probeVideo(place.folder, SCENE_FILE_NAME.video)
          if (probed.ok) {
            results[index] = {
              kind: 'kept',
              label,
              clip: { name: `${sceneCode(slot.number)}/${SCENE_FILE_NAME.video}`, duration: probed.duration },
            }
            continue
          }
        }
        const rendered = await renderSceneFile(jobId, slot.id, mix)
        if (!rendered.ok) {
          if (rendered.code === 'cancelled') {
            results[index] = { kind: 'cancelled' }
            return
          }
          results[index] = { kind: 'failed', label, message: rendered.message }
          continue
        }
        results[index] = {
          kind: 'completed',
          label,
          clip: { name: `${sceneCode(slot.number)}/${SCENE_FILE_NAME.video}`, duration: rendered.duration },
        }
      }
    }
    await Promise.all(Array.from({ length: workers }, () => runOne()))
    if (jobCancelled(jobId) || results.some((row) => row?.kind === 'cancelled')) {
      return { ok: false as const, code: 'cancelled', message: 'Đã hủy.', lists, clips, place: first }
    }
    // Preserve scene number order for chapter/episode joins.
    for (const row of results) {
      if (!row) continue
      if (row.kind === 'kept') {
        lists.kept.push(row.label)
        clips.push(row.clip)
      } else if (row.kind === 'completed') {
        lists.completed.push(row.label)
        clips.push(row.clip)
      } else if (row.kind === 'failed') {
        lists.failed.push(row.label)
        lists.ffmpegError = row.message
      }
    }
    if (lists.failed.length > 0) {
      return {
        ok: false as const,
        code: 'scene_failed',
        message: `Scene lỗi: ${lists.failed.join(', ')}. Các scene đã xong được giữ. Lần render sau chỉ chạy scene lỗi.`,
        lists,
        clips,
        place: first,
      }
    }
    return { ok: true as const, lists, clips, place: first }
  }

  const joinVideos = async (jobId: string, folder: string, clips: ReadyClip[], transition: number, outputName: string) => {
    const tools = toolPaths()
    if (!tools) return { ok: false as const, code: 'tool_failed', message: 'Chưa có đường dẫn FFmpeg hoặc FFprobe.' }
    if (jobCancelled(jobId)) return { ok: false as const, code: 'cancelled', message: 'Đã hủy.' }
    mkdirSync(folder, { recursive: true })
    const partName = outputName.replace(/\.mp4$/, '.part.mp4')
    // Long videos: stream-copy concat when no crossfade (scenes already match 1080p/H264/AAC).
    if (transition <= 0 && clips.length > 0) {
      const listName = `${outputName}.concat.txt`
      const listBody = clips
        .map((clip) => `file '${clip.name.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
        .join('\n')
      writeFileSync(join(folder, listName), `${listBody}\n`, 'utf8')
      const encodedCopy = await runTool(
        jobId,
        tools.ffmpegPath,
        ['-y', '-f', 'concat', '-safe', '0', '-i', listName, '-c', 'copy', partName],
        folder,
      )
      const partCopy = join(folder, partName)
      if (jobCancelled(jobId)) {
        if (existsSync(partCopy)) unlinkSync(partCopy)
        return { ok: false as const, code: 'cancelled', message: 'Đã hủy.' }
      }
      if (encodedCopy.ok && existsSync(partCopy) && isMp4(readFileSync(partCopy))) {
        const probedCopy = await probeVideo(folder, partName)
        if (probedCopy.ok) {
          const finalPath = join(folder, outputName)
          if (existsSync(finalPath)) unlinkSync(finalPath)
          renameSync(partCopy, finalPath)
          return { ok: true as const, file: finalPath, duration: probedCopy.duration, probe: probedCopy.probe }
        }
      }
      if (existsSync(partCopy)) unlinkSync(partCopy)
      // Fall through to re-encode join if copy-concat failed.
    }
    const encoded = await runTool(
      jobId,
      tools.ffmpegPath,
      buildJoinArgs({ clips, transitionSeconds: transition, output: partName }),
      folder,
    )
    const part = join(folder, partName)
    if (jobCancelled(jobId)) {
      if (existsSync(part)) unlinkSync(part)
      return { ok: false as const, code: 'cancelled', message: 'Đã hủy.' }
    }
    if (!encoded.ok || !existsSync(part)) {
      if (existsSync(part)) unlinkSync(part)
      return { ok: false as const, code: 'tool_failed', message: clip(encoded.output) || 'FFmpeg không ghép được video.' }
    }
    if (!isMp4(readFileSync(part))) {
      unlinkSync(part)
      return { ok: false as const, code: 'invalid_video', message: 'File ghép không phải MP4.' }
    }
    const probed = await probeVideo(folder, partName)
    if (!probed.ok) {
      if (existsSync(part)) unlinkSync(part)
      return { ok: false as const, code: 'invalid_video', message: probed.message }
    }
    const finalPath = join(folder, outputName)
    if (existsSync(finalPath)) unlinkSync(finalPath)
    renameSync(part, finalPath)
    return { ok: true as const, file: finalPath, duration: probed.duration, probe: probed.probe }
  }

  const saveOutput = (
    scope: 'chapter' | 'episode',
    projectId: string,
    episodeId: string,
    chapterId: string,
    filePath: string,
    jobId: string,
    probe: unknown,
  ) => {
    const now = new Date().toISOString()
    const existing = db.get<{ id: string }>(
      'SELECT id FROM render_outputs WHERE scope = ? AND episode_id = ? AND chapter_id = ?',
      scope,
      episodeId,
      chapterId,
    )
    if (existing) {
      db.run(
        `UPDATE render_outputs SET file_path = ?, job_id = ?, probe_json = ?, updated_at = ? WHERE id = ?`,
        filePath,
        jobId,
        JSON.stringify(probe),
        now,
        existing.id,
      )
      return existing.id
    }
    const id = `rnd_${randomUUID()}`
    db.run(
      `INSERT INTO render_outputs (
        id, project_id, scope, episode_id, chapter_id, file_path, job_id, probe_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      projectId,
      scope,
      episodeId,
      chapterId,
      filePath,
      jobId,
      JSON.stringify(probe),
      now,
    )
    return id
  }

  const queue = (type: string, dedupe: string, projectId: string, payload: Record<string, unknown>): Result<{ jobId: string; deduped: boolean }> => {
    const active = db.get<{ id: string; dedupe_key: string | null }>(
      `SELECT id, dedupe_key FROM jobs
       WHERE project_id = ? AND status IN ('queued', 'running') AND type IN (${RENDER_TYPES.map(() => '?').join(', ')})
       LIMIT 1`,
      projectId,
      ...RENDER_TYPES,
    )
    if (active) {
      if (active.dedupe_key === dedupe) return { ok: true, data: { jobId: active.id, deduped: true } }
      return { ok: false, error: { code: 'conflict', message: 'Project này đang có một render khác.' } }
    }
    const now = new Date().toISOString()
    const jobId = `job_${randomUUID()}`
    db.run(
      `INSERT INTO jobs (
        id, type, status, project_id, payload_json, result_json, error_code, error_message,
        created_at, updated_at, started_at, finished_at, dedupe_key
      ) VALUES (?, ?, 'queued', ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, ?)`,
      jobId,
      type,
      projectId,
      JSON.stringify(payload),
      JSON.stringify(renderProgress({ state: 'Waiting' })),
      now,
      now,
      dedupe,
    )
    logger.info('render', 'queued', { id: jobId, type })
    if (autoStart) schedule()
    return { ok: true, data: { jobId, deduped: false } }
  }

  const mixFrom = (value: unknown) => parseRenderMix(value)

  return {
    queueScene(sceneId: unknown, mixValue?: unknown): Result<{ jobId: string; deduped: boolean }> {
      const parsed = validateId(sceneId, 'Cảnh')
      if (!parsed.ok) return parsed
      const mix = mixFrom(mixValue)
      if (!mix.ok) return mix
      const place = input.syncDocuments(parsed.data)
      if (!place) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      const gaps = input.gapsFor(parsed.data)
      if (gaps.blocking.length > 0) {
        return {
          ok: false,
          error: { code: 'validation', message: `Thiếu file trước khi render: ${gaps.blocking.map((item) => item.label).join(', ')}.` },
        }
      }
      return queue('scene.render', `render:${parsed.data}`, place.project_id, { sceneId: parsed.data, projectId: place.project_id, mix: mix.data })
    },
    queueChapter(chapterId: unknown, mixValue?: unknown): Result<{ jobId: string; deduped: boolean }> {
      const parsed = validateId(chapterId, 'Chương')
      if (!parsed.ok) return parsed
      const mix = mixFrom(mixValue)
      if (!mix.ok) return mix
      const slots = slotsOf(parsed.data)
      if (slots.length === 0) return { ok: false, error: { code: 'not_found', message: 'Chương chưa có cảnh.' } }
      return queue('chapter.render', `chapter:${parsed.data}`, slots[0].projectId, {
        chapterId: parsed.data,
        projectId: slots[0].projectId,
        mix: mix.data,
      })
    },
    queueEpisode(episodeId: unknown, mixValue?: unknown, concatOnly = false): Result<{ jobId: string; deduped: boolean }> {
      const parsed = validateId(episodeId, 'Tập')
      if (!parsed.ok) return parsed
      const mix = mixFrom(mixValue)
      if (!mix.ok) return mix
      const episode = db.get<{ id: string; project_id: string }>('SELECT id, project_id FROM episodes WHERE id = ?', parsed.data)
      if (!episode) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy tập.' } }
      const chapters = chaptersOf(parsed.data)
      if (chapters.length === 0) return { ok: false, error: { code: 'not_found', message: 'Tập chưa có chương.' } }
      const type = concatOnly ? 'chapter.concat' : 'episode.render'
      return queue(type, `${concatOnly ? 'concat' : 'episode'}:${parsed.data}`, episode.project_id, {
        episodeId: parsed.data,
        projectId: episode.project_id,
        mix: mix.data,
      })
    },
    outputs(projectId: unknown): Result<RenderOutputRecord[]> {
      const parsed = validateId(projectId, 'Project')
      if (!parsed.ok) return parsed
      const project = db.get('SELECT id FROM projects WHERE id = ?', parsed.data)
      if (!project) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      const rows = db.all<{
        id: string
        project_id: string
        scope: 'chapter' | 'episode'
        episode_id: string
        chapter_id: string
        file_path: string
        updated_at: string
      }>(
        `SELECT id, project_id, scope, episode_id, chapter_id, file_path, updated_at
         FROM render_outputs WHERE project_id = ? ORDER BY scope, episode_id, chapter_id`,
        parsed.data,
      )
      return {
        ok: true,
        data: rows.map((row) => ({
          id: row.id,
          projectId: row.project_id,
          scope: row.scope,
          episodeId: row.episode_id,
          chapterId: row.chapter_id || null,
          filePath: row.file_path,
          updatedAt: row.updated_at,
        })),
      }
    },
    async run(jobId: string) {
      const row = db.get<{ type: string; payload_json: string }>('SELECT type, payload_json FROM jobs WHERE id = ?', jobId)
      if (!row || jobCancelled(jobId)) return
      const payload = readPayload(row.payload_json)
      const mixParsed = parseRenderMix(payload.mix)
      const mix = mixParsed.ok ? mixParsed.data : { ...RENDER_MIX_DEFAULT }
      if (row.type === 'scene.render') {
        await runScene(jobId, payload, mix)
        return
      }
      if (row.type === 'chapter.render') {
        await runChapter(jobId, payload, mix)
        return
      }
      if (row.type === 'episode.render') {
        await runEpisode(jobId, payload, mix)
        return
      }
      if (row.type === 'chapter.concat') await runConcat(jobId, payload, mix)
    },
  }

  async function runScene(jobId: string, payload: Record<string, unknown>, mix: RenderMix) {
    const sceneId = typeof payload.sceneId === 'string' ? payload.sceneId : ''
    const place = sceneId ? input.placeOf(sceneId) : null
    if (!place) {
      finish(jobId, 'failed', renderProgress({ state: 'Failed', ffmpegError: 'Job render không có cảnh.' }), 'validation', 'Job render không có cảnh.')
      return
    }
    const label = sceneLabel(place.scene_number, place.title)
    saveProgress(jobId, renderProgress({ state: 'Processing', progress: 0.2, sceneLabel: label }))
    const rendered = await renderSceneFile(jobId, sceneId, mix)
    if (!rendered.ok) {
      if (rendered.code === 'cancelled') return
      finish(
        jobId,
        'failed',
        renderProgress({ state: 'Failed', progress: 0.2, sceneLabel: label, ffmpegError: rendered.message }),
        rendered.code,
        rendered.message,
      )
      logger.warn('render', 'scene failed', { sceneId })
      return
    }
    finish(
      jobId,
      'succeeded',
      renderProgress({ state: 'Completed', progress: 1, sceneLabel: label, outputPath: rendered.display, completedScenes: [label] }),
      null,
      null,
    )
    logger.info('render', 'scene video saved', { sceneId, assetId: rendered.assetId })
  }

  async function runChapter(jobId: string, payload: Record<string, unknown>, mix: RenderMix) {
    const chapterId = typeof payload.chapterId === 'string' ? payload.chapterId : ''
    const prepared = await prepareChapter(jobId, chapterId, mix, (label, done, total, lists) => {
      saveProgress(
        jobId,
        renderProgress({
          state: 'Processing',
          progress: total === 0 ? 0 : done / (total + 1),
          sceneLabel: label,
          completedScenes: lists.completed,
          failedScenes: lists.failed,
          keptScenes: lists.kept,
          ffmpegError: lists.ffmpegError,
        }),
      )
    })
    if (!prepared.ok || !prepared.place) {
      if (prepared.code === 'cancelled') return
      finish(
        jobId,
        'failed',
        renderProgress({
          state: 'Failed',
          sceneLabel: prepared.lists.failed.at(-1) ?? null,
          ffmpegError: prepared.lists.ffmpegError ?? prepared.message,
          completedScenes: prepared.lists.completed,
          failedScenes: prepared.lists.failed,
          keptScenes: prepared.lists.kept,
        }),
        prepared.code,
        prepared.message,
      )
      return
    }
    const folder = join(root, prepared.place.projectId, chapterFolderName(prepared.place.episodeNumber, prepared.place.chapterNumber))
    saveProgress(
      jobId,
      renderProgress({
        state: 'Processing',
        progress: 0.9,
        sceneLabel: null,
        completedScenes: prepared.lists.completed,
        keptScenes: prepared.lists.kept,
      }),
    )
    const joined = await joinVideos(jobId, folder, prepared.clips, mix.transitionSeconds, 'chapter.mp4')
    if (!joined.ok) {
      if (joined.code === 'cancelled') return
      finish(
        jobId,
        'failed',
        renderProgress({
          state: 'Failed',
          progress: 0.9,
          ffmpegError: joined.message,
          completedScenes: prepared.lists.completed,
          keptScenes: prepared.lists.kept,
        }),
        joined.code,
        joined.message,
      )
      return
    }
    saveOutput('chapter', prepared.place.projectId, prepared.place.episodeId, prepared.place.chapterId, joined.file, jobId, joined.probe)
    const display = `${prepared.place.projectName}/${chapterFolderName(prepared.place.episodeNumber, prepared.place.chapterNumber)}/chapter.mp4`
    finish(
      jobId,
      'succeeded',
      renderProgress({
        state: 'Completed',
        progress: 1,
        outputPath: display,
        completedScenes: prepared.lists.completed,
        keptScenes: prepared.lists.kept,
      }),
      null,
      null,
    )
  }

  async function runEpisode(jobId: string, payload: Record<string, unknown>, mix: RenderMix) {
    const episodeId = typeof payload.episodeId === 'string' ? payload.episodeId : ''
    const allChapters = chaptersOf(episodeId)
    // Script analysis can create empty chapters (e.g. system-text headings). Skip those.
    const chapters = allChapters.filter((chapter) => slotsOf(chapter.id).length > 0)
    for (const chapter of allChapters) {
      if (slotsOf(chapter.id).length === 0) {
        logger.info('render', 'skip empty chapter', {
          id: jobId,
          chapterId: chapter.id,
          number: chapter.number,
          title: chapter.title,
        })
      }
    }
    const lists: Lists = { completed: [], failed: [], kept: [], ffmpegError: null }
    const chapterClips: ReadyClip[] = []
    let header: { projectId: string; projectName: string; episodeNumber: number } | null = null
    if (allChapters.length === 0) {
      finish(jobId, 'failed', renderProgress({ state: 'Failed', ffmpegError: 'Tập chưa có chương.' }), 'not_found', 'Tập chưa có chương.')
      return
    }
    if (chapters.length === 0) {
      finish(
        jobId,
        'failed',
        renderProgress({ state: 'Failed', ffmpegError: 'Các chương trong tập đều trống (không có cảnh).' }),
        'validation',
        'Các chương trong tập đều trống (không có cảnh).',
      )
      return
    }
    for (let index = 0; index < chapters.length; index += 1) {
      if (jobCancelled(jobId)) return
      const chapter = chapters[index]
      header = { projectId: chapter.project_id, projectName: chapter.project_name, episodeNumber: chapter.episode_number }
      const prepared = await prepareChapter(jobId, chapter.id, mix, (label, _done, _total, current) => {
        saveProgress(
          jobId,
          renderProgress({
            state: 'Processing',
            progress: index / (chapters.length + 1),
            sceneLabel: label,
            completedScenes: [...lists.completed, ...current.completed],
            failedScenes: [...lists.failed, ...current.failed],
            keptScenes: [...lists.kept, ...current.kept],
            ffmpegError: current.ffmpegError,
          }),
        )
      })
      lists.completed.push(...prepared.lists.completed)
      lists.failed.push(...prepared.lists.failed)
      lists.kept.push(...prepared.lists.kept)
      if (prepared.lists.ffmpegError) lists.ffmpegError = prepared.lists.ffmpegError
      if (!prepared.ok) {
        if (prepared.code === 'cancelled') return
        continue
      }
      const folder = join(root, chapter.project_id, chapterFolderName(chapter.episode_number, chapter.number))
      const joined = await joinVideos(jobId, folder, prepared.clips, mix.transitionSeconds, 'chapter.mp4')
      if (!joined.ok) {
        if (joined.code === 'cancelled') return
        lists.failed.push(chapterCode(chapter.number))
        lists.ffmpegError = joined.message
        continue
      }
      saveOutput('chapter', chapter.project_id, episodeId, chapter.id, joined.file, jobId, joined.probe)
      chapterClips.push({ name: `${chapterCode(chapter.number)}/chapter.mp4`, duration: joined.duration })
    }
    if (!header || lists.failed.length > 0 || chapterClips.length !== chapters.length) {
      finish(
        jobId,
        'failed',
        renderProgress({
          state: 'Failed',
          sceneLabel: lists.failed.at(-1) ?? null,
          ffmpegError: lists.ffmpegError,
          completedScenes: lists.completed,
          failedScenes: lists.failed,
          keptScenes: lists.kept,
        }),
        'scene_failed',
        `Scene lỗi: ${lists.failed.join(', ') || 'không ghép được chương'}. Các scene đã xong được giữ. Lần render sau chỉ chạy scene lỗi.`,
      )
      return
    }
    const episodeFolder = join(root, header.projectId, episodeFolderName(header.episodeNumber))
    const joined = await joinVideos(jobId, episodeFolder, chapterClips, mix.transitionSeconds, 'episode.mp4')
    if (!joined.ok) {
      if (joined.code === 'cancelled') return
      finish(
        jobId,
        'failed',
        renderProgress({
          state: 'Failed',
          ffmpegError: joined.message,
          completedScenes: lists.completed,
          keptScenes: lists.kept,
          outputPath: null,
        }),
        joined.code,
        joined.message,
      )
      return
    }
    saveOutput('episode', header.projectId, episodeId, '', joined.file, jobId, joined.probe)
    finish(
      jobId,
      'succeeded',
      renderProgress({
        state: 'Completed',
        progress: 1,
        outputPath: `${header.projectName}/${episodeFolderName(header.episodeNumber)}/episode.mp4`,
        completedScenes: lists.completed,
        keptScenes: lists.kept,
      }),
      null,
      null,
    )
  }

  async function runConcat(jobId: string, payload: Record<string, unknown>, mix: RenderMix) {
    const episodeId = typeof payload.episodeId === 'string' ? payload.episodeId : ''
    const allChapters = chaptersOf(episodeId)
    const chapters = allChapters.filter((chapter) => slotsOf(chapter.id).length > 0)
    if (allChapters.length === 0) {
      finish(jobId, 'failed', renderProgress({ state: 'Failed', ffmpegError: 'Tập chưa có chương.' }), 'not_found', 'Tập chưa có chương.')
      return
    }
    if (chapters.length === 0) {
      finish(
        jobId,
        'failed',
        renderProgress({ state: 'Failed', ffmpegError: 'Các chương trong tập đều trống (không có cảnh).' }),
        'validation',
        'Các chương trong tập đều trống (không có cảnh).',
      )
      return
    }
    const clips: ReadyClip[] = []
    const missing: string[] = []
    for (const chapter of chapters) {
      const folder = join(root, chapter.project_id, chapterFolderName(chapter.episode_number, chapter.number))
      const file = join(folder, 'chapter.mp4')
      if (!existsSync(file)) {
        missing.push(chapterCode(chapter.number))
        continue
      }
      const probed = await probeVideo(folder, 'chapter.mp4')
      if (!probed.ok) {
        missing.push(chapterCode(chapter.number))
        continue
      }
      clips.push({ name: `${chapterCode(chapter.number)}/chapter.mp4`, duration: probed.duration })
    }
    if (missing.length > 0 || clips.length !== chapters.length) {
      finish(
        jobId,
        'failed',
        renderProgress({
          state: 'Failed',
          failedScenes: missing,
          ffmpegError: `Thiếu video chương ${missing.join(', ')}. Ghép chapter không render lại cảnh.`,
        }),
        'missing_file',
        `Thiếu video chương ${missing.join(', ')}. Ghép chapter không render lại cảnh.`,
      )
      return
    }
    const header = chapters[0]
    const episodeFolder = join(root, header.project_id, episodeFolderName(header.episode_number))
    saveProgress(jobId, renderProgress({ state: 'Processing', progress: 0.5, sceneLabel: null }))
    const joined = await joinVideos(jobId, episodeFolder, clips, mix.transitionSeconds, 'episode.mp4')
    if (!joined.ok) {
      if (joined.code === 'cancelled') return
      finish(jobId, 'failed', renderProgress({ state: 'Failed', ffmpegError: joined.message }), joined.code, joined.message)
      return
    }
    saveOutput('episode', header.project_id, episodeId, '', joined.file, jobId, joined.probe)
    finish(
      jobId,
      'succeeded',
      renderProgress({
        state: 'Completed',
        progress: 1,
        outputPath: `${header.project_name}/${episodeFolderName(header.episode_number)}/episode.mp4`,
      }),
      null,
      null,
    )
  }
}

interface Lists {
  completed: string[]
  failed: string[]
  kept: string[]
  ffmpegError: string | null
}

function sceneCode(number: number): string {
  const safe = Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
  return `SC${String(safe).padStart(3, '0')}`
}

function chapterCode(number: number): string {
  const safe = Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
  return `CH${String(safe).padStart(2, '0')}`
}

function sceneLabel(number: number, title: string): string {
  return `${sceneCode(number)} ${title}`.trim()
}

function readPayload(json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function clip(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > 500 ? text.slice(-500) : text
}
