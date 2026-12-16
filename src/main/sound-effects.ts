import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Logger } from './logger'
import type { AskSavePath } from './production'
import type { SecretStore } from './secrets'
import type { Result } from '../shared/types'
import {
  autoSoundDuration,
  categoryForRecipe,
  clampPromptInfluence,
  clampSoundDuration,
  matchSoundRecipe,
  recipeLabel,
  renderLocalSoundEffect,
  SOUND_EFFECT_CATEGORIES,
  SOUND_EFFECT_PRESETS,
  soundEffectFileName,
  type SoundEffectDesk,
  type SoundEffectModel,
  type SoundEffectRecord,
  type SoundEffectSource,
  type SoundLibraryProgress,
} from '../shared/sound-effects'
import {
  isBlockedLibraryText,
  isFreeLibraryLicense,
  libraryCategory,
  libraryDurationOk,
  libraryNote,
  parseLibraryDuration,
  vietnameseSoundTitle,
  type LibraryCandidate,
} from '../shared/sound-library'

export type { SoundEffectDesk }

type IndexFile = { items: SoundEffectRecord[]; libraryUpdatedAt?: string | null; autoUpdate?: boolean }

const COMMONS_CATEGORIES = [
  'Category:Sounds of rain',
  'Category:Audio files of sound effects',
  'Category:Sounds of thunder',
  'Category:Sounds of wind',
]

const LIBRARY_QUERIES = [
  'rain sound',
  'thunder sound',
  'wind sound',
  'door sound effect',
  'footsteps sound',
  'bird sound',
  'fire crackling',
  'bell sound',
  'water drop sound',
  'dog bark',
  'cat meow',
  'keyboard typing sound',
  'clock tick',
  'glass breaking sound',
  'ocean waves sound',
  'phone ringing sound',
]

const ARCHIVE_PACKS = [
  'auldhame-general-sounds',
  'book-sound-effects',
  'various-sound-effects',
  'PARAXILIUS_SFX_PACK_VOLUME_1',
  'auldhame-ambiances',
]

const LIBRARY_LIMIT = 90
const STALE_MS = 3 * 24 * 60 * 60 * 1000

export type SoundFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; bytes: Uint8Array; text: string }>

function failure(message: string, code: 'validation' | 'internal' | 'not_found' = 'validation'): Result<never> {
  return { ok: false, error: { code, message } }
}

function asRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
}

function normalizeRecord(item: SoundEffectRecord): SoundEffectRecord {
  return {
    ...item,
    title: item.title || item.prompt,
    note: item.note || 'Hiệu ứng đã tạo trong app. Nghe thử rồi chọn nếu hợp với cảnh.',
    license: item.license || '',
    sourceName: item.sourceName || (item.source === 'elevenlabs' ? 'ElevenLabs' : 'Máy này'),
    sourceUrl: item.sourceUrl || '',
    remoteId: item.remoteId || '',
  }
}

function mimeOf(fileName: string): SoundEffectRecord['mime'] {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.wav')) return 'audio/wav'
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg'
  if (lower.endsWith('.flac')) return 'audio/flac'
  return 'audio/mpeg'
}

function commonsUrl(query: string): string {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: query,
    gsrnamespace: '6',
    gsrlimit: '8',
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiextmetadatafilter: 'LicenseShortName|ImageDescription',
    format: 'json',
  })
  return `https://commons.wikimedia.org/w/api.php?${params.toString()}`
}

export function createSoundEffectService(input: {
  dataDir: string
  logger: Logger
  secrets: SecretStore
  askSavePath?: AskSavePath
  fetchSound?: SoundFetch
  fetchJson?: (url: string) => Promise<unknown>
  fetchBytes?: (url: string) => Promise<{ status: number; bytes: Uint8Array }>
}) {
  const root = join(input.dataDir, 'sound-effects')
  const indexPath = join(root, 'index.json')

  const ensure = () => {
    mkdirSync(root, { recursive: true })
  }

  const readIndex = (): IndexFile => {
    ensure()
    if (!existsSync(indexPath)) return { items: [], autoUpdate: true }
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as Partial<IndexFile>
      const items = Array.isArray(parsed.items) ? parsed.items.map(normalizeRecord) : []
      return {
        items,
        libraryUpdatedAt: parsed.libraryUpdatedAt ?? null,
        autoUpdate: parsed.autoUpdate !== false,
      }
    } catch {
      return { items: [], autoUpdate: true }
    }
  }

  const writeIndex = (index: IndexFile) => {
    ensure()
    writeFileSync(indexPath, JSON.stringify(index, null, 2))
  }

  const desk = (): SoundEffectDesk => {
    const index = readIndex()
    return {
      items: index.items,
      categories: SOUND_EFFECT_CATEGORIES,
      presets: SOUND_EFFECT_PRESETS,
      hasElevenLabsKey: input.secrets.has('elevenlabs'),
      libraryUpdatedAt: index.libraryUpdatedAt ?? null,
      libraryCount: index.items.filter((item) => item.source === 'library').length,
      autoUpdate: index.autoUpdate !== false,
    }
  }

  const find = (id: string): SoundEffectRecord | null => readIndex().items.find((item) => item.id === id) ?? null

  let stopSync = false
  let syncFlight: Promise<Result<SoundEffectDesk>> | null = null

  const needsLibrarySync = (): boolean => {
    const index = readIndex()
    if (index.autoUpdate === false) return false
    const count = index.items.filter((item) => item.source === 'library').length
    if (!index.libraryUpdatedAt || count < 40) return true
    const age = Date.now() - Date.parse(index.libraryUpdatedAt)
    return !Number.isFinite(age) || age > STALE_MS
  }

  const fetchSound: SoundFetch =
    input.fetchSound ??
    (async (url, init) => {
      const response = await fetch(url, init)
      const buffer = new Uint8Array(await response.arrayBuffer())
      return { status: response.status, bytes: buffer, text: new TextDecoder().decode(buffer) }
    })

  async function generateElevenLabs(body: {
    prompt: string
    durationSec: number | null
    loop: boolean
    promptInfluence: number
    model: SoundEffectModel
  }): Promise<Result<{ bytes: Uint8Array; mime: 'audio/mpeg' }>> {
    const key = input.secrets.read('elevenlabs')
    if (!key) return failure('Chưa lưu khóa API ElevenLabs. Dán khóa rồi tạo lại, hoặc chọn tạo trên máy.')
    const model = body.loop ? 'eleven_text_to_sound_v2' : body.model
    const payload: Record<string, unknown> = {
      text: body.prompt,
      model_id: model,
      prompt_influence: body.promptInfluence,
      loop: body.loop && model === 'eleven_text_to_sound_v2',
    }
    if (body.durationSec != null) payload.duration_seconds = body.durationSec
    let response: { status: number; bytes: Uint8Array; text: string }
    try {
      response = await fetchSound('https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128', {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify(payload),
      })
    } catch {
      return failure('Không kết nối được ElevenLabs. Kiểm tra mạng rồi thử lại.', 'internal')
    }
    if (response.status === 401) return failure('Khóa API ElevenLabs không đúng hoặc đã hết hiệu lực.')
    if (response.status === 402 || response.status === 429) {
      return failure('Tài khoản ElevenLabs hết hạn mức hoặc đang bị giới hạn. Thử lại sau, hoặc tạo trên máy.')
    }
    if (response.status < 200 || response.status >= 300 || response.bytes.length < 64) {
      input.logger.warn('sound-effects', 'elevenlabs rejected', { status: response.status })
      return failure('ElevenLabs không tạo được hiệu ứng này. Thử mô tả khác, hoặc tạo trên máy.', 'internal')
    }
    return { ok: true, data: { bytes: response.bytes, mime: 'audio/mpeg' } }
  }

  return {
    desk(): Result<SoundEffectDesk> {
      return { ok: true, data: desk() }
    },

    async generate(payload: unknown): Promise<Result<SoundEffectRecord>> {
      const body = asRecord(payload)
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (prompt.length < 3) return failure('Nhập mô tả hiệu ứng, ít nhất vài chữ.')
      if (prompt.length > 450) return failure('Mô tả dài quá 450 ký tự. Rút ngắn rồi tạo lại.')
      const source: SoundEffectSource = body.source === 'elevenlabs' ? 'elevenlabs' : 'local'
      const loop = body.loop === true
      const influence = clampPromptInfluence(typeof body.promptInfluence === 'number' ? body.promptInfluence : 0.3)
      const model: SoundEffectModel = body.model === 'eleven_text_to_sound_v2' ? 'eleven_text_to_sound_v2' : 'eleven_text_to_sound_v3'
      const recipe = matchSoundRecipe(prompt)
      const auto = body.durationSec == null || body.durationSec === ''
      const durationSec = auto ? autoSoundDuration(prompt, recipe) : clampSoundDuration(Number(body.durationSec))
      const id = `sfx_${randomUUID()}`
      ensure()

      let bytes: Uint8Array
      let mime: SoundEffectRecord['mime']
      let peaks: number[] = []
      let usedModel: SoundEffectModel | null = null
      if (source === 'elevenlabs') {
        const created = await generateElevenLabs({
          prompt,
          durationSec: auto ? null : durationSec,
          loop,
          promptInfluence: influence,
          model,
        })
        if (!created.ok) return created
        bytes = created.data.bytes
        mime = created.data.mime
        usedModel = loop ? 'eleven_text_to_sound_v2' : model
      } else {
        const rendered = renderLocalSoundEffect({
          prompt,
          durationSec,
          loop,
          promptInfluence: influence,
          seed: typeof body.seed === 'number' ? body.seed : undefined,
        })
        bytes = rendered.wav
        mime = 'audio/wav'
        peaks = rendered.peaks
      }

      const fileName = `${id}.${mime === 'audio/wav' ? 'wav' : 'mp3'}`
      writeFileSync(join(root, fileName), bytes)
      const record: SoundEffectRecord = {
        id,
        prompt,
        category: categoryForRecipe(recipe),
        durationSec,
        loop,
        promptInfluence: influence,
        source,
        model: usedModel,
        fileName,
        mime,
        favorite: false,
        plays: 0,
        createdAt: new Date().toISOString(),
        peaks,
        recipe: source === 'local' ? recipeLabel(recipe) : 'ElevenLabs',
        title: source === 'local' ? recipeLabel(recipe) : 'Hiệu ứng ElevenLabs',
        note:
          source === 'local'
            ? `Tạo trên máy từ mô tả của bạn. Kiểu âm: ${recipeLabel(recipe)}. Nghe thử rồi giữ lại nếu hợp cảnh.`
            : 'Tạo bằng ElevenLabs theo đúng câu mô tả. Nghe thử trước khi dùng vào video.',
        license: source === 'local' ? 'Tạo trong app' : 'Theo điều khoản ElevenLabs',
        sourceName: source === 'local' ? 'Máy này' : 'ElevenLabs',
        sourceUrl: '',
        remoteId: '',
      }
      const index = readIndex()
      index.items.unshift(record)
      writeIndex(index)
      input.logger.info('sound-effects', 'generated', { id, source, recipe: record.recipe })
      return { ok: true, data: record }
    },

    audio(payload: unknown): Result<{ base64: string; mime: string; peaks: number[] }> {
      const id = typeof asRecord(payload).id === 'string' ? String(asRecord(payload).id) : ''
      const item = find(id)
      if (!item) return failure('Không thấy hiệu ứng này.', 'not_found')
      const file = join(root, basename(item.fileName))
      if (!existsSync(file)) return failure('File hiệu ứng đã bị xóa khỏi máy.', 'not_found')
      const index = readIndex()
      const next = index.items.find((row) => row.id === id)
      if (next) {
        next.plays += 1
        writeIndex(index)
      }
      return {
        ok: true,
        data: { base64: readFileSync(file).toString('base64'), mime: item.mime, peaks: item.peaks },
      }
    },

    setFavorite(payload: unknown): Result<SoundEffectDesk> {
      const body = asRecord(payload)
      const id = typeof body.id === 'string' ? body.id : ''
      const index = readIndex()
      const item = index.items.find((row) => row.id === id)
      if (!item) return failure('Không thấy hiệu ứng này.', 'not_found')
      item.favorite = body.favorite === true
      writeIndex(index)
      return { ok: true, data: desk() }
    },

    remove(payload: unknown): Result<SoundEffectDesk> {
      const id = typeof asRecord(payload).id === 'string' ? String(asRecord(payload).id) : ''
      const index = readIndex()
      const item = index.items.find((row) => row.id === id)
      if (!item) return failure('Không thấy hiệu ứng này.', 'not_found')
      rmSync(join(root, basename(item.fileName)), { force: true })
      index.items = index.items.filter((row) => row.id !== id)
      writeIndex(index)
      return { ok: true, data: desk() }
    },

    async download(payload: unknown): Promise<Result<{ filePath: string }>> {
      const id = typeof asRecord(payload).id === 'string' ? String(asRecord(payload).id) : ''
      const item = find(id)
      if (!item) return failure('Không thấy hiệu ứng này.', 'not_found')
      const file = join(root, basename(item.fileName))
      if (!existsSync(file)) return failure('File hiệu ứng đã bị xóa khỏi máy.', 'not_found')
      if (!input.askSavePath) return failure('Không mở được hộp lưu file.', 'internal')
      const ext = item.mime === 'audio/wav' ? 'wav' : 'mp3'
      const target = await input.askSavePath({
        title: 'Tải hiệu ứng xuống',
        defaultPath: soundEffectFileName(new Date(item.createdAt), ext),
        filters: [{ name: 'Audio', extensions: [ext] }],
      })
      if (!target) return failure('Đã hủy lưu file.')
      writeFileSync(target, readFileSync(file))
      return { ok: true, data: { filePath: target } }
    },

    setKey(payload: unknown): Result<SoundEffectDesk> {
      const raw = typeof payload === 'string' ? payload : asRecord(payload).key
      const key = typeof raw === 'string' ? raw.trim() : ''
      if (key.length < 8 || /\s/.test(key)) return failure('Khóa API không hợp lệ.')
      input.secrets.set('elevenlabs', key)
      input.logger.info('sound-effects', 'elevenlabs key stored')
      return { ok: true, data: desk() }
    },

    clearKey(): Result<SoundEffectDesk> {
      input.secrets.clear('elevenlabs')
      return { ok: true, data: desk() }
    },

    needsLibrarySync,

    setAutoUpdate(payload: unknown): Result<SoundEffectDesk> {
      const enabled = asRecord(payload).enabled !== false
      const index = readIndex()
      index.autoUpdate = enabled
      writeIndex(index)
      if (!enabled) stopSync = true
      return { ok: true, data: desk() }
    },

    async syncLibrary(
      payload: unknown,
      onProgress?: (progress: SoundLibraryProgress) => void,
    ): Promise<Result<SoundEffectDesk>> {
      if (syncFlight) return syncFlight
      syncFlight = (async (): Promise<Result<SoundEffectDesk>> => {
      const force = asRecord(payload).force === true
      if (!force && readIndex().autoUpdate === false) return { ok: true, data: desk() }
      if (!force && !needsLibrarySync()) return { ok: true, data: desk() }
      stopSync = false
      const report = (progress: SoundLibraryProgress) => onProgress?.(progress)
      const fetchJson =
        input.fetchJson ??
        (async (url: string) => {
          const response = await fetch(url, { headers: { 'User-Agent': 'AnimeSlideshowFactory/0.1 (local sound library)' } })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return response.json()
        })
      const fetchBytes =
        input.fetchBytes ??
        (async (url: string) => {
          const response = await fetch(url, { headers: { 'User-Agent': 'AnimeSlideshowFactory/0.1 (local sound library)' } })
          return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) }
        })

      const candidates: LibraryCandidate[] = []
      const pause = () => new Promise((resolve) => setTimeout(resolve, 350))
      report({ stage: 'search', detail: 'Đang lấy hiệu ứng từ các mục âm thanh trên Wikimedia Commons…', done: 0, total: COMMONS_CATEGORIES.length })
      for (let i = 0; i < COMMONS_CATEGORIES.length; i++) {
        const category = COMMONS_CATEGORIES[i]
        try {
          const listed = (await fetchJson(
            `https://commons.wikimedia.org/w/api.php?action=query&list=categorymembers&cmtitle=${encodeURIComponent(category)}&cmtype=file&cmlimit=12&format=json`,
          )) as { query?: { categorymembers?: Array<{ title?: string }> } }
          const titles = (listed.query?.categorymembers ?? []).map((row) => row.title).filter((title): title is string => Boolean(title))
          if (titles.length > 0) {
            await pause()
            const info = (await fetchJson(
              `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles.join('|'))}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiextmetadatafilter=LicenseShortName|ImageDescription&format=json`,
            )) as { query?: { pages?: Record<string, { title?: string; imageinfo?: Array<Record<string, unknown>> }> } }
            for (const page of Object.values(info.query?.pages ?? {})) {
              const file = page.imageinfo?.[0]
              if (!file || typeof page.title !== 'string') continue
              const meta = (file.extmetadata ?? {}) as Record<string, { value?: string }>
              const license = meta.LicenseShortName?.value ?? ''
              const mime = typeof file.mime === 'string' ? file.mime : ''
              const url = typeof file.url === 'string' ? file.url.split('?')[0] : ''
              const duration = parseLibraryDuration(file.duration)
              if (!isFreeLibraryLicense(license) || isBlockedLibraryText(page.title)) continue
              if (!mime.startsWith('audio/') && mime !== 'application/ogg') continue
              if (!libraryDurationOk(duration) || !url) continue
              candidates.push({
                remoteId: `commons:${page.title}`,
                title: page.title,
                fileName: page.title.replace(/^File:/, ''),
                downloadUrl: url,
                durationSec: duration,
                license,
                sourceName: 'Wikimedia Commons',
                sourceUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
                description: meta.ImageDescription?.value ?? page.title,
              })
            }
          }
        } catch (error) {
          input.logger.warn('sound-effects', 'commons category failed', {
            category,
            message: error instanceof Error ? error.message : 'unknown',
          })
        }
        await pause()
        report({ stage: 'search', detail: `Đã xem ${category}`, done: i + 1, total: COMMONS_CATEGORIES.length })
      }

      report({ stage: 'search', detail: 'Đang tìm thêm trên Wikimedia Commons…', done: 0, total: LIBRARY_QUERIES.length })
      for (let i = 0; i < LIBRARY_QUERIES.length; i++) {
        const query = LIBRARY_QUERIES[i]
        try {
          let json: {
            error?: { info?: string }
            query?: { pages?: Record<string, { title?: string; imageinfo?: Array<Record<string, unknown>> }> }
          } | null = null
          for (let attempt = 0; attempt < 3; attempt++) {
            json = (await fetchJson(commonsUrl(query))) as typeof json
            if (!json?.error) break
            await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)))
          }
          if (!json || json.error) throw new Error(json?.error?.info || 'commons search failed')
          for (const page of Object.values(json.query?.pages ?? {})) {
            const info = page.imageinfo?.[0]
            if (!info || typeof page.title !== 'string') continue
            const meta = (info.extmetadata ?? {}) as Record<string, { value?: string }>
            const license = meta.LicenseShortName?.value ?? ''
            const mime = typeof info.mime === 'string' ? info.mime : ''
            const url = typeof info.url === 'string' ? info.url.split('?')[0] : ''
            const duration = parseLibraryDuration(info.duration)
            if (!isFreeLibraryLicense(license) || isBlockedLibraryText(page.title)) continue
            if (!mime.startsWith('audio/') && mime !== 'application/ogg') continue
            if (!libraryDurationOk(duration) || !url) continue
            candidates.push({
              remoteId: `commons:${page.title}`,
              title: page.title,
              fileName: page.title.replace(/^File:/, ''),
              downloadUrl: url,
              durationSec: duration,
              license,
              sourceName: 'Wikimedia Commons',
              sourceUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
              description: meta.ImageDescription?.value ?? '',
            })
          }
        } catch (error) {
          input.logger.warn('sound-effects', 'commons search failed', {
            query,
            message: error instanceof Error ? error.message : 'unknown',
          })
        }
        report({
          stage: 'search',
          detail: `Đã xem Wikimedia: ${query}`,
          done: i + 1,
          total: LIBRARY_QUERIES.length,
        })
        await pause()
      }

      report({ stage: 'search', detail: 'Đang tìm bộ hiệu ứng CC0 trên Internet Archive…', done: 0, total: ARCHIVE_PACKS.length })
      for (let i = 0; i < ARCHIVE_PACKS.length; i++) {
        const identifier = ARCHIVE_PACKS[i]
        try {
          const meta = (await fetchJson(`https://archive.org/metadata/${identifier}/metadata`)) as {
            result?: { licenseurl?: string; title?: string }
          }
          const license = meta.result?.licenseurl ?? ''
          const packTitle = meta.result?.title ?? identifier
          if (!isFreeLibraryLicense(license) || isBlockedLibraryText(`${identifier} ${packTitle}`)) continue
          const filesJson = (await fetchJson(`https://archive.org/metadata/${identifier}/files`)) as {
            result?: Array<{ name?: string; length?: string; format?: string }>
          }
          const files = filesJson.result ?? []
          const preferred = files.filter((file) => /\.(mp3|ogg|wav)$/i.test(file.name ?? ''))
          const pool = preferred.length > 0 ? preferred : files.filter((file) => /\.flac$/i.test(file.name ?? ''))
          const seenStem = new Set<string>()
          const picked = pool
            .filter((file) => {
              const stem = (file.name ?? '').replace(/\.[^.]+$/, '').toLowerCase()
              if (!stem || seenStem.has(stem)) return false
              seenStem.add(stem)
              return true
            })
            .slice(0, 12)
          for (const file of picked) {
            const name = file.name ?? ''
            const duration = parseLibraryDuration(file.length)
            if (!name || isBlockedLibraryText(name) || !libraryDurationOk(duration)) continue
            candidates.push({
              remoteId: `archive:${identifier}:${name}`,
              title: name,
              fileName: name,
              downloadUrl: `https://archive.org/download/${identifier}/${encodeURIComponent(name)}`,
              durationSec: duration,
              license: 'CC0',
              sourceName: 'Internet Archive',
              sourceUrl: `https://archive.org/details/${identifier}`,
              description: `${packTitle}: ${name}`,
            })
          }
        } catch (error) {
          input.logger.warn('sound-effects', 'archive search failed', {
            identifier,
            message: error instanceof Error ? error.message : 'unknown',
          })
        }
        report({ stage: 'search', detail: `Đã xem Internet Archive: ${identifier}`, done: i + 1, total: ARCHIVE_PACKS.length })
      }

      const index = readIndex()
      const known = new Set(index.items.map((item) => item.remoteId).filter(Boolean))
      const fresh = candidates.filter((item, offset) => {
        if (known.has(item.remoteId)) return false
        return candidates.findIndex((other) => other.remoteId === item.remoteId) === offset
      })
      const room = Math.max(0, LIBRARY_LIMIT - index.items.filter((item) => item.source === 'library').length)
      const commons = fresh.filter((item) => item.remoteId.startsWith('commons:'))
      const archive = fresh.filter((item) => item.remoteId.startsWith('archive:'))
      const mixed: LibraryCandidate[] = []
      for (let i = 0; i < Math.max(commons.length, archive.length); i++) {
        if (commons[i]) mixed.push(commons[i])
        if (archive[i]) mixed.push(archive[i])
      }
      const batch = mixed.slice(0, Math.min(40, room))
      let added = 0
      for (let i = 0; i < batch.length; i++) {
        const candidate = batch[i]
        report({
          stage: 'download',
          detail: `Đang tải ${vietnameseSoundTitle(candidate.title)}`,
          done: i,
          total: batch.length,
        })
        if (stopSync) break
        try {
          const downloaded = await fetchBytes(candidate.downloadUrl)
          if (downloaded.status < 200 || downloaded.status >= 300 || downloaded.bytes.length < 64) continue
          const id = `lib_${candidate.remoteId.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 80)}`
          const ext = candidate.fileName.split('.').pop()?.toLowerCase() || 'mp3'
          const fileName = `${id}.${ext === 'oga' ? 'ogg' : ext}`
          ensure()
          writeFileSync(join(root, fileName), downloaded.bytes)
          const title = vietnameseSoundTitle(candidate.title)
          const record: SoundEffectRecord = {
            id,
            prompt: title,
            category: libraryCategory(candidate.title),
            durationSec: Math.round(candidate.durationSec * 10) / 10,
            loop: candidate.durationSec >= 8,
            promptInfluence: 0,
            source: 'library',
            model: null,
            fileName,
            mime: mimeOf(fileName),
            favorite: false,
            plays: 0,
            createdAt: new Date().toISOString(),
            peaks: [],
            recipe: 'thư viện miễn phí',
            title,
            note: libraryNote({
              title,
              durationSec: candidate.durationSec,
              license: candidate.license,
              sourceName: candidate.sourceName,
              description: candidate.description,
            }),
            license: candidate.license,
            sourceName: candidate.sourceName,
            sourceUrl: candidate.sourceUrl,
            remoteId: candidate.remoteId,
          }
          index.items.unshift(record)
          known.add(candidate.remoteId)
          added += 1
        } catch (error) {
          input.logger.warn('sound-effects', 'library download failed', {
            remoteId: candidate.remoteId,
            message: error instanceof Error ? error.message : 'unknown',
          })
        }
      }
      index.libraryUpdatedAt = new Date().toISOString()
      index.autoUpdate = readIndex().autoUpdate !== false
      writeIndex(index)
      const detail = stopSync
        ? `Đã dừng cập nhật. Giữ ${added} hiệu ứng vừa tải.`
        : added > 0
          ? `Đã thêm ${added} hiệu ứng miễn phí. Mỗi hiệu ứng có chú thích để chọn.`
          : 'Thư viện đã được kiểm tra. Chưa có hiệu ứng mới phù hợp.'
      report({ stage: 'done', detail, done: batch.length, total: batch.length })
      input.logger.info('sound-effects', 'library synced', { added, total: desk().libraryCount })
      return { ok: true, data: desk() }
      })()
      try {
        return await syncFlight
      } finally {
        syncFlight = null
      }
    },
  }
}
