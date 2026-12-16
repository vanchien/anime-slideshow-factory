import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'
import type { VoicevoxClient } from '../src/main/voicevox'
import { isMp4 } from '../src/shared/scene-files'
import { wavDurationMs } from '../src/shared/subtitles'

const open: AppContext[] = []

const goodProbe = {
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1', display_aspect_ratio: '16:9' },
    { codec_type: 'audio', codec_name: 'aac' },
  ],
  format: { duration: '2.0' },
}

const offlineVoice: VoicevoxClient = {
  version: async () => ({ ok: false, message: 'Không kết nối được VOICEVOX' }),
  speakers: async () => ({ ok: false, message: 'Không kết nối được VOICEVOX' }),
  speakersDetailed: async () => ({ ok: false, message: 'Không kết nối được VOICEVOX' }),
  synthesize: async () => ({ ok: false, message: 'Không kết nối được VOICEVOX' }),
}

async function app() {
  const dir = mkdtempSync(join(tmpdir(), 'asf-qa-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    fontInstalled: () => true,
    voicevox: offlineVoice,
    host: {
      electron: null,
      userData: dir,
      execPath: 'C:\\Program Files\\Anime Slideshow Factory\\Anime Slideshow Factory.exe',
      previousCleanShutdown: false,
    },
    ffmpeg: async (_command, args, cwd) => {
      if (args.includes('json')) {
        const name = String(args.at(-1))
        if (!existsSync(join(cwd, name))) return { ok: false, output: 'missing' }
        const wavPath = join(cwd, 'voice.wav')
        const voiceMs = existsSync(wavPath) ? wavDurationMs(readFileSync(wavPath)) : null
        const probe = voiceMs && voiceMs > 0 ? { ...goodProbe, format: { duration: (voiceMs / 1000).toFixed(3) } } : goodProbe
        return { ok: true, output: JSON.stringify(probe) }
      }
      const bytes = new Uint8Array(16)
      bytes.set([102, 116, 121, 112], 4)
      const { writeFileSync } = await import('node:fs')
      writeFileSync(join(cwd, String(args.at(-1))), bytes)
      return { ok: true, output: '' }
    },
  })
  open.push(ctx)
  return { ctx, dir }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function item(items: { id: string; status: string; detail: string }[], id: string) {
  const found = items.find((entry) => entry.id === id)
  if (!found) throw new Error(`missing ${id}`)
  return found
}

describe('production qa', () => {
  it('backs up the database and keeps the newest copies', async () => {
    const { ctx, dir } = await app()
    const first = await ctx.maintenance.backup()
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(readFileSync(first.data.file).subarray(0, 15).toString()).toBe('SQLite format 3')
    for (let index = 0; index < 10; index += 1) await ctx.maintenance.backup()
    const names = readdirSync(join(dir, 'backups')).filter((name) => name.startsWith('asf-') && name.endsWith('.sqlite'))
    expect(names.length).toBeLessThanOrEqual(8)
    expect(names.length).toBe(8)
  })

  it('reports missing services honestly and passes local checks', async () => {
    const { ctx } = await app()
    const before = await ctx.maintenance.qa()
    expect(before.ok).toBe(true)
    if (!before.ok) return
    expect(item(before.data, 'electron').status).toBe('fail')
    expect(item(before.data, 'sqlite').status).toBe('pass')
    expect(item(before.data, 'openai').detail).toContain('Chưa lưu')
    expect(item(before.data, 'muse').status).toBe('fail')
    expect(item(before.data, 'fallback').status).toBe('pass')
    expect(item(before.data, 'budget').status).toBe('pass')
    expect(item(before.data, 'image_download').status).toBe('pass')
    expect(item(before.data, 'character').status).toBe('fail')
    expect(item(before.data, 'voicevox').detail).toContain('VOICEVOX')
    expect(item(before.data, 'subtitle').status).toBe('fail')
    expect(item(before.data, 'scene_link').status).toBe('fail')
    expect(item(before.data, 'ffmpeg').status).toBe('pass')
    expect(item(before.data, 'job_recovery').status).toBe('pass')
    expect(item(before.data, 'restart').detail).toContain('không đóng sạch')

    const created = ctx.maintenance.demo()
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.data.created).toBe(true)
    expect(created.data.jobId).toBeTruthy()
    const again = ctx.maintenance.demo()
    expect(again.ok && again.data.created).toBe(false)
    expect(again.ok && again.data.projectId).toBe(created.data.projectId)

    const after = await ctx.maintenance.qa()
    expect(after.ok).toBe(true)
    if (!after.ok) return
    expect(item(after.data, 'character').status).toBe('pass')
    expect(item(after.data, 'subtitle').status).toBe('pass')
    expect(item(after.data, 'scene_link').status).toBe('pass')
    expect(item(after.data, 'openai').status).toBe('fail')

    await ctx.jobs.settle()
    const outputs = ctx.scenes.outputs(created.data.projectId)
    expect(outputs.ok).toBe(true)
    if (!outputs.ok) return
    const episode = outputs.data.find((output) => output.scope === 'episode')
    expect(episode).toBeTruthy()
    expect(episode && isMp4(new Uint8Array(readFileSync(episode.filePath)))).toBe(true)
    const roles = ctx.db.all<{ role: string }>('SELECT role FROM scene_assets WHERE project_id = ?', created.data.projectId)
    expect(roles.filter((row) => row.role === 'image')).toHaveLength(3)
    expect(roles.filter((row) => row.role === 'voice')).toHaveLength(3)
    expect(roles.filter((row) => row.role === 'ass')).toHaveLength(3)
  })

  it('requeues a running job after the database is opened again', async () => {
    const { ctx, dir } = await app()
    const now = new Date().toISOString()
    ctx.db.run(
      `INSERT INTO jobs (id, type, status, project_id, payload_json, created_at, updated_at)
       VALUES ('job_recover1', 'episode.render', 'running', NULL, '{}', ?, ?)`,
      now,
      now,
    )
    ctx.dispose()
    open.pop()
    const next = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      voicevox: offlineVoice,
    })
    open.push(next)
    const row = next.db.get<{ status: string; error_code: string }>('SELECT status, error_code FROM jobs WHERE id = ?', 'job_recover1')
    expect(row?.status).toBe('queued')
    expect(row?.error_code).toBe('worker_stopped')
    const report = await next.maintenance.qa()
    expect(report.ok && item(report.data, 'job_recovery').detail).toContain('1 job')
  })
})
