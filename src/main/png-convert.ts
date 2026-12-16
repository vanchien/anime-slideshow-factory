import { BrowserWindow } from 'electron'
import { isPng } from '../shared/scene-files'

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.byteLength > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

export function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength > 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

function mimeOf(bytes: Uint8Array): string | null {
  if (isPng(bytes)) return 'image/png'
  if (isJpeg(bytes)) return 'image/jpeg'
  if (isWebp(bytes)) return 'image/webp'
  return null
}

/** Decode JPEG/WebP (or already-PNG) into PNG bytes via Chromium. */
export async function ensurePngBytes(
  bytes: Uint8Array,
  contents?: Electron.WebContents | null,
): Promise<Buffer | null> {
  const raw = Buffer.from(bytes)
  if (isPng(raw)) return raw
  const mime = mimeOf(raw)
  if (!mime) return null

  const decode = async (target: Electron.WebContents): Promise<Buffer | null> => {
    if (target.isDestroyed()) return null
    const encoded = raw.toString('base64')
    const out = (await target.executeJavaScript(
      `(async () => {
        const mime = ${JSON.stringify(mime)}
        const encoded = ${JSON.stringify(encoded)}
        const binary = atob(encoded)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        const blob = new Blob([bytes], { type: mime })
        const bmp = await createImageBitmap(blob)
        const canvas = document.createElement('canvas')
        canvas.width = bmp.width
        canvas.height = bmp.height
        const ctx = canvas.getContext('2d')
        if (!ctx || canvas.width < 1 || canvas.height < 1) return null
        ctx.drawImage(bmp, 0, 0)
        bmp.close()
        return canvas.toDataURL('image/png').split(',')[1] || null
      })()`,
      true,
    )) as string | null
    return out ? Buffer.from(out, 'base64') : null
  }

  if (contents && !contents.isDestroyed()) {
    try {
      const viaPage = await decode(contents)
      if (viaPage && isPng(viaPage)) return viaPage
    } catch {
      // fall through to offscreen window
    }
  }

  let win: BrowserWindow | null = null
  try {
    win = new BrowserWindow({
      show: false,
      width: 64,
      height: 64,
      webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    await win.loadURL('data:text/html,<!doctype html><title>png-convert</title>')
    const viaWin = await decode(win.webContents)
    if (viaWin && isPng(viaWin)) return viaWin
  } catch {
    return null
  } finally {
    try {
      win?.destroy()
    } catch {
      // ignore
    }
  }
  return null
}
