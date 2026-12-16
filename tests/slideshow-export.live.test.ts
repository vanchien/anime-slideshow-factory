import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSlideshowExportService } from '../src/main/slideshow-export'
import type { Logger } from '../src/main/logger'
import type { SettingsService } from '../src/main/settings'
import { karaokeCoversScript, karaokeCuesFromScript } from '../src/shared/slideshow-export'

const ffmpegBin =
  process.env.FFMPEG_PATH?.trim() ||
  (existsSync(
    'C:\\Users\\Hello\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe',
  )
    ? 'C:\\Users\\Hello\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe'
    : 'ffmpeg')
const ffprobeBin = ffmpegBin.replace(/ffmpeg\.exe$/i, 'ffprobe.exe')
const live = existsSync(ffmpegBin)

const silentLogger: Logger = {
  info() {},
  warn() {},
  error() {},
  list: () => [],
}

function runFfmpeg(command: string, args: string[], cwd: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, windowsHide: true })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      output += String(chunk)
    })
    child.on('error', (error) => resolve({ ok: false, output: error.message }))
    child.on('close', (code) => resolve({ ok: code === 0, output }))
  })
}

describe.runIf(live)('slideshow export live FFmpeg', () => {
  it(
    'loads the latest TTS script and encodes a 1080p xfade clip with full karaoke',
    async () => {
      const appData = join(process.env.APPDATA || '', 'Anime Slideshow Factory')
      const listService = createSlideshowExportService({
        dataDir: appData,
        logger: silentLogger,
        settings: { get: () => ({ ffmpegPath: ffmpegBin, ffprobePath: ffprobeBin }) } as SettingsService,
        ffmpeg: runFfmpeg,
      })
      const recent = await listService.listRecentAudio()
      expect(recent.ok).toBe(true)
      if (!recent.ok) return
      const latest = recent.data.find(
        (item) => /Japanese_TTS_/i.test(item.fileName) && (item.script?.trim().length ?? 0) > 20,
      )
      expect(latest?.fileName).toMatch(/Japanese_TTS_/i)
      expect(latest?.script?.length ?? 0).toBeGreaterThan(20)

      const dir = mkdtempSync(join(tmpdir(), 'asf-slideshow-live-'))
      const clip = join(dir, 'clip.wav')
      const trimmed = await runFfmpeg(ffmpegBin, ['-y', '-i', latest!.filePath, '-t', '6', '-c:a', 'pcm_s16le', clip], dir)
      expect(trimmed.ok, trimmed.output.slice(-400)).toBe(true)

      const imageRoot = join(appData, 'library')
      const images: string[] = []
      const walk = (folder: string) => {
        if (images.length >= 3 || !existsSync(folder)) return
        for (const name of readdirSync(folder)) {
          const path = join(folder, name)
          if (name === 'image.png' && images.length < 3) images.push(path)
          else if (!name.includes('.')) walk(path)
          if (images.length >= 3) return
        }
      }
      walk(imageRoot)
      expect(images.length).toBeGreaterThanOrEqual(2)

      const script = latest!.script.replace(/\s+/g, ' ').trim()
      expect(script.length).toBeGreaterThan(20)
      const cues = karaokeCuesFromScript(script, 6000)
      expect(karaokeCoversScript(script, cues)).toBe(true)

      const out = join(dir, 'live.mp4')
      const service = createSlideshowExportService({
        dataDir: dir,
        logger: silentLogger,
        settings: { get: () => ({ ffmpegPath: ffmpegBin, ffprobePath: ffprobeBin }) } as SettingsService,
        ffmpeg: runFfmpeg,
        askSavePath: async () => out,
      })
      const exported = await service.export({
        audioPath: clip,
        imagePaths: images.slice(0, 3),
        script,
        subtitlesEnabled: true,
        fontSize: 88,
        speed: 1,
        resolution: '1080',
        aspect: '16:9',
      })
      expect(exported.ok, exported.ok ? '' : exported.error.message).toBe(true)
      if (!exported.ok) return
      expect(exported.data.width).toBe(1920)
      expect(exported.data.height).toBe(1080)
      expect(exported.data.cueCount).toBeGreaterThan(0)
      expect(existsSync(out)).toBe(true)

      const probed = await runFfmpeg(
        ffprobeBin,
        ['-v', 'error', '-show_entries', 'stream=width,height,codec_name', '-show_entries', 'format=duration', '-of', 'json', out],
        dir,
      )
      expect(probed.ok, probed.output.slice(-400)).toBe(true)
      expect(probed.output).toContain('"width": 1920')
      expect(probed.output).toContain('"height": 1080')
      expect(probed.output).toContain('h264')

      const jobName = readdirSync(join(dir, 'slideshow-export')).find((name) => name.startsWith('job_'))
      const ass = readFileSync(join(dir, 'slideshow-export', jobName!, 'karaoke.ass'), 'utf8')
      expect(ass).not.toContain('\\k')
      expect(ass).toContain('\\3c&H111111&')
      expect(ass).toContain('\\bord8')
      expect(ass).not.toContain('Style: Box')
      writeFileSync(join(dir, 'ok.txt'), 'ok', 'utf8')
      mkdirSync(join(dir, 'keep'), { recursive: true })
    },
    90_000,
  )
})
