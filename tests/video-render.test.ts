import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'
import { buildSceneFfmpegArgs } from '../src/shared/scene-files'
import { buildJoinArgs, videoMeetsSpec } from '../src/shared/video-render'

const open: AppContext[] = []
const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
))

const goodProbe = {
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1', display_aspect_ratio: '16:9' },
    { codec_type: 'audio', codec_name: 'aac' },
  ],
  format: { duration: '2.0' },
}

function wav(): Uint8Array {
  const bytes = new Uint8Array(44)
  bytes.set([82, 73, 70, 70], 0)
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8)
  bytes.set([100, 97, 116, 97], 36)
  return bytes
}

interface Call {
  args: string[]
  cwd: string
}

async function app(options: { failFolder?: { value: string }; badProbe?: boolean; hold?: { release: (() => void) | null } }) {
  const calls: Call[] = []
  const dir = mkdtempSync(join(tmpdir(), 'asf-render-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    fontInstalled: () => false,
    ffmpeg: async (_command, args, cwd, signal) => {
      calls.push({ args, cwd })
      if (args.includes('json')) {
        if (options.badProbe) {
          return { ok: true, output: JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '24/1' }] }) }
        }
        const name = String(args.at(-1))
        if (!existsSync(join(cwd, name))) return { ok: false, output: 'missing' }
        return { ok: true, output: JSON.stringify(goodProbe) }
      }
      if (options.hold) {
        await new Promise<void>((resolve) => {
          const finish = () => resolve()
          signal?.addEventListener('abort', finish, { once: true })
          options.hold!.release = finish
        })
        if (signal?.aborted) return { ok: false, output: 'Đã hủy.' }
      }
      if (options.failFolder?.value && cwd.includes(options.failFolder.value)) return { ok: false, output: 'encoder failed' }
      const bytes = new Uint8Array(16)
      bytes.set([102, 116, 121, 112], 4)
      writeFileSync(join(cwd, String(args.at(-1))), bytes)
      return { ok: true, output: '' }
    },
  })
  open.push(ctx)
  return { ctx, dir, calls }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function story(ctx: AppContext) {
  const created = ctx.projects.create({ name: 'Tập mưa', idea: '' })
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
  const second = ctx.story.saveChapter({
    projectId: created.data.id,
    episodeId: episode.data.id,
    number: 2,
    title: 'Chương sau',
    summary: '',
  })
  if (!second.ok) throw new Error(second.error.message)
  return { projectId: created.data.id, episodeId: episode.data.id, chapterId: chapter.data.id, secondChapterId: second.data.id }
}

function saveScene(ctx: AppContext, ids: ReturnType<typeof story>, chapterId: string, number: number) {
  const saved = ctx.story.saveScene({
    projectId: ids.projectId,
    episodeId: ids.episodeId,
    chapterId,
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
    imagePrompt: 'prompt',
    negativePrompt: '',
    narration: '雨。',
    continuity: [],
    props: [],
  })
  if (!saved.ok) throw new Error(saved.error.message)
  const image = ctx.scenes.importImage({ sceneId: saved.data.id, base64: Buffer.from(png).toString('base64') })
  if (!image.ok) throw new Error(image.error.message)
  const voiceDir = join(tmpdir(), `asf-voice-${saved.data.id}`)
  mkdirSync(voiceDir, { recursive: true })
  writeFileSync(join(voiceDir, 'voice.wav'), wav())
  writeFileSync(join(voiceDir, 'a.srt'), '1\n00:00:00,000 --> 00:00:01,000\n雨。\n', 'utf8')
  writeFileSync(join(voiceDir, 'a.ass'), '[Events]\n', 'utf8')
  ctx.scenes.publishVoice({
    sceneId: saved.data.id,
    wavPath: join(voiceDir, 'voice.wav'),
    srtPath: join(voiceDir, 'a.srt'),
    assPath: join(voiceDir, 'a.ass'),
    narration: '雨。',
  })
  return saved.data.id
}

function encodes(calls: Call[], folder: string, output: string) {
  return calls.filter((call) => call.cwd.includes(folder) && call.args.at(-1) === output && !call.args.includes('json'))
}

describe('video render', () => {
  it('builds a still-image filter with pan, zoom, fade, duration lock and burned subtitles', () => {
    const args = buildSceneFfmpegArgs({
      burnAss: true,
      music: 'background.wav',
      sfx: 'effect.wav',
      durationSeconds: 4,
      fadeSeconds: 0.4,
      voiceVolume: 1,
      musicVolume: 0.2,
      sfxVolume: 0.3,
      panZoom: true,
      normalize: true,
    }).join(' ')
    // 4s scene → Ken Burns allowed; duration locked; no loudnorm drift.
    expect(args).toContain('zoompan=')
    expect(args).toContain('2304:1296')
    expect(args).toContain('-t')
    expect(args).toContain('4.000')
    expect(args).not.toContain('loudnorm')
    expect(args).toContain('fade=t=in')
    expect(args).toContain('fade=t=out')
    expect(args).toContain('volume=1')
    expect(args).toContain('volume=0.2')
    expect(args).toContain('volume=0.3')
    expect(args).toContain('subtitles=subtitle_ja.ass')
    expect(args).toContain('Fontsize=72')
    expect(args).toContain('libx264')
    expect(args).toContain('aac')
    expect(args).toContain('1920x1080')
    expect(args).toContain('fps=30')
    expect(args).toContain('-fps_mode')
    expect(args).not.toContain('scene.mp4')
  })

  it('keeps long scene holds static and duration-locked for 2h sync', () => {
    const args = buildSceneFfmpegArgs({
      burnAss: true,
      music: null,
      sfx: null,
      durationSeconds: 45,
      fadeSeconds: 0.35,
      panZoom: true,
      normalize: true,
    }).join(' ')
    expect(args).not.toContain('zoompan=')
    expect(args).not.toContain('loudnorm')
    expect(args).toContain('-t')
    expect(args).toContain('45.000')
    expect(args).toContain('crop=1920:1080')
  })

  it('rejects a probe that is not 1920x1080 H.264 AAC at 30fps', () => {
    expect(videoMeetsSpec(goodProbe).ok).toBe(true)
    const wrong = videoMeetsSpec({
      streams: [
        { codec_type: 'video', codec_name: 'vp9', width: 1920, height: 1080, avg_frame_rate: '30/1', display_aspect_ratio: '16:9' },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
      format: { duration: '2' },
    })
    expect(wrong.ok).toBe(false)
  })

  it('crossfades long clips and cuts short clips', () => {
    const faded = buildJoinArgs({
      clips: [{ name: 'SC001/scene.mp4', duration: 2 }, { name: 'SC002/scene.mp4', duration: 2 }],
      transitionSeconds: 0.5,
      output: 'chapter.part.mp4',
    }).join(' ')
    expect(faded).toContain('xfade=transition=fade')
    expect(faded).toContain('acrossfade=')
    expect(faded).toContain('-s 1920x1080')
    expect(faded).toContain('libx264')
    const cut = buildJoinArgs({
      clips: [{ name: 'a.mp4', duration: 0.2 }, { name: 'b.mp4', duration: 2 }],
      transitionSeconds: 0.5,
      output: 'chapter.part.mp4',
    }).join(' ')
    expect(cut).toContain('concat=')
    expect(cut).not.toContain('xfade=')
  })

  it('keeps a finished scene and rerenders only the failed scene', async () => {
    const gate = { value: 'SC002' }
    const { ctx, dir, calls } = await app({ failFolder: gate })
    const ids = story(ctx)
    saveScene(ctx, ids, ids.chapterId, 1)
    saveScene(ctx, ids, ids.chapterId, 2)
    const queued = ctx.scenes.renderChapter(ids.chapterId)
    if (!queued.ok) throw new Error(queued.error.message)
    await ctx.jobs.settle()
    const failed = ctx.jobs.get(queued.data.jobId)
    expect(failed?.status).toBe('failed')
    expect(failed?.render?.state).toBe('Failed')
    expect(failed?.render?.failedScenes.join(' ')).toContain('SC002')
    expect(failed?.render?.ffmpegError).toContain('encoder failed')
    const folder = join(dir, 'library', ids.projectId, 'EP01', 'CH01')
    expect(existsSync(join(folder, 'SC001', 'scene.mp4'))).toBe(true)
    expect(existsSync(join(folder, 'SC002', 'scene.mp4'))).toBe(false)
    expect(existsSync(join(folder, 'chapter.mp4'))).toBe(false)
    const before = encodes(calls, 'SC001', 'scene.part.mp4').length
    expect(before).toBe(1)
    gate.value = ''
    const again = ctx.scenes.renderChapter(ids.chapterId, {
      fadeSeconds: 0.4,
      transitionSeconds: 0.5,
      voiceVolume: 1,
      musicVolume: 0.25,
      sfxVolume: 0.25,
    })
    if (!again.ok) throw new Error(again.error.message)
    await ctx.jobs.settle()
    expect(ctx.jobs.get(again.data.jobId)?.status).toBe('succeeded')
    expect(encodes(calls, 'SC001', 'scene.part.mp4').length).toBe(before)
    expect(encodes(calls, 'SC002', 'scene.part.mp4').length).toBe(2)
    expect(readFileSync(join(folder, 'chapter.mp4')).subarray(4, 8).toString()).toBe('ftyp')
    const outputs = ctx.scenes.outputs(ids.projectId)
    expect(outputs.ok && outputs.data.some((item) => item.id.startsWith('rnd_') && item.scope === 'chapter')).toBe(true)
  })

  it('does not write a scene video when ffprobe rejects the file', async () => {
    const { ctx, dir } = await app({ badProbe: true })
    const ids = story(ctx)
    const sceneId = saveScene(ctx, ids, ids.chapterId, 1)
    const queued = ctx.scenes.render(sceneId)
    if (!queued.ok) throw new Error(queued.error.message)
    await ctx.jobs.settle()
    const job = ctx.jobs.get(queued.data.jobId)
    expect(job?.status).toBe('failed')
    expect(job?.render?.ffmpegError).toContain('1920x1080')
    expect(existsSync(join(dir, 'library', ids.projectId, 'EP01', 'CH01', 'SC001', 'scene.mp4'))).toBe(false)
  })

  it('renders an episode from chapter videos and can concat without rerendering scenes', async () => {
    const { ctx, dir, calls } = await app({})
    const ids = story(ctx)
    saveScene(ctx, ids, ids.chapterId, 1)
    saveScene(ctx, ids, ids.secondChapterId, 1)
    const queued = ctx.scenes.renderEpisode(ids.episodeId)
    if (!queued.ok) throw new Error(queued.error.message)
    await ctx.jobs.settle()
    const job = ctx.jobs.get(queued.data.jobId)
    expect(job?.status).toBe('succeeded')
    expect(job?.render?.state).toBe('Completed')
    expect(job?.render?.outputPath).toContain('EP01/episode.mp4')
    const episode = join(dir, 'library', ids.projectId, 'EP01', 'episode.mp4')
    expect(existsSync(episode)).toBe(true)
    const sceneEncodes = calls.filter((call) => call.args.at(-1) === 'scene.part.mp4').length
    const concat = ctx.scenes.concatChapters(ids.episodeId)
    if (!concat.ok) throw new Error(concat.error.message)
    await ctx.jobs.settle()
    expect(ctx.jobs.get(concat.data.jobId)?.status).toBe('succeeded')
    expect(calls.filter((call) => call.args.at(-1) === 'scene.part.mp4').length).toBe(sceneEncodes)
  })

  it('refuses to concat when a chapter video is missing', async () => {
    const { ctx, dir, calls } = await app({})
    const ids = story(ctx)
    saveScene(ctx, ids, ids.chapterId, 1)
    const queued = ctx.scenes.concatChapters(ids.episodeId)
    if (!queued.ok) throw new Error(queued.error.message)
    await ctx.jobs.settle()
    const job = ctx.jobs.get(queued.data.jobId)
    expect(job?.status).toBe('failed')
    expect(job?.render?.state).toBe('Failed')
    expect(job?.errorMessage).toContain('không render lại cảnh')
    expect(existsSync(join(dir, 'library', ids.projectId, 'EP01', 'episode.mp4'))).toBe(false)
    expect(calls.some((call) => call.args.at(-1) === 'episode.part.mp4')).toBe(false)
  })

  it('cancels a running render before accepting the video', async () => {
    const hold: { release: (() => void) | null } = { release: null }
    const { ctx, dir } = await app({ hold })
    const ids = story(ctx)
    const sceneId = saveScene(ctx, ids, ids.chapterId, 1)
    const queued = ctx.scenes.render(sceneId)
    if (!queued.ok) throw new Error(queued.error.message)
    const pending = ctx.jobs.settle()
    await new Promise((resolve) => setTimeout(resolve, 30))
    const cancelled = ctx.jobs.cancel(queued.data.jobId)
    expect(cancelled.ok).toBe(true)
    hold.release?.()
    await pending
    const job = ctx.jobs.get(queued.data.jobId)
    expect(job?.status).toBe('cancelled')
    expect(job?.render?.state).toBe('Cancelled')
    expect(existsSync(join(dir, 'library', ids.projectId, 'EP01', 'CH01', 'SC001', 'scene.mp4'))).toBe(false)
  })
})
