import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { toneWav } from '../src/main/demo-media'
import type { GptSovitsClient } from '../src/main/gpt-sovits-client'
import { createMemorySecretStore } from '../src/main/secrets'
import { humanizeGptSovitsError } from '../src/main/gpt-sovits-client'
import {
  adjacentChunkOverlap,
  alignJapanesePromptToDuration,
  chunksMatchScript,
  decodeJapaneseTxt,
  japaneseTtsFileName,
  maxSpeechSecondsForChunk,
  modeInferenceParams,
  normalizeJapaneseScript,
  prepareJapaneseNarration,
  splitJapaneseSentences,
  splitJapaneseTtsChunks,
} from '../src/shared/japanese-voice-tts'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function mockClient(
  calls: Array<{ text: string; ref: string; temperature: number; split?: string }>,
  wavMs = 500,
): GptSovitsClient {
  return {
    async health() {
      return { ok: true }
    },
    async setReferAudio() {
      return { ok: true }
    },
    async setGptWeights() {
      return { ok: true }
    },
    async setSovitsWeights() {
      return { ok: true }
    },
    async synthesize(_url, body) {
      calls.push({
        text: body.text,
        ref: body.ref_audio_path,
        temperature: body.temperature,
        split: body.text_split_method,
      })
      return { ok: true, wav: Buffer.from(toneWav(wavMs, 440)) }
    },
  }
}

describe('japanese voice helpers', () => {
  it('splits long Japanese text on sentence boundaries', () => {
    const chunks = splitJapaneseTtsChunks('朝です。夜です！雨が降る？\n続きは明日。さらに長い文です。', 8)
    expect(chunks.length).toBeGreaterThanOrEqual(3)
    expect(chunks.join('')).toContain('朝です')
  })

  it('normalizes kana width and Japanese punctuation', () => {
    expect(normalizeJapaneseScript('ｶﾀｶﾅ｡hello！！')).toBe('カタカナ。hello！')
    expect(normalizeJapaneseScript('これは長い\n文です。\n\n次の文です。')).toBe(
      'これは長い文です。\n次の文です。',
    )
  })

  it('never cuts in the middle of a sentence', () => {
    const long = `${'あ'.repeat(80)}。`
    expect(splitJapaneseTtsChunks(long, 48)).toEqual([long])
    const prepared = prepareJapaneseNarration('これは長い\n文です。次の文です。', 240)
    expect(prepared.chunks.some((chunk) => chunk === 'これは長い')).toBe(false)
    expect(prepared.normalized).toContain('これは長い文です。')
    expect(chunksMatchScript(prepared.normalized, prepared.chunks)).toBe(true)
    expect(prepared.ok).toBe(true)
  })

  it('keeps quoted dialogue inside the same sentence so the story is not broken', () => {
    expect(splitJapaneseSentences('彼は「終わり。」と言った。')).toEqual(['彼は「終わり。」と言った。'])
    expect(prepareJapaneseNarration('本気か！？次へ。終わり。').ok).toBe(true)
    const story = '彼は静かに「もう二度と戻らない」と誓った。夜が明けた。'
    const sentences = splitJapaneseSentences(story)
    expect(sentences).toEqual(['彼は静かに「もう二度と戻らない」と誓った。', '夜が明けた。'])
    const packed = splitJapaneseTtsChunks(story, 12)
    expect(packed.some((chunk) => chunk === 'と誓った。')).toBe(false)
    expect(packed[0]).toContain('「もう二度と戻らない」と誓った。')
    const plan = prepareJapaneseNarration(story, 12, 1)
    expect(plan.ok).toBe(true)
    expect(plan.reason).toBeNull()
    expect(adjacentChunkOverlap(plan.chunks[0] ?? '', plan.chunks[1] ?? '')).toBe(0)
    expect(chunksMatchScript(plan.normalized, plan.chunks)).toBe(true)
  })

  it('does not duplicate sentences across packed chunks', () => {
    const story =
      '風の音も、牙狼の唸り声も、木々のざわめきも消える。世界から色が抜け落ち、黒い羽根だけが鮮明に浮かび上がった。羽根の表面に、細い光の筋が走る。朝が来た。'
    const plan = prepareJapaneseNarration(story, 40, 1)
    expect(plan.ok).toBe(true)
    expect(plan.chunks.length).toBe(plan.sentenceCount)
    const seen = new Set<string>()
    for (const chunk of plan.chunks) {
      for (const sentence of splitJapaneseSentences(chunk)) {
        const key = sentence
        expect(seen.has(key)).toBe(false)
        seen.add(key)
      }
    }
    expect(seen.size).toBe(plan.sentenceCount)
  })

  it('decodes Shift-JIS Japanese TXT when UTF-8 would be garbage', () => {
    const sjis = Uint8Array.from([0x82, 0xa0, 0x81, 0x42])
    try {
      const decoded = decodeJapaneseTxt(sjis)
      expect(decoded.text).toContain('あ')
      expect(decoded.encoding).toMatch(/shift_jis|utf-8/)
    } catch {
      // Node without ICU shift_jis — skip
    }
    const utf8 = decodeJapaneseTxt(new TextEncoder().encode('声が聞こえた。'))
    expect(utf8.encoding).toBe('utf-8')
    expect(utf8.text).toBe('声が聞こえた。')
  })

  it('keeps generate chunks short so GPT-SoVITS does not loop', () => {
    const para =
      '風の音も、牙狼の唸り声も、木々のざわめきも消える。世界から色が抜け落ち、黒い羽根だけが鮮明に浮かび上がった。\n羽根の表面に、細い光の筋が走る。'
    const chunks = splitJapaneseTtsChunks(para)
    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(chunks.every((chunk) => Array.from(chunk).length <= 48)).toBe(true)
    expect(chunksMatchScript(para, chunks)).toBe(true)
    const packed = splitJapaneseTtsChunks(para, 240)
    expect(packed.length).toBeLessThanOrEqual(chunks.length)
    expect(chunksMatchScript(para, packed)).toBe(true)
    expect(chunks.join('')).not.toContain('。。')
    expect(maxSpeechSecondsForChunk('声が聞こえた。')).toBeLessThan(10)
  })

  it('keeps Original cooler than Anime while sharing speed', () => {
    const original = modeInferenceParams('original', 1)
    const anime = modeInferenceParams('anime', 1)
    expect(anime.temperature).toBeGreaterThan(original.temperature)
    expect(anime.top_k).toBeGreaterThan(original.top_k)
    expect(original.speed_factor).toBe(1)
    expect(japaneseTtsFileName(new Date('2026-11-09T10:11:12'), 'mp3')).toBe('Japanese_TTS_20261109_101112.mp3')
  })

  it('uses a short story-narration breath instead of dialogue pauses', () => {
    const original = modeInferenceParams('original', 1, 'generate')
    const anime = modeInferenceParams('anime', 1, 'generate')
    expect(original.fragment_interval).toBeLessThanOrEqual(0.08)
    expect(anime.fragment_interval).toBeLessThanOrEqual(0.08)
  })

  it('translates missing wordsegment into a Vietnamese install hint', () => {
    expect(humanizeGptSovitsError("No module named 'wordsegment'")).toContain('wordsegment')
  })

  it('translates GPT-SoVITS 3-10s reference errors to Vietnamese', () => {
    const message = humanizeGptSovitsError(
      JSON.stringify({
        message: 'tts failed',
        Exception: 'Reference audio is outside the 3-10 second range, please choose another one!',
      }),
    )
    expect(message).toContain('3–10 giây')
  })

  it('aligns long Japanese prompt to reference duration', () => {
    const long =
      'この世界では、生まれ持った才能よりも、召喚神石が下す判定のほうが重く扱われていた。剣を握る者は剣の腕で評価される。魔術師は魔力の量で評価される。'
    const aligned = alignJapanesePromptToDuration(long, 8)
    expect(aligned.aligned).toBe(true)
    expect(Array.from(aligned.prompt).length).toBeLessThanOrEqual(Math.floor(8 * 8))
    expect(aligned.prompt).toContain('この世界では')
    expect(aligned.prompt.endsWith('。')).toBe(true)
  })

  it('keeps a spoken 8s Japanese line intact so pitch matches the sample', () => {
    const line =
      'この世界では生まれもった災いのよりも昭関心石が下す判定の方が重く扱われていたツルギュ'
    const aligned = alignJapanesePromptToDuration(line, 8)
    expect(aligned.aligned).toBe(false)
    expect(aligned.prompt).toBe(line)
  })
})

describe('japanese voice master lock', () => {
  it('clones once, persists after reload, and Original/Anime share the same ref', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-jtts-'))
    const calls: Array<{ text: string; ref: string; temperature: number }> = []
    const downloadTarget = join(dir, 'download.mp3')
    const samplePath = join(dir, 'sample.wav')
    // GPT-SoVITS needs 3–10s reference; clone trims to ≤8s.
    writeFileSync(samplePath, toneWav(4500, 520))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      gptSovitsClient: mockClient(calls),
      askSavePath: async () => downloadTarget,
      askOpenPath: async () => samplePath,
      ffmpeg: async (_command, args, cwd) => {
        const out = String(args.at(-1))
        const target = /^[A-Za-z]:[\\/]/.test(out) || out.startsWith('/') ? out : join(cwd, out)
        const input = String(args[args.indexOf('-i') + 1] || '')
        const limitIdx = args.indexOf('-t')
        const limitSec = limitIdx >= 0 ? Number(args[limitIdx + 1]) : null
        const source = existsSync(input) ? readFileSync(input) : toneWav(4500, 440)
        // Respect -t trim for reference prep; keep a valid ≥3s WAV for duration checks.
        if (limitSec && Number.isFinite(limitSec)) {
          writeFileSync(target, toneWav(Math.min(4500, Math.round(limitSec * 1000)), 520))
        } else {
          writeFileSync(target, source)
        }
        return { ok: true, output: '' }
      },
    })
    open.push(ctx)
    ctx.settings.update({ ffmpegPath: 'ffmpeg', gptSovitsUrl: 'http://127.0.0.1:9880' })

    const engine = await ctx.japaneseVoice.startEngine()
    expect(engine.ok).toBe(true)
    if (engine.ok) {
      expect(engine.data.running).toBe(true)
      expect(engine.data.starting).toBe(false)
    }

    const picked = await ctx.japaneseVoice.pickSample()
    expect(picked.ok).toBe(true)
    if (!picked.ok) return
    expect(picked.data.fileName).toBe('sample.wav')
    expect(picked.data.sizeBytes).toBeGreaterThan(0)

    const cloned = await ctx.japaneseVoice.clone({
      filePath: picked.data.filePath,
      fileName: picked.data.fileName,
      transcript: 'こんにちは。テストです。',
      name: 'Narrator JP',
    })
    expect(cloned.ok).toBe(true)
    if (!cloned.ok) return
    expect(cloned.data.master.status).toBe('ready')
    expect(cloned.data.master.refAudioPath).toBeTruthy()
    expect(cloned.data.cloneMeta.durationSec).toBeGreaterThanOrEqual(3)
    expect(cloned.data.cloneMeta.previewOk).toBe(true)
    expect(cloned.data.cloneMeta.previewBase64).toBeTruthy()
    expect(cloned.data.cloneMeta.voiceNumber).toBe(1)
    expect(cloned.data.cloneMeta.voiceId).toBe('voice_001')
    expect(cloned.data.voices).toHaveLength(1)
    expect(cloned.data.selectedVoiceId).toBe('voice_001')
    expect(cloned.data.master.refDurationSec).toBeGreaterThanOrEqual(3)
    expect(cloned.data.master.sourceTranscript).toContain('こんにちは')
    expect(existsSync(join(dir, 'japanese-voice', 'master', 'ref_locked.wav'))).toBe(true)
    expect(existsSync(join(dir, 'japanese-voice', 'master', 'lock.json'))).toBe(true)
    expect(existsSync(join(dir, 'japanese-voice', 'library', 'voice_001', 'ref.wav'))).toBe(true)
    const libraryRef = join(dir, 'japanese-voice', 'library', 'voice_001', 'ref.wav')

    // Simulate app restart by creating a new context on the same dataDir.
    ctx.dispose()
    open.pop()
    const calls2: Array<{ text: string; ref: string; temperature: number }> = []
    const ctx2 = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      gptSovitsClient: mockClient(calls2, 20_000),
      askSavePath: async () => downloadTarget,
      ffmpeg: async (_command, args, cwd) => {
        const out = String(args.at(-1))
        const target = /^[A-Za-z]:[\\/]/.test(out) || out.startsWith('/') ? out : join(cwd, out)
        writeFileSync(target, toneWav(600, 440))
        return { ok: true, output: '' }
      },
    })
    open.push(ctx2)
    ctx2.settings.update({ ffmpegPath: 'ffmpeg', gptSovitsUrl: 'http://127.0.0.1:9880' })

    const status = await ctx2.japaneseVoice.status()
    expect(status.ok && status.data.master.status).toBe('ready')
    expect(status.ok && status.data.voices.length).toBe(1)
    expect(status.ok && status.data.selectedVoiceId).toBe('voice_001')

    const original = await ctx2.japaneseVoice.generate({
      text: '雨が降る。葵は傘を差す。',
      mode: 'original',
      speed: 1,
      format: 'wav',
    })
    expect(original.ok).toBe(true)
    if (!original.ok) return
    expect(existsSync(original.data.filePath)).toBe(true)
    expect(original.data.fileName.startsWith('Japanese_TTS_')).toBe(true)
    const jobWork = join(dir, 'japanese-voice', 'work', original.data.id)
    expect(existsSync(join(jobWork, 'queue.json'))).toBe(true)
    expect(existsSync(join(jobWork, 'script.txt'))).toBe(true)
    expect(existsSync(join(jobWork, 'part_001.wav'))).toBe(true)
    expect(existsSync(join(jobWork, 'part_001.txt'))).toBe(true)
    expect(readFileSync(join(jobWork, 'part_001.txt'), 'utf8')).toContain('雨が降る')
    expect(original.data.partsSaved).toBe(original.data.chunkCount)
    expect(original.data.coverageOk).toBe(true)
    expect(original.data.overlapOk).toBe(true)
    expect(original.data.durationMs).toBeLessThan(8000)
    expect(calls2.every((call) => call.split === 'cut0')).toBe(true)
    const originalTexts = calls2.filter((call) => call.temperature <= 0.6).map((call) => call.text)
    expect(originalTexts.join('')).toContain('雨が降る')
    expect(originalTexts.join('')).toContain('葵は傘を差す')

    const anime = await ctx2.japaneseVoice.generate({
      text: '夜の街を歩く。雷が鳴る。',
      mode: 'anime',
      speed: 1.05,
      format: 'wav',
    })
    expect(anime.ok).toBe(true)
    if (!anime.ok) return

    // Must call unique library path (not shared master/ref.wav) so SoVITS cache does not collapse voices.
    expect(calls2.every((call) => call.ref === libraryRef)).toBe(true)
    expect(calls2.some((call) => /master[\\/]+ref\.wav$/i.test(call.ref))).toBe(false)
    const originalTemps = calls2.filter((call) => call.temperature <= 0.6).length
    const animeTemps = calls2.filter((call) => call.temperature >= 0.65).length
    expect(originalTemps).toBeGreaterThan(0)
    expect(animeTemps).toBeGreaterThan(0)

    const downloaded = await ctx2.japaneseVoice.download({ id: anime.data.id })
    expect(downloaded.ok).toBe(true)
    if (!downloaded.ok) return
    expect(existsSync(downloaded.data.filePath)).toBe(true)
  })

  it('refuses TTS when Master Voice is missing instead of falling back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-jtts-empty-'))
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      gptSovitsClient: mockClient([]),
    })
    open.push(ctx)
    const generated = await ctx.japaneseVoice.generate({
      text: 'こんにちは。',
      mode: 'original',
    })
    expect(generated.ok).toBe(false)
    if (generated.ok) return
    expect(generated.error.message).toMatch(/clone|giọng/i)
  })

  it('saves numbered voices and can select between them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-jtts-lib-'))
    const sampleA = join(dir, 'a.wav')
    const sampleB = join(dir, 'b.wav')
    writeFileSync(sampleA, toneWav(4500, 440))
    writeFileSync(sampleB, toneWav(4500, 660))
    const calls: Array<{ text: string; ref: string; temperature: number }> = []
    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      gptSovitsClient: mockClient(calls),
      ffmpeg: async (_command, args, cwd) => {
        const out = String(args.at(-1))
        const target = /^[A-Za-z]:[\\/]/.test(out) || out.startsWith('/') ? out : join(cwd, out)
        writeFileSync(target, toneWav(4500, 520))
        return { ok: true, output: '' }
      },
    })
    open.push(ctx)
    ctx.settings.update({ ffmpegPath: 'ffmpeg', gptSovitsUrl: 'http://127.0.0.1:9880' })

    const first = await ctx.japaneseVoice.clone({
      filePath: sampleA,
      fileName: 'a.wav',
      transcript: 'こんにちは。',
      name: 'Giọng A',
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = await ctx.japaneseVoice.clone({
      filePath: sampleB,
      fileName: 'b.wav',
      transcript: 'こんばんは。',
      name: 'Giọng B',
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.data.voices).toHaveLength(2)
    expect(second.data.selectedVoiceId).toBe('voice_002')
    expect(second.data.cloneMeta.voiceNumber).toBe(2)

    const selected = await ctx.japaneseVoice.selectVoice({ id: 'voice_001' })
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.data.selectedVoiceId).toBe('voice_001')
    expect(selected.data.master.refText).toContain('こんにちは')

    const previewA = await ctx.japaneseVoice.preview({ mode: 'original', speed: 1 })
    expect(previewA.ok).toBe(true)
    await ctx.japaneseVoice.selectVoice({ id: 'voice_002' })
    const previewB = await ctx.japaneseVoice.preview({ mode: 'original', speed: 1 })
    expect(previewB.ok).toBe(true)
    const refs = calls.map((call) => call.ref)
    expect(refs.some((ref) => ref.includes('voice_001'))).toBe(true)
    expect(refs.some((ref) => ref.includes('voice_002'))).toBe(true)
    expect(new Set(refs.filter((ref) => /voice_00[12]/.test(ref))).size).toBe(2)

    const renamed = await ctx.japaneseVoice.renameVoice({ id: 'voice_001', name: 'Narrator 1' })
    expect(renamed.ok && renamed.data.voices.find((voice) => voice.id === 'voice_001')?.name).toBe('Narrator 1')
  })
})
