export const CLONE_ENGINES = ['openvoice_v2', 'voicevox', 'xtts_v2'] as const
export type CloneEngineId = (typeof CLONE_ENGINES)[number]

export const NARRATION_STYLES = [
  { id: 'anime', label: 'Kể anime' },
  { id: 'calm', label: 'Điềm tĩnh' },
  { id: 'emotional', label: 'Cảm xúc' },
  { id: 'serious', label: 'Nghiêm' },
  { id: 'dramatic', label: 'Kịch tính' },
  { id: 'excited', label: 'Hào hứng' },
  { id: 'sad', label: 'Buồn' },
  { id: 'whisper', label: 'Thì thầm' },
] as const

export type NarrationStyle = (typeof NARRATION_STYLES)[number]['id']

export interface EngineCapabilities {
  cloning: boolean
  japanese: boolean
  emotions: NarrationStyle[]
  pitch: boolean
  speed: boolean
  pause: boolean
  embedding: boolean
  similarity: boolean
}

export interface EngineProbe {
  id: CloneEngineId
  name: string
  status: 'ready' | 'unavailable' | 'blocked'
  device: 'cpu' | 'cuda' | 'none'
  detail: string
  capabilities: EngineCapabilities
}

export interface HardwareReport {
  cuda: boolean
  gpuName: string
  vramMb: number | null
  selectedDevice: 'cpu' | 'cuda'
  vramLimitMb: number
  detail: string
}

export interface AudioInspection {
  filePath: string
  durationMs: number
  sampleRate: number
  peaks: number[]
  base64: string
}

export interface VoiceSampleRecord {
  id: string
  profileId: string
  filePath: string
  sha256: string
  durationMs: number | null
  sampleRate: number | null
  createdAt: string
}

export interface VoiceProfileRecord {
  id: string
  name: string
  engine: CloneEngineId
  modelVersion: string
  language: string
  sampleRate: number
  embeddingPath: string | null
  referenceAudioPaths: string[]
  referenceAudioHashes: string[]
  licenseNotes: string
  rights: 'owned' | 'licensed'
  permissionConfirmed: boolean
  status: 'saved' | 'ready'
  speakerId: number | null
  speakerName: string
  gender: string
  baseTtsModel: string
  profileVersion: number
  approved: boolean
  locked: boolean
  createdAt: string
  updatedAt: string
  samples: VoiceSampleRecord[]
}

export interface NarrationSegmentRecord {
  id: string
  projectId: string | null
  episodeId: string | null
  chapterId: string | null
  sceneId: string | null
  profileId: string
  text: string
  emotion: NarrationStyle
  speed: number
  pauseMs: number
  pitch: number | null
  wavPath: string | null
  durationMs: number | null
  metadata: GenerationMetadata
  status: 'pending' | 'ready' | 'failed'
  errorMessage: string | null
  createdAt: string
  updatedAt: string
}

export interface GenerationMetadata {
  engine: CloneEngineId
  modelVersion: string
  device: 'cpu' | 'cuda' | 'none'
  cloned: boolean
  emotionApplied: boolean
  speedApplied: boolean
  pitchApplied: boolean
  note: string
}

export interface QcFinding {
  id: string
  status: 'pass' | 'fail' | 'unavailable'
  detail: string
}

export interface SimilarityReport {
  available: false
  score: null
  detail: string
  observations: string[]
}

export interface VoiceStudioDesk {
  hardware: HardwareReport
  engines: EngineProbe[]
  config: StudioConfig
  profiles: VoiceProfileRecord[]
  assignments: Array<{ characterId: string; characterName: string; projectName: string; profileId: string | null }>
  characters: Array<{ id: string; name: string; project_name: string }>
  scenes: Array<{ id: string; title: string; number: number; episode_number: number | null; chapter_number: number | null; narration: string | null }>
  segments: NarrationSegmentRecord[]
}

export interface VoicevoxNarratorConfig {
  engineVersion: string
  speakerUuid: string
  styleId: number
  speakerName: string
  styleName: string
  speedScale: number
  pitchScale: number
  intonationScale: number
  volumeScale: number
  credit: string
  licenseNote: string
  previewPath: string | null
}

export interface StudioConfig {
  openVoiceCheckpoint: string
  vramLimitMb: number
  device: 'auto' | 'cpu' | 'cuda'
  defaultNarratorId: string
  voicevoxNarrator: VoicevoxNarratorConfig | null
}

export const DEFAULT_STUDIO_CONFIG: StudioConfig = {
  openVoiceCheckpoint: '',
  vramLimitMb: 8192,
  device: 'auto',
  defaultNarratorId: '',
  voicevoxNarrator: null,
}

export function parseVoicevoxNarrator(value: unknown): VoicevoxNarratorConfig | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.speakerUuid !== 'string' || !row.speakerUuid.trim()) return null
  if (typeof row.speakerName !== 'string' || !row.speakerName.trim()) return null
  if (typeof row.styleName !== 'string' || !row.styleName.trim()) return null
  if (!Number.isInteger(row.styleId)) return null
  const speedScale = Number(row.speedScale)
  const pitchScale = Number(row.pitchScale)
  const intonationScale = Number(row.intonationScale)
  const volumeScale = Number(row.volumeScale)
  return {
    engineVersion: typeof row.engineVersion === 'string' ? row.engineVersion : '',
    speakerUuid: row.speakerUuid.trim(),
    styleId: row.styleId as number,
    speakerName: row.speakerName.trim(),
    styleName: row.styleName.trim(),
    speedScale: Number.isFinite(speedScale) ? speedScale : 0.95,
    pitchScale: Number.isFinite(pitchScale) ? pitchScale : 0,
    intonationScale: Number.isFinite(intonationScale) ? intonationScale : 1,
    volumeScale: Number.isFinite(volumeScale) ? volumeScale : 1,
    credit: typeof row.credit === 'string' ? row.credit : '',
    licenseNote: typeof row.licenseNote === 'string' ? row.licenseNote : '',
    previewPath: typeof row.previewPath === 'string' ? row.previewPath : null,
  }
}

export const XTTS_BLOCK_REASON =
  'XTTS-v2 dùng Coqui Public Model License, không phải giấy phép tự do cho mọi mục đích. Engine này không được tải và không được kích hoạt.'

const OPENVOICE_CAPABILITIES: EngineCapabilities = {
  cloning: true,
  japanese: true,
  emotions: [],
  pitch: false,
  speed: true,
  pause: true,
  embedding: true,
  similarity: false,
}

const VOICEVOX_CAPABILITIES: EngineCapabilities = {
  cloning: false,
  japanese: true,
  emotions: [],
  pitch: true,
  speed: true,
  pause: true,
  embedding: false,
  similarity: false,
}

const XTTS_CAPABILITIES: EngineCapabilities = {
  cloning: true,
  japanese: true,
  emotions: [],
  pitch: false,
  speed: true,
  pause: true,
  embedding: false,
  similarity: false,
}

export function engineCapabilities(id: CloneEngineId): EngineCapabilities {
  if (id === 'openvoice_v2') return OPENVOICE_CAPABILITIES
  if (id === 'voicevox') return VOICEVOX_CAPABILITIES
  return XTTS_CAPABILITIES
}

export function isNarrationStyle(value: unknown): value is NarrationStyle {
  return typeof value === 'string' && NARRATION_STYLES.some((style) => style.id === value)
}

export function emotionSupported(id: CloneEngineId, emotion: NarrationStyle): boolean {
  if (emotion === 'anime') return true
  return engineCapabilities(id).emotions.includes(emotion)
}

export function splitNarration(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  const sentences = trimmed
    .split(/(?<=[。！？!?])/)
    .map((part) => part.trim())
    .filter(Boolean)
  const segments: string[] = []
  for (const sentence of sentences) {
    const chars = Array.from(sentence)
    if (chars.length <= 400) {
      segments.push(sentence)
      continue
    }
    for (let index = 0; index < chars.length; index += 400) {
      const piece = chars.slice(index, index + 400).join('').trim()
      if (piece) segments.push(piece)
    }
  }
  return segments
}

export function narrationTooLong(text: string): boolean {
  return Array.from(text.trim()).length > 8000 || splitNarration(text).length > 24
}

export function containsJapanese(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(text)
}

export interface PcmView {
  sampleRate: number
  samples: Int16Array
}

export function readPcm16(bytes: Uint8Array): PcmView | null {
  if (bytes.length < 44) return null
  if (textAt(bytes, 0, 4) !== 'RIFF' || textAt(bytes, 8, 4) !== 'WAVE') return null
  let offset = 12
  let sampleRate = 0
  let channels = 0
  let bits = 0
  let data: Uint8Array | null = null
  while (offset + 8 <= bytes.length) {
    const id = textAt(bytes, offset, 4)
    const size = readU32(bytes, offset + 4)
    const start = offset + 8
    if (start + size > bytes.length) return null
    if (id === 'fmt ' && size >= 16) {
      channels = readU16(bytes, start + 2)
      sampleRate = readU32(bytes, start + 4)
      bits = readU16(bytes, start + 14)
    } else if (id === 'data') {
      data = bytes.subarray(start, start + size)
    }
    offset = start + size + (size % 2)
  }
  if (!data || channels !== 1 || bits !== 16 || sampleRate <= 0) return null
  const count = Math.floor(data.length / 2)
  const samples = new Int16Array(count)
  for (let index = 0; index < count; index += 1) samples[index] = readI16(data, index * 2)
  return { sampleRate, samples }
}

export function waveformPeaks(samples: Int16Array, bars = 160): number[] {
  if (samples.length === 0) return []
  const width = Math.max(1, Math.min(bars, samples.length))
  const peaks: number[] = []
  for (let bar = 0; bar < width; bar += 1) {
    const start = Math.floor((bar * samples.length) / width)
    const end = Math.max(start + 1, Math.floor(((bar + 1) * samples.length) / width))
    let peak = 0
    for (let index = start; index < end; index += 1) peak = Math.max(peak, Math.abs(samples[index] ?? 0))
    peaks.push(peak / 32768)
  }
  return peaks
}

export function inspectSpeech(pcm: PcmView, text: string): QcFinding[] {
  const findings: QcFinding[] = []
  const clipped = pcm.samples.reduce((count, sample) => count + (Math.abs(sample) >= 32760 ? 1 : 0), 0)
  findings.push(
    clipped > 0
      ? { id: 'clipping', status: 'fail', detail: `${clipped} mẫu chạm ngưỡng clipping.` }
      : { id: 'clipping', status: 'pass', detail: 'Không thấy mẫu bị cắt đỉnh.' },
  )
  const silence = longestQuietRun(pcm.samples, pcm.sampleRate)
  findings.push(
    silence > 2.5
      ? { id: 'silence', status: 'fail', detail: `Khoảng lặng dài ${silence.toFixed(2)} giây.` }
      : { id: 'silence', status: 'pass', detail: `Khoảng lặng dài nhất ${silence.toFixed(2)} giây.` },
  )
  const floor = noiseFloorRatio(pcm.samples)
  findings.push(
    floor === null
      ? { id: 'noise', status: 'unavailable', detail: 'Đoạn quá ngắn để ước lượng nền nhiễu.' }
      : floor > 0.35
        ? { id: 'noise', status: 'fail', detail: `Nền tín hiệu cao so với phần có tiếng (${floor.toFixed(2)}). Đây là ước lượng mức, không phải model tách nhiễu.` }
        : { id: 'noise', status: 'pass', detail: `Nền tín hiệu thấp hơn phần có tiếng (${floor.toFixed(2)}).` },
  )
  findings.push(
    containsJapanese(text)
      ? { id: 'language', status: 'pass', detail: 'Chữ narration có ký tự tiếng Nhật. Kiểm tra này đọc chữ, không nhận dạng ngôn ngữ từ audio.' }
      : { id: 'language', status: 'fail', detail: 'Chữ narration không có hiragana, katakana hoặc kanji.' },
  )
  findings.push({
    id: 'pronunciation',
    status: 'unavailable',
    detail: 'Chưa có bộ kiểm tra phát âm tiếng Nhật. Không chấm điểm phát âm.',
  })
  findings.push({
    id: 'content',
    status: 'unavailable',
    detail: 'Chưa có bộ nhận dạng giọng nói. Không đối chiếu được audio với narration.',
  })
  return findings
}

export function compareSegmentLevels(levels: number[]): QcFinding[] {
  const usable = levels.filter((level) => level > 0)
  if (usable.length < 2) {
    return [{ id: 'stability', status: 'unavailable', detail: 'Cần ít nhất hai đoạn có tiếng để so độ ổn định.' }]
  }
  const max = Math.max(...usable)
  const min = Math.min(...usable)
  const ratio = max / min
  const uneven = ratio > 3
  return [
    {
      id: 'loudness',
      status: uneven ? 'fail' : 'pass',
      detail: uneven
        ? `Mức RMS giữa các đoạn lệch ${ratio.toFixed(2)} lần.`
        : `Mức RMS giữa các đoạn lệch ${ratio.toFixed(2)} lần.`,
    },
    {
      id: 'stability',
      status: uneven ? 'fail' : 'pass',
      detail: uneven
        ? 'Mức âm các đoạn cùng profile lệch mạnh. Chưa có embedding để kết luận đây là đổi giọng.'
        : 'Mức âm các đoạn gần nhau. Chưa có embedding để chấm độ giống giọng.',
    },
  ]
}

export function similarityReport(observations: string[]): SimilarityReport {
  return {
    available: false,
    score: null,
    detail: 'Chưa có model speaker verification. Không có điểm phần trăm giống giọng thật.',
    observations,
  }
}

function longestQuietRun(samples: Int16Array, sampleRate: number): number {
  let run = 0
  let longest = 0
  for (const sample of samples) {
    if (Math.abs(sample) < 300) {
      run += 1
      longest = Math.max(longest, run)
    } else run = 0
  }
  return longest / sampleRate
}

function noiseFloorRatio(samples: Int16Array): number | null {
  if (samples.length < 400) return null
  const windows: number[] = []
  const size = Math.max(1, Math.floor(samples.length / 40))
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0
    for (let index = start; index < start + size; index += 1) sum += Math.abs(samples[index] ?? 0)
    windows.push(sum / size)
  }
  const sorted = [...windows].sort((left, right) => left - right)
  const quiet = average(sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.2))))
  const loud = average(sorted.slice(Math.floor(sorted.length * 0.8)))
  if (loud <= 0) return null
  return quiet / loud
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function textAt(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function readU32(bytes: Uint8Array, offset: number): number {
  return readU16(bytes, offset) | (readU16(bytes, offset + 2) << 16)
}

function readI16(bytes: Uint8Array, offset: number): number {
  const value = readU16(bytes, offset)
  return value > 32767 ? value - 65536 : value
}
