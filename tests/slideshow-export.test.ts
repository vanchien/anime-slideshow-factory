import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { solidPng, toneWav } from '../src/main/demo-media'
import { createSlideshowExportService } from '../src/main/slideshow-export'
import type { Logger } from '../src/main/logger'
import type { SettingsService } from '../src/main/settings'
import {
  atempoFilter,
  buildXfadeFilterComplex,
  clampSlideshowFontSize,
  evenDurationsMs,
  karaokeCoversScript,
  karaokeCuesFromScript,
  karaokeCuesAligned,
  karaokeCuesFromTimedParts,
  openingSubtitleCues,
  parseSilenceDetect,
  speechSpansFromSilence,
  karaokeCuesFromAudioScripts,
  hexToAssColor,
  hexToAssOverride,
  karaokeCuesToAss,
  naturalFileSort,
  parseFfprobeDurationMs,
  parseSlideshowResolution,
  slideshowFrameSize,
  slideshowHoldDurationsMs,
  subtitleWrapChars,
  wrapSubtitleLines,
  xfadeOffsetsSec,
} from '../src/shared/slideshow-export'

const silentLogger: Logger = {
  info() {},
  warn() {},
  error() {},
  list: () => [],
}

function stubSettings(): SettingsService {
  return {
    get: () => ({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }),
  } as SettingsService
}

describe('slideshow export helpers', () => {
  it('splits image time evenly and sums to the audio duration', () => {
    const slices = evenDurationsMs(10_000, 3)
    expect(slices).toEqual([3334, 3333, 3333])
    expect(slices.reduce((sum, value) => sum + value, 0)).toBe(10_000)
  })

  it('maps 1080 / 2K / 4K to even frame sizes', () => {
    expect(slideshowFrameSize('16:9', '1080')).toEqual({ width: 1920, height: 1080 })
    expect(slideshowFrameSize('16:9', '2k')).toEqual({ width: 2560, height: 1440 })
    expect(slideshowFrameSize('16:9', '4k')).toEqual({ width: 3840, height: 2160 })
    expect(slideshowFrameSize('9:16', '4k')).toEqual({ width: 2160, height: 3840 })
    expect(slideshowFrameSize('1:1', '2k')).toEqual({ width: 1440, height: 1440 })
    expect(parseSlideshowResolution('4k')).toBe('4k')
    expect(parseSlideshowResolution('high')).toBe('2k')
  })

  it('builds xfade offsets so overlap matches the audio length', () => {
    const holds = slideshowHoldDurationsMs(6000, 2, 0.5)
    expect(holds.reduce((sum, value) => sum + value, 0)).toBe(6500)
    const offsets = xfadeOffsetsSec(holds, 0.5)
    expect(offsets).toHaveLength(1)
    expect(offsets[0]).toBeCloseTo(holds[0]! / 1000 - 0.5, 5)
    const graph = buildXfadeFilterComplex({
      count: 2,
      holdsMs: holds,
      fadeSec: 0.5,
      assFile: 'karaoke.ass',
      speed: 1,
    })
    expect(graph.filterComplex).toContain('xfade=transition=fade')
    expect(graph.filterComplex).toContain('ass=karaoke.ass')
    expect(graph.videoMap).toBe('[vs]')
  })

  it('builds yellow karaoke ASS that covers the whole audio and script', () => {
    const script = '雨が静かに降る。葵は傘を差す。'
    const cues = karaokeCuesFromScript(script, 4000)
    expect(cues.length).toBeGreaterThanOrEqual(1)
    expect(cues[0]?.startMs).toBe(0)
    expect(cues[cues.length - 1]?.endMs).toBe(4000)
    expect(karaokeCoversScript(script, cues)).toBe(true)
    const ass = karaokeCuesToAss(cues, { fontSize: 88, width: 1920, height: 1080 })
    expect(ass).toContain('PlayResX: 1920')
    expect(ass).toContain(hexToAssColor('#FFD533'))
    expect(ass).not.toContain('Style: Box')
    expect(ass).toContain('\\3c&H111111&')
    expect(ass).toContain('\\1c&H33D5FF&')
    expect(ass).toContain(',1,8,0,2,')
    expect(ass).not.toContain('\\k')
    expect(ass).toContain('\\b1')
    expect(ass).not.toContain('　　')
    expect(ass).toContain('雨')
    expect(ass).toMatch(/Style: Default,[^,]*,95,/)
    const boxed = karaokeCuesToAss(cues, {
      fontSize: 88,
      width: 1920,
      height: 1080,
      style: {
        preset: 'gold-white',
        textColor: '#E8B000',
        boxEnabled: true,
        boxColor: '#F2F2F2',
        boxPad: 8,
        boxOpacity: 88,
        outlineColor: '#111111',
        outlineWidth: 7,
      },
    })
    expect(boxed).toContain('Style: Box')
    expect(boxed).toContain('\\3c&H111111&')
    const outline = karaokeCuesToAss(cues, {
      fontSize: 88,
      width: 1920,
      height: 1080,
      style: {
        preset: 'gold-outline',
        textColor: '#FFD533',
        boxEnabled: false,
        boxColor: '#FFFFFF',
        boxPad: 4,
        boxOpacity: 80,
        outlineColor: '#111111',
        outlineWidth: 4,
      },
    })
    expect(outline).toContain(',1,4,0,2,')
    expect(outline).not.toContain('Style: Box')
    expect(hexToAssColor('#E8B000')).toBe('&H0000B0E8')
    expect(hexToAssOverride('#FFD533')).toBe('&H33D5FF&')
    const fourK = karaokeCuesToAss(cues, {
      fontSize: 88,
      width: 3840,
      height: 2160,
      style: {
        preset: 'gold-outline',
        textColor: '#FFD533',
        boxEnabled: false,
        boxColor: '#FFFFFF',
        boxPad: 4,
        boxOpacity: 80,
        outlineColor: '#111111',
        outlineWidth: 8,
      },
    })
    expect(fourK).toContain('\\bord16')
    expect(fourK).toContain(',1,16,0,2,')
  })

  it('keeps each subtitle file inside its own audio window', () => {
    const cues = karaokeCuesFromAudioScripts([
      { script: '雨が降る。', durationMs: 4000 },
      { script: '', durationMs: 3000 },
      { script: '風が吹く。', durationMs: 5000 },
    ])
    expect(karaokeCoversScript('雨が降る。風が吹く。', cues)).toBe(true)
    const rain = cues.filter((cue) => cue.text.includes('雨'))
    const wind = cues.filter((cue) => cue.text.includes('風'))
    expect(Math.max(...rain.map((cue) => cue.endMs))).toBeLessThanOrEqual(4000)
    expect(Math.min(...wind.map((cue) => cue.startMs))).toBeGreaterThanOrEqual(7000)
    expect(cues[cues.length - 1]?.endMs).toBe(12000)
  })

  it('opens the real script with readable cards for a 10 second preview', () => {
    const script = '大広場の真ん中には、召喚神石がそびえていた。朝の光が街の屋根を照らしていた。白い石の城は朝日を受けていた。'
    const cues = openingSubtitleCues(script, 10_000, 16)
    expect(cues.length).toBeGreaterThan(0)
    expect(cues[cues.length - 1]?.endMs).toBe(10_000)
    expect(cues.every((cue, index) => index === cues.length - 1 || cue.endMs - cue.startMs >= 1500)).toBe(true)
    const joined = cues.map((cue) => cue.text.replaceAll('\n', '')).join('')
    expect(script.startsWith(joined) || joined.startsWith('大広場')).toBe(true)
    expect(joined).not.toContain('ad(')
  })

  it('keeps a sentence on screen until the next one, without effect tags', () => {
    const cues = karaokeCuesAligned(
      '大広場の真ん中には、召喚神石がそびえていた。朝の光が街の屋根を照らしていた。',
      8000,
      [
        { startMs: 0, endMs: 1800 },
        { startMs: 4200, endMs: 6200 },
      ],
      16,
    )
    expect(cues.length).toBeGreaterThanOrEqual(2)
    expect(karaokeCoversScript('大広場の真ん中には、召喚神石がそびえていた。朝の光が街の屋根を照らしていた。', cues)).toBe(true)
    expect(cues[0]!.endMs).toBeGreaterThan(3000)
    expect(cues[0]!.endMs).toBeLessThanOrEqual(cues[1]!.startMs)
    expect(cues[1]!.startMs).toBeGreaterThanOrEqual(4200)
    const ass = karaokeCuesToAss(cues, { fontSize: 88, width: 1920, height: 1080 })
    expect(ass).not.toContain('\\fad')
    expect(ass).not.toContain('\\blur')
    expect(ass).not.toContain('ad(')
    expect(ass).toContain('大広場')
    expect(ass).toContain('\\N')
  })

  it('turns silence ranges into speech and keeps TTS parts on their own clocks', () => {
    const silences = parseSilenceDetect('silence_start: 1.0\nsilence_end: 3.0\n', 5000)
    expect(speechSpansFromSilence(silences, 5000)).toEqual([
      { startMs: 0, endMs: 1000 },
      { startMs: 3000, endMs: 5000 },
    ])
    const cues = karaokeCuesFromTimedParts([
      { text: '雨が降る。', startMs: 0, endMs: 1000 },
      { text: '風が吹く。', startMs: 1400, endMs: 2400 },
    ])
    expect(cues[0]?.startMs).toBe(0)
    expect(cues[0]?.endMs).toBeLessThanOrEqual(1000)
    expect(cues[1]?.startMs).toBeGreaterThanOrEqual(1400)
    expect(karaokeCoversScript('雨が降る。風が吹く。', cues)).toBe(true)
  })

  it('packs short sentences onto one card so the viewer has time to read', () => {
    const cues = karaokeCuesFromScript('雨が降る。風が吹く。', 10_000)
    expect(cues).toHaveLength(1)
    expect(cues[0]?.endMs).toBe(10_000)
    expect(cues[0]?.text).toContain('雨が降る。')
    expect(cues[0]?.text).toContain('風が吹く。')
  })

  it('keeps quoted narration as karaoke without dropping characters', () => {
    const script = '彼は「もう二度と戻らない」と誓った。'
    const cues = karaokeCuesFromScript(script, 2000)
    const joined = cues.map((cue) => cue.text.replaceAll('\n', '')).join('')
    expect(joined).toContain('「もう二度と戻らない」と誓った。')
    expect(joined).not.toContain('と誓った。と誓った')
    expect(karaokeCoversScript(script, cues)).toBe(true)
  })

  it('wraps long Japanese lines and sorts image names naturally', () => {
    expect(wrapSubtitleLines('あ'.repeat(20), 16)[0]?.length).toBeLessThanOrEqual(16)
    expect(subtitleWrapChars(1920, 1080)).toBeLessThanOrEqual(16)
    expect(subtitleWrapChars(1080, 1920)).toBeLessThanOrEqual(12)
    expect(['img_10.png', 'img_2.png', 'img_1.png'].sort(naturalFileSort)).toEqual([
      'img_1.png',
      'img_2.png',
      'img_10.png',
    ])
    expect(atempoFilter(1.25)).toBe('atempo=1.25')
    expect(atempoFilter(0.9)).toBe('atempo=0.90')
    expect(atempoFilter(2.5)).toBe('atempo=2.00,atempo=1.25')
    expect(clampSlideshowFontSize(200)).toBe(120)
    expect(parseFfprobeDurationMs('{"format":{"duration":"12.5"}}')).toBe(12500)
  })
})

describe('slideshow export end to end', () => {
  it('loads the latest TTS script and exports 1080p with xfade and full karaoke', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-slideshow-'))
    const outputDir = join(dir, 'japanese-voice', 'output')
    const jobsDir = join(dir, 'japanese-voice', 'jobs')
    const workDir = join(dir, 'japanese-voice', 'work', 'jtts_latest')
    mkdirSync(outputDir, { recursive: true })
    mkdirSync(jobsDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })

    const audioPath = join(outputDir, 'Japanese_TTS_latest.wav')
    const script = '雨が静かに降る。葵は傘を差す。'
    writeFileSync(audioPath, toneWav(2000, 440))
    writeFileSync(join(workDir, 'script.txt'), script, 'utf8')
    writeFileSync(
      join(jobsDir, 'jtts_latest.json'),
      JSON.stringify({
        id: 'jtts_latest',
        mode: 'original',
        speed: 1,
        format: 'wav',
        filePath: audioPath,
        fileName: 'Japanese_TTS_latest.wav',
        durationMs: 2000,
        chunkCount: 1,
        createdAt: '2026-11-10T02:00:00.000Z',
        voiceId: null,
        voiceNumber: null,
      }),
      'utf8',
    )

    const imgA = join(dir, 'img_1.png')
    const imgB = join(dir, 'img_2.png')
    writeFileSync(imgA, solidPng(64, 36, [40, 80, 160]))
    writeFileSync(imgB, solidPng(64, 36, [200, 120, 40]))

    const encodeArgs: string[][] = []
    const scaleArgs: string[][] = []
    const service = createSlideshowExportService({
      dataDir: dir,
      logger: silentLogger,
      settings: stubSettings(),
      ffmpeg: async (_command, args, cwd) => {
        scaleArgs.push(args)
        const dest = args.at(-1)
        if (typeof dest === 'string' && /^\w[\w.-]*\.(jpg|mp4)$/i.test(dest)) {
          writeFileSync(join(cwd, dest), Buffer.from('ok'))
        }
        if (args.includes('format=duration')) {
          return { ok: true, output: '{"format":{"duration":"2.0"}}' }
        }
        return { ok: true, output: '' }
      },
      runEncode: async (_command, args, cwd) => {
        encodeArgs.push(args)
        const dest = args.at(-1)
        if (typeof dest === 'string') writeFileSync(join(cwd, dest), Buffer.from('mp4'))
        return { ok: true, output: '' }
      },
      askSavePath: async () => join(dir, 'out.mp4'),
      askOpenDirectory: async () => dir,
    })

    const recent = await service.listRecentAudio()
    expect(recent.ok).toBe(true)
    if (!recent.ok) return
    expect(recent.data[0]?.fileName).toBe('Japanese_TTS_latest.wav')
    expect(recent.data[0]?.script).toContain('雨が静かに降る')

    const folder = await service.pickImageFolder()
    expect(folder.ok).toBe(true)
    if (!folder.ok) return
    expect(folder.data.paths).toHaveLength(2)

    const outDir = join(dir, 'exports')
    mkdirSync(outDir, { recursive: true })
    const pickedOut = await service.pickOutputFolder()
    expect(pickedOut.ok).toBe(true)

    const exported = await service.export({
      audioPath,
      imagePaths: folder.data.paths,
      script: '',
      subtitlesEnabled: true,
      fontSize: 88,
      speed: 1,
      resolution: '1080',
      aspect: '16:9',
      outputDir: outDir,
    })
    expect(exported.ok).toBe(true)
    if (!exported.ok) return
    expect(exported.data.width).toBe(1920)
    expect(exported.data.height).toBe(1080)
    expect(exported.data.imageCount).toBe(2)
    expect(exported.data.cueCount).toBeGreaterThan(0)
    expect(existsSync(exported.data.filePath)).toBe(true)
    expect(exported.data.filePath.startsWith(outDir)).toBe(true)
    expect(exported.data.fileName.endsWith('.mp4')).toBe(true)

    const joined = encodeArgs[0]?.join(' ') ?? ''
    expect(joined).toContain('xfade=transition=fade')
    expect(joined).toContain('ass=karaoke.ass')
    expect(joined).toContain('-tune stillimage')
    expect(scaleArgs.some((args) => args.join(' ').includes('1920:1080'))).toBe(true)

    const jobName = readdirSync(join(dir, 'slideshow-export')).find((name) => name.startsWith('job_'))
    expect(jobName).toBeTruthy()
    const ass = readFileSync(join(dir, 'slideshow-export', jobName!, 'karaoke.ass'), 'utf8')
    expect(ass).toContain('雨')
    expect(ass).toContain('葵')
    expect(ass).not.toContain('\\k')
    expect(ass).toContain('\\bord8')
  })

  it('exports 4K with the matching frame size', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asf-slideshow4k-'))
    const audioPath = join(dir, 'voice.wav')
    writeFileSync(audioPath, toneWav(1200, 520))
    const img = join(dir, 'still.png')
    writeFileSync(img, solidPng(32, 32, [10, 20, 30]))
    const service = createSlideshowExportService({
      dataDir: dir,
      logger: silentLogger,
      settings: stubSettings(),
      ffmpeg: async (_command, args, cwd) => {
        const dest = args.at(-1)
        if (typeof dest === 'string' && /^\w[\w.-]*\.(jpg|mp4)$/i.test(dest)) {
          writeFileSync(join(cwd, dest), Buffer.from('ok'))
        }
        return { ok: true, output: '{"format":{"duration":"1.2"}}' }
      },
      runEncode: async (_command, args, cwd) => {
        const dest = args.at(-1)
        if (typeof dest === 'string') writeFileSync(join(cwd, dest), Buffer.from('mp4'))
        return { ok: true, output: '' }
      },
      askSavePath: async () => join(dir, 'out4k.mp4'),
    })
    const exported = await service.export({
      audioPath,
      imagePaths: [img],
      script: '雨が降る。',
      subtitlesEnabled: true,
      fontSize: 88,
      speed: 1,
      resolution: '4k',
      aspect: '16:9',
    })
    expect(exported.ok).toBe(true)
    if (!exported.ok) return
    expect(exported.data.width).toBe(3840)
    expect(exported.data.height).toBe(2160)
  })
})
