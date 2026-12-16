import { describe, expect, it } from 'vitest'
import { mergeShortSentenceChunks, prepareJapaneseNarration } from '../src/shared/japanese-voice-tts'
import {
  parseFinetuneLine,
  referenceCandidates,
  shouldAdoptTrainedVoice,
  voiceTrainPlan,
  voiceTrainSources,
} from '../src/shared/voice-train'

describe('voice training plan', () => {
  it('first round and new audio use the measured default; repeat rounds try other lengths', () => {
    expect(voiceTrainPlan(1, false)).toMatchObject({ sovitsEpochs: 12, gptEpochs: 25 })
    expect(voiceTrainPlan(3, true)).toMatchObject({ sovitsEpochs: 12, gptEpochs: 25 })
    const second = voiceTrainPlan(2, false)
    const third = voiceTrainPlan(3, false)
    expect(second).not.toEqual(voiceTrainPlan(1, false))
    expect(third).not.toEqual(second)
  })

  it('collects every learned source once, keeping order', () => {
    expect(voiceTrainSources(['C:\\a.mp3', null, 'c:\\A.mp3', ''], 'D:\\b.wav')).toEqual(['C:\\a.mp3', 'D:\\b.wav'])
    expect(voiceTrainSources([], null)).toEqual([])
  })
})

describe('keep-if-better', () => {
  it('needs to beat the previous trained model', () => {
    expect(shouldAdoptTrainedVoice({ candidate: 0.7, baseline: 0.6, previous: 0.72 })).toBe(false)
    expect(shouldAdoptTrainedVoice({ candidate: 0.73, baseline: 0.6, previous: 0.72 })).toBe(true)
  })

  it('first model must not be worse than the zero-shot clone', () => {
    expect(shouldAdoptTrainedVoice({ candidate: 0.58, baseline: 0.6, previous: null })).toBe(false)
    expect(shouldAdoptTrainedVoice({ candidate: 0.61, baseline: 0.6, previous: null })).toBe(true)
    expect(shouldAdoptTrainedVoice({ candidate: Number.NaN, baseline: 0.6, previous: null })).toBe(false)
  })
})

describe('finetune script output', () => {
  it('parses progress and result lines, ignores library logs', () => {
    expect(parseFinetuneLine('Epoch 3/8 loss 1.2')).toBeNull()
    expect(parseFinetuneLine('{"type":"progress","stage":"gpt","percent":140,"detail":"x"}')).toEqual({
      type: 'progress',
      stage: 'gpt',
      percent: 100,
      detail: 'x',
    })
    const result = parseFinetuneLine(
      '{"type":"result","ok":true,"gpt":"a.ckpt","sovits":"b.pth","clips":40,"speechSec":300,"holdout":[{"path":"h.wav","text":"こんにちは。","sec":4}]}',
    )
    expect(result).toMatchObject({ ok: true, gpt: 'a.ckpt', clips: 40, holdout: [{ path: 'h.wav', sec: 4 }] })
    expect(parseFinetuneLine('{"type":"result","ok":false,"message":"no audio"}')).toEqual({
      type: 'result',
      ok: false,
      message: 'no audio',
    })
  })

  it('reference candidates are whole sentences of 4–9.5 s', () => {
    const picked = referenceCandidates([
      { text: '短い。', sec: 2 },
      { text: 'ちょうどいい長さの文です。', sec: 6 },
      { text: '途中で切れた', sec: 6 },
      { text: 'Long enough sentence here.', sec: 8 },
      { text: 'Too long.', sec: 12 },
    ])
    expect(picked.map((item) => item.sec)).toEqual([6, 8])
  })
})

describe('one sentence per engine call', () => {
  it('splits narration into sentences and keeps very short ones with a neighbour', () => {
    const plan = prepareJapaneseNarration('はい。今日はいい天気ですね。散歩に行きましょう。', 180, 1, 'ja')
    const chunks = mergeShortSentenceChunks(plan.chunks, 'ja')
    expect(chunks).toEqual(['はい。今日はいい天気ですね。', '散歩に行きましょう。'])
  })

  it('English: short sentences merge, text is never lost', () => {
    const chunks = mergeShortSentenceChunks(['Yes.', 'I started working on this years ago.', 'Right.'], 'en')
    expect(chunks).toEqual(['Yes. I started working on this years ago. Right.'])
    expect(mergeShortSentenceChunks(['Ok.'], 'en')).toEqual(['Ok.'])
  })
})
