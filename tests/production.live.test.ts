import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { toneWav } from '../src/main/demo-media'
import { createNodeProbe, locateWindowsTool } from '../src/main/probe'
import { createFfmpegRunner } from '../src/main/scene-library'
import { createMemorySecretStore } from '../src/main/secrets'
import { ffprobeArgs, videoMeetsSpec } from '../src/shared/video-render'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

describe('production ffmpeg', () => {
  it('encodes a real 1920x1080 H.264 clip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-live-'))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: createNodeProbe(),
      locateTool: locateWindowsTool,
      detectTools: true,
      autoStartJobs: false,
      ffmpeg: createFfmpegRunner(),
      host: {
        electron: null,
        userData: dir,
        execPath: 'C:\\Program Files\\Anime Slideshow Factory\\Anime Slideshow Factory.exe',
        previousCleanShutdown: null,
      },
    })
    open.push(ctx)
    const report = await ctx.maintenance.qa()
    expect(report.ok).toBe(true)
    if (!report.ok) return
    const ffmpeg = report.data.find((entry) => entry.id === 'ffmpeg')
    const voice = report.data.find((entry) => entry.id === 'voicevox')
    expect(ffmpeg?.status).toBe('pass')
    expect(voice?.detail.length).toBeGreaterThan(0)
  }, 120000)

  it('renders the demo episode and refuses a clone when the model is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-e2e-'))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: createNodeProbe(),
      locateTool: locateWindowsTool,
      detectTools: true,
      autoStartJobs: false,
      ffmpeg: createFfmpegRunner(),
      voiceScriptPath: join(process.cwd(), 'scripts', 'openvoice_v2.py'),
      host: {
        electron: null,
        userData: dir,
        execPath: 'C:\\Program Files\\Anime Slideshow Factory\\Anime Slideshow Factory.exe',
        previousCleanShutdown: null,
      },
    })
    open.push(ctx)
    const demo = ctx.maintenance.demo()
    expect(demo.ok).toBe(true)
    if (!demo.ok) return
    await ctx.jobs.settle()
    const episode = join(dir, 'library', demo.data.projectId, 'EP01', 'episode.mp4')
    expect(existsSync(episode)).toBe(true)
    const settings = ctx.settings.get()
    const probed = await createFfmpegRunner()(settings.ffprobePath, ffprobeArgs(episode), dir)
    expect(probed.ok).toBe(true)
    if (!probed.ok) return
    const spec = videoMeetsSpec(JSON.parse(probed.output))
    expect(spec.ok).toBe(true)

    const first = await ctx.voiceStudio.desk()
    const second = await ctx.voiceStudio.desk()
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.data.engines.find((item) => item.id === 'openvoice_v2')?.status).not.toBe('ready')
    expect(first.data.engines.find((item) => item.id === 'xtts_v2')?.status).toBe('blocked')
    expect(second.data.hardware.gpuName).toBe(first.data.hardware.gpuName)

    const imported = ctx.voiceStudio.importSample({ fileName: 'local.wav', base64: toneWav(400, 440).toString('base64') })
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    const profile = await ctx.voiceStudio.createProfile({
      name: 'Giọng local',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'Mẫu tự thu để thử pipeline, không phải model clone.',
      rights: 'owned',
      permissionConfirmed: true,
      samplePaths: [imported.data.filePath],
    })
    expect(profile.ok).toBe(true)
    if (!profile.ok) return
    const spoken = await ctx.voiceStudio.generate({
      profileId: profile.data.id,
      text: '雨が降る。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(spoken.ok).toBe(false)
    const row = ctx.db.get<{ wav_path: string | null; metadata_json: string }>(
      `SELECT wav_path, metadata_json FROM narration_segments WHERE profile_id = ?`,
      profile.data.id,
    )
    expect(row?.wav_path ?? null).toBeNull()
    expect(readFileSync(join(dir, 'logs', 'app.log'), 'utf8').length).toBeGreaterThan(0)
  }, 180000)
})
