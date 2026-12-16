/**
 * Live E2E against a running GPT-SoVITS api_v2 on :9880.
 * Run: LIVE_GPT_SOVITS=1 npx vitest run tests/japanese-voice-e2e.live.test.ts
 */
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppContext, type AppContext } from '../src/main/context'
import { createGptSovitsClient } from '../src/main/gpt-sovits-client'
import { createMemorySecretStore } from '../src/main/secrets'
import {
  chunksMatchScript,
  expectedSpeechSecondsForChunk,
  prepareJapaneseNarration,
} from '../src/shared/japanese-voice-tts'

const live = process.env.LIVE_GPT_SOVITS === '1'
const samplePath =
  process.env.JP_VOICE_SAMPLE?.trim() ||
  join(process.env.USERPROFILE || '', 'Downloads', 'voice_preview_sekishusai - cheerful, clear and natural.mp3')
const ffmpegBin =
  process.env.FFMPEG_PATH?.trim() ||
  (existsSync(
    'C:\\Users\\Hello\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe',
  )
    ? 'C:\\Users\\Hello\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin\\ffmpeg.exe'
    : 'ffmpeg')

const SOURCE_TRANSCRIPT =
  'この世界では、生まれ持った才能よりも、召喚神石が下す判定のほうが重く扱われていた。剣を握る者は剣の腕で評価される。魔術師は魔力の量で評価される。だが召喚士だけは違う。十八歳の儀式で神石に触れ、その石が示したランクによって、一生の価値を決められるのだ。'

const open: AppContext[] = []

afterEach(() => {
  while (open.length > 0) open.pop()?.dispose()
})

async function runFfmpeg(command: string, args: string[], cwd: string): Promise<{ ok: boolean; output: string }> {
  return await new Promise((resolve) => {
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

describe.runIf(live)('japanese voice live E2E', () => {
  it(
    'clones sekishusai, previews, generates, and reloads the same Master Voice',
    async () => {
      expect(existsSync(samplePath), `missing sample: ${samplePath}`).toBe(true)
      const health = await createGptSovitsClient().health('http://127.0.0.1:9880')
      expect(health.ok, 'start_voice.bat must be running on :9880').toBe(true)

      const dir = mkdtempSync(join(tmpdir(), 'asf-jtts-live-'))
      // Persist into the real app data dir as well so the UI reuses this lock.
      const appMasterRoot = join(
        process.env.APPDATA || '',
        'Anime Slideshow Factory',
        'japanese-voice',
      )

      const ctx = await createAppContext({
        databasePath: join(dir, 'asf.sqlite'),
        logFilePath: join(dir, 'logs', 'app.log'),
        dataDir: dir,
        secretStore: createMemorySecretStore(),
        probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
        locateTool: async () => null,
        detectTools: false,
        autoStartJobs: false,
        askOpenPath: async () => samplePath,
        ffmpeg: runFfmpeg,
      })
      open.push(ctx)
      ctx.settings.update({ ffmpegPath: ffmpegBin, gptSovitsUrl: 'http://127.0.0.1:9880' })

      const cloned = await ctx.japaneseVoice.clone({
        filePath: samplePath,
        fileName: 'voice_preview_sekishusai - cheerful, clear and natural.mp3',
        transcript: SOURCE_TRANSCRIPT,
        name: 'Sekishusai narrate',
      })
      expect(cloned.ok, cloned.ok ? '' : cloned.error.message).toBe(true)
      if (!cloned.ok) return
      expect(cloned.data.master.status).toBe('ready')
      expect(cloned.data.cloneMeta.durationSec).toBeGreaterThanOrEqual(3)
      expect(cloned.data.cloneMeta.durationSec).toBeLessThanOrEqual(10)
      expect(cloned.data.cloneMeta.promptAligned).toBe(true)
      expect(cloned.data.cloneMeta.voiceNumber).toBeGreaterThanOrEqual(1)
      expect(cloned.data.voices.length).toBeGreaterThanOrEqual(1)
      expect(cloned.data.cloneMeta.previewOk, cloned.data.cloneMeta.previewError ?? 'preview failed').toBe(true)
      expect(cloned.data.cloneMeta.previewBase64).toBeTruthy()
      expect(Array.from(cloned.data.master.refText).length).toBeLessThan(Array.from(SOURCE_TRANSCRIPT).length)
      const lockedRef = cloned.data.master.refAudioPath!
      expect(existsSync(lockedRef)).toBe(true)
      expect(existsSync(join(dir, 'japanese-voice', 'master', 'lock.json'))).toBe(true)

      const preview = await ctx.japaneseVoice.preview({ mode: 'original', speed: 1 })
      expect(preview.ok, preview.ok ? '' : preview.error.message).toBe(true)

      const generated = await ctx.japaneseVoice.generate({
        text: '雨が静かに降る。葵は傘を差し、駅へ向かう。',
        mode: 'original',
        speed: 1,
        format: 'wav',
      })
      expect(generated.ok, generated.ok ? '' : generated.error.message).toBe(true)
      if (!generated.ok) return
      expect(existsSync(generated.data.filePath)).toBe(true)
      expect(generated.data.durationMs).toBeGreaterThan(500)
      expect(generated.data.chunkCount).toBeGreaterThanOrEqual(1)
      expect(generated.data.coverageOk).toBe(true)
      expect(generated.data.overlapOk).toBe(true)

      // Simulate app restart — Master Voice must reload from disk unchanged.
      ctx.dispose()
      open.pop()
      const ctx2 = await createAppContext({
        databasePath: join(dir, 'asf.sqlite'),
        logFilePath: join(dir, 'logs', 'app.log'),
        dataDir: dir,
        secretStore: createMemorySecretStore(),
        probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
        locateTool: async () => null,
        detectTools: false,
        autoStartJobs: false,
        ffmpeg: runFfmpeg,
      })
      open.push(ctx2)
      ctx2.settings.update({ ffmpegPath: ffmpegBin, gptSovitsUrl: 'http://127.0.0.1:9880' })
      const status = await ctx2.japaneseVoice.status()
      expect(status.ok && status.data.master.status).toBe('ready')
      expect(status.ok && status.data.master.refAudioPath).toBe(lockedRef)
      expect(status.ok && status.data.master.refText).toBe(cloned.data.master.refText)

      const again = await ctx2.japaneseVoice.generate({
        text: '夜の街に明かりがともる。',
        mode: 'anime',
        speed: 1,
        format: 'wav',
      })
      expect(again.ok, again.ok ? '' : again.error.message).toBe(true)

      // Mirror lock into real app userData so the Electron UI can reuse this voice.
      if (process.env.APPDATA) {
        const { mkdirSync, copyFileSync, rmSync } = await import('node:fs')
        const masterDir = join(appMasterRoot, 'master')
        mkdirSync(masterDir, { recursive: true })
        for (const name of ['ref.wav', 'ref.txt', 'master.json', 'preview.wav', 'ref_locked.wav', 'ref_locked.txt', 'lock.json']) {
          const from = join(dir, 'japanese-voice', 'master', name)
          if (!existsSync(from)) continue
          const to = join(masterDir, name)
          if (existsSync(to)) rmSync(to, { force: true })
          copyFileSync(from, to)
        }
        // Rewrite absolute paths to the Roaming lock location.
        const masterFile = join(masterDir, 'master.json')
        if (existsSync(masterFile)) {
          const parsed = JSON.parse(readFileSync(masterFile, 'utf8')) as Record<string, unknown>
          parsed.refAudioPath = join(masterDir, 'ref.wav')
          if (parsed.previewPath) parsed.previewPath = join(masterDir, 'preview.wav')
          writeFileSync(masterFile, JSON.stringify(parsed, null, 2), 'utf8')
        }
        const lockFile = join(masterDir, 'lock.json')
        if (existsSync(lockFile)) {
          const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as Record<string, unknown>
          lock.refAudioPath = join(masterDir, 'ref.wav')
          writeFileSync(lockFile, JSON.stringify(lock, null, 2), 'utf8')
        }
        writeFileSync(
          join(dir, 'e2e-report.json'),
          JSON.stringify(
            {
              ok: true,
              appMasterDir: masterDir,
              durationSec: cloned.data.cloneMeta.durationSec,
              prompt: cloned.data.master.refText,
              previewOk: cloned.data.cloneMeta.previewOk,
              generateFile: generated.data.filePath,
              generateDurationMs: generated.data.durationMs,
            },
            null,
            2,
          ),
          'utf8',
        )
      }
    },
    600_000,
  )
})

const STORY_SCRIPT =
  '風の音が止まった。彼は静かに「もう二度と戻らない」と誓った。黒い羽根がひとつ落ちる。朝が来た。'

describe.runIf(live)('japanese voice live story integrity', () => {
  it(
    'generates quoted narration without mid-sentence cuts, overlap, or looping',
    async () => {
      const appRoot = join(process.env.APPDATA || '', 'Anime Slideshow Factory', 'japanese-voice')
      const voiceId = 'voice_011'
      const voiceDir = join(appRoot, 'library', voiceId)
      expect(existsSync(join(voiceDir, 'ref.wav')), `missing ${voiceDir}`).toBe(true)
      const health = await createGptSovitsClient().health('http://127.0.0.1:9880')
      expect(health.ok, 'GPT-SoVITS must be running on :9880').toBe(true)

      const dir = mkdtempSync(join(tmpdir(), 'asf-jtts-live-story-'))
      mkdirSync(join(dir, 'japanese-voice', 'library'), { recursive: true })
      if (existsSync(join(appRoot, 'master'))) {
        cpSync(join(appRoot, 'master'), join(dir, 'japanese-voice', 'master'), { recursive: true })
      }
      cpSync(voiceDir, join(dir, 'japanese-voice', 'library', voiceId), { recursive: true })
      writeFileSync(
        join(dir, 'japanese-voice', 'library', 'index.json'),
        JSON.stringify({ nextNumber: 12, selectedId: voiceId, voices: [] }, null, 2),
        'utf8',
      )
      const masterFile = join(dir, 'japanese-voice', 'master', 'master.json')
      if (existsSync(masterFile)) {
        const master = JSON.parse(readFileSync(masterFile, 'utf8')) as Record<string, unknown>
        master.refAudioPath = join(dir, 'japanese-voice', 'master', 'ref.wav')
        master.selectedVoiceId = voiceId
        if (master.previewPath) master.previewPath = join(dir, 'japanese-voice', 'master', 'preview.wav')
        writeFileSync(masterFile, JSON.stringify(master, null, 2), 'utf8')
      }

      const ctx = await createAppContext({
        databasePath: join(dir, 'asf.sqlite'),
        logFilePath: join(dir, 'logs', 'app.log'),
        dataDir: dir,
        secretStore: createMemorySecretStore(),
        probe: { run: async () => ({ ok: true, output: 'ok' }), httpGet: async () => ({ ok: true, output: 'ok' }) },
        locateTool: async () => null,
        detectTools: false,
        autoStartJobs: false,
        ffmpeg: runFfmpeg,
      })
      open.push(ctx)
      ctx.settings.update({ ffmpegPath: ffmpegBin, gptSovitsUrl: 'http://127.0.0.1:9880' })

      const plan = prepareJapaneseNarration(STORY_SCRIPT)
      expect(plan.ok).toBe(true)
      expect(plan.chunks.some((chunk) => chunk === 'と誓った。')).toBe(false)

      const generated = await ctx.japaneseVoice.generate({
        text: STORY_SCRIPT,
        mode: 'original',
        speed: 1,
        format: 'wav',
      })
      expect(generated.ok, generated.ok ? '' : generated.error.message).toBe(true)
      if (!generated.ok) return
      expect(generated.data.coverageOk).toBe(true)
      expect(generated.data.overlapOk).toBe(true)
      const expectedMs = Math.round(
        plan.chunks.reduce((sum, chunk) => sum + expectedSpeechSecondsForChunk(chunk), 0) * 1000,
      )
      expect(generated.data.durationMs).toBeGreaterThan(expectedMs * 0.35)
      expect(generated.data.durationMs).toBeLessThan(expectedMs * 1.45)

      const work = join(dir, 'japanese-voice', 'work', generated.data.id)
      const partTexts = readdirSync(work)
        .filter((name) => /^part_\d+\.txt$/.test(name))
        .sort()
        .map((name) => readFileSync(join(work, name), 'utf8'))
      expect(chunksMatchScript(plan.normalized, partTexts)).toBe(true)
      expect(partTexts.join('')).toContain('「もう二度と戻らない」と誓った。')
      expect(partTexts.some((part) => part.trim() === 'と誓った。')).toBe(false)
    },
    180_000,
  )
})
