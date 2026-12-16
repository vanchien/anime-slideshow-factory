import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { spawn } from 'node:child_process'

const execFileAsync = promisify(execFile)

export interface CommandResult {
  ok: boolean
  output: string
}

export interface EnvironmentProbe {
  run(command: string, args: string[]): Promise<CommandResult>
  httpGet(url: string, timeoutMs: number): Promise<CommandResult>
}

export async function locateWindowsTool(name: string): Promise<string | null> {
  if (!/^[a-z0-9._-]+$/i.test(name)) return null
  try {
    const { stdout } = await execFileAsync('where.exe', [name], {
      windowsHide: true,
      timeout: 5000,
    })
    const line = stdout
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find(Boolean)
    if (!line || line.length > 260 || /[\r\n\0]/.test(line)) return null
    return line
  } catch {
    return null
  }
}

function clip(value: string): string {
  const line = value.trim().split(/\r?\n/).find(Boolean) ?? ''
  return line.slice(0, 400)
}

export function createNodeProbe(): EnvironmentProbe {
  return {
    run(command, args) {
      return new Promise((resolve) => {
        let output = ''
        let settled = false
        const finish = (ok: boolean, text: string) => {
          if (settled) return
          settled = true
          resolve({ ok, output: clip(text) })
        }
        const child = spawn(command, args, { shell: false, windowsHide: true })
        const timer = setTimeout(() => {
          child.kill()
          finish(false, output || 'Hết thời gian chờ.')
        }, 8000)
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString()
        })
        child.stderr.on('data', (chunk: Buffer) => {
          output += chunk.toString()
        })
        child.on('error', (error) => {
          clearTimeout(timer)
          finish(false, error.message)
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          finish(code === 0, output)
        })
      })
    },
    async httpGet(url, timeoutMs) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
        const text = await response.text()
        return { ok: response.ok, output: clip(text) || `HTTP ${response.status}` }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Không kết nối được.'
        const friendly = /fetch failed|ECONNREFUSED|ENOTFOUND|timed out/i.test(message)
          ? 'Không kết nối được.'
          : message
        return { ok: false, output: clip(friendly) }
      }
    },
  }
}
