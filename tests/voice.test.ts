import { mkdtempSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createMemorySecretStore } from '../src/main/secrets'
import type { VoicevoxClient } from '../src/main/voicevox'
import {
  buildSubtitles,
  cuesToAss,
  splitCueTexts,
  wavDurationMs,
  type VoiceQuery,
} from '../src/shared/subtitles'

const open: AppContext[] = []

function pcmWav(durationMs: number, sampleRate = 8000): Uint8Array {
  const channels = 1
  const bits = 16
  const blockAlign = (channels * bits) / 8
  const byteRate = sampleRate * blockAlign
  const dataSize = Math.round((durationMs / 1000) * byteRate)
  const bytes = new Uint8Array(44 + dataSize)
  const view = new DataView(bytes.buffer)
  bytes.set([82, 73, 70, 70], 0)
  view.setUint32(4, 36 + dataSize, true)
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bits, true)
  bytes.set([100, 97, 116, 97], 36)
  view.setUint32(40, dataSize, true)
  return bytes
}

function queryFor(text: string): VoiceQuery {
  if (text.startsWith('アオイ')) {
    return {
      accent_phrases: [{ moras: [{ text: 'ア', vowel_length: 0.2 }, { text: 'オ', vowel_length: 0.2 }, { text: 'イ', vowel_length: 0.2 }] }],
      speedScale: 1,
    }
  }
  if (text.includes('アメ') || text.startsWith('アメ')) {
    return {
      accent_phrases: [
        { moras: [{ text: 'ア', vowel_length: 0.1 }, { text: 'メ', vowel_length: 0.1 }] },
        { moras: [{ text: 'カ', vowel_length: 0.4 }, { text: 'ゼ', vowel_length: 0.4 }] },
      ],
      speedScale: 1,
    }
  }
  return { accent_phrases: [], speedScale: 1 }
}

function fakeClient(mode: 'ok' | 'down' | 'bad-wav' | 'retry' = 'ok') {
  const calls: string[] = []
  let failures = 0
  const client: VoicevoxClient = {
    async version() {
      if (mode === 'down') return { ok: false, message: 'Không kết nối được VOICEVOX.' }
      return { ok: true, version: '0.22.2' }
    },
    async speakers() {
      if (mode === 'down') return { ok: false, message: 'Không kết nối được VOICEVOX.' }
      return { ok: true, speakers: [{ name: 'めたん', styles: [{ name: 'ノーマル', id: 2 }], speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff' }] }
    },
    async speakersDetailed() {
      if (mode === 'down') return { ok: false, message: 'Không kết nối được VOICEVOX.' }
      return {
        ok: true,
        speakers: [{ name: 'めたん', styles: [{ name: 'ノーマル', id: 2 }], speakerUuid: '7ffcb7ce-00ec-4bdc-82cd-45a8889e43ff' }],
      }
    },
    async synthesize({ text }) {
      calls.push(text)
      if (mode === 'bad-wav') return { ok: true, wav: new Uint8Array([1, 2, 3, 4]), query: {} }
      if (mode === 'retry' && text.includes('エラー')) {
        failures += 1
        if (failures === 1) return { ok: false, message: 'engine error' }
      }
      return { ok: true, wav: pcmWav(1000), query: queryFor(text) }
    },
  }
  return { client, calls }
}

async function app(client: VoicevoxClient) {
  const dir = mkdtempSync(join(tmpdir(), 'asf-voice-'))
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
    voicevox: client,
    fontInstalled: () => false,
  })
  open.push(ctx)
  return { ctx, dir }
}

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

async function scene(ctx: AppContext, title: string, narration: string) {
  const project = ctx.projects.create({ name: 'Mùa mưa', idea: '' })
  if (!project.ok) throw new Error('project')
  const episode = ctx.story.saveEpisode({ projectId: project.data.id, number: 1, title: 'Tập 1', summary: '' })
  if (!episode.ok) throw new Error('episode')
  const chapter = ctx.story.saveChapter({
    projectId: project.data.id,
    episodeId: episode.data.id,
    number: 1,
    title: 'Chương',
    summary: '',
  })
  if (!chapter.ok) throw new Error('chapter')
  const saved = ctx.story.saveScene({
    projectId: project.data.id,
    episodeId: episode.data.id,
    chapterId: chapter.data.id,
    number: 1,
    title,
    content: 'Nội dung.',
    setting: 'phố',
    timeLabel: 'đêm',
    timeOrder: 1,
    cast: [],
    action: '',
    emotion: '',
    camera: '',
    lighting: '',
    imagePrompt: '',
    negativePrompt: '',
    narration,
    continuity: [],
    props: [],
  })
  if (!saved.ok) throw new Error(saved.error.message)
  return { projectId: project.data.id, sceneId: saved.data.id }
}

describe('subtitle timing', () => {
  it('reads the WAV duration from the file header', () => {
    expect(wavDurationMs(pcmWav(1250))).toBe(1250)
    expect(wavDurationMs(new Uint8Array([1, 2, 3, 4]))).toBeNull()
  })

  it('keeps two lines and does not time equal sentences by character count', () => {
    const lines = splitCueTexts('あ'.repeat(40))
    expect(lines.every((line) => line.split('\n').length <= 2)).toBe(true)
    expect(lines.flatMap((line) => line.split('\n')).every((line) => Array.from(line).length <= 18)).toBe(true)

    const cues = buildSubtitles({
      displayText: 'あめ。かぜ。',
      spokenText: 'アメ。カゼ。',
      phrases: [
        { moraText: 'ア', lengthSec: 0.1 },
        { moraText: 'メ', lengthSec: 0.1 },
        { moraText: 'カ', lengthSec: 0.4 },
        { moraText: 'ゼ', lengthSec: 0.4 },
      ],
      wavDurationMs: 1000,
    })
    expect(cues[0]?.timingSource).toBe('voicevox_query')
    expect(cues[0]?.endMs).toBeLessThan(400)
    expect(cues[1]?.endMs).toBe(1000)
  })

  it('uses phrase boundaries for kanji and the real duration when alignment is missing', () => {
    const aligned = buildSubtitles({
      displayText: '雨雨雨雨雨。風。',
      spokenText: '雨雨雨雨雨。風。',
      phrases: [
        { moraText: 'アメ', lengthSec: 0.2 },
        { moraText: 'カゼ', lengthSec: 0.8 },
      ],
      wavDurationMs: 1000,
    })
    expect(aligned[0]?.endMs).toBeLessThan(400)
    expect(aligned[1]?.endMs).toBe(1000)

    const manual = buildSubtitles({
      displayText: '雨。風。',
      spokenText: '雨。風。',
      phrases: [],
      wavDurationMs: 1800,
    })
    expect(manual.every((cue) => cue.timingSource === 'manual')).toBe(true)
    expect(manual[manual.length - 1]?.endMs).toBe(1800)
  })

  it('clamps every cue inside the WAV window for long-form sync', () => {
    const cues = buildSubtitles({
      displayText: '雨。風。雪。',
      spokenText: '雨。風。雪。',
      phrases: [],
      wavDurationMs: 1200,
    })
    expect(cues.length).toBeGreaterThan(0)
    expect(cues.every((cue) => cue.startMs >= 0 && cue.endMs <= 1200 && cue.endMs > cue.startMs)).toBe(true)
    expect(cues[cues.length - 1]?.endMs).toBe(1200)
  })

  it('writes cinematic bold Japanese subtitles with safe bottom margin', () => {
    const ass = cuesToAss(
      [{ startMs: 0, endMs: 1000, text: '## 雨が降る。', timingSource: 'manual' }],
      { fontName: 'Noto Sans JP' },
    )
    expect(ass).toContain('Noto Sans JP')
    expect(ass).toContain(',72,')
    expect(ass).toContain('&H00FFFFFF')
    expect(ass).toContain('&H004AD5FF')
    expect(ass).toContain('&H00000000')
    expect(ass).toContain(',-1,')
    expect(ass).toContain(',2,80,80,110,1')
    expect(ass).toContain('雨が降る。')
    expect(ass).not.toContain('## 雨が降る。')
  })
})

describe('voice engine', () => {
  it('does not invent a VOICEVOX version when the engine is offline', async () => {
    const { client } = fakeClient('down')
    const { ctx } = await app(client)
    const checked = await ctx.voice.check()
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.error.message).toContain('Không kết nối được')
    const speakers = await ctx.voice.speakers()
    expect(speakers.ok).toBe(false)
  })

  it('keeps names on the subtitle, applies the dictionary to speech, and times from the WAV', async () => {
    const { client, calls } = fakeClient()
    const { ctx } = await app(client)
    const made = await scene(ctx, 'Hiên', 'Aoi đứng dưới hiên.')
    const before = ctx.story.get(made.projectId)
    ctx.voice.saveCast({ projectId: made.projectId, styleId: 2, speakerName: 'めたん', styleName: 'ノーマル' })
    ctx.voice.savePronunciation({ projectId: made.projectId, surface: '葵', pronunciation: 'あおい' })
    const saved = ctx.voice.saveJapanese({ sceneId: made.sceneId, japanese: '葵は雨を見ていた。' })
    expect(saved.ok && saved.data.japanese).toBe('葵は雨を見ていた。')
    expect(calls).toHaveLength(0)
    const queued = ctx.voice.enqueue({ sceneId: made.sceneId })
    if (!queued.ok) throw new Error(queued.error.message)
    await ctx.jobs.settle()
    const spoken = ctx.db.get<{ spoken_text: string; duration_ms: number; status: string }>(
      'SELECT spoken_text, duration_ms, status FROM voice_takes WHERE scene_id = ?',
      made.sceneId,
    )
    expect(spoken?.status).toBe('succeeded')
    expect(spoken?.spoken_text.startsWith('アオイ')).toBe(true)
    expect(spoken?.duration_ms).toBe(1000)
    const desk = ctx.voice.get(made.projectId)
    expect(desk.ok && desk.data.scenes[0]?.cues[0]?.text.includes('葵')).toBe(true)
    expect(desk.ok && desk.data.scenes[0]?.cues[desk.data.scenes[0].cues.length - 1]?.endMs).toBe(1000)
    const after = ctx.story.get(made.projectId)
    expect(before.ok && after.ok).toBe(true)
    if (!before.ok || !after.ok) return
    expect(after.data.scenes[0]?.narration).toBe(before.data.scenes[0]?.narration)
    const files = ctx.voice.subtitles(made.sceneId)
    expect(files.ok && (files.data.ass.includes('Noto Sans JP') || files.data.ass.includes('Yu Gothic'))).toBe(true)
    expect(files.ok && files.data.ass.includes(',72,')).toBe(true)
    expect(files.ok && files.data.srt.includes('00:00:01,000')).toBe(true)
  })

  it('rejects a bad WAV and retries only the failed scene', async () => {
    const bad = fakeClient('bad-wav')
    const first = await app(bad.client)
    const made = await scene(first.ctx, 'Lỗi', 'Aoi đứng dưới hiên.')
    first.ctx.voice.saveCast({ projectId: made.projectId, styleId: 2, speakerName: 'めたん', styleName: 'ノーマル' })
    first.ctx.voice.saveJapanese({ sceneId: made.sceneId, japanese: '雨。' })
    first.ctx.voice.enqueue({ sceneId: made.sceneId })
    await first.ctx.jobs.settle()
    const failed = first.ctx.db.get<{ status: string; wav_path: string }>(
      'SELECT status, wav_path FROM voice_takes WHERE scene_id = ?',
      made.sceneId,
    )
    expect(failed?.status).toBe('failed')
    expect(failed?.wav_path ?? '').toBe('')
    expect(existsSync(join(first.dir, 'voice', made.projectId, `${made.sceneId}.wav`))).toBe(false)

    const retry = fakeClient('retry')
    const second = await app(retry.client)
    const project = second.ctx.projects.create({ name: 'Hai cảnh', idea: '' })
    if (!project.ok) throw new Error('project')
    const episode = second.ctx.story.saveEpisode({ projectId: project.data.id, number: 1, title: 'Tập', summary: '' })
    if (!episode.ok) throw new Error('episode')
    const chapter = second.ctx.story.saveChapter({
      projectId: project.data.id,
      episodeId: episode.data.id,
      number: 1,
      title: 'Chương',
      summary: '',
    })
    if (!chapter.ok) throw new Error('chapter')
    const ids: string[] = []
    for (const [number, title, japanese] of [
      [1, 'Lỗi', 'エラー。'],
      [2, 'Ổn', 'あめ。かぜ。'],
    ] as const) {
      const saved = second.ctx.story.saveScene({
        projectId: project.data.id,
        episodeId: episode.data.id,
        chapterId: chapter.data.id,
        number,
        title,
        content: 'Nội dung.',
        setting: 'phố',
        timeLabel: 'đêm',
        timeOrder: number,
        cast: [],
        action: '',
        emotion: '',
        camera: '',
        lighting: '',
        imagePrompt: '',
        negativePrompt: '',
        narration: 'lời gốc',
        continuity: [],
        props: [],
      })
      if (!saved.ok) throw new Error(saved.error.message)
      second.ctx.voice.saveJapanese({ sceneId: saved.data.id, japanese })
      ids.push(saved.data.id)
    }
    second.ctx.voice.saveCast({ projectId: project.data.id, styleId: 2, speakerName: 'めたん', styleName: 'ノーマル' })
    second.ctx.voice.enqueue({ sceneId: ids[0] })
    second.ctx.voice.enqueue({ sceneId: ids[1] })
    await second.ctx.jobs.settle()
    const goodBefore = second.ctx.db.get<{ wav_path: string; duration_ms: number }>(
      'SELECT wav_path, duration_ms FROM voice_takes WHERE scene_id = ?',
      ids[1],
    )
    const again = second.ctx.voice.retryFailed(project.data.id)
    expect(again.ok && again.data.jobIds).toHaveLength(1)
    await second.ctx.jobs.settle()
    const goodAfter = second.ctx.db.get<{ wav_path: string; duration_ms: number }>(
      'SELECT wav_path, duration_ms FROM voice_takes WHERE scene_id = ?',
      ids[1],
    )
    expect(goodAfter).toEqual(goodBefore)
    expect(retry.calls.filter((text) => text.includes('エラー'))).toHaveLength(2)
    expect(retry.calls.filter((text) => text.includes('アメ'))).toHaveLength(1)
    const replaced = second.ctx.voice.enqueue({ sceneId: ids[1] })
    expect(replaced.ok).toBe(false)
    const edited = second.ctx.voice.saveCues({
      sceneId: ids[1],
      cues: [{ startMs: 100, endMs: 900, text: 'あめ。\nかぜ。', timingSource: 'voicevox_query' }],
    })
    expect(edited.ok && edited.data[0]?.timingSource).toBe('manual')
    const srt = second.ctx.voice.subtitles(ids[1])
    expect(srt.ok && srt.data.srt.includes('00:00:00,100')).toBe(true)
    const duration = second.ctx.db.get<{ duration_ms: number }>(
      'SELECT duration_ms FROM voice_takes WHERE scene_id = ?',
      ids[1],
    )
    expect(duration?.duration_ms).toBe(1000)
  })
})
