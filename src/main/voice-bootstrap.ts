import { createHash } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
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
import { dirname, join } from 'node:path'
import { createVoicevoxClient, type VoicevoxClient } from './voicevox'
import type { AppDatabase } from './db'
import type { Logger } from './logger'
import type { Result } from '../shared/types'
import { readPcm16 } from '../shared/voice-studio'
import { bundledVoicevoxDir } from './bundled-runtime'

export const NARRATOR_ID = 'voc_jp_f_narrator_001'
/** Legacy short health-check sentence (engine smoke). */
export const TEST_SENTENCE = 'こんにちは。これから、カイ・レンの壮大な冒険をお届けします。'
export const AUDIOBOOK_PREVIEW_TEXT =
  '静かな夜の中、彼はゆっくりと目を開いた。\n\nかつて誰にも必要とされなかった少年は、今、自分の運命を変える力を手に入れようとしていた。\n\nその力が何を意味するのか、まだ誰も知らない。\n\nただ一つ確かなことは、彼の物語がここから始まるということだった。'

const PACKAGE = {
  version: '0.26.2',
  url: 'https://github.com/VOICEVOX/voicevox/releases/download/0.26.2/voicevox-windows-cpu-0.26.2.zip',
  sha256: '9d24c91fbe72f91a6a79e13a87102cb7b2139848a0d146a28d33087552538dce',
}

export type BootstrapStage =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'installing'
  | 'starting'
  | 'loading_speakers'
  | 'selecting'
  | 'generating_preview'
  | 'saving'
  | 'ready'
  | 'error'

export interface VoicePreviewParams {
  speedScale: number
  pitchScale: number
  intonationScale: number
  volumeScale: number
  pauseSec: number
}

export interface VoiceCandidateStatus {
  key: string
  name: string
  styleName: string | null
  styleId: number | null
  speakerUuid: string | null
  available: boolean
  message: string | null
  credit: string
  licenseNote: string
  previewPath: string | null
  previewBase64: string | null
  previewValid: boolean
  durationMs: number | null
  selected: boolean
}

export interface VoiceBootstrapStatus {
  stage: BootstrapStage
  detail: string
  progress: number
  installed: boolean
  ready: boolean
  engineVersion: string
  installDir: string
  speakerName: string
  styleName: string
  speakerId: number | null
  previewPath: string | null
  previewBase64: string | null
  errorMessage: string | null
  updatedAt: string
  previewText: string
  params: VoicePreviewParams
  candidates: VoiceCandidateStatus[]
  credit: string | null
}

export interface VoiceBootstrapService {
  status(): VoiceBootstrapStatus
  run(force?: boolean): Promise<Result<VoiceBootstrapStatus>>
  ensureRunning(): Promise<Result<VoiceBootstrapStatus>>
  restartEngine(): Promise<Result<VoiceBootstrapStatus>>
  listCandidates(): Promise<Result<VoiceBootstrapStatus>>
  generatePreview(input: {
    key?: string
    speakerName?: string
    styleName?: string
    params?: Partial<VoicePreviewParams>
  }): Promise<Result<VoiceBootstrapStatus>>
  selectDefault(input: {
    key?: string
    speakerName?: string
    styleName?: string
    params?: Partial<VoicePreviewParams>
  }): Promise<Result<VoiceBootstrapStatus>>
  stopOwned(): void
}

interface FemaleCatalogEntry {
  speakerUuid: string
  name: string
  gender: 'female'
  preferredStyleNames: string[]
  licenseNote: string
}

interface AudiobookCandidateDef {
  key: string
  name: string
  preferredStyleNames: string[]
  credit: string
  licenseNote: string
}

export function createVoiceBootstrapService(input: {
  db: AppDatabase
  logger: Logger
  dataDir: string
  voicevoxUrl: () => string
  femaleCatalogPath: string
  audiobookCandidatesPath?: string
  voicevox?: VoicevoxClient
  /** When false, never download/extract packages (tests / injected clients). */
  allowPackageInstall?: boolean
}): VoiceBootstrapService {
  const root = join(input.dataDir, 'voicevox')
  const bundledVoicevox = bundledVoicevoxDir()
  const installDir =
    bundledVoicevox && existsSync(bundledVoicevox)
      ? bundledVoicevox
      : join(root, `voicevox-windows-cpu-${PACKAGE.version}`)
  const zipPath = join(root, `voicevox-windows-cpu-${PACKAGE.version}.zip`)
  const previewRoot = join(input.dataDir, 'voices', 'previews')
  const previewDir = join(input.dataDir, 'voices', NARRATOR_ID)
  const studioPath = join(input.dataDir, 'voices', 'studio.json')
  const allowPackageInstall = input.allowPackageInstall !== false
  let child: ChildProcessWithoutNullStreams | null = null
  let ownedPid: number | null = null
  let running: Promise<Result<VoiceBootstrapStatus>> | null = null
  let cachedCandidates: VoiceCandidateStatus[] = []
  let previewText = AUDIOBOOK_PREVIEW_TEXT
  let defaultParams: VoicePreviewParams = {
    speedScale: 0.95,
    pitchScale: 0,
    intonationScale: 1,
    volumeScale: 1,
    pauseSec: 0.18,
  }

  const client = input.voicevox ?? createVoicevoxClient(input.voicevoxUrl)

  const loadCandidateDefs = (): AudiobookCandidateDef[] => {
    const path =
      input.audiobookCandidatesPath ?? join(process.cwd(), 'config', 'voicevox_audiobook_candidates.json')
    if (!existsSync(path)) return []
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
        previewText?: string
        defaultParams?: Partial<VoicePreviewParams>
        candidates?: AudiobookCandidateDef[]
      }
      if (typeof parsed.previewText === 'string' && parsed.previewText.trim()) {
        previewText = parsed.previewText
      }
      if (parsed.defaultParams) {
        defaultParams = normalizeParams(parsed.defaultParams, defaultParams)
      }
      return (parsed.candidates ?? []).filter((item) => item.key && item.name)
    } catch {
      return []
    }
  }

  const readStudioNarrator = () => {
    if (!existsSync(studioPath)) return { defaultNarratorId: '', voicevoxNarrator: null as null | Record<string, unknown> }
    try {
      const parsed = JSON.parse(readFileSync(studioPath, 'utf8')) as {
        defaultNarratorId?: string
        voicevoxNarrator?: Record<string, unknown> | null
      }
      return {
        defaultNarratorId: typeof parsed.defaultNarratorId === 'string' ? parsed.defaultNarratorId : '',
        voicevoxNarrator: parsed.voicevoxNarrator ?? null,
      }
    } catch {
      return { defaultNarratorId: '', voicevoxNarrator: null }
    }
  }

  const readStatus = (): VoiceBootstrapStatus => {
    ensureRow()
    const row = input.db.get<BootstrapRow>('SELECT * FROM voice_bootstrap WHERE id = 1')
    const studio = readStudioNarrator()
    const confirmed = studio.defaultNarratorId === NARRATOR_ID && studio.voicevoxNarrator
    if (!row) {
      return {
        stage: 'idle',
        detail: 'Chưa kiểm tra engine giọng.',
        progress: 0,
        installed: false,
        ready: false,
        engineVersion: '',
        installDir: '',
        speakerName: '',
        styleName: '',
        speakerId: null,
        previewPath: null,
        previewBase64: null,
        errorMessage: null,
        updatedAt: new Date().toISOString(),
        previewText,
        params: { ...defaultParams },
        candidates: cachedCandidates,
        credit: null,
      }
    }
    let previewBase64: string | null = null
    if (row.preview_path && existsSync(row.preview_path)) {
      const bytes = readFileSync(row.preview_path)
      if (bytes.byteLength <= 2_000_000) previewBase64 = bytes.toString('base64')
    }
    const narrator = studio.voicevoxNarrator
    return {
      stage: row.stage as BootstrapStage,
      detail: row.detail,
      progress: row.progress,
      installed: row.installed === 1,
      ready: Boolean(confirmed) && row.ready === 1,
      engineVersion: row.engine_version,
      installDir: row.install_dir,
      speakerName: typeof narrator?.speakerName === 'string' ? narrator.speakerName : row.speaker_name,
      styleName: typeof narrator?.styleName === 'string' ? narrator.styleName : row.style_name,
      speakerId: typeof narrator?.styleId === 'number' ? narrator.styleId : row.speaker_id,
      previewPath: typeof narrator?.previewPath === 'string' ? narrator.previewPath : row.preview_path,
      previewBase64,
      errorMessage: row.error_message,
      updatedAt: row.updated_at,
      previewText,
      params: normalizeParams(
        {
          speedScale: typeof narrator?.speedScale === 'number' ? narrator.speedScale : defaultParams.speedScale,
          pitchScale: typeof narrator?.pitchScale === 'number' ? narrator.pitchScale : defaultParams.pitchScale,
          intonationScale:
            typeof narrator?.intonationScale === 'number' ? narrator.intonationScale : defaultParams.intonationScale,
          volumeScale: typeof narrator?.volumeScale === 'number' ? narrator.volumeScale : defaultParams.volumeScale,
          pauseSec: defaultParams.pauseSec,
        },
        defaultParams,
      ),
      candidates: cachedCandidates.map((item) => ({
        ...item,
        selected: Boolean(
          confirmed &&
            typeof narrator?.speakerName === 'string' &&
            narrator.speakerName === item.name &&
            typeof narrator?.styleId === 'number' &&
            narrator.styleId === item.styleId,
        ),
      })),
      credit: typeof narrator?.credit === 'string' ? narrator.credit : null,
    }
  }

  const setStatus = (patch: Partial<Omit<VoiceBootstrapStatus, 'previewBase64' | 'updatedAt'>> & { previewPath?: string | null }) => {
    ensureRow()
    const current = readStatus()
    const next = {
      stage: patch.stage ?? current.stage,
      detail: patch.detail ?? current.detail,
      progress: patch.progress ?? current.progress,
      installed: patch.installed ?? current.installed,
      ready: patch.ready ?? current.ready,
      engineVersion: patch.engineVersion ?? current.engineVersion,
      installDir: patch.installDir ?? current.installDir,
      speakerName: patch.speakerName ?? current.speakerName,
      styleName: patch.styleName ?? current.styleName,
      speakerId: patch.speakerId === undefined ? current.speakerId : patch.speakerId,
      previewPath: patch.previewPath === undefined ? current.previewPath : patch.previewPath,
      errorMessage: patch.errorMessage === undefined ? current.errorMessage : patch.errorMessage,
    }
    const now = new Date().toISOString()
    input.db.run(
      `UPDATE voice_bootstrap SET
        stage = ?, detail = ?, progress = ?, installed = ?, ready = ?, engine_version = ?, install_dir = ?,
        speaker_name = ?, style_name = ?, speaker_id = ?, preview_path = ?, error_message = ?, updated_at = ?,
        owned_pid = ?
       WHERE id = 1`,
      next.stage,
      next.detail,
      next.progress,
      next.installed ? 1 : 0,
      next.ready ? 1 : 0,
      next.engineVersion,
      next.installDir,
      next.speakerName,
      next.styleName,
      next.speakerId,
      next.previewPath,
      next.errorMessage,
      now,
      ownedPid,
    )
  }

  function ensureRow(): void {
    const existing = input.db.get<{ id: number }>('SELECT id FROM voice_bootstrap WHERE id = 1')
    if (existing) return
    const now = new Date().toISOString()
    input.db.run(
      `INSERT INTO voice_bootstrap (
        id, stage, detail, progress, installed, ready, engine_version, install_dir, owned_pid,
        speaker_id, speaker_uuid, speaker_name, style_id, style_name, preview_path, package_sha256, error_message, updated_at
      ) VALUES (1, 'idle', 'Chưa kiểm tra engine giọng.', 0, 0, 0, '', '', NULL, NULL, '', '', NULL, '', NULL, '', NULL, ?)`,
      now,
    )
  }

  const waitHealth = async (timeoutMs: number) => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      const version = await client.version()
      if (version.ok) return version
      await sleep(1000)
    }
    return { ok: false as const, message: 'Engine VOICEVOX không phản hồi trong thời gian chờ.' }
  }

  const findExecutable = (dir: string): string | null => {
    if (!existsSync(dir)) return null
    // Prefer the headless engine binary over the Electron GUI app.
    const engineNames = ['run.exe', 'vv-engine.exe', 'voicevox_engine.exe']
    const guiNames = ['VOICEVOX.exe']
    const findNames = (names: string[]): string | null => {
      const stack = [dir]
      while (stack.length > 0) {
        const current = stack.pop()
        if (!current) continue
        let entries: string[] = []
        try {
          entries = readdirSync(current)
        } catch {
          continue
        }
        for (const name of names) {
          const full = join(current, name)
          if (existsSync(full)) return full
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
    return findNames(engineNames) ?? findNames(guiNames)
  }

  const startEngine = async (): Promise<Result<true>> => {
    const health = await client.version()
    if (health.ok) return { ok: true, data: true }
    const exe = findExecutable(installDir) ?? findExistingInstall()
    if (!exe) return { ok: false, error: { code: 'unavailable', message: 'Chưa có file chạy VOICEVOX trong thư mục cài.' } }
    setStatus({ stage: 'starting', detail: `Đang khởi động engine: ${exe}`, progress: 55 })
    const baseName = exe.replace(/^.*[\\/]/, '').toLowerCase()
    const args =
      baseName === 'voicevox.exe'
        ? []
        : ['--host', '127.0.0.1', '--port', '50021']
    try {
      child = spawn(exe, args, {
        cwd: dirname(exe),
        windowsHide: true,
        stdio: 'ignore',
        detached: false,
      }) as unknown as ChildProcessWithoutNullStreams
      ownedPid = child.pid ?? null
      child.on('exit', () => {
        if (ownedPid && child?.pid === ownedPid) {
          ownedPid = null
          child = null
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không khởi động được VOICEVOX.'
      return { ok: false, error: { code: 'internal', message } }
    }
    const ready = await waitHealth(120000)
    if (!ready.ok) return { ok: false, error: { code: 'unavailable', message: ready.message } }
    return { ok: true, data: true }
  }

  const downloadPackage = async (): Promise<Result<true>> => {
    if (process.platform === 'win32' && process.arch !== 'x64') {
      return {
        ok: false,
        error: {
          code: 'unsupported',
          message: `Kiến trúc Windows ${process.arch} chưa có gói VOICEVOX CPU chính thức được hỗ trợ (cần x64).`,
        },
      }
    }
    mkdirSync(root, { recursive: true })
    if (existsSync(zipPath)) {
      const hash = sha256File(zipPath)
      if (hash === PACKAGE.sha256) {
        setStatus({ stage: 'downloading', detail: 'Gói VOICEVOX đã có sẵn và khớp SHA256.', progress: 30 })
        return { ok: true, data: true }
      }
      rmSync(zipPath, { force: true })
    }
    setStatus({ stage: 'downloading', detail: 'Đang tải VOICEVOX CPU chính thức từ GitHub…', progress: 8, errorMessage: null })
    const response = await fetch(PACKAGE.url, { redirect: 'follow' })
    if (!response.ok || !response.body) {
      return { ok: false, error: { code: 'unavailable', message: `Không tải được gói VOICEVOX (HTTP ${response.status}).` } }
    }
    const total = Number(response.headers.get('content-length') ?? 0)
    const partial = `${zipPath}.part`
    rmSync(partial, { force: true })
    const file = createWriteStream(partial)
    const reader = response.body.getReader()
    let received = 0
    let lastReport = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      received += value.byteLength
      await new Promise<void>((resolve, reject) => {
        file.write(Buffer.from(value), (error) => (error ? reject(error) : resolve()))
      })
      if (Date.now() - lastReport > 750) {
        lastReport = Date.now()
        const mb = (received / (1024 * 1024)).toFixed(1)
        const totalMb = total > 0 ? (total / (1024 * 1024)).toFixed(0) : '?'
        const ratio = total > 0 ? received / total : 0
        setStatus({
          stage: 'downloading',
          detail: `Đang tải VOICEVOX… ${mb} / ${totalMb} MB`,
          progress: Math.min(32, 8 + Math.round(ratio * 24)),
        })
      }
    }
    await new Promise<void>((resolve, reject) => {
      file.end((error: Error | null | undefined) => (error ? reject(error) : resolve()))
    })
    const hash = sha256File(partial)
    if (hash !== PACKAGE.sha256) {
      rmSync(partial, { force: true })
      return { ok: false, error: { code: 'validation', message: 'Hash SHA256 của gói VOICEVOX không khớp. Đã hủy cài.' } }
    }
    renameSync(partial, zipPath)
    input.db.run(`UPDATE voice_bootstrap SET package_sha256 = ?, updated_at = ? WHERE id = 1`, PACKAGE.sha256, new Date().toISOString())
    setStatus({ stage: 'downloading', detail: 'Đã tải xong và xác minh SHA256.', progress: 33 })
    return { ok: true, data: true }
  }

  const extractPackage = async (): Promise<Result<true>> => {
    setStatus({ stage: 'installing', detail: 'Đang giải nén VOICEVOX vào thư mục dữ liệu ứng dụng…', progress: 35 })
    if (existsSync(installDir) && findExecutable(installDir)) return { ok: true, data: true }
    mkdirSync(root, { recursive: true })
    const staging = join(root, `staging-${PACKAGE.version}`)
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    const extracted = await extractZip(zipPath, staging)
    if (!extracted.ok) return extracted
    const nested = findTopLevelAppDir(staging)
    rmSync(installDir, { recursive: true, force: true })
    renameSync(nested ?? staging, installDir)
    if (!findExecutable(installDir)) {
      return { ok: false, error: { code: 'internal', message: 'Giải nén xong nhưng không thấy file chạy VOICEVOX.' } }
    }
    setStatus({ installed: true, installDir, detail: 'Đã cài VOICEVOX vào thư mục quản lý.', progress: 50 })
    return { ok: true, data: true }
  }

  const resolveCandidates = async (): Promise<Result<VoiceCandidateStatus[]>> => {
    const defs = loadCandidateDefs()
    if (defs.length === 0) {
      return { ok: false, error: { code: 'unavailable', message: 'Thiếu danh sách ứng viên audiobook trong config.' } }
    }
    setStatus({ stage: 'loading_speakers', detail: 'Đang đọc /speakers từ VOICEVOX…', progress: 65 })
    const listed = await client.speakersDetailed()
    if (!listed.ok) return { ok: false, error: { code: 'unavailable', message: listed.message } }
    const studio = readStudioNarrator()
    const selectedName =
      studio.voicevoxNarrator && typeof studio.voicevoxNarrator.speakerName === 'string'
        ? studio.voicevoxNarrator.speakerName
        : null
    const selectedStyleId =
      studio.voicevoxNarrator && typeof studio.voicevoxNarrator.styleId === 'number'
        ? studio.voicevoxNarrator.styleId
        : null
    const next: VoiceCandidateStatus[] = defs.map((def) => {
      const match = listed.speakers.find((speaker) => speaker.name === def.name)
      if (!match) {
        return {
          key: def.key,
          name: def.name,
          styleName: null,
          styleId: null,
          speakerUuid: null,
          available: false,
          message: `Không tìm thấy «${def.name}» trong /speakers. Bỏ qua ứng viên này.`,
          credit: def.credit,
          licenseNote: def.licenseNote,
          previewPath: null,
          previewBase64: null,
          previewValid: false,
          durationMs: null,
          selected: false,
        }
      }
      const style =
        def.preferredStyleNames.map((name) => match.styles.find((item) => item.name === name)).find(Boolean) ??
        match.styles[0]
      if (!style) {
        return {
          key: def.key,
          name: def.name,
          styleName: null,
          styleId: null,
          speakerUuid: match.speakerUuid,
          available: false,
          message: `«${def.name}» không có style dùng được.`,
          credit: def.credit,
          licenseNote: def.licenseNote,
          previewPath: null,
          previewBase64: null,
          previewValid: false,
          durationMs: null,
          selected: false,
        }
      }
      const previewPath = join(previewRoot, `${def.key}.wav`)
      const previewExists = existsSync(previewPath)
      let previewBase64: string | null = null
      let previewValid = false
      let durationMs: number | null = null
      if (previewExists) {
        const bytes = readFileSync(previewPath)
        const pcm = readPcm16(new Uint8Array(bytes))
        if (pcm && pcm.samples.length > 0 && pcm.sampleRate > 0) {
          previewValid = true
          durationMs = Math.round((pcm.samples.length / pcm.sampleRate) * 1000)
          if (bytes.byteLength <= 2_500_000) previewBase64 = bytes.toString('base64')
        }
      }
      const previous = cachedCandidates.find((item) => item.key === def.key)
      return {
        key: def.key,
        name: match.name,
        styleName: style.name,
        styleId: style.id,
        speakerUuid: match.speakerUuid,
        available: true,
        message: null,
        credit: def.credit,
        licenseNote: def.licenseNote,
        previewPath: previewValid ? previewPath : previous?.previewPath ?? null,
        previewBase64: previewValid ? previewBase64 : previous?.previewBase64 ?? null,
        previewValid: previewValid || Boolean(previous?.previewValid && previous.previewPath && existsSync(previous.previewPath)),
        durationMs: durationMs ?? previous?.durationMs ?? null,
        selected: selectedName === match.name && selectedStyleId === style.id,
      }
    })
    cachedCandidates = next
    return { ok: true, data: next }
  }

  const saveNarrator = (info: {
    version: string
    speakerName: string
    styleName: string
    styleId: number
    speakerUuid: string
    licenseNote: string
    credit: string
    previewPath: string
    params: VoicePreviewParams
  }) => {
    setStatus({ stage: 'saving', detail: `Đang lưu ${info.speakerName} / ${info.styleName} làm người kể mặc định…`, progress: 90 })
    mkdirSync(previewDir, { recursive: true })
    const now = new Date().toISOString()
    const defaultPreview = join(previewDir, 'preview.wav')
    if (info.previewPath !== defaultPreview) {
      writeFileSync(defaultPreview, readFileSync(info.previewPath))
    }
    const existing = input.db.get<{ id: string }>('SELECT id FROM voice_profiles WHERE id = ?', NARRATOR_ID)
    const license = `${info.licenseNote} Provider VOICEVOX ${info.version}. Style ${info.styleName} (#${info.styleId}). UUID ${info.speakerUuid}. Credit ${info.credit}.`
    if (existing) {
      input.db.run(
        `UPDATE voice_profiles SET
          name = ?, engine = 'voicevox', model_version = ?, language = 'ja-JP', sample_rate = 24000,
          license_notes = ?, rights = 'licensed', permission_confirmed = 1, status = 'ready',
          speaker_id = ?, speaker_name = ?, gender = 'female', base_tts_model = 'voicevox',
          approved = 1, locked = 0, updated_at = ?
         WHERE id = ?`,
        `JP-F-NARRATOR-001 (${info.speakerName})`,
        info.version,
        license,
        info.styleId,
        `${info.speakerName} / ${info.styleName}`,
        now,
        NARRATOR_ID,
      )
      input.db.run('DELETE FROM voice_profile_samples WHERE profile_id = ?', NARRATOR_ID)
    } else {
      input.db.run(
        `INSERT INTO voice_profiles (
          id, name, engine, model_version, language, sample_rate, embedding_path, license_notes, rights,
          permission_confirmed, status, speaker_id, speaker_name, created_at, updated_at,
          gender, base_tts_model, profile_version, approved, locked
        ) VALUES (?, ?, 'voicevox', ?, 'ja-JP', 24000, NULL, ?, 'licensed', 1, 'ready', ?, ?, ?, ?, 'female', 'voicevox', 1, 1, 0)`,
        NARRATOR_ID,
        `JP-F-NARRATOR-001 (${info.speakerName})`,
        info.version,
        license,
        info.styleId,
        `${info.speakerName} / ${info.styleName}`,
        now,
        now,
      )
    }
    const sampleId = `vrf_${createHash('sha1').update(defaultPreview).digest('hex').slice(0, 16)}`
    const pcm = readPcm16(new Uint8Array(readFileSync(defaultPreview)))
    input.db.run(
      `INSERT INTO voice_profile_samples (id, profile_id, file_path, sha256, duration_ms, sample_rate, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      sampleId,
      NARRATOR_ID,
      defaultPreview,
      sha256File(defaultPreview),
      pcm ? Math.round((pcm.samples.length / pcm.sampleRate) * 1000) : null,
      pcm?.sampleRate ?? 24000,
      now,
    )
    mkdirSync(dirname(studioPath), { recursive: true })
    let config: Record<string, unknown> = {}
    if (existsSync(studioPath)) {
      try {
        config = JSON.parse(readFileSync(studioPath, 'utf8')) as Record<string, unknown>
      } catch {
        config = {}
      }
    }
    config.defaultNarratorId = NARRATOR_ID
    config.voicevoxNarrator = {
      engineVersion: info.version,
      speakerUuid: info.speakerUuid,
      styleId: info.styleId,
      speakerName: info.speakerName,
      styleName: info.styleName,
      speedScale: info.params.speedScale,
      pitchScale: info.params.pitchScale,
      intonationScale: info.params.intonationScale,
      volumeScale: info.params.volumeScale,
      credit: info.credit,
      licenseNote: info.licenseNote,
      previewPath: defaultPreview,
    }
    writeFileSync(studioPath, JSON.stringify(config, null, 2), 'utf8')
    input.db.run(
      `UPDATE voice_bootstrap SET speaker_uuid = ?, style_id = ?, updated_at = ? WHERE id = 1`,
      info.speakerUuid,
      info.styleId,
      now,
    )
  }

  const ensureEngine = async (force: boolean): Promise<Result<true>> => {
    setStatus({ stage: 'checking', detail: 'Đang kiểm tra VOICEVOX…', progress: 5, errorMessage: null })
    const already = await client.version()
    if (!already.ok || force) {
      if (allowPackageInstall && (!existsSync(installDir) || !findExecutable(installDir) || force)) {
        const downloaded = await downloadPackage()
        if (!downloaded.ok) {
          setStatus({ stage: 'error', detail: downloaded.error.message, errorMessage: downloaded.error.message, progress: 5 })
          return downloaded
        }
        const extracted = await extractPackage()
        if (!extracted.ok) {
          setStatus({ stage: 'error', detail: extracted.error.message, errorMessage: extracted.error.message, progress: 35 })
          return extracted
        }
      } else if (existsSync(installDir) && findExecutable(installDir)) {
        setStatus({ installed: true, installDir, detail: 'Đã có bản VOICEVOX quản lý sẵn.', progress: 45 })
      } else if (!allowPackageInstall && !already.ok) {
        const message = 'VOICEVOX chưa chạy và chế độ cài gói bị tắt.'
        setStatus({ stage: 'error', detail: message, errorMessage: message, progress: 5 })
        return { ok: false, error: { code: 'unavailable', message } }
      }
      const started = await startEngine()
      if (!started.ok) {
        setStatus({ stage: 'error', detail: started.error.message, errorMessage: started.error.message, progress: 55 })
        return started
      }
    } else {
      setStatus({
        installed: true,
        detail: `VOICEVOX đang chạy (${already.version}).`,
        progress: 50,
        engineVersion: already.version,
      })
    }
    const version = await client.version()
    if (!version.ok) {
      setStatus({ stage: 'error', detail: version.message, errorMessage: version.message })
      return { ok: false, error: { code: 'unavailable', message: version.message } }
    }
    setStatus({
      installed: true,
      installDir: existsSync(installDir) ? installDir : '',
      engineVersion: version.version,
      detail: `Engine sẵn sàng (${version.version}). Hãy nghe thử rồi chọn giọng mặc định.`,
      progress: 60,
      ready: false,
      errorMessage: null,
    })
    return { ok: true, data: true }
  }

  const verifyConfirmedDefault = async (): Promise<Result<VoiceBootstrapStatus>> => {
    const studio = readStudioNarrator()
    if (!studio.defaultNarratorId || !studio.voicevoxNarrator) {
      setStatus({
        stage: 'idle',
        detail: 'Engine sẵn sàng. Chưa có giọng mặc định — hãy Generate Preview rồi Select as Default.',
        progress: 100,
        ready: false,
        errorMessage: null,
      })
      return { ok: true, data: readStatus() }
    }
    const listed = await client.speakersDetailed()
    if (!listed.ok) return { ok: false, error: { code: 'unavailable', message: listed.message } }
    const speakerName = String(studio.voicevoxNarrator.speakerName ?? '')
    const styleId = Number(studio.voicevoxNarrator.styleId)
    const match = listed.speakers.find((speaker) => speaker.name === speakerName)
    const style = match?.styles.find((item) => item.id === styleId)
    if (!match || !style) {
      const message =
        'Giọng mặc định đã lưu không còn trong VOICEVOX. Hãy chọn lại trong Settings → Người kể. Không tự đổi sang giọng khác.'
      setStatus({ stage: 'error', detail: message, errorMessage: message, ready: false, progress: 100 })
      return { ok: false, error: { code: 'unavailable', message } }
    }
    const version = await client.version()
    setStatus({
      stage: 'ready',
      detail: `Người kể mặc định: ${speakerName} / ${style.name}.`,
      ready: true,
      installed: true,
      speakerName,
      styleName: style.name,
      speakerId: style.id,
      engineVersion: version.ok ? version.version : '',
      progress: 100,
      errorMessage: null,
    })
    return { ok: true, data: readStatus() }
  }

  const pipelineRun = async (force: boolean): Promise<Result<VoiceBootstrapStatus>> => {
    try {
      const engine = await ensureEngine(force)
      if (!engine.ok) return engine
      const candidates = await resolveCandidates()
      if (!candidates.ok) {
        setStatus({ stage: 'error', detail: candidates.error.message, errorMessage: candidates.error.message, progress: 65 })
        return candidates
      }
      const available = candidates.data.filter((item) => item.available).length
      setStatus({
        stage: 'idle',
        detail: `Engine sẵn sàng. Có ${available}/${candidates.data.length} ứng viên audiobook trong /speakers. Chưa khóa mặc định.`,
        progress: 100,
        ready: false,
        errorMessage: null,
      })
      return { ok: true, data: readStatus() }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Bootstrap giọng thất bại.'
      setStatus({ stage: 'error', detail: message, errorMessage: message })
      return { ok: false, error: { code: 'internal', message } }
    }
  }

  return {
    status: readStatus,
    run(force = false) {
      if (running) return running
      running = pipelineRun(force).finally(() => {
        running = null
      })
      return running
    },
    async ensureRunning() {
      const health = await client.version()
      if (!health.ok) {
        const started = await ensureEngine(false)
        if (!started.ok) return started
      } else {
        setStatus({
          installed: true,
          engineVersion: health.version,
          detail: `VOICEVOX đang chạy (${health.version}).`,
          progress: 60,
        })
      }
      const candidates = await resolveCandidates()
      if (!candidates.ok) return candidates
      return verifyConfirmedDefault()
    },
    async restartEngine() {
      stopOwnedProcess()
      const started = await ensureEngine(false)
      if (!started.ok) return started
      const candidates = await resolveCandidates()
      if (!candidates.ok) return candidates
      return { ok: true, data: readStatus() }
    },
    async listCandidates() {
      const health = await client.version()
      if (!health.ok) {
        const started = await ensureEngine(false)
        if (!started.ok) return started
      }
      const listed = await resolveCandidates()
      if (!listed.ok) return listed
      return { ok: true, data: readStatus() }
    },
    async generatePreview(payload) {
      const params = normalizeParams(payload.params ?? {}, defaultParams)
      const health = await client.version()
      if (!health.ok) {
        const started = await ensureEngine(false)
        if (!started.ok) return started
      }
      const resolved = await resolvePreviewTarget(payload)
      if (!resolved.ok) return resolved
      const target = resolved.data
      setStatus({
        stage: 'generating_preview',
        detail: `Đang tạo WAV thử bằng ${target.speakerName} / ${target.styleName}…`,
        progress: 80,
        speakerName: target.speakerName,
        styleName: target.styleName,
        speakerId: target.styleId,
        errorMessage: null,
      })
      const spoken = await client.synthesize({
        speaker: target.styleId,
        text: previewText,
        speedScale: params.speedScale,
        pitchScale: params.pitchScale,
        intonationScale: params.intonationScale,
        volumeScale: params.volumeScale,
        pauseSec: params.pauseSec,
      })
      if (!spoken.ok) {
        setStatus({ stage: 'error', detail: spoken.message, errorMessage: spoken.message, progress: 80 })
        return { ok: false, error: { code: 'unavailable', message: spoken.message } }
      }
      mkdirSync(previewRoot, { recursive: true })
      const previewPath = join(previewRoot, `${target.key}.wav`)
      writeFileSync(previewPath, Buffer.from(spoken.wav))
      const pcm = readPcm16(new Uint8Array(spoken.wav))
      if (!pcm || pcm.samples.length === 0 || pcm.sampleRate <= 0) {
        const message = 'WAV thử không hợp lệ hoặc rỗng.'
        setStatus({ stage: 'error', detail: message, errorMessage: message, progress: 85 })
        return { ok: false, error: { code: 'validation', message } }
      }
      const durationMs = Math.round((pcm.samples.length / pcm.sampleRate) * 1000)
      if (durationMs <= 0) {
        const message = 'Thời lượng WAV thử bằng 0.'
        setStatus({ stage: 'error', detail: message, errorMessage: message })
        return { ok: false, error: { code: 'validation', message } }
      }
      const previewBase64 = spoken.wav.byteLength <= 2_500_000 ? Buffer.from(spoken.wav).toString('base64') : null
      cachedCandidates = upsertCandidateCache(cachedCandidates, {
        key: target.key,
        name: target.speakerName,
        styleName: target.styleName,
        styleId: target.styleId,
        speakerUuid: target.speakerUuid,
        available: true,
        message: null,
        credit: target.credit,
        licenseNote: target.licenseNote,
        previewPath,
        previewBase64,
        previewValid: true,
        durationMs,
        selected: false,
      })
      defaultParams = params
      setStatus({
        stage: 'idle',
        detail: `Đã tạo preview ${target.speakerName} / ${target.styleName} (${durationMs} ms).`,
        progress: 100,
        previewPath,
        errorMessage: null,
      })
      input.logger.info('voice-bootstrap', 'candidate preview', {
        key: target.key,
        styleId: target.styleId,
        durationMs,
      })
      return { ok: true, data: readStatus() }
    },
    async selectDefault(payload) {
      const params = normalizeParams(payload.params ?? {}, defaultParams)
      const resolved = await resolvePreviewTarget(payload)
      if (!resolved.ok) return resolved
      const target = resolved.data
      const previewPath = join(previewRoot, `${target.key}.wav`)
      if (!existsSync(previewPath)) {
        return {
          ok: false,
          error: { code: 'validation', message: 'Hãy Generate Preview thành công trước khi Confirm as Default.' },
        }
      }
      const pcm = readPcm16(new Uint8Array(readFileSync(previewPath)))
      if (!pcm || pcm.samples.length === 0) {
        return { ok: false, error: { code: 'validation', message: 'File preview không hợp lệ.' } }
      }
      const version = await client.version()
      if (!version.ok) return { ok: false, error: { code: 'unavailable', message: version.message } }
      saveNarrator({
        version: version.version,
        speakerName: target.speakerName,
        styleName: target.styleName,
        styleId: target.styleId,
        speakerUuid: target.speakerUuid,
        licenseNote: target.licenseNote,
        credit: target.credit,
        previewPath,
        params,
      })
      cachedCandidates = cachedCandidates.map((item) => ({
        ...item,
        selected: item.key === target.key,
      }))
      setStatus({
        stage: 'ready',
        detail: `Đã chọn mặc định: ${target.speakerName} / ${target.styleName}.`,
        progress: 100,
        ready: true,
        installed: true,
        engineVersion: version.version,
        speakerName: target.speakerName,
        styleName: target.styleName,
        speakerId: target.styleId,
        previewPath: join(previewDir, 'preview.wav'),
        errorMessage: null,
      })
      input.logger.info('voice-bootstrap', 'default narrator selected', {
        key: target.key,
        styleId: target.styleId,
      })
      return { ok: true, data: readStatus() }
    },
    stopOwned() {
      stopOwnedProcess()
    },
  }

  function stopOwnedProcess(): void {
    if (!child || !ownedPid) return
    try {
      child.kill()
    } catch {
      // ignore
    }
    child = null
    ownedPid = null
  }

  async function resolvePreviewTarget(payload: {
    key?: string
    speakerName?: string
    styleName?: string
  }): Promise<
    Result<{
      key: string
      speakerName: string
      styleName: string
      styleId: number
      speakerUuid: string
      credit: string
      licenseNote: string
    }>
  > {
    const key = typeof payload.key === 'string' ? payload.key : ''
    const speakerName = typeof payload.speakerName === 'string' ? payload.speakerName.trim() : ''
    const styleName = typeof payload.styleName === 'string' ? payload.styleName.trim() : ''
    if (key) {
      const listed = await resolveCandidates()
      if (!listed.ok) return listed
      const candidate = listed.data.find((item) => item.key === key)
      if (!candidate?.available || candidate.styleId == null || !candidate.speakerUuid || !candidate.styleName) {
        return {
          ok: false,
          error: { code: 'unavailable', message: candidate?.message ?? 'Ứng viên giọng không hợp lệ.' },
        }
      }
      return {
        ok: true,
        data: {
          key: candidate.key,
          speakerName: candidate.name,
          styleName: candidate.styleName,
          styleId: candidate.styleId,
          speakerUuid: candidate.speakerUuid,
          credit: candidate.credit,
          licenseNote: candidate.licenseNote,
        },
      }
    }
    if (!speakerName) {
      return { ok: false, error: { code: 'validation', message: 'Thiếu tên speaker để nghe thử.' } }
    }
    const listed = await client.speakersDetailed()
    if (!listed.ok) return { ok: false, error: { code: 'unavailable', message: listed.message } }
    const match = listed.speakers.find((speaker) => speaker.name === speakerName)
    if (!match) {
      return {
        ok: false,
        error: {
          code: 'unavailable',
          message: `Engine chưa nhận diện «${speakerName}». Hãy tải voice library rồi Start/Repair Engine.`,
        },
      }
    }
    const style =
      (styleName ? match.styles.find((item) => item.name === styleName) : null) ??
      match.styles.find((item) => item.name === 'ノーマル') ??
      match.styles[0]
    if (!style) {
      return { ok: false, error: { code: 'unavailable', message: `«${speakerName}» không có style.` } }
    }
    const slug = `spk_${createHash('sha1').update(`${match.name}:${style.id}`).digest('hex').slice(0, 12)}`
    return {
      ok: true,
      data: {
        key: slug,
        speakerName: match.name,
        styleName: style.name,
        styleId: style.id,
        speakerUuid: match.speakerUuid,
        credit: `VOICEVOX:${match.name}`,
        licenseNote: `Tuân thủ điều khoản nhân vật ${match.name} trên voicevox.hiroshiba.jp. Credit: VOICEVOX:${match.name}.`,
      },
    }
  }
}

function upsertCandidateCache(
  current: VoiceCandidateStatus[],
  next: VoiceCandidateStatus,
): VoiceCandidateStatus[] {
  const index = current.findIndex((item) => item.key === next.key)
  if (index < 0) return [...current, next]
  const copy = current.slice()
  copy[index] = { ...copy[index], ...next }
  return copy
}

function normalizeParams(
  patch: Partial<VoicePreviewParams>,
  fallback: VoicePreviewParams,
): VoicePreviewParams {
  const speed = Number(patch.speedScale)
  const pitch = Number(patch.pitchScale)
  const intonation = Number(patch.intonationScale)
  const volume = Number(patch.volumeScale)
  const pause = Number(patch.pauseSec)
  return {
    speedScale: Number.isFinite(speed) ? Math.min(1.2, Math.max(0.7, speed)) : fallback.speedScale,
    // Keep pitch mild — avoid deep pitch warping.
    pitchScale: Number.isFinite(pitch) ? Math.min(0.1, Math.max(-0.15, pitch)) : fallback.pitchScale,
    intonationScale: Number.isFinite(intonation) ? Math.min(1.4, Math.max(0.6, intonation)) : fallback.intonationScale,
    volumeScale: Number.isFinite(volume) ? Math.min(1.2, Math.max(0.5, volume)) : fallback.volumeScale,
    pauseSec: Number.isFinite(pause) ? Math.min(0.5, Math.max(0, pause)) : fallback.pauseSec,
  }
}

interface BootstrapRow {
  stage: string
  detail: string
  progress: number
  installed: number
  ready: number
  engine_version: string
  install_dir: string
  owned_pid: number | null
  speaker_id: number | null
  speaker_uuid: string
  speaker_name: string
  style_id: number | null
  style_name: string
  preview_path: string | null
  package_sha256: string
  error_message: string | null
  updated_at: string
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function findExistingInstall(): string | null {
  const candidates = [
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'VOICEVOX', 'VOICEVOX.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'VOICEVOX', 'VOICEVOX.exe'),
    'C:\\Program Files\\VOICEVOX\\VOICEVOX.exe',
  ]
  return candidates.find((item) => item && existsSync(item)) ?? null
}

function findTopLevelAppDir(staging: string): string | null {
  const entries = readdirSync(staging)
  for (const name of entries) {
    const full = join(staging, name)
    if (statSync(full).isDirectory() && findExecutableDeep(full)) return full
  }
  return findExecutableDeep(staging) ? staging : null
}

function findExecutableDeep(dir: string): boolean {
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    if (!current) continue
    for (const name of readdirSync(current)) {
      const full = join(current, name)
      if (statSync(full).isDirectory()) stack.push(full)
      else if (/^(VOICEVOX|run|vv-engine|voicevox_engine)\.exe$/i.test(name)) return true
    }
  }
  return false
}

async function extractZip(zipPath: string, destination: string): Promise<Result<true>> {
  return new Promise((resolve) => {
    const tar = spawn('tar.exe', ['-xf', zipPath, '-C', destination], { windowsHide: true })
    let output = ''
    tar.stdout.on('data', (chunk) => {
      output += String(chunk)
    })
    tar.stderr.on('data', (chunk) => {
      output += String(chunk)
    })
    tar.on('error', () => {
      const ps = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${zipPath.replaceAll("'", "''")}' -DestinationPath '${destination.replaceAll("'", "''")}' -Force`,
        ],
        { windowsHide: true },
      )
      let psOut = ''
      ps.stdout.on('data', (chunk) => {
        psOut += String(chunk)
      })
      ps.stderr.on('data', (chunk) => {
        psOut += String(chunk)
      })
      ps.on('close', (code) => {
        if (code === 0) resolve({ ok: true, data: true })
        else resolve({ ok: false, error: { code: 'internal', message: `Giải nén thất bại: ${psOut.slice(0, 300)}` } })
      })
    })
    tar.on('close', (code) => {
      if (code === 0) resolve({ ok: true, data: true })
      else {
        resolve({ ok: false, error: { code: 'internal', message: `Giải nén thất bại: ${output.slice(0, 300)}` } })
      }
    })
  })
}
