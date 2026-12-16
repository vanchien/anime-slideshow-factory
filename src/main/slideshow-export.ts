import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { Result } from '../shared/types'
import { ffmpegFontsDirSuffix, resolveJapaneseAssFont, wavDurationMs } from '../shared/subtitles'
import { decodeJapaneseTxt, chunksMatchScript } from '../shared/japanese-voice-tts'
import { trimPcmSilence } from './narration-audio'
import { readPcm16 } from '../shared/voice-studio'
import type { JapaneseVoiceJob } from '../shared/japanese-voice-tts'
import {
  SLIDESHOW_RESOLUTIONS,
  SLIDESHOW_XFADE_MAX,
  atempoFilter,
  buildXfadeFilterComplex,
  clampSlideshowFadeSec,
  clampSlideshowFontSize,
  clampSlideshowSpeed,
  evenDurationsMs,
  karaokeCuesAligned,
  karaokeCuesFromScript,
  karaokeCuesFromTimedParts,
  karaokeCuesToAss,
  naturalFileSort,
  openingSubtitleCues,
  parseSilenceDetect,
  parseSlideshowSubStyle,
  parseFfprobeDurationMs,
  parseSlideshowResolution,
  scaleSpeechSpans,
  slideshowFrameSize,
  slideshowHoldDurationsMs,
  speechSpansFromSilence,
  subtitleWrapChars,
  type KaraokeCue,
  type SlideshowAspect,
  type SlideshowExportProgress,
  type SlideshowExportResult,
  type SlideshowRecentAudio,
  type SlideshowResolution,
} from '../shared/slideshow-export'
import type { AskSavePath } from './production'
import type { FfmpegRunner } from './scene-library'
import type { Logger } from './logger'
import type { SettingsService } from './settings'
import type { AskOpenPath } from './japanese-voice-tts'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])
const AUDIO_EXT = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg'])

export type SlideshowEncodeRunner = (
  command: string,
  args: string[],
  cwd: string,
  expectedMs: number,
  onPercent: (percent: number) => void,
) => Promise<{ ok: boolean; output: string }>

export interface SlideshowExportService {
  pickAudio(): Promise<Result<{ filePath: string; fileName: string; durationMs: number; script: string }>>
  pickAudios(): Promise<Result<{ tracks: Array<{ filePath: string; fileName: string; durationMs: number; script: string }> }>>
  pickImages(): Promise<Result<{ paths: string[]; names: string[] }>>
  pickImageFolder(): Promise<Result<{ paths: string[]; names: string[] }>>
  pickOutputFolder(): Promise<Result<{ dir: string; dirName: string }>>
  importScript(): Promise<Result<{ text: string; fileName: string }>>
  importScripts(): Promise<Result<{ files: Array<{ fileName: string; text: string }> }>>
  listRecentAudio(): Promise<Result<SlideshowRecentAudio[]>>
  probeDuration(input: unknown): Promise<Result<{ durationMs: number }>>
  previewClip(input: unknown): Promise<
    Result<{ filePath: string; base64: string; width: number; height: number; cueCount: number; durationMs: number }>
  >
  export(
    input: unknown,
    onProgress?: (progress: SlideshowExportProgress) => void,
  ): Promise<Result<SlideshowExportResult>>
}

export function createSlideshowExportService(options: {
  dataDir: string
  logger: Logger
  settings: SettingsService
  ffmpeg: FfmpegRunner
  askSavePath?: AskSavePath
  askOpenPath?: AskOpenPath
  askOpenPaths?: (input: {
    title: string
    filters: Array<{ name: string; extensions: string[] }>
  }) => Promise<string[]>
  askOpenDirectory?: (input: { title: string }) => Promise<string | null>
  runEncode?: SlideshowEncodeRunner
  now?: () => Date
}): SlideshowExportService {
  const workRoot = join(options.dataDir, 'slideshow-export')
  const now = options.now ?? (() => new Date())
  mkdirSync(workRoot, { recursive: true })

  const askOpenPath: AskOpenPath =
    options.askOpenPath ??
    (async (dialogOptions) => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showOpenDialog(parent ?? undefined, {
        title: dialogOptions.title,
        properties: ['openFile'],
        filters: dialogOptions.filters,
      })
      if (result.canceled || !result.filePaths[0]) return null
      return result.filePaths[0]
    })

  const askOpenPaths =
    options.askOpenPaths ??
    (async (dialogOptions: {
      title: string
      filters: Array<{ name: string; extensions: string[] }>
    }): Promise<string[]> => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showOpenDialog(parent ?? undefined, {
        title: dialogOptions.title,
        properties: ['openFile', 'multiSelections'],
        filters: dialogOptions.filters,
      })
      if (result.canceled) return []
      return result.filePaths
    })

  const askOpenDirectory =
    options.askOpenDirectory ??
    (async (dialogOptions: { title: string }): Promise<string | null> => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showOpenDialog(parent ?? undefined, {
        title: dialogOptions.title,
        properties: ['openDirectory'],
      })
      if (result.canceled || !result.filePaths[0]) return null
      return result.filePaths[0]
    })

  const askSavePath: AskSavePath =
    options.askSavePath ??
    (async (dialogOptions) => {
      const { BrowserWindow, dialog } = await import('electron')
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showSaveDialog(parent ?? undefined, {
        title: dialogOptions.title,
        defaultPath: dialogOptions.defaultPath,
        filters: dialogOptions.filters,
      })
      if (result.canceled || !result.filePath) return null
      return result.filePath
    })

  const encode = options.runEncode ?? runFfmpegProgress

  const tools = () => {
    const ffmpegPath = options.settings.get().ffmpegPath?.trim()
    const ffprobePath = options.settings.get().ffprobePath?.trim()
    if (!ffmpegPath) return null
    return { ffmpegPath, ffprobePath: ffprobePath || '' }
  }

  const probeDurationMs = async (filePath: string): Promise<number | null> => {
    const ext = extname(filePath).toLowerCase()
    if (ext === '.wav') {
      const fromWav = wavDurationMs(new Uint8Array(readFileSync(filePath)))
      if (fromWav && fromWav > 0) return fromWav
    }
    const found = tools()
    if (!found?.ffprobePath) return null
    const probed = await options.ffmpeg(
      found.ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', filePath],
      workRoot,
    )
    if (!probed.ok) return null
    return parseFfprobeDurationMs(probed.output)
  }

  const cuesForAudio = async (
    ffmpegPath: string,
    audioPath: string,
    script: string,
    durationMs: number,
    wrap: number,
  ) => {
    const text = script.trim()
    if (!text || durationMs <= 0) return []
    const parts = loadNarrationParts(options.dataDir, audioPath, durationMs)
    if (parts && chunksMatchScript(text, parts.map((part) => part.text))) {
      return karaokeCuesFromTimedParts(parts, wrap)
    }
    const sourceMs = (await probeDurationMs(audioPath)) ?? durationMs
    const log = await runSilenceDetect(ffmpegPath, audioPath)
    const spans = scaleSpeechSpans(
      speechSpansFromSilence(parseSilenceDetect(log, sourceMs), sourceMs),
      sourceMs,
      durationMs,
    )
    return karaokeCuesAligned(text, durationMs, spans, wrap)
  }

  const failure = (message: string, code: 'validation' | 'not_found' | 'unavailable' = 'validation'): Result<never> => ({
    ok: false,
    error: { code, message },
  })

  const collectImages = (paths: string[], sort = true): string[] => {
    const valid = paths.filter((path) => existsSync(path) && IMAGE_EXT.has(extname(path).toLowerCase()))
    return sort ? valid.sort(naturalFileSort) : valid
  }

  const imagesFromFolder = (dir: string): string[] => {
    if (!existsSync(dir)) return []
    return collectImages(readdirSync(dir).map((name) => join(dir, name)))
  }

  const scriptForAudio = (audioPath: string): string => {
    const jobs = loadVoiceJobs(options.dataDir)
    const hit = jobs.find((row) => row.filePath === audioPath || row.fileName === basename(audioPath))
    return hit?.script ?? ''
  }

  return {
    async pickAudio() {
      const picked = await askOpenPath({
        title: 'Chọn file audio lời kể',
        filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg'] }],
      })
      if (!picked) return failure('Đã hủy chọn audio.')
      if (!existsSync(picked)) return failure('File audio không tồn tại.')
      const durationMs = (await probeDurationMs(picked)) ?? 0
      return {
        ok: true,
        data: {
          filePath: picked,
          fileName: basename(picked),
          durationMs,
          script: scriptForAudio(picked),
        },
      }
    },

    async pickAudios() {
      const paths = await askOpenPaths({
        title: 'Chọn các file audio theo thứ tự tập (có thể chọn nhiều)',
        filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg'] }],
      })
      if (paths.length === 0) return failure('Đã hủy chọn audio.')
      const ordered = [...paths].sort(naturalFileSort)
      const tracks = []
      for (const filePath of ordered) {
        if (!existsSync(filePath)) continue
        tracks.push({
          filePath,
          fileName: basename(filePath),
          durationMs: (await probeDurationMs(filePath)) ?? 0,
          script: scriptForAudio(filePath),
        })
      }
      if (tracks.length === 0) return failure('Không có file audio hợp lệ.')
      return { ok: true, data: { tracks } }
    },

    async pickImages() {
      const paths = await askOpenPaths({
        title: 'Chọn ảnh minh họa (có thể chọn nhiều)',
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
      })
      if (paths.length === 0) return failure('Đã hủy chọn ảnh.')
      const valid = collectImages(paths)
      if (valid.length === 0) return failure('Không có file ảnh hợp lệ.')
      return { ok: true, data: { paths: valid, names: valid.map((path) => basename(path)) } }
    },

    async pickImageFolder() {
      const dir = await askOpenDirectory({ title: 'Chọn thư mục ảnh minh họa' })
      if (!dir) return failure('Đã hủy chọn thư mục ảnh.')
      const valid = imagesFromFolder(dir)
      if (valid.length === 0) return failure('Thư mục không có file ảnh hợp lệ.')
      return { ok: true, data: { paths: valid, names: valid.map((path) => basename(path)) } }
    },

    async pickOutputFolder() {
      const dir = await askOpenDirectory({ title: 'Chọn thư mục xuất video' })
      if (!dir) return failure('Đã hủy chọn thư mục xuất.')
      mkdirSync(dir, { recursive: true })
      return { ok: true, data: { dir, dirName: basename(dir) } }
    },

    async importScript() {
      const picked = await askOpenPath({
        title: 'Nhập kịch bản phụ đề TXT',
        filters: [{ name: 'Text', extensions: ['txt'] }],
      })
      if (!picked) return failure('Đã hủy nhập TXT.')
      if (!existsSync(picked)) return failure('File không tồn tại.')
      const decoded = decodeJapaneseTxt(readFileSync(picked))
      const text = decoded.text.replace(/^\uFEFF/, '').trim()
      if (!text) return failure('File TXT rỗng.')
      return { ok: true, data: { text, fileName: basename(picked) } }
    },

    async importScripts() {
      const paths = await askOpenPaths({
        title: 'Chọn các file TXT phụ đề theo thứ tự audio',
        filters: [{ name: 'Text', extensions: ['txt'] }],
      })
      if (paths.length === 0) return failure('Đã hủy nhập TXT.')
      const files: Array<{ fileName: string; text: string }> = []
      for (const filePath of [...paths].sort(naturalFileSort)) {
        if (!existsSync(filePath) || extname(filePath).toLowerCase() !== '.txt') continue
        const decoded = decodeJapaneseTxt(readFileSync(filePath))
        const text = decoded.text.replace(/^\uFEFF/, '').trim()
        if (!text) continue
        files.push({ fileName: basename(filePath), text })
      }
      if (files.length === 0) return failure('Không có file TXT hợp lệ.')
      return { ok: true, data: { files } }
    },

    async listRecentAudio() {
      return { ok: true, data: await listRecentVoiceAudio(options.dataDir, probeDurationMs) }
    },

    async probeDuration(source) {
      const path = typeof source === 'string' ? source : String((source as { filePath?: string })?.filePath ?? '')
      if (!path || !existsSync(path)) return failure('Không tìm thấy file audio.')
      const durationMs = await probeDurationMs(path)
      if (!durationMs) return failure('Không đọc được thời lượng audio. Kiểm tra FFprobe trong Cài đặt.', 'unavailable')
      return { ok: true, data: { durationMs } }
    },

    async previewClip(source) {
      const body = source && typeof source === 'object' ? (source as Record<string, unknown>) : {}
      const previewMs = 10_000
      const audioPaths = Array.isArray(body.audioPaths)
        ? body.audioPaths.filter((item): item is string => typeof item === 'string' && existsSync(item))
        : []
      const audioPath = typeof body.audioPath === 'string' && existsSync(body.audioPath) ? body.audioPath : ''
      const audio = audioPaths[0] || audioPath
      const imagePaths = Array.isArray(body.imagePaths)
        ? body.imagePaths.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : []
      const scripts = Array.isArray(body.scripts) ? body.scripts.map((item) => (typeof item === 'string' ? item : '')) : []
      const script =
        (typeof body.script === 'string' ? body.script : '') ||
        scripts.map((part) => part.trim()).filter(Boolean).join('\n')
      if (!script.trim()) return failure('Chưa có phụ đề để xem thử.')
      const fontSize = clampSlideshowFontSize(Number(body.fontSize))
      const aspect: SlideshowAspect = body.aspect === '9:16' || body.aspect === '1:1' ? body.aspect : '16:9'
      const size = slideshowFrameSize(aspect, '1080')
      const subStyle = parseSlideshowSubStyle(body.subStyle)
      const found = tools()
      if (!found) return failure('Chưa có đường dẫn FFmpeg trong Cài đặt.', 'unavailable')
      const jobDir = join(workRoot, 'preview10')
      mkdirSync(jobDir, { recursive: true })
      const wrap = subtitleWrapChars(size.width, size.height, fontSize)
      const cues = openingSubtitleCues(script, previewMs, wrap)
      if (cues.length === 0) return failure('Phụ đề rỗng, không tạo được xem thử.')
      const assName = 'preview.ass'
      writeFileSync(
        join(jobDir, assName),
        karaokeCuesToAss(cues, {
          fontSize,
          width: size.width,
          height: size.height,
          fontName: resolveJapaneseAssFont(),
          style: subStyle,
        }),
        'utf8',
      )
      const images = collectImages(imagePaths, false)
      const args = ['-y']
      if (images[0]) {
        args.push('-loop', '1', '-framerate', '30', '-t', '10', '-i', images[0])
      } else {
        args.push('-f', 'lavfi', '-i', `color=c=0x1c2430:s=${size.width}x${size.height}:r=30:d=10`)
      }
      if (audio) args.push('-t', '10', '-i', audio)
      else args.push('-f', 'lavfi', '-t', '10', '-i', 'anullsrc=r=44100:cl=stereo')
      const videoChain = images[0]
        ? `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height},setsar=1,fps=30,ass=${assName}${ffmpegFontsDirSuffix()}`
        : `fps=30,ass=${assName}${ffmpegFontsDirSuffix()}`
      args.push(
        '-filter_complex',
        `[0:v]${videoChain}[v]`,
        '-map',
        '[v]',
        '-map',
        '1:a:0',
        '-t',
        '10',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-shortest',
        '-movflags',
        '+faststart',
        'preview.mp4',
      )
      const encoded = await options.ffmpeg(found.ffmpegPath, args, jobDir)
      const filePath = join(jobDir, 'preview.mp4')
      if (!encoded.ok || !existsSync(filePath)) {
        return failure(encoded.output || 'Không tạo được xem thử 10 giây.', 'unavailable')
      }
      const bytes = readFileSync(filePath)
      if (bytes.byteLength > 12_000_000) {
        return failure('File xem thử quá lớn. Hãy thử lại với ít ảnh hơn.')
      }
      return {
        ok: true,
        data: {
          filePath,
          base64: bytes.toString('base64'),
          width: size.width,
          height: size.height,
          cueCount: cues.length,
          durationMs: previewMs,
        },
      }
    },

    async export(source, onProgress) {
      const report = (progress: SlideshowExportProgress) => {
        try {
          onProgress?.(progress)
        } catch {
          // renderer closed
        }
      }
      const body = source && typeof source === 'object' ? (source as Record<string, unknown>) : {}
      const audioPaths = Array.isArray(body.audioPaths)
        ? body.audioPaths.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : []
      const audioPath = typeof body.audioPath === 'string' ? body.audioPath.trim() : ''
      const orderedAudio = audioPaths.length > 0 ? audioPaths : audioPath ? [audioPath] : []
      const imagePaths = Array.isArray(body.imagePaths)
        ? body.imagePaths.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : []
      let script = typeof body.script === 'string' ? body.script : ''
      const scripts = Array.isArray(body.scripts)
        ? body.scripts.map((item) => (typeof item === 'string' ? item : ''))
        : []
      const subtitlesEnabled = body.subtitlesEnabled !== false
      const fontSize = clampSlideshowFontSize(Number(body.fontSize))
      const speed = clampSlideshowSpeed(Number(body.speed ?? 1))
      const resolution: SlideshowResolution = parseSlideshowResolution(body.resolution ?? body.quality)
      const aspect: SlideshowAspect =
        body.aspect === '9:16' || body.aspect === '1:1' ? body.aspect : '16:9'
      const outputDir = typeof body.outputDir === 'string' ? body.outputDir.trim() : ''
      const subStyle = parseSlideshowSubStyle(body.subStyle)
      if (orderedAudio.length === 0 || orderedAudio.some((path) => !existsSync(path))) {
        return failure('Chưa chọn file audio, hoặc một file trong danh sách không còn.')
      }
      if (imagePaths.length === 0) return failure('Chưa chọn ảnh.')
      const sortedImages = collectImages(imagePaths, false)
      if (sortedImages.length === 0) return failure('Không tìm thấy file ảnh.')
      const found = tools()
      if (!found) return failure('Chưa có đường dẫn FFmpeg trong Cài đặt.', 'unavailable')

      if (subtitlesEnabled && !script.trim()) {
        script = orderedAudio
          .map((path) => scriptForAudio(path))
          .filter((part) => part.trim().length > 0)
          .join('\n')
      }

      const size = slideshowFrameSize(aspect, resolution)
      const encodeOpts = SLIDESHOW_RESOLUTIONS[resolution]
      const stamp = now().toISOString().replaceAll(':', '').replaceAll('.', '').slice(0, 15)
      const jobDir = join(workRoot, `job_${stamp}`)
      mkdirSync(jobDir, { recursive: true })

      let playbackAudio = orderedAudio[0]!
      if (orderedAudio.length > 1) {
        report({
          stage: 'probe',
          current: 0,
          total: orderedAudio.length,
          percent: 2,
          detail: `Đang ghép ${orderedAudio.length} file audio theo thứ tự…`,
        })
        const listPath = join(jobDir, 'audio.txt')
        const list = orderedAudio
          .map((path) => `file '${path.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
          .join('\n')
        writeFileSync(listPath, list, 'utf8')
        playbackAudio = join(jobDir, 'episode.wav')
        const merged = await options.ffmpeg(
          found.ffmpegPath,
          ['-y', '-f', 'concat', '-safe', '0', '-i', 'audio.txt', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', 'episode.wav'],
          jobDir,
        )
        if (!merged.ok || !existsSync(playbackAudio)) {
          return failure(merged.output || 'Không ghép được các file audio.', 'unavailable')
        }
      }

      report({ stage: 'probe', current: 0, total: 1, percent: 4, detail: 'Đang đọc thời lượng audio…' })
      const durationMs = await probeDurationMs(playbackAudio)
      if (!durationMs) return failure('Không đọc được thời lượng audio.', 'unavailable')

      report({
        stage: 'slides',
        current: 0,
        total: sortedImages.length,
        percent: 5,
        detail: `Chia ${sortedImages.length} ảnh đều trên ${Math.round(durationMs / 1000)}s…`,
      })
      const slideNames: string[] = []
      for (let index = 0; index < sortedImages.length; index += 1) {
        const src = sortedImages[index]!
        const dest = `slide_${String(index + 1).padStart(4, '0')}.jpg`
        const scaled = await options.ffmpeg(
          found.ffmpegPath,
          [
            '-y',
            '-i',
            src,
            '-vf',
            `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height},setsar=1`,
            '-frames:v',
            '1',
            '-q:v',
            '2',
            dest,
          ],
          jobDir,
        )
        if (!scaled.ok) return failure(`Không xử lý được ảnh ${basename(src)}.`, 'unavailable')
        slideNames.push(dest)
        report({
          stage: 'slides',
          current: index + 1,
          total: sortedImages.length,
          percent: 5 + Math.round((20 * (index + 1)) / sortedImages.length),
          detail: `Ảnh ${index + 1}/${sortedImages.length}`,
        })
      }

      let cueCount = 0
      let assFile: string | undefined
      const segmentScripts = scripts.length === orderedAudio.length ? scripts : []
      const useSegments = segmentScripts.some((part) => part.trim().length > 0)
      if (subtitlesEnabled && (useSegments || script.trim())) {
        report({ stage: 'subs', current: 0, total: 1, percent: 28, detail: 'Đang canh phụ đề theo tiếng nói…' })
        const wrap = subtitleWrapChars(size.width, size.height, fontSize)
        const windows: Array<{ audioPath: string; script: string; durationMs: number; startMs: number }> = []
        if (useSegments) {
          const partDurations: number[] = []
          for (const path of orderedAudio) partDurations.push((await probeDurationMs(path)) ?? 0)
          const partSum = partDurations.reduce((sum, value) => sum + value, 0)
          const scaled = partDurations.map((value) =>
            partSum > 0 ? Math.max(1, Math.round((value * durationMs) / partSum)) : Math.round(durationMs / orderedAudio.length),
          )
          const drift = durationMs - scaled.reduce((sum, value) => sum + value, 0)
          scaled[scaled.length - 1] = Math.max(1, (scaled[scaled.length - 1] ?? 1) + drift)
          let startMs = 0
          orderedAudio.forEach((audioPath, index) => {
            const windowMs = scaled[index] ?? 1
            windows.push({
              audioPath,
              script: segmentScripts[index] ?? '',
              durationMs: windowMs,
              startMs,
            })
            startMs += windowMs
          })
        } else {
          windows.push({ audioPath: playbackAudio, script, durationMs, startMs: 0 })
        }
        const cues: KaraokeCue[] = []
        for (const window of windows) {
          const local = await cuesForAudio(found.ffmpegPath, window.audioPath, window.script, window.durationMs, wrap)
          for (const cue of local) {
            cues.push({
              ...cue,
              startMs: cue.startMs + window.startMs,
              endMs: cue.endMs + window.startMs,
            })
          }
        }
        if (!useSegments && cues.length === 0) {
          cues.push(...karaokeCuesFromScript(script, durationMs, wrap))
        }
        cueCount = cues.length
        writeFileSync(
          join(jobDir, 'karaoke.ass'),
          karaokeCuesToAss(cues, {
            fontSize,
            width: size.width,
            height: size.height,
            fontName: resolveJapaneseAssFont(),
            style: subStyle,
          }),
          'utf8',
        )
        assFile = 'karaoke.ass'
      }

      const xfadeMax =
        resolution === '4k' ? 12 : resolution === '2k' ? 24 : SLIDESHOW_XFADE_MAX
      const useXfade = slideNames.length > 1 && slideNames.length <= xfadeMax
      const fadeGuess = clampSlideshowFadeSec(evenDurationsMs(durationMs, slideNames.length).map((ms) => ms / 1000))
      const holds = useXfade
        ? slideshowHoldDurationsMs(durationMs, slideNames.length, fadeGuess)
        : evenDurationsMs(durationMs, slideNames.length)
      const fadeSec = useXfade ? clampSlideshowFadeSec(holds.map((ms) => ms / 1000)) : 0

      const defaultName = `Slideshow_${resolution}_${stamp}.mp4`
      let target: string
      if (outputDir) {
        try {
          mkdirSync(outputDir, { recursive: true })
        } catch {
          return failure('Không tạo được thư mục xuất video.')
        }
        if (!existsSync(outputDir)) return failure('Không tìm thấy thư mục xuất video.')
        target = uniqueMp4Path(outputDir, defaultName)
      } else {
        target =
          (await askSavePath({
            title: 'Lưu video MP4',
            defaultPath: defaultName,
            filters: [{ name: 'MP4', extensions: ['mp4'] }],
          })) ?? join(jobDir, defaultName)
      }

      const encodeOut = basename(target) === target || target.startsWith(jobDir) ? basename(target) : '_encode.mp4'
      const args = ['-y']

      if (useXfade) {
        for (let index = 0; index < slideNames.length; index += 1) {
          args.push(
            '-loop',
            '1',
            '-framerate',
            '30',
            '-t',
            ((holds[index] ?? 1) / 1000).toFixed(3),
            '-i',
            slideNames[index]!,
          )
        }
        args.push('-i', playbackAudio)
        const graph = buildXfadeFilterComplex({
          count: slideNames.length,
          holdsMs: holds,
          fadeSec,
          assFile,
          assFontsDir: process.env.ASF_FONT_DIR,
          speed,
        })
        args.push('-filter_complex', graph.filterComplex, '-map', graph.videoMap, '-map', graph.audioMap)
      } else {
        const listPath = join(jobDir, 'slides.txt')
        const listLines: string[] = []
        for (let index = 0; index < slideNames.length; index += 1) {
          const name = slideNames[index]!
          const seconds = ((holds[index] ?? 1) / 1000).toFixed(3)
          listLines.push(`file '${name.replaceAll("'", "\\'")}'`)
          listLines.push(`duration ${seconds}`)
        }
        listLines.push(`file '${slideNames[slideNames.length - 1]!.replaceAll("'", "\\'")}'`)
        writeFileSync(listPath, listLines.join('\n'), 'utf8')
        args.push('-f', 'concat', '-safe', '0', '-i', 'slides.txt', '-i', playbackAudio)
        const vf = ['fps=30', 'format=yuv420p']
        if (assFile) vf.push(`ass=${assFile}${ffmpegFontsDirSuffix()}`)
        if (Math.abs(speed - 1) < 0.001) {
          args.push('-vf', vf.join(','), '-map', '0:v:0', '-map', '1:a:0')
        } else {
          args.push(
            '-filter_complex',
            `[0:v]${vf.join(',')},setpts=PTS/${speed}[v];[1:a]${atempoFilter(speed)}[a]`,
            '-map',
            '[v]',
            '-map',
            '[a]',
          )
        }
      }

      args.push(
        '-c:v',
        'libx264',
        '-preset',
        encodeOpts.preset,
        '-crf',
        String(encodeOpts.crf),
        '-tune',
        'stillimage',
        '-pix_fmt',
        'yuv420p',
        '-r',
        '30',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '48000',
        '-shortest',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        encodeOut,
      )

      report({
        stage: 'encode',
        current: 0,
        total: 100,
        percent: 32,
        detail: `Đang xuất ${encodeOpts.label} MP4…`,
      })
      const expectedMs = Math.round(durationMs / speed)
      const encoded = await encode(found.ffmpegPath, args, jobDir, expectedMs, (percent) => {
        report({
          stage: 'encode',
          current: percent,
          total: 100,
          percent: 32 + Math.round(percent * 0.65),
          detail: `Đang xuất ${encodeOpts.label} MP4… ${percent}%`,
        })
      })
      if (!encoded.ok) return failure(encoded.output || 'FFmpeg không xuất được video.', 'unavailable')

      const produced = join(jobDir, encodeOut)
      if (!existsSync(produced)) return failure('Không thấy file video sau khi xuất.', 'unavailable')
      if (produced !== target) {
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(produced, target)
      }

      options.logger.info('slideshow', 'exported', {
        file: target,
        images: sortedImages.length,
        durationMs: expectedMs,
        aspect,
        resolution,
        speed,
        xfade: useXfade,
        cues: cueCount,
      })
      report({
        stage: 'done',
        current: 100,
        total: 100,
        percent: 100,
        detail: 'Đã xuất video.',
      })
      return {
        ok: true,
        data: {
          filePath: target,
          fileName: basename(target),
          durationMs: expectedMs,
          imageCount: sortedImages.length,
          cueCount,
          width: size.width,
          height: size.height,
        },
      }
    },
  }
}

const NARRATION_PART_PAUSE_MS = 40

function loadNarrationParts(
  dataDir: string,
  audioPath: string,
  targetMs: number,
): Array<{ text: string; startMs: number; endMs: number }> | null {
  const jobsDir = join(dataDir, 'japanese-voice', 'jobs')
  if (!existsSync(jobsDir)) return null
  let jobId = ''
  for (const name of readdirSync(jobsDir)) {
    if (!name.endsWith('.json')) continue
    try {
      const job = JSON.parse(readFileSync(join(jobsDir, name), 'utf8')) as JapaneseVoiceJob
      if (job?.filePath === audioPath || job?.fileName === basename(audioPath)) {
        jobId = job.id
        break
      }
    } catch {
      // skip
    }
  }
  if (!jobId) return null
  const queuePath = join(dataDir, 'japanese-voice', 'work', jobId, 'queue.json')
  if (!existsSync(queuePath)) return null
  let items: Array<{ text?: string; wav?: string; status?: string }> = []
  try {
    const parsed = JSON.parse(readFileSync(queuePath, 'utf8')) as { items?: typeof items }
    items = Array.isArray(parsed.items) ? parsed.items : []
  } catch {
    return null
  }
  const parts: Array<{ text: string; startMs: number; endMs: number }> = []
  let cursor = 0
  const spoken = items.filter((item) => item.status !== 'error' && item.text?.trim() && item.wav)
  if (spoken.length === 0) return null
  for (let index = 0; index < spoken.length; index += 1) {
    const item = spoken[index]!
    const wavPath = join(dataDir, 'japanese-voice', 'work', jobId, item.wav!)
    if (!existsSync(wavPath)) return null
    const pcm = readPcm16(new Uint8Array(readFileSync(wavPath)))
    if (!pcm) return null
    const trimmed = trimPcmSilence(pcm.samples, pcm.sampleRate)
    const ms = Math.max(1, Math.round((trimmed.length / pcm.sampleRate) * 1000))
    parts.push({ text: item.text!.trim(), startMs: cursor, endMs: cursor + ms })
    cursor += ms
    if (index < spoken.length - 1) cursor += NARRATION_PART_PAUSE_MS
  }
  if (cursor <= 0 || targetMs <= 0) return parts
  const scale = targetMs / cursor
  return parts.map((part) => ({
    text: part.text,
    startMs: Math.round(part.startMs * scale),
    endMs: Math.max(Math.round(part.startMs * scale) + 1, Math.round(part.endMs * scale)),
  }))
}

function runSilenceDetect(ffmpegPath: string, filePath: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(
      ffmpegPath,
      ['-hide_banner', '-nostats', '-i', filePath, '-af', 'silencedetect=noise=-32dB:d=0.28', '-f', 'null', '-'],
      { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve(stderr)
    }, 180000)
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-200000)
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(stderr)
    })
  })
}

function uniqueMp4Path(dir: string, fileName: string): string {
  const dest = join(dir, fileName)
  if (!existsSync(dest)) return dest
  const stem = fileName.replace(/\.mp4$/i, '')
  for (let index = 2; index < 1000; index += 1) {
    const next = join(dir, `${stem}_${index}.mp4`)
    if (!existsSync(next)) return next
  }
  return join(dir, `${stem}_${Date.now()}.mp4`)
}

function readVoiceScript(workRoot: string, jobId: string | null, filePath: string): string {
  const candidates = [
    jobId ? join(workRoot, jobId, 'script.txt') : '',
    filePath.replace(/\.[^.]+$/i, '') + '.txt',
  ]
  for (const scriptPath of candidates) {
    if (!scriptPath || !existsSync(scriptPath)) continue
    const script = readFileSync(scriptPath, 'utf8').replace(/^\uFEFF/, '').trim()
    if (script) return script
  }
  return ''
}

function loadVoiceJobs(dataDir: string): SlideshowRecentAudio[] {
  const jobsDir = join(dataDir, 'japanese-voice', 'jobs')
  const workRoot = join(dataDir, 'japanese-voice', 'work')
  if (!existsSync(jobsDir)) return []
  const rows: Array<SlideshowRecentAudio & { createdAt: string }> = []
  for (const name of readdirSync(jobsDir)) {
    if (!name.endsWith('.json')) continue
    try {
      const job = JSON.parse(readFileSync(join(jobsDir, name), 'utf8')) as JapaneseVoiceJob
      if (!job?.filePath || !existsSync(job.filePath)) continue
      const script = readVoiceScript(workRoot, job.id, job.filePath)
      rows.push({
        filePath: job.filePath,
        fileName: job.fileName || basename(job.filePath),
        durationMs: job.durationMs || 0,
        script,
        jobId: job.id,
        createdAt: job.createdAt || '',
      })
    } catch {
      // skip bad job json
    }
  }
  rows.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  return rows
}

async function listRecentVoiceAudio(
  dataDir: string,
  probeDurationMs: (filePath: string) => Promise<number | null>,
): Promise<SlideshowRecentAudio[]> {
  const jobs = loadVoiceJobs(dataDir)
  const seen = new Set(jobs.map((row) => row.filePath))
  const extra: SlideshowRecentAudio[] = []
  const outputDir = join(dataDir, 'japanese-voice', 'output')
  const workRoot = join(dataDir, 'japanese-voice', 'work')
  if (existsSync(outputDir)) {
    const files = readdirSync(outputDir)
      .filter((name) => AUDIO_EXT.has(extname(name).toLowerCase()))
      .map((name) => {
        const filePath = join(outputDir, name)
        return { filePath, fileName: name, mtime: statSync(filePath).mtimeMs }
      })
      .sort((left, right) => right.mtime - left.mtime)
    for (const file of files) {
      if (seen.has(file.filePath)) continue
      extra.push({
        filePath: file.filePath,
        fileName: file.fileName,
        durationMs: (await probeDurationMs(file.filePath)) ?? 0,
        script: readVoiceScript(workRoot, null, file.filePath),
        jobId: null,
      })
    }
  }
  const merged = [...jobs, ...extra]
    .sort((left, right) => statSync(right.filePath).mtimeMs - statSync(left.filePath).mtimeMs)
    .slice(0, 12)
  for (const row of merged) {
    if (!row.durationMs) row.durationMs = (await probeDurationMs(row.filePath)) ?? 0
  }
  return merged
}

function runFfmpegProgress(
  command: string,
  args: string[],
  cwd: string,
  expectedMs: number,
  onPercent: (percent: number) => void,
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let settled = false
    const finish = (result: { ok: boolean; output: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, output: output || 'Hết thời gian chờ FFmpeg.' })
    }, 3 * 60 * 60 * 1000)
    const onChunk = (chunk: Buffer) => {
      const text = chunk.toString()
      output = `${output}${text}`.slice(-4000)
      const match = /out_time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text) ?? /out_time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(output)
      if (match && expectedMs > 0) {
        const hours = Number(match[1])
        const minutes = Number(match[2])
        const seconds = Number(match[3])
        const ms = Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000)
        onPercent(Math.max(0, Math.min(99, Math.round((ms / expectedMs) * 100))))
      }
    }
    child.stdout.on('data', onChunk)
    child.stderr.on('data', onChunk)
    child.on('error', (error) => finish({ ok: false, output: error.message }))
    child.on('close', (code) => finish({ ok: code === 0, output }))
  })
}
