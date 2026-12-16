import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { toneWav } from '../src/main/demo-media'
import { createMemorySecretStore } from '../src/main/secrets'
import type { VoicevoxClient } from '../src/main/voicevox'
import { AUDIOBOOK_PREVIEW_TEXT, NARRATOR_ID } from '../src/main/voice-bootstrap'
import { readPcm16 } from '../src/shared/voice-studio'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function voicevox(): VoicevoxClient {
  return {
    version: async () => ({ ok: true, version: '0.26.2-test' }),
    speakers: async () => ({
      ok: true,
      speakers: [
        {
          name: '九州そら',
          speakerUuid: '481fb609-6446-4870-9f46-90c4dd623403',
          styles: [{ name: 'ノーマル', id: 16 }],
        },
        {
          name: '波音リツ',
          speakerUuid: 'b1a81618-b27b-40d2-b0ea-27a9ad408c4b',
          styles: [{ name: 'ノーマル', id: 9 }],
        },
        {
          name: '四国めたん',
          speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff',
          styles: [{ name: 'ノーマル', id: 2 }],
        },
      ],
    }),
    speakersDetailed: async () => ({
      ok: true,
      speakers: [
        {
          name: '九州そら',
          speakerUuid: '481fb609-6446-4870-9f46-90c4dd623403',
          styles: [{ name: 'ノーマル', id: 16 }],
        },
        {
          name: '波音リツ',
          speakerUuid: 'b1a81618-b27b-40d2-b0ea-27a9ad408c4b',
          styles: [{ name: 'ノーマル', id: 9 }],
        },
        {
          name: '四国めたん',
          speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff',
          styles: [{ name: 'ノーマル', id: 2 }],
        },
      ],
    }),
    synthesize: async ({ text, speaker, speedScale }) => ({
      ok: true,
      wav: new Uint8Array(
        toneWav(900 + (speaker ?? 0), text.includes('静かな夜') ? 900 : 440),
      ),
      query: { speedScale: speedScale ?? 1 },
    }),
  }
}

async function bootDir() {
  const dir = mkdtempSync(join(tmpdir(), 'asf-boot-'))
  const catalog = join(dir, 'voicevox_female_speakers.json')
  const candidates = join(dir, 'voicevox_audiobook_candidates.json')
  copyFileSync(join(process.cwd(), 'config', 'voicevox_female_speakers.json'), catalog)
  copyFileSync(join(process.cwd(), 'config', 'voicevox_audiobook_candidates.json'), candidates)
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    voicevox: voicevox(),
    voiceFemaleCatalogPath: catalog,
    voiceAudiobookCandidatesPath: candidates,
  })
  open.push(ctx)
  return { dir, ctx }
}

describe('voice bootstrap audition', () => {
  it('installs engine without locking a default narrator', async () => {
    const { ctx } = await bootDir()
    const result = await ctx.voiceBootstrap.run(false)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.installed).toBe(true)
    expect(result.data.ready).toBe(false)
    expect(result.data.candidates).toHaveLength(3)
    expect(result.data.candidates.every((item) => item.available)).toBe(true)
    expect(result.data.candidates[0]?.name).toBe('九州そら')
    expect(result.data.candidates[0]?.styleId).toBe(16)
    expect(AUDIOBOOK_PREVIEW_TEXT.includes('静かな夜')).toBe(true)
    const desk = await ctx.production.get(
      (
        await (async () => {
          const project = ctx.projects.create({ name: 'No default yet', idea: 'test' })
          if (!project.ok) throw new Error(project.error.message)
          return project.data.id
        })()
      ),
    )
    expect(desk.ok && desk.data.narrator?.ready).toBe(false)
  })

  it('generates real previews then selects default only after user confirm', async () => {
    const { ctx } = await bootDir()
    await ctx.voiceBootstrap.run(false)
    const preview = await ctx.voiceBootstrap.generatePreview({
      key: 'kyushu_sora',
      params: { speedScale: 0.95, pitchScale: 0, intonationScale: 1, volumeScale: 1, pauseSec: 0.18 },
    })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const sora = preview.data.candidates.find((item) => item.key === 'kyushu_sora')
    expect(sora?.previewValid).toBe(true)
    expect(sora?.previewPath && existsSync(sora.previewPath)).toBe(true)
    const pcm = readPcm16(new Uint8Array(readFileSync(sora?.previewPath ?? '')))
    expect(pcm && pcm.samples.length).toBeGreaterThan(100)

    const blocked = await ctx.voiceBootstrap.selectDefault({ key: 'namine_ritsu' })
    expect(blocked.ok).toBe(false)

    await ctx.voiceBootstrap.generatePreview({ key: 'namine_ritsu' })
    await ctx.voiceBootstrap.generatePreview({ key: 'shikoku_metan' })
    const selected = await ctx.voiceBootstrap.selectDefault({
      key: 'kyushu_sora',
      params: { speedScale: 0.94, pitchScale: -0.02, intonationScale: 1, volumeScale: 1, pauseSec: 0.18 },
    })
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.data.ready).toBe(true)
    expect(selected.data.speakerName).toBe('九州そら')
    expect(selected.data.speakerId).toBe(16)
    expect(selected.data.credit).toBe('VOICEVOX:九州そら')

    const profile = ctx.voiceStudio.profiles.get(NARRATOR_ID)
    expect(profile.ok).toBe(true)
    if (!profile.ok) return
    expect(profile.data.speakerId).toBe(16)
    expect(profile.data.approved).toBe(true)

    const desk = await ctx.voiceStudio.desk()
    expect(desk.ok && desk.data.config.defaultNarratorId).toBe(NARRATOR_ID)
    expect(desk.ok && desk.data.config.voicevoxNarrator?.styleId).toBe(16)
    expect(desk.ok && desk.data.config.voicevoxNarrator?.speedScale).toBe(0.94)

    const project = ctx.projects.create({ name: 'With default', idea: 'test' })
    expect(project.ok).toBe(true)
    if (!project.ok) return
    const production = await ctx.production.get(project.data.id)
    expect(production.ok && production.data.narrator?.id).toBe(NARRATOR_ID)
    expect(production.ok && production.data.narrator?.ready).toBe(true)
  })
})
