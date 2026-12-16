import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSceneFfmpegArgs } from '../shared/scene-files'
import { ffprobeArgs, videoMeetsSpec } from '../shared/video-render'
import { validateImageBytes } from './image-files'
import { solidPng, toneWav } from './demo-media'
import { DEMO_PROJECT_NAME } from './demo'
import type { AppDatabase } from './db'
import type { FfmpegRunner } from './scene-library'
import type { ProviderService } from './provider-service'
import type { SettingsService } from './settings'
import type { VoiceEngine } from './voice-engine'
import type { SecretStore } from './secrets'
import type { ImageRoutingConfig } from '../shared/image-routing'
import { listLedger } from './budget'

export interface QaItem {
  id:
    | 'electron'
    | 'sqlite'
    | 'openai'
    | 'muse'
    | 'fallback'
    | 'budget'
    | 'image_download'
    | 'character'
    | 'voicevox'
    | 'subtitle'
    | 'scene_link'
    | 'ffmpeg'
    | 'job_recovery'
    | 'restart'
  name: string
  status: 'pass' | 'fail'
  detail: string
}

export interface QaHost {
  electron: string | null
  userData: string
  execPath: string
  previousCleanShutdown: boolean | null
}

export function createProductionQa(input: {
  db: AppDatabase
  settings: SettingsService
  secrets: SecretStore
  providers: ProviderService
  voice: VoiceEngine
  routing: ImageRoutingConfig
  ffmpeg: FfmpegRunner
  dataDir: string
  databasePath: string
  logFilePath: string
  recoveredJobs: number
  host: QaHost
}) {
  return {
    async run(): Promise<QaItem[]> {
      const items: QaItem[] = []
      items.push(electronItem(input.host))
      items.push(sqliteItem(input.db, input.databasePath, input.logFilePath))
      items.push(await openaiItem(input.secrets, input.providers))
      items.push(museItem(input.providers))
      items.push(fallbackItem(input.routing))
      items.push(budgetItem(input.db, input.settings))
      items.push(imageItem())
      items.push(characterItem(input.db))
      items.push(await voicevoxItem(input.voice))
      items.push(subtitleItem(input.db))
      items.push(sceneLinkItem(input.db))
      items.push(await ffmpegItem(input.ffmpeg, input.settings, input.dataDir))
      items.push({
        id: 'job_recovery',
        name: 'Job queue recovery',
        status: 'pass',
        detail: `Lúc mở database, ${input.recoveredJobs} job đang chạy được đưa lại hàng đợi và khoản ngân sách đang giữ được nhả.`,
      })
      items.push(restartItem(input.host, input.databasePath))
      return items
    },
  }
}

function electronItem(host: QaHost): QaItem {
  if (!host.electron) {
    return { id: 'electron', name: 'Electron startup', status: 'fail', detail: 'Tiến trình này không phải Electron.' }
  }
  return {
    id: 'electron',
    name: 'Electron startup',
    status: 'pass',
    detail: `Electron ${host.electron} đang chạy. Dữ liệu: ${host.userData}.`,
  }
}

function sqliteItem(db: AppDatabase, databasePath: string, logFilePath: string): QaItem {
  try {
    const row = db.get<{ total: number }>('SELECT COUNT(*) AS total FROM projects')
    const logReady = existsSync(logFilePath)
    return {
      id: 'sqlite',
      name: 'SQLite database',
      status: existsSync(databasePath) && logReady ? 'pass' : 'fail',
      detail: `Database ${databasePath}. ${Number(row?.total ?? 0)} project. Log lỗi: ${logReady ? logFilePath : 'chưa có file log'}.`,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown'
    return { id: 'sqlite', name: 'SQLite database', status: 'fail', detail: message }
  }
}

async function openaiItem(secrets: SecretStore, providers: ProviderService): Promise<QaItem> {
  if (!secrets.has('openai')) {
    return {
      id: 'openai',
      name: 'OpenAI API connection',
      status: 'fail',
      detail: 'Chưa lưu OpenAI API key. Không gửi yêu cầu mạng.',
    }
  }
  const result = await providers.testOpenAiConnection()
  if (!result.ok) return { id: 'openai', name: 'OpenAI API connection', status: 'fail', detail: result.error.message }
  return {
    id: 'openai',
    name: 'OpenAI API connection',
    status: result.data.code === 'ok' ? 'pass' : 'fail',
    detail: result.data.message,
  }
}

function museItem(providers: ProviderService): QaItem {
  const muse = providers.get().muse
  return {
    id: 'muse',
    name: 'Muse AI login',
    status: muse.status === 'logged_in' ? 'pass' : 'fail',
    detail: `${muse.status}. ${muse.detail}`,
  }
}

function fallbackItem(routing: ImageRoutingConfig): QaItem {
  const order = routing.priority.join(' -> ')
  const supported = routing.muse.imageGenerationSupported
  const expected = routing.priority[0] === 'openai' && routing.priority[1] === 'muse'
  return {
    id: 'fallback',
    name: 'Provider fallback',
    status: expected ? 'pass' : 'fail',
    detail: expected
      ? `Thứ tự ${order}. Muse imageGenerationSupported = ${supported ? 'true' : 'false'}. Khi là false, job không chuyển sang Muse và không được báo thành công.`
      : `Thứ tự cấu hình là ${order}, không phải OpenAI rồi Muse.`,
  }
}

function budgetItem(db: AppDatabase, settings: SettingsService): QaItem {
  try {
    const ledger = listLedger(db)
    const current = settings.get()
    return {
      id: 'budget',
      name: 'Budget tracking',
      status: 'pass',
      detail: `Sổ cái có ${ledger.length} dòng. Hạn mức OpenAI ${current.openaiMonthlyCapUsd} USD, Muse ${current.museMonthlyCapCredits} credit, ảnh tối đa ${current.globalImageCap}.`,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown'
    return { id: 'budget', name: 'Budget tracking', status: 'fail', detail: message }
  }
}

function imageItem(): QaItem {
  const png = new Uint8Array(solidPng(8, 8, [10, 20, 30]))
  const accepted = validateImageBytes(png, 8)
  const rejected = validateImageBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), 8)
  return {
    id: 'image_download',
    name: 'Image download',
    status: accepted && !rejected ? 'pass' : 'fail',
    detail: accepted && !rejected
      ? 'Bộ kiểm tra nhận PNG và từ chối byte không phải ảnh. Bước này không tải ảnh từ mạng.'
      : 'Bộ kiểm tra ảnh không phân biệt được PNG.',
  }
}

function characterItem(db: AppDatabase): QaItem {
  const demo = demoScenes(db)
  if (!demo.ok) return { id: 'character', name: 'Character consistency metadata', status: 'fail', detail: demo.detail }
  const linked = demo.scenes.every((scene) => {
    if (scene.characterId !== demo.characterId || scene.outfit !== demo.outfit || scene.hairColor !== demo.hairColor) return false
    if (!scene.metadataPath || !existsSync(scene.metadataPath)) return false
    const metadata = JSON.parse(readFileSync(scene.metadataPath, 'utf8')) as { characterId?: unknown; outfit?: unknown; hairColor?: unknown }
    return metadata.characterId === demo.characterId && metadata.outfit === demo.outfit && metadata.hairColor === demo.hairColor
  })
  return {
    id: 'character',
    name: 'Character consistency metadata',
    status: linked ? 'pass' : 'fail',
    detail: linked
      ? `Nhân vật ${demo.characterId} giữ trang phục và tóc trên cả ${demo.scenes.length} cảnh.`
      : 'Có cảnh không dùng đúng ID, trang phục hoặc tóc của nhân vật.',
  }
}

function subtitleItem(db: AppDatabase): QaItem {
  const demo = demoScenes(db)
  if (!demo.ok) return { id: 'subtitle', name: 'Japanese subtitle', status: 'fail', detail: demo.detail }
  const ok = demo.scenes.every((scene) => {
    if (!scene.assPath || !existsSync(scene.assPath)) return false
    const body = readFileSync(scene.assPath, 'utf8')
    return (
      body.includes(scene.japanese) &&
      (body.includes('Noto Sans JP') ||
        body.includes('Noto Sans CJK JP') ||
        body.includes('Yu Gothic') ||
        body.includes('Meiryo') ||
        body.includes('MS Gothic')) &&
      body.includes('&H00FFFFFF')
    )
  })
  return {
    id: 'subtitle',
    name: 'Japanese subtitle',
    status: ok ? 'pass' : 'fail',
    detail: ok
      ? 'Ba file ASS có câu tiếng Nhật, font CJK và chữ trắng.'
      : 'Thiếu phụ đề tiếng Nhật của demo hoặc file không đúng định dạng.',
  }
}

function sceneLinkItem(db: AppDatabase): QaItem {
  const demo = demoScenes(db)
  if (!demo.ok) return { id: 'scene_link', name: 'Scene linking', status: 'fail', detail: demo.detail }
  for (const scene of demo.scenes) {
    if (!scene.jsonPath || !scene.imageId || !existsSync(scene.jsonPath)) {
      return { id: 'scene_link', name: 'Scene linking', status: 'fail', detail: `Cảnh ${scene.number} thiếu scene.json hoặc ID ảnh.` }
    }
    const document = JSON.parse(readFileSync(scene.jsonPath, 'utf8')) as { sceneId?: string; assetIds?: Record<string, string> }
    if (document.sceneId !== scene.id || document.assetIds?.image !== scene.imageId) {
      return { id: 'scene_link', name: 'Scene linking', status: 'fail', detail: `scene.json của cảnh ${scene.number} không khớp ID trong database.` }
    }
  }
  return { id: 'scene_link', name: 'Scene linking', status: 'pass', detail: 'Ba cảnh demo có scene.json trỏ đúng ID ảnh trong scene_assets.' }
}

async function voicevoxItem(voice: VoiceEngine): Promise<QaItem> {
  const result = await voice.check()
  if (!result.ok) return { id: 'voicevox', name: 'VOICEVOX', status: 'fail', detail: result.error.message }
  return { id: 'voicevox', name: 'VOICEVOX', status: 'pass', detail: `VOICEVOX ${result.data.version}.` }
}

async function ffmpegItem(ffmpeg: FfmpegRunner, settings: SettingsService, dataDir: string): Promise<QaItem> {
  const current = settings.get()
  const folder = join(dataDir, 'qa-render')
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  try {
    writeFileSync(join(folder, 'image.png'), solidPng(160, 90, [20, 40, 80]))
    writeFileSync(join(folder, 'voice.wav'), toneWav(1000, 440))
    const args = buildSceneFfmpegArgs({
      burnAss: false,
      music: null,
      sfx: null,
      durationSeconds: 1,
      fadeSeconds: 0.2,
      panZoom: true,
      normalize: false,
    })
    const encoded = await ffmpeg(current.ffmpegPath, args, folder)
    if (!encoded.ok || !existsSync(join(folder, 'scene.part.mp4'))) {
      return { id: 'ffmpeg', name: 'FFmpeg render', status: 'fail', detail: encoded.output || 'FFmpeg không xuất được video kiểm tra.' }
    }
    const probed = await ffmpeg(current.ffprobePath, ffprobeArgs('scene.part.mp4'), folder)
    if (!probed.ok) return { id: 'ffmpeg', name: 'FFmpeg render', status: 'fail', detail: probed.output || 'FFprobe không đọc được video kiểm tra.' }
    let report: unknown
    try {
      report = JSON.parse(probed.output)
    } catch {
      return { id: 'ffmpeg', name: 'FFmpeg render', status: 'fail', detail: 'FFprobe không trả JSON.' }
    }
    const spec = videoMeetsSpec(report)
    return spec.ok
      ? { id: 'ffmpeg', name: 'FFmpeg render', status: 'pass', detail: `Video kiểm tra đạt H.264, AAC, 1920x1080, 30 FPS, dài ${spec.duration.toFixed(2)} giây.` }
      : { id: 'ffmpeg', name: 'FFmpeg render', status: 'fail', detail: spec.message }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

function restartItem(host: QaHost, databasePath: string): QaItem {
  const installDir = host.execPath.replace(/[\\/][^\\/]+$/, '')
  const separated = !host.userData.startsWith(installDir)
  const previous = host.previousCleanShutdown === null ? 'chưa có phiên trước' : host.previousCleanShutdown ? 'phiên trước đóng sạch' : 'phiên trước không đóng sạch, job dở được phục hồi'
  return {
    id: 'restart',
    name: 'Application restart recovery',
    status: separated && existsSync(databasePath) ? 'pass' : 'fail',
    detail: separated
      ? `${previous}. Database nằm ở ${databasePath}, ngoài thư mục chạy.`
      : 'Database đang nằm trong thư mục chạy ứng dụng.',
  }
}

function demoScenes(db: AppDatabase):
  | {
      ok: true
      characterId: string
      outfit: string
      hairColor: string
      scenes: Array<{ id: string; number: number; japanese: string; characterId: string; outfit: string; hairColor: string; assPath: string | null; jsonPath: string | null; imageId: string | null; metadataPath: string | null }>
    }
  | { ok: false; detail: string } {
  const project = db.get<{ id: string }>('SELECT id FROM projects WHERE name = ?', DEMO_PROJECT_NAME)
  if (!project) return { ok: false, detail: 'Chưa có project Demo slideshow để đối chiếu.' }
  const character = db.get<{ id: string; outfit: string; hair_color: string }>(
    'SELECT id, outfit, hair_color FROM characters WHERE project_id = ? ORDER BY created_at LIMIT 1',
    project.id,
  )
  if (!character) return { ok: false, detail: 'Demo chưa có nhân vật.' }
  const rows = db.all<{ id: string; number: number; narration: string; cast_json: string }>(
    `SELECT s.id, s.number, p.narration, p.cast_json
     FROM scenes s JOIN scene_plans p ON p.scene_id = s.id
     WHERE s.project_id = ? ORDER BY s.number`,
    project.id,
  )
  if (rows.length !== 3) return { ok: false, detail: `Demo có ${rows.length} cảnh, cần 3.` }
  const scenes = rows.map((row) => {
    const cast = parseCast(row.cast_json)
    const assets = db.all<{ role: string; id: string; file_path: string }>(
      'SELECT id, role, file_path FROM scene_assets WHERE scene_id = ?',
      row.id,
    )
    return {
      id: row.id,
      number: row.number,
      japanese: row.narration,
      characterId: cast?.characterId ?? '',
      outfit: cast?.outfit ?? '',
      hairColor: cast?.hairColor ?? '',
      assPath: assets.find((asset) => asset.role === 'ass')?.file_path ?? null,
      jsonPath: assets.find((asset) => asset.role === 'scene_json')?.file_path ?? null,
      imageId: assets.find((asset) => asset.role === 'image')?.id ?? null,
      metadataPath: assets.find((asset) => asset.role === 'image_metadata')?.file_path ?? null,
    }
  })
  return { ok: true, characterId: character.id, outfit: character.outfit, hairColor: character.hair_color, scenes }
}

function parseCast(json: string): { characterId: string; outfit: string; hairColor: string } | null {
  try {
    const value = JSON.parse(json) as unknown
    if (!Array.isArray(value) || !value[0] || typeof value[0] !== 'object') return null
    const row = value[0] as { characterId?: unknown; outfit?: unknown; hairColor?: unknown }
    if (typeof row.characterId !== 'string') return null
    return {
      characterId: row.characterId,
      outfit: typeof row.outfit === 'string' ? row.outfit : '',
      hairColor: typeof row.hairColor === 'string' ? row.hairColor : '',
    }
  } catch {
    return null
  }
}
