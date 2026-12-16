export interface RenderMix {
  fadeSeconds: number
  transitionSeconds: number
  voiceVolume: number
  musicVolume: number
  sfxVolume: number
}

export const RENDER_MIX_DEFAULT: RenderMix = {
  fadeSeconds: 0.35,
  // 0 = stream-copy concat (much faster for long episodes). Soft cuts still come from per-scene fades.
  transitionSeconds: 0,
  voiceVolume: 1,
  musicVolume: 0.25,
  sfxVolume: 0.25,
}

export type RenderState = 'Waiting' | 'Processing' | 'Completed' | 'Failed' | 'Cancelled'

export interface RenderProgress {
  kind: 'render'
  state: RenderState
  progress: number
  sceneLabel: string | null
  outputPath: string | null
  ffmpegError: string | null
  completedScenes: string[]
  failedScenes: string[]
  keptScenes: string[]
}

export interface RenderOutputRecord {
  id: string
  projectId: string
  scope: 'chapter' | 'episode'
  episodeId: string
  chapterId: string | null
  filePath: string
  updatedAt: string
}

export function renderStatusLabel(status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'): RenderState {
  if (status === 'queued') return 'Waiting'
  if (status === 'running') return 'Processing'
  if (status === 'succeeded') return 'Completed'
  if (status === 'cancelled') return 'Cancelled'
  return 'Failed'
}

export function renderProgress(partial: Partial<RenderProgress> & Pick<RenderProgress, 'state'>): RenderProgress {
  return {
    kind: 'render',
    state: partial.state,
    progress: clampProgress(partial.progress ?? 0),
    sceneLabel: partial.sceneLabel ?? null,
    outputPath: partial.outputPath ?? null,
    ffmpegError: partial.ffmpegError ?? null,
    completedScenes: partial.completedScenes ?? [],
    failedScenes: partial.failedScenes ?? [],
    keptScenes: partial.keptScenes ?? [],
  }
}

export function isRenderProgress(value: unknown): value is RenderProgress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as RenderProgress
  return row.kind === 'render' && ['Waiting', 'Processing', 'Completed', 'Failed', 'Cancelled'].includes(row.state)
}

export function parseRenderMix(
  value: unknown,
): { ok: true; data: RenderMix } | { ok: false; error: { code: 'validation'; message: string } } {
  if (value === undefined || value === null) return { ok: true, data: { ...RENDER_MIX_DEFAULT } }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: { code: 'validation', message: 'Thông số âm thanh không hợp lệ.' } }
  }
  const source = value as Record<string, unknown>
  const mix = { ...RENDER_MIX_DEFAULT }
  const fields: Array<keyof RenderMix> = ['fadeSeconds', 'transitionSeconds', 'voiceVolume', 'musicVolume', 'sfxVolume']
  for (const field of fields) {
    if (source[field] === undefined) continue
    const number = source[field]
    if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 2) {
      return { ok: false, error: { code: 'validation', message: 'Âm lượng, fade và chuyển cảnh nằm trong khoảng 0 đến 2.' } }
    }
    mix[field] = Math.round(number * 100) / 100
  }
  return { ok: true, data: mix }
}

export function ffprobeArgs(fileName: string): string[] {
  return [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type,codec_name,width,height,avg_frame_rate,display_aspect_ratio:format=duration',
    '-of',
    'json',
    fileName,
  ]
}

export function videoMeetsSpec(value: unknown): { ok: true; duration: number } | { ok: false; message: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, message: 'FFprobe không trả báo cáo video.' }
  }
  const report = value as { streams?: unknown; format?: { duration?: unknown } }
  if (!Array.isArray(report.streams)) return { ok: false, message: 'FFprobe không thấy stream.' }
  const streams = report.streams.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
  const video = streams.find((stream) => stream.codec_type === 'video')
  const audio = streams.find((stream) => stream.codec_type === 'audio')
  if (!video || String(video.codec_name).toLowerCase() !== 'h264') {
    return { ok: false, message: 'Video không phải H.264.' }
  }
  if (video.width !== 1920 || video.height !== 1080) {
    return { ok: false, message: 'Video không phải 1920x1080.' }
  }
  const rate = frameRate(video.avg_frame_rate)
  if (rate === null || Math.abs(rate - 30) > 0.05) {
    return { ok: false, message: 'Video không phải 30 FPS.' }
  }
  const ratio = video.display_aspect_ratio
  if (typeof ratio === 'string' && ratio !== 'N/A' && ratio !== '16:9') {
    return { ok: false, message: 'Video không phải khung 16:9.' }
  }
  if (!audio || String(audio.codec_name).toLowerCase() !== 'aac') {
    return { ok: false, message: 'Âm thanh không phải AAC.' }
  }
  const duration = Number(report.format?.duration)
  if (!Number.isFinite(duration) || duration <= 0) {
    return { ok: false, message: 'FFprobe không đọc được thời lượng.' }
  }
  return { ok: true, duration }
}

export function buildJoinArgs(input: {
  clips: { name: string; duration: number }[]
  transitionSeconds: number
  output: string
}): string[] {
  const args = ['-y']
  for (const clip of input.clips) args.push('-i', clip.name)
  const transition = input.transitionSeconds
  const canTransition = input.clips.length > 1 && transition > 0 && input.clips.every((clip) => clip.duration > transition + 0.05)
  if (input.clips.length <= 1) {
    args.push('-map', '0:v:0', '-map', '0:a:0')
  } else if (canTransition) {
    const chains: string[] = []
    let video = '[0:v]'
    let offset = input.clips[0].duration - transition
    for (let index = 1; index < input.clips.length; index += 1) {
      const out = index === input.clips.length - 1 ? '[v]' : `[vx${index}]`
      chains.push(`${video}[${index}:v]xfade=transition=fade:duration=${transition}:offset=${offset.toFixed(3)}${out}`)
      video = out
      if (index < input.clips.length - 1) offset += input.clips[index].duration - transition
    }
    let audio = '[0:a]'
    for (let index = 1; index < input.clips.length; index += 1) {
      const out = index === input.clips.length - 1 ? '[a]' : `[ax${index}]`
      chains.push(`${audio}[${index}:a]acrossfade=d=${transition}${out}`)
      audio = out
    }
    args.push('-filter_complex', chains.join(';'), '-map', '[v]', '-map', '[a]')
  } else {
    const parts = input.clips.map((_, index) => `[${index}:v:0][${index}:a:0]`).join('')
    args.push('-filter_complex', `${parts}concat=n=${input.clips.length}:v=1:a=1[v][a]`, '-map', '[v]', '-map', '[a]')
  }
  args.push('-c:v', 'libx264', '-r', '30', '-s', '1920x1080', '-pix_fmt', 'yuv420p', '-c:a', 'aac', input.output)
  return args
}

function frameRate(value: unknown): number | null {
  if (typeof value !== 'string' || value.length === 0) return null
  const [rawNum, rawDen] = value.split('/')
  const num = Number(rawNum)
  const den = rawDen === undefined ? 1 : Number(rawDen)
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null
  return num / den
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}
