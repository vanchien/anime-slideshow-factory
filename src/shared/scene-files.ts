import { ffmpegFontsDirSuffix } from './subtitles'

export const SCENE_ROLES = [
  'scene_json',
  'image',
  'image_metadata',
  'narration',
  'voice',
  'srt',
  'ass',
  'music',
  'sfx',
  'video',
] as const

export type SceneRole = (typeof SCENE_ROLES)[number]

export const SCENE_FILE_NAME: Record<SceneRole, string> = {
  scene_json: 'scene.json',
  image: 'image.png',
  image_metadata: 'image_metadata.json',
  narration: 'narration_ja.txt',
  voice: 'voice.wav',
  srt: 'subtitle_ja.srt',
  ass: 'subtitle_ja.ass',
  music: 'background.wav',
  sfx: 'effect.wav',
  video: 'scene.mp4',
}

export function sceneFolderName(episode: number, chapter: number, scene: number): string {
  return `EP${pad(episode, 2)}/CH${pad(chapter, 2)}/SC${pad(scene, 3)}`
}

export function chapterFolderName(episode: number, chapter: number): string {
  return `EP${pad(episode, 2)}/CH${pad(chapter, 2)}`
}

export function episodeFolderName(episode: number): string {
  return `EP${pad(episode, 2)}`
}

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length > 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)
}

export function isMp4(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0) === 'ftyp'
}

export function audioExtension(bytes: Uint8Array): 'wav' | 'mp3' | null {
  if (bytes.length >= 12 && String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0) === 'RIFF') return 'wav'
  if (bytes.length >= 3 && String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0) === 'ID3') return 'mp3'
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] ?? 0) >= 0xe0) return 'mp3'
  return null
}

export interface RenderGap {
  role: SceneRole
  label: string
}

export interface SceneAssetRecord {
  id: string
  projectId: string
  sceneId: string
  role: SceneRole
  filePath: string
  fileName: string
  exists: boolean
  locked: boolean
  source: string
  updatedAt: string
}

export interface SceneDesk {
  sceneId: string
  projectId: string
  projectName: string
  title: string
  folder: string
  imagePrompt: string
  negativePrompt: string
  sourceNarration: string
  japanese: string
  characters: Array<{ id: string; name: string; outfit: string; hairColor: string; referenceImages: string[] }>
  cues: Array<{ startMs: number; endMs: number; text: string }>
  assets: SceneAssetRecord[]
  blocking: RenderGap[]
  optional: RenderGap[]
  jobs: Array<{ id: string; type: string; status: string; errorMessage: string | null }>
}

export function renderGaps(input: {
  hasJapanese: boolean
  hasCues: boolean
  present: Partial<Record<SceneRole, boolean>>
}): { blocking: RenderGap[]; optional: RenderGap[] } {
  const blocking: RenderGap[] = []
  const need = (role: SceneRole, label: string) => {
    if (!input.present[role]) blocking.push({ role, label })
  }
  need('scene_json', 'scene.json')
  need('image', 'image.png')
  need('image_metadata', 'image_metadata.json')
  if (input.hasJapanese) need('narration', 'narration_ja.txt')
  need('voice', 'voice.wav')
  if (input.hasCues || input.hasJapanese) {
    need('srt', 'subtitle_ja.srt')
    need('ass', 'subtitle_ja.ass')
  }
  const optional: RenderGap[] = []
  if (!input.present.music) optional.push({ role: 'music', label: 'nhạc nền' })
  if (!input.present.sfx) optional.push({ role: 'sfx', label: 'hiệu ứng' })
  if (!input.present.video) optional.push({ role: 'video', label: 'scene.mp4' })
  return { blocking, optional }
}

/**
 * Sync rules for long videos (2h+):
 * - Lock inputs/output to exact WAV duration (`-t`) so thoại/ảnh/sub cùng nhịp.
 * - Never loudnorm (rewrites length → lệch sub).
 * - Ken Burns only on short beats; long holds stay static (no zoompan stutter).
 */
export function buildSceneFfmpegArgs(input: {
  burnAss: boolean
  music: string | null
  sfx: string | null
  durationSeconds?: number | null
  fadeSeconds?: number
  voiceVolume?: number
  musicVolume?: number
  sfxVolume?: number
  panZoom?: boolean
  normalize?: boolean
}): string[] {
  const voiceVolume = input.voiceVolume ?? 1
  const musicVolume = input.musicVolume ?? 0.25
  const sfxVolume = input.sfxVolume ?? 0.25
  const duration = input.durationSeconds && input.durationSeconds > 0 ? input.durationSeconds : 0
  const requestedFade = input.fadeSeconds ?? 0
  const fade = requestedFade > 0 && duration > requestedFade * 2 + 0.05 ? requestedFade : 0
  const panZoom = input.panZoom === true && duration > 0 && duration <= 22
  const lock = duration > 0 ? duration.toFixed(3) : null

  const args = ['-y']
  if (lock) args.push('-loop', '1', '-framerate', '30', '-t', lock)
  else args.push('-loop', '1', '-framerate', '30')
  args.push('-i', 'image.png')
  if (lock) args.push('-t', lock)
  args.push('-i', 'voice.wav')

  const extras: Array<{ name: string; volume: number }> = []
  if (input.music) extras.push({ name: input.music, volume: musicVolume })
  if (input.sfx) extras.push({ name: input.sfx, volume: sfxVolume })
  for (const extra of extras) {
    if (lock) args.push('-t', lock)
    args.push('-i', extra.name)
  }

  const video = panZoom
    ? [
        'scale=2304:1296:force_original_aspect_ratio=increase',
        'crop=2304:1296',
        "zoompan=z='min(1+0.00028*on,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=30",
      ]
    : [
        'scale=1920:1080:force_original_aspect_ratio=increase',
        'crop=1920:1080',
        'fps=30',
      ]
  if (fade > 0) {
    const start = (duration - fade).toFixed(3)
    video.push(`fade=t=in:st=0:d=${fade}`, `fade=t=out:st=${start}:d=${fade}`)
  }
  if (input.burnAss) {
    video.push(
      `subtitles=subtitle_ja.ass${ffmpegFontsDirSuffix()}:force_style='Fontsize=72,Bold=1,Outline=6,Shadow=3,MarginV=110,BorderStyle=1'`,
    )
  }

  const audioFinish = [
    fade > 0 ? `afade=t=in:st=0:d=${fade},afade=t=out:st=${(duration - fade).toFixed(3)}:d=${fade}` : '',
  ].filter((item) => item.length > 0)

  const enhanced = panZoom || fade > 0 || voiceVolume !== 1 || extras.length > 0 || audioFinish.length > 0
  if (!enhanced) {
    args.push('-vf', video.join(','), '-map', '0:v:0', '-map', '1:a:0')
  } else if (extras.length === 0) {
    const effects = [`volume=${voiceVolume}`, ...audioFinish].filter(Boolean)
    args.push(
      '-filter_complex',
      [`[0:v]${video.join(',')}[v]`, `[1:a]${effects.join(',')}[a]`].join(';'),
      '-map',
      '[v]',
      '-map',
      '[a]',
    )
  } else {
    const chains = [`[0:v]${video.join(',')}[v]`, `[1:a]volume=${voiceVolume}[a0]`]
    const labels = ['[a0]']
    extras.forEach((extra, index) => {
      chains.push(`[${index + 2}:a]volume=${extra.volume}[a${index + 1}]`)
      labels.push(`[a${index + 1}]`)
    })
    const mix = `${labels.join('')}amix=inputs=${labels.length}:duration=first:dropout_transition=0`
    chains.push(audioFinish.length > 0 ? `${mix},${audioFinish.join(',')}[a]` : `${mix}[a]`)
    args.push('-filter_complex', chains.join(';'), '-map', '[v]', '-map', '[a]')
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-r',
    '30',
    '-fps_mode',
    'cfr',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
  )
  if (lock) args.push('-t', lock)
  else args.push('-shortest')
  args.push('scene.part.mp4')
  return args
}

function pad(value: number, width: number): string {
  const safe = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  return String(safe).padStart(width, '0')
}
