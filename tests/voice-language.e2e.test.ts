/**
 * Multi-language voice library: pick LANGUAGE + NAME first, add audio, the AI Agent learns and saves
 * the voice under exactly that name/language, and generation later speaks that language.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import type { GptSovitsClient, GptSovitsTtsRequest } from '../src/main/gpt-sovits-client'
import type { JapaneseVoiceTranscribeFn } from '../src/main/japanese-voice-tts'
import { createMemorySecretStore } from '../src/main/secrets'
import {
  alignJapanesePromptToDuration,
  chunkCharBudget,
  expectedSpeechSecondsForChunk,
  formatVoiceLabelWithLanguage,
  japaneseTtsFileName,
  prepareJapaneseNarration,
  scriptHasLanguage,
  splitJapaneseSentences,
  voiceLanguageInfo,
  VOICE_LANGUAGES,
} from '../src/shared/japanese-voice-tts'
import { encodeWav } from '../src/shared/wav-encode'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

function narrateLikeWav(durationSec: number, sampleRate = 32_000, hz = 210): Buffer {
  const count = Math.floor(durationSec * sampleRate)
  const samples = new Int16Array(count)
  for (let i = 0; i < count; i += 1) {
    const t = i / sampleRate
    const phrase = Math.floor(t / 2.4)
    const local = t - phrase * 2.4
    if (local > 2.05 && local < 2.25) {
      samples[i] = 0
      continue
    }
    const wobble = 1 + 0.14 * Math.sin(2 * Math.PI * 2.2 * t)
    const freq = hz * (1 + 0.05 * Math.sin(2 * Math.PI * 1.6 * t) + 0.02 * Math.sin(phrase))
    const amp = 0.24 * wobble
    samples[i] = Math.max(-32767, Math.min(32767, Math.round(Math.sin(2 * Math.PI * freq * t) * amp * 32767)))
  }
  return Buffer.from(encodeWav(sampleRate, samples))
}

const TRANSCRIPTS = {
  ja: 'この世界では、生まれ持った才能よりも、召喚神石が下す判定のほうが重く扱われていた。',
  en: 'In this world, the verdict of the summoning stone weighed more than any talent you were born with.',
  ko: '이 세계에서는 타고난 재능보다 소환석이 내리는 판정이 더 무겁게 여겨졌다.',
  zh: '在这个世界里，召唤神石的判定比天生的才能更重要。',
  yue: '喺呢個世界，召喚神石嘅判定比天生嘅才能更加重要。',
} as const

async function makeContext(options: {
  transcribe?: JapaneseVoiceTranscribeFn
}): Promise<{ ctx: AppContext; dir: string; samplePath: string; requests: GptSovitsTtsRequest[]; asrLanguages: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'asf-voice-lang-'))
  const samplePath = join(dir, 'long_narrate.wav')
  writeFileSync(samplePath, narrateLikeWav(48))
  const requests: GptSovitsTtsRequest[] = []
  const asrLanguages: string[] = []
  const client: GptSovitsClient = {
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
      requests.push(body)
      if (body.ref_audio_path && existsSync(body.ref_audio_path)) {
        return { ok: true, wav: readFileSync(body.ref_audio_path) }
      }
      return { ok: true, wav: narrateLikeWav(4) }
    },
  }
  const transcribe: JapaneseVoiceTranscribeFn =
    options.transcribe ??
    (async (_file, language = 'ja') => {
      asrLanguages.push(language)
      return { ok: true, data: { text: TRANSCRIPTS[language], language, durationSec: 8 } }
    })
  const ctx = await createAppContext({
    databasePath: join(dir, 'asf.sqlite'),
    logFilePath: join(dir, 'logs', 'app.log'),
    dataDir: dir,
    secretStore: createMemorySecretStore(),
    probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
    locateTool: async () => null,
    detectTools: false,
    autoStartJobs: false,
    gptSovitsClient: client,
    japaneseVoiceTranscribe: transcribe,
    askOpenPath: async () => samplePath,
    ffmpeg: async (_command, args, cwd) => {
      if (args.includes('format=duration')) {
        return { ok: true, output: JSON.stringify({ format: { duration: '48.0' } }) }
      }
      const out = String(args.at(-1))
      const target = /^[A-Za-z]:[\\/]/.test(out) || out.startsWith('/') ? out : join(cwd, out)
      const seekIdx = args.indexOf('-ss')
      const seek = seekIdx >= 0 ? Number(args[seekIdx + 1]) || 0 : 0
      const limitIdx = args.indexOf('-t')
      const limitSec = limitIdx >= 0 ? Number(args[limitIdx + 1]) : 8
      writeFileSync(target, narrateLikeWav(Math.min(8, limitSec || 8), 32_000, 200 + (seek % 40)))
      return { ok: true, output: '' }
    },
  })
  open.push(ctx)
  ctx.settings.update({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', gptSovitsUrl: 'http://127.0.0.1:9880' })
  const engine = await ctx.japaneseVoice.startEngine()
  expect(engine.ok).toBe(true)
  return { ctx, dir, samplePath, requests, asrLanguages }
}

describe('voice language helpers', () => {
  it('registers ja/en/zh/ko/yue and no unsupported language', () => {
    expect(VOICE_LANGUAGES.map((item) => item.id)).toEqual(['ja', 'en', 'zh', 'ko', 'yue'])
    expect(voiceLanguageInfo('xx').id).toBe('ja')
  })

  it('splits and packs English on sentence ends, not on abbreviations/decimals', () => {
    const sentences = splitJapaneseSentences(
      'Mr. Smith paid 3.5 dollars. "Really?" she asked.\nHe nodded! J. K. Rowling agreed.',
      'en',
    )
    expect(sentences).toEqual([
      'Mr. Smith paid 3.5 dollars.',
      '"Really?" she asked.',
      'He nodded!',
      'J. K. Rowling agreed.',
    ])
    const plan = prepareJapaneseNarration('Line one\nstill line one. Second sentence.', 400, 4, 'en')
    expect(plan.ok).toBe(true)
    expect(plan.chunks).toEqual(['Line one still line one. Second sentence.'])
  })

  it('keeps Japanese behavior unchanged by default', () => {
    expect(splitJapaneseSentences('雨が降る。葵は傘を差す！')).toEqual(['雨が降る。', '葵は傘を差す！'])
    const plan = prepareJapaneseNarration('雨が降る。\n葵は傘を差す。', 180, 4)
    expect(plan.chunks).toEqual(['雨が降る。葵は傘を差す。'])
  })

  it('sizes chunks and durations per language', () => {
    expect(chunkCharBudget('ja', 180)).toBe(180)
    expect(chunkCharBudget('en', 180)).toBeGreaterThan(300)
    expect(chunkCharBudget('zh', 180)).toBeLessThan(180)
    const text = 'a'.repeat(120)
    expect(expectedSpeechSecondsForChunk(text, 'en')).toBeLessThan(expectedSpeechSecondsForChunk(text, 'ja'))
  })

  it('trims an English prompt on sentence boundaries with spaces', () => {
    const aligned = alignJapanesePromptToDuration(
      'First sentence is here. Second sentence follows right after it. Third one is far too long to fit.',
      3,
      undefined,
      'en',
    )
    expect(aligned.aligned).toBe(true)
    expect(aligned.prompt.endsWith('.')).toBe(true)
    expect(aligned.prompt).toContain('First sentence is here.')
  })

  it('names files and checks scripts by language', () => {
    expect(japaneseTtsFileName(new Date('2026-11-09T10:11:12'), 'wav', 'ko')).toBe('Korean_TTS_20261109_101112.wav')
    expect(scriptHasLanguage('Hello there', 'en')).toBe(true)
    expect(scriptHasLanguage('こんにちは', 'en')).toBe(false)
    expect(scriptHasLanguage('안녕하세요', 'ko')).toBe(true)
    expect(scriptHasLanguage('Hello', 'ja')).toBe(false)
    expect(formatVoiceLabelWithLanguage({ number: 3, name: 'Kano', language: 'en' })).toBe('#3 · Kano · EN')
  })
})

describe('multi-language voice library E2E', () => {
  it('learns an English voice under the chosen name, saves it, then generates English', async () => {
    const { ctx, dir, samplePath, requests, asrLanguages } = await makeContext({})
    const learned = await ctx.japaneseVoice.learnVoice({
      filePath: samplePath,
      fileName: 'long_narrate.wav',
      name: 'Anna Narrator',
      language: 'en',
    })
    expect(learned.ok, learned.ok ? '' : learned.error.message).toBe(true)
    if (!learned.ok) return

    const saved = learned.data.voices.find((voice) => voice.id === learned.data.cloneMeta.voiceId)
    expect(saved?.name).toBe('Anna Narrator')
    expect(saved?.language).toBe('en')
    expect(saved?.promptLang).toBe('en')
    expect(learned.data.master.language).toBe('en')
    expect(learned.data.master.refText).toContain('summoning stone')
    expect(learned.data.learnReport.checks.some((item) => item.id === 'transcript' && item.status === 'pass')).toBe(
      true,
    )

    // Whisper + engine were driven by the chosen language, never by a hard-coded ja.
    expect(asrLanguages.length).toBeGreaterThan(0)
    expect(new Set(asrLanguages)).toEqual(new Set(['en']))
    expect(requests.length).toBeGreaterThan(0)
    expect(new Set(requests.map((item) => item.text_lang))).toEqual(new Set(['en']))

    const meta = JSON.parse(
      readFileSync(join(dir, 'japanese-voice', 'library', saved!.id, 'meta.json'), 'utf8'),
    ) as { language: string; name: string }
    expect(meta.language).toBe('en')
    expect(meta.name).toBe('Anna Narrator')

    requests.length = 0
    const generated = await ctx.japaneseVoice.generate({
      text: 'Rain falls softly. Aoi opens her umbrella.\nThe street is quiet tonight.',
      mode: 'original',
      speed: 1,
      format: 'wav',
    })
    expect(generated.ok, generated.ok ? '' : generated.error.message).toBe(true)
    if (!generated.ok) return
    expect(generated.data.language).toBe('en')
    expect(generated.data.fileName.startsWith('English_TTS_')).toBe(true)
    expect(generated.data.coverageOk).toBe(true)
    expect(requests.every((item) => item.text_lang === 'en' && item.prompt_lang === 'en')).toBe(true)
    // One sentence per engine call: each sentence keeps its own melody and gets the speaker's pause after it.
    expect([...new Set(requests.map((item) => item.text))]).toEqual([
      'Rain falls softly.',
      'Aoi opens her umbrella.',
      'The street is quiet tonight.',
    ])

    // Wrong-language script for this voice is refused instead of producing garbage audio.
    const wrong = await ctx.japaneseVoice.generate({ text: '雨が静かに降る。', mode: 'original', speed: 1, format: 'wav' })
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) expect(wrong.error.message).toContain('English')
  }, 60_000)

  it('keeps several languages side by side and speaks the selected voice language', async () => {
    const { ctx, samplePath, requests } = await makeContext({})
    const learn = async (name: string, language: 'ja' | 'ko') => {
      const result = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name, language })
      expect(result.ok, result.ok ? '' : result.error.message).toBe(true)
      return result.ok ? result.data.cloneMeta.voiceId : ''
    }
    const jaId = await learn('Kano', 'ja')
    const koId = await learn('Kano', 'ko') // same name, different language is allowed
    expect(jaId).not.toBe(koId)

    const status = await ctx.japaneseVoice.status()
    expect(status.ok && status.data.voices.map((voice) => [voice.name, voice.language])).toEqual([
      ['Kano', 'ja'],
      ['Kano', 'ko'],
    ])

    const selected = await ctx.japaneseVoice.selectVoice({ id: jaId })
    expect(selected.ok && selected.data.master.language).toBe('ja')
    requests.length = 0
    const jaAudio = await ctx.japaneseVoice.generate({ text: '雨が静かに降る。', mode: 'original', speed: 1, format: 'wav' })
    expect(jaAudio.ok).toBe(true)
    expect(requests.every((item) => item.text_lang === 'ja')).toBe(true)

    await ctx.japaneseVoice.selectVoice({ id: koId })
    requests.length = 0
    const koAudio = await ctx.japaneseVoice.generate({ text: '비가 조용히 내린다.', mode: 'original', speed: 1, format: 'wav' })
    expect(koAudio.ok, koAudio.ok ? '' : koAudio.error.message).toBe(true)
    if (koAudio.ok) expect(koAudio.data.fileName.startsWith('Korean_TTS_')).toBe(true)
    expect(requests.every((item) => item.text_lang === 'ko')).toBe(true)
  }, 120_000)

  it('refuses a duplicate name in the same language and an unsupported language', async () => {
    const { ctx, samplePath } = await makeContext({})
    const first = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'Mika', language: 'zh' })
    expect(first.ok).toBe(true)
    const duplicate = await ctx.japaneseVoice.learnVoice({
      filePath: samplePath,
      fileName: 'a.wav',
      name: '  mika ',
      language: 'zh',
    })
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.error.message).toContain('Đã có giọng')

    const unsupported = await ctx.japaneseVoice.learnVoice({
      filePath: samplePath,
      fileName: 'a.wav',
      name: 'Linh',
      language: 'vi',
    })
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) expect(unsupported.error.message).toContain('không được hỗ trợ')

    const voiceId = first.ok ? first.data.cloneMeta.voiceId : ''
    const wrongName = await ctx.japaneseVoice.learnVoice({
      filePath: samplePath,
      fileName: 'a.wav',
      name: 'Giọng khác',
      language: 'zh',
      continueVoiceId: voiceId,
    })
    expect(wrongName.ok).toBe(false)
    if (!wrongName.ok) expect(wrongName.error.message).toContain('không khớp')
    const wrongLanguage = await ctx.japaneseVoice.learnVoice({
      filePath: samplePath,
      fileName: 'a.wav',
      name: 'Mika',
      language: 'ja',
      continueVoiceId: voiceId,
    })
    expect(wrongLanguage.ok).toBe(false)
    if (!wrongLanguage.ok) expect(wrongLanguage.error.message).toContain('Không đổi')
    const kept = await ctx.japaneseVoice.status()
    expect(kept.ok && kept.data.voices.find((voice) => voice.id === voiceId)?.name).toBe('Mika')
    expect(kept.ok && kept.data.voices.find((voice) => voice.id === voiceId)?.language).toBe('zh')
  }, 60_000)

  it('manages the library: rename (no duplicates), delete a non-selected voice, keep the rest', async () => {
    const { ctx, samplePath } = await makeContext({})
    const a = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'Alpha', language: 'en' })
    const b = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'Beta', language: 'en' })
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    const idA = a.data.cloneMeta.voiceId
    const idB = b.data.cloneMeta.voiceId

    const clash = await ctx.japaneseVoice.renameVoice({ id: idA, name: 'beta' })
    expect(clash.ok).toBe(false)
    const renamed = await ctx.japaneseVoice.renameVoice({ id: idA, name: 'Alpha Prime' })
    expect(renamed.ok && renamed.data.voices.find((voice) => voice.id === idA)?.name).toBe('Alpha Prime')
    expect(renamed.ok && renamed.data.voices.find((voice) => voice.id === idA)?.language).toBe('en')

    // Beta is selected (learned last); deleting Alpha must not change the selection.
    const deleted = await ctx.japaneseVoice.deleteVoice({ id: idA })
    expect(deleted.ok).toBe(true)
    if (!deleted.ok) return
    expect(deleted.data.voices.map((voice) => voice.id)).toEqual([idB])
    expect(deleted.data.selectedVoiceId).toBe(idB)
  }, 60_000)

  it('stops early when the audio is clearly another language than the one chosen', async () => {
    const { ctx, samplePath } = await makeContext({
      transcribe: async (_file, language = 'ja') => ({
        ok: true,
        data: { text: 'こんにちは、世界。', language, durationSec: 8, detectedLanguage: 'ja', detectedProbability: 0.98 },
      }),
    })
    const result = await ctx.japaneseVoice.learnVoice({
      filePath: samplePath,
      fileName: 'a.wav',
      name: 'Wrong Lang',
      language: 'en',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toContain('Audio có vẻ là')
    const status = await ctx.japaneseVoice.status()
    expect(status.ok && status.data.voices.length).toBe(0)
  }, 30_000)

  it('treats voices saved before multi-language support as Japanese', async () => {
    const { ctx, dir, samplePath } = await makeContext({})
    const learned = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'Old', language: 'ja' })
    expect(learned.ok).toBe(true)
    if (!learned.ok) return
    const metaPath = join(dir, 'japanese-voice', 'library', learned.data.cloneMeta.voiceId, 'meta.json')
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
    delete meta.language
    writeFileSync(metaPath, JSON.stringify(meta), 'utf8')
    const status = await ctx.japaneseVoice.status()
    expect(status.ok && status.data.voices[0]?.language).toBe('ja')
  }, 60_000)

  it('adding a NEW voice leaves every saved voice byte-identical', async () => {
    const { ctx, dir, samplePath } = await makeContext({})
    const old = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'Old', language: 'ja' })
    expect(old.ok).toBe(true)
    if (!old.ok) return
    const oldDir = join(dir, 'japanese-voice', 'library', old.data.cloneMeta.voiceId)
    const snapshot = () =>
      readdirSync(oldDir)
        .sort()
        .map((name) => [name, readFileSync(join(oldDir, name)).toString('base64')] as const)
    const before = snapshot()

    const fresh = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'b.wav', name: 'mc', language: 'en' })
    expect(fresh.ok).toBe(true)
    if (!fresh.ok) return
    expect(fresh.data.cloneMeta.voiceId).not.toBe(old.data.cloneMeta.voiceId)
    expect(snapshot()).toEqual(before)
    const voices = fresh.data.voices
    expect(voices.find((voice) => voice.id === old.data.cloneMeta.voiceId)?.language).toBe('ja')
    expect(voices.find((voice) => voice.id === fresh.data.cloneMeta.voiceId)?.language).toBe('en')
  }, 60_000)

  it('a stale nextNumber can never overwrite an existing voice folder', async () => {
    const { ctx, dir, samplePath } = await makeContext({})
    const first = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'One', language: 'en' })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const libraryDir = join(dir, 'japanese-voice', 'library')
    const indexPath = join(libraryDir, 'index.json')
    const index = JSON.parse(readFileSync(indexPath, 'utf8')) as { nextNumber: number }
    index.nextNumber = 1
    writeFileSync(indexPath, JSON.stringify(index), 'utf8')
    const firstRef = readFileSync(join(libraryDir, first.data.cloneMeta.voiceId, 'ref.wav'))

    const second = await ctx.japaneseVoice.learnVoice({ filePath: samplePath, fileName: 'a.wav', name: 'Two', language: 'en' })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.data.cloneMeta.voiceId).not.toBe(first.data.cloneMeta.voiceId)
    expect(readFileSync(join(libraryDir, first.data.cloneMeta.voiceId, 'ref.wav')).equals(firstRef)).toBe(true)
    expect(second.data.voices.length).toBe(2)
  }, 60_000)
})