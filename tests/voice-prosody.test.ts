import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mergeNarrationWavs } from '../src/main/narration-audio'
import { compareVoiceMatch } from '../src/shared/voice-learn-agent'
import { analyzeProsody, compareProsody } from '../src/shared/voice-prosody'
import { encodeWav } from '../src/shared/wav-encode'
import { readPcm16 } from '../src/shared/voice-studio'

const RATE = 16_000

/** Voiced "speech": harmonic tone sweeping between f0 values with amplitude, separated by silence gaps. */
function synth(segments: Array<{ sec: number; f0From?: number; f0To?: number }>): Int16Array {
  const total = segments.reduce((sum, item) => sum + Math.round(item.sec * RATE), 0)
  const out = new Int16Array(total)
  let offset = 0
  let phase = 0
  for (const seg of segments) {
    const n = Math.round(seg.sec * RATE)
    for (let i = 0; i < n; i += 1) {
      if (seg.f0From) {
        const t = i / n
        const f0 = seg.f0From + ((seg.f0To ?? seg.f0From) - seg.f0From) * t
        phase += (2 * Math.PI * f0) / RATE
        const env = Math.min(1, i / 200, (n - i) / 200)
        const v = Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase)
        out[offset + i] = Math.round(v * 8000 * env)
      }
    }
    offset += n
  }
  return out
}

describe('voice prosody analysis', () => {
  it('measures pitch level, range and pauses', () => {
    const samples = synth([
      { sec: 0.8, f0From: 120, f0To: 160 },
      { sec: 0.6 },
      { sec: 0.8, f0From: 160, f0To: 110 },
    ])
    const p = analyzeProsody(samples, RATE)
    expect(p.f0MedianHz).toBeGreaterThan(105)
    expect(p.f0MedianHz).toBeLessThan(170)
    expect(p.pitchRangeSt).toBeGreaterThan(3)
    expect(p.pauses.length).toBe(1)
    expect(p.pauseTotalSec).toBeGreaterThan(0.4)
  })

  it('scores a matching take above a take with wrong pitch and pauses', () => {
    const ref = synth([
      { sec: 0.8, f0From: 120, f0To: 160 },
      { sec: 0.5 },
      { sec: 0.8, f0From: 160, f0To: 110 },
    ])
    const same = synth([
      { sec: 0.8, f0From: 121, f0To: 158 },
      { sec: 0.5 },
      { sec: 0.8, f0From: 158, f0To: 112 },
    ])
    const wrong = synth([{ sec: 2.1, f0From: 200, f0To: 200 }])
    const a = compareProsody(analyzeProsody(ref, RATE), analyzeProsody(same, RATE))
    const b = compareProsody(analyzeProsody(ref, RATE), analyzeProsody(wrong, RATE))
    expect(a.score).toBeGreaterThan(b.score)
    const closeMatch = compareVoiceMatch(ref, same, RATE)
    const farMatch = compareVoiceMatch(ref, wrong, RATE)
    expect(closeMatch.score).toBeGreaterThan(farMatch.score)
    expect(closeMatch.checks.some((check) => check.id === 'pauses')).toBe(true)
  })
})

describe('narration merge pauses', () => {
  it('uses a separate pause after each file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-merge-'))
    try {
      const make = (name: string) => {
        const path = join(dir, name)
        const samples = new Int16Array(RATE / 2).fill(3000)
        writeFileSync(path, encodeWav(RATE, samples))
        return path
      }
      const paths = [make('a.wav'), make('b.wav'), make('c.wav')]
      const merged = mergeNarrationWavs({
        wavPaths: paths,
        outputPath: join(dir, 'out.wav'),
        pauseMs: [500, 100, 999],
      })
      expect(merged.ok).toBe(true)
      if (!merged.ok) return
      const pcm = readPcm16(new Uint8Array(readFileSync(merged.data.filePath)))
      expect(pcm).not.toBeNull()
      // 3 × 0.5 s audio + 0.5 s + 0.1 s pauses (trailing pause dropped)
      expect(merged.data.durationMs).toBe(2100)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
