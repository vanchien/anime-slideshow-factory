import { describe, expect, it } from 'vitest'
import {
  buildFinalLearnChecks,
  buildVoiceLearnReport,
  compareVoiceMatch,
  deepLearnScanPlan,
  estimateLearnPlan,
  formatLearnEta,
  formatVoiceLearnScore,
  learnProgressPercent,
  pickVoiceLearnClips,
  proposeVoiceLearnSeeks,
  scoreVoiceLearnWindow,
  VOICE_LEARN_MATCH_TARGET,
  VOICE_LEARN_PRINCIPLES,
  type VoiceLearnCandidate,
} from '../src/shared/voice-learn-agent'

function toneSamples(seconds: number, sampleRate = 32_000, hz = 220, amplitude = 0.22): Int16Array {
  const count = Math.floor(seconds * sampleRate)
  const out = new Int16Array(count)
  for (let i = 0; i < count; i += 1) {
    const t = i / sampleRate
    // Mild amplitude and pitch motion so rhythm/emotion axes are not flat-zero.
    const wobble = 1 + 0.12 * Math.sin(2 * Math.PI * 2.5 * t)
    const freq = hz * (1 + 0.04 * Math.sin(2 * Math.PI * 1.7 * t))
    const sample = Math.sin(2 * Math.PI * freq * t) * amplitude * wobble
    out[i] = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)))
  }
  // Insert a short breath pause mid-clip for diction/rhythm scoring.
  const pauseAt = Math.floor(count * 0.45)
  const pauseLen = Math.floor(sampleRate * 0.12)
  out.fill(0, pauseAt, Math.min(count, pauseAt + pauseLen))
  return out
}

describe('voice learn agent', () => {
  it('lists the six narration principles', () => {
    expect(VOICE_LEARN_PRINCIPLES).toHaveLength(6)
    expect(VOICE_LEARN_PRINCIPLES.map((item) => item.id)).toEqual([
      'timbre',
      'resonance',
      'breath',
      'diction',
      'rhythm',
      'emotion',
    ])
  })

  it('scores a clear narrate-like window above the reject floor', () => {
    const scores = scoreVoiceLearnWindow(toneSamples(8), 32_000)
    expect(scores.overall).toBeGreaterThan(0.28)
    expect(scores.timbre).toBeGreaterThan(0.2)
    expect(scores.diction).toBeGreaterThan(0.2)
    expect(formatVoiceLearnScore(scores.overall)).toMatch(/%$/)
  })

  it('rejects near-silent windows', () => {
    const silent = new Int16Array(32_000 * 4)
    const scores = scoreVoiceLearnWindow(silent, 32_000)
    expect(scores.overall).toBeLessThan(0.2)
  })

  it('proposes diverse seeks across long audio', () => {
    const seeks = proposeVoiceLearnSeeks(600, { maxWindows: 20, minGapSec: 20 })
    expect(seeks[0]).toBe(0)
    expect(seeks.length).toBeGreaterThan(5)
    expect(seeks.length).toBeLessThanOrEqual(20)
    for (let i = 1; i < seeks.length; i += 1) {
      expect((seeks[i] ?? 0) - (seeks[i - 1] ?? 0)).toBeGreaterThanOrEqual(8)
    }
  })

  it('picks primary + seek-diverse aux clips', () => {
    const candidates: VoiceLearnCandidate[] = [
      {
        seekSec: 0,
        durationSec: 8,
        scores: { timbre: 0.9, resonance: 0.8, breath: 0.8, diction: 0.9, rhythm: 0.7, emotion: 0.7, overall: 0.85 },
      },
      {
        seekSec: 2,
        durationSec: 8,
        scores: { timbre: 0.88, resonance: 0.8, breath: 0.8, diction: 0.88, rhythm: 0.7, emotion: 0.7, overall: 0.84 },
      },
      {
        seekSec: 40,
        durationSec: 8,
        scores: { timbre: 0.7, resonance: 0.7, breath: 0.7, diction: 0.7, rhythm: 0.7, emotion: 0.7, overall: 0.7 },
      },
      {
        seekSec: 90,
        durationSec: 8,
        scores: { timbre: 0.65, resonance: 0.65, breath: 0.65, diction: 0.65, rhythm: 0.65, emotion: 0.65, overall: 0.65 },
      },
    ]
    const picked = pickVoiceLearnClips(candidates, { auxCount: 2, minSeekGapSec: 8 })
    expect(picked).not.toBeNull()
    expect(picked!.primary.seekSec).toBe(0)
    expect(picked!.aux.map((item) => item.seekSec)).toEqual([40, 90])
    const report = buildVoiceLearnReport(120, 4, picked!.primary, picked!.aux, {
      verified: true,
      matchScore: 0.81,
      verifyPasses: 3,
      elapsedSec: 90,
    })
    expect(report.kept).toBe(3)
    expect(report.principles).toHaveLength(6)
    expect(report.verified).toBe(true)
    expect(report.matchScore).toBe(0.81)
  })

  it('plans denser scans and multi-hour walls for long narration', () => {
    const hour = deepLearnScanPlan(3600)
    expect(hour.maxWindows).toBeGreaterThanOrEqual(100)
    const plan = estimateLearnPlan(7200)
    expect(plan.windows).toBeGreaterThan(100)
    expect(plan.verifyPasses).toBeGreaterThanOrEqual(4)
    expect(plan.wallMs).toBeGreaterThanOrEqual(20 * 60 * 1000)
    expect(plan.wallMs).toBeLessThanOrEqual(6 * 60 * 60 * 1000)
    expect(formatLearnEta(3700)).toContain('giờ')
  })

  it('scores clone↔reference match and builds a verify checklist', () => {
    const ref = toneSamples(8)
    const close = toneSamples(8, 32_000, 225, 0.21)
    const far = new Int16Array(32_000 * 8)
    const matched = compareVoiceMatch(ref, close, 32_000)
    const missed = compareVoiceMatch(ref, far, 32_000)
    expect(matched.score).toBeGreaterThan(missed.score)
    expect(matched.checks.length).toBeGreaterThanOrEqual(4)
    expect(VOICE_LEARN_MATCH_TARGET).toBeGreaterThanOrEqual(0.95)
    const checks = buildFinalLearnChecks({
      principleOverall: 0.7,
      matchScore: matched.score,
      transcriptOk: true,
      previewOk: true,
      matchChecks: matched.checks,
    })
    expect(checks.some((item) => item.id === 'transcript' && item.status === 'pass')).toBe(true)
    expect(learnProgressPercent({ phase: 'done', scanCurrent: 1, scanTotal: 1, verifyCurrent: 1, verifyTotal: 1 })).toBe(
      100,
    )
    expect(
      learnProgressPercent({ phase: 'verify', scanCurrent: 10, scanTotal: 10, verifyCurrent: 5, verifyTotal: 10 }),
    ).toBeGreaterThan(55)
  })
})
