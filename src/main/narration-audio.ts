import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { applyVoiceColor, applyVoiceEffects, normalizeVoiceEffects, voiceColorById } from '../shared/voice-color'
import { encodeWav } from '../shared/wav-encode'
import { readPcm16 } from '../shared/voice-studio'

export interface MergedNarration {
  filePath: string
  durationMs: number
}

/** Drop GPT-SoVITS pad at both ends, keep a short breath so consonants are not clipped. */
export function trimPcmSilence(
  samples: Int16Array,
  sampleRate: number,
  options?: { threshold?: number; padMs?: number },
): Int16Array {
  if (samples.length === 0 || sampleRate <= 0) return samples
  const threshold = options?.threshold ?? 350
  const pad = Math.max(1, Math.round((sampleRate * (options?.padMs ?? 30)) / 1000))
  const minKeep = Math.round(sampleRate * 0.2)
  let start = 0
  while (start < samples.length && Math.abs(samples[start] ?? 0) < threshold) start += 1
  let end = samples.length - 1
  while (end > start && Math.abs(samples[end] ?? 0) < threshold) end -= 1
  start = Math.max(0, start - pad)
  end = Math.min(samples.length - 1, end + pad)
  if (end - start + 1 < minKeep) return samples
  return samples.subarray(start, end + 1)
}

export function trimWavSilence(wav: Buffer): Buffer | null {
  const pcm = readPcm16(new Uint8Array(wav))
  if (!pcm) return null
  // Only the leading/trailing padding is removed; silence inside the chunk (phrase pauses) stays.
  const trimmed = trimPcmSilence(pcm.samples, pcm.sampleRate)
  if (trimmed.length === pcm.samples.length) return wav
  return Buffer.from(encodeWav(pcm.sampleRate, trimmed))
}

/** Merge ordered mono PCM16 WAVs with a short pause between scenes. */
export function mergeNarrationWavs(input: {
  wavPaths: string[]
  outputPath: string
  /** One pause for every join, or one pause AFTER each file (last value unused). */
  pauseMs?: number | number[]
  trimSilence?: boolean
  /** Tone applied after merging: body, air, room. The speaker stays the same. */
  voiceColor?: string
  /** Filter / noise / space / distance applied after the tone. */
  effects?: unknown
}): { ok: true; data: MergedNarration } | { ok: false; message: string } {
  if (input.wavPaths.length === 0) return { ok: false, message: 'Chưa có file voice để ghép.' }
  const pauseAfter = (index: number) => {
    const raw = Array.isArray(input.pauseMs) ? input.pauseMs[index] : input.pauseMs
    return Math.max(0, Number.isFinite(raw) ? (raw as number) : 280)
  }
  const pieces: Int16Array[] = []
  let sampleRate = 0
  let lastPause = false
  for (const [fileIndex, wavPath] of input.wavPaths.entries()) {
    if (!existsSync(wavPath)) return { ok: false, message: `Thiếu file voice: ${basename(wavPath)}` }
    const pcm = readPcm16(new Uint8Array(readFileSync(wavPath)))
    if (!pcm) return { ok: false, message: 'Voice WAV phải là mono 16-bit để ghép audio.' }
    if (sampleRate === 0) sampleRate = pcm.sampleRate
    if (pcm.sampleRate !== sampleRate) {
      return { ok: false, message: 'Các đoạn voice không cùng sample rate — không ghép được.' }
    }
    pieces.push(input.trimSilence ? trimPcmSilence(pcm.samples, pcm.sampleRate) : pcm.samples)
    const pauseMs = pauseAfter(fileIndex)
    lastPause = pauseMs > 0
    if (pauseMs > 0) pieces.push(new Int16Array(Math.round((sampleRate * pauseMs) / 1000)))
  }
  if (pieces.length > 0 && lastPause) pieces.pop()
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0)
  let merged: Int16Array = new Int16Array(total)
  let offset = 0
  for (const piece of pieces) {
    merged.set(piece, offset)
    offset += piece.length
  }
  const color = voiceColorById(input.voiceColor)
  if (color.id !== 'natural') merged = applyVoiceColor(merged, sampleRate, color)
  if (input.effects) merged = applyVoiceEffects(merged, sampleRate, normalizeVoiceEffects(input.effects))
  mkdirSync(dirname(input.outputPath), { recursive: true })
  writeFileSync(input.outputPath, encodeWav(sampleRate, merged))
  return {
    ok: true,
    data: {
      filePath: input.outputPath,
      durationMs: sampleRate > 0 ? Math.round((merged.length / sampleRate) * 1000) : 0,
    },
  }
}

export function safeAudioFileName(title: string, extension: 'wav' | 'mp3' | 'txt' = 'wav'): string {
  const base = title
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
  return `${base || 'narration'}.${extension}`
}

export function copyOrConvertAudio(input: {
  sourceWav: string
  targetPath: string
  ffmpegPath?: string | null
  runFfmpeg?: (ffmpegPath: string, args: string[], cwd: string) => Promise<{ ok: boolean; output: string }>
}): Promise<{ ok: true; filePath: string } | { ok: false; message: string }> {
  const ext = extname(input.targetPath).toLowerCase()
  mkdirSync(dirname(input.targetPath), { recursive: true })
  if (ext === '.wav' || !ext) {
    copyFileSync(input.sourceWav, ext ? input.targetPath : `${input.targetPath}.wav`)
    return Promise.resolve({ ok: true, filePath: ext ? input.targetPath : `${input.targetPath}.wav` })
  }
  if (ext === '.mp3') {
    const ffmpegPath = input.ffmpegPath?.trim()
    if (!ffmpegPath || !input.runFfmpeg) {
      const fallback = join(dirname(input.targetPath), `${basename(input.targetPath, ext)}.wav`)
      copyFileSync(input.sourceWav, fallback)
      return Promise.resolve({
        ok: false,
        message: `Chưa có FFmpeg để xuất MP3. Đã lưu WAV thay thế: ${fallback}`,
      })
    }
    return input
      .runFfmpeg(ffmpegPath, ['-y', '-i', input.sourceWav, '-codec:a', 'libmp3lame', '-q:a', '2', input.targetPath], dirname(input.targetPath))
      .then((result) =>
        result.ok
          ? { ok: true as const, filePath: input.targetPath }
          : { ok: false as const, message: result.output || 'FFmpeg không xuất được MP3.' },
      )
  }
  return Promise.resolve({ ok: false, message: 'Chỉ hỗ trợ xuất WAV hoặc MP3.' })
}
