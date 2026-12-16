import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Thư mục runtime đi kèm bản tải về: ffmpeg, Python, GPT-SoVITS, VOICEVOX, font. */
export function bundledRuntimeRoot(): string | null {
  const candidates = [
    process.env.ASF_RUNTIME?.trim() || '',
    join(dirname(process.execPath), 'runtime'),
    join(process.cwd(), 'runtime'),
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}

export function bundledTool(name: string): string | null {
  const root = bundledRuntimeRoot()
  if (!root) return null
  const file = name === 'python' ? join(root, 'python', 'python.exe') : join(root, 'ffmpeg', `${name}.exe`)
  return existsSync(file) ? file : null
}

export function bundledGptSovitsRepo(): string | null {
  const root = bundledRuntimeRoot()
  if (!root) return null
  const repo = join(root, 'gpt-sovits', 'repo')
  return existsSync(join(repo, 'api_v2.py')) ? repo : null
}

export function bundledGptSovitsPython(): string | null {
  const root = bundledRuntimeRoot()
  if (!root) return null
  const python = join(root, 'python', 'python.exe')
  return existsSync(python) ? python : null
}

export function bundledVoicevoxDir(): string | null {
  const root = bundledRuntimeRoot()
  if (!root) return null
  const dir = join(root, 'voicevox')
  return existsSync(dir) ? dir : null
}

export function bundledFontDir(): string | null {
  const root = bundledRuntimeRoot()
  if (!root) return null
  const dir = join(root, 'fonts')
  return existsSync(dir) ? dir : null
}

export function activateBundledRuntime(): void {
  const root = bundledRuntimeRoot()
  if (!root) return
  process.env.ASF_RUNTIME = root
  const fonts = bundledFontDir()
  if (fonts) process.env.ASF_FONT_DIR = fonts
}
