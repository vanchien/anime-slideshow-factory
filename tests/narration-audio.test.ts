import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { toneWav } from '../src/main/demo-media'
import { mergeNarrationWavs, safeAudioFileName, trimPcmSilence } from '../src/main/narration-audio'
import { readPcm16 } from '../src/shared/voice-studio'

describe('narration audio export', () => {
  it('merges ordered mono WAVs with a short pause', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-narration-'))
    const a = join(dir, 'a.wav')
    const b = join(dir, 'b.wav')
    writeFileSync(a, toneWav(400, 440))
    writeFileSync(b, toneWav(600, 520))
    const out = join(dir, 'merged.wav')
    const merged = mergeNarrationWavs({ wavPaths: [a, b], outputPath: out, pauseMs: 200 })
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    const pcm = readPcm16(new Uint8Array(readFileSync(merged.data.filePath)))
    expect(pcm).not.toBeNull()
    expect(merged.data.durationMs).toBeGreaterThan(900)
    expect(merged.data.durationMs).toBeLessThan(1400)
  })

  it('trims leading and trailing silence for continuous narration', () => {
    const sampleRate = 22050
    const samples = new Int16Array(sampleRate * 2)
    for (let index = sampleRate; index < sampleRate + 4000; index += 1) samples[index] = 8000
    const trimmed = trimPcmSilence(samples, sampleRate)
    expect(trimmed.length).toBeLessThan(samples.length / 2)
    expect(trimmed.length).toBeGreaterThan(3000)
  })

  it('builds a safe export file name', () => {
    expect(safeAudioFileName(' Tập 1: 雨/風 ', 'wav')).toBe('Tập 1_ 雨_風.wav')
    expect(safeAudioFileName('', 'txt')).toBe('narration.txt')
  })
})
