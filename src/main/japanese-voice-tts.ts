import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Result } from '../shared/types'
import {
  alignJapanesePromptToDuration,
  decodeJapaneseTxt,
  emptyMasterVoice,
  expectedSpeechSecondsForChunk,
  japaneseTtsFileName,
  maxSpeechSecondsForChunk,
  mergeShortSentenceChunks,
  modeInferenceParams,
  normalizeJapaneseScriptChars,
  normalizePromptLang,
  chunkCharBudget,
  prepareJapaneseNarration,
  previewJapaneseExcerpt,
  scriptHasLanguage,
  voiceLanguageInfo,
  voiceModelById,
  auxForSimilarity,
  normalizeTtsSettings,
  samplingForStability,
  type TtsVoiceSettings,
  type JapaneseVoiceModel,
  type JapaneseGenerateProgress,
  type JapaneseTtsPurpose,
  type JapaneseMasterVoice,
  type JapanesePromptLang,
  type JapaneseSavedVoice,
  type JapaneseVoiceCloneResult,
  type JapaneseVoiceEngineStatus,
  type JapaneseVoiceJob,
  type JapaneseVoiceMode,
  type VoiceTuning,
  VOICE_LANGUAGES,
  type VoiceLearnProgress,
  type VoiceLearnReport,
} from '../shared/japanese-voice-tts'
import {
  buildFinalLearnChecks,
  buildVoiceLearnReport,
  compareVoiceMatch,
  deepLearnScanPlan,
  estimateLearnPlan,
  formatLearnEta,
  formatVoiceLearnScore,
  learnProgressPercent,
  pickVoiceLearnClips,
  proposeVoiceLearnSeeks,
  scoreVoiceLearnWindow,
  VOICE_LEARN_MATCH_TARGET,
  VOICE_LEARN_MAX_WALL_MS,
  VOICE_LEARN_PRINCIPLE_TARGET,
  type VoiceLearnCandidate,
  type VoiceLearnVerifyCheck,
} from '../shared/voice-learn-agent'
import { APP_NAME } from '../shared/types'
import { bundledGptSovitsPython, bundledGptSovitsRepo } from './bundled-runtime'
import { createGptSovitsClient, type GptSovitsClient } from './gpt-sovits-client'
import type { Logger } from './logger'
import { copyOrConvertAudio, mergeNarrationWavs, trimWavSilence } from './narration-audio'
import type { FfmpegRunner } from './scene-library'
import type { SettingsService } from './settings'
import type { AskSavePath } from './production'
import { wavDurationMs } from '../shared/subtitles'
import { analyzeProsody, typicalSentencePauseMs, type ProsodyProfile } from '../shared/voice-prosody'
import { encodeWav } from '../shared/wav-encode'
import { applyVoiceColor, applyVoiceEffects, normalizeVoiceEffects, voiceColorById } from '../shared/voice-color'
import { readPcm16 } from '../shared/voice-studio'
import {
  referenceCandidates,
  shouldAdoptTrainedVoice,
  voiceTrainObjective,
  voiceTrainPlan,
  voiceTrainSources,
  type VoiceFinetune,
  type VoiceTrainResult,
} from '../shared/voice-train'
import { ensureDiscriminator, ensureTrainingPackages, runFinetuneScript } from './voice-finetune'

const MASTER_ID = 'master' as const
const DEFAULT_URL = 'http://127.0.0.1:9880'
/** Short clone still fine under ~40MB; learn agent accepts long narration takes. */
const MAX_SAMPLE_BYTES = 40 * 1024 * 1024
const MAX_LEARN_SAMPLE_BYTES = 512 * 1024 * 1024
const REF_MIN_SECONDS = 3
/** Bump when the match metric changes — scores from older runs are not comparable. */
const LEARN_METRIC = 2
/** Supporting clips whose median pitch is further than this from the main clip belong to another voice register. */
const AUX_MAX_PITCH_GAP_ST = 2.5
/** Extra sampling seeds tried per learn pass to find the take whose intonation matches the reference best. */
const TUNE_SEEDS = [1, 2, 3, 4, 5] as const
/**
 * One sentence per HTTP call (long sentences are still capped by chars). Packing 4 sentences into one
 * call made the engine read them in one breath: no stop between sentences and a flatter melody.
 */
const GENERATE_PACK_CHARS = 180
const GENERATE_PACK_SENTENCES = 1
/** Story narration — a breath, not a dialogue beat. */
const GENERATE_MERGE_PAUSE_MS = 60
/** Pause after a chunk that ends a sentence when the voice has no measured pause of its own. */
const GENERATE_DEFAULT_SENTENCE_PAUSE_MS = 260
const GENERATE_MIN_SENTENCE_PAUSE_MS = 140
const GENERATE_MAX_SENTENCE_PAUSE_MS = 650
const MAX_SCRIPT_BYTES = 12 * 1024 * 1024
/** 8s captures a full Japanese pitch phrase without hitting the 10s engine cap. */
const REF_TARGET_SECONDS = 8
const REF_FILTER =
  'highpass=f=60,lowpass=f=16000,silenceremove=start_periods=1:start_duration=0.04:start_threshold=-45dB:detection=rms,areverse,silenceremove=start_periods=1:start_duration=0.06:start_threshold=-45dB:detection=rms,areverse'

type LibraryIndex = {
  nextNumber: number
  selectedId: string | null
  voices: JapaneseSavedVoice[]
}

type VoiceMetaFile = JapaneseSavedVoice & {
  refText: string
  sourceTranscript: string
  sourceFilePath?: string | null
  learnMatchScore?: number | null
  learnVerified?: boolean | null
}

export type AskOpenPath = (input: {
  title: string
  filters: Array<{ name: string; extensions: string[] }>
}) => Promise<string | null>

export interface JapaneseVoiceLearnResult extends JapaneseVoiceCloneResult {
  learnReport: VoiceLearnReport
}

export interface JapaneseVoiceTtsService {
  status(): Promise<Result<JapaneseVoiceEngineStatus>>
  pickSample(): Promise<Result<{ filePath: string; fileName: string; sizeBytes: number }>>
  transcribeSample(input: unknown): Promise<
    Result<{ text: string; language: JapanesePromptLang; durationSec: number; languageWarning?: string | null }>
  >
  clone(input: unknown): Promise<Result<JapaneseVoiceCloneResult>>
  /** AI agent: scan long audio, score by narration principles, lock best ref + aux clips. */
  learnVoice(
    input: unknown,
    onProgress?: (progress: VoiceLearnProgress) => void,
  ): Promise<Result<JapaneseVoiceLearnResult>>
  /** Fine-tune GPT-SoVITS on the voice's own recordings; kept only when it beats what the voice uses now. */
  trainVoice(
    input: unknown,
    onProgress?: (progress: VoiceLearnProgress) => void,
  ): Promise<Result<VoiceTrainResult>>
  selectVoice(input: unknown): Promise<Result<JapaneseVoiceEngineStatus>>
  renameVoice(input: unknown): Promise<Result<JapaneseVoiceEngineStatus>>
  deleteVoice(input: unknown): Promise<Result<JapaneseVoiceEngineStatus>>
  preview(input?: unknown): Promise<Result<{ base64: string; durationMs: number; filePath: string; text: string }>>
  playReference(input?: unknown): Promise<Result<{ base64: string; filePath: string; voiceId: string | null }>>
  generate(
    input: unknown,
    onProgress?: (progress: JapaneseGenerateProgress) => void,
  ): Promise<Result<JapaneseVoiceJob>>
  importScript(): Promise<Result<{ text: string; fileName: string; encoding: string }>>
  download(input: unknown): Promise<Result<{ filePath: string }>>
  startEngine(): Promise<Result<JapaneseVoiceEngineStatus>>
}

export type JapaneseVoiceTranscribeFn = (
  filePath: string,
  language?: JapanesePromptLang,
) => Promise<
  Result<{
    text: string
    language: JapanesePromptLang
    durationSec: number
    /** Whisper language detection (independent of the forced language). */
    detectedLanguage?: string
    detectedProbability?: number
  }>
>

export function createJapaneseVoiceTtsService(options: {
  dataDir: string
  logger: Logger
  settings: SettingsService
  ffmpeg: FfmpegRunner
  client?: GptSovitsClient
  /** Test/override hook — production uses local Whisper via transcribe_ref.py. */
  transcribeRef?: JapaneseVoiceTranscribeFn
  askSavePath?: AskSavePath
  askOpenPath?: AskOpenPath
  now?: () => Date
}): JapaneseVoiceTtsService {
  const root = join(options.dataDir, 'japanese-voice')
  const masterDir = join(root, 'master')
  const libraryDir = join(root, 'library')
  const outputDir = join(root, 'output')
  const workDir = join(root, 'work')
  const jobsDir = join(root, 'jobs')
  const repoDir = resolveGptSovitsRepoDir(options.dataDir)
  const client = options.client ?? createGptSovitsClient()
  const now = options.now ?? (() => new Date())
  const askOpenPath: AskOpenPath =
    options.askOpenPath ??
    (async (dialogOptions) => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showOpenDialog(parent ?? undefined, {
        title: dialogOptions.title,
        properties: ['openFile'],
        filters: dialogOptions.filters,
      })
      if (result.canceled || !result.filePaths[0]) return null
      return result.filePaths[0]
    })
  mkdirSync(masterDir, { recursive: true })
  mkdirSync(libraryDir, { recursive: true })
  mkdirSync(outputDir, { recursive: true })
  mkdirSync(workDir, { recursive: true })
  mkdirSync(jobsDir, { recursive: true })

  const masterPath = () => join(masterDir, 'master.json')
  const refAudioPath = () => join(masterDir, 'ref.wav')
  const refTextPath = () => join(masterDir, 'ref.txt')
  const libraryIndexPath = () => join(libraryDir, 'index.json')
  const voiceDir = (id: string) => join(libraryDir, id)

  const emptyIndex = (): LibraryIndex => ({ nextNumber: 1, selectedId: null, voices: [] })

  const readLibraryIndex = (): LibraryIndex => {
    if (!existsSync(libraryIndexPath())) return emptyIndex()
    try {
      const parsed = JSON.parse(readFileSync(libraryIndexPath(), 'utf8')) as Partial<LibraryIndex>
      return {
        nextNumber: typeof parsed.nextNumber === 'number' && parsed.nextNumber > 0 ? parsed.nextNumber : 1,
        selectedId: typeof parsed.selectedId === 'string' ? parsed.selectedId : null,
        voices: Array.isArray(parsed.voices) ? (parsed.voices as JapaneseSavedVoice[]) : [],
      }
    } catch {
      return emptyIndex()
    }
  }

  const writeLibraryIndex = (index: LibraryIndex) => {
    writeFileSync(libraryIndexPath(), JSON.stringify(index, null, 2), 'utf8')
  }

  /** A trained model counts only while its weight and reference files are still in the voice folder. */
  const usableFinetune = (id: string, raw: unknown): VoiceFinetune | null => {
    const value = record(raw)
    if (!value) return null
    const files = [value.gptFile, value.sovitsFile, value.refFile]
    if (!files.every((file) => typeof file === 'string' && file && existsSync(join(voiceDir(id), file)))) return null
    if (typeof value.refText !== 'string' || !value.refText.trim()) return null
    return value as unknown as VoiceFinetune
  }

  const listVoicesFromDisk = (): JapaneseSavedVoice[] => {
    const index = readLibraryIndex()
    const byId = new Map(index.voices.map((voice) => [voice.id, voice]))
    const ids = new Set<string>(index.voices.map((voice) => voice.id))
    // Recover slots if index.json drifted but folders still exist.
    if (existsSync(libraryDir)) {
      for (const name of readdirSync(libraryDir)) {
        if (!/^voice_\d+$/i.test(name)) continue
        if (existsSync(join(libraryDir, name, 'meta.json')) && existsSync(join(libraryDir, name, 'ref.wav'))) {
          ids.add(name)
        }
      }
    }
    const voices: JapaneseSavedVoice[] = []
    for (const id of ids) {
      const entry = byId.get(id)
      const dir = voiceDir(id)
      const ref = join(dir, 'ref.wav')
      const metaPath = join(dir, 'meta.json')
      if (!existsSync(ref) || !existsSync(metaPath)) continue
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<VoiceMetaFile>
        const number =
          typeof meta.number === 'number'
            ? meta.number
            : (entry?.number ?? (Number(id.replace(/\D/g, '')) || voices.length + 1))
        voices.push({
          id,
          number,
          name:
            typeof meta.name === 'string' && meta.name.trim()
              ? meta.name.trim()
              : entry?.name || `Giọng #${number}`,
          sourceFileName:
            typeof meta.sourceFileName === 'string'
              ? meta.sourceFileName
              : entry?.sourceFileName ?? null,
          sourceFilePath:
            typeof meta.sourceFilePath === 'string' && meta.sourceFilePath.trim()
              ? meta.sourceFilePath.trim()
              : entry?.sourceFilePath ?? null,
          learnMatchScore:
            typeof meta.learnMatchScore === 'number'
              ? meta.learnMatchScore
              : entry?.learnMatchScore ?? null,
          learnVerified:
            typeof meta.learnVerified === 'boolean' ? meta.learnVerified : entry?.learnVerified ?? null,
          refDurationSec:
            typeof meta.refDurationSec === 'number' ? meta.refDurationSec : entry?.refDurationSec ?? null,
          refText: typeof meta.refText === 'string' ? meta.refText : entry?.refText || '',
          sourceTranscript:
            typeof meta.sourceTranscript === 'string'
              ? meta.sourceTranscript
              : entry?.sourceTranscript || '',
          promptLang: normalizePromptLang(meta.promptLang ?? entry?.promptLang),
          // Voices saved before multi-language support always spoke Japanese (text_lang was fixed to ja).
          language: normalizePromptLang(meta.language ?? entry?.language),
          tuning: (meta.tuning ?? entry?.tuning ?? null) as VoiceTuning | null,
          finetune: usableFinetune(id, meta.finetune),
          createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : entry?.createdAt || now().toISOString(),
          updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : entry?.updatedAt || now().toISOString(),
          hasPreview: existsSync(join(dir, 'preview.wav')),
        })
      } catch {
        // skip corrupt slots
      }
    }
    const sorted = voices.sort((a, b) => a.number - b.number)
    // Keep index.json aligned with recovered folders.
    if (sorted.length !== index.voices.length || sorted.some((voice, i) => voice.id !== index.voices[i]?.id)) {
      writeLibraryIndex({
        nextNumber: Math.max(index.nextNumber, ...sorted.map((voice) => voice.number + 1), 1),
        selectedId: index.selectedId && sorted.some((voice) => voice.id === index.selectedId)
          ? index.selectedId
          : sorted[sorted.length - 1]?.id ?? null,
        voices: sorted,
      })
    }
    return sorted
  }

  const writeMaster = (master: JapaneseMasterVoice) => {
    writeFileSync(masterPath(), JSON.stringify(master, null, 2), 'utf8')
    writeFileSync(refTextPath(), master.refText || '', 'utf8')
  }

  const syncMasterFromVoice = (voiceId: string): Result<JapaneseMasterVoice> => {
    const dir = voiceDir(voiceId)
    const ref = join(dir, 'ref.wav')
    const metaPath = join(dir, 'meta.json')
    if (!existsSync(ref) || !existsSync(metaPath)) {
      return failure('Không tìm thấy giọng đã lưu.', 'not_found')
    }
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as VoiceMetaFile
    mkdirSync(masterDir, { recursive: true })
    const targetRef = refAudioPath()
    if (existsSync(targetRef)) rmSync(targetRef, { force: true })
    copyFileSync(ref, targetRef)
    const previewSrc = join(dir, 'preview.wav')
    const previewDst = join(masterDir, 'preview.wav')
    if (existsSync(previewSrc)) {
      copyFileSync(previewSrc, previewDst)
    } else if (existsSync(previewDst)) {
      rmSync(previewDst, { force: true })
    }
    const stamp = now().toISOString()
    const master: JapaneseMasterVoice = {
      id: MASTER_ID,
      status: 'ready',
      refAudioPath: targetRef,
      refText: meta.refText,
      sourceTranscript: meta.sourceTranscript || meta.refText,
      promptLang: normalizePromptLang(meta.promptLang),
      language: normalizePromptLang(meta.language),
      sourceFileName: meta.sourceFileName,
      refDurationSec: meta.refDurationSec,
      previewPath: existsSync(previewDst) ? previewDst : null,
      createdAt: meta.createdAt || stamp,
      updatedAt: stamp,
      selectedVoiceId: voiceId,
    }
    writeMaster(master)
    copyFileSync(targetRef, join(masterDir, 'ref_locked.wav'))
    writeFileSync(join(masterDir, 'ref_locked.txt'), meta.refText, 'utf8')
    writeFileSync(
      join(masterDir, 'lock.json'),
      JSON.stringify(
        {
          voiceId,
          voiceNumber: meta.number,
          sourceFileName: meta.sourceFileName,
          refDurationSec: meta.refDurationSec,
          lockedAt: stamp,
          refAudioPath: targetRef,
        },
        null,
        2,
      ),
      'utf8',
    )
    const index = readLibraryIndex()
    index.selectedId = voiceId
    index.voices = listVoicesFromDisk()
    writeLibraryIndex(index)
    return { ok: true, data: master }
  }

  const migrateLegacyMaster = () => {
    const index = readLibraryIndex()
    if (index.voices.length > 0) return
    if (!existsSync(masterPath()) || !existsSync(refAudioPath())) return
    try {
      const parsed = JSON.parse(readFileSync(masterPath(), 'utf8')) as Partial<JapaneseMasterVoice>
      const refText = typeof parsed.refText === 'string' ? parsed.refText.trim() : ''
      if (!refText) return
      const stamp = now().toISOString()
      const id = 'voice_001'
      const dir = voiceDir(id)
      mkdirSync(dir, { recursive: true })
      copyFileSync(refAudioPath(), join(dir, 'ref.wav'))
      writeFileSync(join(dir, 'ref.txt'), refText, 'utf8')
      if (typeof parsed.previewPath === 'string' && existsSync(parsed.previewPath)) {
        copyFileSync(parsed.previewPath, join(dir, 'preview.wav'))
      } else if (existsSync(join(masterDir, 'preview.wav'))) {
        copyFileSync(join(masterDir, 'preview.wav'), join(dir, 'preview.wav'))
      }
      const voice: VoiceMetaFile = {
        id,
        number: 1,
        name: 'Giọng #1',
        sourceFileName: typeof parsed.sourceFileName === 'string' ? parsed.sourceFileName : null,
        refDurationSec: typeof parsed.refDurationSec === 'number' ? parsed.refDurationSec : null,
        refText,
        sourceTranscript:
          typeof parsed.sourceTranscript === 'string' && parsed.sourceTranscript.trim()
            ? parsed.sourceTranscript
            : refText,
        promptLang: normalizePromptLang(parsed.promptLang),
        language: normalizePromptLang(parsed.language),
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : stamp,
        updatedAt: stamp,
        hasPreview: existsSync(join(dir, 'preview.wav')),
      }
      writeFileSync(join(dir, 'meta.json'), JSON.stringify(voice, null, 2), 'utf8')
      writeLibraryIndex({ nextNumber: 2, selectedId: id, voices: [voice] })
      writeMaster({
        id: MASTER_ID,
        status: 'ready',
        refAudioPath: refAudioPath(),
        refText,
        sourceTranscript: voice.sourceTranscript,
        promptLang: voice.promptLang,
        language: voice.language,
        sourceFileName: voice.sourceFileName,
        refDurationSec: voice.refDurationSec,
        previewPath: existsSync(join(masterDir, 'preview.wav')) ? join(masterDir, 'preview.wav') : null,
        createdAt: voice.createdAt,
        updatedAt: stamp,
        selectedVoiceId: id,
      })
      options.logger.info('japanese-voice', 'migrated legacy master to voice_001')
    } catch (error) {
      options.logger.warn('japanese-voice', 'legacy master migrate failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  migrateLegacyMaster()

  const readMaster = (): JapaneseMasterVoice => {
    if (!existsSync(masterPath())) return emptyMasterVoice()
    try {
      const parsed = JSON.parse(readFileSync(masterPath(), 'utf8')) as Partial<JapaneseMasterVoice>
      const refPath =
        typeof parsed.refAudioPath === 'string' && parsed.refAudioPath
          ? parsed.refAudioPath
          : existsSync(refAudioPath())
            ? refAudioPath()
            : null
      if (!refPath || !existsSync(refPath)) return emptyMasterVoice()
      const refText = typeof parsed.refText === 'string' ? parsed.refText : ''
      if (!refText.trim()) return emptyMasterVoice()
      const measured = wavDurationMs(new Uint8Array(readFileSync(refPath)))
      const measuredSec = measured && measured > 0 ? measured / 1000 : null
      return {
        id: MASTER_ID,
        status: 'ready',
        refAudioPath: refPath,
        refText,
        sourceTranscript:
          typeof parsed.sourceTranscript === 'string' && parsed.sourceTranscript.trim()
            ? parsed.sourceTranscript
            : refText,
        promptLang: normalizePromptLang(parsed.promptLang),
        language: normalizePromptLang(parsed.language),
        sourceFileName: typeof parsed.sourceFileName === 'string' ? parsed.sourceFileName : null,
        refDurationSec:
          typeof parsed.refDurationSec === 'number' && Number.isFinite(parsed.refDurationSec)
            ? parsed.refDurationSec
            : measuredSec,
        previewPath:
          typeof parsed.previewPath === 'string' && existsSync(parsed.previewPath) ? parsed.previewPath : null,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        selectedVoiceId: typeof parsed.selectedVoiceId === 'string' ? parsed.selectedVoiceId : readLibraryIndex().selectedId,
      }
    } catch {
      return emptyMasterVoice()
    }
  }

  const engineUrl = () => {
    const raw = options.settings.get().gptSovitsUrl?.trim()
    return raw || DEFAULT_URL
  }

  const requireMaster = (): Result<JapaneseMasterVoice> => {
    const master = readMaster()
    if (master.status !== 'ready' || !master.refAudioPath || !existsSync(master.refAudioPath)) {
      return failure('Chưa chọn giọng clone. Hãy Clone Voice hoặc chọn giọng đã lưu.')
    }
    if (!master.refText.trim()) {
      return failure('Giọng đang chọn thiếu transcript mẫu. Hãy clone lại.')
    }
    return { ok: true, data: master }
  }

  const ensureFastLangdetectCache = () => {
    try {
      mkdirSync(join(repoDir, 'GPT_SoVITS', 'pretrained_models', 'fast_langdetect'), { recursive: true })
    } catch {
      // best-effort
    }
  }

  let qualityWeightsReady = false
  let lastHealthOkAt = 0
  let engineStart: Promise<Result<true>> | null = null
  let engineChild: ChildProcess | null = null
  let engineExit: string | null = null
  const engineLogPath = join(root, 'engine.log')
  const enginePidPath = join(dirname(repoDir), 'engine.pid')
  const engineLockPath = join(dirname(repoDir), 'engine.lock')

  const v2ProPlusGpt = () => join(repoDir, 'GPT_SoVITS', 'pretrained_models', 's1v3.ckpt')
  const v2ProPlusSovits = () => join(repoDir, 'GPT_SoVITS', 'pretrained_models', 'v2Pro', 's2Gv2ProPlus.pth')
  const qualityModelReady = () => existsSync(v2ProPlusGpt()) && existsSync(v2ProPlusSovits())

  const engineListen = () => {
    try {
      const parsed = new URL(engineUrl())
      return { host: parsed.hostname || '127.0.0.1', port: parsed.port || '9880' }
    } catch {
      return { host: '127.0.0.1', port: '9880' }
    }
  }

  const tailEngineLog = () => {
    if (!existsSync(engineLogPath)) return ''
    try {
      const lines = readFileSync(engineLogPath, 'utf8').trim().split(/\r?\n/)
      return lines.slice(-12).join(' · ')
    } catch {
      return ''
    }
  }

  const processAlive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  const findListenerPid = (port: string): number | null => {
    const result = spawnSync('netstat.exe', ['-ano', '-p', 'tcp'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    })
    const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    const match = text.match(new RegExp(`127\\.0\\.0\\.1:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'i'))
    const pid = match ? Number(match[1]) : NaN
    return Number.isInteger(pid) && pid > 0 ? pid : null
  }

  const readStoredEnginePid = (): number | null => {
    if (!existsSync(enginePidPath)) return null
    try {
      const pid = Number(readFileSync(enginePidPath, 'utf8').trim())
      if (!Number.isInteger(pid) || pid <= 0 || !processAlive(pid)) {
        rmSync(enginePidPath, { force: true })
        return null
      }
      return pid
    } catch {
      return null
    }
  }

  const writeStoredEnginePid = (pid: number) => {
    mkdirSync(dirname(enginePidPath), { recursive: true })
    writeFileSync(enginePidPath, String(pid), 'utf8')
  }

  const lockStale = () => {
    if (!existsSync(engineLockPath)) return true
    try {
      return Date.now() - statSync(engineLockPath).mtimeMs > 3 * 60_000
    } catch {
      return true
    }
  }

  const tryBeginSpawnLock = (): boolean => {
    mkdirSync(dirname(engineLockPath), { recursive: true })
    if (existsSync(engineLockPath) && !lockStale()) return false
    try {
      rmSync(engineLockPath, { force: true })
      writeFileSync(engineLockPath, String(process.pid), { flag: 'wx' })
      return true
    } catch {
      return false
    }
  }

  const releaseSpawnLock = () => {
    try {
      rmSync(engineLockPath, { force: true })
    } catch {
      // ignore
    }
  }

  const waitForHealth = async (timeoutMs: number): Promise<Result<true>> => {
    const deadline = Date.now() + timeoutMs
    let last = 'timeout'
    while (Date.now() < deadline) {
      const health = await client.health(engineUrl())
      if (health.ok) return { ok: true, data: true }
      last = engineExit ? `process ${engineExit}; ${health.message}` : health.message
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
    const tail = tailEngineLog()
    return failure(
      `GPT-SoVITS khởi động quá lâu (${engineUrl()}). ${last}${tail ? ` · ${tail}` : ''}`,
      'unavailable',
    )
  }

  const spawnEngineProcess = (): Result<true> => {
    const python = resolveGptSovitsPythonHidden(options.dataDir)
    if (!existsSync(join(repoDir, 'api_v2.py')) || !python) {
      return failure('Chưa thấy bộ giọng đi kèm. Giải nén đủ các phần tải về rồi mở lại Chay.bat.', 'unavailable')
    }
    const shimDir = resolveJapaneseVoiceFile('shim')
    const listen = engineListen()
    ensureFastLangdetectCache()
    mkdirSync(root, { recursive: true })
    engineExit = null
    try {
      const logFd = openSync(engineLogPath, 'a')
      const child = spawn(python, ['-u', 'api_v2.py', '-a', listen.host, '-p', listen.port], {
        cwd: repoDir,
        windowsHide: true,
        detached: true,
        shell: false,
        stdio: ['ignore', logFd, logFd],
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
          PYTHONPATH: existsSync(shimDir) ? `${shimDir};${process.env.PYTHONPATH ?? ''}` : process.env.PYTHONPATH,
        },
      })
      child.unref()
      engineChild = child
      if (child.pid) writeStoredEnginePid(child.pid)
      child.on('error', (error) => {
        engineExit = error.message
        options.logger.error('japanese-voice', 'gpt-sovits spawn error', { message: error.message })
      })
      child.on('exit', (code, signal) => {
        engineExit = `exit ${code ?? signal ?? 'unknown'}`
        options.logger.warn('japanese-voice', 'gpt-sovits exited', { code, signal })
        if (engineChild === child) engineChild = null
        try {
          if (child.pid && readStoredEnginePid() === child.pid) rmSync(enginePidPath, { force: true })
        } catch {
          // ignore
        }
      })
      options.logger.info('japanese-voice', 'spawned gpt-sovits', {
        pid: child.pid,
        python,
        repoDir,
        logPath: engineLogPath,
      })
      return { ok: true, data: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không chạy được python GPT-SoVITS.'
      return failure(message, 'unavailable')
    }
  }

  const startEngineIfNeeded = async (): Promise<Result<true>> => {
    if (engineStart) return engineStart
    engineStart = (async () => {
      try {
        const health = await client.health(engineUrl())
        if (health.ok) {
          const listener = findListenerPid(engineListen().port)
          if (listener) writeStoredEnginePid(listener)
          return { ok: true, data: true }
        }
        const existing = readStoredEnginePid() ?? findListenerPid(engineListen().port)
        if (existing) {
          options.logger.info('japanese-voice', 'reusing gpt-sovits process', { pid: existing })
          return waitForHealth(240_000)
        }
        if (!tryBeginSpawnLock()) {
          options.logger.info('japanese-voice', 'gpt-sovits start already in progress')
          return waitForHealth(240_000)
        }
        const spawned = spawnEngineProcess()
        if (!spawned.ok) {
          releaseSpawnLock()
          return spawned
        }
        const ready = await waitForHealth(240_000)
        if (ready.ok) releaseSpawnLock()
        return ready
      } finally {
        engineStart = null
      }
    })()
    return engineStart
  }

  /** Weights the running engine holds: `base:<model>` or `voice:<id>:<trainedAt>` for a fine-tuned voice. */
  let activeWeightsKey = 'base:v2proplus'
  /** While a voice trains, its evaluation owns the engine weights. */
  let trainingVoiceId: string | null = null

  const loadWeights = async (key: string, gptPath: string, sovitsPath: string): Promise<boolean> => {
    if (key === activeWeightsKey && qualityWeightsReady) return true
    const gpt = await client.setGptWeights(engineUrl(), gptPath)
    const sovits = await client.setSovitsWeights(engineUrl(), sovitsPath)
    if (gpt.ok && sovits.ok) {
      activeWeightsKey = key
      qualityWeightsReady = true
      options.logger.info('japanese-voice', 'switched weights', { key })
      return true
    }
    // A half-applied switch leaves the engine in an unknown state: force a reload next time.
    activeWeightsKey = ''
    options.logger.warn('japanese-voice', 'weights switch failed', {
      key,
      gpt: gpt.ok ? 'ok' : 'message' in gpt ? gpt.message : 'fail',
      sovits: sovits.ok ? 'ok' : 'message' in sovits ? sovits.message : 'fail',
    })
    return false
  }

  /** Load a base model. Returns false when the weights are missing or rejected. */
  const switchVoiceModel = async (id: JapaneseVoiceModel): Promise<boolean> => {
    const model = voiceModelById(id)
    if (!existsSync(join(repoDir, ...model.sovits.split('/')))) {
      options.logger.warn('japanese-voice', 'model weights missing', { model: id })
      return false
    }
    return loadWeights(`base:${id}`, model.gpt, model.sovits)
  }

  const ensureEngine = async (): Promise<Result<true>> => {
    ensureFastLangdetectCache()
    if (qualityWeightsReady && Date.now() - lastHealthOkAt < 45_000) {
      return { ok: true, data: true }
    }
    const health = await client.health(engineUrl())
    if (!health.ok) {
      const started = await startEngineIfNeeded()
      if (!started.ok) {
        return failure(
          `GPT-SoVITS chưa chạy (${engineUrl()}). Bấm «Khởi động engine» hoặc mở tools\\japanese-voice\\start_voice.bat. ${started.error.message}`,
          'unavailable',
        )
      }
    }
    if (!qualityWeightsReady && qualityModelReady()) {
      const switched = await switchVoiceModel('v2proplus')
      if (switched) {
        qualityWeightsReady = true
        options.logger.info('japanese-voice', 'switched engine to v2ProPlus')
      }
    }
    lastHealthOkAt = Date.now()
    return { ok: true, data: true }
  }

  const encodeReferenceClip = async (
    ffmpegPath: string,
    sourcePath: string,
    outputPath: string,
    seekSec = 0,
  ): Promise<Result<{ durationSec: number }>> => {
    const args = ['-y']
    if (seekSec > 0) args.push('-ss', String(seekSec))
    args.push(
      '-i',
      sourcePath,
      '-af',
      REF_FILTER,
      '-ac',
      '1',
      '-ar',
      '32000',
      '-sample_fmt',
      's16',
      '-t',
      String(REF_TARGET_SECONDS),
      outputPath,
    )
    const prepared = await options.ffmpeg(ffmpegPath, args, workDir)
    if (!prepared.ok || !existsSync(outputPath)) {
      return failure(prepared.output || 'FFmpeg không chuẩn hóa được file mẫu.', 'unavailable')
    }
    const durationMs = wavDurationMs(new Uint8Array(readFileSync(outputPath)))
    const durationSec = durationMs && durationMs > 0 ? durationMs / 1000 : 0
    return { ok: true, data: { durationSec } }
  }

  const prepareReferenceWav = async (
    sourcePath: string,
  ): Promise<Result<{ path: string; durationSec: number; auxPaths: string[] }>> => {
    if (!existsSync(sourcePath)) return failure('Không tìm thấy file mẫu.')
    const ffmpegPath = options.settings.get().ffmpegPath?.trim()
    if (!ffmpegPath) return failure('Chưa có đường dẫn FFmpeg trong Cài đặt.')
    const tempOut = join(workDir, `ref_${randomUUID()}.wav`)
    const encoded = await encodeReferenceClip(ffmpegPath, sourcePath, tempOut, 0)
    if (!encoded.ok) return encoded
    if (encoded.data.durationSec < REF_MIN_SECONDS) {
      rmSync(tempOut, { force: true })
      return failure(
        `File mẫu quá ngắn (${encoded.data.durationSec.toFixed(1)}s). GPT-SoVITS cần 3–10 giây giọng nói rõ. Hãy chọn đoạn dài hơn.`,
      )
    }
    if (encoded.data.durationSec > 10.05) {
      rmSync(tempOut, { force: true })
      return failure(
        `File mẫu sau chuẩn hóa vẫn dài ${encoded.data.durationSec.toFixed(1)}s (giới hạn 10s). Hãy chọn đoạn ngắn hơn hoặc Clone lại.`,
      )
    }
    return { ok: true, data: { path: tempOut, durationSec: encoded.data.durationSec, auxPaths: [] } }
  }

  const probeAudioDurationSec = async (sourcePath: string): Promise<number> => {
    const ffprobePath = options.settings.get().ffprobePath?.trim()
    const ffmpegPath = options.settings.get().ffmpegPath?.trim()
    const probeBin = ffprobePath || (ffmpegPath ? ffmpegPath.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1') : '')
    if (probeBin && existsSync(probeBin)) {
      const probed = await options.ffmpeg(
        probeBin,
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', sourcePath],
        workDir,
      )
      if (probed.ok) {
        try {
          const parsed = JSON.parse(probed.output) as { format?: { duration?: string } }
          const sec = Number(parsed.format?.duration)
          if (Number.isFinite(sec) && sec > 0) return sec
        } catch {
          // fall through
        }
      }
    }
    return 0
  }

  const runTranscribeOnFile = async (
    filePath: string,
    language: JapanesePromptLang = 'ja',
  ): ReturnType<JapaneseVoiceTranscribeFn> => {
    if (options.transcribeRef) return options.transcribeRef(filePath, language)
    const ffmpegPath = options.settings.get().ffmpegPath?.trim()
    if (!ffmpegPath) return failure('Chưa có đường dẫn FFmpeg trong Cài đặt.')
    const python = resolveGptSovitsPython(options.dataDir)
    if (!python) {
      return failure(
        'Không tìm thấy Python GPT-SoVITS (venv). Chạy install_voice.bat rồi thử học giọng lại.',
        'unavailable',
      )
    }
    const scriptPath = resolveTranscribeScript()
    if (!existsSync(scriptPath)) return failure('Thiếu tools/japanese-voice/transcribe_ref.py.', 'unavailable')
    mkdirSync(workDir, { recursive: true })
    const sidecar = join(workDir, `asr_${randomUUID()}.json`)
    const transcribed = await runJsonProcess(python, [scriptPath, ffmpegPath, filePath, sidecar, voiceLanguageInfo(language).whisperCode], {
      cwd: dirname(scriptPath),
      sidecar,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONPATH: [join(dirname(scriptPath), 'shim'), process.env.PYTHONPATH || ''].filter(Boolean).join(';'),
      },
      timeoutMs: 180_000,
    })
    if (!transcribed.ok) return transcribed
    const text = typeof transcribed.data.text === 'string' ? transcribed.data.text.trim() : ''
    if (!text) return failure('Không nhận được lời thoại từ audio.')
    return {
      ok: true,
      data: {
        text,
        language: normalizePromptLang(transcribed.data.language ?? language),
        durationSec: Number(transcribed.data.durationSec) || 0,
        detectedLanguage:
          typeof transcribed.data.detectedLanguage === 'string' ? transcribed.data.detectedLanguage : undefined,
        detectedProbability: Number(transcribed.data.detectedProbability) || 0,
      },
    }
  }

  const normalizeVoiceName = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

  /** A saved voice is found by NAME + LANGUAGE — two voices must not share both. */
  const findVoiceNameConflict = (
    name: string,
    language: JapanesePromptLang,
    exceptId?: string,
  ): JapaneseSavedVoice | null => {
    const wanted = normalizeVoiceName(name)
    return (
      listVoicesFromDisk().find(
        (voice) =>
          voice.id !== exceptId && voice.language === language && normalizeVoiceName(voice.name) === wanted,
      ) ?? null
    )
  }

  const duplicateNameMessage = (voice: JapaneseSavedVoice) =>
    `Đã có giọng «${voice.name}» (${voiceLanguageInfo(voice.language).label}) trong thư viện (#${voice.number}). Đặt tên khác, hoặc chọn giọng đó rồi bấm «Học tiếp».`

  /**
   * The audio is clearly a different language than the user picked (Whisper ≥ 90 % sure).
   * zh ↔ yue are treated as the same family — Whisper often labels Cantonese as Chinese.
   */
  const languageMismatchMessage = (
    chosen: JapanesePromptLang,
    detected: string | undefined,
    probability: number | undefined,
  ): string | null => {
    if (!detected || (probability ?? 0) < 0.9) return null
    const family = (code: string) => (code === 'yue' ? 'zh' : code)
    if (family(detected) === family(chosen)) return null
    const known = ['ja', 'en', 'zh', 'yue', 'ko'].includes(detected)
    const detectedLabel = known ? voiceLanguageInfo(detected as JapanesePromptLang).label : detected
    return `Audio có vẻ là ${detectedLabel} nhưng bạn đã chọn ${voiceLanguageInfo(chosen).label}. Chọn đúng ngôn ngữ rồi thêm audio lại để giọng lưu đúng.`
  }

  type LanguageSample = { language: string; probability: number }

  /**
   * Decide from SEVERAL samples whether the audio is really another language than chosen.
   * One sample (often a music intro) is never enough to reject a file; any sample that sounds like the
   * chosen language clears it.
   */
  const languageMismatchFromSamples = (
    chosen: JapanesePromptLang,
    samples: LanguageSample[],
  ): string | null => {
    const family = (code: string) => (code === 'yue' ? 'zh' : code)
    const usable = samples.filter((item) => item.language)
    if (usable.length === 0) return null
    if (usable.some((item) => family(item.language) === family(chosen) && item.probability >= 0.4)) return null
    const strong = usable.filter((item) => item.probability >= 0.8 && family(item.language) !== family(chosen))
    const need = usable.length >= 2 ? 2 : 1
    if (strong.length < need) return null
    const counts = new Map<string, number>()
    for (const item of strong) counts.set(family(item.language), (counts.get(family(item.language)) ?? 0) + 1)
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
    if (!top || top[1] < need) return null
    return languageMismatchMessage(chosen, top[0], 1)
  }

  /** Language votes from a few places in the file (middle/late parts skip jingles and intros). */
  const probeLanguageSamples = async (
    filePath: string,
    language: JapanesePromptLang,
    durationSec: number,
  ): Promise<LanguageSample[] | null> => {
    if (options.transcribeRef) {
      const probed = await options.transcribeRef(filePath, language)
      if (!probed.ok) return null
      return probed.data.detectedLanguage
        ? [{ language: probed.data.detectedLanguage, probability: probed.data.detectedProbability ?? 0 }]
        : []
    }
    const ffmpegPath = options.settings.get().ffmpegPath?.trim()
    const python = resolveGptSovitsPython(options.dataDir)
    const scriptPath = resolveJapaneseVoiceFile('detect_language.py')
    if (!ffmpegPath || !python || !existsSync(scriptPath)) return null
    const dur = durationSec > 0 ? durationSec : 0
    const starts =
      dur >= 120
        ? [0.2, 0.5, 0.8].map((fraction) => Math.max(0, Math.min(dur - 25, dur * fraction)))
        : dur >= 40
          ? [Math.max(0, dur / 2 - 10)]
          : [0]
    mkdirSync(workDir, { recursive: true })
    const sidecar = join(workDir, `lang_${randomUUID()}.json`)
    const ran = await runJsonProcess(python, [scriptPath, ffmpegPath, filePath, sidecar, starts.map((s) => s.toFixed(1)).join(',')], {
      cwd: dirname(scriptPath),
      sidecar,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      timeoutMs: 180_000,
    })
    rmSync(sidecar, { force: true })
    if (!ran.ok) return null
    const raw = Array.isArray(ran.data.samples) ? (ran.data.samples as Array<Record<string, unknown>>) : []
    return raw.map((item) => ({
      language: typeof item.language === 'string' ? item.language : '',
      probability: Number(item.probability) || 0,
    }))
  }

  /** Never reuse a number/folder that already holds a saved voice. */
  const allocateVoiceNumber = (index: LibraryIndex): number => {
    let candidate = Math.max(index.nextNumber, ...listVoicesFromDisk().map((voice) => voice.number + 1), 1)
    while (existsSync(voiceDir(`voice_${String(candidate).padStart(3, '0')}`))) candidate += 1
    return candidate
  }

  const notifyLearnFinished = async (title: string, body: string) => {
    try {
      const { Notification } = await import('electron')
      if (Notification.isSupported()) {
        new Notification({ title, body }).show()
      }
    } catch {
      // Notifications are best-effort on headless/test hosts.
    }
  }

  const moveOrCopyAudio = (source: string, dest: string): boolean => {
    if (!source || !existsSync(source)) return false
    try {
      renameSync(source, dest)
      return true
    } catch {
      try {
        copyFileSync(source, dest)
        rmSync(source, { force: true })
        return true
      } catch (error) {
        options.logger.warn('japanese-voice', 'moveOrCopyAudio failed', {
          source,
          dest,
          message: error instanceof Error ? error.message : String(error),
        })
        return false
      }
    }
  }

  /** Dense scan + iterative TTS cross-check until match target or wall clock. */
  const prepareLearnedReferences = async (
    sourcePath: string,
    onProgress?: (progress: VoiceLearnProgress) => void,
    roundOpts?: {
      round?: number
      maxRounds?: number
      excludeSeeks?: Set<number>
      wallDeadlineMs?: number
      sourceDurationSec?: number
      /** Language the user chose before learning — ASR, prompt and verify all use it. */
      language?: JapanesePromptLang
    },
  ): Promise<
    Result<{
      path: string
      durationSec: number
      auxPaths: string[]
      report: VoiceLearnReport
      promptLang: JapanesePromptLang
      transcript: string
      previewScratch: string | null
      usedSeeks: number[]
      sourceDurationSec: number
      tuning: VoiceTuning
    }>
  > => {
    if (!existsSync(sourcePath)) return failure('Không tìm thấy file mẫu.')
    const ffmpegPath = options.settings.get().ffmpegPath?.trim()
    if (!ffmpegPath) return failure('Chưa có đường dẫn FFmpeg trong Cài đặt.')
    const learnLang: JapanesePromptLang = roundOpts?.language ?? 'ja'
    mkdirSync(workDir, { recursive: true })
    const startedAt = Date.now()
    const wallDeadline = roundOpts?.wallDeadlineMs ?? startedAt + VOICE_LEARN_MAX_WALL_MS
    const round = roundOpts?.round ?? 1
    const maxRounds = roundOpts?.maxRounds ?? 1
    const elapsed = () => Math.round((Date.now() - startedAt) / 1000)
    const timedOut = () => Date.now() >= wallDeadline

    onProgress?.({
      stage: 'probe',
      current: 0,
      total: 1,
      percent: 2,
      detail: `Vòng ${round}/${maxRounds}: đo độ dài audio và ước lượng thời gian học…`,
      elapsedSec: 0,
      round,
      maxRounds,
    })
    let sourceDuration = roundOpts?.sourceDurationSec ?? 0
    if (sourceDuration < REF_MIN_SECONDS) sourceDuration = await probeAudioDurationSec(sourcePath)
    if (sourceDuration < REF_MIN_SECONDS) {
      const probeClip = join(workDir, `probe_${randomUUID()}.wav`)
      const encodedProbe = await encodeReferenceClip(ffmpegPath, sourcePath, probeClip, 0)
      if (encodedProbe.ok) sourceDuration = Math.max(sourceDuration, encodedProbe.data.durationSec)
      rmSync(probeClip, { force: true })
    }
    if (sourceDuration < REF_MIN_SECONDS) {
      return failure('File mẫu quá ngắn để học giọng. Cần ít nhất ~3 giây (khuyến nghị vài phút–vài giờ narrate).')
    }

    const plan = estimateLearnPlan(sourceDuration)
    const scan = deepLearnScanPlan(sourceDuration)
    const exclude = roundOpts?.excludeSeeks ?? new Set<number>()
    const proposed = proposeVoiceLearnSeeks(sourceDuration, {
      targetSec: REF_TARGET_SECONDS,
      maxWindows: scan.maxWindows,
      minGapSec: Math.max(4, scan.minGapSec - (round - 1) * 2),
    })
    let seeks = proposed.filter((seek) => {
      for (const used of exclude) {
        if (Math.abs(used - seek) < 3) return false
      }
      return true
    })
    if (seeks.length === 0 && exclude.size > 0) {
      // Every window was tried before. Scan again with shifted window starts so «Học tiếp» always has
      // something new to try (the new tuning stage + keep-if-better make a repeat pass worthwhile).
      const shift = 2 + (exclude.size % 5)
      const shifted = proposed
        .map((seek) => seek + shift)
        .filter((seek) => seek + REF_TARGET_SECONDS <= sourceDuration)
      seeks = shifted.length > 0 ? shifted : proposed
    }
    if (seeks.length === 0) {
      return failure('Audio quá ngắn để quét cửa sổ học. Chọn file dài hơn.')
    }
    const scored: VoiceLearnCandidate[] = []
    // Pitch / pause profile of every scanned window (keyed by clip path).
    const windowProfiles = new Map<string, ProsodyProfile>()
    onProgress?.({
      stage: 'slice',
      current: 0,
      total: seeks.length,
      percent: 5,
      detail: `Vòng ${round}/${maxRounds}: học sâu ${seeks.length} cửa sổ · ước tính ${formatLearnEta(plan.etaSec)}`,
      elapsedSec: elapsed(),
      etaSec: plan.etaSec,
      maxPasses: plan.verifyPasses,
      round,
      maxRounds,
    })

    for (let index = 0; index < seeks.length; index += 1) {
      if (timedOut()) break
      const seekSec = seeks[index] ?? 0
      const clipPath = join(workDir, `learn_${randomUUID()}.wav`)
      const encoded = await encodeReferenceClip(ffmpegPath, sourcePath, clipPath, seekSec)
      if (!encoded.ok || encoded.data.durationSec < REF_MIN_SECONDS || encoded.data.durationSec > 10.05) {
        rmSync(clipPath, { force: true })
        continue
      }
      let scores
      let windowProfile: ProsodyProfile | null = null
      try {
        const pcm = readPcm16(new Uint8Array(readFileSync(clipPath)))
        scores = pcm ? scoreVoiceLearnWindow(pcm.samples, pcm.sampleRate) : null
        windowProfile = pcm ? analyzeProsody(pcm.samples, pcm.sampleRate) : null
      } catch {
        scores = null
      }
      if (!scores || scores.overall < 0.18) {
        rmSync(clipPath, { force: true })
        continue
      }
      if (windowProfile) windowProfiles.set(clipPath, windowProfile)
      scored.push({
        seekSec,
        durationSec: encoded.data.durationSec,
        scores,
        path: clipPath,
      })
      const scanPercent = learnProgressPercent({
        phase: 'scan',
        scanCurrent: index + 1,
        scanTotal: seeks.length,
        verifyCurrent: 0,
        verifyTotal: plan.verifyPasses,
      })
      const scanEta = Math.max(
        0,
        Math.round(((seeks.length - (index + 1)) * 2.2 + plan.verifyPasses * 28) ),
      )
      onProgress?.({
        stage: 'score',
        current: index + 1,
        total: seeks.length,
        percent: scanPercent,
        detail: `Quét/chấm ${index + 1}/${seeks.length} (@${seekSec.toFixed(0)}s) · còn ${formatLearnEta(scanEta)}`,
        bestOverall: scored.reduce((best, item) => Math.max(best, item.scores.overall), 0),
        elapsedSec: elapsed(),
        etaSec: scanEta,
        maxPasses: plan.verifyPasses,
      })
    }

    if (scored.length === 0) {
      return failure(
        'AI Agent không tìm được đoạn đạt chuẩn (âm sắc / hơi / phát âm). Hãy dùng file narrate rõ hơn, ít nhiễu.',
      )
    }

    const ranked = [...scored].sort((a, b) => b.scores.overall - a.scores.overall)
    const verifyPasses = Math.min(plan.verifyPasses, ranked.length)
    const engine = await ensureEngine()
    if (!engine.ok) {
      for (const item of scored) if (item.path) rmSync(item.path, { force: true })
      return engine
    }
    // Learning picks references for the zero-shot clone, so it is measured on the base model.
    await switchVoiceModel('v2proplus')

    type BestLock = {
      primary: VoiceLearnCandidate
      aux: VoiceLearnCandidate[]
      transcript: string
      promptLang: JapanesePromptLang
      matchScore: number
      checks: VoiceLearnVerifyCheck[]
      previewWav: Buffer | null
      seed: number
      /** speed_factor used for this take (1 = engine default). */
      speed: number
      refProsody: ProsodyProfile
      genProsody: ProsodyProfile
    }

    const keepConsistentAux = (primary: VoiceLearnCandidate, aux: VoiceLearnCandidate[]) => {
      const base = primary.path ? windowProfiles.get(primary.path) : undefined
      if (!base || base.f0MedianHz <= 0) return aux
      return aux.filter((item) => {
        const profile = item.path ? windowProfiles.get(item.path) : undefined
        if (!profile || profile.f0MedianHz <= 0) return true
        return Math.abs(12 * Math.log2(profile.f0MedianHz / base.f0MedianHz)) <= AUX_MAX_PITCH_GAP_ST
      })
    }

    /** One synthesis of the reference's own text + comparison with the reference (timbre AND prosody). */
    const runVerifyTrial = async (input: {
      primary: VoiceLearnCandidate
      text: string
      aux: VoiceLearnCandidate[]
      seed: number
      speed: number
    }) => {
      if (!input.primary.path) return null
      const spoken = await client.synthesize(engineUrl(), {
        text: input.text,
        text_lang: learnLang,
        ref_audio_path: input.primary.path,
        prompt_text: input.text,
        prompt_lang: learnLang,
        top_k: 8,
        top_p: 0.82,
        temperature: 0.55,
        speed_factor: input.speed,
        fragment_interval: 0.06,
        text_split_method: 'cut0',
        media_type: 'wav',
        streaming_mode: false,
        seed: input.seed,
        aux_ref_audio_paths: input.aux.map((item) => item.path!).filter(Boolean),
        repetition_penalty: 1.65,
        // Match preview quality so verify scores track the voice the user will hear.
        sample_steps: 32,
        super_sampling: true,
        parallel_infer: true,
        batch_size: 1,
      })
      if (!spoken.ok) return null
      const refPcm = readPcm16(new Uint8Array(readFileSync(input.primary.path)))
      const genPcm = readPcm16(new Uint8Array(spoken.wav))
      if (!refPcm || !genPcm) return null
      const refProsody =
        windowProfiles.get(input.primary.path) ?? analyzeProsody(refPcm.samples, refPcm.sampleRate)
      const matched = compareVoiceMatch(refPcm.samples, genPcm.samples, refPcm.sampleRate, genPcm.sampleRate, {
        refProsody,
      })
      return { ...matched, wav: spoken.wav, refProsody }
    }
    let best: BestLock | null = null

    for (let pass = 0; pass < verifyPasses; pass += 1) {
      if (timedOut()) break
      const primary = ranked[pass]!
      if (!primary.path || !existsSync(primary.path)) continue
      const remain = ranked.filter((item) => item !== primary)
      const auxPick = pickVoiceLearnClips([primary, ...remain], { auxCount: 2, minOverall: 0.22 })
      // Supporting clips from another speaker/register pull the clone's pitch away from the main clip
      // (measured: a 235 Hz aux made a 113 Hz voice speak at 136–160 Hz) — keep only consistent ones.
      const aux = keepConsistentAux(primary, auxPick?.aux ?? [])

      const verifyEta = Math.max(0, Math.round((verifyPasses - pass) * 28))
      onProgress?.({
        stage: 'asr',
        current: pass + 1,
        total: verifyPasses,
        percent: learnProgressPercent({
          phase: 'verify',
          scanCurrent: seeks.length,
          scanTotal: seeks.length,
          verifyCurrent: pass,
          verifyTotal: verifyPasses,
        }),
        detail: `Lượt ${pass + 1}/${verifyPasses}: nhận transcript + đối chiếu clone…`,
        bestOverall: primary.scores.overall,
        matchScore: best?.matchScore,
        elapsedSec: elapsed(),
        etaSec: verifyEta,
        pass: pass + 1,
        maxPasses: verifyPasses,
      })

      const asr = await runTranscribeOnFile(primary.path, learnLang)
      if (!asr.ok || !asr.data.text.trim()) continue
      const promptLang = learnLang
      const aligned = alignJapanesePromptToDuration(
        asr.data.text,
        primary.durationSec,
        voiceLanguageInfo(learnLang).promptCharsPerSec,
        learnLang,
      )
      if (!aligned.prompt.trim()) continue
      primary.transcript = aligned.prompt

      for (const item of aux) {
        if (!item.path) continue
        const asrAux = await runTranscribeOnFile(item.path, learnLang)
        if (asrAux.ok) item.transcript = asrAux.data.text
      }

      onProgress?.({
        stage: 'verify',
        current: pass + 1,
        total: verifyPasses,
        percent: learnProgressPercent({
          phase: 'verify',
          scanCurrent: seeks.length,
          scanTotal: seeks.length,
          verifyCurrent: pass + 0.5,
          verifyTotal: verifyPasses,
        }),
        detail: `Lượt ${pass + 1}/${verifyPasses}: synthesize & tự đối chiếu với mẫu…`,
        bestOverall: primary.scores.overall,
        matchScore: best?.matchScore,
        elapsedSec: elapsed(),
        etaSec: verifyEta,
        pass: pass + 1,
        maxPasses: verifyPasses,
      })

      const trial = await runVerifyTrial({
        primary,
        text: aligned.prompt,
        aux,
        seed: 20_000 + pass,
        speed: 1,
      })
      if (!trial) continue
      const matched = trial
      if (!best || matched.score > best.matchScore) {
        best = {
          primary,
          aux,
          transcript: aligned.prompt,
          promptLang,
          matchScore: matched.score,
          checks: matched.checks,
          previewWav: trial.wav,
          seed: 20_000 + pass,
          speed: 1,
          refProsody: trial.refProsody,
          genProsody: trial.genProsody,
        }
      }
      onProgress?.({
        stage: 'verify',
        current: pass + 1,
        total: verifyPasses,
        percent: learnProgressPercent({
          phase: 'verify',
          scanCurrent: seeks.length,
          scanTotal: seeks.length,
          verifyCurrent: pass + 1,
          verifyTotal: verifyPasses,
        }),
        detail: `Lượt ${pass + 1}/${verifyPasses}: khớp ${formatVoiceLearnScore(matched.score)} (tốt nhất ${formatVoiceLearnScore(best.matchScore)})`,
        bestOverall: best.primary.scores.overall,
        matchScore: best.matchScore,
        elapsedSec: elapsed(),
        etaSec: Math.max(0, Math.round((verifyPasses - pass - 1) * 28)),
        pass: pass + 1,
        maxPasses: verifyPasses,
      })

      // Only stop a verify pass early at ≥95% match + principle floor.
      if (
        best.matchScore >= VOICE_LEARN_MATCH_TARGET &&
        best.primary.scores.overall >= VOICE_LEARN_PRINCIPLE_TARGET
      ) {
        break
      }
    }

    if (!best) {
      for (const item of scored) if (item.path) rmSync(item.path, { force: true })
      return failure(
        'Đối chiếu tự động không khóa được giọng đạt chuẩn. Thử audio dài hơn / rõ hơn hoặc Clone tay.',
      )
    }

    // ── Fine-tune HOW the clone speaks: supporting clips, sampling seed, tempo. ──
    // Each candidate is synthesised from the reference's own text and measured against the reference
    // (timbre + intonation + pauses + stress); the best take decides what is saved with the voice.
    let tuning: { seed: number; speedFactor: number; auxDropped: number } = {
      seed: best.seed,
      speedFactor: 1,
      auxDropped: 0,
    }
    if (best.matchScore < VOICE_LEARN_MATCH_TARGET && !timedOut()) {
      const startAux = best.aux.length
      const tuneBase = best
      const trialPlan: Array<{ aux: VoiceLearnCandidate[]; seed: number; speed: number }> = []
      if (tuneBase.aux.length > 0) trialPlan.push({ aux: [], seed: tuneBase.seed, speed: tuneBase.speed })
      if (tuneBase.aux.length > 1) {
        trialPlan.push({ aux: tuneBase.aux.slice(0, 1), seed: tuneBase.seed, speed: tuneBase.speed })
      }
      let step = 0
      const totalSteps = trialPlan.length + TUNE_SEEDS.length + 1
      const report = (detail: string) => {
        step += 1
        onProgress?.({
          stage: 'refine',
          current: step,
          total: totalSteps,
          percent: Math.min(93, 80 + Math.round((step / totalSteps) * 12)),
          detail,
          matchScore: best?.matchScore,
          bestOverall: tuneBase.primary.scores.overall,
          elapsedSec: elapsed(),
          round,
          maxRounds,
        })
      }
      const adopt = async (candidate: { aux: VoiceLearnCandidate[]; seed: number; speed: number }, label: string) => {
        if (timedOut() || !best) return
        report(`${label}…`)
        const trial = await runVerifyTrial({
          primary: tuneBase.primary,
          text: tuneBase.transcript,
          aux: candidate.aux,
          seed: candidate.seed,
          speed: candidate.speed,
        })
        if (trial && trial.score > best.matchScore) {
          best = {
            ...best,
            aux: candidate.aux,
            matchScore: trial.score,
            checks: trial.checks,
            previewWav: trial.wav,
            seed: candidate.seed,
            speed: candidate.speed,
            genProsody: trial.genProsody,
          }
        }
      }
      for (const [index, plan] of trialPlan.entries()) {
        await adopt(plan, `Thử ${plan.aux.length} clip phụ (${index + 1}/${trialPlan.length}) — tránh lệch cao độ`)
      }
      for (const seed of TUNE_SEEDS) {
        await adopt({ aux: best.aux, seed, speed: best.speed }, `Thử seed ${seed} — tìm ngữ điệu khớp mẫu hơn`)
      }
      // Tempo: match the speaker's real speed (speech time only, pauses excluded).
      if (!timedOut() && best.refProsody.speechSec > 1 && best.genProsody.speechSec > 1) {
        const ratio = best.genProsody.speechSec / best.refProsody.speechSec
        if (Math.abs(ratio - 1) > 0.06) {
          const speed = Math.max(0.8, Math.min(1.25, Math.round(best.speed * ratio * 100) / 100))
          await adopt({ aux: best.aux, seed: best.seed, speed }, `Chỉnh tốc độ ×${speed.toFixed(2)} cho khớp nhịp mẫu`)
        }
      }
      tuning = {
        seed: best.seed,
        speedFactor: best.speed,
        auxDropped: Math.max(0, startAux - best.aux.length),
      }
    } else {
      tuning = { seed: best.seed, speedFactor: best.speed, auxDropped: 0 }
    }
    const sentencePauseMs = typicalSentencePauseMs([...windowProfiles.values()])

    // Stage durable copies BEFORE cleanup so save never hits ENOENT on deleted work clips.
    const stageCopy = (src: string | undefined): string | null => {
      if (!src || !existsSync(src)) return null
      const dest = join(workDir, `locked_${randomUUID()}.wav`)
      try {
        copyFileSync(src, dest)
        return dest
      } catch {
        return null
      }
    }
    const stagedPrimary = stageCopy(best.primary.path)
    if (!stagedPrimary) {
      for (const item of scored) if (item.path) rmSync(item.path, { force: true })
      return failure('Mất file đoạn giọng tốt nhất sau khi học. Hãy chạy AI Agent lại.')
    }
    const stagedAux = best.aux
      .map((item) => stageCopy(item.path))
      .filter((path): path is string => Boolean(path))
    for (const item of scored) {
      if (item.path) rmSync(item.path, { force: true })
    }

    // Strict gate: must be ≥95% clone↔mẫu and clear the narration principle floor.
    const verified =
      best.matchScore >= VOICE_LEARN_MATCH_TARGET &&
      best.primary.scores.overall >= VOICE_LEARN_PRINCIPLE_TARGET
    const transcriptOk =
      Boolean(best.transcript.trim()) &&
      scriptHasLanguage(best.transcript, best.promptLang)
    const voiceTuning: VoiceTuning = {
      metric: LEARN_METRIC,
      seed: tuning.seed,
      speedFactor: tuning.speedFactor,
      sentencePauseMs,
      f0MedianHz: best.refProsody.f0MedianHz > 0 ? Math.round(best.refProsody.f0MedianHz) : null,
      pitchRangeSt: best.refProsody.f0MedianHz > 0 ? Math.round(best.refProsody.pitchRangeSt * 10) / 10 : null,
      auxKept: best.aux.length,
      auxDropped: tuning.auxDropped,
    }
    const checks = buildFinalLearnChecks({
      principleOverall: best.primary.scores.overall,
      matchScore: best.matchScore,
      transcriptOk,
      previewOk: Boolean(best.previewWav),
      matchChecks: [
        ...best.checks,
        {
          id: 'tuning',
          label: 'Tinh chỉnh ngữ điệu + khoảng nghỉ đã lưu',
          status: 'pass',
          detail: `seed ${voiceTuning.seed} · tốc độ ×${voiceTuning.speedFactor.toFixed(2)} · nghỉ giữa câu ${voiceTuning.sentencePauseMs}ms · giữ ${voiceTuning.auxKept} clip phụ${voiceTuning.auxDropped ? `, bỏ ${voiceTuning.auxDropped} clip lệch cao độ` : ''}`,
        },
      ],
    })
    const report = buildVoiceLearnReport(sourceDuration, scored.length, best.primary, best.aux, {
      verified,
      matchScore: best.matchScore,
      verifyPasses,
      elapsedSec: elapsed(),
      checks,
    })

    let previewScratch: string | null = null
    if (best.previewWav) {
      previewScratch = join(workDir, `learn_preview_${randomUUID()}.wav`)
      writeFileSync(previewScratch, best.previewWav)
    }

    return {
      ok: true,
      data: {
        path: stagedPrimary,
        durationSec: best.primary.durationSec,
        auxPaths: stagedAux,
        report,
        promptLang: best.promptLang,
        transcript: best.transcript,
        previewScratch,
        usedSeeks: scored.map((item) => item.seekSec),
        sourceDurationSec: sourceDuration,
        tuning: voiceTuning,
      },
    }
  }

  /**
   * Always prefer library/voice_XXX/ref.wav — never the shared master/ref.wav path.
   * GPT-SoVITS caches prompt features by ref_audio_path string; reusing one path makes every voice sound identical.
   */
  const resolveActiveReference = (): Result<{
    refAudioPath: string
    refText: string
    promptLang: JapanesePromptLang
    /** Language this voice speaks (text_lang). */
    language: JapanesePromptLang
    voiceId: string | null
    seed: number
    auxPaths: string[]
    tuning: VoiceTuning | null
    /** The voice's fine-tuned model and the reference clip chosen for it. */
    trained: { key: string; gptPath: string; sovitsPath: string; refAudioPath: string; refText: string } | null
  }> => {
    const master = requireMaster()
    if (!master.ok) return master
    const voiceId = master.data.selectedVoiceId
    if (voiceId) {
      const libRef = join(voiceDir(voiceId), 'ref.wav')
      const metaPath = join(voiceDir(voiceId), 'meta.json')
      if (existsSync(libRef) && existsSync(metaPath)) {
        try {
          const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as VoiceMetaFile
          if (!meta.refText?.trim()) {
            return failure('Giọng đã lưu thiếu transcript khớp file mẫu. Hãy clone lại đúng nội dung audio.')
          }
          const seed = Number(voiceId.replace(/\D/g, '')) || 1
          const auxPaths = [join(voiceDir(voiceId), 'aux1.wav'), join(voiceDir(voiceId), 'aux2.wav')].filter((path) =>
            existsSync(path),
          )
          const trained = usableFinetune(voiceId, meta.finetune)
          return {
            ok: true,
            data: {
              refAudioPath: libRef,
              refText: meta.refText.trim(),
              promptLang: normalizePromptLang(meta.promptLang),
              language: normalizePromptLang(meta.language),
              voiceId,
              seed: meta.tuning?.seed ?? 10_000 + seed,
              auxPaths,
              tuning: meta.tuning ?? null,
              trained: trained
                ? {
                    key: `voice:${voiceId}:${trained.trainedAt}`,
                    gptPath: join(voiceDir(voiceId), trained.gptFile),
                    sovitsPath: join(voiceDir(voiceId), trained.sovitsFile),
                    refAudioPath: join(voiceDir(voiceId), trained.refFile),
                    refText: trained.refText.trim(),
                  }
                : null,
            },
          }
        } catch {
          return failure('Không đọc được meta giọng đã lưu.', 'internal')
        }
      }
    }
    if (!master.data.refAudioPath || !existsSync(master.data.refAudioPath)) {
      return failure('Chưa có file mẫu giọng đang chọn.')
    }
    return {
      ok: true,
      data: {
        refAudioPath: master.data.refAudioPath,
        refText: master.data.refText,
        promptLang: normalizePromptLang(master.data.promptLang),
        language: normalizePromptLang(master.data.language),
        voiceId: voiceId,
        seed: 10_001,
        auxPaths: [],
        tuning: null,
        trained: null,
      },
    }
  }

  /**
   * Put the right weights in the engine for this synthesis: the voice's own trained model when it has one
   * (v2ProPlus + «dùng bản huấn luyện»), otherwise the chosen base model. Returns whether trained is active.
   */
  const prepareVoiceWeights = async (
    trained: { key: string; gptPath: string; sovitsPath: string } | null,
    settings?: TtsVoiceSettings,
  ): Promise<Result<boolean>> => {
    const model = settings?.model ?? 'v2proplus'
    if (trained && model === 'v2proplus' && settings?.useTrained !== false) {
      if (await loadWeights(trained.key, trained.gptPath, trained.sovitsPath)) return { ok: true, data: true }
      options.logger.warn('japanese-voice', 'trained weights rejected, using base model', { key: trained.key })
    }
    if (!(await switchVoiceModel(model)) && model !== 'v2proplus') {
      return failure('Model v4 chưa có weight hoặc engine từ chối nạp. Chọn v2ProPlus rồi thử lại.', 'unavailable')
    }
    return { ok: true, data: false }
  }

  const runTts = async (
    text: string,
    mode: JapaneseVoiceMode,
    speed: number,
    purpose: JapaneseTtsPurpose,
    strict = false,
    settings?: TtsVoiceSettings,
    useTrained = false,
  ) => {
    const active = resolveActiveReference()
    if (!active.ok) return { ok: false as const, message: active.error.message }
    const trained = useTrained ? active.data.trained : null
    // The voice's own tempo (measured against the real speaker) multiplies the user's speed.
    const modeParams = modeInferenceParams(mode, speed * (active.data.tuning?.speedFactor ?? 1), purpose)
    const params = settings ? { ...modeParams, ...samplingForStability(modeParams, settings.stability) } : modeParams
    const auxPaths = settings ? auxForSimilarity(active.data.auxPaths, settings.similarity) : active.data.auxPaths
    const split: 'cut0' | 'cut1' | 'cut5' = purpose === 'generate' ? 'cut0' : Array.from(text).length > 48 ? 'cut5' : 'cut0'
    return client.synthesize(engineUrl(), {
      text,
      text_lang: active.data.language,
      ref_audio_path: trained?.refAudioPath ?? active.data.refAudioPath,
      prompt_text: trained?.refText ?? active.data.refText,
      prompt_lang: trained ? active.data.language : active.data.promptLang,
      top_k: strict ? Math.min(params.top_k, 5) : params.top_k,
      top_p: strict ? 0.75 : params.top_p,
      temperature: strict ? Math.min(params.temperature, 0.4) : params.temperature,
      speed_factor: params.speed_factor,
      fragment_interval: params.fragment_interval,
      text_split_method: split,
      media_type: 'wav',
      streaming_mode: false,
      seed: active.data.seed,
      aux_ref_audio_paths: auxPaths.length > 0 ? auxPaths : undefined,
      repetition_penalty: strict ? Math.max(params.repetition_penalty, 1.8) : params.repetition_penalty,
      sample_steps: purpose === 'generate' ? 8 : 32,
      super_sampling: purpose === 'preview',
      parallel_infer: true,
      batch_size: purpose === 'generate' ? 8 : 1,
    })
  }

  const synthesizeLocked = async (input: {
    text: string
    mode: JapaneseVoiceMode
    speed: number
    outputPath: string
    purpose?: JapaneseTtsPurpose
    settings?: TtsVoiceSettings
  }): Promise<Result<{ durationHint: number; refAudioPath: string; voiceId: string | null }>> => {
    const active = resolveActiveReference()
    if (!active.ok) return active
    const engine = await ensureEngine()
    if (!engine.ok) return engine
    if (trainingVoiceId) {
      return failure('Đang huấn luyện sâu một giọng (GPU đang bận đánh giá). Chờ xong rồi tạo audio.', 'unavailable')
    }
    const weights = await prepareVoiceWeights(active.data.trained, input.settings)
    if (!weights.ok) return weights
    const useTrained = weights.data
    const purpose = input.purpose ?? 'preview'
    options.logger.info('japanese-voice', 'synthesize', {
      voiceId: active.data.voiceId,
      refAudioPath: useTrained ? active.data.trained?.refAudioPath : active.data.refAudioPath,
      promptChars: Array.from(active.data.refText).length,
      textChars: Array.from(input.text).length,
      purpose,
      trained: useTrained,
    })
    let spoken = await runTts(input.text, input.mode, input.speed, purpose, false, input.settings, useTrained)
    if (!spoken.ok) return failure(spoken.message, 'unavailable')
    mkdirSync(dirnameSafe(input.outputPath), { recursive: true })
    let wav = spoken.wav
    if (purpose === 'generate') {
      // Slower speed → longer audio: scale the loop guard so real speech is never trimmed.
      const speedScale = Math.max(
        0.5,
        Math.min(2, (Number.isFinite(input.speed) ? input.speed : 1) * (active.data.tuning?.speedFactor ?? 1)),
      )
      const expected = expectedSpeechSecondsForChunk(input.text, active.data.language) / Math.min(1, speedScale)
      const cap = maxSpeechSecondsForChunk(input.text, active.data.language) / Math.min(1, speedScale)
      let durationSec = (wavDurationMs(new Uint8Array(wav)) ?? 0) / 1000
      // Only a take FAR past the speech estimate is retried. Phrase pauses make a normal reading longer
      // than the estimate, and the strict retry sounds flatter.
      if (durationSec > expected * 2) {
        const retried = await runTts(input.text, input.mode, input.speed, purpose, true, input.settings, useTrained)
        if (retried.ok) {
          const retrySec = (wavDurationMs(new Uint8Array(retried.wav)) ?? 0) / 1000
          if (retrySec > 0 && retrySec < durationSec) {
            options.logger.warn('japanese-voice', 'retry shorter take', { fromSec: durationSec, retrySec })
            wav = retried.wav
            durationSec = retrySec
          }
        }
      }
      if (durationSec > cap) {
        const keepSec = Math.min(cap, expected * 1.12)
        const trimmed = trimWavToMaxSeconds(wav, keepSec)
        if (trimmed) {
          options.logger.warn('japanese-voice', 'trimmed looping tail', {
            fromSec: durationSec,
            keepSec,
          })
          wav = trimmed
        }
      }
      // Only shave the engine's padding at the very start and end. The pauses INSIDE the chunk are the
      // phrase breaks the speaker's rhythm needs — trimming them made the reading run on without stops.
      const tightened = trimWavSilence(wav)
      if (tightened) wav = tightened
    }
    writeFileSync(input.outputPath, wav)
    return {
      ok: true,
      data: {
        durationHint: Math.max(1, Math.round(wav.byteLength / 64)),
        refAudioPath: active.data.refAudioPath,
        voiceId: active.data.voiceId,
      },
    }
  }

  const buildStatus = async (): Promise<Result<JapaneseVoiceEngineStatus>> => {
    ensureFastLangdetectCache()
    migrateLegacyMaster()
    const master = readMaster()
    const voices = listVoicesFromDisk()
    const selectedVoiceId = readLibraryIndex().selectedId ?? master.selectedVoiceId
    const health = await client.health(engineUrl())
    const starting = Boolean(engineStart) && !health.ok
    return {
      ok: true,
      data: {
        engine: 'gpt-sovits',
        running: health.ok,
        starting,
        url: engineUrl(),
        detail: health.ok
          ? 'GPT-SoVITS API sẵn sàng.'
          : starting
            ? 'Đang khởi động GPT-SoVITS (tải model)…'
            : `Bộ máy giọng chưa chạy. ${'message' in health ? health.message : ''}`.trim(),
        cuda: null,
        repoReady: existsSync(join(repoDir, 'api_v2.py')),
        model: qualityModelReady()
          ? 'v2ProPlus + AI Agent (Whisper-small ASR)'
          : 'v2 + AI Agent (Whisper-small ASR)',
        master: { ...master, selectedVoiceId },
        voices,
        selectedVoiceId,
      },
    }
  }

  return {
    async status() {
      return buildStatus()
    },

    async startEngine() {
      const started = await startEngineIfNeeded()
      if (!started.ok) return started
      const switched = await ensureEngine()
      if (!switched.ok) return switched
      return buildStatus()
    },

    async pickSample() {
      const picked = await askOpenPath({
        title: 'Chọn file giọng mẫu MP3/WAV (có thể file dài để AI học)',
        filters: [
          { name: 'Audio', extensions: ['mp3', 'wav'] },
          { name: 'MP3', extensions: ['mp3'] },
          { name: 'WAV', extensions: ['wav'] },
        ],
      })
      if (!picked) return failure('Đã hủy chọn file.')
      if (!existsSync(picked)) return failure('File không tồn tại.')
      const sizeBytes = statSync(picked).size
      if (sizeBytes <= 0) return failure('File rỗng.')
      if (sizeBytes > MAX_LEARN_SAMPLE_BYTES) {
        return failure(
          `File quá lớn (>${Math.round(MAX_LEARN_SAMPLE_BYTES / (1024 * 1024))}MB). Hãy cắt bớt rồi chọn lại.`,
        )
      }
      const fileName = basename(picked)
      const ext = extname(fileName).toLowerCase()
      if (ext !== '.mp3' && ext !== '.wav') return failure('Chỉ nhận MP3 hoặc WAV.')
      options.logger.info('japanese-voice', 'sample picked', { fileName, sizeBytes })
      return { ok: true, data: { filePath: picked, fileName, sizeBytes } }
    },

    async transcribeSample(source) {
      const body = record(source)
      const filePath = typeof body?.filePath === 'string' ? body.filePath.trim() : ''
      if (!filePath || !existsSync(filePath)) return failure('Hãy chọn file mẫu trước.')
      const language = normalizePromptLang(body?.language ?? body?.promptLang)
      const transcribed = await runTranscribeOnFile(filePath, language)
      if (!transcribed.ok) return transcribed
      return {
        ok: true,
        data: {
          text: transcribed.data.text,
          language: transcribed.data.language,
          durationSec: transcribed.data.durationSec,
          languageWarning: languageMismatchMessage(
            language,
            transcribed.data.detectedLanguage,
            transcribed.data.detectedProbability,
          ),
        },
      }
    },

    async clone(source) {
      const body = record(source)
      const filePath = typeof body?.filePath === 'string' ? body.filePath.trim() : ''
      const transcript = typeof body?.transcript === 'string' ? body.transcript.trim() : ''
      const bytesBase64 = typeof body?.bytesBase64 === 'string' ? body.bytesBase64 : ''
      const fileName = typeof body?.fileName === 'string' ? body.fileName : 'sample.wav'
      const customName = typeof body?.name === 'string' ? body.name.trim() : ''
      // The language the user chose is both the prompt language and the language the voice speaks.
      const promptLang = normalizePromptLang(body?.language ?? body?.promptLang)
      if (!customName) return failure('Nhập tên giọng trước khi Clone & Lưu (để chọn lại sau này).')
      const duplicate = findVoiceNameConflict(customName, promptLang)
      if (duplicate) return failure(duplicateNameMessage(duplicate))
      if (!transcript) {
        return failure(
          'Cần transcript ĐÚNG lời đang nói trong 3–8 giây đầu file mẫu. Bấm «Tự nhận transcript» (giọng nữ/nam đều được).',
        )
      }
      if (!filePath && !bytesBase64) return failure('Hãy chọn file MP3/WAV mẫu.')
      const samePromptOtherSource = listVoicesFromDisk().find(
        (voice) =>
          voice.refText.trim() ===
            alignJapanesePromptToDuration(transcript, REF_TARGET_SECONDS, undefined, promptLang).prompt.trim() &&
          voice.sourceFileName &&
          basename(fileName || filePath || '') !== voice.sourceFileName,
      )
      if (samePromptOtherSource) {
        options.logger.warn('japanese-voice', 'same prompt as another source file', {
          existing: samePromptOtherSource.id,
          sourceFileName: samePromptOtherSource.sourceFileName,
        })
      }

      mkdirSync(workDir, { recursive: true })
      let incoming = filePath
      if (!incoming) {
        if (bytesBase64.length > MAX_SAMPLE_BYTES) {
          return failure('File base64 quá lớn. Hãy dùng nút Chọn MP3/WAV (dialog hệ thống).')
        }
        const ext = extname(fileName).toLowerCase() || '.wav'
        incoming = join(workDir, `upload_${randomUUID()}${ext}`)
        writeFileSync(incoming, Buffer.from(bytesBase64, 'base64'))
      }
      if (!existsSync(incoming)) return failure('File mẫu không tồn tại.')
      try {
        const sizeBytes = statSync(incoming).size
        if (sizeBytes > MAX_SAMPLE_BYTES) {
          return failure(`File quá lớn (>${Math.round(MAX_SAMPLE_BYTES / (1024 * 1024))}MB).`)
        }
      } catch {
        return failure('Không đọc được kích thước file mẫu.')
      }

      options.logger.info('japanese-voice', 'clone started', { file: incoming })
      const prepared = await prepareReferenceWav(incoming)
      if (!prepared.ok) return prepared

      const aligned = alignJapanesePromptToDuration(
        transcript,
        prepared.data.durationSec,
        voiceLanguageInfo(promptLang).promptCharsPerSec,
        promptLang,
      )
      if (!aligned.prompt.trim()) {
        return failure('Transcript sau khi căn chỉnh theo độ dài mẫu bị rỗng. Hãy nhập lại nội dung đoạn 3–8 giây đầu.')
      }

      const index = readLibraryIndex()
      const number = allocateVoiceNumber(index)
      const voiceId = `voice_${String(number).padStart(3, '0')}`
      const dir = voiceDir(voiceId)
      mkdirSync(dir, { recursive: true })
      const slotRef = join(dir, 'ref.wav')
      try {
        renameSync(prepared.data.path, slotRef)
      } catch {
        copyFileSync(prepared.data.path, slotRef)
        rmSync(prepared.data.path, { force: true })
      }
      prepared.data.auxPaths.forEach((auxPath, indexAux) => {
        const target = join(dir, `aux${indexAux + 1}.wav`)
        try {
          renameSync(auxPath, target)
        } catch {
          copyFileSync(auxPath, target)
          rmSync(auxPath, { force: true })
        }
      })
      writeFileSync(join(dir, 'ref.txt'), aligned.prompt, 'utf8')

      const stamp = now().toISOString()
      const sourceBase = basename(fileName || incoming)
      const voice: VoiceMetaFile = {
        id: voiceId,
        number,
        name: customName,
        sourceFileName: sourceBase,
        sourceFilePath: incoming,
        refDurationSec: prepared.data.durationSec,
        refText: aligned.prompt,
        sourceTranscript: transcript,
        promptLang,
        language: promptLang,
        createdAt: stamp,
        updatedAt: stamp,
        hasPreview: false,
      }
      writeFileSync(join(dir, 'meta.json'), JSON.stringify(voice, null, 2), 'utf8')
      index.nextNumber = number + 1
      index.voices = [...listVoicesFromDisk().filter((item) => item.id !== voiceId), voice]
      index.selectedId = voiceId
      writeLibraryIndex(index)

      const synced = syncMasterFromVoice(voiceId)
      if (!synced.ok) return synced
      options.logger.info('japanese-voice', 'voice saved to library', {
        voiceId,
        number,
        durationSec: prepared.data.durationSec,
        promptAligned: aligned.aligned,
        auxClips: prepared.data.auxPaths.length,
        model: qualityModelReady() ? 'v2ProPlus' : 'v2',
      })

      let previewOk = false
      let previewError: string | null = null
      let previewBase64: string | null = null
      const engine = await ensureEngine()
      if (engine.ok) {
        const previewPath = join(dir, 'preview.wav')
        const preview = await synthesizeLocked({
          text: aligned.prompt,
          mode: 'original',
          speed: 1,
          outputPath: previewPath,
        })
        if (preview.ok) {
          copyFileSync(previewPath, join(masterDir, 'preview.wav'))
          const master = readMaster()
          writeMaster({
            ...master,
            previewPath: join(masterDir, 'preview.wav'),
            updatedAt: now().toISOString(),
            selectedVoiceId: voiceId,
          })
          voice.hasPreview = true
          voice.updatedAt = now().toISOString()
          writeFileSync(join(dir, 'meta.json'), JSON.stringify(voice, null, 2), 'utf8')
          try {
            const bytes = readFileSync(previewPath)
            if (bytes.byteLength > 0 && bytes.byteLength <= 12_000_000) {
              previewBase64 = bytes.toString('base64')
              previewOk = true
            } else {
              previewError = 'File preview quá lớn hoặc rỗng — bấm Nghe thử lại.'
            }
          } catch {
            previewError = 'Không đọc được file preview — bấm Nghe thử lại.'
          }
        } else {
          previewError = preview.error.message
          options.logger.warn('japanese-voice', 'clone saved but preview failed', {
            message: preview.error.message,
          })
        }
      } else {
        previewError = engine.error.message
        options.logger.warn('japanese-voice', 'clone saved but engine offline', {
          message: engine.error.message,
        })
      }

      const status = await buildStatus()
      if (!status.ok) return status
      return {
        ok: true,
        data: {
          ...status.data,
          cloneMeta: {
            voiceId,
            voiceNumber: number,
            durationSec: prepared.data.durationSec,
            promptAligned: aligned.aligned,
            previewOk,
            previewError,
            previewBase64,
            auxClips: prepared.data.auxPaths.length,
          },
        },
      }
    },

    async learnVoice(source, onProgress) {
      if (trainingVoiceId) return failure('Đang huấn luyện sâu một giọng. Chờ xong rồi học giọng mới.', 'unavailable')
      const body = record(source)
      let filePath = typeof body?.filePath === 'string' ? body.filePath.trim() : ''
      let fileName = typeof body?.fileName === 'string' ? body.fileName : 'sample.wav'
      const customName = typeof body?.name === 'string' ? body.name.trim() : ''
      const continueVoiceId =
        typeof body?.continueVoiceId === 'string' ? body.continueVoiceId.trim() : ''
      if (!customName) return failure('Nhập tên giọng trước khi AI Agent học và lưu.')
      const rawLanguage = body?.language ?? body?.promptLang
      if (rawLanguage !== undefined && !VOICE_LANGUAGES.some((item) => item.id === rawLanguage)) {
        return failure('Ngôn ngữ giọng không được hỗ trợ. Chọn Nhật, Anh, Trung, Hàn hoặc Quảng Đông.')
      }
      let language: JapanesePromptLang = normalizePromptLang(rawLanguage)

      let continueMeta: VoiceMetaFile | null = null
      if (continueVoiceId) {
        const metaPath = join(voiceDir(continueVoiceId), 'meta.json')
        if (!existsSync(metaPath)) return failure('Không tìm thấy giọng để học tiếp.', 'not_found')
        try {
          continueMeta = JSON.parse(readFileSync(metaPath, 'utf8')) as VoiceMetaFile
        } catch {
          return failure('Không đọc được meta giọng để học tiếp.', 'internal')
        }
        const savedLanguage = normalizePromptLang(continueMeta.language)
        const savedName = continueMeta.name.trim()
        if (normalizeVoiceName(customName) !== normalizeVoiceName(savedName)) {
          return failure(
            `Học tiếp phải đúng giọng đã chọn: #${continueMeta.number} «${savedName}» (${voiceLanguageInfo(savedLanguage).label}). Tên «${customName}» không khớp, nên không học để tránh lẫn giọng.`,
          )
        }
        if (rawLanguage !== undefined && normalizePromptLang(rawLanguage) !== savedLanguage) {
          return failure(
            `Giọng #${continueMeta.number} «${savedName}» đang là ${voiceLanguageInfo(savedLanguage).label}. Không đổi sang ${voiceLanguageInfo(normalizePromptLang(rawLanguage)).label} khi học tiếp.`,
          )
        }
        // «Học tiếp» keeps the name and language the voice was created with.
        language = savedLanguage
        if (!filePath && typeof continueMeta.sourceFilePath === 'string') {
          filePath = continueMeta.sourceFilePath.trim()
        }
        if ((!fileName || fileName === 'sample.wav') && continueMeta.sourceFileName) {
          fileName = continueMeta.sourceFileName
        }
      }
      if (!filePath || !existsSync(filePath)) {
        return failure(
          continueVoiceId
            ? 'Thiếu file audio gốc để học tiếp. Chọn lại cùng MP3/WAV rồi bấm «Học tiếp ≥95%».'
            : 'Hãy chọn file MP3/WAV dài (narrate) trước.',
        )
      }
      try {
        const sizeBytes = statSync(filePath).size
        if (sizeBytes > MAX_LEARN_SAMPLE_BYTES) {
          return failure(`File quá lớn (>${Math.round(MAX_LEARN_SAMPLE_BYTES / (1024 * 1024))}MB).`)
        }
      } catch {
        return failure('Không đọc được kích thước file mẫu.')
      }

      const nameConflict = findVoiceNameConflict(customName, language, continueVoiceId || undefined)
      if (nameConflict) return failure(duplicateNameMessage(nameConflict))

      if (continueVoiceId && continueMeta) {
        const owner = listVoicesFromDisk().find(
          (voice) =>
            voice.id !== continueVoiceId &&
            typeof voice.sourceFilePath === 'string' &&
            resolve(voice.sourceFilePath).toLowerCase() === resolve(filePath).toLowerCase(),
        )
        if (owner) {
          return failure(
            `File này là audio gốc của giọng #${owner.number} «${owner.name}» (${voiceLanguageInfo(owner.language).label}). Học tiếp giọng #${continueMeta.number} «${continueMeta.name}» phải dùng audio của đúng giọng đó.`,
          )
        }
      }

      // «Học tiếp» may use the same file again or a different one (more material for the same voice).
      const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()
      const sameSourceFile = Boolean(
        continueVoiceId &&
          continueMeta?.sourceFilePath &&
          samePath(filePath, String(continueMeta.sourceFilePath)),
      )

      if (!continueVoiceId || !sameSourceFile) {
        // Fail in seconds — not after hours — when the audio is clearly another language than chosen.
        onProgress?.({
          stage: 'probe',
          current: 0,
          total: 1,
          percent: 1,
          detail: `Kiểm tra audio có đúng ${voiceLanguageInfo(language).label} không…`,
          elapsedSec: 0,
        })
        const probeDuration = await probeAudioDurationSec(filePath)
        const samples = await probeLanguageSamples(filePath, language, probeDuration)
        if (samples) {
          options.logger.info('japanese-voice', 'language probe', { chosen: language, samples })
          const mismatch = languageMismatchFromSamples(language, samples)
          if (mismatch) return failure(mismatch)
        }
      }

      options.logger.info('japanese-voice', 'learn agent started', {
        language,
        file: filePath,
        continueVoiceId: continueVoiceId || null,
      })
      const learnStartedAt = Date.now()
      let sourceDurationHint = await probeAudioDurationSec(filePath)
      const planHint = estimateLearnPlan(sourceDurationHint || 600)
      const wallDeadlineMs = learnStartedAt + planHint.wallMs
      // More rounds so the agent keeps refining until ≥95% (or wall clock).
      const maxRounds = Math.min(12, Math.max(4, Math.ceil((sourceDurationHint || 600) / 600)))
      const excludeSeeks = new Set<number>()
      // Windows already tried only make sense to skip when the SAME file is scanned again.
      if (continueVoiceId && sameSourceFile) {
        const reportPath = join(voiceDir(continueVoiceId), 'learn_report.json')
        if (existsSync(reportPath)) {
          try {
            const prev = JSON.parse(readFileSync(reportPath, 'utf8')) as {
              primary?: { seekSec?: number }
              aux?: Array<{ seekSec?: number }>
              usedSeeks?: number[]
            }
            if (typeof prev.primary?.seekSec === 'number') excludeSeeks.add(prev.primary.seekSec)
            for (const aux of prev.aux ?? []) {
              if (typeof aux.seekSec === 'number') excludeSeeks.add(aux.seekSec)
            }
            for (const seek of prev.usedSeeks ?? []) {
              if (typeof seek === 'number') excludeSeeks.add(seek)
            }
          } catch {
            // ignore corrupt prior report
          }
        }
      }
      // Baseline = how well the SAVED voice scores right now (same metric), so a worse retry never replaces it.
      let baselineScore: number | null = null
      if (continueVoiceId && continueMeta) {
        const savedDir = voiceDir(continueVoiceId)
        const savedRef = join(savedDir, 'ref.wav')
        const savedTuning = continueMeta.tuning ?? null
        if (savedTuning?.metric === LEARN_METRIC && typeof continueMeta.learnMatchScore === 'number') {
          baselineScore = continueMeta.learnMatchScore
        } else if (existsSync(savedRef) && continueMeta.refText?.trim()) {
          onProgress?.({
            stage: 'refine',
            current: 0,
            total: maxRounds,
            percent: 2,
            detail: 'Đo lại giọng đã lưu bằng thước đo mới (cao độ, nhấn nhá, khoảng nghỉ)…',
            elapsedSec: 0,
          })
          const engine = await ensureEngine()
          if (engine.ok) await switchVoiceModel('v2proplus')
          if (engine.ok) {
            const savedAux = ['aux1.wav', 'aux2.wav', 'aux3.wav']
              .map((name) => join(savedDir, name))
              .filter((path) => existsSync(path))
            const spoken = await client.synthesize(engineUrl(), {
              text: continueMeta.refText,
              text_lang: language,
              ref_audio_path: savedRef,
              prompt_text: continueMeta.refText,
              prompt_lang: language,
              top_k: 8,
              top_p: 0.82,
              temperature: 0.55,
              speed_factor: savedTuning?.speedFactor ?? 1,
              fragment_interval: 0.06,
              text_split_method: 'cut0',
              media_type: 'wav',
              streaming_mode: false,
              seed: savedTuning?.seed ?? 20_000,
              aux_ref_audio_paths: savedAux,
              repetition_penalty: 1.65,
              sample_steps: 32,
              super_sampling: true,
              parallel_infer: true,
              batch_size: 1,
            })
            if (spoken.ok) {
              const refPcm = readPcm16(new Uint8Array(readFileSync(savedRef)))
              const genPcm = readPcm16(new Uint8Array(spoken.wav))
              if (refPcm && genPcm) {
                baselineScore = compareVoiceMatch(
                  refPcm.samples,
                  genPcm.samples,
                  refPcm.sampleRate,
                  genPcm.sampleRate,
                ).score
              }
            }
          }
        }
      }
      type LearnedOk = Extract<Awaited<ReturnType<typeof prepareLearnedReferences>>, { ok: true }>['data']
      let bestRound: LearnedOk | null = null
      let lastError: string | null = null

      for (let round = 1; round <= maxRounds; round += 1) {
        if (Date.now() >= wallDeadlineMs) break
        onProgress?.({
          stage: 'refine',
          current: round,
          total: maxRounds,
          percent: Math.min(90, Math.round(((round - 1) / maxRounds) * 88) + 2),
          detail:
            continueVoiceId && round === 1
              ? `Học tiếp giọng đã lưu · tối đa ${maxRounds} vòng đến ≥95%…`
              : round === 1
                ? `Bắt đầu học · tối đa ${maxRounds} vòng đối chiếu đến ≥95%…`
                : `Chưa ≥95% — học lại vòng ${round}/${maxRounds} (bỏ cửa sổ đã thử)…`,
          matchScore: bestRound?.report.matchScore,
          bestOverall: bestRound?.report.primary.scores.overall,
          elapsedSec: Math.round((Date.now() - learnStartedAt) / 1000),
          etaSec: Math.max(0, Math.round((wallDeadlineMs - Date.now()) / 1000)),
          round,
          maxRounds,
        })

        const learnedRound = await prepareLearnedReferences(filePath, onProgress, {
          round,
          maxRounds,
          excludeSeeks,
          wallDeadlineMs,
          sourceDurationSec: sourceDurationHint || undefined,
          language,
        })
        if (!learnedRound.ok) {
          lastError = learnedRound.error.message
          options.logger.warn('japanese-voice', 'learn round failed', { round, message: lastError })
          if (bestRound) break
          continue
        }
        sourceDurationHint = learnedRound.data.sourceDurationSec
        for (const seek of learnedRound.data.usedSeeks) excludeSeeks.add(seek)

        if (!bestRound || learnedRound.data.report.matchScore > bestRound.report.matchScore) {
          if (bestRound) {
            rmSync(bestRound.path, { force: true })
            bestRound.auxPaths.forEach((path) => rmSync(path, { force: true }))
            if (bestRound.previewScratch) rmSync(bestRound.previewScratch, { force: true })
          }
          bestRound = learnedRound.data
        } else {
          rmSync(learnedRound.data.path, { force: true })
          learnedRound.data.auxPaths.forEach((path) => rmSync(path, { force: true }))
          if (learnedRound.data.previewScratch) rmSync(learnedRound.data.previewScratch, { force: true })
        }

        if (bestRound.report.verified) {
          options.logger.info('japanese-voice', 'learn verified', {
            round,
            matchScore: bestRound.report.matchScore,
          })
          break
        }
      }

      if (!bestRound) {
        return failure(lastError || 'AI Agent không hoàn tất được vòng học nào. Thử file rõ hơn hoặc Clone tay.')
      }
      const learned = { ok: true as const, data: bestRound }

      // «Học tiếp» that did not beat the saved voice: keep the saved audio, only apply the new name.
      if (
        continueVoiceId &&
        continueMeta &&
        baselineScore !== null &&
        learned.data.report.matchScore <= baselineScore &&
        existsSync(join(voiceDir(continueVoiceId), 'ref.wav'))
      ) {
        const attempt = learned.data
        rmSync(attempt.path, { force: true })
        attempt.auxPaths.forEach((path) => rmSync(path, { force: true }))
        if (attempt.previewScratch) rmSync(attempt.previewScratch, { force: true })
        const keptDir = voiceDir(continueVoiceId)
        const keptMeta: VoiceMetaFile = {
          ...continueMeta,
          name: continueMeta.name,
          learnMatchScore: baselineScore,
          updatedAt: now().toISOString(),
        }
        writeFileSync(join(keptDir, 'meta.json'), JSON.stringify(keptMeta, null, 2), 'utf8')
        const keptIndex = readLibraryIndex()
        keptIndex.voices = [...listVoicesFromDisk().filter((item) => item.id !== continueVoiceId), keptMeta]
        keptIndex.selectedId = continueVoiceId
        writeLibraryIndex(keptIndex)
        const keptSync = syncMasterFromVoice(continueVoiceId)
        if (!keptSync.ok) return keptSync
        let keptReport: VoiceLearnReport = attempt.report
        try {
          const savedReport = JSON.parse(readFileSync(join(keptDir, 'learn_report.json'), 'utf8')) as VoiceLearnReport
          keptReport = { ...savedReport, matchScore: baselineScore }
        } catch {
          // fall back to the attempt report
        }
        const keptPreview = join(keptDir, 'preview.wav')
        let keptPreviewBase64: string | null = null
        try {
          if (existsSync(keptPreview)) {
            const bytes = readFileSync(keptPreview)
            if (bytes.byteLength > 0 && bytes.byteLength <= 12_000_000) keptPreviewBase64 = bytes.toString('base64')
          }
        } catch {
          keptPreviewBase64 = null
        }
        const keptDetail = `Lần học này ${formatVoiceLearnScore(attempt.report.matchScore)} chưa vượt bản đã lưu ${formatVoiceLearnScore(baselineScore)} — giữ bản đã lưu.`
        onProgress?.({
          stage: 'done',
          current: 1,
          total: 1,
          percent: 100,
          detail: keptDetail,
          bestOverall: keptReport.primary.scores.overall,
          matchScore: baselineScore,
          elapsedSec: Math.round((Date.now() - learnStartedAt) / 1000),
          etaSec: 0,
          round: maxRounds,
          maxRounds,
        })
        const keptStatus = await buildStatus()
        if (!keptStatus.ok) return keptStatus
        return {
          ok: true,
          data: {
            ...keptStatus.data,
            cloneMeta: {
              voiceId: continueVoiceId,
              voiceNumber: continueMeta.number,
              durationSec: continueMeta.refDurationSec ?? attempt.durationSec,
              promptAligned: true,
              previewOk: Boolean(keptPreviewBase64),
              previewError: null,
              previewBase64: keptPreviewBase64,
              learned: true,
              auxClips: ['aux1.wav', 'aux2.wav', 'aux3.wav'].filter((name) => existsSync(join(keptDir, name))).length,
              learnOverall: keptReport.primary.scores.overall,
              learnImproved: false,
              learnPreviousScore: baselineScore,
              learnAttemptScore: attempt.report.matchScore,
            },
            learnReport: { ...keptReport, elapsedSec: Math.round((Date.now() - learnStartedAt) / 1000) },
          },
        }
      }

      onProgress?.({
        stage: 'clone',
        current: 0,
        total: 1,
        percent: 94,
        detail: learned.data.report.verified
          ? 'Đã đạt ngưỡng — đang khóa giọng vào thư viện…'
          : 'Hết vòng học — khóa bản khớp cao nhất vào thư viện…',
        bestOverall: learned.data.report.primary.scores.overall,
        matchScore: learned.data.report.matchScore,
        elapsedSec: Math.round((Date.now() - learnStartedAt) / 1000),
        etaSec: 8,
        round: maxRounds,
        maxRounds,
      })

      const index = readLibraryIndex()
      const reuse = Boolean(continueVoiceId && continueMeta && existsSync(voiceDir(continueVoiceId)))
      const number = reuse ? continueMeta!.number : allocateVoiceNumber(index)
      const voiceId = reuse ? continueVoiceId : `voice_${String(number).padStart(3, '0')}`
      const dir = voiceDir(voiceId)
      mkdirSync(dir, { recursive: true })
      // Stage the new reference first: a failure here must leave an existing saved voice untouched.
      const slotRef = join(dir, 'ref.wav')
      const stagedRef = join(dir, 'ref.new.wav')
      rmSync(stagedRef, { force: true })
      if (!moveOrCopyAudio(learned.data.path, stagedRef)) {
        rmSync(stagedRef, { force: true })
        if (!reuse) rmSync(dir, { recursive: true, force: true })
        return failure('Không lưu được file giọng đã học (ref.wav). Hãy chạy AI Agent lại.')
      }
      // Drop previous aux so stale clips do not stick after a continue pass.
      for (const stale of ['aux1.wav', 'aux2.wav', 'aux3.wav']) {
        rmSync(join(dir, stale), { force: true })
      }
      try {
        renameSync(stagedRef, slotRef)
      } catch {
        copyFileSync(stagedRef, slotRef)
        rmSync(stagedRef, { force: true })
      }
      let auxSaved = 0
      learned.data.auxPaths.forEach((auxPath, indexAux) => {
        const target = join(dir, `aux${indexAux + 1}.wav`)
        if (moveOrCopyAudio(auxPath, target)) auxSaved += 1
        else rmSync(auxPath, { force: true })
      })
      writeFileSync(join(dir, 'ref.txt'), learned.data.transcript, 'utf8')
      writeFileSync(
        join(dir, 'learn_report.json'),
        JSON.stringify(
          {
            ...learned.data.report,
            auxSaved,
            maxRounds,
            usedSeeks: [...excludeSeeks, ...learned.data.usedSeeks],
            continuedFrom: continueVoiceId || null,
          },
          null,
          2,
        ),
        'utf8',
      )

      const stamp = now().toISOString()
      const voice: VoiceMetaFile = {
        id: voiceId,
        number,
        name: continueMeta?.name.trim() || customName,
        sourceFileName: basename(fileName || filePath),
        sourceFilePath: filePath,
        learnMatchScore: learned.data.report.matchScore,
        learnVerified: learned.data.report.verified,
        refDurationSec: learned.data.durationSec,
        refText: learned.data.transcript,
        sourceTranscript: learned.data.transcript,
        promptLang: learned.data.promptLang,
        language,
        tuning: learned.data.tuning,
        createdAt: reuse && continueMeta?.createdAt ? continueMeta.createdAt : stamp,
        updatedAt: stamp,
        hasPreview: false,
      }
      writeFileSync(join(dir, 'meta.json'), JSON.stringify(voice, null, 2), 'utf8')
      if (!reuse) index.nextNumber = number + 1
      index.voices = [...listVoicesFromDisk().filter((item) => item.id !== voiceId), voice]
      index.selectedId = voiceId
      writeLibraryIndex(index)

      const synced = syncMasterFromVoice(voiceId)
      if (!synced.ok) return synced

      onProgress?.({
        stage: 'crosscheck',
        current: 1,
        total: 1,
        percent: 97,
        detail: 'Đang lưu kết quả đối chiếu tự động…',
        bestOverall: learned.data.report.primary.scores.overall,
        matchScore: learned.data.report.matchScore,
        elapsedSec: learned.data.report.elapsedSec,
        etaSec: 3,
      })

      let previewOk = false
      let previewError: string | null = null
      let previewBase64: string | null = null
      const previewPath = join(dir, 'preview.wav')
      if (learned.data.previewScratch && existsSync(learned.data.previewScratch)) {
        try {
          copyFileSync(learned.data.previewScratch, previewPath)
          copyFileSync(previewPath, join(masterDir, 'preview.wav'))
          const master = readMaster()
          writeMaster({
            ...master,
            previewPath: join(masterDir, 'preview.wav'),
            updatedAt: now().toISOString(),
            selectedVoiceId: voiceId,
          })
          voice.hasPreview = true
          voice.updatedAt = now().toISOString()
          writeFileSync(join(dir, 'meta.json'), JSON.stringify(voice, null, 2), 'utf8')
          const bytes = readFileSync(previewPath)
          if (bytes.byteLength > 0 && bytes.byteLength <= 12_000_000) {
            previewBase64 = bytes.toString('base64')
            previewOk = true
          }
        } catch (error) {
          previewError = error instanceof Error ? error.message : 'Không lưu được preview đối chiếu.'
        } finally {
          rmSync(learned.data.previewScratch, { force: true })
        }
      }
      if (!previewOk) {
        const engine = await ensureEngine()
        if (engine.ok) {
          const preview = await synthesizeLocked({
            text: learned.data.transcript,
            mode: 'original',
            speed: 1,
            outputPath: previewPath,
          })
          if (preview.ok) {
            copyFileSync(previewPath, join(masterDir, 'preview.wav'))
            const master = readMaster()
            writeMaster({
              ...master,
              previewPath: join(masterDir, 'preview.wav'),
              updatedAt: now().toISOString(),
              selectedVoiceId: voiceId,
            })
            voice.hasPreview = true
            voice.updatedAt = now().toISOString()
            writeFileSync(join(dir, 'meta.json'), JSON.stringify(voice, null, 2), 'utf8')
            try {
              const bytes = readFileSync(previewPath)
              if (bytes.byteLength > 0 && bytes.byteLength <= 12_000_000) {
                previewBase64 = bytes.toString('base64')
                previewOk = true
              } else {
                previewError = 'File preview quá lớn hoặc rỗng — bấm Nghe thử lại.'
              }
            } catch {
              previewError = 'Không đọc được file preview — bấm Nghe thử lại.'
            }
          } else {
            previewError = preview.error.message
          }
        } else {
          previewError = engine.error.message
        }
      }

      const matchLabel = formatVoiceLearnScore(learned.data.report.matchScore)
      const overallLabel = formatVoiceLearnScore(learned.data.report.primary.scores.overall)
      const totalElapsed = Math.round((Date.now() - learnStartedAt) / 1000)
      const doneDetail = learned.data.report.verified
        ? `Học xong · khớp ${matchLabel} ≥ 95% · nguyên tắc ${overallLabel}`
        : `Chưa đủ 95% · bản tốt nhất ${matchLabel} sau ${maxRounds} vòng (cần ≥ ${formatVoiceLearnScore(VOICE_LEARN_MATCH_TARGET)})`
      onProgress?.({
        stage: 'done',
        current: 1,
        total: 1,
        percent: 100,
        detail: doneDetail,
        bestOverall: learned.data.report.primary.scores.overall,
        matchScore: learned.data.report.matchScore,
        elapsedSec: totalElapsed,
        etaSec: 0,
        round: maxRounds,
        maxRounds,
      })

      await notifyLearnFinished(
        learned.data.report.verified ? 'AI Agent học giọng xong' : 'AI Agent đã lưu bản tốt nhất',
        `${customName}: ${doneDetail}`,
      )

      const status = await buildStatus()
      if (!status.ok) return status
      options.logger.info('japanese-voice', 'learn agent saved', {
        voiceId,
        overall: learned.data.report.primary.scores.overall,
        matchScore: learned.data.report.matchScore,
        verified: learned.data.report.verified,
        aux: auxSaved,
        scanned: learned.data.report.scanned,
        elapsedSec: totalElapsed,
        maxRounds,
      })
      return {
        ok: true,
        data: {
          ...status.data,
          cloneMeta: {
            voiceId,
            voiceNumber: number,
            durationSec: learned.data.durationSec,
            promptAligned: true,
            previewOk,
            previewError,
            previewBase64,
            learned: true,
            auxClips: auxSaved,
            learnOverall: learned.data.report.primary.scores.overall,
            learnImproved: true,
            learnPreviousScore: baselineScore,
          },
          learnReport: {
            ...learned.data.report,
            elapsedSec: totalElapsed,
          },
        },
      }
    },

    async trainVoice(source, onProgress) {
      const body = record(source)
      const voiceId = typeof body?.voiceId === 'string' ? body.voiceId.trim() : ''
      const extra = typeof body?.extraSourcePath === 'string' ? body.extraSourcePath.trim() : ''
      if (!voiceId) return failure('Chưa chọn giọng để huấn luyện.')
      if (trainingVoiceId) return failure('Đang huấn luyện một giọng khác. Chờ xong rồi thử lại.')
      const dir = voiceDir(voiceId)
      const metaPath = join(dir, 'meta.json')
      if (!existsSync(metaPath) || !existsSync(join(dir, 'ref.wav'))) return failure('Không tìm thấy giọng đã lưu.', 'not_found')
      if (extra && !existsSync(extra)) return failure('File audio thêm không tồn tại.')
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as VoiceMetaFile & { finetuneRounds?: number }
      const language = normalizePromptLang(meta.language)
      const previous = usableFinetune(voiceId, meta.finetune)
      const sources = voiceTrainSources([...(previous?.sources ?? []), meta.sourceFilePath], extra || null).filter(
        (path) => existsSync(path),
      )
      if (extra && isAppGeneratedAudio(extra, outputDir)) {
        return failure(
          'File vừa chọn là audio do app tạo ra, không phải bản thu của người nói. Chọn file ghi âm gốc của cùng người đó.',
        )
      }
      if (extra) {
        const owner = listVoicesFromDisk().find(
          (voice) =>
            voice.id !== voiceId &&
            typeof voice.sourceFilePath === 'string' &&
            resolve(voice.sourceFilePath).toLowerCase() === resolve(extra).toLowerCase(),
        )
        if (owner) {
          return failure(
            `File này là audio gốc của giọng #${owner.number} «${owner.name}» (${voiceLanguageInfo(owner.language).label}). Chọn file của đúng giọng #${meta.number} «${meta.name}».`,
          )
        }
        const duration = await probeAudioDurationSec(extra)
        const samples = await probeLanguageSamples(extra, language, duration)
        const mismatch = samples ? languageMismatchFromSamples(language, samples) : null
        if (mismatch) {
          return failure(
            `${mismatch} File thêm phải đúng ${voiceLanguageInfo(language).label} của giọng #${meta.number} «${meta.name}».`,
          )
        }
      }
      if (sources.length === 0) {
        return failure('Không còn file audio gốc của giọng này trên máy. Chọn lại file audio để huấn luyện.')
      }
      const known = new Set((previous?.sources ?? []).map((path) => path.toLowerCase()))
      const hasNewSource = !previous || sources.some((path) => !known.has(path.toLowerCase()))
      const round = Math.max(meta.finetuneRounds ?? 0, previous?.rounds ?? 0) + 1
      const plan = voiceTrainPlan(round, hasNewSource)
      const python = resolveGptSovitsPython(options.dataDir)
      const ffmpegPath = options.settings.get().ffmpegPath?.trim()
      const scriptPath = resolveJapaneseVoiceFile('finetune_voice.py')
      if (!python) return failure('Không tìm thấy Python GPT-SoVITS (venv). Chạy install_voice.bat trước.', 'unavailable')
      if (!ffmpegPath) return failure('Chưa có đường dẫn FFmpeg trong Cài đặt.')
      if (!existsSync(scriptPath)) return failure('Thiếu tools/japanese-voice/finetune_voice.py.', 'unavailable')

      const started = Date.now()
      const report = (percent: number, detail: string) =>
        onProgress?.({
          stage: percent >= 100 ? 'done' : 'train',
          current: Math.round(percent),
          total: 100,
          percent: Math.round(percent),
          detail,
          elapsedSec: Math.round((Date.now() - started) / 1000),
          round,
        })

      trainingVoiceId = voiceId
      const trainRoot = join(dir, 'train')
      const workPath = join(trainRoot, 'work')
      const outPath = join(trainRoot, 'out')
      try {
        const engine = await ensureEngine()
        if (!engine.ok) return engine
        report(1, `Vòng ${round}: chuẩn bị huấn luyện sâu trên GPU…`)
        const packages = await ensureTrainingPackages(python, (detail) => report(1, detail))
        if (!packages.ok) return packages
        const discriminator = await ensureDiscriminator(repoDir, (detail) => report(1, detail))
        if (!discriminator.ok) return discriminator

        rmSync(outPath, { recursive: true, force: true })
        mkdirSync(outPath, { recursive: true })
        const configPath = join(trainRoot, 'config.json')
        writeFileSync(
          configPath,
          JSON.stringify({
            repo: repoDir,
            ffmpeg: ffmpegPath,
            sources,
            lang: language,
            workDir: workPath,
            outDir: outPath,
            expName: voiceId,
            maxSpeechSec: plan.maxSpeechSec,
            sovitsEpochs: plan.sovitsEpochs,
            gptEpochs: plan.gptEpochs,
            holdout: 4,
          }),
          'utf8',
        )
        const toolsDir = dirname(scriptPath)
        const trained = await runFinetuneScript({
          python,
          scriptPath,
          configPath,
          env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
            PYTHONPATH: [join(toolsDir, 'shim'), process.env.PYTHONPATH || ''].filter(Boolean).join(';'),
          },
          onProgress: (line) =>
            report(2 + line.percent * 0.76, `Vòng ${round} · ${plan.sovitsEpochs}/${plan.gptEpochs} epoch — ${line.detail}`),
        })
        rmSync(join(workPath, 'exp'), { recursive: true, force: true })
        if (!trained.ok) return trained
        const holdout = trained.data.holdout.filter((item) => existsSync(item.path)).slice(0, 4)
        if (holdout.length === 0) return failure('Không đủ câu để đánh giá kết quả huấn luyện. Dùng audio dài hơn.')

        // Judge on sentences the model never saw: synthesize their text and compare with the real recording.
        const tempoParams = modeInferenceParams('original', meta.tuning?.speedFactor ?? 1, 'generate')
        const seeds = [1, 4]
        const total = seeds.length * holdout.length
        const scoreReference = async (
          ref: { path: string; text: string; lang: JapanesePromptLang; aux?: string[] },
          label: string,
          from: number,
          span: number,
        ) => {
          let score = 0
          let intonation = 0
          let count = 0
          for (const [seedIndex, seed] of seeds.entries()) {
            for (const [index, clip] of holdout.entries()) {
              const done = seedIndex * holdout.length + index
              report(from + (span * done) / total, `Đánh giá ${label} · câu ${done + 1}/${total}`)
              const spoken = await client.synthesize(engineUrl(), {
                text: clip.text,
                text_lang: language,
                ref_audio_path: ref.path,
                prompt_text: ref.text,
                prompt_lang: ref.lang,
                top_k: tempoParams.top_k,
                top_p: tempoParams.top_p,
                temperature: tempoParams.temperature,
                speed_factor: tempoParams.speed_factor,
                fragment_interval: tempoParams.fragment_interval,
                text_split_method: 'cut0',
                media_type: 'wav',
                streaming_mode: false,
                seed,
                aux_ref_audio_paths: ref.aux && ref.aux.length > 0 ? ref.aux : undefined,
                repetition_penalty: tempoParams.repetition_penalty,
                sample_steps: 8,
                parallel_infer: true,
                batch_size: 1,
              })
              if (!spoken.ok) continue
              const real = readPcm16(new Uint8Array(readFileSync(clip.path)))
              const gen = readPcm16(new Uint8Array(spoken.wav))
              if (!real || !gen) continue
              const matched = compareVoiceMatch(real.samples, gen.samples, real.sampleRate, gen.sampleRate)
              score += matched.score
              intonation += matched.prosody.intonation
              count += 1
            }
          }
          if (count === 0) return null
          const avg = { score: score / count, intonation: intonation / count }
          return { ...avg, objective: voiceTrainObjective(avg.score, avg.intonation) }
        }

        const currentRef = {
          path: join(dir, 'ref.wav'),
          text: meta.refText.trim(),
          lang: normalizePromptLang(meta.promptLang),
        }
        const aux = ['aux1.wav', 'aux2.wav'].map((name) => join(dir, name)).filter((path) => existsSync(path))
        if (!(await switchVoiceModel('v2proplus'))) return failure('Bộ máy giọng không nạp được bản gốc để so sánh.', 'unavailable')
        const baseline = await scoreReference({ ...currentRef, aux }, 'clone hiện tại', 78, 5)
        if (!baseline) return failure('Bộ máy giọng không đọc được câu đánh giá. Thử lại sau khi bộ máy sẵn sàng.', 'unavailable')

        let previousScore: Awaited<ReturnType<typeof scoreReference>> = null
        if (previous) {
          const loaded = await loadWeights(
            `voice:${voiceId}:${previous.trainedAt}`,
            join(dir, previous.gptFile),
            join(dir, previous.sovitsFile),
          )
          if (loaded) {
            previousScore = await scoreReference(
              { path: join(dir, previous.refFile), text: previous.refText, lang: language },
              'bản huấn luyện trước',
              83,
              4,
            )
          }
        }

        const stamp = now().toISOString()
        const newKey = `voice:${voiceId}:${stamp}`
        if (!(await loadWeights(newKey, trained.data.gpt, trained.data.sovits))) {
          return failure('Bộ máy giọng không nạp được bản vừa huấn luyện.', 'unavailable')
        }
        // Reference for the trained model: the saved one, or a whole sentence from the training set.
        type DatasetEntry = { path: string; text: string; sec: number }
        let entries: DatasetEntry[] = []
        try {
          const dataset = JSON.parse(readFileSync(join(workPath, 'dataset.json'), 'utf8')) as { entries?: DatasetEntry[] }
          entries = Array.isArray(dataset.entries) ? dataset.entries : []
        } catch {
          entries = []
        }
        const candidates = referenceCandidates(entries.filter((entry) => existsSync(entry.path)))
          .map((entry) => {
            const pcm = readPcm16(new Uint8Array(readFileSync(entry.path)))
            return { entry, overall: pcm ? scoreVoiceLearnWindow(pcm.samples, pcm.sampleRate).overall : 0 }
          })
          .sort((a, b) => b.overall - a.overall)
          .slice(0, 3)
          .map(({ entry }) => ({ path: entry.path, text: entry.text, lang: language }))
        const refs = [currentRef, ...candidates]
        let best: { ref: (typeof refs)[number]; result: NonNullable<Awaited<ReturnType<typeof scoreReference>>> } | null =
          null
        for (const [index, ref] of refs.entries()) {
          const result = await scoreReference(ref, `model mới · mẫu ${index + 1}/${refs.length}`, 87 + index * 3, 3)
          if (result && (!best || result.objective > best.result.objective)) best = { ref, result }
        }
        if (!best) return failure('Không đánh giá được model mới.', 'unavailable')

        const adopt = shouldAdoptTrainedVoice({
          candidate: best.result.objective,
          baseline: baseline.objective,
          previous: previousScore?.objective ?? null,
        })
        const fresh = JSON.parse(readFileSync(metaPath, 'utf8')) as VoiceMetaFile & { finetuneRounds?: number }
        fresh.finetuneRounds = round
        if (adopt) {
          const stage = (from: string, name: string) => {
            copyFileSync(from, join(dir, `${name}.new`))
            renameSync(join(dir, `${name}.new`), join(dir, name))
          }
          stage(trained.data.gpt, 'trained_gpt.ckpt')
          stage(trained.data.sovits, 'trained_sovits.pth')
          stage(best.ref.path, 'trained_ref.wav')
          fresh.finetune = {
            trainedAt: stamp,
            gptFile: 'trained_gpt.ckpt',
            sovitsFile: 'trained_sovits.pth',
            refFile: 'trained_ref.wav',
            refText: best.ref.text,
            clips: trained.data.clips,
            speechSec: trained.data.speechSec,
            sovitsEpochs: plan.sovitsEpochs,
            gptEpochs: plan.gptEpochs,
            score: best.result.score,
            intonation: best.result.intonation,
            baselineScore: baseline.score,
            baselineIntonation: baseline.intonation,
            sources,
            rounds: round,
          }
          // The files under this key were just replaced; the engine must reload them on next use.
          activeWeightsKey = ''
        } else if (fresh.finetune) {
          fresh.finetune = { ...fresh.finetune, rounds: round }
        }
        fresh.updatedAt = now().toISOString()
        writeFileSync(metaPath, JSON.stringify(fresh, null, 2), 'utf8')
        const index = readLibraryIndex()
        index.voices = listVoicesFromDisk()
        writeLibraryIndex(index)
        options.logger.info('japanese-voice', 'voice trained', {
          voiceId,
          round,
          adopt,
          clips: trained.data.clips,
          baseline: baseline.objective,
          previous: previousScore?.objective ?? null,
          candidate: best.result.objective,
        })
        report(100, adopt ? 'Đã lưu model huấn luyện riêng cho giọng này.' : 'Giữ bản hiện tại (bản mới chưa tốt hơn).')
        const status = await buildStatus()
        if (!status.ok) return status
        return {
          ok: true,
          data: {
            status: status.data,
            improved: adopt,
            round,
            clips: trained.data.clips,
            speechSec: trained.data.speechSec,
            score: best.result.score,
            intonation: best.result.intonation,
            baselineScore: baseline.score,
            baselineIntonation: baseline.intonation,
            previousScore: previousScore?.score ?? null,
          },
        }
      } finally {
        trainingVoiceId = null
        rmSync(outPath, { recursive: true, force: true })
      }
    },

    async selectVoice(source) {
      const body = record(source)
      const id = typeof body?.id === 'string' ? body.id.trim() : ''
      if (!id) return failure('Thiếu id giọng.')
      const synced = syncMasterFromVoice(id)
      if (!synced.ok) return synced
      options.logger.info('japanese-voice', 'voice selected', { id })
      return buildStatus()
    },

    async renameVoice(source) {
      const body = record(source)
      const id = typeof body?.id === 'string' ? body.id.trim() : ''
      const name = typeof body?.name === 'string' ? body.name.trim() : ''
      if (!id) return failure('Thiếu id giọng.')
      if (!name) return failure('Tên giọng không được trống.')
      const metaPath = join(voiceDir(id), 'meta.json')
      if (!existsSync(metaPath)) return failure('Không tìm thấy giọng.', 'not_found')
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as VoiceMetaFile
      const conflict = findVoiceNameConflict(name, normalizePromptLang(meta.language), id)
      if (conflict) return failure(duplicateNameMessage(conflict))
      meta.name = name
      meta.updatedAt = now().toISOString()
      writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8')
      const index = readLibraryIndex()
      index.voices = listVoicesFromDisk()
      writeLibraryIndex(index)
      return buildStatus()
    },

    async deleteVoice(source) {
      const body = record(source)
      const id = typeof body?.id === 'string' ? body.id.trim() : ''
      if (!id) return failure('Thiếu id giọng.')
      const dir = voiceDir(id)
      if (!existsSync(dir)) return failure('Không tìm thấy giọng.', 'not_found')
      const index = readLibraryIndex()
      const wasSelected = index.selectedId === id
      const nextNumber = index.nextNumber
      rmSync(dir, { recursive: true, force: true })
      const remaining = listVoicesFromDisk().filter((voice) => voice.id !== id)
      if (wasSelected) {
        const next = remaining[remaining.length - 1]
        if (next) {
          writeLibraryIndex({ nextNumber, selectedId: next.id, voices: remaining })
          syncMasterFromVoice(next.id)
        } else {
          writeLibraryIndex({ nextNumber, selectedId: null, voices: [] })
          for (const name of readdirSync(masterDir)) {
            rmSync(join(masterDir, name), { force: true, recursive: true })
          }
          writeMaster(emptyMasterVoice())
        }
      } else {
        writeLibraryIndex({ nextNumber, selectedId: index.selectedId, voices: remaining })
      }
      return buildStatus()
    },

    async preview(source) {
      const body = record(source)
      const mode: JapaneseVoiceMode = body?.mode === 'anime' ? 'anime' : 'original'
      const speed = Number(body?.speed ?? 1)
      // Text-to-Speech «Nghe thử» sends its settings; the voice's saved learn preview is left alone then.
      const ttsSettings = body?.settings ? normalizeTtsSettings(body.settings) : null
      const master = requireMaster()
      if (!master.ok) return master
      const voiceLanguage = normalizePromptLang(master.data.language)
      const pastedText = typeof body?.text === 'string' ? body.text.trim() : ''
      if (pastedText && !scriptHasLanguage(pastedText, voiceLanguage)) {
        return failure(
          `Giọng này nói ${voiceLanguageInfo(voiceLanguage).label} nhưng kịch bản không có chữ của ngôn ngữ đó. Chọn đúng giọng hoặc đổi kịch bản.`,
        )
      }
      const requested = pastedText
        ? previewJapaneseExcerpt(pastedText, chunkCharBudget(voiceLanguage, 80), voiceLanguage)
        : master.data.refText.trim() || voiceLanguageInfo(voiceLanguage).sampleText
      const engine = await ensureEngine()
      if (!engine.ok) return engine

      const selectedId = master.data.selectedVoiceId
      if (ttsSettings) {
        mkdirSync(workDir, { recursive: true })
        const ttsPath = join(workDir, 'tts_preview.wav')
        const spokenTts = await synthesizeLocked({
          text: requested,
          mode,
          speed: Number.isFinite(speed) ? speed : 1,
          outputPath: ttsPath,
          settings: ttsSettings,
        })
        if (!spokenTts.ok) return spokenTts
        const pcm = readPcm16(new Uint8Array(readFileSync(ttsPath)))
        if (pcm) {
          let shaped = applyVoiceColor(pcm.samples, pcm.sampleRate, voiceColorById(ttsSettings.voiceColor))
          shaped = applyVoiceEffects(shaped, pcm.sampleRate, normalizeVoiceEffects(ttsSettings.effects))
          writeFileSync(ttsPath, encodeWav(pcm.sampleRate, shaped))
        }
        const ttsBytes = readFileSync(ttsPath)
        if (ttsBytes.byteLength > 12_000_000) return failure('File preview quá lớn để phát trong app.')
        return {
          ok: true,
          data: {
            base64: ttsBytes.toString('base64'),
            durationMs: wavDurationMs(new Uint8Array(ttsBytes)) ?? spokenTts.data.durationHint,
            filePath: ttsPath,
            text: requested,
          },
        }
      }
      const previewPath = selectedId
        ? join(voiceDir(selectedId), 'preview.wav')
        : join(masterDir, 'preview.wav')
      const spoken = await synthesizeLocked({
        text: requested,
        mode,
        speed: Number.isFinite(speed) ? speed : 1,
        outputPath: previewPath,
      })
      if (!spoken.ok) return spoken
      copyFileSync(previewPath, join(masterDir, 'preview.wav'))
      const next = {
        ...master.data,
        previewPath: join(masterDir, 'preview.wav'),
        updatedAt: now().toISOString(),
      }
      writeMaster(next)
      if (selectedId && existsSync(join(voiceDir(selectedId), 'meta.json'))) {
        const meta = JSON.parse(readFileSync(join(voiceDir(selectedId), 'meta.json'), 'utf8')) as VoiceMetaFile
        meta.hasPreview = true
        meta.updatedAt = now().toISOString()
        writeFileSync(join(voiceDir(selectedId), 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
      }
      const bytes = readFileSync(previewPath)
      if (bytes.byteLength > 12_000_000) return failure('File preview quá lớn để phát trong app.')
      return {
        ok: true,
        data: {
          base64: bytes.toString('base64'),
          durationMs: spoken.data.durationHint,
          filePath: previewPath,
          text: requested,
        },
      }
    },

    async playReference(source) {
      const body = record(source)
      const requestedId = typeof body?.id === 'string' ? body.id.trim() : ''
      const master = requireMaster()
      if (!master.ok) return master
      const voiceId = requestedId || master.data.selectedVoiceId
      const refPath = voiceId ? join(voiceDir(voiceId), 'ref.wav') : master.data.refAudioPath
      if (!refPath || !existsSync(refPath)) return failure('Không tìm thấy file mẫu gốc của giọng này.', 'not_found')
      const bytes = readFileSync(refPath)
      if (bytes.byteLength > 12_000_000) return failure('File mẫu quá lớn để phát trong app.')
      return {
        ok: true,
        data: {
          base64: bytes.toString('base64'),
          filePath: refPath,
          voiceId: voiceId ?? null,
        },
      }
    },

    async importScript() {
      const picked = await askOpenPath({
        title: 'Nhập kịch bản TXT',
        filters: [
          { name: 'Text', extensions: ['txt'] },
          { name: 'All files', extensions: ['*'] },
        ],
      })
      if (!picked) return failure('Đã hủy nhập TXT.')
      if (!existsSync(picked)) return failure('File không tồn tại.')
      const sizeBytes = statSync(picked).size
      if (sizeBytes <= 0) return failure('File TXT rỗng.')
      if (sizeBytes > MAX_SCRIPT_BYTES) {
        return failure(`File TXT quá lớn (>${Math.round(MAX_SCRIPT_BYTES / (1024 * 1024))}MB).`)
      }
      const decoded = decodeJapaneseTxt(readFileSync(picked))
      const text = decoded.text.replace(/^\uFEFF/, '').trim()
      if (!text) return failure('File không có nội dung.')
      options.logger.info('japanese-voice', 'script imported', {
        fileName: basename(picked),
        encoding: decoded.encoding,
        chars: Array.from(text).length,
      })
      return {
        ok: true,
        data: { text, fileName: basename(picked), encoding: decoded.encoding },
      }
    },

    async generate(source, onProgress) {
      const report = (progress: JapaneseGenerateProgress) => {
        try {
          onProgress?.(progress)
        } catch {
          // renderer may have closed
        }
      }
      const body = record(source)
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      const mode: JapaneseVoiceMode = body?.mode === 'anime' ? 'anime' : 'original'
      const settings = normalizeTtsSettings({
        model: body?.model,
        voiceColor: body?.voiceColor,
        ...(record(body?.settings) ?? {}),
      })
      const model: JapaneseVoiceModel = settings.model
      const voiceColor = settings.voiceColor
      const speed = Number(body?.speed ?? 1)
      const format: 'wav' | 'mp3' = body?.format === 'wav' ? 'wav' : 'mp3'
      const master = requireMaster()
      if (!master.ok) return master
      // The saved voice decides the language: an English voice reads English, a Korean voice reads Korean…
      const language = normalizePromptLang(master.data.language)
      const languageInfo = voiceLanguageInfo(language)
      if (!text) return failure(`Chưa có kịch bản ${languageInfo.label}.`)
      if (!scriptHasLanguage(text, language)) {
        return failure(
          `Giọng đang chọn nói ${languageInfo.label} nhưng kịch bản không có chữ của ngôn ngữ đó. Chọn đúng giọng hoặc đổi kịch bản.`,
        )
      }
      const engine = await ensureEngine()
      if (!engine.ok) return engine
      if (model === 'v4' && !(await switchVoiceModel('v4'))) {
        return failure('Model v4 chưa có weight hoặc engine từ chối nạp. Chọn v2ProPlus hoặc tải model rồi thử lại.')
      }

      const plan = prepareJapaneseNarration(
        text,
        chunkCharBudget(language, GENERATE_PACK_CHARS),
        GENERATE_PACK_SENTENCES,
        language,
      )
      const { normalized } = plan
      const chunks = mergeShortSentenceChunks(plan.chunks, language)
      if (chunks.length === 0) return failure('Kịch bản rỗng sau khi tách đoạn.')
      report({
        stage: 'queue',
        current: 0,
        total: chunks.length,
        detail: `Đã chia ${chunks.length} câu — đọc lần lượt từng câu.`,
      })

      const jobId = `jtts_${randomUUID()}`
      const jobWork = join(workDir, jobId)
      mkdirSync(jobWork, { recursive: true })
      writeFileSync(join(jobWork, 'script.txt'), normalized, 'utf8')

      type QueueItem = {
        index: number
        text: string
        wav: string
        txt: string
        status: 'queued' | 'done' | 'error'
        durationMs?: number
        error?: string
      }
      const items: QueueItem[] = chunks.map((chunk, index) => {
        const stem = `part_${String(index + 1).padStart(3, '0')}`
        return {
          index: index + 1,
          text: chunk,
          wav: `${stem}.wav`,
          txt: `${stem}.txt`,
          status: 'queued',
        }
      })
      const queuePath = join(jobWork, 'queue.json')
      const writeQueue = (saved: number) => {
        writeFileSync(
          queuePath,
          JSON.stringify({ id: jobId, total: items.length, saved, items }, null, 2),
          'utf8',
        )
      }
      writeQueue(0)

      const partPaths: string[] = []
      try {
        for (let index = 0; index < items.length; index += 1) {
          const item = items[index]
          if (!item) continue
          const partPath = join(jobWork, item.wav)
          const txtPath = join(jobWork, item.txt)
          writeFileSync(txtPath, item.text, 'utf8')
          report({
            stage: 'gpu',
            current: index + 1,
            total: items.length,
            detail: `Đang đọc câu ${index + 1}/${items.length}.`,
          })
          const spoken = await synthesizeLocked({
            text: item.text,
            mode,
            speed: Number.isFinite(speed) ? speed : 1,
            outputPath: partPath,
            purpose: 'generate',
            settings,
          })
          if (!spoken.ok) {
            item.status = 'error'
            item.error = spoken.error.message
            writeQueue(partPaths.length)
            return failure(`Đoạn ${index + 1}/${items.length} lỗi: ${spoken.error.message}`, 'unavailable')
          }
          item.status = 'done'
          item.durationMs = spoken.data.durationHint
          partPaths.push(partPath)
          writeQueue(partPaths.length)
        }

        report({
          stage: 'merge',
          current: partPaths.length,
          total: items.length,
          detail: 'Ghép theo đúng thứ tự, xuất một file…',
        })
        const mergedWav = join(jobWork, 'merged.wav')
        // Pause after each chunk = the speaker's own sentence pause when the chunk ends a sentence,
        // only a breath when it ends mid-sentence.
        const activeTuning = resolveActiveReference()
        const savedPause = activeTuning.ok ? activeTuning.data.tuning?.sentencePauseMs : undefined
        const sentencePause = Math.max(
          GENERATE_MIN_SENTENCE_PAUSE_MS,
          Math.min(GENERATE_MAX_SENTENCE_PAUSE_MS, savedPause ?? GENERATE_DEFAULT_SENTENCE_PAUSE_MS),
        )
        const joinPauses = items.map((item) =>
          /[。！？!?．.…」』”"')）\]]\s*$/u.test(item.text.trim()) ? sentencePause : GENERATE_MERGE_PAUSE_MS,
        )
        const merged = mergeNarrationWavs({
          wavPaths: partPaths,
          outputPath: mergedWav,
          pauseMs: joinPauses,
          trimSilence: true,
          voiceColor,
          effects: settings.effects,
        })
        if (!merged.ok) return failure(merged.message, 'unavailable')

        const fileName = japaneseTtsFileName(now(), format, language)
        const finalPath = join(outputDir, fileName)
        if (format === 'wav') {
          copyFileSync(merged.data.filePath, finalPath)
        } else {
          const converted = await copyOrConvertAudio({
            sourceWav: merged.data.filePath,
            targetPath: finalPath,
            ffmpegPath: options.settings.get().ffmpegPath,
            runFfmpeg: async (ffmpegPath, args, cwd) => options.ffmpeg(ffmpegPath, args, cwd),
          })
          if (!converted.ok) {
            const fallback = join(outputDir, japaneseTtsFileName(now(), 'wav', language))
            copyFileSync(merged.data.filePath, fallback)
            writeFileSync(fallback.replace(/\.[^.]+$/i, '') + '.txt', normalized, 'utf8')
            return failure(`${converted.message} Đã lưu WAV: ${fallback}`, 'unavailable')
          }
        }

        writeFileSync(finalPath.replace(/\.[^.]+$/i, '') + '.txt', normalized, 'utf8')

        const selected = listVoicesFromDisk().find((voice) => voice.id === master.data.selectedVoiceId)
        const job: JapaneseVoiceJob = {
          id: jobId,
          mode,
          speed: Number.isFinite(speed) ? speed : 1,
          language,
          format: existsSync(finalPath) && finalPath.toLowerCase().endsWith('.mp3') ? 'mp3' : 'wav',
          filePath: finalPath,
          fileName: basename(finalPath),
          durationMs: merged.data.durationMs,
          chunkCount: partPaths.length,
          createdAt: now().toISOString(),
          voiceId: master.data.selectedVoiceId,
          voiceNumber: selected?.number ?? null,
          scriptChars: normalizeJapaneseScriptChars(normalized).length,
          expectedDurationMs: Math.round(
            chunks.reduce((sum, chunk) => sum + expectedSpeechSecondsForChunk(chunk, language), 0) * 1000,
          ),
          coverageOk: true,
          overlapOk: true,
          partsSaved: partPaths.length,
        }
        writeFileSync(join(jobsDir, `${jobId}.json`), JSON.stringify(job, null, 2), 'utf8')
        options.logger.info('japanese-voice', 'generated', {
          id: jobId,
          mode,
          chunks: partPaths.length,
          file: finalPath,
          voiceId: job.voiceId,
        })
        report({
          stage: 'done',
          current: partPaths.length,
          total: items.length,
          detail: `Đã ghép ${partPaths.length} đoạn · sẵn sàng xuất một file.`,
        })
        return { ok: true, data: job }
      } finally {
        // keep parts for debugging
      }
    },

    async download(source) {
      const body = record(source)
      const id = typeof body?.id === 'string' ? body.id : ''
      if (!id) return failure('Thiếu id audio.')
      const jobFile = join(jobsDir, `${id}.json`)
      if (!existsSync(jobFile)) return failure('Không tìm thấy file audio.', 'not_found')
      const job = JSON.parse(readFileSync(jobFile, 'utf8')) as JapaneseVoiceJob
      if (!job.filePath || !existsSync(job.filePath)) return failure('File audio đã mất.', 'not_found')

      if (options.askSavePath) {
        const target = await options.askSavePath({
          title: 'Tải audio Voice TTS',
          defaultPath: job.fileName,
          filters: [
            { name: 'Audio', extensions: job.format === 'mp3' ? ['mp3'] : ['wav'] },
            { name: 'WAV', extensions: ['wav'] },
            { name: 'MP3', extensions: ['mp3'] },
          ],
        })
        if (!target) return failure('Đã hủy tải xuống.')
        copyFileSync(job.filePath, target)
        return { ok: true, data: { filePath: target } }
      }
      return { ok: true, data: { filePath: job.filePath } }
    },
  }
}

function trimWavToMaxSeconds(wav: Buffer, maxSec: number): Buffer | null {
  const pcm = readPcm16(new Uint8Array(wav))
  if (!pcm || pcm.sampleRate <= 0) return null
  const maxSamples = Math.floor(pcm.sampleRate * Math.max(1, maxSec))
  if (pcm.samples.length <= maxSamples) return wav
  const sliced = pcm.samples.slice(0, maxSamples)
  const fade = Math.max(1, Math.min(Math.floor(pcm.sampleRate * 0.08), Math.floor(sliced.length / 6)))
  for (let index = 0; index < fade; index += 1) {
    const pos = sliced.length - 1 - index
    sliced[pos] = Math.round((sliced[pos] ?? 0) * (index / fade))
  }
  return Buffer.from(encodeWav(pcm.sampleRate, sliced))
}

function resolveGptSovitsRepoDir(dataDir: string): string {
  const localAppData = process.env.LOCALAPPDATA?.trim()
  if (localAppData) {
    const localRepo = join(localAppData, APP_NAME, 'gpt-sovits', 'repo')
    if (existsSync(join(localRepo, 'api_v2.py'))) return localRepo
  }
  const roamingRepo = join(dataDir, 'gpt-sovits', 'repo')
  if (existsSync(join(roamingRepo, 'api_v2.py'))) return roamingRepo
  const bundledRepo = bundledGptSovitsRepo()
  if (bundledRepo) return bundledRepo
  if (localAppData) return join(localAppData, APP_NAME, 'gpt-sovits', 'repo')
  return roamingRepo
}

function resolveGptSovitsPython(dataDir: string): string | null {
  const localAppData = process.env.LOCALAPPDATA?.trim()
  const candidates = [
    localAppData ? join(localAppData, APP_NAME, 'gpt-sovits', 'venv', 'Scripts', 'python.exe') : '',
    join(dataDir, 'gpt-sovits', 'venv', 'Scripts', 'python.exe'),
    bundledGptSovitsPython() ?? '',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function resolveGptSovitsPythonHidden(dataDir: string): string | null {
  const python = resolveGptSovitsPython(dataDir)
  if (!python) return null
  const pythonw = python.replace(/python\.exe$/i, 'pythonw.exe')
  return existsSync(pythonw) ? pythonw : python
}

function resolveJapaneseVoiceFile(fileName: string): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    join(process.cwd(), 'tools', 'japanese-voice', fileName),
    join(here, '..', '..', 'tools', 'japanese-voice', fileName),
    join(here, '..', '..', '..', 'tools', 'japanese-voice', fileName),
    process.resourcesPath ? join(process.resourcesPath, 'app.asar.unpacked', 'tools', 'japanese-voice', fileName) : '',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0]!
}

function resolveTranscribeScript(): string {
  return resolveJapaneseVoiceFile('transcribe_ref.py')
}

async function runJsonProcess(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; sidecar?: string },
): Promise<Result<Record<string, unknown>>> {
  return await new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
    })
    const chunks: Buffer[] = []
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve(failure('Nhận transcript quá lâu. Thử lại hoặc nhập tay.', 'unavailable'))
    }, options.timeoutMs ?? 120_000)
    child.stdout.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk))
    })
    child.stderr.on('data', (chunk) => {
      stderr += Buffer.from(chunk).toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve(failure(error.message, 'unavailable'))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(chunks).toString('utf8')
      let raw = ''
      if (options.sidecar && existsSync(options.sidecar)) {
        try {
          raw = readFileSync(options.sidecar, 'utf8').trim()
        } catch {
          raw = ''
        }
        try {
          rmSync(options.sidecar, { force: true })
        } catch {
          // ignore
        }
      }
      if (!raw) {
        raw =
          stdout
            .split(/\r?\n/)
            .map((part) => part.trim())
            .filter(Boolean)
            .at(-1) ?? ''
      }
      if (!raw) {
        const message = stderr.trim() || `transcribe exit ${code}`
        resolve(failure(message.replace(/charmap.*/i, 'Lỗi encoding Windows — đã ghi JSON UTF-8.'), 'unavailable'))
        return
      }
      try {
        const parsed = JSON.parse(raw) as { ok?: boolean; message?: string } & Record<string, unknown>
        if (!parsed.ok) {
          resolve(failure(typeof parsed.message === 'string' ? parsed.message : 'ASR thất bại.', 'unavailable'))
          return
        }
        resolve({ ok: true, data: parsed })
      } catch {
        resolve(failure(stderr.trim() || 'ASR trả JSON không hợp lệ.', 'unavailable'))
      }
    })
  })
}

/** Audio this app exported (Japanese_TTS_20261201_160348.mp3) or anything inside its output folder. */
function isAppGeneratedAudio(filePath: string, outputDir: string): boolean {
  const normalized = resolve(filePath).toLowerCase()
  const root = resolve(outputDir).toLowerCase()
  if (normalized === root || normalized.startsWith(`${root}\\`) || normalized.startsWith(`${root}/`)) return true
  return /_tts_\d{8}_\d{6}\.(mp3|wav)$/i.test(basename(filePath))
}

function dirnameSafe(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(0, index) : '.'
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function failure(
  message: string,
  code: 'validation' | 'not_found' | 'unavailable' | 'internal' = 'validation',
): Result<never> {
  return { ok: false, error: { code, message } }
}
