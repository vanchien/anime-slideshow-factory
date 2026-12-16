import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { redactText } from '../src/shared/redact'
import { createAppContext, type AppContext } from '../src/main/context'
import type { EnvironmentProbe } from '../src/main/probe'
import { createMemorySecretStore } from '../src/main/secrets'
import { storeOpenAiKey } from '../src/main/secret-actions'

const open: AppContext[] = []

async function tempApp(probe?: EnvironmentProbe) {
  const dir = mkdtempSync(join(tmpdir(), 'asf-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe:
      probe ?? {
        run: async () => ({ ok: true, output: 'tool ok' }),
        httpGet: async () => ({ ok: false, output: 'offline' }),
      },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
  })
  open.push(ctx)
  return { dir, ctx }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

describe('desktop foundation', () => {
  it('creates, updates, and deletes a project', async () => {
    const { ctx } = await tempApp()
    const created = ctx.projects.create({ name: '  Tập mở đầu  ', idea: 'Một thị trấn mưa.' })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.data.name).toBe('Tập mở đầu')
    expect(ctx.dashboard.get().counts.projects).toBe(1)

    const updated = ctx.projects.update({
      id: created.data.id,
      name: 'Tập 1',
      idea: 'Mưa đêm.',
    })
    expect(updated.ok).toBe(true)
    expect(ctx.projects.list()[0]?.name).toBe('Tập 1')

    const removed = ctx.projects.remove(created.data.id)
    expect(removed.ok).toBe(true)
    expect(ctx.projects.list()).toHaveLength(0)
  })

  it('rejects an empty project name', async () => {
    const { ctx } = await tempApp()
    const result = ctx.projects.create({ name: '   ', idea: '' })
    expect(result.ok).toBe(false)
  })

  it('counts episodes, scenes, images, videos, and running jobs from sqlite', async () => {
    const { ctx } = await tempApp()
    const created = ctx.projects.create({ name: 'P', idea: '' })
    if (!created.ok) throw new Error('project')
    const now = new Date().toISOString()
    ctx.db.run(
      'INSERT INTO episodes (id, project_id, number, title, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)',
      'ep_test_01',
      created.data.id,
      'Tập 1',
      now,
      now,
    )
    ctx.db.run(
      'INSERT INTO scenes (id, project_id, episode_id, number, title, script, status, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)',
      'sc_test_01',
      created.data.id,
      'ep_test_01',
      'Cảnh 1',
      '',
      'draft',
      now,
      now,
    )
    ctx.db.run(
      'INSERT INTO assets (id, project_id, scene_id, kind, file_path, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      'as_image_01',
      created.data.id,
      'sc_test_01',
      'image',
      'C:/images/a.png',
      now,
    )
    ctx.db.run(
      'INSERT INTO assets (id, project_id, scene_id, kind, file_path, created_at) VALUES (?, ?, NULL, ?, ?, ?)',
      'as_video_01',
      created.data.id,
      'video',
      'C:/videos/a.mp4',
      now,
    )
    ctx.db.run(
      `INSERT INTO jobs (
        id, type, status, project_id, payload_json, result_json, error_code, error_message,
        created_at, updated_at, started_at, finished_at
      ) VALUES ('job_running_01', 'system.healthcheck', 'running', NULL, '{}', NULL, NULL, NULL, ?, ?, ?, NULL)`,
      now,
      now,
      now,
    )
    const counts = ctx.dashboard.get().counts
    expect(counts).toMatchObject({
      projects: 1,
      episodes: 1,
      scenes: 1,
      images: 1,
      videos: 1,
      runningJobs: 1,
    })

    expect(ctx.projects.remove(created.data.id).ok).toBe(true)
    expect(ctx.dashboard.get().counts.episodes).toBe(0)
    expect(ctx.dashboard.get().counts.images).toBe(0)
  })

  it('keeps a zero budget until a cap is saved and sums the ledger', async () => {
    const { ctx } = await tempApp()
    expect(ctx.dashboard.get().openai.configured).toBe(false)
    expect(ctx.dashboard.get().openai.remaining).toBe(0)

    const saved = ctx.settings.update({ openaiMonthlyCapUsd: 12.5, museMonthlyCapCredits: 40 })
    expect(saved.ok).toBe(true)
    ctx.db.run(
      `INSERT INTO budget_ledger (id, provider, direction, amount, unit, reason, job_id, created_at)
       VALUES ('led_01', 'openai', 'debit', 2.5, 'USD', 'image', NULL, ?)`,
      new Date().toISOString(),
    )
    const openai = ctx.dashboard.get().openai
    expect(openai.cap).toBe(12.5)
    expect(openai.spent).toBe(2.5)
    expect(openai.remaining).toBe(10)
    expect(ctx.ledger()[0]?.provider).toBe('openai')
  })

  it('drops an API key if it is written into the settings document', async () => {
    const { ctx } = await tempApp()
    ctx.db.run(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('app', ?, ?)`,
      JSON.stringify({ theme: 'light', apiKey: 'sk-this-should-not-survive', dataDir: 'C:/wrong' }),
      new Date().toISOString(),
    )
    const settings = ctx.settings.get()
    expect(settings.theme).toBe('light')
    expect(settings.dataDir).not.toBe('C:/wrong')
    expect(JSON.stringify(settings)).not.toContain('sk-this-should-not-survive')
    const stored = ctx.db.get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'app'")
    expect(stored?.value_json).not.toContain('sk-')
  })

  it('rejects a non-loopback VOICEVOX URL', async () => {
    const { ctx } = await tempApp()
    const result = ctx.settings.update({ voicevoxUrl: 'https://example.com/voice' })
    expect(result.ok).toBe(false)
  })

  it('runs a healthcheck without marking it successful when a required tool fails', async () => {
    const { ctx } = await tempApp({
      run: async (_command, args) => ({
        ok: args[0] !== '-version' || _command === 'python',
        output: 'probe',
      }),
      httpGet: async () => ({ ok: false, output: 'offline' }),
    })
    const queued = ctx.jobs.enqueueHealthcheck()
    expect(queued.status).toBe('queued')
    const cancelled = ctx.jobs.enqueueHealthcheck()
    expect(ctx.jobs.cancel(cancelled.id).ok).toBe(true)
    await ctx.jobs.settle()
    const first = ctx.jobs.get(queued.id)
    const second = ctx.jobs.get(cancelled.id)
    expect(first?.status).toBe('failed')
    expect(first?.errorCode).toBe('tool_failed')
    expect(first?.result?.checks.find((item) => item.name === 'ffmpeg')?.ok).toBe(false)
    expect(second?.status).toBe('cancelled')
  })

  it('stores a secret without writing it to the log', async () => {
    const { dir, ctx } = await tempApp()
    const secret = 'sk-test-secret-value-123456'
    const stored = storeOpenAiKey(ctx.secrets, ctx.logger, secret)
    expect(stored.ok).toBe(true)
    expect(ctx.settings.envelope().openaiKeyStored).toBe(true)
    expect(ctx.secrets.read('openai')).toBe(secret)
    const logText = readFileSync(join(dir, 'logs', 'app.log'), 'utf8')
    expect(logText).not.toContain(secret)
    expect(ctx.logger.list().some((entry) => entry.message.includes(secret))).toBe(false)
  })

  it('redacts secret-shaped text', () => {
    expect(redactText('token=abc.def value')).toContain('[redacted]')
    expect(redactText('sk-abcdefghijklmnopqrstuvwxyz')).toBe('[redacted]')
  })
})
