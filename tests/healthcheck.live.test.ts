import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createNodeProbe } from '../src/main/probe'
import { createMemorySecretStore } from '../src/main/secrets'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

describe('local tools', () => {
  it('records a real FFmpeg, FFprobe, and Python check', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-live-'))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: createNodeProbe(),
      locateTool: async (name) => name,
      detectTools: false,
      autoStartJobs: false,
    })
    open.push(ctx)
    ctx.settings.update({
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      pythonPath: 'python',
      voicevoxUrl: 'http://127.0.0.1:50021',
    })
    const queued = ctx.jobs.enqueueHealthcheck()
    await ctx.jobs.settle()
    const job = ctx.jobs.get(queued.id)
    const checks = job?.result?.checks ?? []
    expect(checks.find((item) => item.name === 'ffmpeg')?.ok).toBe(true)
    expect(checks.find((item) => item.name === 'ffprobe')?.ok).toBe(true)
    expect(checks.find((item) => item.name === 'python')?.ok).toBe(true)
    expect(job?.status).toBe('succeeded')
    expect(job?.result?.readyForRender).toBe(true)
  })
})
