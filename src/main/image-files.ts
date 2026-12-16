import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface ImageDownloader {
  save(input: {
    targetPath: string
    bytes?: Uint8Array
    url?: string
    timeoutMs: number
    maxBytes: number
  }): Promise<{ ok: true; size: number } | { ok: false; message: string }>
}

export function validateImageBytes(bytes: Uint8Array, minBytes: number): boolean {
  if (bytes.byteLength < minBytes) return false
  const png =
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const webp =
    bytes.byteLength > 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  return png || jpeg || webp
}

export function createImageDownloader(): ImageDownloader {
  return {
    async save(input) {
      try {
        const bytes = input.bytes ? Buffer.from(input.bytes) : await downloadUrl(input.url, input.timeoutMs, input.maxBytes)
        if (!bytes) return { ok: false, message: 'Không có dữ liệu ảnh để ghi.' }
        if (bytes.byteLength > input.maxBytes) return { ok: false, message: 'Ảnh vượt quá kích thước cho phép.' }
        mkdirSync(dirname(input.targetPath), { recursive: true })
        writeFileSync(input.targetPath, bytes)
        return { ok: true, size: bytes.byteLength }
      } catch (error) {
        rmSync(input.targetPath, { force: true })
        const message = error instanceof Error ? error.message : 'download failed'
        return { ok: false, message }
      }
    },
  }
}

async function downloadUrl(url: string | undefined, timeoutMs: number, maxBytes: number): Promise<Buffer | null> {
  if (!url) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('URL ảnh không hợp lệ.')
  }
  if (parsed.protocol !== 'https:') throw new Error('Chỉ tải ảnh qua https.')
  const response = await fetch(parsed, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`Tải ảnh thất bại (${response.status}).`)
  const length = Number(response.headers.get('content-length') ?? '0')
  if (length > maxBytes) throw new Error('Ảnh vượt quá kích thước cho phép.')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength > maxBytes) throw new Error('Ảnh vượt quá kích thước cho phép.')
  return bytes
}

export function readImage(targetPath: string): Uint8Array {
  return readFileSync(targetPath)
}

export function removeImage(targetPath: string): void {
  rmSync(targetPath, { force: true })
}
