import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  applyPronunciation,
  buildSubtitles,
  cuesToAss,
  cuesToSrt,
  missingSurfaces,
  phrasesFromQuery,
  sanitizeSubtitleText,
  toKatakana,
  wavDurationMs,
  type PronunciationRecord,
  type SubtitleCue,
  type TimingSource,
  type VoiceCast,
  type VoiceDesk,
  type VoiceSpeaker,
} from '../shared/subtitles'
import type { Result } from '../shared/types'
import { parseVoicevoxNarrator } from '../shared/voice-studio'
import { validateId } from '../shared/validate'
import type { AppDatabase } from './db'
import type { Logger } from './logger'
import type { VoicevoxClient } from './voicevox'

export interface VoiceEngine {
  check(): Promise<Result<{ version: string; fontInstalled: boolean }>>
  speakers(): Promise<Result<VoiceSpeaker[]>>
  get(projectId: unknown): Result<VoiceDesk>
  saveCast(input: unknown): Result<VoiceCast>
  savePronunciation(input: unknown): Result<PronunciationRecord>
  removePronunciation(id: unknown): Result<{ id: string }>
  saveJapanese(input: unknown): Result<{ sceneId: string; japanese: string; missingTerms: string[] }>
  enqueue(input: unknown): Result<{ jobId: string; deduped: boolean }>
  retryFailed(projectId: unknown): Result<{ jobIds: string[] }>
  saveCues(input: unknown): Result<SubtitleCue[]>
  subtitles(sceneId: unknown): Result<{ srt: string; ass: string }>
  audio(sceneId: unknown): Result<{ base64: string; durationMs: number }>
  run(jobId: string): Promise<void>
}

export function createVoiceEngine(input: {
  db: AppDatabase
  logger: Logger
  dataDir: string
  client: VoicevoxClient
  fontInstalled?: () => boolean
  autoStart: boolean
  schedule: () => void
  publishVoice?: (input: {
    sceneId: string
    wavPath: string
    srtPath: string
    assPath: string
    narration: string
  }) => void
}): VoiceEngine {
  const { db, logger, dataDir, client, schedule, autoStart } = input
  const fontInstalled = input.fontInstalled ?? defaultFontInstalled

  const failJob = (jobId: string, sceneId: string | null, code: string, message: string) => {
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
    if (sceneId) {
      db.run(
        `UPDATE voice_takes
         SET status = 'failed', error_code = ?, error_message = ?, updated_at = ?
         WHERE scene_id = ?`,
        code,
        message,
        now,
        sceneId,
      )
    }
  }

  const enqueueScene = (sceneId: string, confirm: boolean): Result<{ jobId: string; deduped: boolean }> => {
    const scene = db.get<{ project_id: string }>(
      'SELECT project_id FROM scenes WHERE id = ?',
      sceneId,
    )
    if (!scene) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
    const narration = db.get<{ japanese_text: string }>(
      'SELECT japanese_text FROM scene_narrations WHERE scene_id = ?',
      sceneId,
    )
    if (!narration?.japanese_text.trim()) {
      return { ok: false, error: { code: 'validation', message: 'Cảnh chưa có narration tiếng Nhật.' } }
    }
    const cast = db.get<{ style_id: number }>('SELECT style_id FROM voice_casts WHERE project_id = ?', scene.project_id)
    if (!cast) return { ok: false, error: { code: 'validation', message: 'Chưa chọn speaker và style.' } }
    const existingJob = db.get<{ id: string }>(
      `SELECT id FROM jobs
       WHERE dedupe_key = ? AND status IN ('queued', 'running')
       ORDER BY created_at DESC LIMIT 1`,
      `voice:${sceneId}`,
    )
    if (existingJob) return { ok: true, data: { jobId: existingJob.id, deduped: true } }
    const take = db.get<{ status: string }>('SELECT status FROM voice_takes WHERE scene_id = ?', sceneId)
    if (take?.status === 'succeeded' && !confirm) {
      return {
        ok: false,
        error: {
          code: 'conflict',
          message: 'Audio đã có. Chọn xác nhận nếu muốn tạo lại riêng cảnh này.',
        },
      }
    }
    const now = new Date().toISOString()
    const jobId = `job_${randomUUID()}`
    db.run(
      `INSERT INTO jobs (
        id, type, status, project_id, payload_json, result_json, error_code, error_message,
        created_at, updated_at, started_at, finished_at, dedupe_key
      ) VALUES (?, 'voice.synthesize', 'queued', ?, ?, NULL, NULL, NULL, ?, ?, NULL, NULL, ?)`,
      jobId,
      scene.project_id,
      JSON.stringify({ sceneId, projectId: scene.project_id }),
      now,
      now,
      `voice:${sceneId}`,
    )
    db.run(
      `INSERT INTO voice_takes (
        scene_id, project_id, job_id, style_id, speaker_name, style_name, spoken_text,
        wav_path, duration_ms, status, error_code, error_message, timing_source, updated_at
      ) VALUES (?, ?, ?, 0, '', '', '', '', 0, 'queued', NULL, NULL, 'manual', ?)
      ON CONFLICT(scene_id) DO UPDATE SET
        job_id = excluded.job_id, status = 'queued', error_code = NULL, error_message = NULL, updated_at = excluded.updated_at`,
      sceneId,
      scene.project_id,
      jobId,
      now,
    )
    logger.info('voice', 'voice job queued', { id: jobId, sceneId })
    if (autoStart) schedule()
    return { ok: true, data: { jobId, deduped: false } }
  }

  return {
    async check() {
      const result = await client.version()
      if (!result.ok) return { ok: false, error: { code: 'unavailable', message: result.message } }
      return { ok: true, data: { version: result.version, fontInstalled: fontInstalled() } }
    },
    async speakers() {
      const result = await client.speakers()
      if (!result.ok) return { ok: false as const, error: { code: 'unavailable' as const, message: result.message } }
      return { ok: true as const, data: result.speakers }
    },
    get(projectId) {
      const project = validateId(projectId, 'Project')
      if (!project.ok) return project
      const found = db.get('SELECT id FROM projects WHERE id = ?', project.data)
      if (!found) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      return { ok: true, data: loadDesk(db, project.data, fontInstalled()) }
    },
    saveCast(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = validateId(source.projectId, 'Project')
      if (!project.ok) return project
      if (!db.get('SELECT id FROM projects WHERE id = ?', project.data)) {
        return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      }
      const styleId = source.styleId
      if (!Number.isInteger(styleId) || (styleId as number) < 0 || (styleId as number) > 1000000) {
        return { ok: false, error: { code: 'validation', message: 'Style ID không hợp lệ.' } }
      }
      const speakerName = shortText(source.speakerName, 'Tên speaker', 80)
      const styleName = shortText(source.styleName, 'Tên style', 80)
      if (!speakerName.ok) return speakerName
      if (!styleName.ok) return styleName
      const now = new Date().toISOString()
      db.run(
        `INSERT INTO voice_casts (project_id, style_id, speaker_name, style_name, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           style_id = excluded.style_id, speaker_name = excluded.speaker_name,
           style_name = excluded.style_name, updated_at = excluded.updated_at`,
        project.data,
        styleId as number,
        speakerName.data,
        styleName.data,
        now,
      )
      return {
        ok: true,
        data: { styleId: styleId as number, speakerName: speakerName.data, styleName: styleName.data },
      }
    },
    savePronunciation(input) {
      const source = record(input)
      if (!source) return invalid()
      const project = validateId(source.projectId, 'Project')
      if (!project.ok) return project
      if (!db.get('SELECT id FROM projects WHERE id = ?', project.data)) {
        return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      }
      const surface = shortText(source.surface, 'Mặt chữ', 40)
      if (!surface.ok) return surface
      if (typeof source.pronunciation !== 'string' || source.pronunciation.trim().length === 0) {
        return { ok: false, error: { code: 'validation', message: 'Nhập cách đọc.' } }
      }
      const pronunciation = toKatakana(source.pronunciation.trim())
      if (!/^[\u30A0-\u30FFー・]+$/.test(pronunciation) || pronunciation.length > 80) {
        return { ok: false, error: { code: 'validation', message: 'Cách đọc cần là katakana, dài tối đa 80 ký tự.' } }
      }
      const now = new Date().toISOString()
      const existing = db.get<{ id: string }>(
        'SELECT id FROM pronunciation_entries WHERE project_id = ? AND surface = ?',
        project.data,
        surface.data,
      )
      const id = existing?.id ?? `prd_${randomUUID()}`
      db.run(
        `INSERT INTO pronunciation_entries (id, project_id, surface, pronunciation, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET pronunciation = excluded.pronunciation, updated_at = excluded.updated_at`,
        id,
        project.data,
        surface.data,
        pronunciation,
        now,
      )
      return {
        ok: true,
        data: { id, projectId: project.data, surface: surface.data, pronunciation, updatedAt: now },
      }
    },
    removePronunciation(id) {
      const parsed = validateId(id, 'Mục từ điển')
      if (!parsed.ok) return parsed
      const deleted = db.run('DELETE FROM pronunciation_entries WHERE id = ?', parsed.data)
      if (deleted.changes !== 1) {
        return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy mục từ điển.' } }
      }
      return { ok: true, data: { id: parsed.data } }
    },
    saveJapanese(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      const scene = db.get<{ project_id: string }>('SELECT project_id FROM scenes WHERE id = ?', sceneId.data)
      if (!scene) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy cảnh.' } }
      if (typeof source.japanese !== 'string') {
        return { ok: false, error: { code: 'validation', message: 'Narration tiếng Nhật không hợp lệ.' } }
      }
      const japanese = sanitizeSubtitleText(source.japanese.replaceAll('\r\n', '\n'))
      if (japanese.length > 4000) {
        return { ok: false, error: { code: 'validation', message: 'Narration tiếng Nhật tối đa 4000 ký tự.' } }
      }
      const now = new Date().toISOString()
      db.run(
        `INSERT INTO scene_narrations (scene_id, project_id, japanese_text, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scene_id) DO UPDATE SET
           japanese_text = excluded.japanese_text, updated_at = excluded.updated_at
         WHERE project_id = excluded.project_id`,
        sceneId.data,
        scene.project_id,
        japanese,
        now,
      )
      const surfaces = db
        .all<{ surface: string }>('SELECT surface FROM pronunciation_entries WHERE project_id = ?', scene.project_id)
        .map((row) => row.surface)
      return { ok: true, data: { sceneId: sceneId.data, japanese, missingTerms: missingSurfaces(japanese, surfaces) } }
    },
    enqueue(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      return enqueueScene(sceneId.data, source.confirm === true)
    },
    retryFailed(projectId) {
      const project = validateId(projectId, 'Project')
      if (!project.ok) return project
      const rows = db.all<{ scene_id: string }>(
        `SELECT scene_id FROM voice_takes WHERE project_id = ? AND status = 'failed'`,
        project.data,
      )
      const jobIds: string[] = []
      for (const row of rows) {
        const queued = enqueueScene(row.scene_id, false)
        if (queued.ok) jobIds.push(queued.data.jobId)
      }
      return { ok: true, data: { jobIds } }
    },
    saveCues(input) {
      const source = record(input)
      if (!source) return invalid()
      const sceneId = validateId(source.sceneId, 'Cảnh')
      if (!sceneId.ok) return sceneId
      const take = db.get<{ project_id: string; duration_ms: number; wav_path: string }>(
        'SELECT project_id, duration_ms, wav_path FROM voice_takes WHERE scene_id = ?',
        sceneId.data,
      )
      if (!take || take.duration_ms <= 0) {
        return { ok: false, error: { code: 'validation', message: 'Chưa có audio để chỉnh timing.' } }
      }
      const cues = parseCues(source.cues, take.duration_ms)
      if (!cues.ok) return cues
      const now = new Date().toISOString()
      db.transaction(() => {
        db.run('DELETE FROM subtitle_cues WHERE scene_id = ?', sceneId.data)
        cues.data.forEach((cue, index) => {
          db.run(
            `INSERT INTO subtitle_cues (
              id, scene_id, project_id, cue_index, start_ms, end_ms, text, timing_source, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
            `cue_${randomUUID()}`,
            sceneId.data,
            take.project_id,
            index,
            cue.startMs,
            cue.endMs,
            cue.text,
            now,
          )
        })
        db.run(
          `UPDATE voice_takes SET timing_source = 'manual', updated_at = ? WHERE scene_id = ?`,
          now,
          sceneId.data,
        )
      })
      writeSubtitleFiles(dataDir, take.project_id, sceneId.data, cues.data)
      return { ok: true, data: cues.data.map((cue) => ({ ...cue, timingSource: 'manual' as const })) }
    },
    subtitles(sceneId) {
      const parsed = validateId(sceneId, 'Cảnh')
      if (!parsed.ok) return parsed
      const cues = readCues(db, parsed.data)
      if (cues.length === 0) {
        return { ok: false, error: { code: 'not_found', message: 'Cảnh chưa có phụ đề.' } }
      }
      return { ok: true, data: { srt: cuesToSrt(cues), ass: cuesToAss(cues) } }
    },
    audio(sceneId) {
      const parsed = validateId(sceneId, 'Cảnh')
      if (!parsed.ok) return parsed
      const take = db.get<{ wav_path: string; duration_ms: number; status: string }>(
        'SELECT wav_path, duration_ms, status FROM voice_takes WHERE scene_id = ?',
        parsed.data,
      )
      if (!take || take.duration_ms <= 0 || !take.wav_path || !insideVoice(dataDir, take.wav_path)) {
        return { ok: false, error: { code: 'not_found', message: 'Cảnh chưa có file WAV.' } }
      }
      if (!existsSync(take.wav_path)) {
        return { ok: false, error: { code: 'not_found', message: 'Không thấy file WAV đã lưu.' } }
      }
      const bytes = readFileSync(take.wav_path)
      if (bytes.byteLength > 15_000_000) {
        return { ok: false, error: { code: 'validation', message: 'File WAV lớn hơn 15 MB.' } }
      }
      return { ok: true, data: { base64: Buffer.from(bytes).toString('base64'), durationMs: take.duration_ms } }
    },
    async run(jobId) {
      const row = db.get<{ payload_json: string }>('SELECT payload_json FROM jobs WHERE id = ?', jobId)
      const sceneId = payloadScene(row?.payload_json)
      if (!sceneId) {
        failJob(jobId, null, 'validation', 'Job giọng không có cảnh.')
        return
      }
      const scene = db.get<{ project_id: string }>('SELECT project_id FROM scenes WHERE id = ?', sceneId)
      const narration = db.get<{ japanese_text: string }>(
        'SELECT japanese_text FROM scene_narrations WHERE scene_id = ?',
        sceneId,
      )
      const cast = scene
        ? db.get<{ style_id: number; speaker_name: string; style_name: string }>(
            'SELECT style_id, speaker_name, style_name FROM voice_casts WHERE project_id = ?',
            scene.project_id,
          )
        : undefined
      if (!scene || !narration?.japanese_text.trim() || !cast) {
        failJob(jobId, sceneId, 'validation', 'Cảnh thiếu narration tiếng Nhật hoặc chưa chọn style.')
        return
      }
      const entries = db.all<{ surface: string; pronunciation: string }>(
        'SELECT surface, pronunciation FROM pronunciation_entries WHERE project_id = ? ORDER BY length(surface) DESC',
        scene.project_id,
      )
      const cleanJapanese = sanitizeSubtitleText(narration.japanese_text)
      if (cleanJapanese !== narration.japanese_text.trim()) {
        db.run('UPDATE scene_narrations SET japanese_text = ?, updated_at = ? WHERE scene_id = ?', cleanJapanese, new Date().toISOString(), sceneId)
      }
      const spoken = applyPronunciation(cleanJapanese, entries)
      const now = new Date().toISOString()
      db.run(
        `UPDATE voice_takes
         SET status = 'running', style_id = ?, speaker_name = ?, style_name = ?, spoken_text = ?, updated_at = ?
         WHERE scene_id = ?`,
        cast.style_id,
        cast.speaker_name,
        cast.style_name,
        spoken.spoken,
        now,
        sceneId,
      )
      const narratorParams = readVoicevoxNarratorParams(dataDir)
      const synthesized = await client.synthesize({
        speaker: cast.style_id,
        text: spoken.spoken,
        ...(narratorParams
          ? {
              speedScale: narratorParams.speedScale,
              pitchScale: narratorParams.pitchScale,
              intonationScale: narratorParams.intonationScale,
              volumeScale: narratorParams.volumeScale,
              pauseSec: 0.18,
            }
          : {}),
      })
      if (!synthesized.ok) {
        failJob(jobId, sceneId, 'unavailable', synthesized.message)
        logger.warn('voice', 'synthesis failed', { sceneId })
        return
      }
      const duration = wavDurationMs(synthesized.wav)
      if (duration === null || duration <= 0) {
        failJob(jobId, sceneId, 'invalid_audio', 'VOICEVOX không trả file WAV hợp lệ.')
        return
      }
      const cues = buildSubtitles({
        displayText: cleanJapanese,
        spokenText: spoken.spoken,
        map: spoken.map,
        phrases: phrasesFromQuery(synthesized.query),
        wavDurationMs: duration,
      })
      const directory = join(dataDir, 'voice', scene.project_id)
      mkdirSync(directory, { recursive: true })
      const wavPath = join(directory, `${sceneId}.wav`)
      const previous = db.get<{ wav_path: string }>('SELECT wav_path FROM voice_takes WHERE scene_id = ?', sceneId)
      writeFileSync(wavPath, synthesized.wav)
      writeSubtitleFiles(dataDir, scene.project_id, sceneId, cues)
      const savedAt = new Date().toISOString()
      db.transaction(() => {
        db.run('DELETE FROM subtitle_cues WHERE scene_id = ?', sceneId)
        cues.forEach((cue, index) => {
          db.run(
            `INSERT INTO subtitle_cues (
              id, scene_id, project_id, cue_index, start_ms, end_ms, text, timing_source, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            `cue_${randomUUID()}`,
            sceneId,
            scene.project_id,
            index,
            cue.startMs,
            cue.endMs,
            cue.text,
            cue.timingSource,
            savedAt,
          )
        })
        db.run(
          `UPDATE voice_takes
           SET status = 'succeeded', wav_path = ?, duration_ms = ?, error_code = NULL, error_message = NULL,
               timing_source = ?, updated_at = ?
           WHERE scene_id = ?`,
          wavPath,
          duration,
          cues[0]?.timingSource ?? 'manual',
          savedAt,
          sceneId,
        )
        db.run(`DELETE FROM assets WHERE scene_id = ? AND kind IN ('voice', 'subtitle')`, sceneId)
        for (const asset of [
          ['voice', wavPath],
          ['subtitle', join(directory, `${sceneId}.srt`)],
          ['subtitle', join(directory, `${sceneId}.ass`)],
        ] as const) {
          db.run(
            `INSERT INTO assets (id, project_id, scene_id, kind, file_path, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            `ast_${randomUUID()}`,
            scene.project_id,
            sceneId,
            asset[0],
            asset[1],
            savedAt,
          )
        }
        db.run(
          `UPDATE jobs
           SET status = 'succeeded', error_code = NULL, error_message = NULL, finished_at = ?, updated_at = ?
           WHERE id = ? AND status = 'running'`,
          savedAt,
          savedAt,
          jobId,
        )
      })
      if (previous?.wav_path && previous.wav_path !== wavPath && insideVoice(dataDir, previous.wav_path)) {
        try {
          unlinkSync(previous.wav_path)
        } catch {
          // The new file is already the one on record.
        }
      }
      logger.info('voice', 'wav saved', { sceneId, durationMs: duration })
      try {
        input.publishVoice?.({
          sceneId,
          wavPath,
          srtPath: join(directory, `${sceneId}.srt`),
          assPath: join(directory, `${sceneId}.ass`),
          narration: narration.japanese_text,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown'
        logger.warn('voice', 'scene voice publish failed', { sceneId, message })
      }
    },
  }
}

function loadDesk(db: AppDatabase, projectId: string, fontInstalled: boolean): VoiceDesk {
  const castRow = db.get<{ style_id: number; speaker_name: string; style_name: string }>(
    'SELECT style_id, speaker_name, style_name FROM voice_casts WHERE project_id = ?',
    projectId,
  )
  const dictionary = db
    .all<{ id: string; project_id: string; surface: string; pronunciation: string; updated_at: string }>(
      `SELECT id, project_id, surface, pronunciation, updated_at
       FROM pronunciation_entries WHERE project_id = ? ORDER BY surface`,
      projectId,
    )
    .map((row) => ({
      id: row.id,
      projectId: row.project_id,
      surface: row.surface,
      pronunciation: row.pronunciation,
      updatedAt: row.updated_at,
    }))
  const surfaces = dictionary.map((entry) => entry.surface)
  const scenes = db
    .all<{ id: string; number: number; title: string; source_narration: string; japanese_text: string | null }>(
      `SELECT s.id, s.number, s.title, COALESCE(p.narration, '') AS source_narration, n.japanese_text
       FROM scenes s
       LEFT JOIN scene_plans p ON p.scene_id = s.id
       LEFT JOIN scene_narrations n ON n.scene_id = s.id
       WHERE s.project_id = ?
       ORDER BY s.number ASC`,
      projectId,
    )
    .map((scene) => {
      const japanese = scene.japanese_text ?? ''
      const take = db.get<{
        status: string
        duration_ms: number
        error_message: string | null
        timing_source: TimingSource
        wav_path: string
        speaker_name: string
        style_name: string
      }>(
        `SELECT status, duration_ms, error_message, timing_source, wav_path, speaker_name, style_name
         FROM voice_takes WHERE scene_id = ?`,
        scene.id,
      )
      return {
        sceneId: scene.id,
        number: scene.number,
        title: scene.title,
        sourceNarration: scene.source_narration,
        japanese,
        missingTerms: missingSurfaces(japanese, surfaces),
        take: take
          ? {
              status: take.status,
              durationMs: take.duration_ms,
              errorMessage: take.error_message,
              timingSource: take.timing_source,
              wavReady: Boolean(take.wav_path) && take.duration_ms > 0,
              speakerName: take.speaker_name,
              styleName: take.style_name,
            }
          : null,
        cues: readCues(db, scene.id),
      }
    })
  return {
    cast: castRow
      ? { styleId: castRow.style_id, speakerName: castRow.speaker_name, styleName: castRow.style_name }
      : null,
    dictionary,
    scenes,
    fontInstalled,
  }
}

function readCues(db: AppDatabase, sceneId: string): SubtitleCue[] {
  return db
    .all<{ start_ms: number; end_ms: number; text: string; timing_source: TimingSource }>(
      `SELECT start_ms, end_ms, text, timing_source
       FROM subtitle_cues WHERE scene_id = ? ORDER BY cue_index ASC`,
      sceneId,
    )
    .map((row) => ({
      startMs: row.start_ms,
      endMs: row.end_ms,
      text: row.text,
      timingSource: row.timing_source,
    }))
}

function writeSubtitleFiles(dataDir: string, projectId: string, sceneId: string, cues: SubtitleCue[]) {
  const directory = join(dataDir, 'voice', projectId)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${sceneId}.srt`), cuesToSrt(cues), 'utf8')
  writeFileSync(join(directory, `${sceneId}.ass`), cuesToAss(cues), 'utf8')
}

function parseCues(value: unknown, durationMs: number): Result<SubtitleCue[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 80) {
    return { ok: false, error: { code: 'validation', message: 'Danh sách cue không hợp lệ.' } }
  }
  const cues: SubtitleCue[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: { code: 'validation', message: 'Cue không hợp lệ.' } }
    }
    const cue = item as { startMs?: unknown; endMs?: unknown; text?: unknown }
    if (!Number.isInteger(cue.startMs) || !Number.isInteger(cue.endMs)) {
      return { ok: false, error: { code: 'validation', message: 'Mốc thời gian phải là số nguyên mili giây.' } }
    }
    const startMs = cue.startMs as number
    const endMs = cue.endMs as number
    if (startMs < 0 || endMs > durationMs || endMs <= startMs) {
      return {
        ok: false,
        error: { code: 'validation', message: 'Mốc thời gian phải nằm trong thời lượng audio thực tế.' },
      }
    }
    if (typeof cue.text !== 'string' || cue.text.trim().length === 0) {
      return { ok: false, error: { code: 'validation', message: 'Cue cần có chữ.' } }
    }
    const lines = cue.text.replaceAll('\r\n', '\n').split('\n')
    if (lines.length > 2 || lines.some((line) => Array.from(line).length > 80)) {
      return { ok: false, error: { code: 'validation', message: 'Mỗi cue tối đa 2 dòng.' } }
    }
    const previous = cues[cues.length - 1]
    if (previous && startMs < previous.endMs) {
      return { ok: false, error: { code: 'validation', message: 'Các cue không được chồng thời gian.' } }
    }
    cues.push({ startMs, endMs, text: lines.join('\n'), timingSource: 'manual' })
  }
  return { ok: true, data: cues }
}

function payloadScene(json: string | undefined): string | null {
  if (!json) return null
  try {
    const value = JSON.parse(json) as { sceneId?: unknown }
    return typeof value.sceneId === 'string' ? value.sceneId : null
  } catch {
    return null
  }
}

function insideVoice(dataDir: string, filePath: string): boolean {
  const root = resolve(dataDir, 'voice') + sep
  return resolve(filePath).startsWith(root)
}

function defaultFontInstalled(): boolean {
  const windir = process.env.WINDIR || 'C:\\Windows'
  const fonts = join(windir, 'Fonts')
  return [
    'NotoSansJP-Regular.otf',
    'NotoSansJP-Bold.otf',
    'NotoSansCJKjp-Regular.otf',
    'NotoSansCJKjp-Regular.ttf',
    'NotoSansCJKjp-VF.ttf',
    'NotoSansCJK-VF.ttf',
    'YuGothB.ttc',
    'YuGothM.ttc',
    'YuGothR.ttc',
    'meiryo.ttc',
    'msgothic.ttc',
  ].some((name) => existsSync(join(fonts, name))) ||
    ['NotoSansJP-Regular.otf', 'NotoSansJP-Bold.otf', 'NotoSansCJKjp-Regular.otf'].some((name) =>
      existsSync(join(process.env.ASF_FONT_DIR || '', name)),
    )
}

function readVoicevoxNarratorParams(dataDir: string) {
  const studioPath = join(dataDir, 'voices', 'studio.json')
  if (!existsSync(studioPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(studioPath, 'utf8')) as { voicevoxNarrator?: unknown }
    return parseVoicevoxNarrator(parsed.voicevoxNarrator)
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

function shortText(value: unknown, label: string, max: number): Result<string> {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max || /[\r\n]/.test(value)) {
    return { ok: false, error: { code: 'validation', message: `${label} không hợp lệ.` } }
  }
  return { ok: true, data: value.trim() }
}
