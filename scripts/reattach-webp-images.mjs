/**
 * Convert Muse WebP outputs to PNG, attach image.png + image_metadata.json, refresh scene.json.
 *   npx electron scripts/reattach-webp-images.mjs
 */
import { randomUUID } from 'node:crypto'
import { app, BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const APP_NAME = 'Anime Slideshow Factory'
const userData = join(app.getPath('appData'), APP_NAME)
app.setPath('userData', userData)

const isPng = (bytes) =>
  bytes.length > 8 &&
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)

let decoderWin = null
async function decoder() {
  if (decoderWin && !decoderWin.isDestroyed()) return decoderWin
  decoderWin = new BrowserWindow({
    show: false,
    width: 64,
    height: 64,
    webPreferences: { offscreen: true, contextIsolation: true, sandbox: true },
  })
  await decoderWin.loadURL('data:text/html,<!doctype html><title>png</title>')
  return decoderWin
}

async function toPng(raw) {
  if (isPng(raw)) return Buffer.from(raw)
  const mime =
    raw[0] === 0xff && raw[1] === 0xd8
      ? 'image/jpeg'
      : raw[0] === 0x52 && raw[8] === 0x57
        ? 'image/webp'
        : null
  if (!mime) return null
  const win = await decoder()
  const encoded = Buffer.from(raw).toString('base64')
  const out = await win.webContents.executeJavaScript(`(async () => {
    const mime = ${JSON.stringify(mime)}
    const encoded = ${JSON.stringify(encoded)}
    const binary = atob(encoded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const blob = new Blob([bytes], { type: mime })
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
    return canvas.toDataURL('image/png').split(',')[1] || null
  })()`)
  return out ? Buffer.from(out, 'base64') : null
}

function upsertAsset(db, projectId, sceneId, role, filePath, mediaId, now) {
  const existing = db
    .prepare(`SELECT id FROM scene_assets WHERE scene_id = ? AND role = ?`)
    .get(sceneId, role)
  if (existing) {
    db.prepare(
      `UPDATE scene_assets SET file_path = ?, source = 'generated', media_id = ?, updated_at = ? WHERE id = ?`,
    ).run(filePath, mediaId, now, existing.id)
    return existing.id
  }
  const id = `sca_${randomUUID()}`
  db.prepare(
    `INSERT INTO scene_assets (id, project_id, scene_id, role, file_path, locked, source, media_id, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 'generated', ?, ?)`,
  ).run(id, projectId, sceneId, role, filePath, mediaId, now)
  return id
}

function rewriteSceneJson(db, sceneId, folder, place) {
  const assets = Object.fromEntries(
    db
      .prepare(`SELECT role, id FROM scene_assets WHERE scene_id = ?`)
      .all(sceneId)
      .map((row) => [row.role, row.id]),
  )
  const relative = `EP${String(place.ep ?? 0).padStart(2, '0')}/CH${String(place.ch ?? 0).padStart(2, '0')}/SC${String(place.sn ?? 0).padStart(3, '0')}`
  const body = {
    sceneId,
    projectId: place.project_id,
    episodeId: place.episode_id,
    chapterId: place.chapter_id,
    folder: relative,
    title: place.title,
    content: place.content ?? '',
    imagePrompt: place.image_prompt ?? '',
    negativePrompt: place.negative_prompt ?? '',
    narration: place.narration ?? '',
    japaneseNarration: place.japanese_text ?? '',
    assetIds: assets,
  }
  const target = join(folder, 'scene.json')
  writeFileSync(target, JSON.stringify(body, null, 2), 'utf8')
  upsertAsset(db, place.project_id, sceneId, 'scene_json', target, null, new Date().toISOString())
}

async function main() {
  const dbPath = join(userData, 'asf.sqlite')
  const db = new DatabaseSync(dbPath)
  const production = db.prepare(`SELECT * FROM video_productions ORDER BY updated_at DESC LIMIT 1`).get()
  if (!production?.episode_id) {
    console.error('FAIL no production')
    process.exitCode = 2
    app.quit()
    return
  }
  const scenes = db
    .prepare(`SELECT id, number, title FROM scenes WHERE episode_id = ? ORDER BY number`)
    .all(production.episode_id)
  console.log('production', production.id, 'scenes', scenes.length)

  let ready = 0
  for (const scene of scenes) {
    const place = db
      .prepare(
        `SELECT s.project_id, s.title, s.episode_id, e.number AS ep, c.number AS ch, s.number AS sn,
                p.chapter_id, p.image_prompt, p.negative_prompt, p.narration, p.content, n.japanese_text
         FROM scenes s
         LEFT JOIN episodes e ON e.id = s.episode_id
         LEFT JOIN scene_plans p ON p.scene_id = s.id
         LEFT JOIN chapters c ON c.id = p.chapter_id
         LEFT JOIN scene_narrations n ON n.scene_id = s.id
         WHERE s.id = ?`,
      )
      .get(scene.id)
    const folder = join(
      userData,
      'library',
      place.project_id,
      `EP${String(place.ep ?? 0).padStart(2, '0')}`,
      `CH${String(place.ch ?? 0).padStart(2, '0')}`,
      `SC${String(place.sn ?? 0).padStart(3, '0')}`,
    )
    mkdirSync(folder, { recursive: true })
    const imagePath = join(folder, 'image.png')
    const metaPath = join(folder, 'image_metadata.json')
    const now = new Date().toISOString()

    let output = db
      .prepare(
        `SELECT id, image_path, provider, model, prompt, estimated_cost, actual_cost
         FROM image_outputs WHERE scene_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(scene.id)

    if (!existsSync(imagePath)) {
      if (!output?.image_path || !existsSync(output.image_path)) {
        console.log('scene', scene.number, 'MISSING image source')
        continue
      }
      const png = await toPng(readFileSync(output.image_path))
      if (!png || !isPng(png)) {
        console.log('scene', scene.number, 'convert FAIL')
        continue
      }
      writeFileSync(output.image_path, png)
      writeFileSync(imagePath, png)
    } else if (!isPng(readFileSync(imagePath))) {
      const png = await toPng(readFileSync(imagePath))
      if (!png) {
        console.log('scene', scene.number, 'local convert FAIL')
        continue
      }
      writeFileSync(imagePath, png)
      if (output?.image_path) writeFileSync(output.image_path, png)
    }

    if (!output) {
      output = {
        id: `img_${randomUUID()}`,
        provider: 'muse',
        model: 'muse-browser',
        prompt: place.image_prompt || '',
        estimated_cost: 0,
        actual_cost: 0,
      }
    }

    const imageAssetId = upsertAsset(db, place.project_id, scene.id, 'image', imagePath, output.id, now)
    const meta = {
      assetId: imageAssetId,
      sceneId: scene.id,
      imageOutputId: output.id,
      source: 'generated',
      provider: output.provider || 'muse',
      model: output.model || 'muse-browser',
      prompt: output.prompt || place.image_prompt || '',
      estimatedCost: output.estimated_cost || 0,
      actualCost: output.actual_cost || 0,
      locked: false,
      file: 'image.png',
    }
    writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8')
    upsertAsset(db, place.project_id, scene.id, 'image_metadata', metaPath, output.id, now)
    rewriteSceneJson(db, scene.id, folder, place)
    console.log('scene', scene.number, 'OK image+metadata')
    ready += 1
  }

  db.prepare(
    `UPDATE video_productions SET completed_scenes = ?, message = ?, updated_at = ? WHERE id = ?`,
  ).run(
    ready,
    `Đã gắn ${ready}/${scenes.length} ảnh + metadata. Bấm Tạo video để render.`,
    new Date().toISOString(),
    production.id,
  )
  console.log('DONE', { ready, total: scenes.length })
  try {
    decoderWin?.destroy()
  } catch {}
  process.exitCode = ready === scenes.length ? 0 : 4
  app.quit()
}

app.whenReady().then(() =>
  main().catch((error) => {
    console.error('CRASH', error)
    process.exitCode = 1
    app.quit()
  }),
)
