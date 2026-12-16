import type {
  ChapterRecord,
  CharacterRecord,
  ContinuityFinding,
  LoreEntry,
  RelationshipRecord,
  ScenePlan,
  ScenePromptExport,
  SeriesBible,
  StoryBundle,
  StoryEpisode,
  WorldEntry,
} from './story'
import type { PronunciationRecord, SubtitleCue, VoiceCast, VoiceDesk, VoiceSpeaker } from './subtitles'
import type { RenderGap, SceneAssetRecord, SceneDesk } from './scene-files'
import type { AudioInspection, NarrationSegmentRecord, QcFinding, SimilarityReport, StudioConfig, VoiceProfileRecord, VoiceStudioDesk } from './voice-studio'
import type {
  JapaneseGenerateProgress,
  JapanesePromptLang,
  JapaneseVoiceCloneResult,
  JapaneseVoiceEngineStatus,
  JapaneseVoiceJob,
  JapaneseVoiceMode,
  TtsVoiceSettings,
  VoiceLearnProgress,
  VoiceLearnReport,
} from './japanese-voice-tts'
import type {
  SlideshowAspect,
  SlideshowExportProgress,
  SlideshowExportResult,
  SlideshowRecentAudio,
  SlideshowResolution,
  SlideshowSubStyle,
} from './slideshow-export'
import type { SoundEffectDesk, SoundEffectRecord, SoundLibraryProgress } from './sound-effects'

export type { SoundEffectDesk, SoundEffectRecord, SoundLibraryProgress }

export type ProductionStage =
  | 'SCRIPT_ANALYSIS'
  | 'NARRATION_GENERATION'
  | 'IMAGE_PLANNING'
  | 'IMAGE_GENERATION'
  | 'TIMELINE_SYNC'
  | 'VIDEO_RENDER'
  | 'COMPLETED'
  | 'FAILED'
  | 'WAITING_USER_LOGIN'
  | 'WAITING_BUDGET'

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
  status: 'draft' | 'blocked' | 'ready' | 'running' | 'waiting_user_login' | 'waiting_budget' | 'completed' | 'failed'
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
  audioBlockers: string[]
  estimatedMinutes: number
  estimatedImages: number
  characterCount: number
  stageProgress: PipelineStageProgress | null
  canContinue: boolean
}
import type { RenderMix, RenderOutputRecord, RenderProgress } from './video-render'
import type { VoiceTrainResult } from './voice-train'
import type {
  MuseAccountView,
  OpenAiAccountView,
  OpenAiCheck,
  ProviderDesk,
} from './provider-rules'

export type {
  ChapterRecord,
  CharacterRecord,
  ContinuityFinding,
  LoreEntry,
  RelationshipRecord,
  ScenePlan,
  ScenePromptExport,
  SeriesBible,
  StoryBundle,
  StoryEpisode,
  WorldEntry,
} from './story'
export type { PronunciationRecord, SubtitleCue, VoiceCast, VoiceDesk, VoiceSpeaker } from './subtitles'
export type { RenderGap, SceneAssetRecord, SceneDesk, SceneRole } from './scene-files'
export type { RenderMix, RenderOutputRecord, RenderProgress, RenderState } from './video-render'

export const APP_NAME = 'Anime Slideshow Factory'
export const APP_VERSION = '0.1.0'

export type ThemeName = 'dark' | 'light'
export type ProjectStatus = 'draft'
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type JobType = 'system.healthcheck'
export type AssetKind = 'image' | 'video' | 'voice' | 'subtitle' | 'audio'
export type BudgetProvider = 'openai' | 'muse'
export type LedgerDirection = 'debit' | 'credit'

export interface AppError {
  code:
    | 'validation'
    | 'not_found'
    | 'conflict'
    | 'secret_unavailable'
    | 'unsupported'
    | 'unavailable'
    | 'internal'
  message: string
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError }

export interface ProjectRecord {
  id: string
  name: string
  idea: string
  status: ProjectStatus
  createdAt: string
  updatedAt: string
}

export interface EpisodeRecord {
  id: string
  projectId: string
  number: number
  title: string
  createdAt: string
  updatedAt: string
}

export interface SceneRecord {
  id: string
  projectId: string
  episodeId: string | null
  number: number
  title: string
  script: string
  status: string
  createdAt: string
  updatedAt: string
}

export interface AssetRecord {
  id: string
  projectId: string
  sceneId: string | null
  kind: AssetKind
  filePath: string
  createdAt: string
}

export interface ToolCheck {
  name: 'ffmpeg' | 'ffprobe' | 'python' | 'voicevox'
  ok: boolean
  output: string
}

export interface HealthReport {
  checks: ToolCheck[]
  readyForRender: boolean
}

export interface JobRecord {
  id: string
  type: JobType | string
  status: JobStatus
  projectId: string | null
  errorCode: string | null
  errorMessage: string | null
  result: HealthReport | null
  render: RenderProgress | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
  waitCode: string | null
}

export interface LogRecord {
  id: number
  level: 'info' | 'warn' | 'error'
  scope: string
  message: string
  createdAt: string
}

export interface ImageOutputRecord {
  id: string
  jobId: string
  projectId: string
  episodeId: string | null
  chapterId: string | null
  sceneId: string
  provider: BudgetProvider
  model: string
  prompt: string
  imagePath: string
  estimatedCost: number
  actualCost: number
  createdAt: string
  status: string
}

export interface ImageAttemptRecord {
  id: string
  jobId: string
  provider: BudgetProvider
  attempt: number
  code: string
  message: string
  estimatedCost: number | null
  actualCost: number | null
  createdAt: string
}

export interface ProviderHealth {
  provider: BudgetProvider
  available: boolean
  supports: boolean
  login: string | null
  warning: boolean
  reason: string
}

export interface ImageEnqueue {
  job: JobRecord
  deduped: boolean
}

export interface LedgerEntry {
  id: string
  provider: BudgetProvider
  direction: LedgerDirection
  amount: number
  unit: string
  reason: string
  jobId: string | null
  createdAt: string
}

export interface BudgetBucket {
  provider: BudgetProvider | 'images'
  unit: 'USD' | 'credit' | 'image'
  cap: number
  spent: number
  remaining: number
  configured: boolean
  warning: boolean
}

export interface AppSettings {
  theme: ThemeName
  ffmpegPath: string
  ffprobePath: string
  pythonPath: string
  voicevoxUrl: string
  /** Local GPT-SoVITS api_v2 base URL (Japanese Voice TTS). */
  gptSovitsUrl: string
  openaiMonthlyCapUsd: number
  museMonthlyCapCredits: number
  totalMonthlyCapUsd: number
  globalImageCap: number
  openaiImageModel: string
  openaiImageQuality: 'high' | 'medium' | 'low'
  openaiImagePriceUsd: number
  /** Who runs first for image generation. */
  imageProviderMode: 'openai_then_muse' | 'muse_then_openai' | 'openai_only' | 'muse_only'
  museLoginUrl: string
  museLoggedInText: string
  museLoggedOutText: string
  museLastLoggedInAt: string
  dataDir: string
}

export interface SettingsPatch {
  theme?: ThemeName
  ffmpegPath?: string
  ffprobePath?: string
  pythonPath?: string
  voicevoxUrl?: string
  gptSovitsUrl?: string
  openaiMonthlyCapUsd?: number
  museMonthlyCapCredits?: number
  totalMonthlyCapUsd?: number
  globalImageCap?: number
  openaiImageModel?: string
  openaiImageQuality?: 'high' | 'medium' | 'low'
  openaiImagePriceUsd?: number
  imageProviderMode?: 'openai_then_muse' | 'muse_then_openai' | 'openai_only' | 'muse_only'
  museLoginUrl?: string
  museLoggedInText?: string
  museLoggedOutText?: string
  museLastLoggedInAt?: string
}

export interface SettingsEnvelope {
  settings: AppSettings
  openaiKeyStored: boolean
}

export interface DashboardCounts {
  projects: number
  episodes: number
  scenes: number
  images: number
  runningJobs: number
  videos: number
}

export interface DashboardSnapshot {
  counts: DashboardCounts
  openai: BudgetBucket
  muse: BudgetBucket
  recentJobs: JobRecord[]
  recentLogs: LogRecord[]
}

export interface QaItem {
  id: string
  name: string
  status: 'pass' | 'fail'
  detail: string
}

export interface DemoResult {
  projectId: string
  created: boolean
  jobId: string | null
  message: string
}

export interface AsfApi {
  dashboard: {
    get: () => Promise<Result<DashboardSnapshot>>
  }
  projects: {
    list: () => Promise<Result<ProjectRecord[]>>
    create: (input: { name: string; idea: string }) => Promise<Result<ProjectRecord>>
    update: (input: { id: string; name: string; idea: string }) => Promise<Result<ProjectRecord>>
    remove: (id: string) => Promise<Result<{ id: string }>>
  }
  catalog: {
    episodes: () => Promise<Result<EpisodeRecord[]>>
    scenes: () => Promise<Result<SceneRecord[]>>
    assets: () => Promise<Result<AssetRecord[]>>
  }
  jobs: {
    list: () => Promise<Result<JobRecord[]>>
    enqueueHealthcheck: () => Promise<Result<JobRecord>>
    cancel: (id: string) => Promise<Result<JobRecord>>
  }
  images: {
    enqueue: (input: { sceneId: string; prompt: string; chapterId?: string }) => Promise<Result<ImageEnqueue>>
    list: () => Promise<Result<{ outputs: ImageOutputRecord[]; attempts: ImageAttemptRecord[] }>>
    health: () => Promise<Result<ProviderHealth[]>>
    resume: (id: string) => Promise<Result<JobRecord>>
  }
  story: {
    get: (projectId: string) => Promise<Result<StoryBundle>>
    saveSeries: (input: {
      projectId: string
      premise: string
      tone: string
      themes: string
      ending: string
      rules: string
    }) => Promise<Result<SeriesBible>>
    saveWorld: (input: {
      id?: string
      projectId: string
      name: string
      kind: 'place' | 'era' | 'rule'
      description: string
    }) => Promise<Result<WorldEntry>>
    removeWorld: (id: string) => Promise<Result<{ id: string }>>
    saveLore: (input: { id?: string; projectId: string; title: string; body: string }) => Promise<Result<LoreEntry>>
    removeLore: (id: string) => Promise<Result<{ id: string }>>
    saveEpisode: (input: {
      id?: string
      projectId: string
      number: number
      title: string
      summary: string
    }) => Promise<Result<StoryEpisode>>
    saveChapter: (input: {
      id?: string
      projectId: string
      episodeId: string
      number: number
      title: string
      summary: string
    }) => Promise<Result<ChapterRecord>>
    saveCharacter: (input: {
      id?: string
      projectId: string
      name: string
      age: string
      gender: string
      appearance: string
      hairColor: string
      hairStyle: string
      eyes: string
      outfit: string
      accessories: string
      personality: string
      voice: string
      referenceImages: string[]
      negativePrompt: string
      characterLock: boolean
      debutEpisode: number | null
      exitEpisode: number | null
    }) => Promise<Result<CharacterRecord>>
    saveRelationship: (input: {
      id?: string
      projectId: string
      fromId: string
      toId: string
      kind: 'ally' | 'rival' | 'family' | 'mentor' | 'cannot_meet' | 'other'
      note: string
    }) => Promise<Result<RelationshipRecord>>
    removeRelationship: (id: string) => Promise<Result<{ id: string }>>
    saveScene: (input: {
      id?: string
      projectId: string
      episodeId: string
      chapterId: string
      number: number
      title: string
      content: string
      setting: string
      placeId?: string
      timeLabel: string
      timeOrder: number | null
      cast: { characterId: string; outfit: string; hairColor: string }[]
      action: string
      emotion: string
      camera: string
      lighting: string
      imagePrompt: string
      negativePrompt: string
      narration: string
      continuity: { type: string; sceneId: string; prop: string; characterId: string; note: string }[]
      props: { name: string; state: string }[]
    }) => Promise<Result<ScenePlan>>
    check: (projectId: string) => Promise<Result<ContinuityFinding[]>>
    prompts: (projectId: string) => Promise<Result<ScenePromptExport>>
    applyPrompt: (input: { sceneId: string; confirm: boolean }) => Promise<Result<ScenePlan>>
  }
  voice: {
    check: () => Promise<Result<{ version: string; fontInstalled: boolean }>>
    speakers: () => Promise<Result<VoiceSpeaker[]>>
    get: (projectId: string) => Promise<Result<VoiceDesk>>
    saveCast: (input: { projectId: string; styleId: number; speakerName: string; styleName: string }) => Promise<Result<VoiceCast>>
    savePronunciation: (input: { projectId: string; surface: string; pronunciation: string }) => Promise<Result<PronunciationRecord>>
    removePronunciation: (id: string) => Promise<Result<{ id: string }>>
    saveJapanese: (input: { sceneId: string; japanese: string }) => Promise<Result<{ sceneId: string; japanese: string; missingTerms: string[] }>>
    enqueue: (input: { sceneId: string; confirm?: boolean }) => Promise<Result<{ jobId: string; deduped: boolean }>>
    retryFailed: (projectId: string) => Promise<Result<{ jobIds: string[] }>>
    saveCues: (input: { sceneId: string; cues: SubtitleCue[] }) => Promise<Result<SubtitleCue[]>>
    subtitles: (sceneId: string) => Promise<Result<{ srt: string; ass: string }>>
    audio: (sceneId: string) => Promise<Result<{ base64: string; durationMs: number }>>
  }
  scenes: {
    list: () => Promise<Result<SceneAssetRecord[]>>
    desk: (sceneId: string) => Promise<Result<SceneDesk>>
    savePrompt: (input: { sceneId: string; imagePrompt: string; negativePrompt: string }) => Promise<Result<{ sceneId: string }>>
    importImage: (input: { sceneId: string; base64: string }) => Promise<Result<{ id: string }>>
    setImageLock: (input: { sceneId: string; locked: boolean }) => Promise<Result<{ id: string; locked: boolean }>>
    importAudio: (input: { sceneId: string; role: 'music' | 'sfx'; base64: string }) => Promise<Result<{ id: string }>>
    check: (sceneId: string) => Promise<Result<{ ready: boolean; blocking: RenderGap[]; optional: RenderGap[] }>>
    render: (sceneId: string) => Promise<Result<{ jobId: string; deduped: boolean }>>
    image: (sceneId: string) => Promise<Result<{ assetId: string; base64: string }>>
  }
  renders: {
    enqueue: (input: {
      scope: 'scene' | 'chapter' | 'episode' | 'concat'
      id: string
      mix?: RenderMix
    }) => Promise<Result<{ jobId: string; deduped: boolean }>>
    outputs: (projectId: string) => Promise<Result<RenderOutputRecord[]>>
  }
  budget: {
    ledger: () => Promise<Result<LedgerEntry[]>>
  }
  settings: {
    get: () => Promise<Result<SettingsEnvelope>>
    update: (patch: SettingsPatch) => Promise<Result<SettingsEnvelope>>
    detectTools: () => Promise<Result<SettingsEnvelope>>
  }
  secrets: {
    setOpenAiKey: (key: string) => Promise<Result<{ stored: true }>>
    clearOpenAiKey: () => Promise<Result<{ stored: false }>>
  }
  logs: {
    list: () => Promise<Result<LogRecord[]>>
  }
  maintenance: {
    backup: () => Promise<Result<{ file: string }>>
    qa: () => Promise<Result<QaItem[]>>
    demo: () => Promise<Result<DemoResult>>
  }
  providers: {
    get: () => Promise<Result<ProviderDesk>>
    setOpenAiKey: (key: string) => Promise<Result<{ stored: true; keyMask: string }>>
    clearOpenAiKey: () => Promise<Result<{ stored: false }>>
    saveOpenAiConfig: (input: {
      openaiImageModel: string
      openaiImageQuality: 'high' | 'medium' | 'low'
      openaiImagePriceUsd: number
    }) => Promise<Result<OpenAiAccountView>>
    saveImageProviderMode: (
      mode: 'openai_then_muse' | 'muse_then_openai' | 'openai_only' | 'muse_only',
    ) => Promise<Result<ProviderDesk>>
    testOpenAiConnection: () => Promise<Result<OpenAiCheck>>
    testOpenAiImageApi: () => Promise<Result<OpenAiCheck>>
    testOpenAiImageGeneration: () => Promise<Result<OpenAiCheck>>
    openOpenAiKeyPage: () => Promise<Result<{ url: string }>>
    importOpenAiKeyFromClipboard: () => Promise<Result<{ stored: true; keyMask: string }>>
    saveMuseSignals: (input: {
      museLoginUrl: string
      museLoggedInText: string
      museLoggedOutText: string
    }) => Promise<Result<MuseAccountView>>
    openMuseLogin: () => Promise<Result<MuseAccountView>>
    reopenMuseLogin: () => Promise<Result<MuseAccountView>>
    checkMuseLogin: (options?: { show?: boolean }) => Promise<Result<MuseAccountView>>
    clearMuseSession: () => Promise<Result<MuseAccountView>>
  }
  voiceStudio: {
    desk: () => Promise<Result<VoiceStudioDesk>>
    importSample: (input: { fileName: string; base64: string }) => Promise<Result<AudioInspection>>
    prepare: (input: { filePath: string; action: 'denoise' | 'silence' | 'normalize' | 'trim' | 'transcode'; startMs?: number; endMs?: number }) => Promise<Result<AudioInspection>>
    saveConfig: (input: Partial<StudioConfig>) => Promise<Result<StudioConfig>>
    createProfile: (input: {
      name: string
      engine: 'openvoice_v2' | 'voicevox' | 'xtts_v2'
      language: string
      licenseNotes: string
      rights: 'owned' | 'licensed'
      permissionConfirmed: boolean
      samplePaths?: string[]
      speakerId?: number
    }) => Promise<Result<VoiceProfileRecord>>
    approveProfile: (profileId: string) => Promise<Result<VoiceProfileRecord>>
    assignCharacter: (input: { characterId: string; profileId: string }) => Promise<Result<{ characterId: string; profileId: string }>>
    preview: (input: { filePath: string }) => Promise<Result<{ base64: string; peaks: number[]; durationMs: number }>>
    generate: (input: {
      profileId: string
      sceneId?: string
      text: string
      emotion: string
      speed: number
      pauseMs: number
      pitch: number | null
    }) => Promise<Result<NarrationSegmentRecord[]>>
    approve: (segmentId: string) => Promise<Result<NarrationSegmentRecord>>
    retry: (segmentId: string) => Promise<Result<NarrationSegmentRecord>>
    concat: (sceneId: string) => Promise<Result<{ filePath: string; durationMs: number }>>
    quality: (segmentId: string) => Promise<Result<QcFinding[]>>
    compare: (input: { referencePath: string | null; generatedPath: string | null }) => Promise<Result<SimilarityReport>>
  }
  production: {
    get: (projectId: string) => Promise<Result<ProductionDesk>>
    save: (input: {
      projectId: string
      episodeTitle: string
      japaneseScript: string
      narratorProfileId: string | null
      imageCount: number
      imageCountMode?: 'auto' | 'manual'
      subtitlesEnabled?: boolean
      subtitleStyle?: 'cinematic_bold'
    }) => Promise<Result<VideoProduction>>
    start: (projectId: string) => Promise<Result<{ production: VideoProduction; blockers: string[] }>>
    startAudio: (projectId: string) => Promise<Result<{ production: VideoProduction; blockers: string[] }>>
    exportScript: (input: {
      projectId?: string
      episodeTitle?: string
      japaneseScript?: string
    }) => Promise<Result<{ filePath: string }>>
    continueAfterLogin: (projectId: string) => Promise<Result<{ production: VideoProduction; blockers: string[] }>>
  }
  japaneseVoice: {
    status: () => Promise<Result<JapaneseVoiceEngineStatus>>
    pickSample: () => Promise<Result<{ filePath: string; fileName: string; sizeBytes: number }>>
    transcribeSample: (input: {
      filePath: string
      language?: JapanesePromptLang
    }) => Promise<
      Result<{ text: string; language: JapanesePromptLang; durationSec: number; languageWarning?: string | null }>
    >
    clone: (input: {
      filePath?: string
      fileName?: string
      bytesBase64?: string
      transcript: string
      name?: string
      promptLang?: JapanesePromptLang
      /** Language the voice speaks (also the transcript language). */
      language?: JapanesePromptLang
    }) => Promise<Result<JapaneseVoiceCloneResult>>
    learnVoice: (input: {
      filePath?: string
      fileName?: string
      name: string
      /** Language chosen BEFORE learning; saved with the voice. */
      language?: JapanesePromptLang
      /** Update this library slot instead of creating a new voice number. */
      continueVoiceId?: string
    }) => Promise<Result<JapaneseVoiceCloneResult & { learnReport: VoiceLearnReport }>>
    /** Fine-tune the voice on its own recordings (+ an optional extra file); progress via onLearnProgress. */
    trainVoice: (input: { voiceId: string; extraSourcePath?: string }) => Promise<Result<VoiceTrainResult>>
    selectVoice: (input: { id: string }) => Promise<Result<JapaneseVoiceEngineStatus>>
    renameVoice: (input: { id: string; name: string }) => Promise<Result<JapaneseVoiceEngineStatus>>
    deleteVoice: (input: { id: string }) => Promise<Result<JapaneseVoiceEngineStatus>>
    preview: (input?: {
      mode?: JapaneseVoiceMode
      speed?: number
      text?: string
      /** Text-to-Speech settings; when present the voice's saved learn preview is not overwritten. */
      settings?: TtsVoiceSettings
    }) => Promise<
      Result<{ base64: string; durationMs: number; filePath: string; text: string }>
    >
    playReference: (input?: { id?: string }) => Promise<
      Result<{ base64: string; filePath: string; voiceId: string | null }>
    >
    generate: (input: {
      text: string
      mode: JapaneseVoiceMode
      speed?: number
      format?: 'wav' | 'mp3'
      /** Base model: v2proplus (default) or v4. */
      model?: 'v2proplus' | 'v4'
      /** Tone applied after synthesis; the cloned speaker stays the same. */
      voiceColor?: 'natural' | 'deep' | 'warm' | 'light' | 'soft'
      /** Full Text-to-Speech settings (stability, similarity, model, tone, effects). */
      settings?: TtsVoiceSettings
    }) => Promise<Result<JapaneseVoiceJob>>
    importScript: () => Promise<Result<{ text: string; fileName: string; encoding: string }>>
    onGenerateProgress: (listener: (progress: JapaneseGenerateProgress) => void) => () => void
    onLearnProgress: (listener: (progress: VoiceLearnProgress) => void) => () => void
    download: (input: { id: string }) => Promise<Result<{ filePath: string }>>
    startEngine: () => Promise<Result<JapaneseVoiceEngineStatus>>
  }
  slideshow: {
    pickAudio: () => Promise<Result<{ filePath: string; fileName: string; durationMs: number; script: string }>>
    pickAudios: () => Promise<
      Result<{ tracks: Array<{ filePath: string; fileName: string; durationMs: number; script: string }> }>
    >
    pickImages: () => Promise<Result<{ paths: string[]; names: string[] }>>
    pickImageFolder: () => Promise<Result<{ paths: string[]; names: string[] }>>
    pickOutputFolder: () => Promise<Result<{ dir: string; dirName: string }>>
    importScript: () => Promise<Result<{ text: string; fileName: string }>>
    importScripts: () => Promise<Result<{ files: Array<{ fileName: string; text: string }> }>>
    listRecentAudio: () => Promise<Result<SlideshowRecentAudio[]>>
    probeDuration: (input: { filePath: string }) => Promise<Result<{ durationMs: number }>>
    previewClip: (input: {
      audioPath?: string
      audioPaths?: string[]
      imagePaths: string[]
      script: string
      scripts?: string[]
      fontSize: number
      aspect: SlideshowAspect
      subStyle?: SlideshowSubStyle
    }) => Promise<Result<{ filePath: string; base64: string; width: number; height: number; cueCount: number; durationMs: number }>>
    export: (input: {
      audioPath: string
      audioPaths?: string[]
      imagePaths: string[]
      script: string
      scripts?: string[]
      subtitlesEnabled: boolean
      fontSize: number
      speed: number
      resolution: SlideshowResolution
      aspect: SlideshowAspect
      outputDir: string
      subStyle?: SlideshowSubStyle
    }) => Promise<Result<SlideshowExportResult>>
    onExportProgress: (listener: (progress: SlideshowExportProgress) => void) => () => void
  }
  voiceBootstrap: {
    status: () => Promise<Result<VoiceBootstrapStatus>>
    run: (input?: { force?: boolean }) => Promise<Result<VoiceBootstrapStatus>>
    ensure: () => Promise<Result<VoiceBootstrapStatus>>
    listCandidates: () => Promise<Result<VoiceBootstrapStatus>>
    generatePreview: (input: {
      key?: string
      speakerName?: string
      styleName?: string
      params?: Partial<VoicePreviewParams>
    }) => Promise<Result<VoiceBootstrapStatus>>
    selectDefault: (input: {
      key?: string
      speakerName?: string
      styleName?: string
      params?: Partial<VoicePreviewParams>
    }) => Promise<Result<VoiceBootstrapStatus>>
  }
  voiceLibrary: {
    desk: () => Promise<Result<VoiceLibraryDesk>>
    download: (input: { ids: string[] }) => Promise<Result<VoiceLibraryDesk>>
    cancel: (input: { id: string }) => Promise<Result<VoiceLibraryDesk>>
    remove: (input: { id: string }) => Promise<Result<VoiceLibraryDesk>>
  }
  soundEffects: {
    desk: () => Promise<Result<SoundEffectDesk>>
    generate: (input: {
      prompt: string
      durationSec?: number | null
      loop?: boolean
      promptInfluence?: number
      source?: 'local' | 'elevenlabs'
      model?: 'eleven_text_to_sound_v3' | 'eleven_text_to_sound_v2'
      seed?: number
    }) => Promise<Result<SoundEffectRecord>>
    audio: (input: { id: string }) => Promise<Result<{ base64: string; mime: string; peaks: number[] }>>
    setFavorite: (input: { id: string; favorite: boolean }) => Promise<Result<SoundEffectDesk>>
    remove: (input: { id: string }) => Promise<Result<SoundEffectDesk>>
    download: (input: { id: string }) => Promise<Result<{ filePath: string }>>
    setKey: (input: { key: string }) => Promise<Result<SoundEffectDesk>>
    clearKey: () => Promise<Result<SoundEffectDesk>>
    syncLibrary: (input?: { force?: boolean }) => Promise<Result<SoundEffectDesk>>
    setAutoUpdate: (input: { enabled: boolean }) => Promise<Result<SoundEffectDesk>>
    onSyncProgress: (listener: (progress: SoundLibraryProgress) => void) => () => void
  }
}

export interface VoiceLibraryDesk {
  releaseTag: string
  modelDir: string | null
  freeBytes: number | null
  packages: VoiceLibraryPackage[]
  recognizedSpeakers: Array<{
    name: string
    speakerUuid: string
    styles: Array<{ name: string; id: number }>
    libraryId: string | null
    credit: string
    termsUrl: string
    commercialNote: string
  }>
}

export interface VoiceLibraryPackage {
  id: string
  fileName: string
  priority: boolean
  publisher: string
  speakers: Array<{
    name: string
    credit: string
    termsUrl: string
    commercialNote: string
  }>
  version: string
  downloadUrl: string
  sha256: string
  bytes: number
  downloaded: boolean
  filePath: string | null
  recognized: boolean
  recognizedSpeakers: string[]
  status: string
  progress: number
  detail: string
  errorMessage: string | null
  termsHub: string
  modelLicenseUrl: string
}

export interface VoicePreviewParams {
  speedScale: number
  pitchScale: number
  intonationScale: number
  volumeScale: number
  pauseSec: number
}

export interface VoiceCandidateStatus {
  key: string
  name: string
  styleName: string | null
  styleId: number | null
  speakerUuid: string | null
  available: boolean
  message: string | null
  credit: string
  licenseNote: string
  previewPath: string | null
  previewBase64: string | null
  previewValid: boolean
  durationMs: number | null
  selected: boolean
}

export interface VoiceBootstrapStatus {
  stage: string
  detail: string
  progress: number
  installed: boolean
  ready: boolean
  engineVersion: string
  installDir: string
  speakerName: string
  styleName: string
  speakerId: number | null
  previewPath: string | null
  previewBase64: string | null
  errorMessage: string | null
  updatedAt: string
  previewText: string
  params: VoicePreviewParams
  candidates: VoiceCandidateStatus[]
  credit: string | null
}
