/**
 * Prosody analysis for voice cloning: pitch contour (intonation), pauses and loudness dynamics.
 * Pure DSP on mono Int16 PCM — no engine required, so the learn agent can measure how close a clone
 * is to the reference in *how* it speaks (rises/falls, stress, pauses), not only in timbre.
 */

export type ProsodyProfile = {
  durationSec: number
  /** Seconds of actual speech (pauses excluded). */
  speechSec: number
  voicedRatio: number
  f0MedianHz: number
  /** Pitch range (p90 − p10) in semitones — how «up and down» the voice is. */
  pitchRangeSt: number
  pitchStdSt: number
  /** Voiced frames only, pauses removed, resampled to CONTOUR_POINTS (semitones relative to median). */
  contour: number[]
  /** Internal pauses (between speech), seconds. */
  pauses: number[]
  pauseTotalSec: number
  /** pauseTotal / (speech + pauses) over the speaking span (leading/trailing silence ignored). */
  pauseRatio: number
  /** Loudness range (p90 − p10) in dB over speech frames — stress / emphasis. */
  dynamicsDb: number
}

export const CONTOUR_POINTS = 64
const ANALYSIS_RATE = 8000
const MIN_F0 = 70
const MAX_F0 = 420
/** Silence shorter than this is articulation, not a pause. */
export const MIN_PAUSE_SEC = 0.18

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))
  return sorted[index] ?? 0
}

/** Box-filter resample to ANALYSIS_RATE (float, −1..1). */
function toAnalysisRate(samples: Int16Array, sampleRate: number): Float32Array {
  const ratio = sampleRate / ANALYSIS_RATE
  if (!Number.isFinite(ratio) || ratio <= 0) return new Float32Array(0)
  const outLength = Math.floor(samples.length / ratio)
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const from = Math.floor(i * ratio)
    const to = Math.max(from + 1, Math.min(samples.length, Math.floor((i + 1) * ratio)))
    let sum = 0
    for (let j = from; j < to; j += 1) sum += samples[j] ?? 0
    out[i] = sum / (to - from) / 32768
  }
  return out
}

/** Frame RMS in dB-free linear units; hop = 10 ms, window = 25 ms. */
function frameRms(signal: Float32Array): number[] {
  const hop = ANALYSIS_RATE / 100
  const win = Math.round(ANALYSIS_RATE * 0.025)
  const out: number[] = []
  for (let start = 0; start + win <= signal.length; start += hop) {
    let sum = 0
    for (let i = start; i < start + win; i += 1) sum += (signal[i] ?? 0) ** 2
    out.push(Math.sqrt(sum / win))
  }
  return out
}

/** Autocorrelation F0 per 10 ms frame; NaN when unvoiced. */
function trackPitch(signal: Float32Array, rmsFrames: number[], voicedGate: number): number[] {
  const hop = ANALYSIS_RATE / 100
  const win = Math.round(ANALYSIS_RATE * 0.04)
  const minLag = Math.floor(ANALYSIS_RATE / MAX_F0)
  const maxLag = Math.ceil(ANALYSIS_RATE / MIN_F0)
  const f0: number[] = []
  for (let frame = 0; frame < rmsFrames.length; frame += 1) {
    const start = frame * hop
    if ((rmsFrames[frame] ?? 0) < voicedGate || start + win + maxLag >= signal.length) {
      f0.push(Number.NaN)
      continue
    }
    let e0 = 0
    for (let i = 0; i < win; i += 1) e0 += (signal[start + i] ?? 0) ** 2
    if (e0 < 1e-9) {
      f0.push(Number.NaN)
      continue
    }
    const corr: number[] = new Array(maxLag + 2).fill(0)
    let best = 0
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let sum = 0
      let el = 0
      for (let i = 0; i < win; i += 1) {
        const a = signal[start + i] ?? 0
        const b = signal[start + i + lag] ?? 0
        sum += a * b
        el += b * b
      }
      const r = el > 1e-9 ? sum / Math.sqrt(e0 * el) : 0
      corr[lag] = r
      if (r > best) best = r
    }
    if (best < 0.45) {
      f0.push(Number.NaN)
      continue
    }
    // First strong local peak (avoids octave-down errors).
    let chosen = -1
    for (let lag = minLag + 1; lag < maxLag; lag += 1) {
      const r = corr[lag] ?? 0
      if (r >= best * 0.88 && r >= (corr[lag - 1] ?? 0) && r >= (corr[lag + 1] ?? 0)) {
        chosen = lag
        break
      }
    }
    f0.push(chosen > 0 ? ANALYSIS_RATE / chosen : Number.NaN)
  }
  // Median filter (5) to remove single-frame jumps.
  const smoothed = f0.map((value, index) => {
    if (!Number.isFinite(value)) return value
    const around: number[] = []
    for (let k = -2; k <= 2; k += 1) {
      const v = f0[index + k]
      if (v !== undefined && Number.isFinite(v)) around.push(v)
    }
    around.sort((a, b) => a - b)
    return around[Math.floor(around.length / 2)] ?? value
  })
  return smoothed
}

function resample(values: number[], points: number): number[] {
  if (values.length === 0) return new Array(points).fill(0)
  if (values.length === 1) return new Array(points).fill(values[0] ?? 0)
  const out: number[] = []
  for (let i = 0; i < points; i += 1) {
    const pos = (i / (points - 1)) * (values.length - 1)
    const lo = Math.floor(pos)
    const hi = Math.min(values.length - 1, lo + 1)
    const t = pos - lo
    out.push((values[lo] ?? 0) * (1 - t) + (values[hi] ?? 0) * t)
  }
  return out
}

export function analyzeProsody(samples: Int16Array, sampleRate: number): ProsodyProfile {
  const empty: ProsodyProfile = {
    durationSec: samples.length / Math.max(1, sampleRate),
    speechSec: 0,
    voicedRatio: 0,
    f0MedianHz: 0,
    pitchRangeSt: 0,
    pitchStdSt: 0,
    contour: new Array(CONTOUR_POINTS).fill(0),
    pauses: [],
    pauseTotalSec: 0,
    pauseRatio: 0,
    dynamicsDb: 0,
  }
  const signal = toAnalysisRate(samples, sampleRate)
  if (signal.length < ANALYSIS_RATE * 0.5) return empty
  const rmsFrames = frameRms(signal)
  if (rmsFrames.length < 20) return empty
  const sortedRms = [...rmsFrames].sort((a, b) => a - b)
  const loud = percentile(sortedRms, 0.9)
  if (loud < 0.004) return empty
  const speechGate = Math.max(0.003, loud * 0.1)
  const speech = rmsFrames.map((value) => value >= speechGate)

  // Speaking span: first → last speech frame.
  const first = speech.indexOf(true)
  const last = speech.lastIndexOf(true)
  if (first < 0 || last <= first) return empty

  const pauses: number[] = []
  let run = 0
  for (let i = first; i <= last; i += 1) {
    if (speech[i]) {
      if (run * 0.01 >= MIN_PAUSE_SEC) pauses.push(run * 0.01)
      run = 0
    } else {
      run += 1
    }
  }
  const spanSec = (last - first + 1) * 0.01
  const pauseTotalSec = pauses.reduce((a, b) => a + b, 0)
  const speechFrames = speech.slice(first, last + 1).filter(Boolean).length

  const f0 = trackPitch(signal, rmsFrames, speechGate * 1.5)
  const semitones: number[] = []
  const voicedHz: number[] = []
  for (let i = first; i <= last; i += 1) {
    const value = f0[i]
    if (value !== undefined && Number.isFinite(value)) voicedHz.push(value)
  }
  const voicedRatio = speechFrames > 0 ? voicedHz.length / speechFrames : 0
  const sortedHz = [...voicedHz].sort((a, b) => a - b)
  const median = percentile(sortedHz, 0.5)
  for (const hz of voicedHz) semitones.push(12 * Math.log2(hz / (median || 100)))
  const sortedSt = [...semitones].sort((a, b) => a - b)
  const pitchRangeSt = voicedHz.length >= 10 ? percentile(sortedSt, 0.9) - percentile(sortedSt, 0.1) : 0
  const meanSt = semitones.length ? semitones.reduce((a, b) => a + b, 0) / semitones.length : 0
  const pitchStdSt = semitones.length
    ? Math.sqrt(semitones.reduce((sum, v) => sum + (v - meanSt) ** 2, 0) / semitones.length)
    : 0

  // Contour: only voiced frames (pauses/unvoiced removed) → time-normalised.
  const contour = voicedHz.length >= 10 ? resample(smoothContour(semitones), CONTOUR_POINTS) : empty.contour

  const dbs: number[] = []
  for (let i = first; i <= last; i += 1) {
    if (speech[i]) dbs.push(20 * Math.log10(Math.max(1e-6, rmsFrames[i] ?? 0)))
  }
  const sortedDb = dbs.sort((a, b) => a - b)
  const dynamicsDb = sortedDb.length >= 10 ? percentile(sortedDb, 0.9) - percentile(sortedDb, 0.1) : 0

  return {
    durationSec: samples.length / Math.max(1, sampleRate),
    speechSec: speechFrames * 0.01,
    voicedRatio,
    f0MedianHz: median,
    pitchRangeSt,
    pitchStdSt,
    contour,
    pauses,
    pauseTotalSec,
    pauseRatio: spanSec > 0 ? pauseTotalSec / spanSec : 0,
    dynamicsDb,
  }
}

function smoothContour(values: number[], radius = 3): number[] {
  return values.map((_, index) => {
    let sum = 0
    let count = 0
    for (let k = -radius; k <= radius; k += 1) {
      const v = values[index + k]
      if (v !== undefined) {
        sum += v
        count += 1
      }
    }
    return count ? sum / count : 0
  })
}

function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  if (n < 4) return 0
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i += 1) {
    ma += a[i] ?? 0
    mb += b[i] ?? 0
  }
  ma /= n
  mb /= n
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < n; i += 1) {
    const x = (a[i] ?? 0) - ma
    const y = (b[i] ?? 0) - mb
    num += x * y
    da += x * x
    db += y * y
  }
  if (da <= 1e-9 || db <= 1e-9) return 0
  return num / Math.sqrt(da * db)
}

export type ProsodyMatch = {
  /** Intonation: shape (rises/falls) + how wide the pitch moves. */
  intonation: number
  /** Where the voice sits (median pitch) — a clone drifting up/down sounds like another speaker. */
  pitchLevel: number
  /** Pause count, total and typical length. */
  pauses: number
  /** Stress / loudness variation. */
  dynamics: number
  /** Raw pitch-contour correlation (−1..1) for diagnostics. */
  contourCorrelation: number
  /** Overall prosody score 0–1. */
  score: number
}

function ratioScore(a: number, b: number, floor: number): number {
  const hi = Math.max(a, b, floor)
  return clamp01(1 - Math.abs(a - b) / hi)
}

/** Compare how a clone speaks against the reference for the SAME text. */
export function compareProsody(ref: ProsodyProfile, gen: ProsodyProfile): ProsodyMatch {
  const bothPitched = ref.f0MedianHz > 0 && gen.f0MedianHz > 0
  const correlation = bothPitched ? pearson(ref.contour, gen.contour) : 0
  // Different renders of the same text rarely correlate above ~0.8; 0.7 is already «same melody».
  const shape = bothPitched ? clamp01((correlation + 0.1) / 0.8) : 0.5
  const range = bothPitched ? ratioScore(ref.pitchRangeSt, gen.pitchRangeSt, 2) : 0.5
  const intonation = clamp01(shape * 0.65 + range * 0.35)

  const semitoneGap = bothPitched ? Math.abs(12 * Math.log2(gen.f0MedianHz / ref.f0MedianHz)) : 0
  const pitchLevel = bothPitched ? clamp01(1 - semitoneGap / 5) : 0.5

  const countScore = ratioScore(ref.pauses.length, gen.pauses.length, 2)
  const totalScore = ratioScore(ref.pauseTotalSec, gen.pauseTotalSec, 0.35)
  const meanRef = ref.pauses.length ? ref.pauseTotalSec / ref.pauses.length : 0
  const meanGen = gen.pauses.length ? gen.pauseTotalSec / gen.pauses.length : 0
  const meanScore = ratioScore(meanRef, meanGen, 0.2)
  const pauses = clamp01(countScore * 0.3 + totalScore * 0.4 + meanScore * 0.3)

  const dynamics = ratioScore(ref.dynamicsDb, gen.dynamicsDb, 6)
  const score = clamp01(intonation * 0.45 + pauses * 0.3 + pitchLevel * 0.13 + dynamics * 0.12)
  return { intonation, pitchLevel, pauses, dynamics, contourCorrelation: correlation, score }
}

/**
 * How long this speaker pauses between sentences/phrases (ms), from many windows of the source.
 * Only pauses of a real breath/sentence length count; falls back to a natural narrator default.
 */
export function typicalSentencePauseMs(profiles: ProsodyProfile[]): number {
  const all: number[] = []
  for (const profile of profiles) {
    for (const pause of profile.pauses) {
      if (pause >= 0.22 && pause <= 1.4) all.push(pause)
    }
  }
  if (all.length < 3) return 320
  all.sort((a, b) => a - b)
  return Math.round(Math.max(160, Math.min(800, percentile(all, 0.5) * 1000)))
}

/** Speaking-rate from speech time only (pauses excluded), characters per second. */
export function speakingCharsPerSec(profile: ProsodyProfile, chars: number): number {
  if (profile.speechSec <= 0.5 || chars <= 0) return 0
  return chars / profile.speechSec
}
