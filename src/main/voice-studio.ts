import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  DEFAULT_STUDIO_CONFIG,
  XTTS_BLOCK_REASON,
  compareSegmentLevels,
  emotionSupported,
  engineCapabilities,
  inspectSpeech,
  narrationTooLong,
  parseVoicevoxNarrator,
  readPcm16,
  similarityReport,
  splitNarration,
  waveformPeaks,
  type CloneEngineId,
  type EngineProbe,
  type GenerationMetadata,
  type HardwareReport,
  type NarrationSegmentRecord,
  type NarrationStyle,
  type SimilarityReport,
  type StudioConfig,
  type AudioInspection,
  type VoiceProfileRecord,
  type VoiceSampleRecord,
  type QcFinding,
} from '../shared/voice-studio'
import { isNarrationStyle } from '../shared/voice-studio'
import { buildSubtitles, cuesToAss, cuesToSrt, type SubtitleCue } from '../shared/subtitles'
import type { Result } from '../shared/types'
import { encodeWav } from '../shared/wav-encode'
import type { AppDatabase } from './db'
import type { FfmpegRunner } from './scene-library'
import type { Logger } from './logger'
import type { SettingsService } from './settings'
import { createVoicevoxClient, type VoicevoxClient } from './voicevox'

export interface VoiceEngine {
  id: CloneEngineId
  probe(): Promise<EngineProbe>
  generate(input: EngineRequest): Promise<Result<EngineAudio>>
}

export interface EngineRequest {
  text: string
  emotion: NarrationStyle
  speed: number
  pauseMs: number
  pitch: number | null
  referencePath: string | null
  speakerId: number | null
  outputPath: string
  device: StudioConfig['device']
  vramLimitMb: number
  checkpoint: string
}

export interface EngineAudio {
  wavPath: string
  embeddingPath: string | null
  metadata: GenerationMetadata
}

export interface AudioPreprocessor {
  inspect(filePath: string): Result<AudioInspection>
  denoise(filePath: string): Promise<Result<AudioInspection>>
  removeSilence(filePath: string): Promise<Result<AudioInspection>>
  normalize(filePath: string): Promise<Result<AudioInspection>>
  trim(filePath: string, startMs: number, endMs: number): Promise<Result<AudioInspection>>
  transcode(filePath: string): Promise<Result<AudioInspection>>
}

export interface VoiceProfileManager {
  list(): VoiceProfileRecord[]
  get(id: string): Result<VoiceProfileRecord>
  create(input: unknown): Promise<Result<VoiceProfileRecord>>
  approve(input: unknown): Result<VoiceProfileRecord>
  assignCharacter(input: unknown): Result<{ characterId: string; profileId: string }>
  assignments(): CharacterVoiceAssignment[]
}

export interface VoiceSimilarityEvaluator {
  compare(referencePath: string | null, generatedPath: string | null): SimilarityReport
}

export interface SpeechGenerationService {
  generate(input: unknown): Promise<Result<NarrationSegmentRecord[]>>
  retry(segmentId: unknown): Promise<Result<NarrationSegmentRecord>>
  concat(sceneId: unknown): Promise<Result<{ filePath: string; durationMs: number }>>
  approve(segmentId: unknown): Result<NarrationSegmentRecord>
  quality(segmentId: unknown): Result<QcFinding[]>
}

export interface CharacterVoiceAssignment {
  characterId: string
  characterName: string
  projectName: string
  profileId: string | null
}

interface CommandResult {
  ok: boolean
  output: string
}

type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>
type PythonRunner = (python: string, script: string, payload: unknown) => Promise<CommandResult>

const MAX_SAMPLE_BYTES = 20_000_000

export function createVoiceStudio(options: {
  db: AppDatabase
  logger: Logger
  dataDir: string
  settings: SettingsService
  voicevox?: VoicevoxClient
  ffmpeg?: FfmpegRunner
  commandRunner?: CommandRunner
  pythonRunner?: PythonRunner
  scriptPath?: string
  publishVoice?: (info: { sceneId: string; wavPath: string; srtPath: string; assPath: string; narration: string }) => void
}) {
  const root = join(options.dataDir, 'voices')
  const inbox = join(root, 'inbox')
  const configPath = join(root, 'studio.json')
  mkdirSync(inbox, { recursive: true })
  const voicevox = options.voicevox ?? createVoicevoxClient(() => options.settings.get().voicevoxUrl)
  const runCommand = options.commandRunner ?? spawnCommand
  const runPython = options.pythonRunner ?? pythonCommand
  const scriptPath = options.scriptPath ?? join(process.cwd(), 'scripts', 'openvoice_v2.py')
  let busy = false
  let probeCache: { at: number; hardware: HardwareReport; engines: EngineProbe[] } | null = null
  ensureNarrator(options.db)

  const engines: Record<CloneEngineId, VoiceEngine> = {
    openvoice_v2: {
      id: 'openvoice_v2',
      probe: () => probeOpenVoice(options.settings, runCommand, scriptPath, readConfig(configPath)),
      async generate(input) {
        const emotion = guardEmotion('openvoice_v2', input)
        if (!emotion.ok) return emotion
        if (!existsSync(scriptPath)) {
          return failure('Chưa có script OpenVoice V2 trong ứng dụng.', 'unavailable')
        }
        const result = await runPython(options.settings.get().pythonPath || 'python', scriptPath, {
          text: input.text,
          reference: input.referencePath,
          output: input.outputPath,
          checkpoint: input.checkpoint,
          emotion: input.emotion,
          speed: input.speed,
          device: input.device,
          vramLimitMb: input.vramLimitMb,
        })
        if (!result.ok) return failure(result.output || 'OpenVoice V2 không chạy được.', 'unavailable')
        let parsed: { ok?: boolean; message?: string; embeddingPath?: string; modelVersion?: string; device?: 'cpu' | 'cuda'; note?: string; speedApplied?: boolean; cloned?: boolean }
        try {
          parsed = JSON.parse(result.output) as typeof parsed
        } catch {
          return failure('OpenVoice V2 không trả JSON.', 'unavailable')
        }
        if (!parsed.ok || !existsSync(input.outputPath)) {
          return failure(parsed.message || 'OpenVoice V2 không tạo được WAV.', 'unavailable')
        }
        return {
          ok: true,
          data: {
            wavPath: input.outputPath,
            embeddingPath: parsed.embeddingPath && existsSync(parsed.embeddingPath) ? parsed.embeddingPath : null,
            metadata: {
              engine: 'openvoice_v2',
              modelVersion: parsed.modelVersion || 'openvoice-v2',
              device: parsed.device === 'cuda' ? 'cuda' : 'cpu',
              cloned: parsed.cloned === true,
              emotionApplied: false,
              speedApplied: parsed.speedApplied === true,
              pitchApplied: false,
              note: parsed.note || 'OpenVoice V2 chạy local.',
            },
          },
        }
      },
    },
    voicevox: {
      id: 'voicevox',
      probe: () => probeVoicevox(voicevox),
      async generate(input) {
        const emotion = guardEmotion('voicevox', input)
        if (!emotion.ok) return emotion
        if (input.speakerId === null) return failure('Profile VOICEVOX chưa có speaker.', 'validation')
        const spoken = await voicevox.synthesize({
          speaker: input.speakerId,
          text: input.text,
          speedScale: input.speed,
          pitchScale: input.pitch ?? undefined,
          pauseSec: input.pauseMs > 0 ? input.pauseMs / 1000 : undefined,
        })
        if (!spoken.ok) return failure(spoken.message, 'unavailable')
        mkdirSync(dirname(input.outputPath), { recursive: true })
        writeFileSync(input.outputPath, Buffer.from(spoken.wav))
        return {
          ok: true,
          data: {
            wavPath: input.outputPath,
            embeddingPath: null,
            metadata: {
              engine: 'voicevox',
              modelVersion: 'voicevox-local',
              device: 'cpu',
              cloned: false,
              emotionApplied: false,
              speedApplied: true,
              pitchApplied: input.pitch !== null,
              note: 'VOICEVOX là TTS tiếng Nhật, không clone mẫu giọng. Cảm xúc không được giả bằng pitch.',
            },
          },
        }
      },
    },
    xtts_v2: {
      id: 'xtts_v2',
      async probe() {
        return {
          id: 'xtts_v2',
          name: 'XTTS-v2',
          status: 'blocked',
          device: 'none',
          detail: XTTS_BLOCK_REASON,
          capabilities: engineCapabilities('xtts_v2'),
        }
      },
      async generate() {
        return failure(XTTS_BLOCK_REASON, 'unsupported')
      },
    },
  }

  const preprocessor = createPreprocessor(inbox, options.ffmpeg)
  const profiles = createProfiles(options.db, options.logger, root, voicevox, engines)
  const similarity: VoiceSimilarityEvaluator = {
    compare(referencePath, generatedPath) {
      const observations: string[] = []
      const reference = referencePath && existsSync(referencePath) ? readPcm16(new Uint8Array(readFileSync(referencePath))) : null
      const generated = generatedPath && existsSync(generatedPath) ? readPcm16(new Uint8Array(readFileSync(generatedPath))) : null
      if (reference && generated) {
        observations.push(
          reference.sampleRate === generated.sampleRate
            ? `Cùng sample rate ${reference.sampleRate} Hz.`
            : `Sample rate khác nhau: ${reference.sampleRate} Hz và ${generated.sampleRate} Hz.`,
        )
        const left = reference.samples.length / reference.sampleRate
        const right = generated.samples.length / generated.sampleRate
        observations.push(`Thời lượng mẫu ${left.toFixed(2)} giây, file tạo ra ${right.toFixed(2)} giây.`)
      } else observations.push('Chưa đủ hai file WAV mono 16-bit để đối chiếu.')
      return similarityReport(observations)
    },
  }
  const speech = createSpeech({
    db: options.db,
    logger: options.logger,
    root,
    engines,
    profiles,
    readConfig: () => readConfig(configPath),
    hardware: () => probeHardware(runCommand, readConfig(configPath)),
    publishVoice: options.publishVoice,
    isBusy: () => busy,
    setBusy: (value) => {
      busy = value
    },
  })

  return {
    engines,
    profiles,
    preprocessor,
    similarity,
    speech,
    async desk() {
      const fresh = !probeCache || Date.now() - probeCache.at > 30000
      if (fresh || !probeCache) {
        probeCache = {
          at: Date.now(),
          hardware: await probeHardware(runCommand, readConfig(configPath)),
          engines: await Promise.all(CLONE_ORDER.map((id) => engines[id].probe())),
        }
      }
      const hardware = probeCache.hardware
      const engineList = probeCache.engines
      return {
        ok: true as const,
        data: {
          hardware,
          engines: engineList,
          config: readConfig(configPath),
          profiles: profiles.list(),
          assignments: profiles.assignments(),
          characters: loadCharacters(options.db),
          scenes: loadScenes(options.db),
          segments: loadSegments(options.db),
        },
      }
    },
    importSample(input: unknown) {
      const source = record(input)
      if (!source) return failure('Dữ liệu mẫu giọng không hợp lệ.')
      const name = typeof source.fileName === 'string' ? source.fileName : 'sample.wav'
      const extension = name.toLowerCase().split('.').pop()
      if (extension !== 'wav' && extension !== 'mp3' && extension !== 'flac') {
        return failure('Chỉ nhận WAV, MP3 hoặc FLAC.')
      }
      const bytes = decodeBase64(source.base64)
      if (!bytes) return failure('File mẫu giọng không đọc được.')
      if (bytes.byteLength > MAX_SAMPLE_BYTES) return failure('Mẫu giọng lớn hơn 20 MB.')
      const stored = join(inbox, `inbox_${randomUUID()}.${extension}`)
      writeFileSync(stored, Buffer.from(bytes))
      if (extension === 'wav') return preprocessor.inspect(stored)
      return { ok: true as const, data: { filePath: stored, durationMs: 0, sampleRate: 0, peaks: [], base64: '' } }
    },
    prepare: (input: unknown) => prepare(preprocessor, input),
    saveConfig(input: unknown) {
      const source = record(input)
      if (!source) return failure('Cấu hình voice studio không hợp lệ.')
      const current = readConfig(configPath)
      const device = source.device === 'cpu' || source.device === 'cuda' || source.device === 'auto' ? source.device : current.device
      const limit = Number(source.vramLimitMb)
      const next: StudioConfig = {
        openVoiceCheckpoint: typeof source.openVoiceCheckpoint === 'string' ? source.openVoiceCheckpoint.trim() : current.openVoiceCheckpoint,
        vramLimitMb: Number.isFinite(limit) && limit >= 1024 && limit <= 16384 ? Math.round(limit) : current.vramLimitMb,
        device,
        defaultNarratorId:
          typeof source.defaultNarratorId === 'string'
            ? source.defaultNarratorId.trim()
            : current.defaultNarratorId,
        voicevoxNarrator:
          source.voicevoxNarrator === null
            ? null
            : parseVoicevoxNarrator(source.voicevoxNarrator) ?? current.voicevoxNarrator,
      }
      mkdirSync(root, { recursive: true })
      writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8')
      probeCache = null
      options.logger.info('voice-studio', 'config saved')
      return { ok: true as const, data: next }
    },
    createProfile: (input: unknown) => profiles.create(input),
    approveProfile: (input: unknown) => profiles.approve(input),
    assignCharacter: (input: unknown) => profiles.assignCharacter(input),
    preview: (input: unknown) => previewFile(options.dataDir, input),
    generate: (input: unknown) => speech.generate(input),
    approve: (input: unknown) => speech.approve(input),
    retry: (input: unknown) => speech.retry(input),
    concat: (input: unknown) => speech.concat(input),
    quality: (input: unknown) => speech.quality(input),
    compare: (input: unknown) => {
      const source = record(input)
      if (!source) return failure('Thiếu file để đối chiếu.')
      const reference = typeof source.referencePath === 'string' ? source.referencePath : null
      const generated = typeof source.generatedPath === 'string' ? source.generatedPath : null
      if ((reference && !inside(options.dataDir, reference)) || (generated && !inside(options.dataDir, generated))) {
        return failure('Chỉ đối chiếu file trong thư mục dữ liệu của ứng dụng.')
      }
      return { ok: true as const, data: similarity.compare(reference, generated) }
    },
  }
}

const CLONE_ORDER: CloneEngineId[] = ['openvoice_v2', 'voicevox', 'xtts_v2']

function createPreprocessor(inbox: string, ffmpeg?: FfmpegRunner): AudioPreprocessor {
  const convert = async (input: string, args: string[], output: string) => {
    if (!ffmpeg) return failure('Cần FFmpeg để xử lý audio này.', 'unavailable')
    const result = await ffmpeg('ffmpeg', ['-y', '-i', input, ...args, output], inbox)
    if (!result.ok || !existsSync(output)) return failure(result.output || 'FFmpeg không xử lý được mẫu giọng.', 'unavailable')
    return inspectWav(output)
  }
  return {
    inspect(filePath) {
      return inspectWav(filePath)
    },
    denoise(filePath) {
      const output = join(inbox, `denoise_${randomUUID()}.wav`)
      return convert(filePath, ['-ac', '1', '-ar', '22050', '-af', 'highpass=f=80,afftdn=nr=12'], output)
    },
    removeSilence(filePath) {
      const output = join(inbox, `silence_${randomUUID()}.wav`)
      return convert(
        filePath,
        ['-ac', '1', '-ar', '22050', '-af', 'silenceremove=start_periods=1:start_silence=0.15:start_threshold=-42dB:stop_periods=-1:stop_silence=0.3:stop_threshold=-42dB'],
        output,
      )
    },
    normalize(filePath: string) {
      const output = join(inbox, `norm_${randomUUID()}.wav`)
      return convert(filePath, ['-ac', '1', '-ar', '22050', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'], output)
    },
    trim(filePath, startMs, endMs) {
      if (endMs <= startMs) return Promise.resolve(failure('Khoảng cắt không hợp lệ.'))
      const output = join(inbox, `trim_${randomUUID()}.wav`)
      return convert(filePath, ['-ss', (startMs / 1000).toFixed(3), '-to', (endMs / 1000).toFixed(3), '-ac', '1', '-ar', '22050'], output)
    },
    transcode(filePath: string) {
      const output = join(inbox, `pcm_${randomUUID()}.wav`)
      return convert(filePath, ['-ac', '1', '-ar', '22050'], output)
    },
  }
}

function createProfiles(
  db: AppDatabase,
  logger: Logger,
  root: string,
  voicevox: VoicevoxClient,
  engines: Record<CloneEngineId, VoiceEngine>,
): VoiceProfileManager {
  return {
    list: () => db.all<ProfileRow>('SELECT * FROM voice_profiles ORDER BY created_at').map((row) => mapProfile(db, row)),
    get(id) {
      const row = db.get<ProfileRow>('SELECT * FROM voice_profiles WHERE id = ?', id)
      if (!row) return failure('Không tìm thấy voice profile.', 'not_found')
      return { ok: true, data: mapProfile(db, row) }
    },
    async create(input) {
      const source = record(input)
      if (!source) return failure('Dữ liệu voice profile không hợp lệ.')
      if (source.permissionConfirmed !== true) {
        return failure('Cần xác nhận quyền sử dụng giọng trước khi tạo profile.')
      }
      const rights = source.rights === 'owned' || source.rights === 'licensed' ? source.rights : null
      if (!rights) return failure('Chọn nguồn giọng là của bạn hoặc đã được cấp phép.')
      const notes = typeof source.licenseNotes === 'string' ? source.licenseNotes.trim() : ''
      if (notes.length < 8) return failure('Ghi rõ nguồn và giấy phép của mẫu giọng.')
      const name = typeof source.name === 'string' ? source.name.trim() : ''
      if (name.length < 1 || name.length > 80) return failure('Tên voice profile cần từ 1 đến 80 ký tự.')
      const engine = source.engine
      if (engine !== 'openvoice_v2' && engine !== 'voicevox' && engine !== 'xtts_v2') {
        return failure('Engine không được hỗ trợ.')
      }
      if (engine === 'xtts_v2') return failure(XTTS_BLOCK_REASON, 'unsupported')
      const language = typeof source.language === 'string' && source.language.trim() ? source.language.trim() : 'ja'
      const now = new Date().toISOString()
      const id = `voc_${randomUUID()}`
      let speakerId: number | null = null
      let speakerName = ''
      let sampleRate = 22050
      const samplePaths: string[] = []
      if (engine === 'voicevox') {
        const speakers = await voicevox.speakers()
        if (!speakers.ok) return failure(speakers.message, 'unavailable')
        const requested = Number(source.speakerId)
        const match = speakers.speakers.flatMap((speaker) => speaker.styles.map((style) => ({ speaker: speaker.name, style }))).find((item) => item.style.id === requested)
        if (!match) return failure('Speaker không có trong danh sách VOICEVOX đang chạy.', 'validation')
        speakerId = match.style.id
        speakerName = `${match.speaker} / ${match.style.name}`
      } else {
        const paths = Array.isArray(source.samplePaths) ? source.samplePaths.filter((item): item is string => typeof item === 'string') : []
        if (paths.length === 0) return failure('OpenVoice cần ít nhất một mẫu giọng local.')
        for (const samplePath of paths) {
          if (!inside(root, samplePath) || !existsSync(samplePath)) return failure('Mẫu giọng phải nằm trong thư mục voices của ứng dụng.')
          const pcm = readPcm16(new Uint8Array(readFileSync(samplePath)))
          if (!pcm) return failure('Mẫu OpenVoice phải là WAV mono 16-bit. Hãy chuyển MP3 hoặc FLAC trước.')
          sampleRate = pcm.sampleRate
          samplePaths.push(samplePath)
        }
      }
      const probe = await engines[engine].probe()
      const status = probe.status === 'ready' ? 'ready' : 'saved'
      db.transaction(() => {
        db.run(
          `INSERT INTO voice_profiles (
            id, name, engine, model_version, language, sample_rate, embedding_path, license_notes, rights,
            permission_confirmed, status, speaker_id, speaker_name, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, ?, ?, ?, ?, ?)`,
          id,
          name,
          engine,
          probe.status === 'ready' ? probe.name : '',
          language,
          sampleRate,
          notes,
          rights,
          status,
          speakerId,
          speakerName,
          now,
          now,
        )
        const folder = join(root, id)
        mkdirSync(folder, { recursive: true })
        samplePaths.forEach((samplePath, index) => {
          const target = join(folder, `reference-${index + 1}.wav`)
          copyFileSync(samplePath, target)
          const bytes = readFileSync(target)
          const pcm = readPcm16(new Uint8Array(bytes))
          db.run(
            `INSERT INTO voice_profile_samples (id, profile_id, file_path, sha256, duration_ms, sample_rate, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            `vrf_${randomUUID()}`,
            id,
            target,
            createHash('sha256').update(bytes).digest('hex'),
            pcm ? Math.round((pcm.samples.length / pcm.sampleRate) * 1000) : null,
            pcm?.sampleRate ?? null,
            now,
          )
        })
      })
      logger.info('voice-studio', 'profile saved', { id, engine, status })
      const saved = db.get<ProfileRow>('SELECT * FROM voice_profiles WHERE id = ?', id)
      if (!saved) return failure('Không lưu được voice profile.', 'internal')
      return { ok: true, data: mapProfile(db, saved) }
    },
    approve(input) {
      if (typeof input !== 'string' || !input) return failure('Thiếu voice profile.')
      const row = db.get<ProfileRow>('SELECT * FROM voice_profiles WHERE id = ?', input)
      if (!row) return failure('Không tìm thấy voice profile.', 'not_found')
      if (row.permission_confirmed !== 1) return failure('Hồ sơ chưa xác nhận quyền sử dụng.')
      const samples = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM voice_profile_samples WHERE profile_id = ?', input)
      if (!samples || samples.count < 1) return failure('Chưa có mẫu giọng. Không duyệt hồ sơ trống.')
      if (row.locked === 1) return failure('Hồ sơ đã khóa.')
      const now = new Date().toISOString()
      db.run(`UPDATE voice_profiles SET approved = 1, updated_at = ? WHERE id = ?`, now, input)
      const saved = db.get<ProfileRow>('SELECT * FROM voice_profiles WHERE id = ?', input)
      if (!saved) return failure('Không duyệt được voice profile.', 'internal')
      logger.info('voice-studio', 'profile approved', { id: input })
      return { ok: true, data: mapProfile(db, saved) }
    },
    assignCharacter(input) {
      const source = record(input)
      if (!source || typeof source.characterId !== 'string' || typeof source.profileId !== 'string') {
        return failure('Thiếu nhân vật hoặc voice profile.')
      }
      const character = db.get('SELECT id FROM characters WHERE id = ?', source.characterId)
      const profile = db.get('SELECT id FROM voice_profiles WHERE id = ?', source.profileId)
      if (!character || !profile) return failure('Nhân vật hoặc voice profile không còn.', 'not_found')
      const now = new Date().toISOString()
      db.run(
        `INSERT INTO character_voices (character_id, profile_id, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(character_id) DO UPDATE SET profile_id = excluded.profile_id, updated_at = excluded.updated_at`,
        source.characterId,
        source.profileId,
        now,
      )
      logger.info('voice-studio', 'character voice assigned', { characterId: source.characterId, profileId: source.profileId })
      return { ok: true, data: { characterId: source.characterId, profileId: source.profileId } }
    },
    assignments() {
      return db.all<{ character_id: string; name: string; project_name: string; profile_id: string | null }>(
        `SELECT c.id AS character_id, c.name, p.name AS project_name, cv.profile_id
         FROM characters c
         JOIN projects p ON p.id = c.project_id
         LEFT JOIN character_voices cv ON cv.character_id = c.id
         ORDER BY p.name, c.name`,
      ).map((row) => ({
        characterId: row.character_id,
        characterName: row.name,
        projectName: row.project_name,
        profileId: row.profile_id,
      }))
    },
  }
}

function createSpeech(input: {
  db: AppDatabase
  logger: Logger
  root: string
  engines: Record<CloneEngineId, VoiceEngine>
  profiles: VoiceProfileManager
  readConfig: () => StudioConfig
  hardware: () => Promise<HardwareReport>
  publishVoice?: (info: { sceneId: string; wavPath: string; srtPath: string; assPath: string; narration: string }) => void
  isBusy: () => boolean
  setBusy: (value: boolean) => void
}): SpeechGenerationService {
  const runOne = async (segmentId: string): Promise<Result<NarrationSegmentRecord>> => {
    if (input.isBusy()) return failure('Đang có một model trong bộ nhớ. Hãy đợi đoạn hiện tại xong.', 'conflict')
    const row = input.db.get<SegmentRow>('SELECT * FROM narration_segments WHERE id = ?', segmentId)
    if (!row) return failure('Không tìm thấy đoạn narration.', 'not_found')
    if (row.approved === 1) return failure('Đoạn đã duyệt. Không tạo lại audio đã giữ.', 'conflict')
    const blocked = licenseBlock(input.db, row.profile_id)
    if (blocked) {
      input.db.run(
        `UPDATE narration_segments SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?`,
        blocked,
        new Date().toISOString(),
        segmentId,
      )
      return failure(blocked, 'unsupported')
    }
    const profile = input.profiles.get(row.profile_id)
    if (!profile.ok) return profile
    if (!profile.data.permissionConfirmed) return failure('Voice profile chưa được xác nhận quyền sử dụng.', 'unsupported')
    const engine = input.engines[profile.data.engine]
    const config = input.readConfig()
    const hardware = await input.hardware()
    const device = config.device === 'auto' ? hardware.selectedDevice : config.device
    if (device === 'cuda' && !hardware.cuda) return failure('Thiếu CUDA. Hãy chọn CPU fallback.', 'unavailable')
    const folder = join(input.root, 'segments', segmentId)
    mkdirSync(folder, { recursive: true })
    const outputPath = join(folder, 'speech.wav')
    input.setBusy(true)
    try {
      const generated = await engine.generate({
        text: row.text,
        emotion: row.emotion as NarrationStyle,
        speed: row.speed,
        pauseMs: row.pause_ms,
        pitch: row.pitch,
        referencePath: profile.data.referenceAudioPaths[0] ?? null,
        speakerId: profile.data.speakerId,
        outputPath,
        device: config.device,
        vramLimitMb: config.vramLimitMb,
        checkpoint: config.openVoiceCheckpoint,
      })
      const now = new Date().toISOString()
      if (!generated.ok) {
        input.db.run(
          `UPDATE narration_segments SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?`,
          generated.error.message,
          now,
          segmentId,
        )
        const code = generated.error.code === 'secret_unavailable' ? 'unavailable' : generated.error.code
        return failure(generated.error.message, code)
      }
      if (generated.data.embeddingPath) {
        input.db.run('UPDATE voice_profiles SET embedding_path = ?, updated_at = ? WHERE id = ?', generated.data.embeddingPath, now, profile.data.id)
      }
      const pcm = readPcm16(new Uint8Array(readFileSync(generated.data.wavPath)))
      const durationMs = pcm ? Math.round((pcm.samples.length / pcm.sampleRate) * 1000) : null
      input.db.run(
        `UPDATE narration_segments
         SET wav_path = ?, duration_ms = ?, metadata_json = ?, status = 'ready', error_message = NULL, updated_at = ?
         WHERE id = ?`,
        generated.data.wavPath,
        durationMs,
        JSON.stringify(generated.data.metadata),
        now,
        segmentId,
      )
      input.logger.info('voice-studio', 'segment ready', { id: segmentId, engine: profile.data.engine })
      const saved = input.db.get<SegmentRow>('SELECT * FROM narration_segments WHERE id = ?', segmentId)
      if (!saved) return failure('Không đọc lại được đoạn narration.', 'internal')
      return { ok: true, data: mapSegment(saved) }
    } finally {
      input.setBusy(false)
    }
  }

  return {
    async generate(sourceInput) {
      const source = record(sourceInput)
      if (!source || typeof source.profileId !== 'string') return failure('Thiếu voice profile.')
      const profile = input.profiles.get(source.profileId)
      if (!profile.ok) return profile
      if (!profile.data.permissionConfirmed) return failure('Profile chưa được xác nhận quyền sử dụng và chưa được duyệt để tạo giọng.')
      const text = typeof source.text === 'string' ? source.text : ''
      if (!text.trim()) return failure('Chưa có narration tiếng Nhật.')
      if (narrationTooLong(text)) return failure('Narration quá dài cho một lần tạo. Hãy chia theo cảnh hoặc chương.')
      const emotion = isNarrationStyle(source.emotion) ? source.emotion : 'anime'
      if (!emotionSupported(profile.data.engine, emotion)) {
        return failure(`${profile.data.engine} không hỗ trợ cảm xúc này. Ứng dụng không đổi pitch để giả lập.`)
      }
      const speed = Number(source.speed ?? 1)
      if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) return failure('Tốc độ phải từ 0.5 đến 2.')
      const pauseMs = Number(source.pauseMs ?? 0)
      if (!Number.isInteger(pauseMs) || pauseMs < 0 || pauseMs > 2000) return failure('Khoảng nghỉ phải từ 0 đến 2000 ms.')
      const pitch = source.pitch === null || source.pitch === undefined || source.pitch === '' ? null : Number(source.pitch)
      if (pitch !== null && (!Number.isFinite(pitch) || pitch < -0.15 || pitch > 0.15)) return failure('Pitch phải từ -0.15 đến 0.15.')
      if (pitch !== null && !engineCapabilities(profile.data.engine).pitch) {
        return failure('Engine này không hỗ trợ pitch. Không đổi pitch để giả cảm xúc.')
      }
      const parts = splitNarration(text)
      if (parts.length === 0) return failure('Narration không có nội dung.')
      const scene = typeof source.sceneId === 'string' && source.sceneId ? loadScene(input.db, source.sceneId) : null
      if (typeof source.sceneId === 'string' && source.sceneId && !scene) return failure('Không tìm thấy cảnh.', 'not_found')
      const now = new Date().toISOString()
      const ids: string[] = []
      input.db.transaction(() => {
        for (const part of parts) {
          const id = `seg_${randomUUID()}`
          ids.push(id)
          input.db.run(
            `INSERT INTO narration_segments (
              id, project_id, episode_id, chapter_id, scene_id, profile_id, text, emotion, speed, pause_ms, pitch,
              wav_path, duration_ms, metadata_json, status, error_message, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '{}', 'pending', NULL, ?, ?)`,
            id,
            scene?.project_id ?? null,
            scene?.episode_id ?? null,
            scene?.chapter_id ?? null,
            scene?.id ?? null,
            profile.data.id,
            part,
            emotion,
            speed,
            pauseMs,
            pitch,
            now,
            now,
          )
        }
      })
      const created: NarrationSegmentRecord[] = []
      for (const id of ids) {
        const result = await runOne(id)
        const row = input.db.get<SegmentRow>('SELECT * FROM narration_segments WHERE id = ?', id)
        if (row) created.push(mapSegment(row))
        if (!result.ok) return { ok: false, error: result.error }
      }
      if (scene) {
        const published = await publishScene(input, scene.id)
        if (!published.ok) return published
      }
      return { ok: true, data: created }
    },
    approve(segmentId: unknown) {
      if (typeof segmentId !== 'string') return failure('Thiếu đoạn narration.')
      const row = input.db.get<SegmentRow>('SELECT * FROM narration_segments WHERE id = ?', segmentId)
      if (!row || row.status !== 'ready') return failure('Chỉ duyệt đoạn đã có WAV.', 'conflict')
      input.db.run(`UPDATE narration_segments SET approved = 1, updated_at = ? WHERE id = ?`, new Date().toISOString(), segmentId)
      return { ok: true as const, data: mapSegment({ ...row, approved: 1 }) }
    },
    retry(segmentId) {
      if (typeof segmentId !== 'string') return Promise.resolve(failure('Thiếu đoạn narration.'))
      return runOne(segmentId)
    },
    concat(sceneId) {
      if (typeof sceneId !== 'string' || !sceneId) return Promise.resolve(failure('Thiếu cảnh cần ghép.'))
      return publishScene(input, sceneId)
    },
    quality(segmentId) {
      if (typeof segmentId !== 'string') return failure('Thiếu đoạn narration.')
      const row = input.db.get<SegmentRow>('SELECT * FROM narration_segments WHERE id = ?', segmentId)
      if (!row || !row.wav_path || !existsSync(row.wav_path)) return failure('Đoạn chưa có WAV.', 'not_found')
      const pcm = readPcm16(new Uint8Array(readFileSync(row.wav_path)))
      if (!pcm) return failure('WAV không phải mono 16-bit.')
      const findings = inspectSpeech(pcm, row.text)
      const siblings = input.db.all<{ wav_path: string | null }>(
        `SELECT wav_path FROM narration_segments WHERE profile_id = ? AND status = 'ready' ORDER BY created_at`,
        row.profile_id,
      )
      const levels = siblings.map((item) => rmsOf(item.wav_path))
      return { ok: true, data: [...findings, ...compareSegmentLevels(levels)] }
    },
  }
}

async function publishScene(
  input: {
    db: AppDatabase
    logger: Logger
    root: string
    publishVoice?: (info: { sceneId: string; wavPath: string; srtPath: string; assPath: string; narration: string }) => void
  },
  sceneId: string,
): Promise<Result<{ filePath: string; durationMs: number }>> {
  const rows = input.db.all<SegmentRow>(
    `SELECT * FROM narration_segments WHERE scene_id = ? AND status = 'ready' ORDER BY created_at`,
    sceneId,
  )
  if (rows.length === 0) return failure('Cảnh chưa có đoạn WAV hoàn tất.')
  const pieces: Int16Array[] = []
  let sampleRate = 0
  let cursor = 0
  const cues: SubtitleCue[] = []
  for (const row of rows) {
    if (!row.wav_path || !existsSync(row.wav_path)) return failure('Một đoạn WAV đã mất.')
    const pcm = readPcm16(new Uint8Array(readFileSync(row.wav_path)))
    if (!pcm) return failure('Đoạn WAV không phải mono 16-bit.')
    if (sampleRate === 0) sampleRate = pcm.sampleRate
    if (pcm.sampleRate !== sampleRate) return failure('Các đoạn không cùng sample rate nên chưa ghép.')
    pieces.push(pcm.samples)
    const duration = Math.max(1, Math.round((pcm.samples.length / pcm.sampleRate) * 1000))
    const local = buildSubtitles({ displayText: row.text, spokenText: row.text, phrases: [], wavDurationMs: duration })
    for (const cue of local) cues.push({ ...cue, startMs: cue.startMs + cursor, endMs: cue.endMs + cursor })
    cursor += duration
    if (row.pause_ms > 0) {
      pieces.push(new Int16Array(Math.round((sampleRate * row.pause_ms) / 1000)))
      cursor += row.pause_ms
    }
  }
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0)
  const merged = new Int16Array(total)
  let offset = 0
  for (const piece of pieces) {
    merged.set(piece, offset)
    offset += piece.length
  }
  const folder = join(input.root, 'joined', sceneId)
  mkdirSync(folder, { recursive: true })
  const filePath = join(folder, 'narration.wav')
  const srtPath = join(folder, 'subtitle_ja.srt')
  const assPath = join(folder, 'subtitle_ja.ass')
  writeFileSync(filePath, encodeWav(sampleRate, merged))
  writeFileSync(srtPath, cuesToSrt(cues), 'utf8')
  writeFileSync(assPath, cuesToAss(cues), 'utf8')
  const narration = rows.map((row) => row.text).join('')
  input.publishVoice?.({ sceneId, wavPath: filePath, srtPath, assPath, narration })
  input.logger.info('voice-studio', 'scene narration published', { sceneId, cues: cues.length })
  return { ok: true, data: { filePath, durationMs: Math.round((merged.length / sampleRate) * 1000) } }
}

function ensureNarrator(db: AppDatabase): void {
  const existing = db.get<{ id: string }>('SELECT id FROM voice_profiles WHERE id = ?', 'voc_jp_f_narrator_001')
  if (existing) return
  const now = new Date().toISOString()
  db.run(
    `INSERT INTO voice_profiles (
      id, name, engine, model_version, language, sample_rate, embedding_path, license_notes, rights,
      permission_confirmed, status, speaker_id, speaker_name, created_at, updated_at,
      gender, base_tts_model, profile_version, approved, locked
    ) VALUES (?, 'JP-F-NARRATOR-001', 'openvoice_v2', '', 'ja-JP', 22050, NULL, ?, 'licensed', 0, 'saved', NULL, 'JP-F-NARRATOR-001', ?, ?, 'female', 'melo-ja', 1, 0, 0)`,
    'voc_jp_f_narrator_001',
    'Mẫu nữ tiếng Nhật chưa có. Profile này chưa được duyệt và chưa được phép clone.',
    now,
    now,
  )
}

function licenseBlock(db: AppDatabase, profileId: string): string | null {
  const license = db.get<{ voice_cloning_allowed: number; permission_verified: number; expiration_date: string | null; status: string }>(
    `SELECT voice_cloning_allowed, permission_verified, expiration_date, status
     FROM voice_licenses WHERE profile_id = ? ORDER BY updated_at DESC LIMIT 1`,
    profileId,
  )
  if (!license) return null
  if (license.status === 'revoked') return 'Giấy phép đã bị thu hồi.'
  if (license.permission_verified !== 1 || license.voice_cloning_allowed !== 1) return 'Giấy phép chưa cho phép clone giọng.'
  const today = new Date().toISOString().slice(0, 10)
  if (license.expiration_date && license.expiration_date < today) return 'Giấy phép đã hết hạn.'
  return null
}

async function prepare(preprocessor: AudioPreprocessor, input: unknown) {
  const source = record(input)
  if (!source || typeof source.filePath !== 'string' || typeof source.action !== 'string') {
    return failure('Thiếu file hoặc thao tác xử lý.')
  }
  if (source.action === 'denoise') return preprocessor.denoise(source.filePath)
  if (source.action === 'silence') return preprocessor.removeSilence(source.filePath)
  if (source.action === 'normalize') return preprocessor.normalize(source.filePath)
  if (source.action === 'trim') return preprocessor.trim(source.filePath, Number(source.startMs), Number(source.endMs))
  if (source.action === 'transcode') return preprocessor.transcode(source.filePath)
  return failure('Thao tác audio không được hỗ trợ.')
}

function previewFile(dataDir: string, input: unknown): Result<{ base64: string; peaks: number[]; durationMs: number }> {
  const source = record(input)
  if (!source || typeof source.filePath !== 'string') return failure('Thiếu file audio.')
  if (!inside(dataDir, source.filePath) || !existsSync(source.filePath)) return failure('File audio không nằm trong thư mục dữ liệu.')
  const bytes = readFileSync(source.filePath)
  if (bytes.byteLength > MAX_SAMPLE_BYTES) return failure('File quá lớn để phát trong ứng dụng.')
  const pcm = readPcm16(new Uint8Array(bytes))
  if (!pcm) return failure('File phát phải là WAV mono 16-bit.')
  return {
    ok: true,
    data: {
      base64: bytes.toString('base64'),
      peaks: waveformPeaks(pcm.samples),
      durationMs: Math.round((pcm.samples.length / pcm.sampleRate) * 1000),
    },
  }
}

async function probeHardware(run: CommandRunner, config: StudioConfig): Promise<HardwareReport> {
  const result = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'])
  if (!result.ok) {
    return {
      cuda: false,
      gpuName: '',
      vramMb: null,
      selectedDevice: 'cpu',
      vramLimitMb: config.vramLimitMb,
      detail: config.device === 'cuda' ? 'Thiếu CUDA. CPU fallback đang được dùng.' : 'Không thấy NVIDIA GPU. Sẽ chạy CPU.',
    }
  }
  const [name, memory] = result.output.split(',').map((item) => item.trim())
  const vramMb = Number(memory)
  const cuda = Boolean(name)
  const selectedDevice = config.device === 'cpu' || !cuda ? 'cpu' : 'cuda'
  return {
    cuda,
    gpuName: name || '',
    vramMb: Number.isFinite(vramMb) ? vramMb : null,
    selectedDevice,
    vramLimitMb: config.vramLimitMb,
    detail: cuda
      ? `${name}, VRAM ${Number.isFinite(vramMb) ? vramMb : '?'} MB. Giới hạn dùng ${config.vramLimitMb} MB. Chỉ một model được nạp mỗi lần.`
      : 'Không đọc được GPU.',
  }
}

async function probeOpenVoice(
  settings: SettingsService,
  run: CommandRunner,
  scriptPath: string,
  config: StudioConfig,
): Promise<EngineProbe> {
  const base = {
    id: 'openvoice_v2' as const,
    name: 'OpenVoice V2',
    capabilities: engineCapabilities('openvoice_v2'),
  }
  if (!existsSync(scriptPath)) {
    return { ...base, status: 'unavailable', device: 'none', detail: 'Thiếu script local của OpenVoice V2.' }
  }
  if (!config.openVoiceCheckpoint) {
    return { ...base, status: 'unavailable', device: 'none', detail: 'Chưa chọn thư mục checkpoint OpenVoice V2. Ứng dụng không tự tải model.' }
  }
  const python = settings.get().pythonPath || 'python'
  const checked = await run(python, ['-c', 'import importlib.util, json; print(json.dumps({"openvoice": bool(importlib.util.find_spec("openvoice")), "melo": bool(importlib.util.find_spec("melo"))}))'])
  if (!checked.ok) {
    return { ...base, status: 'unavailable', device: 'cpu', detail: checked.output || 'Python không chạy được.' }
  }
  try {
    const parsed = JSON.parse(checked.output) as { openvoice?: boolean; melo?: boolean }
    if (!parsed.openvoice || !parsed.melo) {
      return { ...base, status: 'unavailable', device: 'cpu', detail: 'Python chưa có openvoice và melo. Không tạo WAV giả.' }
    }
  } catch {
    return { ...base, status: 'unavailable', device: 'cpu', detail: 'Python không trả được trạng thái OpenVoice.' }
  }
  return { ...base, status: 'ready', device: 'cpu', detail: 'OpenVoice V2 có trong Python local. Audio mẫu không được gửi đi.' }
}

async function probeVoicevox(client: VoicevoxClient): Promise<EngineProbe> {
  const base = {
    id: 'voicevox' as const,
    name: 'VOICEVOX',
    capabilities: engineCapabilities('voicevox'),
  }
  const result = await client.version()
  if (!result.ok) return { ...base, status: 'unavailable', device: 'none', detail: result.message }
  return { ...base, status: 'ready', device: 'cpu', detail: `VOICEVOX ${result.version} là TTS fallback, không clone giọng mẫu.` }
}

function guardEmotion(engine: CloneEngineId, input: EngineRequest): Result<true> {
  if (emotionSupported(engine, input.emotion)) return { ok: true, data: true }
  return failure(`${engine} không hỗ trợ cảm xúc ${input.emotion}. Ứng dụng không đổi pitch để giả lập.`, 'unsupported')
}

function inspectWav(filePath: string): Result<AudioInspection> {
  if (!existsSync(filePath)) return failure('Không thấy file audio.', 'not_found')
  const bytes = readFileSync(filePath)
  const pcm = readPcm16(new Uint8Array(bytes))
  if (!pcm) return failure('WAV cần mono 16-bit. MP3 và FLAC phải được chuyển bằng FFmpeg trước.')
  return {
    ok: true,
    data: {
      filePath,
      durationMs: Math.round((pcm.samples.length / pcm.sampleRate) * 1000),
      sampleRate: pcm.sampleRate,
      peaks: waveformPeaks(pcm.samples),
      base64: bytes.byteLength <= 2_000_000 ? bytes.toString('base64') : '',
    },
  }
}

function readConfig(filePath: string): StudioConfig {
  if (!existsSync(filePath)) return { ...DEFAULT_STUDIO_CONFIG }
  try {
    const value = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StudioConfig>
    const device = value.device === 'cpu' || value.device === 'cuda' || value.device === 'auto' ? value.device : 'auto'
    const limit = Number(value.vramLimitMb)
    return {
      openVoiceCheckpoint: typeof value.openVoiceCheckpoint === 'string' ? value.openVoiceCheckpoint : '',
      vramLimitMb: Number.isFinite(limit) && limit >= 1024 && limit <= 16384 ? Math.round(limit) : DEFAULT_STUDIO_CONFIG.vramLimitMb,
      device,
      defaultNarratorId:
        typeof value.defaultNarratorId === 'string' ? value.defaultNarratorId.trim() : DEFAULT_STUDIO_CONFIG.defaultNarratorId,
      voicevoxNarrator: parseVoicevoxNarrator(value.voicevoxNarrator),
    }
  } catch {
    return { ...DEFAULT_STUDIO_CONFIG }
  }
}

function mapProfile(db: AppDatabase, row: ProfileRow): VoiceProfileRecord {
  const samples = db.all<SampleRow>('SELECT * FROM voice_profile_samples WHERE profile_id = ? ORDER BY created_at', row.id).map(mapSample)
  return {
    id: row.id,
    name: row.name,
    engine: row.engine as CloneEngineId,
    modelVersion: row.model_version,
    language: row.language,
    sampleRate: row.sample_rate,
    embeddingPath: row.embedding_path,
    referenceAudioPaths: samples.map((sample) => sample.filePath),
    referenceAudioHashes: samples.map((sample) => sample.sha256),
    licenseNotes: row.license_notes,
    rights: row.rights === 'licensed' ? 'licensed' : 'owned',
    permissionConfirmed: row.permission_confirmed === 1,
    status: row.status === 'ready' ? 'ready' : 'saved',
    speakerId: row.speaker_id,
    speakerName: row.speaker_name,
    gender: row.gender ?? '',
    baseTtsModel: row.base_tts_model ?? '',
    profileVersion: row.profile_version ?? 1,
    approved: row.approved === 1,
    locked: row.locked === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    samples,
  }
}

function mapSample(row: SampleRow): VoiceSampleRecord {
  return {
    id: row.id,
    profileId: row.profile_id,
    filePath: row.file_path,
    sha256: row.sha256,
    durationMs: row.duration_ms,
    sampleRate: row.sample_rate,
    createdAt: row.created_at,
  }
}

function mapSegment(row: SegmentRow): NarrationSegmentRecord {
  let metadata: GenerationMetadata = {
    engine: 'voicevox',
    modelVersion: '',
    device: 'none',
    cloned: false,
    emotionApplied: false,
    speedApplied: false,
    pitchApplied: false,
    note: '',
  }
  try {
    const parsed = JSON.parse(row.metadata_json) as GenerationMetadata
    if (parsed && typeof parsed === 'object') metadata = { ...metadata, ...parsed }
  } catch {
    metadata.note = ''
  }
  return {
    id: row.id,
    projectId: row.project_id,
    episodeId: row.episode_id,
    chapterId: row.chapter_id,
    sceneId: row.scene_id,
    profileId: row.profile_id,
    text: row.text,
    emotion: isNarrationStyle(row.emotion) ? row.emotion : 'anime',
    speed: row.speed,
    pauseMs: row.pause_ms,
    pitch: row.pitch,
    wavPath: row.wav_path,
    durationMs: row.duration_ms,
    metadata,
    status: row.status === 'ready' || row.status === 'failed' ? row.status : 'pending',
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function loadCharacters(db: AppDatabase) {
  return db.all<{ id: string; name: string; project_name: string }>(
    `SELECT c.id, c.name, p.name AS project_name
     FROM characters c JOIN projects p ON p.id = c.project_id
     ORDER BY p.name, c.name`,
  )
}

function loadScenes(db: AppDatabase) {
  return db.all<{ id: string; title: string; number: number; episode_number: number | null; chapter_number: number | null; narration: string | null }>(
    `SELECT s.id, s.title, s.number, e.number AS episode_number, c.number AS chapter_number, p.narration
     FROM scenes s
     LEFT JOIN episodes e ON e.id = s.episode_id
     LEFT JOIN scene_plans p ON p.scene_id = s.id
     LEFT JOIN chapters c ON c.id = p.chapter_id
     ORDER BY e.number, c.number, s.number`,
  )
}

function loadScene(db: AppDatabase, sceneId: string) {
  return db.get<{ id: string; project_id: string; episode_id: string | null; chapter_id: string | null }>(
    `SELECT s.id, s.project_id, s.episode_id, p.chapter_id
     FROM scenes s LEFT JOIN scene_plans p ON p.scene_id = s.id
     WHERE s.id = ?`,
    sceneId,
  )
}

function loadSegments(db: AppDatabase): NarrationSegmentRecord[] {
  return db.all<SegmentRow>('SELECT * FROM narration_segments ORDER BY created_at DESC LIMIT 40').map(mapSegment)
}

function rmsOf(filePath: string | null): number {
  if (!filePath || !existsSync(filePath)) return 0
  const pcm = readPcm16(new Uint8Array(readFileSync(filePath)))
  if (!pcm || pcm.samples.length === 0) return 0
  let sum = 0
  for (const sample of pcm.samples) sum += sample * sample
  return Math.sqrt(sum / pcm.samples.length)
}


function inside(root: string, target: string): boolean {
  if (!isAbsolute(target)) return false
  const relativePath = relative(resolve(root), resolve(target))
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
}

function decodeBase64(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  try {
    const bytes = Buffer.from(value, 'base64')
    if (bytes.byteLength === 0) return null
    return new Uint8Array(bytes)
  } catch {
    return null
  }
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function failure(message: string, code: 'validation' | 'not_found' | 'conflict' | 'unavailable' | 'unsupported' | 'internal' = 'validation'): Result<never> {
  return { ok: false, error: { code, message } }
}

function spawnCommand(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, { shell: false, windowsHide: true })
    let output = ''
    const timer = setTimeout(() => {
      child.kill()
      resolveRun({ ok: false, output: 'Lệnh kiểm tra quá thời gian.' })
    }, 8000)
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ ok: false, output: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ ok: code === 0, output: output.trim() })
    })
  })
}

function pythonCommand(python: string, script: string, payload: unknown): Promise<CommandResult> {
  return new Promise((resolveRun) => {
    const child = spawn(python, [script], { shell: false, windowsHide: true })
    let output = ''
    const timer = setTimeout(() => {
      child.kill()
      resolveRun({ ok: false, output: 'OpenVoice quá thời gian.' })
    }, 180000)
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ ok: false, output: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const lines = output.trim().split(/\r?\n/).filter(Boolean)
      resolveRun({ ok: code === 0, output: lines.at(-1) || output.trim() })
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

interface ProfileRow {
  id: string
  name: string
  engine: string
  model_version: string
  language: string
  sample_rate: number
  embedding_path: string | null
  license_notes: string
  rights: string
  permission_confirmed: number
  status: string
  speaker_id: number | null
  speaker_name: string
  gender?: string
  base_tts_model?: string
  profile_version?: number
  approved?: number
  locked?: number
  created_at: string
  updated_at: string
}

interface SampleRow {
  id: string
  profile_id: string
  file_path: string
  sha256: string
  duration_ms: number | null
  sample_rate: number | null
  created_at: string
}

interface SegmentRow {
  id: string
  project_id: string | null
  episode_id: string | null
  chapter_id: string | null
  scene_id: string | null
  profile_id: string
  text: string
  emotion: string
  speed: number
  pause_ms: number
  pitch: number | null
  wav_path: string | null
  duration_ms: number | null
  metadata_json: string
  status: string
  error_message: string | null
  approved: number
  created_at: string
  updated_at: string
}
