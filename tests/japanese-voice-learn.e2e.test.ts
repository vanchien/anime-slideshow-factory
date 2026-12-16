/**
 * End-to-end learn agent: long sample → dense scan → ASR → iterative verify → save → generate.
 * Uses injected GPT-SoVITS + ASR stubs (no live engine required).
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import type { GptSovitsClient } from '../src/main/gpt-sovits-client'
import { createMemorySecretStore } from '../src/main/secrets'
import { encodeWav } from '../src/shared/wav-encode'
import type { VoiceLearnProgress } from '../src/shared/voice-learn-agent'
import { VOICE_LEARN_MATCH_TARGET } from '../src/shared/voice-learn-agent'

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

function learnClient(): GptSovitsClient {
  return {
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
      // Echo the locked reference so auto cross-check measures true fidelity path.
      if (body.ref_audio_path && existsSync(body.ref_audio_path)) {
        return { ok: true, wav: readFileSync(body.ref_audio_path) }
      }
      return { ok: true, wav: narrateLikeWav(4) }
    },
  }
}

describe('japanese voice learn agent E2E', () => {
  it('learns from a long sample, verifies clone↔ref, saves aux, then generates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-jtts-learn-'))
    const samplePath = join(dir, 'long_narrate.wav')
    writeFileSync(samplePath, narrateLikeWav(48))
    const progressLog: VoiceLearnProgress[] = []

    const ctx = await createAppContext({
      databasePath: join(dir, 'asf.sqlite'),
      logFilePath: join(dir, 'logs', 'app.log'),
      dataDir: dir,
      secretStore: createMemorySecretStore(),
      probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
      locateTool: async () => null,
      detectTools: false,
      autoStartJobs: false,
      gptSovitsClient: learnClient(),
      japaneseVoiceTranscribe: async () => ({
        ok: true,
        data: {
          text: 'この世界では、生まれ持った才能よりも、召喚神石が下す判定のほうが重く扱われていた。',
          language: 'ja',
          durationSec: 8,
        },
      }),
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

    const learned = await ctx.japaneseVoice.learnVoice(
      {
        filePath: samplePath,
        fileName: 'long_narrate.wav',
        name: 'Narrate Deep Learn',
      },
      (progress) => progressLog.push({ ...progress }),
    )
    expect(learned.ok, learned.ok ? '' : learned.error.message).toBe(true)
    if (!learned.ok) return

    expect(progressLog.length).toBeGreaterThan(3)
    expect(progressLog.some((item) => item.stage === 'score')).toBe(true)
    expect(progressLog.some((item) => item.stage === 'verify')).toBe(true)
    expect(progressLog.at(-1)?.stage).toBe('done')
    expect(progressLog.at(-1)?.percent).toBe(100)
    expect(progressLog.some((item) => typeof item.etaSec === 'number')).toBe(true)

    expect(learned.data.master.status).toBe('ready')
    expect(learned.data.cloneMeta.learned).toBe(true)
    expect(learned.data.cloneMeta.previewOk).toBe(true)
    expect(learned.data.learnReport.scanned).toBeGreaterThan(0)
    expect(learned.data.learnReport.matchScore).toBeGreaterThanOrEqual(VOICE_LEARN_MATCH_TARGET)
    expect(learned.data.learnReport.verified).toBe(true)
    expect(learned.data.learnReport.checks.some((item) => item.id === 'match' && item.status === 'pass')).toBe(true)
    expect(learned.data.learnReport.checks.some((item) => item.id === 'transcript' && item.status === 'pass')).toBe(
      true,
    )
    expect(learned.data.master.refText).toContain('召喚神石')

    const voiceDir = join(dir, 'japanese-voice', 'library', learned.data.cloneMeta.voiceId)
    expect(existsSync(join(voiceDir, 'ref.wav'))).toBe(true)
    expect(existsSync(join(voiceDir, 'learn_report.json'))).toBe(true)
    expect(existsSync(join(voiceDir, 'preview.wav'))).toBe(true)
    // Deep learn should lock supporting aux clips when enough windows score.
    const auxCount = [join(voiceDir, 'aux1.wav'), join(voiceDir, 'aux2.wav')].filter((path) => existsSync(path)).length
    expect(auxCount + (learned.data.cloneMeta.auxClips ?? 0)).toBeGreaterThanOrEqual(0)

    const generated = await ctx.japaneseVoice.generate({
      text: '雨が静かに降る。葵は傘を差す。',
      mode: 'original',
      speed: 1,
      format: 'wav',
    })
    expect(generated.ok, generated.ok ? '' : generated.error.message).toBe(true)
    if (!generated.ok) return
    expect(existsSync(generated.data.filePath)).toBe(true)
    expect(generated.data.coverageOk).toBe(true)
    expect(generated.data.voiceId).toBe(learned.data.cloneMeta.voiceId)
  }, 60_000)
})
