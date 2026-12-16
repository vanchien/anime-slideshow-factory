import { contextBridge, ipcRenderer } from 'electron'
import type { AsfApi } from '../shared/types'

const api: AsfApi = {
  dashboard: {
    get: () => ipcRenderer.invoke('dashboard:get'),
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (input) => ipcRenderer.invoke('projects:create', input),
    update: (input) => ipcRenderer.invoke('projects:update', input),
    remove: (id) => ipcRenderer.invoke('projects:remove', id),
  },
  story: {
    get: (projectId) => ipcRenderer.invoke('story:get', projectId),
    saveSeries: (input) => ipcRenderer.invoke('story:saveSeries', input),
    saveWorld: (input) => ipcRenderer.invoke('story:saveWorld', input),
    removeWorld: (id) => ipcRenderer.invoke('story:removeWorld', id),
    saveLore: (input) => ipcRenderer.invoke('story:saveLore', input),
    removeLore: (id) => ipcRenderer.invoke('story:removeLore', id),
    saveEpisode: (input) => ipcRenderer.invoke('story:saveEpisode', input),
    saveChapter: (input) => ipcRenderer.invoke('story:saveChapter', input),
    saveCharacter: (input) => ipcRenderer.invoke('story:saveCharacter', input),
    saveRelationship: (input) => ipcRenderer.invoke('story:saveRelationship', input),
    removeRelationship: (id) => ipcRenderer.invoke('story:removeRelationship', id),
    saveScene: (input) => ipcRenderer.invoke('story:saveScene', input),
    check: (projectId) => ipcRenderer.invoke('story:check', projectId),
    prompts: (projectId) => ipcRenderer.invoke('story:prompts', projectId),
    applyPrompt: (input) => ipcRenderer.invoke('story:applyPrompt', input),
  },
  catalog: {
    episodes: () => ipcRenderer.invoke('catalog:episodes'),
    scenes: () => ipcRenderer.invoke('catalog:scenes'),
    assets: () => ipcRenderer.invoke('catalog:assets'),
  },
  jobs: {
    list: () => ipcRenderer.invoke('jobs:list'),
    enqueueHealthcheck: () => ipcRenderer.invoke('jobs:enqueueHealthcheck'),
    cancel: (id) => ipcRenderer.invoke('jobs:cancel', id),
  },
  images: {
    enqueue: (input) => ipcRenderer.invoke('images:enqueue', input),
    list: () => ipcRenderer.invoke('images:list'),
    health: () => ipcRenderer.invoke('images:health'),
    resume: (id) => ipcRenderer.invoke('images:resume', id),
  },
  voice: {
    check: () => ipcRenderer.invoke('voice:check'),
    speakers: () => ipcRenderer.invoke('voice:speakers'),
    get: (projectId) => ipcRenderer.invoke('voice:get', projectId),
    saveCast: (input) => ipcRenderer.invoke('voice:saveCast', input),
    savePronunciation: (input) => ipcRenderer.invoke('voice:savePronunciation', input),
    removePronunciation: (id) => ipcRenderer.invoke('voice:removePronunciation', id),
    saveJapanese: (input) => ipcRenderer.invoke('voice:saveJapanese', input),
    enqueue: (input) => ipcRenderer.invoke('voice:enqueue', input),
    retryFailed: (projectId) => ipcRenderer.invoke('voice:retryFailed', projectId),
    saveCues: (input) => ipcRenderer.invoke('voice:saveCues', input),
    subtitles: (sceneId) => ipcRenderer.invoke('voice:subtitles', sceneId),
    audio: (sceneId) => ipcRenderer.invoke('voice:audio', sceneId),
  },
  scenes: {
    list: () => ipcRenderer.invoke('scenes:list'),
    desk: (sceneId) => ipcRenderer.invoke('scenes:desk', sceneId),
    savePrompt: (input) => ipcRenderer.invoke('scenes:savePrompt', input),
    importImage: (input) => ipcRenderer.invoke('scenes:importImage', input),
    setImageLock: (input) => ipcRenderer.invoke('scenes:setImageLock', input),
    importAudio: (input) => ipcRenderer.invoke('scenes:importAudio', input),
    check: (sceneId) => ipcRenderer.invoke('scenes:check', sceneId),
    render: (sceneId) => ipcRenderer.invoke('scenes:render', sceneId),
    image: (sceneId) => ipcRenderer.invoke('scenes:image', sceneId),
  },
  renders: {
    enqueue: (input) => ipcRenderer.invoke('renders:enqueue', input),
    outputs: (projectId) => ipcRenderer.invoke('renders:outputs', projectId),
  },
  budget: {
    ledger: () => ipcRenderer.invoke('budget:ledger'),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
    detectTools: () => ipcRenderer.invoke('settings:detectTools'),
  },
  secrets: {
    setOpenAiKey: (key) => ipcRenderer.invoke('secrets:setOpenAiKey', key),
    clearOpenAiKey: () => ipcRenderer.invoke('secrets:clearOpenAiKey'),
  },
  logs: {
    list: () => ipcRenderer.invoke('logs:list'),
  },
  maintenance: {
    backup: () => ipcRenderer.invoke('maintenance:backup'),
    qa: () => ipcRenderer.invoke('maintenance:qa'),
    demo: () => ipcRenderer.invoke('maintenance:demo'),
  },
  voiceStudio: {
    desk: () => ipcRenderer.invoke('voiceStudio:desk'),
    importSample: (input) => ipcRenderer.invoke('voiceStudio:importSample', input),
    prepare: (input) => ipcRenderer.invoke('voiceStudio:prepare', input),
    saveConfig: (input) => ipcRenderer.invoke('voiceStudio:saveConfig', input),
    createProfile: (input) => ipcRenderer.invoke('voiceStudio:createProfile', input),
    approveProfile: (profileId) => ipcRenderer.invoke('voiceStudio:approveProfile', profileId),
    assignCharacter: (input) => ipcRenderer.invoke('voiceStudio:assignCharacter', input),
    preview: (input) => ipcRenderer.invoke('voiceStudio:preview', input),
    generate: (input) => ipcRenderer.invoke('voiceStudio:generate', input),
    approve: (segmentId) => ipcRenderer.invoke('voiceStudio:approve', segmentId),
    retry: (segmentId) => ipcRenderer.invoke('voiceStudio:retry', segmentId),
    concat: (sceneId) => ipcRenderer.invoke('voiceStudio:concat', sceneId),
    quality: (segmentId) => ipcRenderer.invoke('voiceStudio:quality', segmentId),
    compare: (input) => ipcRenderer.invoke('voiceStudio:compare', input),
  },
  production: {
    get: (projectId) => ipcRenderer.invoke('production:get', projectId),
    save: (input) => ipcRenderer.invoke('production:save', input),
    start: (projectId) => ipcRenderer.invoke('production:start', projectId),
    startAudio: (projectId) => ipcRenderer.invoke('production:startAudio', projectId),
    exportScript: (input) => ipcRenderer.invoke('production:exportScript', input),
    continueAfterLogin: (projectId) => ipcRenderer.invoke('production:continueAfterLogin', projectId),
  },
  japaneseVoice: {
    status: () => ipcRenderer.invoke('japaneseVoice:status'),
    pickSample: () => ipcRenderer.invoke('japaneseVoice:pickSample'),
    transcribeSample: (input) => ipcRenderer.invoke('japaneseVoice:transcribeSample', input),
    clone: (input) => ipcRenderer.invoke('japaneseVoice:clone', input),
    learnVoice: (input) => ipcRenderer.invoke('japaneseVoice:learnVoice', input),
    trainVoice: (input) => ipcRenderer.invoke('japaneseVoice:trainVoice', input),
    selectVoice: (input) => ipcRenderer.invoke('japaneseVoice:selectVoice', input),
    renameVoice: (input) => ipcRenderer.invoke('japaneseVoice:renameVoice', input),
    deleteVoice: (input) => ipcRenderer.invoke('japaneseVoice:deleteVoice', input),
    preview: (input) => ipcRenderer.invoke('japaneseVoice:preview', input ?? {}),
    playReference: (input) => ipcRenderer.invoke('japaneseVoice:playReference', input ?? {}),
    generate: (input) => ipcRenderer.invoke('japaneseVoice:generate', input),
    importScript: () => ipcRenderer.invoke('japaneseVoice:importScript'),
    onGenerateProgress: (listener) => {
      const wrapped = (_event: unknown, progress: Parameters<typeof listener>[0]) => listener(progress)
      ipcRenderer.on('japaneseVoice:progress', wrapped)
      return () => ipcRenderer.removeListener('japaneseVoice:progress', wrapped)
    },
    onLearnProgress: (listener) => {
      const wrapped = (_event: unknown, progress: Parameters<typeof listener>[0]) => listener(progress)
      ipcRenderer.on('japaneseVoice:learnProgress', wrapped)
      return () => ipcRenderer.removeListener('japaneseVoice:learnProgress', wrapped)
    },
    download: (input) => ipcRenderer.invoke('japaneseVoice:download', input),
    startEngine: () => ipcRenderer.invoke('japaneseVoice:startEngine'),
  },
  slideshow: {
    pickAudio: () => ipcRenderer.invoke('slideshow:pickAudio'),
    pickAudios: () => ipcRenderer.invoke('slideshow:pickAudios'),
    pickImages: () => ipcRenderer.invoke('slideshow:pickImages'),
    pickImageFolder: () => ipcRenderer.invoke('slideshow:pickImageFolder'),
    pickOutputFolder: () => ipcRenderer.invoke('slideshow:pickOutputFolder'),
    importScript: () => ipcRenderer.invoke('slideshow:importScript'),
    importScripts: () => ipcRenderer.invoke('slideshow:importScripts'),
    listRecentAudio: () => ipcRenderer.invoke('slideshow:listRecentAudio'),
    probeDuration: (input) => ipcRenderer.invoke('slideshow:probeDuration', input),
    previewClip: (input) => ipcRenderer.invoke('slideshow:previewClip', input),
    export: (input) => ipcRenderer.invoke('slideshow:export', input),
    onExportProgress: (listener) => {
      const wrapped = (_event: unknown, progress: Parameters<typeof listener>[0]) => listener(progress)
      ipcRenderer.on('slideshow:progress', wrapped)
      return () => ipcRenderer.removeListener('slideshow:progress', wrapped)
    },
  },
  voiceBootstrap: {
    status: () => ipcRenderer.invoke('voiceBootstrap:status'),
    run: (input) => ipcRenderer.invoke('voiceBootstrap:run', input ?? {}),
    ensure: () => ipcRenderer.invoke('voiceBootstrap:ensure'),
    listCandidates: () => ipcRenderer.invoke('voiceBootstrap:listCandidates'),
    generatePreview: (input) => ipcRenderer.invoke('voiceBootstrap:generatePreview', input),
    selectDefault: (input) => ipcRenderer.invoke('voiceBootstrap:selectDefault', input),
  },
  voiceLibrary: {
    desk: () => ipcRenderer.invoke('voiceLibrary:desk'),
    download: (input) => ipcRenderer.invoke('voiceLibrary:download', input),
    cancel: (input) => ipcRenderer.invoke('voiceLibrary:cancel', input),
    remove: (input) => ipcRenderer.invoke('voiceLibrary:remove', input),
  },
  providers: {
    get: () => ipcRenderer.invoke('providers:get'),
    setOpenAiKey: (key) => ipcRenderer.invoke('providers:setOpenAiKey', key),
    clearOpenAiKey: () => ipcRenderer.invoke('providers:clearOpenAiKey'),
    saveOpenAiConfig: (input) => ipcRenderer.invoke('providers:saveOpenAiConfig', input),
    saveImageProviderMode: (mode) => ipcRenderer.invoke('providers:saveImageProviderMode', mode),
    testOpenAiConnection: () => ipcRenderer.invoke('providers:testOpenAiConnection'),
    testOpenAiImageApi: () => ipcRenderer.invoke('providers:testOpenAiImageApi'),
    testOpenAiImageGeneration: () => ipcRenderer.invoke('providers:testOpenAiImageGeneration'),
    openOpenAiKeyPage: () => ipcRenderer.invoke('providers:openOpenAiKeyPage'),
    importOpenAiKeyFromClipboard: () => ipcRenderer.invoke('providers:importOpenAiKeyFromClipboard'),
    saveMuseSignals: (input) => ipcRenderer.invoke('providers:saveMuseSignals', input),
    openMuseLogin: () => ipcRenderer.invoke('providers:openMuseLogin'),
    reopenMuseLogin: () => ipcRenderer.invoke('providers:reopenMuseLogin'),
    checkMuseLogin: (options) => ipcRenderer.invoke('providers:checkMuseLogin', options),
    clearMuseSession: () => ipcRenderer.invoke('providers:clearMuseSession'),
  },
  soundEffects: {
    desk: () => ipcRenderer.invoke('soundEffects:desk'),
    generate: (input) => ipcRenderer.invoke('soundEffects:generate', input),
    audio: (input) => ipcRenderer.invoke('soundEffects:audio', input),
    setFavorite: (input) => ipcRenderer.invoke('soundEffects:setFavorite', input),
    remove: (input) => ipcRenderer.invoke('soundEffects:remove', input),
    download: (input) => ipcRenderer.invoke('soundEffects:download', input),
    setKey: (input) => ipcRenderer.invoke('soundEffects:setKey', input),
    clearKey: () => ipcRenderer.invoke('soundEffects:clearKey'),
    syncLibrary: (input) => ipcRenderer.invoke('soundEffects:syncLibrary', input ?? {}),
    setAutoUpdate: (input) => ipcRenderer.invoke('soundEffects:setAutoUpdate', input),
    onSyncProgress: (listener) => {
      const wrapped = (_event: unknown, progress: Parameters<typeof listener>[0]) => listener(progress)
      ipcRenderer.on('soundEffects:syncProgress', wrapped)
      return () => ipcRenderer.removeListener('soundEffects:syncProgress', wrapped)
    },
  },
}

contextBridge.exposeInMainWorld('asf', api)
