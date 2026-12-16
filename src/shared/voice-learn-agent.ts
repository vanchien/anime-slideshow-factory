import { analyzeProsody, compareProsody, type ProsodyMatch, type ProsodyProfile } from './voice-prosody'

/**
 * Voice Learn Agent — ranks reference windows from long narration audio
 * against narration quality principles (timbre, breath, diction, rhythm).
 * Used to pick the best GPT-SoVITS prompt clips (3–10s) from a long sample.
 */

export type VoiceLearnPrincipleId =
  | 'timbre'
  | 'resonance'
  | 'breath'
  | 'diction'
  | 'rhythm'
  | 'emotion'

export type VoiceLearnPrinciple = {
  id: VoiceLearnPrincipleId
  title: string
  detail: string
  weight: number
}

/** Narration quality principles the agent optimizes for when learning a voice. */
export const VOICE_LEARN_PRINCIPLES: readonly VoiceLearnPrinciple[] = [
  {
    id: 'timbre',
    title: 'Âm sắc rõ, vang và ấm',
    detail: 'Dễ nghe, không chói gắt, đục hay hụt hơi khi kéo dài câu.',
    weight: 1.15,
  },
  {
    id: 'resonance',
    title: 'Độ dày và cộng hưởng',
    detail: 'Giọng dày / trầm ấm tạo cảm giác đĩnh đạc, đáng tin và cuốn hút lâu hơn.',
    weight: 1.05,
  },
  {
    id: 'breath',
    title: 'Kiểm soát hơi thở vững',
    detail: 'Nhả hơi đều, cột hơi ổn định khi đọc đoạn dài.',
    weight: 1.1,
  },
  {
    id: 'diction',
    title: 'Phát âm chuẩn, khẩu hình rõ',
    detail: 'Nhả chữ gọn, phân biệt phụ âm / nguyên âm / thanh điệu.',
    weight: 1.2,
  },
  {
    id: 'rhythm',
    title: 'Ngắt nghỉ và tốc độ linh hoạt',
    detail: 'Nhấn nhá, đổi cao độ / nhịp theo ý — tránh đọc đều đều.',
    weight: 1.05,
  },
  {
    id: 'emotion',
    title: 'Diễn cảm tự nhiên',
    detail: 'Đúng sắc thái nội dung mà không gượng gạo.',
    weight: 1,
  },
] as const

export type VoiceLearnScores = Record<VoiceLearnPrincipleId, number> & { overall: number }

export type VoiceLearnCandidate = {
  seekSec: number
  durationSec: number
  scores: VoiceLearnScores
  path?: string
  transcript?: string
}

export type VoiceLearnProgress = {
  stage: 'probe' | 'slice' | 'score' | 'asr' | 'clone' | 'verify' | 'crosscheck' | 'refine' | 'train' | 'done'
  current: number
  total: number
  detail: string
  percent: number
  bestOverall?: number
  /** Clone↔mẫu match score of the best verify pass so far (0–1). */
  matchScore?: number
  /** Elapsed wall time in seconds. */
  elapsedSec?: number
  /** Estimated remaining seconds (updates as work proceeds). */
  etaSec?: number
  /** Verify/refine pass index (1-based) when in verify. */
  pass?: number
  maxPasses?: number
  /** Outer re-learn round when match is still below target. */
  round?: number
  maxRounds?: number
}

export type VoiceLearnVerifyCheck = {
  id: string
  label: string
  status: 'pass' | 'fail' | 'warn'
  detail: string
  score?: number
}

export type VoiceLearnReport = {
  durationSec: number
  scanned: number
  kept: number
  primary: VoiceLearnCandidate
  aux: VoiceLearnCandidate[]
  principles: Array<VoiceLearnPrinciple & { score: number }>
  /** True only when auto cross-check cleared the match threshold. */
  verified: boolean
  matchScore: number
  verifyPasses: number
  elapsedSec: number
  checks: VoiceLearnVerifyCheck[]
}

/** Stop early only when clone matches the locked reference at ≥95%. */
export const VOICE_LEARN_MATCH_TARGET = 0.95
/** Principle floor on the chosen reference window. */
export const VOICE_LEARN_PRINCIPLE_TARGET = 0.55
/** Warn band — close but not yet accepted as done. */
export const VOICE_LEARN_MATCH_WARN = 0.85
/** Hard wall so a deep run can last hours on long narration takes. */
export const VOICE_LEARN_MAX_WALL_MS = 6 * 60 * 60 * 1000

const REF_MIN = 3
const REF_TARGET = 8

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function rms(samples: Int16Array, start: number, end: number): number {
  const from = Math.max(0, start)
  const to = Math.min(samples.length, end)
  if (to <= from) return 0
  let sum = 0
  for (let i = from; i < to; i += 1) {
    const v = (samples[i] ?? 0) / 32768
    sum += v * v
  }
  return Math.sqrt(sum / (to - from))
}

function zeroCrossRate(samples: Int16Array, start: number, end: number): number {
  const from = Math.max(0, start)
  const to = Math.min(samples.length, end)
  if (to - from < 2) return 0
  let crosses = 0
  let prev = samples[from] ?? 0
  for (let i = from + 1; i < to; i += 1) {
    const cur = samples[i] ?? 0
    if ((prev >= 0 && cur < 0) || (prev < 0 && cur >= 0)) crosses += 1
    prev = cur
  }
  return crosses / (to - from)
}

/** Soft spectral warmth proxy from high-frequency energy share (lower share = warmer). */
function highBandShare(samples: Int16Array, sampleRate: number): number {
  const step = Math.max(1, Math.floor(sampleRate / 4000))
  let total = 0
  let high = 0
  for (let i = 0; i < samples.length; i += step) {
    const a = Math.abs(samples[i] ?? 0)
    const b = Math.abs(samples[Math.min(samples.length - 1, i + 1)] ?? 0)
    total += a
    high += Math.abs(a - b)
  }
  if (total <= 0) return 1
  return clamp01(high / total)
}

function silenceRatio(samples: Int16Array, sampleRate: number, threshold = 900): number {
  const win = Math.max(1, Math.floor(sampleRate * 0.02))
  let silent = 0
  let windows = 0
  for (let i = 0; i < samples.length; i += win) {
    windows += 1
    if (rms(samples, i, i + win) * 32768 < threshold) silent += 1
  }
  return windows === 0 ? 1 : silent / windows
}

function envelopeStability(samples: Int16Array, sampleRate: number): number {
  const win = Math.max(1, Math.floor(sampleRate * 0.1))
  const levels: number[] = []
  for (let i = 0; i < samples.length; i += win) {
    levels.push(rms(samples, i, i + win))
  }
  if (levels.length < 3) return 0.4
  const mean = levels.reduce((a, b) => a + b, 0) / levels.length
  if (mean < 1e-6) return 0
  let varSum = 0
  for (const level of levels) varSum += (level - mean) ** 2
  const cv = Math.sqrt(varSum / levels.length) / mean
  // Mild variation is good (expression); wild drops score low (breath collapse).
  if (cv < 0.12) return 0.55
  if (cv < 0.35) return 1
  if (cv < 0.55) return 0.75
  return clamp01(1.15 - cv)
}

function pitchMotion(samples: Int16Array, sampleRate: number): number {
  const win = Math.max(1, Math.floor(sampleRate * 0.05))
  const rates: number[] = []
  for (let i = 0; i + win < samples.length; i += win) {
    rates.push(zeroCrossRate(samples, i, i + win))
  }
  if (rates.length < 4) return 0.4
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length
  if (mean < 1e-6) return 0.2
  let varSum = 0
  for (const rate of rates) varSum += (rate - mean) ** 2
  const cv = Math.sqrt(varSum / rates.length) / mean
  // Flat pitch → boring; moderate motion → natural; extreme → noise.
  if (cv < 0.08) return 0.35
  if (cv < 0.45) return clamp01(0.55 + cv)
  if (cv < 0.8) return 0.7
  return 0.4
}

/** Natural narration has a few real pauses (breaths between phrases), not none and not constant gaps. */
function pauseQuality(profile: ProsodyProfile): number {
  const count = profile.pauses.length
  if (profile.speechSec <= 0.5) return 0.2
  if (profile.pauseRatio > 0.45) return 0.2
  if (count === 0) return 0.5
  if (count <= 5 && profile.pauseRatio >= 0.05 && profile.pauseRatio <= 0.35) return 1
  return 0.7
}

/** Expressive but not shouting: pitch moves up and down (stress / intonation). */
function pitchRangeQuality(profile: ProsodyProfile): number {
  if (profile.f0MedianHz <= 0) return 0.4
  const range = profile.pitchRangeSt
  if (range < 3) return 0.25
  if (range < 6) return 0.25 + ((range - 3) / 3) * 0.75
  if (range <= 16) return 1
  if (range <= 22) return 0.7
  return 0.4
}

/**
 * Score one PCM window (mono s16) against narration principles.
 * Returns 0–1 per axis and a weighted overall.
 */
export function scoreVoiceLearnWindow(samples: Int16Array, sampleRate: number): VoiceLearnScores {
  if (samples.length < sampleRate * REF_MIN * 0.5) {
    return { timbre: 0, resonance: 0, breath: 0, diction: 0, rhythm: 0, emotion: 0, overall: 0 }
  }

  const level = rms(samples, 0, samples.length)
  const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0) / 32768
  if (level < 0.008 || peak < 0.02) {
    return { timbre: 0, resonance: 0, breath: 0, diction: 0, rhythm: 0, emotion: 0, overall: 0 }
  }
  const silent = silenceRatio(samples, sampleRate)
  const zcr = zeroCrossRate(samples, 0, samples.length)
  const high = highBandShare(samples, sampleRate)
  const stable = envelopeStability(samples, sampleRate)
  const motion = pitchMotion(samples, sampleRate)

  // Clear + warm: good level, not clipped, not muffled (some HF), not harsh (too much HF/ZCR).
  const timbre = clamp01(
    (level > 0.02 && level < 0.35 ? 0.55 : level >= 0.35 && level < 0.55 ? 0.4 : 0.15) +
      (peak < 0.98 ? 0.25 : 0) +
      (high > 0.08 && high < 0.45 ? 0.2 : high < 0.08 ? 0.05 : 0.08),
  )

  // Thickness / resonance: stronger mid energy, lower harsh HF share.
  const resonance = clamp01(
    (level > 0.04 ? 0.45 : 0.15) + (high < 0.28 ? 0.35 : high < 0.4 ? 0.2 : 0.05) + (peak > 0.15 ? 0.15 : 0.05),
  )

  // Breath: stable envelope, not too much mid-clip silence, no collapse.
  const breath = clamp01(stable * 0.7 + (silent > 0.05 && silent < 0.28 ? 0.3 : silent < 0.05 ? 0.12 : 0.05))

  // Diction: speech density + articulation proxy (moderate ZCR, not near-silence).
  const diction = clamp01(
    (silent < 0.35 ? 0.4 : 0.1) +
      (zcr > 0.04 && zcr < 0.22 ? 0.4 : zcr >= 0.22 && zcr < 0.35 ? 0.2 : 0.08) +
      (level > 0.03 ? 0.2 : 0.05),
  )

  // Rhythm: healthy pause share + pitch/tempo motion (not monotone).
  const prosody = analyzeProsody(samples, sampleRate)
  const rhythm = clamp01(0.5 * ((silent > 0.06 && silent < 0.32 ? 0.45 : 0.15) + motion * 0.55) + 0.5 * pauseQuality(prosody))

  // Emotion: pitch contour motion without noise-like extremes.
  const emotion = clamp01(0.5 * (motion * 0.75 + (level > 0.035 && level < 0.5 ? 0.25 : 0.1)) + 0.5 * pitchRangeQuality(prosody))

  const weighted = VOICE_LEARN_PRINCIPLES.reduce((sum, principle) => {
    const score = { timbre, resonance, breath, diction, rhythm, emotion }[principle.id]
    return sum + score * principle.weight
  }, 0)
  const weightSum = VOICE_LEARN_PRINCIPLES.reduce((sum, principle) => sum + principle.weight, 0)
  const overall = clamp01(weighted / weightSum)

  return { timbre, resonance, breath, diction, rhythm, emotion, overall }
}

/**
 * Propose seek offsets across a long file so the agent can sample diverse takes.
 * Keeps windows inside [0, duration - target], spaced for coverage without exploding work.
 */
export function proposeVoiceLearnSeeks(
  durationSec: number,
  options?: { targetSec?: number; maxWindows?: number; minGapSec?: number },
): number[] {
  const target = options?.targetSec ?? REF_TARGET
  const maxWindows = options?.maxWindows ?? 24
  const minGap = options?.minGapSec ?? 12
  if (!Number.isFinite(durationSec) || durationSec < REF_MIN) return []
  if (durationSec <= target + 0.5) return [0]

  const last = Math.max(0, durationSec - target)
  const seeks: number[] = [0]
  // Prefer early narration + evenly spaced middle/end (skip long silence intros later via scoring).
  const span = last
  const count = Math.min(maxWindows, Math.max(3, Math.floor(span / minGap) + 1))
  for (let i = 1; i < count; i += 1) {
    const seek = Math.round(((span * i) / (count - 1)) * 100) / 100
    const prev = seeks[seeks.length - 1] ?? 0
    if (seek - prev >= Math.min(minGap, target)) seeks.push(seek)
  }
  if (seeks[seeks.length - 1] !== last && last - (seeks[seeks.length - 1] ?? 0) >= target * 0.5) {
    seeks.push(Math.round(last * 100) / 100)
  }
  return seeks.slice(0, maxWindows)
}

/** Keep top primary + aux clips that are seek-diverse and above a minimum quality floor. */
export function pickVoiceLearnClips(
  candidates: VoiceLearnCandidate[],
  options?: { auxCount?: number; minOverall?: number; minSeekGapSec?: number },
): { primary: VoiceLearnCandidate; aux: VoiceLearnCandidate[] } | null {
  const auxCount = options?.auxCount ?? 2
  const minOverall = options?.minOverall ?? 0.28
  const minGap = options?.minSeekGapSec ?? 8
  const ranked = [...candidates]
    .filter((item) => item.durationSec >= REF_MIN && item.scores.overall >= minOverall)
    .sort((a, b) => b.scores.overall - a.scores.overall)
  if (ranked.length === 0) return null

  const primary = ranked[0]!
  const aux: VoiceLearnCandidate[] = []
  for (const candidate of ranked.slice(1)) {
    if (aux.length >= auxCount) break
    const farEnough = [primary, ...aux].every((kept) => Math.abs(kept.seekSec - candidate.seekSec) >= minGap)
    if (farEnough) aux.push(candidate)
  }
  return { primary, aux }
}

export function buildVoiceLearnReport(
  durationSec: number,
  scanned: number,
  primary: VoiceLearnCandidate,
  aux: VoiceLearnCandidate[],
  extras?: {
    verified?: boolean
    matchScore?: number
    verifyPasses?: number
    elapsedSec?: number
    checks?: VoiceLearnVerifyCheck[]
  },
): VoiceLearnReport {
  return {
    durationSec,
    scanned,
    kept: 1 + aux.length,
    primary,
    aux,
    principles: VOICE_LEARN_PRINCIPLES.map((principle) => ({
      ...principle,
      score: primary.scores[principle.id],
    })),
    verified: extras?.verified ?? false,
    matchScore: extras?.matchScore ?? 0,
    verifyPasses: extras?.verifyPasses ?? 0,
    elapsedSec: extras?.elapsedSec ?? 0,
    checks: extras?.checks ?? [],
  }
}

export function formatVoiceLearnScore(score: number): string {
  return `${Math.round(clamp01(score) * 100)}%`
}

export function formatLearnEta(sec: number | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '—'
  const total = Math.round(sec)
  if (total < 60) return `~${total}s`
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours <= 0) return `~${minutes} phút`
  if (minutes <= 0) return `~${hours} giờ`
  return `~${hours} giờ ${minutes} phút`
}

/** Dense scan plan so multi-hour narration can be learned thoroughly. */
export function deepLearnScanPlan(durationSec: number): { maxWindows: number; minGapSec: number } {
  if (!Number.isFinite(durationSec) || durationSec <= 60) return { maxWindows: 12, minGapSec: 6 }
  if (durationSec <= 600) return { maxWindows: 40, minGapSec: 12 }
  if (durationSec <= 3600) return { maxWindows: 120, minGapSec: 20 }
  if (durationSec <= 7200) return { maxWindows: 240, minGapSec: 25 }
  return { maxWindows: 360, minGapSec: 30 }
}

export function estimateLearnPlan(durationSec: number): {
  windows: number
  verifyPasses: number
  etaSec: number
  wallMs: number
} {
  const plan = deepLearnScanPlan(durationSec)
  const seeks = proposeVoiceLearnSeeks(durationSec, {
    maxWindows: plan.maxWindows,
    minGapSec: plan.minGapSec,
  })
  const windows = Math.max(1, seeks.length)
  const verifyPasses = Math.min(24, Math.max(4, Math.ceil(windows * 0.2)))
  // Empirical local cost: encode+score ~2.2s/window, ASR+TTS verify ~28s/pass.
  const etaSec = Math.round(windows * 2.2 + verifyPasses * 28 + 40)
  const wallMs = Math.min(
    VOICE_LEARN_MAX_WALL_MS,
    Math.max(20 * 60 * 1000, Math.round(durationSec * 1500), etaSec * 1000 * 1.35),
  )
  return { windows, verifyPasses, etaSec, wallMs }
}

function envelopeSeries(samples: Int16Array, sampleRate: number, bars = 48): number[] {
  const win = Math.max(1, Math.floor(samples.length / bars))
  const out: number[] = []
  for (let i = 0; i < bars; i += 1) {
    out.push(rms(samples, i * win, Math.min(samples.length, (i + 1) * win)))
  }
  return out
}

function correlate(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  if (n < 4) return 0
  let meanA = 0
  let meanB = 0
  for (let i = 0; i < n; i += 1) {
    meanA += a[i] ?? 0
    meanB += b[i] ?? 0
  }
  meanA /= n
  meanB /= n
  let num = 0
  let denA = 0
  let denB = 0
  for (let i = 0; i < n; i += 1) {
    const da = (a[i] ?? 0) - meanA
    const db = (b[i] ?? 0) - meanB
    num += da * db
    denA += da * da
    denB += db * db
  }
  if (denA <= 1e-12 || denB <= 1e-12) return 0
  return clamp01((num / Math.sqrt(denA * denB) + 1) / 2)
}

/**
 * Compare clone WAV against the locked reference (same prompt text).
 * Used to auto cross-check after each refine pass.
 * `generatedRate` may differ from the reference (engine often returns 32k/44.1k).
 */
export function compareVoiceMatch(
  reference: Int16Array,
  generated: Int16Array,
  sampleRate: number,
  generatedRate = sampleRate,
  options?: { refProsody?: ProsodyProfile },
): { score: number; checks: VoiceLearnVerifyCheck[]; prosody: ProsodyMatch; genProsody: ProsodyProfile } {
  const genRate = generatedRate > 0 ? generatedRate : sampleRate
  const refScore = scoreVoiceLearnWindow(reference, sampleRate)
  const genScore = scoreVoiceLearnWindow(generated, genRate)
  const refEnv = envelopeSeries(reference, sampleRate)
  const genEnv = envelopeSeries(generated, genRate)
  const envelope = correlate(refEnv, genEnv)
  const refLevel = rms(reference, 0, reference.length)
  const genLevel = rms(generated, 0, generated.length)
  const levelRatio =
    refLevel <= 1e-6 || genLevel <= 1e-6 ? 0 : clamp01(1 - Math.abs(Math.log((genLevel + 1e-6) / (refLevel + 1e-6))) / 1.4)
  const refDur = reference.length / Math.max(1, sampleRate)
  const genDur = generated.length / Math.max(1, genRate)
  const durationRatio = clamp01(1 - Math.abs(refDur - genDur) / Math.max(refDur, genDur, 0.25))
  const principleDelta = clamp01(1 - Math.abs(refScore.overall - genScore.overall) * 1.6)
  const warmth =
    1 - Math.abs(highBandShare(reference, sampleRate) - highBandShare(generated, genRate))
  // How it SPEAKS: intonation (rises/falls), where the pitch sits, pause structure, stress.
  const refProsody = options?.refProsody ?? analyzeProsody(reference, sampleRate)
  const genProsody = analyzeProsody(generated, genRate)
  const prosody = compareProsody(refProsody, genProsody)
  // «Good enough» saturates at 0.9 so an excellent clone can reach the 95 % gate, a drifting one cannot.
  const soft = (value: number) => clamp01(value / 0.9)
  const timbrePart =
    envelope * 0.3 + levelRatio * 0.15 + durationRatio * 0.2 + principleDelta * 0.2 + warmth * 0.15
  const prosodyPart =
    soft(prosody.intonation) * 0.45 +
    soft(prosody.pauses) * 0.28 +
    soft(prosody.pitchLevel) * 0.17 +
    soft(prosody.dynamics) * 0.1
  const score = clamp01(timbrePart * 0.4 + prosodyPart * 0.6)

  const prosodyChecks: VoiceLearnVerifyCheck[] = [
    {
      id: 'intonation',
      label: 'Ngữ điệu lên xuống (nhấn nhá)',
      status: prosody.intonation >= 0.8 ? 'pass' : prosody.intonation >= 0.6 ? 'warn' : 'fail',
      detail: `Đường cao độ ${formatVoiceLearnScore(prosody.intonation)} · biên độ ${genProsody.pitchRangeSt.toFixed(1)} / ${refProsody.pitchRangeSt.toFixed(1)} nửa cung (clone / mẫu)`,
      score: prosody.intonation,
    },
    {
      id: 'pauses',
      label: 'Khoảng nghỉ / ngắt câu',
      status: prosody.pauses >= 0.8 ? 'pass' : prosody.pauses >= 0.6 ? 'warn' : 'fail',
      detail: `Nghỉ ${formatVoiceLearnScore(prosody.pauses)} · clone ${genProsody.pauses.length} lần (${genProsody.pauseTotalSec.toFixed(2)}s) / mẫu ${refProsody.pauses.length} lần (${refProsody.pauseTotalSec.toFixed(2)}s)`,
      score: prosody.pauses,
    },
    {
      id: 'pitch-level',
      label: 'Cao độ giọng (không lệch sang người khác)',
      status: prosody.pitchLevel >= 0.8 ? 'pass' : prosody.pitchLevel >= 0.6 ? 'warn' : 'fail',
      detail: `Trung vị ${Math.round(genProsody.f0MedianHz)} Hz (mẫu ${Math.round(refProsody.f0MedianHz)} Hz) · ${formatVoiceLearnScore(prosody.pitchLevel)}`,
      score: prosody.pitchLevel,
    },
    {
      id: 'dynamics',
      label: 'Độ nhấn mạnh nhẹ',
      status: prosody.dynamics >= 0.8 ? 'pass' : prosody.dynamics >= 0.6 ? 'warn' : 'fail',
      detail: `Biên độ to/nhỏ ${genProsody.dynamicsDb.toFixed(1)} dB (mẫu ${refProsody.dynamicsDb.toFixed(1)} dB)`,
      score: prosody.dynamics,
    },
  ]

  const checks: VoiceLearnVerifyCheck[] = [
    {
      id: 'envelope',
      label: 'Đường bao hơi / nhấn nhá',
      status: envelope >= 0.62 ? 'pass' : envelope >= 0.48 ? 'warn' : 'fail',
      detail: `Tương quan đường bao ${formatVoiceLearnScore(envelope)}`,
      score: envelope,
    },
    {
      id: 'level',
      label: 'Mức âm và độ dày',
      status: levelRatio >= 0.7 ? 'pass' : levelRatio >= 0.5 ? 'warn' : 'fail',
      detail: `Khớp mức âm ${formatVoiceLearnScore(levelRatio)}`,
      score: levelRatio,
    },
    {
      id: 'duration',
      label: 'Độ dài câu đọc',
      status: durationRatio >= 0.75 ? 'pass' : durationRatio >= 0.55 ? 'warn' : 'fail',
      detail: `Khớp thời lượng ${formatVoiceLearnScore(durationRatio)}`,
      score: durationRatio,
    },
    {
      id: 'principles',
      label: 'Nguyên tắc narrate trên bản clone',
      status: genScore.overall >= VOICE_LEARN_PRINCIPLE_TARGET ? 'pass' : 'fail',
      detail: `Điểm nguyên tắc clone ${formatVoiceLearnScore(genScore.overall)} (mẫu ${formatVoiceLearnScore(refScore.overall)})`,
      score: genScore.overall,
    },
    ...prosodyChecks,
    {
      id: 'match',
      label: 'Độ giống tổng clone ↔ mẫu',
      status: score >= VOICE_LEARN_MATCH_TARGET ? 'pass' : score >= VOICE_LEARN_MATCH_WARN ? 'warn' : 'fail',
      detail: `Tổng khớp ${formatVoiceLearnScore(score)} (cần ≥ ${formatVoiceLearnScore(VOICE_LEARN_MATCH_TARGET)})`,
      score,
    },
  ]
  return { score, checks, prosody, genProsody }
}

export function buildFinalLearnChecks(input: {
  principleOverall: number
  matchScore: number
  transcriptOk: boolean
  previewOk: boolean
  matchChecks: VoiceLearnVerifyCheck[]
}): VoiceLearnVerifyCheck[] {
  const base: VoiceLearnVerifyCheck[] = [
    {
      id: 'transcript',
      label: 'Transcript khớp đoạn khóa',
      status: input.transcriptOk ? 'pass' : 'fail',
      detail: input.transcriptOk ? 'ASR/prompt không rỗng và đã căn chỉnh.' : 'Thiếu transcript — dễ lệch ngữ điệu.',
    },
    {
      id: 'preview',
      label: 'Engine tạo được bản nghe thử',
      status: input.previewOk ? 'pass' : 'fail',
      detail: input.previewOk ? 'Đã synthesize để đối chiếu.' : 'Không tạo được preview — chưa đối chiếu được.',
    },
    {
      id: 'principle-floor',
      label: 'Đoạn mẫu đạt nguyên tắc narrate',
      status: input.principleOverall >= VOICE_LEARN_PRINCIPLE_TARGET ? 'pass' : 'fail',
      detail: `Điểm mẫu ${formatVoiceLearnScore(input.principleOverall)}`,
      score: input.principleOverall,
    },
  ]
  return [...base, ...input.matchChecks]
}

export function learnProgressPercent(input: {
  phase: 'scan' | 'verify' | 'save' | 'done'
  scanCurrent: number
  scanTotal: number
  verifyCurrent: number
  verifyTotal: number
}): number {
  if (input.phase === 'done') return 100
  if (input.phase === 'save') return 94
  if (input.phase === 'verify') {
    const verifyShare = input.verifyTotal <= 0 ? 0 : input.verifyCurrent / input.verifyTotal
    return Math.min(93, 55 + Math.round(verifyShare * 38))
  }
  const scanShare = input.scanTotal <= 0 ? 0 : input.scanCurrent / input.scanTotal
  return Math.min(54, 5 + Math.round(scanShare * 49))
}
