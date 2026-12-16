import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'
import { buildSceneFfmpegArgs, isMp4, isPng } from '../src/shared/scene-files'

const open: AppContext[] = []
const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
))

function wav(): Uint8Array {
  const bytes = new Uint8Array(44)
  bytes.set([82, 73, 70, 70], 0)
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8)
  bytes.set([100, 97, 116, 97], 36)
  return bytes
}

async function app(calls: string[][]) {
  const dir = mkdtempSync(join(tmpdir(), 'asf-scene-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: {
      run: async () => ({ ok: true, output: 'ok' }),
      httpGet: async () => ({ ok: false, output: 'offline' }),
    },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    fontInstalled: () => false,
    ffmpeg: async (_command, args, cwd) => {
      calls.push(args)
      if (args.includes('json')) {
        return {
          ok: true,
          output: JSON.stringify({
            streams: [
              { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1', display_aspect_ratio: '16:9' },
              { codec_type: 'audio', codec_name: 'aac' },
            ],
            format: { duration: '1.0' },
          }),
        }
      }
      const bytes = new Uint8Array(16)
      bytes.set([102, 116, 121, 112], 4)
      writeFileSync(join(cwd, 'scene.part.mp4'), bytes)
      return { ok: true, output: '' }
    },
  })
  open.push(ctx)
  return { ctx, dir }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function project(ctx: AppContext, name: string) {
  const created = ctx.projects.create({ name, idea: '' })
  if (!created.ok) throw new Error(created.error.message)
  const episode = ctx.story.saveEpisode({ projectId: created.data.id, number: 1, title: 'Tập', summary: '' })
  if (!episode.ok) throw new Error(episode.error.message)
  const chapter = ctx.story.saveChapter({
    projectId: created.data.id,
    episodeId: episode.data.id,
    number: 1,
    title: 'Chương',
    summary: '',
  })
  if (!chapter.ok) throw new Error(chapter.error.message)
  return { projectId: created.data.id, episodeId: episode.data.id, chapterId: chapter.data.id, name }
}

function saveScene(
  ctx: AppContext,
  ids: { projectId: string; episodeId: string; chapterId: string },
  number: number,
) {
  const saved = ctx.story.saveScene({
    projectId: ids.projectId,
    episodeId: ids.episodeId,
    chapterId: ids.chapterId,
    number,
    title: `Cảnh ${number}`,
    content: 'Nội dung.',
    setting: 'phố',
    timeLabel: 'đêm',
    timeOrder: number,
    cast: [],
    action: '',
    emotion: '',
    camera: '',
    lighting: '',
    imagePrompt: 'prompt gốc',
    negativePrompt: '',
    narration: '雨が降る。',
    continuity: [],
    props: [],
  })
  if (!saved.ok) throw new Error(saved.error.message)
  return saved.data.id
}

describe('scene assets', () => {
  it('stores a scene folder and keeps one asset id when the image changes', async () => {
    const calls: string[][] = []
    const { ctx, dir } = await app(calls)
    const ids = project(ctx, 'Mùa mưa')
    const sceneId = saveScene(ctx, ids, 1)
    const first = ctx.scenes.importImage({ sceneId, base64: Buffer.from(png).toString('base64') })
    if (!first.ok) throw new Error(first.error.message)
    const changed = Uint8Array.from(png)
    changed[changed.length - 1] = 7
    expect(isPng(changed)).toBe(true)
    const second = ctx.scenes.importImage({ sceneId, base64: Buffer.from(changed).toString('base64') })
    if (!second.ok) throw new Error(second.error.message)
    expect(second.data.id).toBe(first.data.id)

    const desk = ctx.scenes.desk(sceneId)
    if (!desk.ok) throw new Error(desk.error.message)
    expect(desk.data.folder).toBe('Mùa mưa/EP01/CH01/SC001')
    const folder = join(dir, 'library', ids.projectId, 'EP01', 'CH01', 'SC001')
    const document = JSON.parse(readFileSync(join(folder, 'scene.json'), 'utf8')) as {
      sceneId: string
      assetIds: Record<string, string>
    }
    expect(document.sceneId).toBe(sceneId)
    expect(document.assetIds.scene_json).toMatch(/^sca_/)
    expect(document.assetIds.image).toBe(first.data.id)
    expect(readFileSync(join(folder, 'image.png'))[readFileSync(join(folder, 'image.png')).length - 1]).toBe(7)

    const locked = ctx.scenes.setImageLock({ sceneId, locked: true })
    expect(locked.ok && locked.data.id).toBe(first.data.id)
    const refused = ctx.scenes.importImage({ sceneId, base64: Buffer.from(png).toString('base64') })
    expect(refused.ok).toBe(false)
    const source = join(dir, 'other.png')
    writeFileSync(source, png)
    await ctx.scenes.publishGeneratedImage({
      sceneId,
      sourcePath: source,
      outputId: 'img_test0001',
      provider: 'openai',
      model: 'test',
      prompt: 'prompt gốc',
      estimatedCost: 0,
      actualCost: 0,
    })
    expect(readFileSync(join(folder, 'image.png'))[readFileSync(join(folder, 'image.png')).length - 1]).toBe(7)
    const queued = ctx.images.enqueue({ sceneId, prompt: 'prompt gốc' })
    expect(queued.ok).toBe(false)
  })

  it('gives each scene its own image id', async () => {
    const { ctx } = await app([])
    const ids = project(ctx, 'Hai cảnh')
    const first = saveScene(ctx, ids, 1)
    const second = saveScene(ctx, ids, 2)
    const imageA = ctx.scenes.importImage({ sceneId: first, base64: Buffer.from(png).toString('base64') })
    const imageB = ctx.scenes.importImage({ sceneId: second, base64: Buffer.from(png).toString('base64') })
    if (!imageA.ok || !imageB.ok) throw new Error('image')
    expect(imageA.data.id).not.toBe(imageB.data.id)
  })

  it('refuses render when required files are missing and does not call ffmpeg', async () => {
    const calls: string[][] = []
    const { ctx, dir } = await app(calls)
    const ids = project(ctx, 'Thiếu file')
    const sceneId = saveScene(ctx, ids, 1)
    const checked = ctx.scenes.check(sceneId)
    if (!checked.ok) throw new Error(checked.error.message)
    expect(checked.data.ready).toBe(false)
    expect(checked.data.blocking.map((item) => item.role)).toEqual(
      expect.arrayContaining(['image', 'image_metadata', 'voice']),
    )
    const rendered = ctx.scenes.render(sceneId)
    expect(rendered.ok).toBe(false)
    expect(calls).toEqual([])
    expect(existsSync(join(dir, 'library', ids.projectId, 'EP01', 'CH01', 'SC001', 'scene.mp4'))).toBe(false)
  })

  it('links a real scene mp4 after the required files exist', async () => {
    const calls: string[][] = []
    const { ctx, dir } = await app(calls)
    const ids = project(ctx, 'Đủ file')
    const sceneId = saveScene(ctx, ids, 1)
    const japanese = ctx.voice.saveJapanese({ sceneId, japanese: '雨が降る。' })
    expect(japanese.ok).toBe(true)
    const image = ctx.scenes.importImage({ sceneId, base64: Buffer.from(png).toString('base64') })
    if (!image.ok) throw new Error(image.error.message)
    const voiceDir = join(dir, 'voice-src')
    mkdirSync(voiceDir)
    writeFileSync(join(voiceDir, 'voice.wav'), wav())
    writeFileSync(join(voiceDir, 'subtitle.srt'), '1\n00:00:00,000 --> 00:00:01,000\n雨が降る。\n', 'utf8')
    writeFileSync(join(voiceDir, 'subtitle.ass'), '[Events]\n', 'utf8')
    ctx.scenes.publishVoice({
      sceneId,
      wavPath: join(voiceDir, 'voice.wav'),
      srtPath: join(voiceDir, 'subtitle.srt'),
      assPath: join(voiceDir, 'subtitle.ass'),
      narration: '雨が降る。',
    })
    const ready = ctx.scenes.check(sceneId)
    if (!ready.ok) throw new Error(ready.error.message)
    expect(ready.data.ready).toBe(true)
    const configured = ctx.settings.update({ ffmpegPath: 'ffmpeg' })
    expect(configured.ok).toBe(true)
    const queued = ctx.scenes.render(sceneId)
    if (!queued.ok) throw new Error(queued.error.message)
    await ctx.jobs.settle()
    const job = ctx.jobs.get(queued.data.jobId)
    expect(job?.status).toBe('succeeded')
    const folder = join(dir, 'library', ids.projectId, 'EP01', 'CH01', 'SC001')
    const video = readFileSync(join(folder, 'scene.mp4'))
    expect(isMp4(video)).toBe(true)
    expect(calls[0]?.join(' ')).toContain('image.png')
    expect(calls[0]?.join(' ')).toContain('voice.wav')
    expect(calls[0]?.join(' ')).toContain('libx264')
    expect(calls[0]?.join(' ')).toContain('-shortest')
    expect(calls[0]?.join(' ')).toContain('subtitles=subtitle_ja.ass')
    const document = JSON.parse(readFileSync(join(folder, 'scene.json'), 'utf8')) as { assetIds: Record<string, string> }
    expect(document.assetIds.video).toMatch(/^sca_/)
    expect(existsSync(join(folder, 'narration_ja.txt'))).toBe(true)
    expect(existsSync(join(folder, 'subtitle_ja.srt'))).toBe(true)
    expect(existsSync(join(folder, 'subtitle_ja.ass'))).toBe(true)
  })

  it('builds scene ffmpeg arguments from the files in the scene folder', () => {
    const plain = buildSceneFfmpegArgs({ burnAss: false, music: null, sfx: null }).join(' ')
    expect(plain).toContain('-i image.png')
    expect(plain).toContain('-i voice.wav')
    expect(plain).toContain('libx264')
    expect(plain).toContain('-shortest')
    expect(plain).not.toContain('subtitles=')
    const burned = buildSceneFfmpegArgs({ burnAss: true, music: 'background.wav', sfx: null }).join(' ')
    expect(burned).toContain('subtitles=subtitle_ja.ass')
    expect(burned).toContain('Fontsize=72')
    expect(burned).toContain('background.wav')
    expect(burned).toContain('volume=0.25')
  })
})
