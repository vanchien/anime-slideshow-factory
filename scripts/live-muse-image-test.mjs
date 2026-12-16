/**
 * Live Muse: create 1 image in the app Muse session and download bytes to disk.
 * Shares cookies via partition persist:asf-muse.
 *
 *   npx electron scripts/live-muse-image-test.mjs
 */
import { app, BrowserWindow, session } from 'electron'
import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PARTITION = 'persist:asf-muse'
const HOME = 'https://muse.ai/'
const APP_NAME = 'Anime Slideshow Factory'
// Share cookies/session with the real app (must run before ready).
const userData =
  process.env.ASF_USER_DATA && process.env.ASF_USER_DATA.match(/^[A-Za-z]:\\/)
    ? process.env.ASF_USER_DATA
    : join(app.getPath('appData'), APP_NAME)
app.setPath('userData', userData)

const outDir = join(tmpdir(), 'asf-muse-live-test')
mkdirSync(outDir, { recursive: true })
const outFile = join(outDir, `muse-test-${Date.now()}.png`)

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function alive(contents) {
  try {
    return Boolean(contents && !contents.isDestroyed())
  } catch {
    return false
  }
}

async function listCandidates(contents) {
  if (!alive(contents)) return []
  return contents.executeJavaScript(`(() => {
    const skip = /avatar|icon|emoji|logo|spinner|loading|profile|favicon/i
    return [...document.querySelectorAll('img')]
      .map((img) => {
        const src = img.currentSrc || img.src || ''
        const w = img.naturalWidth || img.width || 0
        const h = img.naturalHeight || img.height || 0
        return { src, area: w * h }
      })
      .filter((row) => row.src && row.area >= 200 * 200)
      .filter((row) => !skip.test(row.src))
      .filter((row) => row.src.startsWith('http') || row.src.startsWith('blob:') || row.src.startsWith('data:'))
      .sort((a, b) => b.area - a.area)
      .slice(0, 12)
  })()`)
}

async function bytesFromSrc(contents, src) {
  if (!src) return null
  if (src.startsWith('data:')) {
    const b64 = src.split(',')[1]
    return b64 ? Buffer.from(b64, 'base64') : null
  }
  try {
    const res = await session.fromPartition(PARTITION).fetch(src)
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.byteLength >= 24) return buf
    }
  } catch {}
  if (!alive(contents)) return null
  try {
    const encoded = await contents.executeJavaScript(`(async () => {
      const src = ${JSON.stringify(src)}
      const img = [...document.images].find((n) => (n.currentSrc || n.src) === src)
      if (img) {
        try {
          const canvas = document.createElement('canvas')
          canvas.width = img.naturalWidth || img.width
          canvas.height = img.naturalHeight || img.height
          const ctx = canvas.getContext('2d')
          if (ctx && canvas.width > 0 && canvas.height > 0) {
            ctx.drawImage(img, 0, 0)
            return canvas.toDataURL('image/png').split(',')[1] || null
          }
        } catch {}
      }
      try {
        const res = await fetch(src, { credentials: 'include' })
        if (!res.ok) return null
        const buf = new Uint8Array(await res.arrayBuffer())
        let binary = ''
        for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i])
        return btoa(binary)
      } catch { return null }
    })()`)
    return encoded ? Buffer.from(encoded, 'base64') : null
  } catch {
    return null
  }
}

async function submitPrompt(contents, prompt) {
  const compact = String(prompt).replace(/\s+/g, ' ').trim().slice(0, 500)
  const text = [
    'Create exactly ONE image only. Do not create multiple variants or a grid.',
    'Single still frame, anime slideshow style, 16:9, no text, no watermark.',
    compact,
  ].join('\n')
  return contents.executeJavaScript(`(() => {
    const text = ${JSON.stringify(text)}
    const candidates = [
      ...document.querySelectorAll('[contenteditable="true"]'),
      ...document.querySelectorAll('textarea'),
      ...document.querySelectorAll('[role="textbox"]'),
    ]
    const box = candidates.find((el) => {
      const style = window.getComputedStyle(el)
      return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0
    })
    if (!box) return { ok: false, reason: 'no-input' }
    box.focus()
    if (box.isContentEditable || box.getAttribute('contenteditable') === 'true') {
      box.textContent = text
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
    } else {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
      setter ? setter.call(box, text) : (box.value = text)
      box.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const buttons = [...document.querySelectorAll('button')]
    const send =
      buttons.find((b) => /send|submit|gửi/i.test(b.getAttribute('aria-label') || '')) ||
      [...buttons].reverse().find((b) => b.querySelector('svg') && !b.disabled)
    if (send) { send.click(); return { ok: true, via: 'button' } }
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
    return { ok: true, via: 'enter' }
  })()`)
}

async function main() {
  console.log('LIVE Muse image create + download')
  console.log('partition', PARTITION)
  console.log('out', outFile)

  let downloadPath = null
  const museSession = session.fromPartition(PARTITION)
  museSession.on('will-download', (_e, item) => {
    const target = join(outDir, `${Date.now()}-${item.getFilename() || 'muse.png'}`)
    item.setSavePath(target)
    item.once('done', (_evt, state) => {
      if (state === 'completed') downloadPath = target
    })
  })

  const win = new BrowserWindow({
    width: 1200,
    height: 860,
    title: 'Muse Live Image Test',
    show: true,
    webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  await win.loadURL(HOME)
  await delay(3000)

  const pageText = await win.webContents.executeJavaScript(
    `document.body ? document.body.innerText.slice(0, 8000) : ''`,
  )
  const needsLogin = /Log in or create an account/i.test(pageText)
  const hasChatUi =
    /Chats|Assistant message|Show in library|New chat/i.test(pageText) ||
    Boolean(
      await win.webContents.executeJavaScript(
        `Boolean(document.querySelector('[contenteditable="true"], textarea, [role="textbox"]'))`,
      ),
    )
  const loggedIn = !needsLogin && hasChatUi
  console.log('login', {
    loggedIn,
    needsLogin,
    hasChatUi,
    userData,
    sample: String(pageText).slice(0, 140).replace(/\s+/g, ' '),
  })
  if (!loggedIn) {
    console.error('FAIL: Muse chưa đăng nhập trong partition app — mở Anime Slideshow Factory, login Muse, rồi chạy lại.')
    process.exitCode = 3
    app.quit()
    return
  }

  const before = await listCandidates(win.webContents)
  const beforeSrc = new Set(before.map((r) => r.src))
  console.log('beforeImages', before.length)

  const submitted = await submitPrompt(
    win.webContents,
    'Anime night street, one calm protagonist clenching a fist, cinematic 16:9 still',
  )
  console.log('submit', submitted)
  if (!submitted?.ok) {
    console.error('FAIL: không tìm thấy ô nhập chat Muse')
    process.exitCode = 4
    app.quit()
    return
  }

  const deadline = Date.now() + 120_000
  let bytes = null
  let stable = 0
  let lastSrc = ''
  while (Date.now() < deadline) {
    if (downloadPath && existsSync(downloadPath)) {
      bytes = readFileSync(downloadPath)
      rmSync(downloadPath, { force: true })
      if (bytes.byteLength >= 24) break
      bytes = null
    }
    const rows = await listCandidates(win.webContents)
    const fresh = rows.filter((r) => !beforeSrc.has(r.src))
    if (fresh[0]) {
      if (fresh[0].src === lastSrc) stable += 1
      else {
        lastSrc = fresh[0].src
        stable = 1
      }
      if (stable >= 2) {
        bytes = await bytesFromSrc(win.webContents, fresh[0].src)
        if (bytes && bytes.byteLength >= 24) break
      }
    }
    await delay(1500)
  }

  if (!bytes || bytes.byteLength < 24) {
    console.error('FAIL: không download được ảnh trong 120s')
    process.exitCode = 5
    app.quit()
    return
  }

  writeFileSync(outFile, bytes)
  console.log('OK', {
    file: outFile,
    bytes: statSync(outFile).size,
    exists: existsSync(outFile),
    head: bytes.subarray(0, 4).toString('hex'),
  })
  process.exitCode = 0
  app.quit()
}

app.whenReady().then(() =>
  main().catch((error) => {
    console.error('CRASH', error)
    process.exitCode = 1
    app.quit()
  }),
)
