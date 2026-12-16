import { join } from 'node:path'
import { listLedger } from './budget'
import { writeDatabaseBackup } from './backup'
import { createDemoService, type DemoResult } from './demo'
import { createProductionQa, type QaHost, type QaItem } from './production-qa'
import { createCatalogService, type CatalogService } from './catalog'
import { createDashboardService, type DashboardService } from './dashboard'
import { openDatabase, type AppDatabase } from './db'
import { createJobService, type JobService } from './jobs'
import { createLogger, type Logger } from './logger'
import type { EnvironmentProbe } from './probe'
import { createProjectService, type ProjectService } from './projects'
import { createStoryService, type StoryService } from './story'
import { createVoiceEngine, type VoiceEngine } from './voice-engine'
import { createVoicevoxClient } from './voicevox'
import type { VoicevoxClient } from './voicevox'
import { createFfmpegRunner, createSceneLibrary, type FfmpegRunner, type SceneLibrary } from './scene-library'
import type { SecretStore } from './secrets'
import { createSettingsService, type SettingsService } from './settings'
import { createProviderService, type ProviderService } from './provider-service'
import { createImageOrchestrator, type ImageOrchestrator } from './image-orchestrator'
import { createImageDownloader, type ImageDownloader } from './image-files'
import { createMuseImageGenerator, createOpenAiImageGenerator, type ImageGenerator } from './image-generator'
import { loadImageRouting } from './load-routing'
import type { ImageRoutingConfig } from '../shared/image-routing'
import type { Result } from '../shared/types'
import type { MuseLoginStatus } from '../shared/provider-rules'
import { createIdleMuseBrowser, type MuseBrowserPort } from './muse-port'
import { createIdleOpenAiKeyBrowser, type OpenAiKeyBrowser } from './openai-browser'
import { createOpenAiHttp, type OpenAiHttp } from './openai-http'
import { createProductionService } from './production'
import { createJapaneseVoiceTtsService } from './japanese-voice-tts'
import { createSlideshowExportService } from './slideshow-export'
import { createSoundEffectService } from './sound-effects'
import type { GptSovitsClient } from './gpt-sovits-client'
import { createVoiceBootstrapService } from './voice-bootstrap'
import { createVoiceLibraryService, findVoicevoxModelDir } from './voice-library'
import { createVoiceStudio } from './voice-studio'

export interface AppContext {
  db: AppDatabase
  logger: Logger
  secrets: SecretStore
  settings: SettingsService
  projects: ProjectService
  story: StoryService
  catalog: CatalogService
  jobs: JobService
  dashboard: DashboardService
  providers: ProviderService
  images: ImageOrchestrator
  voice: VoiceEngine
  voiceStudio: ReturnType<typeof createVoiceStudio>
  production: ReturnType<typeof createProductionService>
  voiceBootstrap: ReturnType<typeof createVoiceBootstrapService>
  voiceLibrary: ReturnType<typeof createVoiceLibraryService>
  japaneseVoice: ReturnType<typeof createJapaneseVoiceTtsService>
  slideshow: ReturnType<typeof createSlideshowExportService>
  soundEffects: ReturnType<typeof createSoundEffectService>
  scenes: SceneLibrary
  ledger: () => ReturnType<typeof listLedger>
  maintenance: {
    backup: () => Promise<Result<{ file: string }>>
    qa: () => Promise<Result<QaItem[]>>
    demo: () => Result<DemoResult>
  }
  dispose: () => void
}

export async function createAppContext(options: {
  databasePath: string
  logFilePath: string
  dataDir: string
  secretStore: SecretStore
  probe: EnvironmentProbe
  locateTool: (name: string) => Promise<string | null>
  detectTools: boolean
  autoStartJobs: boolean
  openai?: OpenAiHttp
  muse?: MuseBrowserPort
  openaiBrowser?: OpenAiKeyBrowser
  readClipboard?: () => string
  routingPath?: string | null
  routing?: ImageRoutingConfig
  openaiImages?: ImageGenerator
  museImages?: ImageGenerator
  downloadImage?: ImageDownloader
  museSession?: () => MuseLoginStatus
  voicevox?: VoicevoxClient
  fontInstalled?: () => boolean
  ffmpeg?: FfmpegRunner
  host?: QaHost
  voiceCommand?: (command: string, args: string[]) => Promise<{ ok: boolean; output: string }>
  voicePython?: (python: string, script: string, payload: unknown) => Promise<{ ok: boolean; output: string }>
  voiceScriptPath?: string
  voiceFemaleCatalogPath?: string
  voiceAudiobookCandidatesPath?: string
  voiceLibrariesPath?: string
  voiceAllowPackageInstall?: boolean
  askSavePath?: import('./production').AskSavePath
  askOpenPath?: import('./japanese-voice-tts').AskOpenPath
  gptSovitsClient?: GptSovitsClient
  japaneseVoiceTranscribe?: import('./japanese-voice-tts').JapaneseVoiceTranscribeFn
}): Promise<AppContext> {
  const db = openDatabase(options.databasePath)
  const logger = createLogger(db, options.logFilePath)
  try {
    const saved = await writeDatabaseBackup(db, join(options.dataDir, 'backups'))
    logger.info('backup', `Đã sao lưu database: ${saved.file}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không sao lưu được database.'
    logger.error('backup', message)
  }
  const settings = createSettingsService(
    db,
    logger,
    options.secretStore,
    options.dataDir,
    options.locateTool,
  )
  if (options.detectTools) await settings.detectTools(false)
  const projects = createProjectService(db, logger)
  const story = createStoryService(db, logger)
  const catalog = createCatalogService(db)
  const routing = options.routing ?? loadImageRouting(options.routingPath ?? null)
  const musePort = options.muse ?? createIdleMuseBrowser()
  const providers = createProviderService({
    db,
    settings,
    secrets: options.secretStore,
    logger,
    openai: options.openai ?? createOpenAiHttp(),
    muse: musePort,
    openaiBrowser: options.openaiBrowser ?? createIdleOpenAiKeyBrowser(),
    readClipboard: options.readClipboard,
  })
  let schedule = () => {}
  const scenes = createSceneLibrary({
    db,
    logger,
    dataDir: options.dataDir,
    settings,
    ffmpeg: options.ffmpeg,
    autoStart: options.autoStartJobs,
    schedule: () => schedule(),
  })
  const voiceClient = options.voicevox ?? createVoicevoxClient(() => settings.get().voicevoxUrl)
  const voiceStudio = createVoiceStudio({
    db,
    logger,
    dataDir: options.dataDir,
    settings,
    voicevox: voiceClient,
    ffmpeg: options.ffmpeg,
    commandRunner: options.voiceCommand,
    pythonRunner: options.voicePython,
    scriptPath: options.voiceScriptPath,
    publishVoice: (info) => scenes.publishVoice(info),
  })
  const voice = createVoiceEngine({
    db,
    logger,
    dataDir: options.dataDir,
    client: voiceClient,
    fontInstalled: options.fontInstalled,
    autoStart: options.autoStartJobs,
    schedule: () => schedule(),
    publishVoice: (info) => scenes.publishVoice(info),
  })
  const images = createImageOrchestrator({
    db,
    settings,
    secrets: options.secretStore,
    logger,
    config: routing,
    openai: options.openaiImages ?? createOpenAiImageGenerator(routing),
    muse: options.museImages ?? createMuseImageGenerator(options.muse ? musePort : undefined),
    download: options.downloadImage ?? createImageDownloader(),
    museSession: options.museSession ?? (() => providers.get().muse.status),
    autoStart: options.autoStartJobs,
    schedule: () => schedule(),
    imageLocked: (sceneId) => scenes.imageLocked(sceneId),
    publishImage: (info) => scenes.publishGeneratedImage(info),
  })
  const jobs = createJobService({
    db,
    logger,
    settings,
    probe: options.probe,
    autoStart: options.autoStartJobs,
    runImage: (jobId) => images.run(jobId),
    runVoice: (jobId) => voice.run(jobId),
    runScene: (jobId) => scenes.runRender(jobId),
  })
  schedule = () => {
    void jobs.settle()
  }
  const dashboard = createDashboardService({
    db,
    settings,
    jobs,
    logger,
    catalog,
    warningRatio: routing.budget.warningRatio,
  })
  const recoveredJobs = images.recoverInterrupted()
  if (options.autoStartJobs) void jobs.settle()
  logger.info('app', 'database ready')
  const host = options.host ?? {
    electron: typeof process.versions.electron === 'string' ? process.versions.electron : null,
    userData: options.dataDir,
    execPath: process.execPath,
    previousCleanShutdown: null,
  }
  const ffmpegRunner = options.ffmpeg ?? createFfmpegRunner()
  const askSavePath =
    options.askSavePath ??
    (async (dialogOptions) => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showSaveDialog(parent ?? undefined, {
        title: dialogOptions.title,
        defaultPath: dialogOptions.defaultPath,
        filters: dialogOptions.filters,
      })
      if (result.canceled || !result.filePath) return null
      return result.filePath
    })
  const qa = createProductionQa({
    db,
    settings,
    secrets: options.secretStore,
    providers,
    voice,
    routing,
    ffmpeg: ffmpegRunner,
    dataDir: options.dataDir,
    databasePath: options.databasePath,
    logFilePath: options.logFilePath,
    recoveredJobs,
    host,
  })
  const demo = createDemoService({ dataDir: options.dataDir, projects, story, scenes })
  const production = createProductionService({
    db,
    logger,
    dataDir: options.dataDir,
    voiceDesk: () => voiceStudio.desk(),
    story,
    voice,
    images,
    scenes,
    jobs,
    hasOpenAiKey: () => Boolean(options.secretStore.read('openai')),
    askSavePath,
    runFfmpeg: async (ffmpegPath, args, cwd) => ffmpegRunner(ffmpegPath, args, cwd),
  })
  if (options.autoStartJobs) production.resumeInterrupted()
  const voiceBootstrap = createVoiceBootstrapService({
    db,
    logger,
    dataDir: options.dataDir,
    voicevoxUrl: () => settings.get().voicevoxUrl,
    femaleCatalogPath: options.voiceFemaleCatalogPath ?? join(process.cwd(), 'config', 'voicevox_female_speakers.json'),
    audiobookCandidatesPath:
      options.voiceAudiobookCandidatesPath ?? join(process.cwd(), 'config', 'voicevox_audiobook_candidates.json'),
    voicevox: voiceClient,
    allowPackageInstall: options.voiceAllowPackageInstall ?? !options.voicevox,
  })
  const voiceLibrary = createVoiceLibraryService({
    db,
    logger,
    dataDir: options.dataDir,
    catalogPath: options.voiceLibrariesPath ?? join(process.cwd(), 'config', 'voicevox_voice_libraries.json'),
    findModelDir: () => findVoicevoxModelDir(options.dataDir),
    restartEngine: async () => {
      const result = await voiceBootstrap.restartEngine()
      if (!result.ok) return result
      return { ok: true, data: true }
    },
    voicevox: voiceClient,
  })
  const japaneseVoice = createJapaneseVoiceTtsService({
    dataDir: options.dataDir,
    logger,
    settings,
    ffmpeg: ffmpegRunner,
    client: options.gptSovitsClient,
    transcribeRef: options.japaneseVoiceTranscribe,
    askSavePath,
    askOpenPath: options.askOpenPath,
  })
  const slideshow = createSlideshowExportService({
    dataDir: options.dataDir,
    logger,
    settings,
    ffmpeg: ffmpegRunner,
    askSavePath,
    askOpenPath: options.askOpenPath,
  })
  const soundEffects = createSoundEffectService({
    dataDir: options.dataDir,
    logger,
    secrets: options.secretStore,
    askSavePath,
  })

  return {
    db,
    logger,
    secrets: options.secretStore,
    settings,
    projects,
    story,
    catalog,
    jobs,
    dashboard,
    providers,
    images,
    voice,
    voiceStudio,
    production,
    voiceBootstrap,
    voiceLibrary,
    japaneseVoice,
    slideshow,
    soundEffects,
    scenes,
    ledger: () => listLedger(db),
    maintenance: {
      async backup() {
        try {
          const saved = await writeDatabaseBackup(db, join(options.dataDir, 'backups'))
          logger.info('backup', `Đã sao lưu database: ${saved.file}`)
          return { ok: true, data: saved }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Không sao lưu được database.'
          logger.error('backup', message)
          return { ok: false, error: { code: 'internal', message } }
        }
      },
      async qa() {
        return { ok: true, data: await qa.run() }
      },
      demo() {
        return demo.create()
      },
    },
    dispose() {
      voiceBootstrap.stopOwned()
      db.close()
    },
  }
}
