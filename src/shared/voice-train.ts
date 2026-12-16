import type { JapaneseVoiceEngineStatus } from './japanese-voice-tts'

/** Per-voice fine-tune of GPT-SoVITS on the speaker's own recordings ("Huấn luyện sâu"). */
export interface VoiceFinetune {
  trainedAt: string
  /** File names inside the voice folder. */
  gptFile: string
  sovitsFile: string
  /** Reference clip chosen for the trained model (a whole sentence from the training set). */
  refFile: string
  refText: string
  clips: number
  speechSec: number
  sovitsEpochs: number
  gptEpochs: number
  /** Match with held-out real speech (0–1): trained model vs the zero-shot clone on the same sentences. */
  score: number
  intonation: number
  baselineScore: number
  baselineIntonation: number
  sources: string[]
  rounds: number
}

export interface VoiceTrainResult {
  status: JapaneseVoiceEngineStatus
  /** false → the new model was not better; the voice keeps what it had. */
  improved: boolean
  round: number
  clips: number
  speechSec: number
  score: number
  intonation: number
  baselineScore: number
  baselineIntonation: number
  previousScore: number | null
}

export interface VoiceTrainPlan {
  sovitsEpochs: number
  gptEpochs: number
  maxSpeechSec: number
}

/** Measured on a 12-minute podcast: 12/25 epochs lifted intonation match 0.49 → 0.62 over zero-shot. */
const BASE_PLAN: VoiceTrainPlan = { sovitsEpochs: 12, gptEpochs: 25, maxSpeechSec: 1200 }

/** Repeat rounds on the same audio try other training lengths; keep-if-better decides which one stays. */
const RETRY_PLANS: Array<Pick<VoiceTrainPlan, 'sovitsEpochs' | 'gptEpochs'>> = [
  { sovitsEpochs: 16, gptEpochs: 35 },
  { sovitsEpochs: 10, gptEpochs: 40 },
  { sovitsEpochs: 20, gptEpochs: 30 },
  { sovitsEpochs: 8, gptEpochs: 20 },
]

export function voiceTrainPlan(round: number, hasNewSource: boolean): VoiceTrainPlan {
  if (round <= 1 || hasNewSource) return { ...BASE_PLAN }
  const retry = RETRY_PLANS[(round - 2) % RETRY_PLANS.length]!
  return { ...BASE_PLAN, ...retry }
}

/** Training sources: everything learned before plus the new file, existing files only, no duplicates. */
export function voiceTrainSources(previous: Array<string | null | undefined>, extra?: string | null): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const path of [...previous, extra]) {
    const trimmed = typeof path === 'string' ? path.trim() : ''
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/** Score = overall match with weight on intonation, the thing zero-shot clones lose first. */
export function voiceTrainObjective(score: number, intonation: number): number {
  return score * 0.6 + intonation * 0.4
}

/**
 * The new model replaces what the voice uses now only when it is better:
 * it must beat the previous trained model (if any) and must not be worse than the zero-shot clone.
 */
export function shouldAdoptTrainedVoice(input: {
  candidate: number
  baseline: number
  previous: number | null
}): boolean {
  if (!Number.isFinite(input.candidate)) return false
  if (input.previous !== null && input.candidate <= input.previous) return false
  return input.candidate >= input.baseline - 0.005
}

export type FinetuneLine =
  | { type: 'progress'; stage: string; percent: number; detail: string }
  | {
      type: 'result'
      ok: true
      gpt: string
      sovits: string
      clips: number
      speechSec: number
      holdout: Array<{ path: string; text: string; sec: number }>
    }
  | { type: 'result'; ok: false; message: string }

/** One stdout line of finetune_voice.py; null for anything else (library logs, blank lines). */
export function parseFinetuneLine(line: string): FinetuneLine | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return null
  }
  if (parsed.type === 'progress') {
    return {
      type: 'progress',
      stage: String(parsed.stage ?? ''),
      percent: Math.max(0, Math.min(100, Number(parsed.percent) || 0)),
      detail: String(parsed.detail ?? ''),
    }
  }
  if (parsed.type !== 'result') return null
  if (parsed.ok !== true) {
    return { type: 'result', ok: false, message: String(parsed.message ?? 'Huấn luyện thất bại.') }
  }
  const holdout = Array.isArray(parsed.holdout)
    ? (parsed.holdout as Array<Record<string, unknown>>)
        .filter((item) => typeof item?.path === 'string' && typeof item?.text === 'string')
        .map((item) => ({ path: String(item.path), text: String(item.text), sec: Number(item.sec) || 0 }))
    : []
  if (typeof parsed.gpt !== 'string' || typeof parsed.sovits !== 'string') {
    return { type: 'result', ok: false, message: 'Huấn luyện không trả về file trọng số.' }
  }
  return {
    type: 'result',
    ok: true,
    gpt: parsed.gpt,
    sovits: parsed.sovits,
    clips: Number(parsed.clips) || 0,
    speechSec: Number(parsed.speechSec) || 0,
    holdout,
  }
}

const SENTENCE_END = /[。！？!?.…]$/u

/** Whole-sentence clips of 4–9.5 s are the best reference candidates for the trained model. */
export function referenceCandidates<T extends { text: string; sec: number }>(entries: T[], limit = 3): T[] {
  return entries
    .filter((entry) => entry.sec >= 4 && entry.sec <= 9.5 && SENTENCE_END.test(entry.text.trim()))
    .slice(0, Math.max(0, limit * 4))
}
