import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

describe('create video workspace', () => {
  it('saves a Japanese script draft and blocks generation without a ready narrator', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-prod-'))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      voiceCommand: async () => ({ ok: false, output: 'no gpu probe' }),
      voicePython: async () => ({ ok: false, output: '{}' }),
    })
    open.push(ctx)
    const project = ctx.projects.create({ name: 'Phim thử', idea: 'kịch bản' })
    expect(project.ok).toBe(true)
    if (!project.ok) return
    const saved = ctx.production.save({
      projectId: project.data.id,
      episodeTitle: 'Tập 1',
      japaneseScript: '雨が降る。葵は傘を差す。',
      narratorProfileId: 'voc_jp_f_narrator_001',
      imageCount: 100,
    })
    expect(saved.ok).toBe(true)
    const desk = await ctx.production.get(project.data.id)
    expect(desk.ok).toBe(true)
    if (!desk.ok) return
    expect(desk.data.characterCount).toBeGreaterThan(0)
    expect(desk.data.narrator?.ready).toBe(false)
    expect(
      desk.data.blockers.some(
        (item) =>
          item.includes('mặc định') ||
          item.includes('Select as Default') ||
          item.includes('mẫu') ||
          item.includes('quyền') ||
          item.includes('Engine'),
      ),
    ).toBe(true)
    const started = await ctx.production.start(project.data.id)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.data.blockers.length).toBeGreaterThan(0)
    expect(started.data.production.status).toBe('blocked')
  })
})
