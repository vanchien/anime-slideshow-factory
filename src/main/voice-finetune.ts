import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Result } from '../shared/types'
import { parseFinetuneLine, type FinetuneLine } from '../shared/voice-train'

type FinetuneResult = Extract<FinetuneLine, { type: 'result'; ok: true }>

const TRAIN_PACKAGES = ['pandas', 'tensorboard']
const DISCRIMINATOR_URL = 'https://huggingface.co/lj1995/GPT-SoVITS/resolve/main/v2Pro/s2Dv2ProPlus.pth'

function fail(message: string): Result<never> {
  return { ok: false, error: { code: 'unavailable', message } }
}

/** The engine venv is installed for inference only; training also needs pandas + tensorboard. */
export async function ensureTrainingPackages(python: string, onDetail: (detail: string) => void): Promise<Result<true>> {
  const probe = spawnSync(python, ['-c', `import ${TRAIN_PACKAGES.join(', ')}`], { windowsHide: true })
  if (probe.status === 0) return { ok: true, data: true }
  onDetail('Cài thư viện huấn luyện (pandas, tensorboard) — chỉ lần đầu…')
  const installed = await new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', ...TRAIN_PACKAGES], {
      windowsHide: true,
    })
    let output = ''
    child.stdout.on('data', (chunk) => (output += String(chunk)))
    child.stderr.on('data', (chunk) => (output += String(chunk)))
    child.on('error', (error) => resolve({ code: -1, output: error.message }))
    child.on('close', (code) => resolve({ code, output }))
  })
  if (installed.code !== 0) {
    return fail(`Không cài được thư viện huấn luyện: ${installed.output.trim().slice(-400)}`)
  }
  return { ok: true, data: true }
}

/** SoVITS training starts from the pretrained discriminator; it is not part of the inference install. */
export async function ensureDiscriminator(repoDir: string, onDetail: (detail: string) => void): Promise<Result<true>> {
  const target = join(repoDir, 'GPT_SoVITS', 'pretrained_models', 'v2Pro', 's2Dv2ProPlus.pth')
  if (existsSync(target)) return { ok: true, data: true }
  onDetail('Tải model phụ để huấn luyện (s2Dv2ProPlus, ~120 MB) — chỉ lần đầu…')
  mkdirSync(dirname(target), { recursive: true })
  const part = `${target}.part`
  try {
    const response = await fetch(DISCRIMINATOR_URL)
    if (!response.ok || !response.body) return fail(`Tải s2Dv2ProPlus thất bại (HTTP ${response.status}).`)
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(part))
    renameSync(part, target)
    return { ok: true, data: true }
  } catch (error) {
    rmSync(part, { force: true })
    return fail(`Tải s2Dv2ProPlus thất bại: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Runs finetune_voice.py, forwarding its progress lines; resolves with the trained weight paths. */
export function runFinetuneScript(input: {
  python: string
  scriptPath: string
  configPath: string
  env: NodeJS.ProcessEnv
  onProgress: (line: Extract<FinetuneLine, { type: 'progress' }>) => void
  timeoutMs?: number
}): Promise<Result<FinetuneResult>> {
  return new Promise((resolve) => {
    const child = spawn(input.python, ['-u', input.scriptPath, input.configPath], {
      cwd: dirname(input.scriptPath),
      env: input.env,
      windowsHide: true,
    })
    let buffer = ''
    let stderr = ''
    let result: FinetuneLine | null = null
    const timer = setTimeout(() => {
      child.kill()
      resolve(fail('Huấn luyện quá lâu (quá giờ cho phép) — đã dừng.'))
    }, input.timeoutMs ?? 90 * 60_000)
    const handleLine = (line: string) => {
      const parsed = parseFinetuneLine(line)
      if (!parsed) return
      if (parsed.type === 'progress') input.onProgress(parsed)
      else result = parsed
    }
    child.stdout.on('data', (chunk) => {
      buffer += Buffer.from(chunk).toString('utf8')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    })
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + Buffer.from(chunk).toString('utf8')).slice(-4000)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve(fail(error.message))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (buffer) handleLine(buffer)
      const final = result as FinetuneLine | null
      if (final && final.type === 'result') {
        resolve(final.ok ? { ok: true, data: final } : fail(final.message))
        return
      }
      resolve(fail(stderr.trim().slice(-600) || `Huấn luyện dừng bất thường (mã ${code}).`))
    })
  })
}
