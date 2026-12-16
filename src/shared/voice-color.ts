/**
 * Voice color = the ROOM and the WEIGHT of a voice, applied after synthesis.
 * It never re-synthesises, so the speaker cloned from the audio stays the same person;
 * only the tone (body, air, space) changes.
 */
export type VoiceColorId = 'natural' | 'deep' | 'warm' | 'light' | 'soft'

export interface VoiceColor {
  id: VoiceColorId
  label: string
  /** Low-shelf gain (dB) below ~250 Hz — body and weight. */
  lowDb: number
  /** High-shelf gain (dB) above ~4 kHz — air and brightness. */
  highDb: number
  /** Early reflections mixed back in (0–1) — room and resonance. */
  room: number
  /** Delay of the reflection (seconds). */
  roomDelaySec: number
}

export const VOICE_COLORS: VoiceColor[] = [
  { id: 'natural', label: 'Tự nhiên', lowDb: 0, highDb: 0, room: 0, roomDelaySec: 0 },
  { id: 'deep', label: 'Trầm vang', lowDb: 5, highDb: -2.5, room: 0.16, roomDelaySec: 0.013 },
  { id: 'warm', label: 'Ấm', lowDb: 3, highDb: -1, room: 0.06, roomDelaySec: 0.009 },
  { id: 'light', label: 'Nhẹ thanh', lowDb: -4, highDb: 3.5, room: 0, roomDelaySec: 0 },
  { id: 'soft', label: 'Mềm dịu', lowDb: 1.5, highDb: -4, room: 0.05, roomDelaySec: 0.008 },
]

export function voiceColorById(id: string | undefined): VoiceColor {
  return VOICE_COLORS.find((color) => color.id === id) ?? VOICE_COLORS[0]!
}

/** One-pole shelf around `corner`: lows follow the input, highs follow it slowed by `amount` (0–1). */
function shelf(samples: Float64Array, cornerHz: number, sampleRate: number, amount: number): Float64Array {
  const out = new Float64Array(samples.length)
  const coeff = Math.exp((-2 * Math.PI * cornerHz) / sampleRate)
  let low = 0
  for (let i = 0; i < samples.length; i += 1) {
    low = coeff * low + (1 - coeff) * (samples[i] ?? 0)
    out[i] = low + amount * ((samples[i] ?? 0) - low)
  }
  return out
}

const dbToGain = (db: number) => Math.pow(10, db / 20)

/**
 * Apply a voice color to mono PCM16. Returns the same samples for "natural".
 * Pitch and timing are untouched — only the spectrum and a short reflection change.
 */
export function applyVoiceColor(samples: Int16Array, sampleRate: number, color: VoiceColor): Int16Array {
  if (color.id === 'natural' || samples.length === 0) return samples
  let shaped = new Float64Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) shaped[i] = samples[i] ?? 0

  if (color.lowDb !== 0) {
    const body = shelf(shaped, 250, sampleRate, 0)
    const lowGain = dbToGain(color.lowDb) - 1
    for (let i = 0; i < shaped.length; i += 1) shaped[i] = (shaped[i] ?? 0) + lowGain * (body[i] ?? 0)
  }
  if (color.highDb !== 0) {
    const smooth = shelf(shaped, 4000, sampleRate, 0)
    const highGain = dbToGain(color.highDb) - 1
    for (let i = 0; i < shaped.length; i += 1) shaped[i] = (shaped[i] ?? 0) + highGain * ((shaped[i] ?? 0) - (smooth[i] ?? 0))
  }
  if (color.room > 0) {
    const delay = Math.round(sampleRate * color.roomDelaySec)
    const mix = color.room
    const dry = 1 - mix / 2
    const wet = new Float64Array(shaped.length)
    for (let i = 0; i < shaped.length; i += 1) {
      wet[i] = dry * (shaped[i] ?? 0) + (i >= delay ? mix * (shaped[i - delay] ?? 0) : 0)
    }
    shaped = wet
  }

  let peak = 0
  for (let i = 0; i < shaped.length; i += 1) peak = Math.max(peak, Math.abs(shaped[i] ?? 0))
  const limit = peak > 30000 ? 30000 / peak : 1
  const out = new Int16Array(shaped.length)
  for (let i = 0; i < shaped.length; i += 1) out[i] = Math.round(Math.max(-32767, Math.min(32767, (shaped[i] ?? 0) * limit)))
  return out
}

/** Audio effects (like a studio "Add effect" menu). All post-processing — the cloned speaker is untouched. */
export type VoiceFilterId = 'none' | 'phone' | 'radio' | 'muffled'

export interface VoiceEffects {
  /** Band-limit the voice: phone call, AM radio, behind a wall. */
  filter: VoiceFilterId
  /** Background room tone / hiss, 0–1. */
  noise: number
  /** Reverb of the room the voice is in, 0–1. */
  space: number
  /** How far from the microphone the speaker stands, 0–1. */
  distance: number
}

export const VOICE_FILTERS: Array<{ id: VoiceFilterId; label: string }> = [
  { id: 'none', label: 'Không lọc' },
  { id: 'phone', label: 'Điện thoại' },
  { id: 'radio', label: 'Radio' },
  { id: 'muffled', label: 'Sau tường (bị bóp)' },
]

export const DEFAULT_VOICE_EFFECTS: VoiceEffects = { filter: 'none', noise: 0, space: 0, distance: 0 }

const clamp01 = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
}

export function normalizeVoiceEffects(raw: unknown): VoiceEffects {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const filter = VOICE_FILTERS.some((item) => item.id === body.filter) ? (body.filter as VoiceFilterId) : 'none'
  return { filter, noise: clamp01(body.noise), space: clamp01(body.space), distance: clamp01(body.distance) }
}

export function hasVoiceEffects(effects: VoiceEffects): boolean {
  return effects.filter !== 'none' || effects.noise > 0 || effects.space > 0 || effects.distance > 0
}

function lowpass(samples: Float64Array, cornerHz: number, sampleRate: number, passes = 1): Float64Array {
  let current: Float64Array = samples
  const coeff = Math.exp((-2 * Math.PI * Math.min(cornerHz, sampleRate * 0.45)) / sampleRate)
  for (let pass = 0; pass < passes; pass += 1) {
    const out = new Float64Array(current.length)
    let state = 0
    for (let i = 0; i < current.length; i += 1) {
      state = coeff * state + (1 - coeff) * (current[i] ?? 0)
      out[i] = state
    }
    current = out
  }
  return current
}

function highpass(samples: Float64Array, cornerHz: number, sampleRate: number, passes = 1): Float64Array {
  const low = lowpass(samples, cornerHz, sampleRate, passes)
  const out = new Float64Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = (samples[i] ?? 0) - (low[i] ?? 0)
  return out
}

/** Small Schroeder reverb: 4 parallel combs + 2 allpasses. Returns the wet signal only. */
function reverb(samples: Float64Array, sampleRate: number, size: number): Float64Array {
  const scale = sampleRate / 44100
  const combDelays = [1557, 1617, 1491, 1422].map((d) => Math.round(d * scale * (0.6 + 0.6 * size)))
  const feedback = 0.7 + 0.15 * size
  const wet = new Float64Array(samples.length)
  for (const delay of combDelays) {
    const buffer = new Float64Array(delay)
    let index = 0
    let damp = 0
    for (let i = 0; i < samples.length; i += 1) {
      const out = buffer[index] ?? 0
      damp = out * 0.6 + damp * 0.4
      buffer[index] = (samples[i] ?? 0) + damp * feedback
      wet[i] = (wet[i] ?? 0) + out / combDelays.length
      index = (index + 1) % delay
    }
  }
  let current: Float64Array = wet
  for (const delay of [225, 556].map((d) => Math.round(d * scale))) {
    const buffer = new Float64Array(delay)
    const out = new Float64Array(current.length)
    let index = 0
    for (let i = 0; i < current.length; i += 1) {
      const delayed = buffer[index] ?? 0
      const input = current[i] ?? 0
      out[i] = -input + delayed
      buffer[index] = input + delayed * 0.5
      index = (index + 1) % delay
    }
    current = out
  }
  return current
}

/** Apply filter / distance / space / noise to mono PCM16. Pitch and timing never change. */
export function applyVoiceEffects(samples: Int16Array, sampleRate: number, effects: VoiceEffects): Int16Array {
  if (samples.length === 0 || !hasVoiceEffects(effects)) return samples
  let x: Float64Array = new Float64Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) x[i] = samples[i] ?? 0

  if (effects.filter === 'phone') x = lowpass(highpass(x, 320, sampleRate, 2), 3400, sampleRate, 2)
  if (effects.filter === 'radio') {
    x = lowpass(highpass(x, 500, sampleRate, 2), 4800, sampleRate, 2)
    for (let i = 0; i < x.length; i += 1) x[i] = 20000 * Math.tanh((x[i] ?? 0) / 14000)
  }
  if (effects.filter === 'muffled') x = lowpass(x, 900, sampleRate, 2)

  if (effects.distance > 0) {
    const corner = 16000 - effects.distance * 12500
    x = lowpass(x, corner, sampleRate, 1)
    const gain = Math.pow(10, (-9 * effects.distance) / 20)
    for (let i = 0; i < x.length; i += 1) x[i] = (x[i] ?? 0) * gain
  }

  const roomAmount = Math.min(1, effects.space + effects.distance * 0.35)
  if (roomAmount > 0) {
    const wet = reverb(x, sampleRate, roomAmount)
    const wetGain = 0.9 * roomAmount
    const dryGain = 1 - 0.35 * roomAmount
    for (let i = 0; i < x.length; i += 1) x[i] = dryGain * (x[i] ?? 0) + wetGain * (wet[i] ?? 0)
  }

  if (effects.noise > 0) {
    // Deterministic pink-ish room tone so the same settings always give the same file.
    let seed = 0x9e3779b9
    let b0 = 0
    let b1 = 0
    let b2 = 0
    const level = 60 + effects.noise * 900
    for (let i = 0; i < x.length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const white = seed / 0xffffffff - 0.5
      b0 = 0.99765 * b0 + white * 0.099046
      b1 = 0.963 * b1 + white * 0.2965164
      b2 = 0.57 * b2 + white * 1.0526913
      x[i] = (x[i] ?? 0) + level * (b0 + b1 + b2 + white * 0.1848)
    }
  }

  let peak = 0
  for (let i = 0; i < x.length; i += 1) peak = Math.max(peak, Math.abs(x[i] ?? 0))
  const limit = peak > 30000 ? 30000 / peak : 1
  const out = new Int16Array(x.length)
  for (let i = 0; i < x.length; i += 1) out[i] = Math.round(Math.max(-32767, Math.min(32767, (x[i] ?? 0) * limit)))
  return out
}