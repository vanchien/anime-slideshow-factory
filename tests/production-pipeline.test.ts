import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { solidPng, toneWav } from '../src/main/demo-media'
import { createMemorySecretStore } from '../src/main/secrets'
import { storeOpenAiKey } from '../src/main/secret-actions'
import {
  analyzeJapaneseScript,
  estimateImageCountFromAudioSeconds,
  estimateImageCountFromScript,
} from '../src/main/script-analysis'
import { NARRATOR_ID } from '../src/main/voice-bootstrap'
import type { VoicevoxClient } from '../src/main/voicevox'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

const goodProbe = {
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1', display_aspect_ratio: '16:9' },
    { codec_type: 'audio', codec_name: 'aac' },
  ],
  format: { duration: '3.0' },
}

function pcmQuery(text: string) {
  return {
    accent_phrases: [{ moras: [{ text: 'ア', vowel_length: 0.3 }, { text: 'メ', vowel_length: 0.3 }] }],
    speedScale: 1,
  }
}

function fakeVoice(): VoicevoxClient {
  return {
    async version() {
      return { ok: true, version: '0.22.2' }
    },
    async speakers() {
      return {
        ok: true,
        speakers: [{ name: '四国めたん', styles: [{ name: 'ノーマル', id: 2 }], speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff' }],
      }
    },
    async speakersDetailed() {
      return {
        ok: true,
        speakers: [{ name: '四国めたん', styles: [{ name: 'ノーマル', id: 2 }], speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff' }],
      }
    },
    async synthesize({ text }) {
      const duration = Math.max(800, Array.from(text).length * 40)
      return { ok: true, wav: toneWav(duration, 440), query: pcmQuery(text) }
    },
  }
}

async function seedNarrator(ctx: AppContext, dir: string) {
  const previewDir = join(dir, 'voices', NARRATOR_ID)
  mkdirSync(previewDir, { recursive: true })
  const previewPath = join(previewDir, 'preview.wav')
  writeFileSync(previewPath, toneWav(600, 520))
  const now = new Date().toISOString()
  ctx.db.run(
    `UPDATE voice_profiles SET
      name = ?, engine = 'voicevox', model_version = '0.22.2', language = 'ja-JP', sample_rate = 24000,
      license_notes = ?, rights = 'licensed', permission_confirmed = 1, status = 'ready',
      speaker_id = 2, speaker_name = ?, gender = 'female', base_tts_model = 'voicevox',
      approved = 1, locked = 0, updated_at = ?
     WHERE id = ?`,
    'JP-F-NARRATOR-001 (四国めたん)',
    'VOICEVOX licensed narrator for pipeline test.',
    '四国めたん / ノーマル',
    now,
    NARRATOR_ID,
  )
  ctx.db.run('DELETE FROM voice_profile_samples WHERE profile_id = ?', NARRATOR_ID)
  ctx.db.run(
    `INSERT INTO voice_profile_samples (id, profile_id, file_path, sha256, duration_ms, sample_rate, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    'vrf_pipeline_test',
    NARRATOR_ID,
    previewPath,
    'a'.repeat(64),
    600,
    24000,
    now,
  )
  writeFileSync(
    join(dir, 'voices', 'studio.json'),
    JSON.stringify(
      {
        defaultNarratorId: NARRATOR_ID,
        voicevoxNarrator: {
          engineVersion: '0.22.2',
          speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff',
          styleId: 2,
          speakerName: '四国めたん',
          styleName: 'ノーマル',
          speedScale: 0.95,
          pitchScale: 0,
          intonationScale: 1,
          volumeScale: 1,
          credit: 'VOICEVOX:四国めたん',
          licenseNote: 'test',
          previewPath,
        },
      },
      null,
      2,
    ),
    'utf8',
  )
}

describe('script analysis', () => {
  it('splits Japanese narration by place/time/action instead of equal character slices', () => {
    const script = [
      '朝、葵は家を出る。雨が降る。',
      '',
      '夜の街を歩く。突然、雷が鳴る。',
      '',
      '学校の教室で友達と話す。みんな笑う。',
    ].join('\n')
    const result = analyzeJapaneseScript(script, 4)
    expect(result.scenes.length).toBeGreaterThanOrEqual(2)
    expect(result.scenes.some((scene) => scene.location.includes('街') || scene.location.includes('学校') || scene.location.includes('家'))).toBe(
      true,
    )
    expect(result.scenes.every((scene) => scene.imagePrompt.includes('anime 2D'))).toBe(true)
    expect(result.scenes.every((scene) => scene.narrationText.trim().length > 0)).toBe(true)
    expect(estimateImageCountFromAudioSeconds(720)).toBe(60)
  })

  it('plans denser stills for long narration instead of 72s-per-image', () => {
    expect(estimateImageCountFromAudioSeconds(195)).toBe(16)
    const longScript = Array.from({ length: 40 }, (_, i) => `朝の広場で少年が歩いた。夜の森で光が揺れた。場面${i + 1}。`).join('\n\n')
    const result = analyzeJapaneseScript(longScript, estimateImageCountFromScript(longScript))
    expect(result.scenes.length).toBeGreaterThanOrEqual(8)
    expect(result.scenes.every((scene, index) => scene.number === index + 1)).toBe(true)
    expect(result.scenes.every((scene) => scene.imagePrompt.includes('Ordered still'))).toBe(true)
  })

  it('supports 2h+ planning with adaptive cadence under MAX_IMAGES', () => {
    // 2h → 18s/ảnh ≈ 400 stills; 1h → 15s ≈ 240
    expect(estimateImageCountFromAudioSeconds(7200)).toBe(400)
    expect(estimateImageCountFromAudioSeconds(3600)).toBe(240)
    expect(estimateImageCountFromAudioSeconds(7200)).toBeLessThanOrEqual(480)
  })

  it('does not treat status HUD brackets as chapters', () => {
    const script = [
      '### 第1章：運命の始まり',
      '',
      '少年は森へ入った。',
      '',
      '【種族：？？？】',
      '【現在ランク：F】',
      '【進化可能性：測定不能】',
      '',
      '小さな生き物が目を開けた。',
    ].join('\n')
    const result = analyzeJapaneseScript(script, 3)
    expect(result.chapters).toHaveLength(1)
    expect(result.chapters[0]?.title).toContain('第1章')
    expect(result.scenes.some((scene) => scene.narrationText.includes('進化可能性'))).toBe(true)
  })
})

describe('production pipeline e2e', () => {
  it('runs analysis → voice → images → render and writes an mp4', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-pipe-'))
    const secrets = createMemorySecretStore()
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: secrets,
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: '0.22.2' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: true,
      voicevox: fakeVoice(),
      fontInstalled: () => true,
      openaiImages: {
        id: 'openai',
        supportsImageGeneration: () => true,
        async generate({ prompt }) {
          expect(prompt.length).toBeGreaterThan(10)
          return {
            ok: true,
            image: { model: 'gpt-image-1', actualCost: 0.04, bytes: solidPng(64, 36, [40, 80, 140]) },
          }
        },
      },
      ffmpeg: async (_command, args, cwd) => {
        if (args.includes('json')) {
          const name = String(args.at(-1))
          if (!existsSync(join(cwd, name))) return { ok: false, output: 'missing' }
          // Echo encode `-t` lock so A/V sync check matches voice length.
          const marker = join(cwd, '.mock-duration')
          const duration = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : '3.0'
          return { ok: true, output: JSON.stringify({ ...goodProbe, format: { duration } }) }
        }
        const lockIdx = args.indexOf('-t')
        if (lockIdx >= 0 && args[lockIdx + 1]) {
          writeFileSync(join(cwd, '.mock-duration'), String(args[lockIdx + 1]))
        }
        const out = String(args.at(-1))
        const bytes = new Uint8Array(32)
        bytes.set([102, 116, 121, 112], 4)
        writeFileSync(join(cwd, out), bytes)
        return { ok: true, output: '' }
      },
    })
    open.push(ctx)
    await seedNarrator(ctx, dir)
    expect(storeOpenAiKey(ctx.secrets, ctx.logger, 'sk-test-phase3-secret-9999').ok).toBe(true)
    ctx.settings.update({
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      openaiMonthlyCapUsd: 50,
      museMonthlyCapCredits: 50,
      totalMonthlyCapUsd: 100,
      globalImageCap: 50,
      openaiImagePriceUsd: 0.04,
    })

    const project = ctx.projects.create({ name: 'Pipeline JP', idea: 'e2e auto video' })
    expect(project.ok).toBe(true)
    if (!project.ok) return

    const script = '雨が降る。葵は傘を差す。夜の街を歩く。'
    const saved = ctx.production.save({
      projectId: project.data.id,
      episodeTitle: 'Tập thử',
      japaneseScript: script,
      narratorProfileId: NARRATOR_ID,
      imageCount: 3,
      imageCountMode: 'auto',
      subtitlesEnabled: true,
    })
    expect(saved.ok).toBe(true)

    const desk = await ctx.production.get(project.data.id)
    expect(desk.ok && desk.data.narrator?.ready).toBe(true)
    expect(desk.ok && desk.data.blockers.length).toBe(0)

    const started = await ctx.production.start(project.data.id)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.data.blockers).toEqual([])
    expect(started.data.production.status).toBe('running')

    const deadline = Date.now() + 30000
    let final = await ctx.production.get(project.data.id)
    while (Date.now() < deadline) {
      final = await ctx.production.get(project.data.id)
      if (!final.ok) break
      if (final.data.production?.status === 'completed' || final.data.production?.status === 'failed') break
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    expect(final.ok).toBe(true)
    if (!final.ok || !final.data.production) return
    expect(final.data.production.status).toBe('completed')
    expect(final.data.production.stage).toBe('COMPLETED')
    expect(final.data.production.message).toContain('Hoàn tất')
    expect(final.data.production.totalScenes).toBeGreaterThan(0)
    expect(final.data.production.audioDurationMs).toBeGreaterThan(0)
    expect(final.data.production.outputPath).toBeTruthy()
    expect(existsSync(final.data.production.outputPath!)).toBe(true)

    const sceneCount = ctx.db.get<{ total: number }>(
      'SELECT COUNT(*) AS total FROM scenes WHERE project_id = ?',
      project.data.id,
    )
    expect(sceneCount?.total ?? 0).toBeGreaterThan(0)
    const voices = ctx.db.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM voice_takes WHERE project_id = ? AND status = 'succeeded'`,
      project.data.id,
    )
    expect(voices?.total ?? 0).toBeGreaterThan(0)
    const images = ctx.db.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM scene_assets WHERE project_id = ? AND role = 'image'`,
      project.data.id,
    )
    expect(images?.total ?? 0).toBeGreaterThan(0)
  }, 60000)

  it('exports script TXT and full narration audio with custom narrator voice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-pipe-audio-'))
    const exportWav = join(dir, 'out', 'loi-ke.wav')
    mkdirSync(join(dir, 'out'), { recursive: true })
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: '0.22.2' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: true,
      voicevox: fakeVoice(),
      fontInstalled: () => true,
      askSavePath: async ({ filters }) => {
        if (filters.some((item) => item.extensions.includes('txt'))) return join(dir, 'out', 'kich-ban.txt')
        return exportWav
      },
    })
    open.push(ctx)
    await seedNarrator(ctx, dir)
    const project = ctx.projects.create({ name: 'Audio JP', idea: 'export narration' })
    expect(project.ok).toBe(true)
    if (!project.ok) return

    const script = '雨が降る。葵は傘を差す。夜の街を歩く。'
    const exported = await ctx.production.exportScript({
      projectId: project.data.id,
      episodeTitle: 'Tập audio',
      japaneseScript: script,
    })
    expect(exported.ok).toBe(true)
    if (!exported.ok) return
    expect(existsSync(exported.data.filePath)).toBe(true)
    expect(readFileSync(exported.data.filePath, 'utf8')).toContain('雨が降る')

    const saved = ctx.production.save({
      projectId: project.data.id,
      episodeTitle: 'Tập audio',
      japaneseScript: script,
      narratorProfileId: NARRATOR_ID,
      imageCount: 3,
      imageCountMode: 'auto',
      subtitlesEnabled: true,
    })
    expect(saved.ok).toBe(true)

    const desk = await ctx.production.get(project.data.id)
    expect(desk.ok && desk.data.audioBlockers.length).toBe(0)

    const started = await ctx.production.startAudio(project.data.id)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.data.blockers).toEqual([])

    const deadline = Date.now() + 30000
    let final = await ctx.production.get(project.data.id)
    while (Date.now() < deadline) {
      final = await ctx.production.get(project.data.id)
      if (!final.ok) break
      if (final.data.production?.status === 'completed' || final.data.production?.status === 'failed') break
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    expect(final.ok).toBe(true)
    if (!final.ok || !final.data.production) return
    expect(final.data.production.status).toBe('completed')
    expect(final.data.production.outputPath).toBeTruthy()
    expect(final.data.production.outputPath!.toLowerCase().endsWith('.wav')).toBe(true)
    expect(existsSync(final.data.production.outputPath!)).toBe(true)
    expect(final.data.production.audioDurationMs).toBeGreaterThan(0)
    expect(final.data.stageProgress?.narration).toBe('completed')
    expect(final.data.stageProgress?.images.status).toBe('pending')
  }, 60000)

  it('fails clearly when OpenAI key is missing instead of faking images', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-pipe-nokey-'))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: '0.22.2' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: true,
      voicevox: fakeVoice(),
      fontInstalled: () => true,
    })
    open.push(ctx)
    await seedNarrator(ctx, dir)
    ctx.settings.update({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' })
    const project = ctx.projects.create({ name: 'No Key', idea: 'fail honest' })
    if (!project.ok) return
    ctx.production.save({
      projectId: project.data.id,
      episodeTitle: 'Tập 1',
      japaneseScript: '雨が降る。',
      narratorProfileId: NARRATOR_ID,
      imageCount: 1,
      imageCountMode: 'auto',
    })
    const started = await ctx.production.start(project.data.id)
    expect(started.ok && started.data.blockers.some((item) => item.includes('OpenAI'))).toBe(true)
  })
})
