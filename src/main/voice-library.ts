import { createHash } from 'node:crypto'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { statfs } from 'node:fs/promises'
import type { AppDatabase } from './db'
import type { Logger } from './logger'
import type { Result } from '../shared/types'
import type { VoicevoxClient, VoicevoxSpeakerDetailed } from './voicevox'

export type VoiceLibraryDownloadState = 'idle' | 'queued' | 'downloading' | 'verifying' | 'installing' | 'error' | 'cancelled'

export interface VoiceLibrarySpeakerMeta {
  name: string
  credit: string
  termsUrl: string
  commercialNote: string
}

export interface VoiceLibraryPackage {
  id: string
  fileName: string
  priority: boolean
  publisher: string
  speakers: VoiceLibrarySpeakerMeta[]
  version: string
  downloadUrl: string
  sha256: string
  bytes: number
  /** File present in engine model directory. */
  downloaded: boolean
  filePath: string | null
  /** At least one catalog speaker appears in live GET /speakers. */
  recognized: boolean
  recognizedSpeakers: string[]
  status: VoiceLibraryDownloadState | 'available' | 'installed'
  progress: number
  detail: string
  errorMessage: string | null
  termsHub: string
  modelLicenseUrl: string
}

export interface VoiceLibraryDesk {
  releaseTag: string
  modelDir: string | null
  freeBytes: number | null
  packages: VoiceLibraryPackage[]
  recognizedSpeakers: Array<{
    name: string
    speakerUuid: string
    styles: Array<{ name: string; id: number }>
    libraryId: string | null
    credit: string
    termsUrl: string
    commercialNote: string
  }>
}

export interface VoiceLibraryService {
  desk(): Promise<Result<VoiceLibraryDesk>>
  download(ids: string[]): Promise<Result<VoiceLibraryDesk>>
  cancel(id: string): Promise<Result<VoiceLibraryDesk>>
  remove(id: string): Promise<Result<VoiceLibraryDesk>>
}

interface CatalogFile {
  releaseApi: string
  releaseFallbackTag: string
  termsHub: string
  modelLicenseUrl: string
  libraries: Array<{
    id: string
    fileName: string
    priority?: boolean
    publisher: string
    speakers: VoiceLibrarySpeakerMeta[]
  }>
}

interface ReleaseAsset {
  name: string
  size: number
  browser_download_url: string
  digest?: string
}

interface ActiveDownload {
  controller: AbortController
  paused: boolean
}

export function createVoiceLibraryService(input: {
  db: AppDatabase
  logger: Logger
  dataDir: string
  catalogPath: string
  findModelDir: () => string | null
  restartEngine: () => Promise<Result<true>>
  voicevox: VoicevoxClient
}): VoiceLibraryService {
  const cacheDir = join(input.dataDir, 'voicevox', 'vvm-cache')
  const active = new Map<string, ActiveDownload>()
  const progress = new Map<string, { state: VoiceLibraryDownloadState; progress: number; detail: string; error: string | null }>()

  const loadCatalog = (): CatalogFile => {
    const raw = JSON.parse(readFileSync(input.catalogPath, 'utf8')) as CatalogFile
    return {
      releaseApi: raw.releaseApi,
      releaseFallbackTag: raw.releaseFallbackTag,
      termsHub: raw.termsHub,
      modelLicenseUrl: raw.modelLicenseUrl,
      libraries: (raw.libraries ?? []).filter((item) => item.id && item.fileName),
    }
  }

  const fetchRelease = async (): Promise<{ tag: string; assets: ReleaseAsset[] }> => {
    const catalog = loadCatalog()
    const response = await fetch(catalog.releaseApi, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'AnimeSlideshowFactory' },
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) throw new Error(`Không đọc được danh sách VVM chính thức (HTTP ${response.status}).`)
    const body = (await response.json()) as { tag_name?: string; assets?: ReleaseAsset[] }
    const tag = typeof body.tag_name === 'string' ? body.tag_name : catalog.releaseFallbackTag
    const assets = Array.isArray(body.assets) ? body.assets.filter((item) => item.name.endsWith('.vvm')) : []
    if (assets.length === 0) throw new Error('Release VOICEVOX VVM không có file .vvm.')
    return { tag, assets }
  }

  const upsertRow = (row: {
    id: string
    fileName: string
    version: string
    sha256: string
    status: string
    bytes: number
    filePath: string | null
    downloadUrl: string
    errorMessage: string | null
  }) => {
    const now = new Date().toISOString()
    const existing = input.db.get<{ id: string }>('SELECT id FROM voice_libraries WHERE id = ?', row.id)
    if (existing) {
      input.db.run(
        `UPDATE voice_libraries SET file_name = ?, version = ?, sha256 = ?, status = ?, bytes = ?, file_path = ?, download_url = ?, error_message = ?, updated_at = ? WHERE id = ?`,
        row.fileName,
        row.version,
        row.sha256,
        row.status,
        row.bytes,
        row.filePath,
        row.downloadUrl,
        row.errorMessage,
        now,
        row.id,
      )
    } else {
      input.db.run(
        `INSERT INTO voice_libraries (id, file_name, version, sha256, status, bytes, file_path, download_url, error_message, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id,
        row.fileName,
        row.version,
        row.sha256,
        row.status,
        row.bytes,
        row.filePath,
        row.downloadUrl,
        row.errorMessage,
        now,
      )
    }
  }

  const freeSpace = async (dir: string | null): Promise<number | null> => {
    if (!dir) return null
    try {
      const target = existsSync(dir) ? dir : input.dataDir
      const stats = await statfs(target)
      return Number(stats.bavail) * Number(stats.bsize)
    } catch {
      return null
    }
  }

  const buildDesk = async (): Promise<Result<VoiceLibraryDesk>> => {
    try {
      const catalog = loadCatalog()
      const modelDir = input.findModelDir()
      let releaseTag = catalog.releaseFallbackTag
      let assets: ReleaseAsset[] = []
      try {
        const release = await fetchRelease()
        releaseTag = release.tag
        assets = release.assets
      } catch (error) {
        input.logger.warn('voice-library', error instanceof Error ? error.message : 'release lookup failed')
      }

      let speakers: VoicevoxSpeakerDetailed[] = []
      const listed = await input.voicevox.speakersDetailed()
      if (listed.ok) speakers = listed.speakers

      const packages: VoiceLibraryPackage[] = catalog.libraries.map((lib) => {
        const asset = assets.find((item) => item.name === lib.fileName)
        const filePath = modelDir ? join(modelDir, lib.fileName) : null
        const downloaded = Boolean(filePath && existsSync(filePath) && statSync(filePath).size > 1024)
        const recognizedSpeakers = lib.speakers
          .map((speaker) => speaker.name)
          .filter((name) => speakers.some((item) => item.name === name))
        const live = progress.get(lib.id)
        const sha256 = asset?.digest?.startsWith('sha256:') ? asset.digest.slice('sha256:'.length) : ''
        const status: VoiceLibraryPackage['status'] = live?.state
          ? live.state
          : downloaded
            ? 'installed'
            : 'available'
        return {
          id: lib.id,
          fileName: lib.fileName,
          priority: Boolean(lib.priority),
          publisher: lib.publisher,
          speakers: lib.speakers,
          version: releaseTag,
          downloadUrl: asset?.browser_download_url ?? '',
          sha256,
          bytes: asset?.size ?? (downloaded && filePath ? statSync(filePath).size : 0),
          downloaded,
          filePath: downloaded ? filePath : null,
          recognized: recognizedSpeakers.length > 0,
          recognizedSpeakers,
          status,
          progress: live?.progress ?? (downloaded ? 100 : 0),
          detail: live?.detail ?? (downloaded ? (recognizedSpeakers.length ? 'Đã cài và Engine nhận diện.' : 'File có trên đĩa; Engine chưa nhận diện (cần Start/Repair).') : asset ? 'Có thể tải từ GitHub chính thức.' : 'Chưa lấy được URL release — kiểm tra mạng.'),
          errorMessage: live?.error ?? null,
          termsHub: catalog.termsHub,
          modelLicenseUrl: catalog.modelLicenseUrl,
        }
      })

      const recognizedSpeakers = speakers
        .map((speaker) => {
          const pack = catalog.libraries.find((lib) => lib.speakers.some((item) => item.name === speaker.name))
          const meta = pack?.speakers.find((item) => item.name === speaker.name)
          return {
            name: speaker.name,
            speakerUuid: speaker.speakerUuid,
            styles: speaker.styles,
            libraryId: pack?.id ?? null,
            credit: meta?.credit ?? `VOICEVOX:${speaker.name}`,
            termsUrl: meta?.termsUrl ?? catalog.termsHub,
            commercialNote: meta?.commercialNote ?? 'Kiểm tra điều khoản nhân vật trước khi dùng thương mại.',
          }
        })
        .filter((item) => item.libraryId)

      return {
        ok: true,
        data: {
          releaseTag,
          modelDir,
          freeBytes: await freeSpace(modelDir ?? input.dataDir),
          packages,
          recognizedSpeakers,
        },
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không đọc được thư viện giọng.'
      return { ok: false, error: { code: 'internal', message } }
    }
  }

  const downloadOne = async (id: string): Promise<Result<true>> => {
    const catalog = loadCatalog()
    const lib = catalog.libraries.find((item) => item.id === id)
    if (!lib) return { ok: false, error: { code: 'validation', message: 'Gói giọng không hợp lệ.' } }
    const modelDir = input.findModelDir()
    if (!modelDir) {
      return { ok: false, error: { code: 'unavailable', message: 'Chưa có thư mục model của Engine. Hãy Cài / sửa Engine trước.' } }
    }
    mkdirSync(modelDir, { recursive: true })
    mkdirSync(cacheDir, { recursive: true })

    const release = await fetchRelease()
    const asset = release.assets.find((item) => item.name === lib.fileName)
    if (!asset?.browser_download_url) {
      return { ok: false, error: { code: 'unavailable', message: `Release chính thức không có ${lib.fileName}.` } }
    }
    const expectedSha = asset.digest?.startsWith('sha256:') ? asset.digest.slice('sha256:'.length).toLowerCase() : ''
    if (!expectedSha) {
      return { ok: false, error: { code: 'validation', message: `Thiếu digest SHA256 chính thức cho ${lib.fileName}. Không tải file chưa xác minh.` } }
    }

    const target = join(modelDir, lib.fileName)
    if (existsSync(target)) {
      const hash = sha256File(target)
      if (hash === expectedSha) {
        progress.set(id, { state: 'idle', progress: 100, detail: 'Đã có file khớp SHA256.', error: null })
        upsertRow({
          id,
          fileName: lib.fileName,
          version: release.tag,
          sha256: expectedSha,
          status: 'installed',
          bytes: asset.size,
          filePath: target,
          downloadUrl: asset.browser_download_url,
          errorMessage: null,
        })
        return { ok: true, data: true }
      }
    }

    const free = await freeSpace(modelDir)
    if (free != null && free < asset.size + 64 * 1024 * 1024) {
      return {
        ok: false,
        error: {
          code: 'unavailable',
          message: `Ổ đĩa không đủ chỗ cho ${lib.fileName} (cần khoảng ${Math.ceil(asset.size / (1024 * 1024))} MB + dự phòng).`,
        },
      }
    }

    const controller = new AbortController()
    active.set(id, { controller, paused: false })
    progress.set(id, { state: 'downloading', progress: 5, detail: `Đang tải ${lib.fileName}…`, error: null })
    upsertRow({
      id,
      fileName: lib.fileName,
      version: release.tag,
      sha256: expectedSha,
      status: 'downloading',
      bytes: asset.size,
      filePath: null,
      downloadUrl: asset.browser_download_url,
      errorMessage: null,
    })

    const partial = join(cacheDir, `${lib.fileName}.part`)
    try {
      let startAt = 0
      if (existsSync(partial)) startAt = statSync(partial).size
      const headers: Record<string, string> = { 'user-agent': 'AnimeSlideshowFactory' }
      if (startAt > 0 && startAt < asset.size) headers.range = `bytes=${startAt}-`
      const response = await fetch(asset.browser_download_url, {
        headers,
        redirect: 'follow',
        signal: controller.signal,
      })
      if (!(response.ok || response.status === 206) || !response.body) {
        throw new Error(`Tải ${lib.fileName} thất bại (HTTP ${response.status}).`)
      }
      const append = response.status === 206 && startAt > 0
      if (!append && existsSync(partial)) rmSync(partial, { force: true })
      const file = createWriteStream(partial, { flags: append ? 'a' : 'w' })
      const reader = response.body.getReader()
      let received = append ? startAt : 0
      let lastReport = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        received += value.byteLength
        await new Promise<void>((resolve, reject) => {
          file.write(Buffer.from(value), (error) => (error ? reject(error) : resolve()))
        })
        if (Date.now() - lastReport > 400) {
          lastReport = Date.now()
          const ratio = asset.size > 0 ? received / asset.size : 0
          progress.set(id, {
            state: 'downloading',
            progress: Math.min(90, Math.round(ratio * 85) + 5),
            detail: `Đang tải ${lib.fileName}… ${(received / (1024 * 1024)).toFixed(1)} / ${(asset.size / (1024 * 1024)).toFixed(1)} MB`,
            error: null,
          })
        }
      }
      await new Promise<void>((resolve, reject) => {
        file.end((error: Error | null | undefined) => (error ? reject(error) : resolve()))
      })

      progress.set(id, { state: 'verifying', progress: 92, detail: `Đang kiểm tra SHA256 ${lib.fileName}…`, error: null })
      const hash = sha256File(partial)
      if (hash !== expectedSha) {
        rmSync(partial, { force: true })
        throw new Error(`Hash SHA256 của ${lib.fileName} không khớp. Đã hủy.`)
      }

      progress.set(id, { state: 'installing', progress: 96, detail: `Đang cài ${lib.fileName} vào thư mục Engine…`, error: null })
      if (existsSync(target)) rmSync(target, { force: true })
      renameSync(partial, target)
      if (!existsSync(target) || statSync(target).size < 1024) {
        throw new Error(`Cài ${lib.fileName} thất bại — file đích không hợp lệ.`)
      }

      upsertRow({
        id,
        fileName: lib.fileName,
        version: release.tag,
        sha256: expectedSha,
        status: 'installed',
        bytes: asset.size,
        filePath: target,
        downloadUrl: asset.browser_download_url,
        errorMessage: null,
      })
      progress.set(id, { state: 'idle', progress: 100, detail: `Đã cài ${lib.fileName}.`, error: null })
      input.logger.info('voice-library', 'installed', { id, file: lib.fileName, version: release.tag })
      return { ok: true, data: true }
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = cancelled
        ? 'Đã hủy tải.'
        : error instanceof Error
          ? error.message
          : `Tải ${lib.fileName} thất bại.`
      progress.set(id, {
        state: cancelled ? 'cancelled' : 'error',
        progress: progress.get(id)?.progress ?? 0,
        detail: message,
        error: message,
      })
      upsertRow({
        id,
        fileName: lib.fileName,
        version: release.tag,
        sha256: expectedSha,
        status: cancelled ? 'cancelled' : 'error',
        bytes: asset.size,
        filePath: existsSync(target) ? target : null,
        downloadUrl: asset.browser_download_url,
        errorMessage: message,
      })
      return { ok: false, error: { code: cancelled ? 'conflict' : 'unavailable', message } }
    } finally {
      active.delete(id)
    }
  }

  return {
    desk: buildDesk,
    async download(ids) {
      const unique = [...new Set(ids.filter((item) => typeof item === 'string' && item))]
      if (unique.length === 0) return { ok: false, error: { code: 'validation', message: 'Chưa chọn gói giọng để tải.' } }
      let installedAny = false
      for (const id of unique) {
        if (active.has(id)) continue
        const result = await downloadOne(id)
        if (result.ok) installedAny = true
        else if (unique.length === 1) return result
      }
      if (installedAny) {
        const restarted = await input.restartEngine()
        if (!restarted.ok) {
          return {
            ok: false,
            error: {
              code: 'unavailable',
              message: `Đã cài file VVM nhưng không khởi động lại Engine: ${restarted.error.message}`,
            },
          }
        }
      }
      return buildDesk()
    },
    async cancel(id) {
      const job = active.get(id)
      if (!job) return buildDesk()
      job.controller.abort()
      progress.set(id, { state: 'cancelled', progress: progress.get(id)?.progress ?? 0, detail: 'Đang hủy…', error: 'Đã hủy tải.' })
      return buildDesk()
    },
    async remove(id) {
      const catalog = loadCatalog()
      const lib = catalog.libraries.find((item) => item.id === id)
      if (!lib) return { ok: false, error: { code: 'validation', message: 'Gói giọng không hợp lệ.' } }
      const modelDir = input.findModelDir()
      if (!modelDir) return { ok: false, error: { code: 'unavailable', message: 'Không tìm thấy thư mục model Engine.' } }
      const target = join(modelDir, lib.fileName)
      if (existsSync(target)) rmSync(target, { force: true })
      if (existsSync(target)) {
        return { ok: false, error: { code: 'internal', message: `Không xóa được ${lib.fileName}.` } }
      }
      input.db.run(`UPDATE voice_libraries SET status = 'available', file_path = NULL, error_message = NULL, updated_at = ? WHERE id = ?`, new Date().toISOString(), id)
      progress.set(id, { state: 'idle', progress: 0, detail: 'Đã gỡ file local.', error: null })
      const restarted = await input.restartEngine()
      if (!restarted.ok) {
        return {
          ok: false,
          error: { code: 'unavailable', message: `Đã gỡ file nhưng không khởi động lại Engine: ${restarted.error.message}` },
        }
      }
      input.logger.info('voice-library', 'removed', { id, file: lib.fileName })
      return buildDesk()
    },
  }
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

/** Locate vv-engine/model under a managed VOICEVOX install root. */
export function findVoicevoxModelDir(dataDir: string): string | null {
  const root = join(dataDir, 'voicevox')
  if (!existsSync(root)) return null
  const stack = [root]
  while (stack.length) {
    const current = stack.pop()
    if (!current) continue
    let entries: string[] = []
    try {
      entries = readdirSync(current)
    } catch {
      continue
    }
    if (entries.some((name) => name.endsWith('.vvm')) && /model$/i.test(current.replaceAll('\\', '/'))) {
      return current
    }
    const model = join(current, 'model')
    if (existsSync(model) && statSync(model).isDirectory()) {
      return model
    }
    for (const name of entries) {
      const full = join(current, name)
      try {
        if (statSync(full).isDirectory() && !name.startsWith('.')) stack.push(full)
      } catch {
        // skip
      }
    }
  }
  return null
}
