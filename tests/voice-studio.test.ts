import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { toneWav } from '../src/main/demo-media'
import { createMemorySecretStore } from '../src/main/secrets'
import type { VoicevoxClient } from '../src/main/voicevox'
import { readPcm16 } from '../src/shared/voice-studio'

const open: AppContext[] = []

const speakers = [{ name: 'Test speaker', styles: [{ id: 1, name: 'ノーマル' }] }]

function voicevox(fail = false): VoicevoxClient {
  return {
    version: async () => (fail ? { ok: false, message: 'Không kết nối được VOICEVOX' } : { ok: true, version: '0.0-test' }),
    speakers: async () => (fail ? { ok: false, message: 'Không kết nối được VOICEVOX' } : { ok: true, speakers }),
    speakersDetailed: async () =>
      fail
        ? { ok: false, message: 'Không kết nối được VOICEVOX' }
        : {
            ok: true,
            speakers: speakers.map((speaker) => ({
              ...speaker,
              speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff',
            })),
          },
    synthesize: async ({ text }) => {
      if (fail) return { ok: false, message: 'Không kết nối được VOICEVOX' }
      return { ok: true, wav: new Uint8Array(toneWav(700, text.includes('傘') ? 520 : 440)), query: {} }
    },
  }
}

function command(cuda = false) {
  return async (commandName: string) => {
    if (commandName.includes('nvidia-smi')) {
      return cuda
        ? { ok: true, output: 'NVIDIA GeForce RTX 4060 Ti, 16384' }
        : { ok: false, output: 'Thiếu CUDA' }
    }
    return { ok: true, output: JSON.stringify({ openvoice: false, melo: false }) }
  }
}

function python(mode: 'wav' | 'error' | 'loud') {
  return async (_python: string, _script: string, payload: unknown) => {
    if (mode === 'error') return { ok: false, output: JSON.stringify({ ok: false, message: 'OpenVoice V2 lỗi: checkpoint missing' }) }
    const job = payload as { output?: string; text?: string }
    if (!job.output) return { ok: false, output: 'missing output' }
    const quiet = mode === 'loud' && (job.text ?? '').includes('傘')
    writeFileSync(job.output, toneWav(quiet ? 500 : 900, quiet ? 80 : 440))
    if (quiet) {
      const bytes = readFileSync(job.output)
      for (let index = 44; index < bytes.length; index += 2) bytes.writeInt16LE(Math.round((bytes.readInt16LE(index) || 0) / 20), index)
      writeFileSync(job.output, bytes)
    }
    return { ok: true, output: JSON.stringify({ ok: true, modelVersion: 'test-double', device: 'cpu', cloned: false, speedApplied: true, note: 'test double' }) }
  }
}

async function app(options?: { cuda?: boolean; pythonMode?: 'wav' | 'error' | 'loud'; voicevoxDown?: boolean; ffmpeg?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'asf-voice-'))
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: false, output: 'offline' }) },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    voicevox: voicevox(options?.voicevoxDown === true),
    voiceCommand: command(options?.cuda === true),
    voicePython: python(options?.pythonMode ?? 'wav'),
    ffmpeg: options?.ffmpeg
      ? async (_command, args) => {
          const output = String(args.at(-1))
          writeFileSync(output, toneWav(600, 330))
          return { ok: true, output: '' }
        }
      : undefined,
  })
  open.push(ctx)
  return { ctx, dir }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

async function scene(ctx: AppContext) {
  const project = ctx.projects.create({ name: 'Voice project', idea: 'Thử giọng local.' })
  if (!project.ok) throw new Error(project.error.message)
  const episode = ctx.story.saveEpisode({ projectId: project.data.id, number: 1, title: 'Tập', summary: '' })
  if (!episode.ok) throw new Error(episode.error.message)
  const chapter = ctx.story.saveChapter({ projectId: project.data.id, episodeId: episode.data.id, number: 1, title: 'Chương', summary: '' })
  if (!chapter.ok) throw new Error(chapter.error.message)
  const saved = ctx.story.saveScene({
    projectId: project.data.id,
    episodeId: episode.data.id,
    chapterId: chapter.data.id,
    number: 1,
    title: 'Mưa',
    content: 'Aoi đứng.',
    setting: 'phố',
    timeLabel: 'đêm',
    timeOrder: 1,
    cast: [],
    action: 'đứng',
    emotion: 'buồn',
    camera: 'trung cảnh',
    lighting: 'đèn',
    imagePrompt: '',
    negativePrompt: '',
    narration: '雨が降る。葵は傘を差す。',
    continuity: [],
    props: [],
  })
  if (!saved.ok) throw new Error(saved.error.message)
  const character = ctx.story.saveCharacter({
    projectId: project.data.id,
    name: 'Aoi',
    age: '17',
    gender: 'nữ',
    appearance: '',
    hairColor: 'đen',
    hairStyle: '',
    eyes: '',
    outfit: 'áo thủy thủ',
    accessories: '',
    personality: '',
    voice: '',
    referenceImages: [],
    negativePrompt: '',
    characterLock: true,
    debutEpisode: 1,
    exitEpisode: null,
  })
  if (!character.ok) throw new Error(character.error.message)
  return { projectId: project.data.id, sceneId: saved.data.id, characterId: character.data.id }
}

describe('voice cloning studio', () => {
  it('imports a wav sample and stores its hash on a permitted profile', async () => {
    const { ctx } = await app()
    const imported = ctx.voiceStudio.importSample({ fileName: 'mine.wav', base64: toneWav(500, 440).toString('base64') })
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.data.durationMs).toBeGreaterThan(0)
    expect(imported.data.peaks.length).toBeGreaterThan(10)
    const rejected = await ctx.voiceStudio.createProfile({
      name: 'Không phép',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'ghi chú đủ dài',
      rights: 'owned',
      permissionConfirmed: false,
      samplePaths: [imported.data.filePath],
    })
    expect(rejected.ok).toBe(false)
    const created = await ctx.voiceStudio.createProfile({
      name: 'Giọng của tôi',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'Mẫu tự thu ngày 2026-11-08, tôi sở hữu.',
      rights: 'owned',
      permissionConfirmed: true,
      samplePaths: [imported.data.filePath],
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.data.referenceAudioHashes[0]).toMatch(/^[a-f0-9]{64}$/)
    expect(created.data.permissionConfirmed).toBe(true)
    expect(existsSync(created.data.referenceAudioPaths[0] ?? '')).toBe(true)
    const blocked = await ctx.voiceStudio.createProfile({
      name: 'XTTS',
      engine: 'xtts_v2',
      language: 'ja',
      licenseNotes: 'Không được kích hoạt.',
      rights: 'licensed',
      permissionConfirmed: true,
    })
    expect(blocked.ok).toBe(false)
  })

  it('generates Japanese segments, retries one, and joins them', async () => {
    const { ctx, dir } = await app({ ffmpeg: true })
    const imported = ctx.voiceStudio.importSample({ fileName: 'mine.wav', base64: toneWav(500, 440).toString('base64') })
    if (!imported.ok) throw new Error(imported.error.message)
    const normalized = await ctx.voiceStudio.prepare({ filePath: imported.data.filePath, action: 'normalize' })
    expect(normalized.ok).toBe(true)
    if (!normalized.ok) return
    expect(existsSync(normalized.data.filePath)).toBe(true)
    expect(existsSync(imported.data.filePath)).toBe(true)
    const created = await ctx.voiceStudio.createProfile({
      name: 'Giọng của tôi',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'Mẫu tự thu, tôi sở hữu.',
      rights: 'owned',
      permissionConfirmed: true,
      samplePaths: [imported.data.filePath],
    })
    if (!created.ok) throw new Error(created.error.message)
    const story = await scene(ctx)
    const whisper = await ctx.voiceStudio.generate({
      profileId: created.data.id,
      text: '雨が降る。',
      emotion: 'whisper',
      speed: 1,
      pauseMs: 100,
      pitch: null,
    })
    expect(whisper.ok).toBe(false)
    const generated = await ctx.voiceStudio.generate({
      profileId: created.data.id,
      sceneId: story.sceneId,
      text: '雨が降る。葵は傘を差す。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 100,
      pitch: null,
    })
    expect(generated.ok).toBe(true)
    if (!generated.ok) return
    expect(generated.data).toHaveLength(2)
    expect(generated.data.every((segment) => segment.sceneId === story.sceneId && segment.metadata.cloned === false)).toBe(true)
    expect(generated.data.every((segment) => segment.wavPath && existsSync(segment.wavPath))).toBe(true)
    const sceneFolder = join(dir, 'library', story.projectId, 'EP01', 'CH01', 'SC001')
    expect(existsSync(join(sceneFolder, 'voice.wav'))).toBe(true)
    const srt = readFileSync(join(sceneFolder, 'subtitle_ja.srt'), 'utf8')
    expect(srt).toContain('雨が降る')
    expect(srt).toContain('-->')
    const retried = await ctx.voiceStudio.retry(generated.data[1]?.id)
    expect(retried.ok).toBe(true)
    const joined = await ctx.voiceStudio.concat(story.sceneId)
    expect(joined.ok).toBe(true)
    if (!joined.ok) return
    const pcm = readPcm16(new Uint8Array(readFileSync(joined.data.filePath)))
    expect(pcm).not.toBeNull()
    expect(joined.data.durationMs).toBeGreaterThan(1000)
    const quality = ctx.voiceStudio.quality(generated.data[0]?.id)
    expect(quality.ok).toBe(true)
    if (!quality.ok) return
    expect(quality.data.find((item) => item.id === 'pronunciation')?.status).toBe('unavailable')
    expect(quality.data.find((item) => item.id === 'content')?.status).toBe('unavailable')
    const kept = ctx.voiceStudio.approve(generated.data[0]?.id)
    expect(kept.ok).toBe(true)
    const locked = await ctx.voiceStudio.retry(generated.data[0]?.id)
    expect(locked.ok).toBe(false)
    ctx.db.run(
      `INSERT INTO voice_licenses (
        id, profile_id, sample_source, license_owner, license_type, commercial_use_allowed,
        voice_cloning_allowed, derivative_audio_allowed, redistribution_allowed, attribution_required,
        attribution_text, license_document_path, acquisition_date, expiration_date, permission_verified,
        verification_notes, status, created_at, updated_at
      ) VALUES (?, ?, 'local', 'owner', 'personal', 0, 1, 0, 0, 0, '', NULL, '2020-01-01', '2020-02-01', 1, '', 'expired', ?, ?)`,
      'lic_expired_001',
      created.data.id,
      new Date().toISOString(),
      new Date().toISOString(),
    )
    const expired = await ctx.voiceStudio.generate({
      profileId: created.data.id,
      text: '夜の街を歩く。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(expired.ok).toBe(false)
    const template = await ctx.voiceStudio.generate({
      profileId: 'voc_jp_f_narrator_001',
      text: '雨が降る。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(template.ok).toBe(false)
  })

  it('flags uneven segments and keeps the profile after restart', async () => {
    const { ctx, dir } = await app({ pythonMode: 'loud' })
    const imported = ctx.voiceStudio.importSample({ fileName: 'mine.wav', base64: toneWav(500, 440).toString('base64') })
    if (!imported.ok) throw new Error(imported.error.message)
    const created = await ctx.voiceStudio.createProfile({
      name: 'Giọng của tôi',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'Mẫu tự thu, tôi sở hữu.',
      rights: 'owned',
      permissionConfirmed: true,
      samplePaths: [imported.data.filePath],
    })
    if (!created.ok) throw new Error(created.error.message)
    const story = await scene(ctx)
    const generated = await ctx.voiceStudio.generate({
      profileId: created.data.id,
      sceneId: story.sceneId,
      text: '雨が降る。葵は傘を差す。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(generated.ok).toBe(true)
    if (!generated.ok) return
    const quality = ctx.voiceStudio.quality(generated.data[0]?.id)
    expect(quality.ok && quality.data.find((item) => item.id === 'loudness')?.status).toBe('fail')
    const assigned = ctx.voiceStudio.assignCharacter({ characterId: story.characterId, profileId: created.data.id })
    expect(assigned.ok).toBe(true)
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
      voicevox: voicevox(),
      voiceCommand: command(false),
      voicePython: python('wav'),
    })
    open.push(next)
    const profiles = next.voiceStudio.profiles.list()
    expect(profiles.map((profile) => profile.id)).toContain(created.data.id)
    expect(next.voiceStudio.profiles.assignments()[0]?.profileId).toBe(created.data.id)
  })

  it('uses VOICEVOX only as fallback and reports missing CUDA or a model error', async () => {
    const down = await app({ voicevoxDown: true })
    const desk = await down.ctx.voiceStudio.desk()
    expect(desk.ok).toBe(true)
    if (!desk.ok) return
    expect(desk.data.hardware.cuda).toBe(false)
    expect(desk.data.hardware.selectedDevice).toBe('cpu')
    expect(desk.data.engines.find((item) => item.id === 'voicevox')?.status).toBe('unavailable')
    expect(desk.data.engines.find((item) => item.id === 'xtts_v2')?.status).toBe('blocked')
    const missingSpeaker = await down.ctx.voiceStudio.createProfile({
      name: 'Fallback',
      engine: 'voicevox',
      language: 'ja',
      licenseNotes: 'Speaker local được phép dùng.',
      rights: 'licensed',
      permissionConfirmed: true,
      speakerId: 1,
    })
    expect(missingSpeaker.ok).toBe(false)

    const ready = await app()
    const fallback = await ready.ctx.voiceStudio.createProfile({
      name: 'Fallback',
      engine: 'voicevox',
      language: 'ja',
      licenseNotes: 'Speaker local được phép dùng.',
      rights: 'licensed',
      permissionConfirmed: true,
      speakerId: 1,
    })
    expect(fallback.ok).toBe(true)
    if (!fallback.ok) return
    const spoken = await ready.ctx.voiceStudio.generate({
      profileId: fallback.data.id,
      text: '雨が降る。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(spoken.ok).toBe(true)
    if (!spoken.ok) return
    expect(spoken.data[0]?.metadata.cloned).toBe(false)
    expect(spoken.data[0]?.metadata.engine).toBe('voicevox')
    const pcm = readPcm16(new Uint8Array(readFileSync(spoken.data[0]?.wavPath ?? '')))
    expect(pcm && pcm.samples.length).toBeGreaterThan(100)

    const forced = await app()
    const saved = forced.ctx.voiceStudio.saveConfig({ device: 'cuda', vramLimitMb: 8192, openVoiceCheckpoint: '' })
    expect(saved.ok).toBe(true)
    const imported = forced.ctx.voiceStudio.importSample({ fileName: 'mine.wav', base64: toneWav(400, 440).toString('base64') })
    if (!imported.ok) throw new Error(imported.error.message)
    const profile = await forced.ctx.voiceStudio.createProfile({
      name: 'CUDA',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'Mẫu tự thu, tôi sở hữu.',
      rights: 'owned',
      permissionConfirmed: true,
      samplePaths: [imported.data.filePath],
    })
    if (!profile.ok) throw new Error(profile.error.message)
    const noCuda = await forced.ctx.voiceStudio.generate({
      profileId: profile.data.id,
      text: '雨が降る。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(noCuda.ok).toBe(false)
    if (noCuda.ok) return
    expect(noCuda.error.message).toContain('CUDA')

    const broken = await app({ pythonMode: 'error', cuda: true })
    broken.ctx.voiceStudio.saveConfig({ device: 'cpu', vramLimitMb: 8192, openVoiceCheckpoint: 'C:\\models\\openvoice' })
    const sample = broken.ctx.voiceStudio.importSample({ fileName: 'mine.wav', base64: toneWav(400, 440).toString('base64') })
    if (!sample.ok) throw new Error(sample.error.message)
    const modelProfile = await broken.ctx.voiceStudio.createProfile({
      name: 'Model lỗi',
      engine: 'openvoice_v2',
      language: 'ja',
      licenseNotes: 'Mẫu tự thu, tôi sở hữu.',
      rights: 'owned',
      permissionConfirmed: true,
      samplePaths: [sample.data.filePath],
    })
    if (!modelProfile.ok) throw new Error(modelProfile.error.message)
    const failed = await broken.ctx.voiceStudio.generate({
      profileId: modelProfile.data.id,
      text: '雨が降る。',
      emotion: 'anime',
      speed: 1,
      pauseMs: 0,
      pitch: null,
    })
    expect(failed.ok).toBe(false)
    if (failed.ok) return
    expect(failed.error.message).toContain('checkpoint')
    const row = broken.ctx.db.get<{ wav_path: string | null; status: string }>('SELECT wav_path, status FROM narration_segments WHERE profile_id = ?', modelProfile.data.id)
    expect(row?.status).toBe('failed')
    expect(row?.wav_path).toBeNull()
  })
})
