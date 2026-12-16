import { ipcMain } from 'electron'
import type { Result } from '../shared/types'
import { clearOpenAiKey, storeOpenAiKey } from './secret-actions'
import type { AppContext } from './context'

export function registerIpc(ctx: AppContext): void {
  const handle = <T>(channel: string, fn: (payload: unknown) => Promise<Result<T>> | Result<T>) => {
    ipcMain.handle(channel, async (_event, payload: unknown) => {
      try {
        return await fn(payload)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown'
        ctx.logger.error('ipc', 'handler failed', { channel, message })
        return {
          ok: false,
          error: { code: 'internal', message: 'Lỗi nội bộ.' },
        } satisfies Result<never>
      }
    })
  }

  handle('dashboard:get', () => ({ ok: true, data: ctx.dashboard.get() }))
  handle('projects:list', () => ({ ok: true, data: ctx.projects.list() }))
  handle('projects:create', (payload) => ctx.projects.create(payload))
  handle('projects:update', (payload) => ctx.projects.update(payload))
  handle('projects:remove', (payload) => ctx.projects.remove(payload))
  handle('story:get', (payload) => ctx.story.get(payload))
  handle('story:saveSeries', (payload) => ctx.story.saveSeries(payload))
  handle('story:saveWorld', (payload) => ctx.story.saveWorld(payload))
  handle('story:removeWorld', (payload) => ctx.story.removeWorld(payload))
  handle('story:saveLore', (payload) => ctx.story.saveLore(payload))
  handle('story:removeLore', (payload) => ctx.story.removeLore(payload))
  handle('story:saveEpisode', (payload) => ctx.story.saveEpisode(payload))
  handle('story:saveChapter', (payload) => ctx.story.saveChapter(payload))
  handle('story:saveCharacter', (payload) => ctx.story.saveCharacter(payload))
  handle('story:saveRelationship', (payload) => ctx.story.saveRelationship(payload))
  handle('story:removeRelationship', (payload) => ctx.story.removeRelationship(payload))
  handle('story:saveScene', (payload) => ctx.story.saveScene(payload))
  handle('story:check', (payload) => ctx.story.check(payload))
  handle('story:prompts', (payload) => ctx.story.prompts(payload))
  handle('story:applyPrompt', (payload) => ctx.story.applyPrompt(payload))
  handle('catalog:episodes', () => ({ ok: true, data: ctx.catalog.episodes() }))
  handle('catalog:scenes', () => ({ ok: true, data: ctx.catalog.scenes() }))
  handle('catalog:assets', () => ({ ok: true, data: ctx.catalog.assets() }))
  handle('jobs:list', () => ({ ok: true, data: ctx.jobs.list() }))
  handle('jobs:enqueueHealthcheck', () => ({ ok: true, data: ctx.jobs.enqueueHealthcheck() }))
  handle('jobs:cancel', (payload) => ctx.jobs.cancel(payload))
  handle('images:enqueue', (payload) => ctx.images.enqueue(payload))
  handle('images:list', () => ({
    ok: true,
    data: { outputs: ctx.images.listOutputs(), attempts: ctx.images.listAttempts() },
  }))
  handle('images:health', () => ({ ok: true, data: ctx.images.health() }))
  handle('images:resume', (payload) => ctx.images.resume(payload))
  handle('voice:check', () => ctx.voice.check())
  handle('voice:speakers', () => ctx.voice.speakers())
  handle('voice:get', (payload) => ctx.voice.get(payload))
  handle('voice:saveCast', (payload) => ctx.voice.saveCast(payload))
  handle('voice:savePronunciation', (payload) => ctx.voice.savePronunciation(payload))
  handle('voice:removePronunciation', (payload) => ctx.voice.removePronunciation(payload))
  handle('voice:saveJapanese', (payload) => ctx.voice.saveJapanese(payload))
  handle('voice:enqueue', (payload) => ctx.voice.enqueue(payload))
  handle('voice:retryFailed', (payload) => ctx.voice.retryFailed(payload))
  handle('voice:saveCues', (payload) => ctx.voice.saveCues(payload))
  handle('voice:subtitles', (payload) => ctx.voice.subtitles(payload))
  handle('voice:audio', (payload) => ctx.voice.audio(payload))
  handle('scenes:list', () => ({ ok: true, data: ctx.scenes.list() }))
  handle('scenes:desk', (payload) => ctx.scenes.desk(payload))
  handle('scenes:savePrompt', (payload) => ctx.scenes.savePrompt(payload))
  handle('scenes:importImage', (payload) => ctx.scenes.importImage(payload))
  handle('scenes:setImageLock', (payload) => ctx.scenes.setImageLock(payload))
  handle('scenes:importAudio', (payload) => ctx.scenes.importAudio(payload))
  handle('scenes:check', (payload) => ctx.scenes.check(payload))
  handle('scenes:render', (payload) => ctx.scenes.render(payload))
  handle('scenes:image', (payload) => ctx.scenes.image(payload))
  handle('renders:enqueue', (payload) => ctx.scenes.enqueue(payload))
  handle('renders:outputs', (payload) => ctx.scenes.outputs(payload))
  handle('voiceStudio:desk', () => ctx.voiceStudio.desk())
  handle('voiceStudio:importSample', (payload) => ctx.voiceStudio.importSample(payload))
  handle('voiceStudio:prepare', (payload) => ctx.voiceStudio.prepare(payload))
  handle('voiceStudio:saveConfig', (payload) => ctx.voiceStudio.saveConfig(payload))
  handle('voiceStudio:createProfile', (payload) => ctx.voiceStudio.createProfile(payload))
  handle('voiceStudio:approveProfile', (payload) => ctx.voiceStudio.approveProfile(payload))
  handle('voiceStudio:assignCharacter', (payload) => ctx.voiceStudio.assignCharacter(payload))
  handle('production:get', (payload) => ctx.production.get(payload))
  handle('production:save', (payload) => ctx.production.save(payload))
  handle('production:start', (payload) => ctx.production.start(payload))
  handle('production:startAudio', (payload) => ctx.production.startAudio(payload))
  handle('production:exportScript', (payload) => ctx.production.exportScript(payload))
  handle('production:continueAfterLogin', (payload) => ctx.production.continueAfterLogin(payload))
  handle('japaneseVoice:status', () => ctx.japaneseVoice.status())
  handle('japaneseVoice:pickSample', () => ctx.japaneseVoice.pickSample())
  handle('japaneseVoice:transcribeSample', (payload) => ctx.japaneseVoice.transcribeSample(payload))
  handle('japaneseVoice:clone', (payload) => ctx.japaneseVoice.clone(payload))
  ipcMain.handle('japaneseVoice:learnVoice', async (event, payload: unknown) => {
    try {
      return await ctx.japaneseVoice.learnVoice(payload, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('japaneseVoice:learnProgress', progress)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      ctx.logger.error('ipc', 'handler failed', { channel: 'japaneseVoice:learnVoice', message })
      const friendly = /ENOENT/i.test(message)
        ? 'AI Agent mất file đoạn học giữa chừng. Chọn lại audio và học lại.'
        : `AI Agent lỗi: ${message}`
      return {
        ok: false,
        error: { code: 'internal', message: friendly },
      } satisfies Result<never>
    }
  })
  ipcMain.handle('japaneseVoice:trainVoice', async (event, payload: unknown) => {
    try {
      return await ctx.japaneseVoice.trainVoice(payload, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('japaneseVoice:learnProgress', progress)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      ctx.logger.error('ipc', 'handler failed', { channel: 'japaneseVoice:trainVoice', message })
      return { ok: false, error: { code: 'internal', message: `Huấn luyện lỗi: ${message}` } } satisfies Result<never>
    }
  })
  handle('japaneseVoice:selectVoice', (payload) => ctx.japaneseVoice.selectVoice(payload))
  handle('japaneseVoice:renameVoice', (payload) => ctx.japaneseVoice.renameVoice(payload))
  handle('japaneseVoice:deleteVoice', (payload) => ctx.japaneseVoice.deleteVoice(payload))
  handle('japaneseVoice:preview', (payload) => ctx.japaneseVoice.preview(payload))
  handle('japaneseVoice:playReference', (payload) => ctx.japaneseVoice.playReference(payload ?? {}))
  handle('japaneseVoice:importScript', () => ctx.japaneseVoice.importScript())
  ipcMain.handle('japaneseVoice:generate', async (event, payload: unknown) => {
    try {
      return await ctx.japaneseVoice.generate(payload, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('japaneseVoice:progress', progress)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      ctx.logger.error('ipc', 'handler failed', { channel: 'japaneseVoice:generate', message })
      return {
        ok: false,
        error: { code: 'internal', message: 'Lỗi nội bộ.' },
      } satisfies Result<never>
    }
  })
  handle('japaneseVoice:download', (payload) => ctx.japaneseVoice.download(payload))
  handle('japaneseVoice:startEngine', () => ctx.japaneseVoice.startEngine())
  handle('slideshow:pickAudio', () => ctx.slideshow.pickAudio())
  handle('slideshow:pickAudios', () => ctx.slideshow.pickAudios())
  handle('slideshow:pickImages', () => ctx.slideshow.pickImages())
  handle('slideshow:pickImageFolder', () => ctx.slideshow.pickImageFolder())
  handle('slideshow:pickOutputFolder', () => ctx.slideshow.pickOutputFolder())
  handle('slideshow:importScript', () => ctx.slideshow.importScript())
  handle('slideshow:importScripts', () => ctx.slideshow.importScripts())
  handle('slideshow:listRecentAudio', () => ctx.slideshow.listRecentAudio())
  handle('slideshow:probeDuration', (payload) => ctx.slideshow.probeDuration(payload))
  handle('slideshow:previewClip', (payload) => ctx.slideshow.previewClip(payload))
  ipcMain.handle('slideshow:export', async (event, payload: unknown) => {
    try {
      return await ctx.slideshow.export(payload, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('slideshow:progress', progress)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      ctx.logger.error('ipc', 'handler failed', { channel: 'slideshow:export', message })
      return {
        ok: false,
        error: { code: 'internal', message: 'Lỗi nội bộ.' },
      } satisfies Result<never>
    }
  })
  handle('voiceBootstrap:status', () => ({ ok: true, data: ctx.voiceBootstrap.status() }))
  handle('voiceBootstrap:run', (payload) => {
    const force = Boolean(payload && typeof payload === 'object' && (payload as { force?: boolean }).force)
    return ctx.voiceBootstrap.run(force)
  })
  handle('voiceBootstrap:ensure', () => ctx.voiceBootstrap.ensureRunning())
  handle('voiceBootstrap:listCandidates', () => ctx.voiceBootstrap.listCandidates())
  handle('voiceBootstrap:generatePreview', (payload) => {
    const body =
      payload && typeof payload === 'object'
        ? (payload as { key?: string; speakerName?: string; styleName?: string; params?: Record<string, number> })
        : {}
    return ctx.voiceBootstrap.generatePreview({
      key: body.key,
      speakerName: body.speakerName,
      styleName: body.styleName,
      params: body.params,
    })
  })
  handle('voiceBootstrap:selectDefault', (payload) => {
    const body =
      payload && typeof payload === 'object'
        ? (payload as { key?: string; speakerName?: string; styleName?: string; params?: Record<string, number> })
        : {}
    return ctx.voiceBootstrap.selectDefault({
      key: body.key,
      speakerName: body.speakerName,
      styleName: body.styleName,
      params: body.params,
    })
  })
  handle('voiceLibrary:desk', () => ctx.voiceLibrary.desk())
  handle('voiceLibrary:download', (payload) => {
    const ids =
      payload && typeof payload === 'object' && Array.isArray((payload as { ids?: unknown }).ids)
        ? ((payload as { ids: unknown[] }).ids.filter((item) => typeof item === 'string') as string[])
        : []
    return ctx.voiceLibrary.download(ids)
  })
  handle('voiceLibrary:cancel', (payload) => {
    const id =
      payload && typeof payload === 'object' && typeof (payload as { id?: unknown }).id === 'string'
        ? (payload as { id: string }).id
        : ''
    return ctx.voiceLibrary.cancel(id)
  })
  handle('voiceLibrary:remove', (payload) => {
    const id =
      payload && typeof payload === 'object' && typeof (payload as { id?: unknown }).id === 'string'
        ? (payload as { id: string }).id
        : ''
    return ctx.voiceLibrary.remove(id)
  })
  handle('voiceStudio:preview', (payload) => ctx.voiceStudio.preview(payload))
  handle('voiceStudio:generate', (payload) => ctx.voiceStudio.generate(payload))
  handle('voiceStudio:approve', (payload) => ctx.voiceStudio.approve(payload))
  handle('voiceStudio:retry', (payload) => ctx.voiceStudio.retry(payload))
  handle('voiceStudio:concat', (payload) => ctx.voiceStudio.concat(payload))
  handle('voiceStudio:quality', (payload) => ctx.voiceStudio.quality(payload))
  handle('voiceStudio:compare', (payload) => ctx.voiceStudio.compare(payload))
  handle('maintenance:backup', () => ctx.maintenance.backup())
  handle('maintenance:qa', () => ctx.maintenance.qa())
  handle('maintenance:demo', () => ctx.maintenance.demo())
  handle('budget:ledger', () => ({ ok: true, data: ctx.ledger() }))
  handle('settings:get', () => ({ ok: true, data: ctx.settings.envelope() }))
  handle('settings:update', (payload) => ctx.settings.update(payload))
  handle('settings:detectTools', async () => ({
    ok: true,
    data: await ctx.settings.detectTools(true),
  }))
  handle('secrets:setOpenAiKey', (payload) => {
    const key =
      typeof payload === 'object' && payload !== null && 'key' in payload
        ? (payload as { key: unknown }).key
        : payload
    return storeOpenAiKey(ctx.secrets, ctx.logger, key)
  })
  handle('secrets:clearOpenAiKey', () => clearOpenAiKey(ctx.secrets, ctx.logger))
  handle('logs:list', () => ({ ok: true, data: ctx.logger.list() }))
  handle('providers:get', () => ({ ok: true, data: ctx.providers.get() }))
  handle('providers:setOpenAiKey', (payload) => {
    const key =
      typeof payload === 'object' && payload !== null && 'key' in payload
        ? (payload as { key: unknown }).key
        : payload
    return ctx.providers.setOpenAiKey(key)
  })
  handle('providers:clearOpenAiKey', () => ctx.providers.clearOpenAiKey())
  handle('providers:saveOpenAiConfig', (payload) => ctx.providers.saveOpenAiConfig(payload))
  handle('providers:saveImageProviderMode', (payload) => {
    const mode =
      typeof payload === 'object' && payload !== null && 'mode' in payload
        ? (payload as { mode: unknown }).mode
        : payload
    return ctx.providers.saveImageProviderMode(mode)
  })
  handle('providers:testOpenAiConnection', () => ctx.providers.testOpenAiConnection())
  handle('providers:testOpenAiImageApi', () => ctx.providers.testOpenAiImageApi())
  handle('providers:testOpenAiImageGeneration', () => ctx.providers.testOpenAiImageGeneration())
  handle('providers:openOpenAiKeyPage', () => ctx.providers.openOpenAiKeyPage())
  handle('providers:importOpenAiKeyFromClipboard', () => ctx.providers.importOpenAiKeyFromClipboard())
  handle('providers:saveMuseSignals', (payload) => ctx.providers.saveMuseSignals(payload))
  handle('providers:openMuseLogin', () => ctx.providers.openMuseLogin())
  handle('providers:reopenMuseLogin', () => ctx.providers.reopenMuseLogin())
  handle('providers:checkMuseLogin', (payload) => {
    const show =
      typeof payload === 'object' && payload !== null && 'show' in payload
        ? Boolean((payload as { show?: unknown }).show)
        : false
    return ctx.providers.checkMuseLogin({ show })
  })
  handle('providers:clearMuseSession', () => ctx.providers.clearMuseSession())
  handle('soundEffects:desk', () => ctx.soundEffects.desk())
  handle('soundEffects:generate', (payload) => ctx.soundEffects.generate(payload))
  handle('soundEffects:audio', (payload) => ctx.soundEffects.audio(payload))
  handle('soundEffects:setFavorite', (payload) => ctx.soundEffects.setFavorite(payload))
  handle('soundEffects:remove', (payload) => ctx.soundEffects.remove(payload))
  handle('soundEffects:download', (payload) => ctx.soundEffects.download(payload))
  handle('soundEffects:setKey', (payload) => ctx.soundEffects.setKey(payload))
  handle('soundEffects:clearKey', () => ctx.soundEffects.clearKey())
  handle('soundEffects:setAutoUpdate', (payload) => ctx.soundEffects.setAutoUpdate(payload))
  ipcMain.handle('soundEffects:syncLibrary', async (event, payload: unknown) => {
    try {
      return await ctx.soundEffects.syncLibrary(payload, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('soundEffects:syncProgress', progress)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      ctx.logger.error('ipc', 'handler failed', { channel: 'soundEffects:syncLibrary', message })
      return {
        ok: false,
        error: { code: 'internal', message: 'Không cập nhật được thư viện hiệu ứng.' },
      } satisfies Result<never>
    }
  })
}
