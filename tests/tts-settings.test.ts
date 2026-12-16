import { describe, expect, it } from 'vitest'
import {
  auxForSimilarity,
  DEFAULT_TTS_SETTINGS,
  modeInferenceParams,
  normalizeTtsSettings,
  samplingForStability,
} from '../src/shared/japanese-voice-tts'
import { applyVoiceEffects, DEFAULT_VOICE_EFFECTS } from '../src/shared/voice-color'

const RATE = 32_000

function tone(hz: number, seconds = 1): Int16Array {
  const out = new Int16Array(Math.round(RATE * seconds))
  for (let i = 0; i < out.length; i += 1) out[i] = Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / RATE))
  return out
}

const rms = (samples: Int16Array) => {
  let sum = 0
  for (const value of samples) sum += value * value
  return Math.sqrt(sum / Math.max(1, samples.length))
}

describe('tts settings', () => {
  const base = modeInferenceParams('original', 1, 'generate')

  it('stability 0.5 keeps the tuned sampling; creative opens it up, robust narrows it', () => {
    const middle = samplingForStability(base, 0.5)
    expect(middle).toEqual({ temperature: base.temperature, top_k: base.top_k, top_p: base.top_p })
    const creative = samplingForStability(base, 0)
    const robust = samplingForStability(base, 1)
    expect(creative.temperature).toBeGreaterThan(middle.temperature)
    expect(creative.top_k).toBeGreaterThan(middle.top_k)
    expect(robust.temperature).toBeLessThan(middle.temperature)
    expect(robust.top_k).toBeLessThan(middle.top_k)
  })

  it('similarity decides how many recordings go to the engine', () => {
    const aux = ['a.wav', 'b.wav']
    expect(auxForSimilarity(aux, 0)).toEqual([])
    expect(auxForSimilarity(aux, 0.5)).toEqual(['a.wav'])
    expect(auxForSimilarity(aux, 0.75)).toEqual(aux)
  })

  it('normalizes untrusted settings and keeps defaults for junk', () => {
    expect(normalizeTtsSettings(null)).toEqual(DEFAULT_TTS_SETTINGS)
    const parsed = normalizeTtsSettings({
      model: 'v4',
      stability: 7,
      similarity: -1,
      voiceColor: 'deep',
      effects: { filter: 'phone', space: 0.4, noise: 'x' },
    })
    expect(parsed.model).toBe('v4')
    expect(parsed.stability).toBe(1)
    expect(parsed.similarity).toBe(0)
    expect(parsed.voiceColor).toBe('deep')
    expect(parsed.effects).toEqual({ filter: 'phone', noise: 0, space: 0.4, distance: 0 })
  })
})

describe('audio effects', () => {
  it('does nothing when every effect is off', () => {
    const input = tone(220)
    expect(applyVoiceEffects(input, RATE, DEFAULT_VOICE_EFFECTS)).toBe(input)
  })

  it('phone filter removes deep bass and keeps the length', () => {
    const bass = tone(80)
    const filtered = applyVoiceEffects(bass, RATE, { ...DEFAULT_VOICE_EFFECTS, filter: 'phone' })
    expect(filtered.length).toBe(bass.length)
    expect(rms(filtered)).toBeLessThan(rms(bass) * 0.5)
  })

  it('distance makes the voice quieter and duller; space adds a tail', () => {
    const voice = tone(3000)
    const far = applyVoiceEffects(voice, RATE, { ...DEFAULT_VOICE_EFFECTS, distance: 1 })
    expect(rms(far)).toBeLessThan(rms(voice) * 0.5)

    const burst = new Int16Array(RATE)
    burst.set(tone(400, 0.1))
    const room = applyVoiceEffects(burst, RATE, { ...DEFAULT_VOICE_EFFECTS, space: 1 })
    const tail = room.subarray(Math.round(RATE * 0.2), Math.round(RATE * 0.5))
    expect(rms(tail)).toBeGreaterThan(10)
  })
})
